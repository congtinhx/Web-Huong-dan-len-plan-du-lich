/**
 * trend_score nội bộ + quy tắc ẩn điểm bị báo đóng cửa. Hàm thuần, không I/O.
 *
 * trend_score(place) = Σ w(tín hiệu) · 0.5^(tuổi_ngày / 45)
 *   keep +1, save +2, visited +3, remove −2, link TikTok đã duyệt +4.
 * - Tín hiệu có thời điểm ở tương lai (lệch đồng hồ) coi như tuổi 0 (không được nhân >1).
 * - Chống spam: với cùng (client, placeId, type) chỉ tính sự kiện MỚI NHẤT.
 * - Sự kiện không có client (dữ liệu cũ) được tính riêng lẻ.
 */
import type { ApprovedLinkSignal, ClosedReport, CommunityEvent, EventType, PlaceModeration, TikTokLink } from './types';

export const TREND_HALF_LIFE_DAYS = 45;
const DAY_MS = 86_400_000;

export const EVENT_WEIGHTS: Readonly<Record<EventType, number>> = Object.freeze({
  keep: 1,
  save: 2,
  visited: 3,
  remove: -2,
});
export const APPROVED_TIKTOK_WEIGHT = 4;

/**
 * Số báo cáo đóng cửa (từ client khác nhau) để TỰ ĐỘNG ẩn điểm khi không bật chế độ duyệt.
 * Mặc định 3 (trước là 2: chỉ cần wifi + 4G là ẩn được quán của người khác). Đổi bằng env CLOSED_REPORT_THRESHOLD.
 */
export const CLOSED_REPORT_THRESHOLD = 3;
export const MIN_CLOSED_REPORT_THRESHOLD = 2;
export const MAX_CLOSED_REPORT_THRESHOLD = 50;
/** Báo cáo cũ hơn số ngày này không còn tính (quán có thể mở lại). */
export const CLOSED_REPORT_WINDOW_DAYS = 90;
/** Tín hiệu cũ hơn ~6 half-life (<1.6%) bỏ qua khi đọc từ store. */
export const TREND_LOOKBACK_DAYS = 270;

/** Hệ số giảm theo tuổi: 1 lúc mới, 0.5 sau 45 ngày, 0.25 sau 90 ngày... */
export function decayFactor(at: string | number | Date, now: Date, halfLifeDays = TREND_HALF_LIFE_DAYS): number {
  const t = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(t)) return 0;
  const ageDays = Math.max(0, (now.getTime() - t) / DAY_MS);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

/** Bỏ trùng (client, placeId, type): giữ sự kiện mới nhất. */
export function dedupeEvents(events: readonly CommunityEvent[]): CommunityEvent[] {
  const latest = new Map<string, CommunityEvent>();
  const anonymous: CommunityEvent[] = [];
  for (const e of events) {
    if (!e.client) {
      anonymous.push(e);
      continue;
    }
    const k = `${e.client}\u0000${e.placeId}\u0000${e.type}`;
    const prev = latest.get(k);
    if (!prev || Date.parse(e.at) > Date.parse(prev.at)) latest.set(k, e);
  }
  return [...latest.values(), ...anonymous];
}

/**
 * trend_score theo placeId. Có thể âm (nhiều "remove"); planner chỉ dùng giá trị > 0.
 * Chỉ trả về placeId có ít nhất 1 tín hiệu hợp lệ.
 */
export function computeTrendScores(
  events: readonly CommunityEvent[],
  approvedLinks: readonly ApprovedLinkSignal[],
  now: Date,
  halfLifeDays = TREND_HALF_LIFE_DAYS,
): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  const add = (placeId: string, v: number) => {
    if (!placeId || !Number.isFinite(v) || v === 0) return;
    out[placeId] = (out[placeId] ?? 0) + v;
  };
  for (const e of dedupeEvents(events)) {
    const w = EVENT_WEIGHTS[e.type];
    if (w === undefined) continue;
    add(e.placeId, w * decayFactor(e.at, now, halfLifeDays));
  }
  for (const l of approvedLinks) add(l.placeId, APPROVED_TIKTOK_WEIGHT * decayFactor(l.at, now, halfLifeDays));
  return { ...out };
}

/**
 * Link đã duyệt → tín hiệu trend. Mốc decay = lúc DUYỆT (`reviewedAt`), fallback `createdAt` (dữ liệu cũ),
 * để link nằm chờ lâu không bị "già" ngay khi vừa được duyệt. Bỏ link chưa duyệt / không có placeId.
 */
export function approvedLinkSignals(links: readonly TikTokLink[]): ApprovedLinkSignal[] {
  const out: ApprovedLinkSignal[] = [];
  for (const l of links) {
    if (!l || l.status !== 'approved' || !l.placeId) continue;
    const reviewed = l.reviewedAt && Number.isFinite(Date.parse(l.reviewedAt)) ? l.reviewedAt : undefined;
    out.push({ placeId: l.placeId, at: reviewed ?? l.createdAt });
  }
  return out;
}

