import { adminGuard } from '@/lib/api/admin';
import { createRateLimiter, errorResponse, HttpError, hasClientIdentity, jsonError, readJson } from '@/lib/api/http';
import { citiesWithData, loadPlaces } from '@/lib/data';
import { resetCommunityCache } from '@/lib/trend/applyCommunity';
import { closedPolicy, findPlace } from '@/lib/trend/client';
import { resolveClosedStatus } from '@/lib/trend/score';
import { getCommunityStore } from '@/lib/trend/store';
import type { ClosedReport } from '@/lib/trend/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(30, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_NOTE = 200;
const MAX_REASONS = 5;

/**
 * Quản trị địa điểm bị báo đóng cửa. Bảo vệ bằng ADMIN_TOKEN (xem adminGuard). Chế độ url → 503.
 *
 * GET /api/admin/places →
 *   { mode, policy: { threshold, requireReview, windowDays }, clientIdentity: boolean,
 *     places: [{ id, name, area, city }],                      // để chọn placeId khi duyệt link TikTok
 *     reports: [{ placeId, name, reporters, hidden, state, lastAt?, reasons: string[], moderation? }] }
 *   state: 'pending-review' | 'auto-hidden' | 'admin-hidden' | 'admin-visible' | 'reported'
 * POST /api/admin/places { placeId, action: "hide" | "show" | "reset", note? (≤200) }
 *   hide  = xác nhận đã đóng → ẩn khỏi lịch mới;
 *   show  = xác nhận còn mở → bỏ ẩn, không tự ẩn nữa (báo cáo mới chỉ vào hàng chờ);
 *   reset = xoá quyết định → về luật tự động.
 *   → 200 { placeId, state, hidden }
 */
export async function GET(req: Request): Promise<Response> {
  try {
    const denied = adminGuard(req, limiter);
    if (denied) return denied;
    const store = getCommunityStore();
    if (!store) return jsonError(503, 'Máy chủ chưa bật lưu trữ (chế độ url).', { mode: 'url' });
    const now = new Date();
    const policy = closedPolicy();
    const since = new Date(now.getTime() - policy.windowDays * 86_400_000).toISOString();
    let reports: ClosedReport[];
    let moderation;
    try {
      [reports, moderation] = await Promise.all([store.listReports(since), store.listModeration()]);
    } catch (e) {
      console.error(`[api/admin/places] đọc (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return jsonError(502, 'Không đọc được báo cáo lúc này.');
    }
    const statuses = resolveClosedStatus(reports, moderation, now, policy);
    const modBy = new Map(moderation.map((m) => [m.placeId, m]));
    const reasonsBy = new Map<string, string[]>();
    for (const r of [...reports].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
      if (!r.reason) continue;
      const list = reasonsBy.get(r.placeId) ?? [];
      if (list.length < MAX_REASONS) list.push(r.reason);
      reasonsBy.set(r.placeId, list);
    }
    const order: Record<string, number> = { 'pending-review': 0, 'auto-hidden': 1, reported: 2, 'admin-hidden': 3, 'admin-visible': 4 };
    const list = [...statuses.values()]
      .map((st) => ({
        ...st,
        name: findPlace(st.placeId)?.name ?? st.placeId,
        reasons: reasonsBy.get(st.placeId) ?? [],
        ...(modBy.has(st.placeId) ? { moderation: modBy.get(st.placeId) } : {}),
      }))
      .sort((a, b) => order[a.state] - order[b.state] || b.reporters - a.reporters || a.name.localeCompare(b.name, 'vi'));
    const places = citiesWithData()
      .flatMap((c) => loadPlaces(c))
      .map((p) => ({ id: p.id, name: p.name, area: p.area, city: p.city }));
    return Response.json(
      { mode: store.mode, policy, clientIdentity: hasClientIdentity(req), places, reports: list },
      { headers: NO_STORE },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const denied = adminGuard(req, limiter);
    if (denied) return denied;
    const store = getCommunityStore();
    if (!store) return jsonError(503, 'Máy chủ chưa bật lưu trữ (chế độ url).', { mode: 'url' });
    const body = await readJson(req, 2 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { placeId, action, note } = body as { placeId?: unknown; action?: unknown; note?: unknown };
    const place = findPlace(placeId);
    if (!place) throw new HttpError(400, '"placeId" phải là một địa điểm có thật.');
    if (action !== 'hide' && action !== 'show' && action !== 'reset') {
      throw new HttpError(400, '"action" phải là hide, show hoặc reset.');
    }
    if (note !== undefined && (typeof note !== 'string' || note.length > MAX_NOTE)) {
      throw new HttpError(400, `"note" phải là chuỗi tối đa ${MAX_NOTE} ký tự.`);
    }
    const cleanNote = typeof note === 'string' ? note.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
    const now = new Date();
    try {
      if (action === 'reset') await store.clearModeration(place.id);
      else {
        await store.setModeration({
          placeId: place.id,
          status: action === 'hide' ? 'hidden' : 'visible',
          at: now.toISOString(),
          ...(cleanNote ? { note: cleanNote } : {}),
        });
      }
      resetCommunityCache();
      const policy = closedPolicy();
      const since = new Date(now.getTime() - policy.windowDays * 86_400_000).toISOString();
      const [reports, moderation] = await Promise.all([store.listReports(since, place.id), store.listModeration()]);
      const st = resolveClosedStatus(reports, moderation.filter((m) => m.placeId === place.id), now, policy).get(place.id);
      return Response.json(
        { placeId: place.id, state: st?.state ?? 'none', hidden: st?.hidden ?? false },
        { headers: NO_STORE },
      );
    } catch (e) {
      console.error(`[api/admin/places] cập nhật (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return jsonError(502, 'Không cập nhật được lúc này.');
    }
  } catch (e) {
    return errorResponse(e);
  }
}
