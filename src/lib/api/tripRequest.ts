import { getCity } from '@/lib/geo';
import { loadPlaces } from '@/lib/data';
import { API_MAX_DAYS as LIMIT_MAX_DAYS, DEFAULT_DAYS, DEFAULT_PEOPLE, MAX_PEOPLE, MIN_DAYS, MIN_PEOPLE, PARSE_MAX_DAYS } from '@/lib/tripLimits';
import type { TripRequest } from '@/lib/types';
import { HttpError } from './http';

export const DEFAULT_REQUEST: TripRequest = {
  city: 'da-lat',
  days: DEFAULT_DAYS,
  people: DEFAULT_PEOPLE,
  budget: 'mid',
  interests: [],
  pace: 'normal',
};

/** Hợp đồng MVP: 1–5 ngày (ke_hoach.md, "Sửa hợp đồng"). */
export const API_MAX_DAYS = Math.min(LIMIT_MAX_DAYS, PARSE_MAX_DAYS);
const MAX_DAYS = API_MAX_DAYS;
const MAX_CITY_LEN = 40;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_LIST = 50;
const MAX_TAG_LEN = 60;

const bad = (msg: string) => new HttpError(400, msg);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function strList(v: unknown, field: string): string[] {
  if (!Array.isArray(v) || v.length > MAX_LIST || v.some((s) => typeof s !== 'string' || s.length > MAX_TAG_LEN)) {
    throw bad(`Trường "${field}" phải là danh sách chuỗi (tối đa ${MAX_LIST} mục).`);
  }
  return [...new Set(v as string[])];
}

/** Kiểm tra phần request người dùng gửi lên (Partial). Trường sai kiểu → HttpError 400 tiếng Việt. */
export function checkPartialRequest(input: unknown): Partial<TripRequest> {
  if (input === undefined || input === null) return {};
  if (!isObj(input)) throw bad('Trường "request" phải là object.');
  const out: Partial<TripRequest> = {};
  const v = input;
  if (v.city !== undefined) {
    if (typeof v.city !== 'string' || v.city.length > MAX_CITY_LEN) throw bad('Thành phố không hợp lệ.');
    out.city = v.city;
  }
  if (v.days !== undefined) {
    if (!Number.isInteger(v.days) || (v.days as number) < MIN_DAYS || (v.days as number) > MAX_DAYS) {
      throw bad(`Số ngày phải là số nguyên từ ${MIN_DAYS} đến ${MAX_DAYS}.`);
    }
    out.days = v.days as number;
  }
  if (v.people !== undefined) {
    if (!Number.isInteger(v.people) || (v.people as number) < MIN_PEOPLE || (v.people as number) > MAX_PEOPLE) {
      throw bad(`Số người phải là số nguyên từ ${MIN_PEOPLE} đến ${MAX_PEOPLE}.`);
    }
    out.people = v.people as number;
  }
  if (v.budget !== undefined) {
    if (v.budget !== 'low' && v.budget !== 'mid' && v.budget !== 'high') {
      throw bad('Ngân sách phải là low, mid hoặc high.');
    }
    out.budget = v.budget;
  }
  if (v.pace !== undefined) {
    if (v.pace !== 'relaxed' && v.pace !== 'normal' && v.pace !== 'packed') {
      throw bad('Nhịp độ phải là relaxed, normal hoặc packed.');
    }
    out.pace = v.pace;
  }
  if (v.interests !== undefined) out.interests = strList(v.interests, 'interests');
  if (v.lockedIds !== undefined) out.lockedIds = strList(v.lockedIds, 'lockedIds');
  if (v.excludedIds !== undefined) out.excludedIds = strList(v.excludedIds, 'excludedIds');
  if (v.startDate !== undefined && v.startDate !== null && v.startDate !== '') {
    if (typeof v.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.startDate) || isNaN(Date.parse(v.startDate))) {
      throw bad('Ngày bắt đầu phải có dạng YYYY-MM-DD.');
    }
    out.startDate = v.startDate;
  }
  for (const k of ['arriveTime', 'departTime'] as const) {
    const t = v[k];
    if (t === undefined || t === null || t === '') continue;
    if (typeof t !== 'string' || !HHMM.test(t)) throw bad(`Trường "${k}" phải có dạng HH:MM.`);
    out[k] = t;
  }
  if (v.hotel !== undefined && v.hotel !== null) {
    const h = v.hotel;
    if (
      !isObj(h) ||
      typeof h.lat !== 'number' ||
      typeof h.lng !== 'number' ||
      !Number.isFinite(h.lat) ||
      !Number.isFinite(h.lng) ||
      Math.abs(h.lat) > 90 ||
      Math.abs(h.lng) > 180
    ) {
      throw bad('Khách sạn phải có toạ độ lat/lng hợp lệ.');
    }
    const name = typeof h.name === 'string' ? h.name.slice(0, 120) : 'Khách sạn';
    out.hotel = { lat: h.lat, lng: h.lng, name };
  }
  return out;
}

/**
 * Ghép mặc định ← text đã parse ← request tường minh; kiểm tra thành phố có dữ liệu.
 * Số ngày từ text (LLM/heuristic, tối đa 7) bị kẹp về API_MAX_DAYS.
 */
export function buildTripRequest(parsed: Partial<TripRequest>, explicit: Partial<TripRequest>): TripRequest {
  const req: TripRequest = { ...DEFAULT_REQUEST, ...parsed, ...explicit };
  if (!Number.isInteger(req.days) || req.days < MIN_DAYS) req.days = DEFAULT_REQUEST.days;
  if (req.days > API_MAX_DAYS) req.days = API_MAX_DAYS;
  req.interests = [...(explicit.interests ?? parsed.interests ?? [])];
  // Đi trong ngày: giờ về phải sau giờ đến (báo lỗi rõ ràng thay vì trả về lịch rỗng).
  if (req.days === 1 && req.arriveTime && req.departTime && req.departTime <= req.arriveTime) {
    throw bad(`Đi trong ngày thì giờ về (${req.departTime}) phải sau giờ đến (${req.arriveTime}).`);
  }
  const city = getCity(req.city);
  if (!city) throw bad(`Chưa hỗ trợ thành phố "${req.city}".`);
  if (loadPlaces(req.city).length === 0) throw bad(`Chưa có dữ liệu địa điểm cho ${city.name}, bạn thử Đà Lạt nhé.`);
  return req;
}
