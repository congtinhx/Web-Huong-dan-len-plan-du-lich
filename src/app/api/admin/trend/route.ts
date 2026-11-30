import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { resetCommunityCache } from '@/lib/trend/applyCommunity';
import { adminToken, findPlace, isAdmin } from '@/lib/trend/client';
import { getCommunityStore, LINK_ID_RE } from '@/lib/trend/store';
import type { LinkStatus, TikTokLink } from '@/lib/trend/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(30, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Duyệt hàng chờ link TikTok. Bảo vệ bằng env ADMIN_TOKEN (≥16 ký tự):
 *   header `Authorization: Bearer <ADMIN_TOKEN>` (hoặc `x-admin-token`).
 * Không có ADMIN_TOKEN → 404 (tính năng tắt). Sai token → 401. Chế độ url → 503.
 *
 * GET  /api/admin/trend?status=pending|approved|rejected|all  → { links: TikTokLink[] }
 * POST /api/admin/trend  { id, action: "approve"|"reject", placeId? }
 *   approve cần placeId (gửi kèm hoặc lấy guessedPlaceId), phải tồn tại → 200 { link }
 *   400 sai dữ liệu / 404 không có link.
 */
function guard(req: Request): Response | null {
  const token = adminToken();
  if (!token) return jsonError(404, 'Tính năng duyệt chưa bật (thiếu ADMIN_TOKEN).');
  if (!limiter(clientKey(req))) return jsonError(429, 'Quá nhiều yêu cầu, thử lại sau 1 phút.');
  if (!isAdmin(req, token)) return jsonError(401, 'Sai hoặc thiếu token quản trị.');
  return null;
}

function strip(l: TikTokLink) {
  const { client: _c, ...rest } = l;
  void _c;
  return { ...rest, placeName: l.placeId ? findPlace(l.placeId)?.name : undefined, guessedPlaceName: l.guessedPlaceId ? findPlace(l.guessedPlaceId)?.name : undefined };
}

export async function GET(req: Request): Promise<Response> {
  try {
    const denied = guard(req);
    if (denied) return denied;
    const store = getCommunityStore();
    if (!store) return jsonError(503, 'Máy chủ chưa bật lưu trữ (chế độ url).', { mode: 'url' });
    const s = new URL(req.url).searchParams.get('status') ?? 'pending';
    if (!['pending', 'approved', 'rejected', 'all'].includes(s)) throw new HttpError(400, 'status không hợp lệ.');
    try {
      const links = await store.listLinks(s === 'all' ? undefined : (s as LinkStatus));
      return Response.json({ mode: store.mode, links: links.map(strip) }, { headers: NO_STORE });
    } catch (e) {
      console.error(`[api/admin/trend] đọc (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return jsonError(502, 'Không đọc được hàng chờ lúc này.');
    }
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const denied = guard(req);
    if (denied) return denied;
    const store = getCommunityStore();
    if (!store) return jsonError(503, 'Máy chủ chưa bật lưu trữ (chế độ url).', { mode: 'url' });
    const body = await readJson(req, 2 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { id, action, placeId } = body as { id?: unknown; action?: unknown; placeId?: unknown };
    if (typeof id !== 'string' || !LINK_ID_RE.test(id)) throw new HttpError(400, '"id" không hợp lệ.');
    if (action !== 'approve' && action !== 'reject') throw new HttpError(400, '"action" phải là approve hoặc reject.');

    try {
      let finalPlace: string | undefined;
      if (action === 'approve') {
        let pid = placeId;
        if (pid === undefined) {
          const cur = (await store.listLinks()).find((l) => l.id === id);
          if (!cur) return jsonError(404, 'Không tìm thấy link.');
          pid = cur.guessedPlaceId;
        }
        const place = findPlace(pid);
        if (!place) throw new HttpError(400, 'Duyệt cần "placeId" của một địa điểm có thật.');
        finalPlace = place.id;
      }
      const link = await store.reviewLink(id, action === 'approve' ? 'approved' : 'rejected', finalPlace);
      if (!link) return jsonError(404, 'Không tìm thấy link.');
      resetCommunityCache();
      return Response.json({ link: strip(link) }, { headers: NO_STORE });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error(`[api/admin/trend] duyệt (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return jsonError(502, 'Không cập nhật được hàng chờ lúc này.');
    }
  } catch (e) {
    return errorResponse(e);
  }
}
