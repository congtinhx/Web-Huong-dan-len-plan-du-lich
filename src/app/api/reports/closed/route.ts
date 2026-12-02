import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { resetCommunityCache } from '@/lib/trend/applyCommunity';
import { clientHash, closedPolicy, findPlace } from '@/lib/trend/client';
import { reportsSinceMs, resolveClosedStatus } from '@/lib/trend/score';
import { getCommunityStore } from '@/lib/trend/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(10, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_REASON = 200;

/**
 * POST /api/reports/closed — báo "điểm này đã đóng cửa".
 * Content-Type: application/json, body ≤2 KB: { placeId: string, reason?: string (≤200) }
 * Client = HMAC(IP) (không lưu IP thô). Mỗi client tính 1 lần / điểm trong 90 ngày
 * (hết 90 ngày, hoặc sau khi quản trị viên xác nhận "còn mở", client được báo lại).
 * Ẩn điểm (xem closedPolicy / resolveClosedStatus):
 *   - chế độ duyệt (mặc định khi có ADMIN_TOKEN): đủ ngưỡng chỉ vào hàng chờ, quản trị viên quyết định;
 *   - không duyệt: ≥ CLOSED_REPORT_THRESHOLD (mặc định 3) client khác nhau trong 90 ngày → tự ẩn;
 *   - quản trị viên đã xác nhận "còn mở" → không tự ẩn nữa.
 * 201 → { stored: true, duplicate: false, reporters, hidden, pendingReview }
 * 200 → { stored: true, duplicate: true, reporters, hidden, pendingReview }  (client này đã báo trong cửa sổ)
 * 202 → { stored: false, reason: "no-store" | "store-error" | "no-client-id" }
 *       no-client-id: máy chủ không xác định được IP người dùng (self-host thiếu TRUST_PROXY) nên không thể
 *       phân biệt người báo — báo cáo KHÔNG được lưu để tránh một người ẩn được điểm.
 * Lỗi → { error } 400 / 404 (placeId không tồn tại) / 413 / 415 / 429 (>10 lần/phút/IP).
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Bạn gửi quá nhiều báo cáo, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 2 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { placeId, reason } = body as { placeId?: unknown; reason?: unknown };
    if (typeof placeId !== 'string' || !placeId) throw new HttpError(400, 'Thiếu "placeId".');
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > MAX_REASON)) {
      throw new HttpError(400, `"reason" phải là chuỗi tối đa ${MAX_REASON} ký tự.`);
    }
    const place = findPlace(placeId);
    if (!place) return jsonError(404, 'Địa điểm không tồn tại.');

    const store = getCommunityStore();
    if (!store) return Response.json({ stored: false, reason: 'no-store' }, { status: 202, headers: NO_STORE });
    const client = clientHash(req);
    if (!client) return Response.json({ stored: false, reason: 'no-client-id' }, { status: 202, headers: NO_STORE });
    const now = new Date();
    const policy = closedPolicy();
    try {
      const mod = (await store.listModeration()).find((m) => m.placeId === place.id);
      const since = new Date(reportsSinceMs(now, mod, policy.windowDays)).toISOString();
      const clean = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      const { duplicate } = await store.addReport(
        { placeId: place.id, client, at: now.toISOString(), ...(clean ? { reason: clean } : {}) },
        since,
      );
      const st = resolveClosedStatus(await store.listReports(since, place.id), mod ? [mod] : [], now, policy).get(place.id);
      if (!duplicate) resetCommunityCache();
      return Response.json(
        {
          stored: true,
          duplicate,
          reporters: st?.reporters ?? 0,
          hidden: st?.hidden ?? false,
          pendingReview: st?.state === 'pending-review' || (policy.requireReview && !st?.hidden),
        },
        { status: duplicate ? 200 : 201, headers: NO_STORE },
      );
    } catch (e) {
      console.error(`[api/reports/closed] lưu (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return Response.json({ stored: false, reason: 'store-error' }, { status: 202, headers: NO_STORE });
    }
  } catch (e) {
    return errorResponse(e);
  }
}
