/**
 * trend_score nội bộ + quy tắc ẩn điểm bị báo đóng cửa. Hàm thuần, không I/O.
 *
 * trend_score(place) = Σ w(tín hiệu) · 0.5^(tuổi_ngày / 45)
 *   keep +1, save +2, visited +3, remove −2, link TikTok đã duyệt +4.
 * - Tín hiệu có thời điểm ở tương lai (lệch đồng hồ) coi như tuổi 0 (không được nhân >1).
 * - Chống spam: với cùng (client, placeId, type) chỉ tính sự kiện MỚI NHẤT.
 * - Sự kiện không có client (dữ liệu cũ) được tính riêng lẻ.
 */
import type { ApprovedLinkSignal, ClosedReport, CommunityEvent, EventType, TikTokLink } from './types';

export const TREND_HALF_LIFE_DAYS = 45;
const DAY_MS = 86_400_000;

export const EVENT_WEIGHTS: Readonly<Record<EventType, number>> = Object.freeze({
  keep: 1,
  save: 2,
  visited: 3,
  remove: -2,
});
export const APPROVED_TIKTOK_WEIGHT = 4;

/** Số báo cáo đóng cửa (từ client khác nhau) để ẩn điểm. */
export const CLOSED_REPORT_THRESHOLD = 2;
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
