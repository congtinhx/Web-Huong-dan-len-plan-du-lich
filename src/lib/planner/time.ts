import type { MealSlot, Place, TripRequest } from '@/lib/types';
import type { TimeWindow } from './types';

/** Giờ bắt đầu ngày (07:00) và giới hạn kết thúc (22:30), tính bằng phút. */
export const DAY_START = 7 * 60;
export const DAY_END = 22 * 60 + 30;
/** Pace relaxed bắt đầu muộn hơn. */
export const RELAXED_START = 8 * 60;
/** Ngày có điểm săn mây/bình minh được rời khách sạn sớm nhất lúc 04:30. */
export const EARLY_START = 4 * 60 + 30;
/** Chặng đầu ngày (khách sạn → điểm bình minh) được phép tới 55' (ngoại lệ có giới hạn của luật 45'). */
export const SUNRISE_MAX_LEG_MIN = 55;
/** Mục bắt đầu (hoặc rời khách sạn) trước giờ này được kèm ghi chú an toàn (đèo tối, sương mù, lạnh). */
export const PREDAWN_SAFETY_BEFORE = 6 * 60;
/** Điểm hoàng hôn phải còn ở đó tới ít nhất giờ này (hoàng hôn Đà Lạt tháng 11–12 ~17:20–17:40). */
export const SUNSET_STAY_UNTIL = 17 * 60 + 15;
/** Giới hạn số ngày của MVP (hợp đồng sau review T3). */
export const MIN_TRIP_DAYS = 1;
export const MAX_TRIP_DAYS = 5;

type BestTime = NonNullable<Place['bestTime']>;
/**
 * Khung giờ BẮT ĐẦU hợp lệ theo bestTime (ràng buộc cứng khi điểm có bestTime):
 * sunrise 05:00–06:45 (săn mây/bình minh), morning 06:30–10:30, afternoon 13:00–16:30,
 * sunset 16:15–17:00 và phải còn ở đó tới ≥17:15 (hoàng hôn Đà Lạt ~17:20–17:45), evening 18:00–21:30.
 */
export const BEST_TIME_START: Record<BestTime, TimeWindow> = {
  sunrise: [5 * 60, 6 * 60 + 45],
  morning: [6 * 60 + 30, 10 * 60 + 30],
  afternoon: [13 * 60, 16 * 60 + 30],
  sunset: [16 * 60 + 15, 17 * 60],
  evening: [18 * 60, 21 * 60 + 30],
};
/** Thiên nhiên mở 24/7 (đồi, làng hoa…) chỉ xếp lúc trời sáng, trừ khi có tag "dem" hoặc bestTime sunset/evening. */
export const DAYLIGHT: TimeWindow = [6 * 60, 18 * 60 + 30];
/** Chặng di chuyển tối đa (phút). */
export const MAX_LEG_MIN = 45;
/** Số hoạt động tối đa mỗi ngày (không tính bữa ăn). */
export const MAX_ACTIVITIES_PER_DAY = 7;

/** Khung giờ được phép BẮT ĐẦU từng bữa. */
export const MEAL_WINDOWS: Record<MealSlot, TimeWindow> = {
  breakfast: [7 * 60, 9 * 60],
  lunch: [11 * 60, 13 * 60 + 30],
  dinner: [18 * 60, 20 * 60 + 30],
};
export const MEAL_ORDER: MealSlot[] = ['breakfast', 'lunch', 'dinner'];

/** "HH:MM" → phút. "24:00" → 1440. Trả NaN nếu sai định dạng. */
export function toMin(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return NaN;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 24 || mi > 59 || (h === 24 && mi !== 0)) return NaN;
  return h * 60 + mi;
}