/** Số client khác nhau đã báo đóng cửa theo placeId (trong cửa sổ thời gian). */
export function closedReporters(
  reports: readonly ClosedReport[],
  now: Date,
  windowDays = CLOSED_REPORT_WINDOW_DAYS,
): Map<string, number> {
  const since = now.getTime() - windowDays * DAY_MS;
  const byPlace = new Map<string, Set<string>>();
  for (const r of reports) {
    if (!r.placeId || !r.client) continue;
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || t < since) continue;
    let s = byPlace.get(r.placeId);
    if (!s) byPlace.set(r.placeId, (s = new Set()));
    s.add(r.client);
  }
  return new Map([...byPlace].map(([k, s]) => [k, s.size]));
}

/** placeId bị ẩn: ≥ threshold client khác nhau báo đóng cửa trong cửa sổ. */
export function hiddenPlaceIds(
  reports: readonly ClosedReport[],
  now: Date,
  threshold = CLOSED_REPORT_THRESHOLD,
  windowDays = CLOSED_REPORT_WINDOW_DAYS,
): Set<string> {
  const out = new Set<string>();
  for (const [id, n] of closedReporters(reports, now, windowDays)) if (n >= threshold) out.add(id);
  return out;
}

// ------------------------------------------------------------- kiểm duyệt báo đóng cửa

export interface ClosedPolicy {
  /** Số client khác nhau để tự ẩn (khi không cần duyệt). */
  threshold: number;
  /** true = chỉ ẩn khi quản trị viên xác nhận; báo cáo chỉ vào hàng chờ. */
  requireReview: boolean;
  windowDays: number;
}

export type ClosedState =
  /** Quản trị viên xác nhận đã đóng. */
  | 'admin-hidden'
  /** Quản trị viên xác nhận còn mở (không tự ẩn nữa). */
  | 'admin-visible'
  /** Đủ ngưỡng, tự ẩn (chế độ không duyệt). */
  | 'auto-hidden'
  /** Đủ ngưỡng nhưng đang chờ quản trị viên duyệt. */
  | 'pending-review'
  /** Có báo cáo nhưng chưa đủ ngưỡng. */
  | 'reported';

export interface ClosedStatus {
  placeId: string;
  /** Số client khác nhau đang được tính (trong cửa sổ, sau quyết định "còn mở" gần nhất). */
  reporters: number;
  hidden: boolean;
  state: ClosedState;
  /** Báo cáo mới nhất (ISO) được tính. */
  lastAt?: string;
}

/** Mốc bắt đầu tính báo cáo của một điểm: đầu cửa sổ, hoặc sau quyết định gần nhất của quản trị viên nếu muộn hơn. */
export function reportsSinceMs(now: Date, mod: PlaceModeration | undefined, windowDays = CLOSED_REPORT_WINDOW_DAYS): number {
  const win = now.getTime() - windowDays * DAY_MS;
  const t = mod ? Date.parse(mod.at) : NaN;
  return Number.isFinite(t) && t > win ? t : win;
}

/**
 * Trạng thái ẩn/hiện của mọi điểm có báo cáo hoặc có quyết định quản trị (hàm thuần):
 *  - quyết định 'hidden'  → ẩn (admin-hidden);
 *  - quyết định 'visible' → không ẩn; báo cáo sau quyết định vẫn đếm để hiện trong hàng chờ (admin-visible);
 *  - không có quyết định  → đếm client khác nhau trong cửa sổ; đủ ngưỡng thì ẩn ngay (auto-hidden)
 *    hoặc chờ duyệt (pending-review) nếu requireReview.
 */
export function resolveClosedStatus(
  reports: readonly ClosedReport[],
  moderation: readonly PlaceModeration[] | undefined,
  now: Date,
  policy: ClosedPolicy,
): Map<string, ClosedStatus> {
  const mods = new Map<string, PlaceModeration>();
  for (const m of moderation ?? []) {
    if (!m?.placeId || (m.status !== 'hidden' && m.status !== 'visible')) continue;
    const prev = mods.get(m.placeId);
    if (!prev || Date.parse(m.at) > Date.parse(prev.at)) mods.set(m.placeId, m);
  }
  const byPlace = new Map<string, { clients: Set<string>; last: number }>();
  for (const r of reports) {
    if (!r?.placeId || !r.client) continue;
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || t < reportsSinceMs(now, mods.get(r.placeId), policy.windowDays)) continue;
    let e = byPlace.get(r.placeId);
    if (!e) byPlace.set(r.placeId, (e = { clients: new Set(), last: t }));
    e.clients.add(r.client);
    if (t > e.last) e.last = t;
  }
  const out = new Map<string, ClosedStatus>();
  for (const id of new Set([...byPlace.keys(), ...mods.keys()])) {
    const e = byPlace.get(id);
    const n = e?.clients.size ?? 0;
    const mod = mods.get(id);
    let state: ClosedState;
    if (mod?.status === 'hidden') state = 'admin-hidden';
    else if (mod?.status === 'visible') state = 'admin-visible';
    else if (n >= policy.threshold) state = policy.requireReview ? 'pending-review' : 'auto-hidden';
    else state = 'reported';
    if (state === 'reported' && n === 0) continue;
    out.set(id, {
      placeId: id,
      reporters: n,
      hidden: state === 'admin-hidden' || state === 'auto-hidden',
      state,
      ...(e ? { lastAt: new Date(e.last).toISOString() } : {}),
    });
  }
  return out;
}
