import { getCity, travelMinutes, type LatLng } from '@/lib/geo';
import { earliestFit, fmtMin, isValidDate, openWindows, weekdayOf } from '@/lib/planner/time';
import type { DayPlan, FreeSlot, Place, Plan, PlanItem } from '@/lib/types';

/**
 * Hàm thuần phục vụ hiển thị plan ở client (không import gì của server).
 */

export interface SanitizeResult {
  plan: Plan;
  /** placeId có trong plan nhưng không còn trong dữ liệu (link cũ) — đã bỏ khỏi lịch. */
  missingIds: string[];
}

/**
 * Bỏ các mục có placeId không còn tồn tại (vd link chia sẻ cũ sau khi dữ liệu đổi id) và gợi ý không rõ.
 * Không sửa object gốc. Thời gian di chuyển của mục kế tiếp giữ nguyên (chỉ là ước lượng cũ).
 */
export function sanitizePlan(plan: Plan, known: Record<string, Place>): SanitizeResult {
  const missing = new Set<string>();
  const days: DayPlan[] = plan.days.map((d) => {
    const items = d.items.filter((it) => {
      if (Object.prototype.hasOwnProperty.call(known, it.placeId)) return true;
      missing.add(it.placeId);
      return false;
    });
    const out: DayPlan = { ...d, items };
    if (d.freeSlots) {
      out.freeSlots = d.freeSlots.map((f) => {
        if (!f.suggestionIds) return f;
        const s = f.suggestionIds.filter((id) => Object.prototype.hasOwnProperty.call(known, id));
        return { ...f, suggestionIds: s };
      });
    }
    return out;
  });
  return { plan: { ...plan, days }, missingIds: [...missing] };
}

export type TimelineEntry =
  | { kind: 'item'; item: PlanItem; index: number; start: string }
  | { kind: 'free'; slot: FreeSlot; start: string };

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Trộn mục lịch và khoảng "Nghỉ/tự do" theo giờ bắt đầu (khoảng trống đứng trước mục cùng giờ). */
export function timeline(day: DayPlan): TimelineEntry[] {
  const entries: TimelineEntry[] = [
    ...day.items.map((item, index) => ({ kind: 'item' as const, item, index, start: item.start })),
    ...(day.freeSlots ?? []).map((slot) => ({ kind: 'free' as const, slot, start: slot.start })),
  ];
  return entries.sort((a, b) => toMin(a.start) - toMin(b.start) || (a.kind === 'free' ? -1 : 1));
}

/** Thay id địa điểm (dl-xxx) trong câu cảnh báo bằng tên dễ đọc. */
export function humanizeMessage(msg: string, known: Record<string, Place>): string {
  return msg.replace(/\b[a-z]{2,4}-[a-z0-9-]+\b/g, (id) =>
    Object.prototype.hasOwnProperty.call(known, id) ? `“${known[id].name}”` : id,
  );
}

const FRIENDLY_ERROR: Record<string, string> = {
  DAYS_OUT_OF_RANGE: 'Bản thử nghiệm chỉ lên lịch từ 1 đến 5 ngày.',
  NO_PLACES: 'Thành phố này chưa có dữ liệu địa điểm, bạn thử Đà Lạt nhé.',
  INVALID_TIMES: 'Giờ đến / giờ về chưa hợp lý (giờ về phải sau giờ đến).',
  DAY_INFEASIBLE: 'Có ngày không xếp đủ bữa/điểm trong giờ mở cửa và chặng ≤45 phút.',
  FEW_ACTIVITIES: 'Có ngày hơi ít điểm tham quan — bạn có thể thêm sở thích hoặc đổi khu khách sạn.',
  LOCKED_NOT_PLACED: 'Có điểm đã khóa nhưng không xếp được vào lịch.',
  VALIDATION: 'Lịch có chỗ chưa thật chuẩn, bạn kiểm tra lại giờ giấc giúp mình.',
};

/** Thông điệp thân thiện cho một lỗi planner; giữ chi tiết gốc (đã đổi id → tên). */
export function friendlyError(e: { code: string; message: string }, known: Record<string, Place>) {
  return { title: FRIENDLY_ERROR[e.code] ?? 'Có lỗi khi lên lịch.', detail: humanizeMessage(e.message, known) };
}

/** Cảnh báo không trùng với lỗi (planner ghi lỗi vào cả errors lẫn warnings). */
export function extraWarnings(plan: Plan): string[] {
  const errs = new Set((plan.errors ?? []).map((e) => e.message));
  return [...new Set(plan.warnings)].filter((w) => !errs.has(w));
}

/** Các Place mà plan nhắc tới (mục lịch + gợi ý quán) — để server chỉ gửi phần cần cho client. */
export function referencedPlaces(plan: Plan, all: Place[]): Place[] {
  const ids = new Set<string>();
  for (const d of plan.days) {
    for (const it of d.items) ids.add(it.placeId);
    for (const f of d.freeSlots ?? []) for (const s of f.suggestionIds ?? []) ids.add(s);
  }
  return all.filter((p) => ids.has(p.id));
}