/** phút → "HH:MM" (giữ trong 00:00..23:59 bằng modulo nếu vượt ngày). */
export function fmtMin(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Thứ trong tuần (0=CN..6) của ngày "YYYY-MM-DD" (theo lịch, không phụ thuộc múi giờ máy). */
export function weekdayOf(date: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

export function isValidDate(date: string | undefined): date is string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, mo, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Ngày mai theo giờ Việt Nam (Asia/Ho_Chi_Minh = UTC+7, không có DST). */
export function defaultStartDate(now: Date): string {
  const vnToday = new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  return addDays(vnToday, 1);
}

/**
 * Các khoảng mở cửa của địa điểm trong ngày `weekday`, tính theo phút từ 00:00 ngày đó.
 * - openingHours rỗng = mở 24/7.
 * - close < open = qua đêm: [open, close+1440] trong ngày đó và [0, close] ở ngày hôm sau.
 * - close == open = coi như mở 24 giờ từ open.
 * - "24:00" = 1440.
 * Không có period nào cho ngày đó = đóng cửa.
 */
export function openWindows(place: Pick<Place, 'openingHours'>, weekday: number): TimeWindow[] {
  if (!place.openingHours || place.openingHours.length === 0) return [[0, 2 * 1440]];
  const prev = (weekday + 6) % 7;
  const out: TimeWindow[] = [];
  for (const p of place.openingHours) {
    const o = toMin(p.open);
    const c = toMin(p.close);
    if (Number.isNaN(o) || Number.isNaN(c)) continue;
    if (p.day === weekday) {
      if (c > o) out.push([o, c]);
      else out.push([o, c + 1440]);
    }
    if (p.day === prev && c < o && c > 0) out.push([0, c]);
  }
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // gộp các khoảng chồng/nối nhau
  const merged: TimeWindow[] = [];
  for (const w of out) {
    const last = merged[merged.length - 1];
    if (last && w[0] <= last[1]) last[1] = Math.max(last[1], w[1]);
    else merged.push([w[0], w[1]]);
  }
  return merged;
}

/**
 * Giờ bắt đầu sớm nhất ≥ arrive sao cho [start, start+dur] nằm trọn trong một khoảng mở cửa
 * và start ≤ latestStart. Trả -1 nếu không có.
 */
export function earliestFit(
  windows: TimeWindow[],
  arrive: number,
  dur: number,
  latestStart = Infinity,
): number {
  for (const [ws, we] of windows) {
    const s = Math.max(arrive, ws);
    if (s > latestStart) continue;
    if (s + dur <= we) return s;
  }
  return -1;
}

export function isWithinOpening(
  place: Pick<Place, 'openingHours'>,
  weekday: number,
  start: number,
  end: number,
): boolean {
  return openWindows(place, weekday).some(([ws, we]) => ws <= start && end <= we);
}

/** Giao các khoảng mở cửa với [lo, hi]. */
export function clipWindows(windows: TimeWindow[], lo: number, hi: number): TimeWindow[] {
  const out: TimeWindow[] = [];
  for (const [a, b] of windows) {
    const s = Math.max(a, lo);
    const e = Math.min(b, hi);
    if (s < e) out.push([s, e]);
  }
  return out;
}

/**
 * Khoảng thời gian được phép ở tại địa điểm trong ngày: giờ mở cửa ∩ khung bestTime (nếu có)
 * ∩ ban ngày (nếu là thiên nhiên 24/7 không có tag đêm).
 */
export function activityWindows(
  place: Pick<Place, 'openingHours' | 'bestTime' | 'category' | 'tags'>,
  weekday: number,
  dur: number,
): TimeWindow[] {
  let w = openWindows(place, weekday);
  if (place.bestTime) {
    const [s0, e] = BEST_TIME_START[place.bestTime];
    const s = place.bestTime === 'sunset' ? Math.max(s0, SUNSET_STAY_UNTIL - dur) : s0;
    if (s > e) return [];
    w = clipWindows(w, s, e + dur);
  } else if (
    place.category === 'nature' &&
    (!place.openingHours || place.openingHours.length === 0) &&
    !place.tags.includes('dem')
  ) {
    w = clipWindows(w, DAYLIGHT[0], DAYLIGHT[1]);
  }
  return w;
}

/** Đúng khung bestTime (true nếu điểm không có bestTime). Điểm sunset còn phải kết thúc ≥ 17:15 (nếu biết `end`). */
export function fitsBestTime(place: Pick<Place, 'bestTime'>, start: number, end?: number): boolean {
  if (!place.bestTime) return true;
  const [s, e] = BEST_TIME_START[place.bestTime];
  if (place.bestTime === 'sunset' && end !== undefined && end < SUNSET_STAY_UNTIL) return false;
  return start >= s && start <= e;
}

/** Khung một ngày của chuyến (xét pace, giờ đến ngày đầu, giờ về ngày cuối). */
export interface DayFrame {
  /** Giờ rời khách sạn sớm nhất (bình thường). */
  start: number;
  /**
   * Giờ rời sớm nhất nếu ngày có điểm bình minh; null = không cho săn bình minh:
   * ngày đến có arriveTime (kể cả xe đêm < 07:00, chưa nhận phòng) và ngày về (ngày cuối của chuyến ≥ 2 ngày).
   */
  earlyStart: number | null;
  /** Mục cuối phải kết thúc trước giờ này. */
  end: number;
  /** Nếu có: phải về tới khách sạn trước giờ này (giờ về ngày cuối). */
  returnBy?: number;
  /** Các bữa bắt buộc trong ngày (liên tiếp theo thứ tự sáng→trưa→tối). */
  meals: MealSlot[];
}

/** "HH:MM" hợp lệ trong ngày (00:00–23:59) → phút; ngược lại null. */
export function parseClock(v: string | undefined): number | null {
  if (typeof v !== 'string') return null;
  const m = toMin(v);
  return Number.isNaN(m) || m >= 1440 ? null : m;
}

export function dayFrame(req: Pick<TripRequest, 'pace' | 'arriveTime' | 'departTime'>, dayIndex: number, days: number): DayFrame {
  const base = req.pace === 'relaxed' ? RELAXED_START : DAY_START;
  let start = base;
  let earlyStart: number | null = EARLY_START;
  let end = DAY_END;
  let returnBy: number | undefined;
  const arrive = dayIndex === 0 ? parseClock(req.arriveTime) : null;
  const depart = dayIndex === days - 1 ? parseClock(req.departTime) : null;
  if (arrive !== null) {
    start = Math.max(arrive, base);
    earlyStart = null;
  }
  if (days > 1 && dayIndex === days - 1) earlyStart = null;
  if (depart !== null) {
    end = Math.min(DAY_END, depart);
    returnBy = depart;
  }
  const meals: MealSlot[] = [];
  if (start <= 8 * 60 + 30 && end >= 8 * 60 + 45) meals.push('breakfast');
  if (start <= 13 * 60 && end >= 12 * 60 + 45) meals.push('lunch');
  if (start <= 20 * 60 && end >= 19 * 60 + 30) meals.push('dinner');
  return { start, earlyStart, end, returnBy, meals };
}
