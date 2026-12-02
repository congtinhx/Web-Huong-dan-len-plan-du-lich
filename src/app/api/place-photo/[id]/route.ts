import { clientKey, createRateLimiter, errorResponse, jsonError } from '@/lib/api/http';
import { fetchGooglePlacePhoto } from '@/lib/api/placePhoto';
import { findPlace, PLACE_ID_RE } from '@/lib/trend/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(60, 60_000);
/** Không cho trình duyệt/CDN giữ lại nội dung Google (điều khoản: không cache photo name/ảnh). */
const NO_STORE = { 'Cache-Control': 'private, max-age=0, no-store' };

/**
 * GET /api/place-photo/<placeId> — ảnh Google Places của địa điểm, gọi lúc hiển thị, KHÔNG lưu.
 * 200 → { photoUri, width, height, attributions: [{ displayName, uri? }] }
 *       (UI phải hiện tên tác giả trong attributions + chữ "Google Maps").
 * 404 → { error }: chưa bật (thiếu GOOGLE_PLACES_KEY hoặc PLACE_PHOTOS_GOOGLE≠1) / id sai hoặc không có /
 *       place không có googlePlaceId / Google không có ảnh.
 * 429 → { error }: quá 60 lần/phút/client hoặc đã chạm PLACE_PHOTOS_DAILY_CAP lượt media hôm nay.
 * 502 → { error }: Google lỗi/timeout.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Quá nhiều yêu cầu ảnh, thử lại sau 1 phút.');
    const { id } = await ctx.params;
    if (!PLACE_ID_RE.test(id)) return jsonError(404, 'Địa điểm không tồn tại.');
    const r = await fetchGooglePlacePhoto(findPlace(id));
    if (!r.ok) return Response.json({ error: r.error }, { status: r.status, headers: NO_STORE });
    return Response.json(r.photo, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
