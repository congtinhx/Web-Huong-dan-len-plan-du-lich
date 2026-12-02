import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { isUnsplashDownloadUrl } from '@/lib/photoDisplay';
import { loadPhotos } from '@/lib/photos';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const perClient = createRateLimiter(30, 60_000);
/** Trần chung để không đốt hạn mức Unsplash (demo: 50 lượt/giờ) khi bị spam nhiều IP. */
const globalLimit = createRateLimiter(300, 10 * 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };
const TIMEOUT_MS = 5000;

/**
 * POST /api/photo-download — báo Unsplash "đã dùng ảnh" (API Guidelines: gọi download_location khi ảnh hiển thị).
 * Body JSON ≤1 KB: { placeId: string }. Client KHÔNG gửi URL: server lấy downloadLocation trong
 * data/place-photos.json (đã kiểm tra), và chỉ gọi khi host là api.unsplash.com. Key ở server (UNSPLASH_ACCESS_KEY).
 * 202 → { tracked: true } | { tracked: false, reason: "no-key" | "upstream-error" }
 * 400 sai dữ liệu · 404 placeId không có ảnh Unsplash · 413/415 · 429 quá nhanh.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!perClient(clientKey(req))) return jsonError(429, 'Bạn thao tác quá nhanh, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { placeId } = body as { placeId?: unknown };
    if (typeof placeId !== 'string' || !placeId || placeId.length > 200) throw new HttpError(400, 'Thiếu "placeId".');

    const photos = loadPhotos();
    const photo = Object.prototype.hasOwnProperty.call(photos, placeId) ? photos[placeId] : undefined;
    if (!photo || photo.source !== 'unsplash' || !isUnsplashDownloadUrl(photo.downloadLocation))
      return jsonError(404, 'Địa điểm không có ảnh Unsplash.');

    const key = process.env.UNSPLASH_ACCESS_KEY?.trim();
    if (!key) return Response.json({ tracked: false, reason: 'no-key' }, { status: 202, headers: NO_STORE });
    if (!globalLimit('all')) return jsonError(429, 'Máy chủ đang bận, thử lại sau.');

    try {
      const res = await fetch(photo.downloadLocation, {
        headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      console.error(`[api/photo-download] Unsplash lỗi: ${(e as Error)?.message}`);
      return Response.json({ tracked: false, reason: 'upstream-error' }, { status: 202, headers: NO_STORE });
    }
    return Response.json({ tracked: true }, { status: 202, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
