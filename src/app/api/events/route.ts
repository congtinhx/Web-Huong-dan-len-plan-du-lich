import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { clientHash, findPlace } from '@/lib/trend/client';
import { getCommunityStore } from '@/lib/trend/store';
import { EVENT_TYPES, isEventType } from '@/lib/trend/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(60, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/events — ghi 1 tương tác để tính trend_score.
 * Content-Type: application/json, body ≤2 KB: { placeId: string, type: "keep"|"remove"|"visited"|"save" }
 * 201 → { stored: true }
 * 202 → { stored: false, reason: "no-store" | "store-error" | "no-client-id" }
 *       (chế độ url / store lỗi / máy chủ không xác định được IP người gửi — không phải lỗi của client)
 * Lỗi → { error } 400 (sai dữ liệu) / 404 (placeId không tồn tại) / 413 / 415 / 429 (>60 lần/phút/IP).
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Bạn thao tác quá nhanh, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 2 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { placeId, type } = body as { placeId?: unknown; type?: unknown };
    if (!isEventType(type)) throw new HttpError(400, `Trường "type" phải là một trong: ${EVENT_TYPES.join(', ')}.`);
    if (typeof placeId !== 'string' || !placeId) throw new HttpError(400, 'Thiếu "placeId".');
    const place = findPlace(placeId);
    if (!place) return jsonError(404, 'Địa điểm không tồn tại.');

    const store = getCommunityStore();
    if (!store) return Response.json({ stored: false, reason: 'no-store' }, { status: 202, headers: NO_STORE });
    const client = clientHash(req);
    // Không xác định được người gửi → không ghi (sự kiện không có client bị tính riêng lẻ, dễ bị bơm điểm).
    if (!client) return Response.json({ stored: false, reason: 'no-client-id' }, { status: 202, headers: NO_STORE });
    try {
      await store.addEvent({ placeId: place.id, type, at: new Date().toISOString(), client });
    } catch (e) {
      console.error(`[api/events] lưu (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return Response.json({ stored: false, reason: 'store-error' }, { status: 202, headers: NO_STORE });
    }
    return Response.json({ stored: true }, { status: 201, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
