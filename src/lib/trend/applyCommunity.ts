/**
 * Tầng gọi planner: gắn trend_score và loại điểm bị báo đóng cửa TRƯỚC khi generatePlan.
 * (Không sửa src/lib/planner/*: planner đọc trend qua `PlannerOptions.trendScores: Record<placeId, number>`,
 *  chuẩn hoá theo max, chỉ dùng giá trị > 0.)
 */
import type { Place } from '@/lib/types';
import {
  approvedLinkSignals,
  CLOSED_REPORT_THRESHOLD,
  CLOSED_REPORT_WINDOW_DAYS,
  computeTrendScores,
  resolveClosedStatus,
  TREND_LOOKBACK_DAYS,
  type ClosedPolicy,
} from './score';
import { getCommunityStore } from './store';
import { EMPTY_SIGNALS, type CommunitySignals } from './types';

export interface CommunityApplied {
  /** Places còn hiển thị (đã bỏ điểm bị ẩn). */
  places: Place[];
  /** Đúng tên trường planner đọc (`opts.trendScores`); undefined khi không có tín hiệu dương. */
  trendScores: Record<string, number> | undefined;
  hiddenIds: string[];
}

/** Chính sách mặc định (không duyệt, ngưỡng 3) — server truyền closedPolicy() đọc từ env. */
export const DEFAULT_CLOSED_POLICY: ClosedPolicy = Object.freeze({
  threshold: CLOSED_REPORT_THRESHOLD,
  requireReview: false,
  windowDays: CLOSED_REPORT_WINDOW_DAYS,
});

/** Hàm thuần. */
export function applyCommunity(
  places: readonly Place[],
  signals: CommunitySignals,
  now: Date = new Date(),
  policy: ClosedPolicy = DEFAULT_CLOSED_POLICY,
): CommunityApplied {
  const hidden = new Set<string>();
  for (const st of resolveClosedStatus(signals.reports, signals.moderation, now, policy).values()) {
    if (st.hidden) hidden.add(st.placeId);
  }
  const visible = hidden.size ? places.filter((p) => !hidden.has(p.id)) : places.slice();
  const raw = computeTrendScores(signals.events, signals.approvedLinks, now);
  const trendScores: Record<string, number> = {};
  let any = false;
  for (const p of visible) {
    const v = raw[p.id];
    if (Number.isFinite(v) && v > 0) {
      trendScores[p.id] = Math.round(v * 1e4) / 1e4;
      any = true;
    }
  }
  return {
    places: visible,
    trendScores: any ? trendScores : undefined,
    hiddenIds: places.filter((p) => hidden.has(p.id)).map((p) => p.id),
  };
}

/**
 * Bỏ điểm bị ẩn khỏi lockedIds (để planner không báo nhầm "không tồn tại") và trả thông báo cho người dùng.
 * Hàm thuần; req gốc không bị sửa. plan.request vẫn là req đã lọc.
 */
export function dropHiddenLocks<R extends { lockedIds?: string[] }>(
  req: R,
  hiddenIds: readonly string[],
  places: readonly Place[] = [],
): { req: R; notices: string[] } {
  if (!hiddenIds.length || !req.lockedIds?.length) return { req, notices: [] };
  const hidden = new Set(hiddenIds);
  const dropped = req.lockedIds.filter((id) => hidden.has(id));
  if (!dropped.length) return { req, notices: [] };
  const name = (id: string) => places.find((p) => p.id === id)?.name ?? id;
  return {
    req: { ...req, lockedIds: req.lockedIds.filter((id) => !hidden.has(id)) },
    notices: dropped.map((id) => `"${name(id)}" được nhiều người báo đã đóng cửa nên tạm ẩn khỏi lịch trình.`),
  };
}

// ------------------------------------------------------------- đọc từ store (server)

const LOAD_TIMEOUT_MS = 2000;
const CACHE_TTL_MS = 60_000;
let cache: { key: string; at: number; data: CommunitySignals } | null = null;

/** Xoá cache (cho test / sau khi admin duyệt). */
export function resetCommunityCache(): void {
  cache = null;
}

/**
 * Đọc tín hiệu từ store. Không có store (chế độ url), lỗi hoặc quá 2 s → tín hiệu rỗng
 * (không bao giờ chặn việc sinh lịch trình). Supabase được cache 60 s / instance.
 */
export async function loadCommunitySignals(now: Date = new Date()): Promise<CommunitySignals> {
  let store;
  try {
    store = getCommunityStore();
  } catch {
    return EMPTY_SIGNALS;
  }
  if (!store) return EMPTY_SIGNALS;
  const key = store.mode;
  if (store.mode === 'supabase' && cache && cache.key === key && now.getTime() - cache.at < CACHE_TTL_MS) {
    return cache.data;
  }
  const DAY = 86_400_000;
  const eventsSince = new Date(now.getTime() - TREND_LOOKBACK_DAYS * DAY).toISOString();
  const reportsSince = new Date(now.getTime() - CLOSED_REPORT_WINDOW_DAYS * DAY).toISOString();
  const work = (async (): Promise<CommunitySignals> => {
    const [events, links, reports, moderation] = await Promise.all([
      store.listEvents(eventsSince),
      store.listLinks('approved'),
      store.listReports(reportsSince),
      store.listModeration(),
    ]);
    return {
      events,
      approvedLinks: approvedLinkSignals(links),
      reports,
      moderation,
    };
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = await Promise.race([
      work,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error('quá thời gian chờ')), LOAD_TIMEOUT_MS);
      }),
    ]);
    if (store.mode === 'supabase') cache = { key, at: now.getTime(), data };
    return data;
  } catch (e) {
    work.catch(() => {});
    console.error(`[trend] không đọc được tín hiệu cộng đồng (${store.mode}): ${(e as Error)?.message}`);
    return EMPTY_SIGNALS;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
