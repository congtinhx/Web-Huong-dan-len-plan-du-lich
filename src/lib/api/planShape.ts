import { loadPlaces } from '@/lib/data';
import { sanitizeSharedPlan } from '@/lib/sharedPlan';
import type { DayPlan, FreeSlot, Plan, PlanItem, TripRequest } from '@/lib/types';
import { HttpError } from './http';
import { API_MAX_DAYS, checkPartialRequest } from './tripRequest';

const HHMM = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS = 20;
const MAX_MIN = 24 * 60;

const bad = (m: string) => new HttpError(400, m);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isMin = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_MIN;

/**
 * Kiểm tra plan client gửi lên để lưu (không tin client): request đi qua cùng bộ kiểm tra với /api/plan,
 * đúng kiểu cơ bản, mọi placeId thuộc dữ liệu của thành phố, giới hạn độ dài chuỗi.
 * Trả bản plan sạch (chỉ giữ các trường của hợp đồng, bỏ id client gửi) và đã qua sanitizeSharedPlan:
 * cảnh báo / ghi chú / nhãn không khớp mẫu planner bị bỏ (chống chèn chữ lừa đảo vào link chia sẻ).
 */
export function checkPlanForSave(input: unknown): Plan {
  if (!isObj(input)) throw bad('Thiếu plan để lưu.');
  if (!isObj(input.request)) throw bad('Plan thiếu thông tin yêu cầu chuyến đi.');
  const r = checkPartialRequest(input.request);
  if (
    typeof r.city !== 'string' ||
    typeof r.days !== 'number' ||
    typeof r.people !== 'number' ||
    typeof r.budget !== 'string' ||
    !Array.isArray(r.interests)
  ) {
    throw bad('Plan thiếu thông tin yêu cầu chuyến đi.');
  }
  const request = r as TripRequest;
  const cityPlaces = loadPlaces(request.city);
  const known = new Set(cityPlaces.map((x) => x.id));
  if (known.size === 0) throw bad('Thành phố của plan chưa có dữ liệu.');

  if (!Array.isArray(input.days) || input.days.length === 0 || input.days.length > API_MAX_DAYS) {
    throw bad('Plan không có ngày hợp lệ.');
  }
  const days: DayPlan[] = input.days.map((d: unknown, i: number) => {
    if (!isObj(d) || !Array.isArray(d.items) || d.items.length > MAX_ITEMS || typeof d.area !== 'string') {
      throw bad(`Ngày ${i + 1} không hợp lệ.`);
    }
    const items: PlanItem[] = d.items.map((it: unknown) => {
      if (
        !isObj(it) ||
        typeof it.placeId !== 'string' ||
        !known.has(it.placeId) ||
        typeof it.start !== 'string' ||
        typeof it.end !== 'string' ||
        !HHMM.test(it.start) ||
        !HHMM.test(it.end) ||
        !isMin(it.travelMinFromPrev)
      ) {
        throw bad(`Ngày ${i + 1} có mục không hợp lệ hoặc địa điểm không tồn tại.`);
      }
      const out: PlanItem = {
        placeId: it.placeId,
        start: it.start,
        end: it.end,
        travelMinFromPrev: it.travelMinFromPrev,
      };
      if (it.meal === 'breakfast' || it.meal === 'lunch' || it.meal === 'dinner') out.meal = it.meal;
      if (typeof it.note === 'string' && it.note) out.note = it.note.slice(0, 300); // = MAX_STR của urlCodec (note planner dài nhất ~250 ký tự)
      return out;
    });
    const day: DayPlan = {
      day: i + 1,
      area: d.area.slice(0, 60),
      items,
      totalTravelMin: isMin(d.totalTravelMin) ? d.totalTravelMin : 0,
    };
    if (typeof d.date === 'string' && DATE.test(d.date)) day.date = d.date;
    if (d.freeSlots !== undefined) {
      if (!Array.isArray(d.freeSlots) || d.freeSlots.length > MAX_ITEMS) throw bad(`Ngày ${i + 1} không hợp lệ.`);
      day.freeSlots = d.freeSlots.map((f: unknown): FreeSlot => {
        if (
          !isObj(f) ||
          typeof f.start !== 'string' ||
          typeof f.end !== 'string' ||
          !HHMM.test(f.start) ||
          !HHMM.test(f.end) ||
          !isMin(f.minutes) ||
          typeof f.label !== 'string'
        ) {
          throw bad(`Ngày ${i + 1} có khoảng nghỉ không hợp lệ.`);
        }
        const slot: FreeSlot = { start: f.start, end: f.end, minutes: f.minutes, label: f.label.slice(0, 60) };
        if (Array.isArray(f.suggestionIds)) {
          slot.suggestionIds = f.suggestionIds
            .filter((x): x is string => typeof x === 'string' && known.has(x))
            .slice(0, 10);
        }
        return slot;
      });
    }
    return day;
  });

  const warnings = Array.isArray(input.warnings)
    ? input.warnings
        .filter((w): w is string => typeof w === 'string')
        .slice(0, 30)
        .map((w) => w.slice(0, 300))
    : [];
  const createdAt =
    typeof input.createdAt === 'string' && input.createdAt.length <= 40 && !isNaN(Date.parse(input.createdAt))
      ? input.createdAt
      : new Date().toISOString();

  const plan: Plan = { request, days, createdAt, warnings };
  if (input.status === 'ok' || input.status === 'partial' || input.status === 'failed') plan.status = input.status;
  if (Array.isArray(input.errors)) {
    const errs = input.errors
      .filter((e): e is { code: string; message: string } => isObj(e) && typeof e.code === 'string' && typeof e.message === 'string')
      .slice(0, 20)
      .map((e) => ({ code: e.code.slice(0, 60), message: e.message.slice(0, 300) }));
    plan.errors = errs;
  }
  const clean = sanitizeSharedPlan(plan, cityPlaces);
  if (!clean) throw bad('Thành phố của plan chưa được hỗ trợ.');
  return clean;
}