export function indexPlaces(places: Place[]): Record<string, Place> {
  const out: Record<string, Place> = {};
  for (const p of places) out[p.id] = p;
  return out;
}

const WEEKDAY = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
/** "2026-12-05" → "Thứ Bảy 05/12" (tính theo UTC để server/client giống nhau). */
export function formatDayDate(date?: string): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const [y, m, d] = date.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAY[wd]} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
}

/** Số điểm bị loại tối đa giữ lại khi xếp lại (API nhận ≤50). Quá thì "trả lại" điểm bị loại sớm nhất. */
export const MAX_EXCLUDED = 40;
export const MAX_LOCKED = 50;

/**
 * Tổng hợp id đã khóa/loại hợp lệ để gửi lại /api/plan. Danh sách loại giữ MAX_EXCLUDED mục MỚI NHẤT;
 * `released` = các điểm bị loại cũ được trả lại (để giao diện báo cho người dùng biết).
 */
export function nextRequestLists(locked: Iterable<string>, excluded: Iterable<string>) {
  const all = [...new Set(excluded)];
  const ex = all.slice(-MAX_EXCLUDED);
  const released = all.slice(0, Math.max(0, all.length - MAX_EXCLUDED));
  const exSet = new Set(ex);
  const lk = [...new Set(locked)].filter((id) => !exSet.has(id)).slice(0, MAX_LOCKED);
  return { lockedIds: lk, excludedIds: ex, released };
}

export interface ReorderResult {
  day: DayPlan;
  /** placeId các mục mà sau khi đổi thứ tự không lọt vào giờ mở cửa của ngày đó. */
  conflicts: string[];
}

/**
 * Đổi chỗ mục lịch `from` → `to` trong một ngày (kéo thả ở client) rồi tính lại giờ:
 * giữ giờ rời khách sạn/bắt đầu ngày cũ, giữ thời lượng từng mục, chặng đi lại ước tính bằng travelMinutes,
 * chờ tới giờ mở cửa nếu đến sớm (khi biết ngày). Khoảng "Nghỉ/tự do" cũ không còn đúng nên bị bỏ.
 * Không sửa object gốc; from/to không hợp lệ hoặc bằng nhau → trả lại đúng `day`.
 */
export function reorderDay(
  day: DayPlan,
  from: number,
  to: number,
  known: Record<string, Place>,
  opts: { city: string; hotel?: LatLng },
): ReorderResult {
  const n = day.items.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return { day, conflicts: [] };
  const order = [...day.items];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);

  const city = getCity(opts.city) ?? { speedKmh: 22, detourFactor: 1.4 };
  const weekday = isValidDate(day.date) ? weekdayOf(day.date) : null;
  const first = day.items[0];
  let clock = toMin(first.start) - (opts.hotel ? first.travelMinFromPrev : 0);
  let prev: LatLng | null = opts.hotel ?? null;
  let total = 0;
  const conflicts: string[] = [];

  const items: PlanItem[] = order.map((it) => {
    const p = known[it.placeId];
    let dur = toMin(it.end) - toMin(it.start);
    if (dur < 0) dur += 1440;
    const travel = p ? (prev ? travelMinutes(prev, p, city) : 0) : it.travelMinFromPrev;
    const arrive = clock + travel;
    let start = arrive;
    if (p && weekday !== null) {
      const fit = earliestFit(openWindows(p, weekday), arrive, dur);
      if (fit < 0) conflicts.push(it.placeId);
      else start = fit;
    }
    clock = start + dur;
    total += travel;
    if (p) prev = p;
    return { ...it, start: fmtMin(start), end: fmtMin(start + dur), travelMinFromPrev: travel };
  });
  if (opts.hotel && prev && prev !== opts.hotel) total += travelMinutes(prev, opts.hotel, city);

  const out: DayPlan = { ...day, items, totalTravelMin: total };
  delete out.freeSlots;
  return { day: out, conflicts };
}

/**
 * Áp lại thứ tự người dùng đã kéo thả (`order` = danh sách placeId) cho một ngày, nếu ngày đó vẫn đúng các
 * điểm ấy (không thêm/bớt). Giờ giấc tính lại như kéo thả (reorderDay). Không áp được → null.
 */
export function applyManualOrder(
  day: DayPlan,
  order: readonly string[],
  known: Record<string, Place>,
  opts: { city: string; hotel?: LatLng },
): ReorderResult | null {
  const ids = day.items.map((it) => it.placeId);
  if (ids.length !== order.length || ids.length === 0) return null;
  const a = [...ids].sort();
  const b = [...order].sort();
  if (a.some((x, i) => x !== b[i]) || new Set(order).size !== order.length) return null;
  if (ids.every((x, i) => x === order[i])) return { day, conflicts: [] };
  let cur = day;
  let conflicts: string[] = [];
  for (let i = 0; i < order.length; i++) {
    const from = cur.items.findIndex((it) => it.placeId === order[i]);
    if (from !== i) {
      const r = reorderDay(cur, from, i, known, opts);
      cur = r.day;
      conflicts = r.conflicts;
    }
  }
  return { day: cur, conflicts };
}
