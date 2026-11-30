import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { resetCommunityCache } from '@/lib/trend/applyCommunity';
import { clientHash, findPlace } from '@/lib/trend/client';
import { CLOSED_REPORT_THRESHOLD, CLOSED_REPORT_WINDOW_DAYS, closedReporters } from '@/lib/trend/score';
import { getCommunityStore } from '@/lib/trend/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(10, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_REASON = 200;

/**
 * POST /api/reports/closed — báo "điểm này đã đóng cửa".
 * Content-Type: application/json, body ≤2 KB: { placeId: string, reason?: string (≤200) }
 * Client = HMAC(IP) (không lưu IP thô). Mỗi client chỉ tính 1 lần / điểm.
 * Khi ≥2 client khác nhau báo trong 90 ngày → điểm bị ẩn khỏi kết quả /api/plan.
 * 201 → { stored: true, duplicate: false, reporters, hidden }
 * 200 → { stored: true, duplicate: true, reporters, hidden }  (client này đã báo rồi)
 * 202 → { stored: false, reason: "no-store" | "store-error" }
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
    const now = new Date();
    try {
      const clean = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
      const { duplicate } = await store.addReport({
        placeId: place.id,
        client: clientHash(req),
        at: now.toISOString(),
        ...(clean ? { reason: clean } : {}),
      });
      const since = new Date(now.getTime() - CLOSED_REPORT_WINDOW_DAYS * 86_400_000).toISOString();
      const reporters = closedReporters(await store.listReports(since, place.id), now).get(place.id) ?? 0;
      const hidden = reporters >= CLOSED_REPORT_THRESHOLD;
      if (!duplicate) resetCommunityCache();
      return Response.json(
        { stored: true, duplicate, reporters, hidden },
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
