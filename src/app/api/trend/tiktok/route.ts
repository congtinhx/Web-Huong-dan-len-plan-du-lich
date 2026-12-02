import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { clientHash, findPlace, placesForGuess } from '@/lib/trend/client';
import { guessPlaceId } from '@/lib/trend/match';
import { getCommunityStore } from '@/lib/trend/store';
import { lookupTikTok, parseTikTokUrl } from '@/lib/trend/tiktok';
import type { TikTokLink } from '@/lib/trend/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(5, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };

function publicLink(l: Omit<TikTokLink, 'id' | 'client'> & { id?: string; client?: string }) {
  const { client: _client, ...rest } = l;
  void _client;
  const guessed = rest.guessedPlaceId ? findPlace(rest.guessedPlaceId) : undefined;
  return { ...rest, guessedPlaceName: guessed?.name };
}

/**
 * POST /api/trend/tiktok — dán link TikTok → hàng chờ duyệt (status "pending"). KHÔNG tự công bố.
 * Content-Type: application/json, body ≤4 KB: { url: string, city?: string }
 *   (tùy chọn) hint?: string ≤120 — tên quán/điểm do người gửi nhập, dùng để đoán placeId khi oEmbed không có title.
 *   url chỉ nhận https://www.tiktok.com/@<user>/video/<id> hoặc https://vm.tiktok.com/<mã>/
 * oEmbed (timeout 5 s) chỉ là nguồn metadata phụ: lỗi/không mạng vẫn lưu với meta rỗng (metaOk:false).
 * 201 → { stored: true, duplicate: false, link }
 * 200 → { stored: true, duplicate: true, link }   (đã có trong hàng chờ / đã duyệt — kiểm TRƯỚC khi gọi oEmbed)
 * 202 → { stored: false, reason: "no-store" | "store-error", link }  (link: bản xem trước, không có id)
 * link = { id, url, videoId?, author?, title?, authorName?, hint?, metaOk, guessedPlaceId?, guessedPlaceName?, status, createdAt }
 * Lỗi → { error } 400 (link không hợp lệ) / 413 / 415 / 429 (>5 lần/phút/IP).
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Bạn gửi quá nhiều link, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 4 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    const { url, city, hint } = body as { url?: unknown; city?: unknown; hint?: unknown };
    const parsed = parseTikTokUrl(url);
    if (!parsed) {
      throw new HttpError(
        400,
        'Link TikTok không hợp lệ. Chỉ nhận https://www.tiktok.com/@ten/video/<số> hoặc https://vm.tiktok.com/<mã>/.',
      );
    }
    if (city !== undefined && (typeof city !== 'string' || city.length > 40)) throw new HttpError(400, '"city" không hợp lệ.');
    if (hint !== undefined && (typeof hint !== 'string' || hint.length > 120)) {
      throw new HttpError(400, '"hint" phải là chuỗi tối đa 120 ký tự.');
    }
    const cleanHint = typeof hint === 'string' ? hint.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';

    const store = getCommunityStore();
    // Kiểm trùng TRƯỚC khi gọi oEmbed: link đã có trong hàng chờ/đã duyệt → trả luôn, không tốn request ra ngoài.
    // (Link vm.* đã được giải thành link đầy đủ lúc lưu thì chỉ bắt trùng được qua url rút gọn nếu lần trước chưa giải được.)
    if (store) {
      try {
        const existing = await store.findLink({
          url: parsed.url,
          ...(parsed.kind === 'full' ? { videoId: parsed.videoId } : {}),
        });
        if (existing) {
          return Response.json({ stored: true, duplicate: true, link: publicLink(existing) }, { status: 200, headers: NO_STORE });
        }
      } catch (e) {
        // Store đọc lỗi → đi tiếp như cũ (addLink bên dưới sẽ báo store-error nếu vẫn lỗi).
        console.warn(`[api/trend/tiktok] kiểm trùng (${store.mode}) lỗi: ${(e as Error)?.message}`);
      }
    }

    const look = await lookupTikTok(parsed);
    if (!look.ok && look.error) console.warn(`[api/trend/tiktok] oEmbed không dùng được: ${look.error}`);
    const full = parsed.kind === 'full' ? parsed : look.resolved;
    const title = look.meta.title;
    const pool = placesForGuess(city as string | undefined);
    const guessedPlaceId = guessPlaceId(title, pool) ?? guessPlaceId(cleanHint || undefined, pool);
    const draft: Omit<TikTokLink, 'id'> = {
      url: full?.url ?? parsed.url,
      metaOk: look.ok,
      status: 'pending',
      createdAt: new Date().toISOString(),
      ...(clientHash(req) ? { client: clientHash(req) } : {}),
      ...(full?.videoId ?? look.meta.videoId ? { videoId: full?.videoId ?? look.meta.videoId } : {}),
      ...(full?.author ? { author: full.author } : {}),
      ...(title ? { title } : {}),
      ...(look.meta.authorName ? { authorName: look.meta.authorName } : {}),
      ...(cleanHint ? { hint: cleanHint } : {}),
      ...(guessedPlaceId ? { guessedPlaceId } : {}),
    };

    if (!store) {
      return Response.json({ stored: false, reason: 'no-store', link: publicLink(draft) }, { status: 202, headers: NO_STORE });
    }
    try {
      const { link, duplicate } = await store.addLink(draft);
      return Response.json(
        { stored: true, duplicate, link: publicLink(link) },
        { status: duplicate ? 200 : 201, headers: NO_STORE },
      );
    } catch (e) {
      console.error(`[api/trend/tiktok] lưu (${store.mode}) thất bại: ${(e as Error)?.message}`);
      return Response.json({ stored: false, reason: 'store-error', link: publicLink(draft) }, { status: 202, headers: NO_STORE });
    }
  } catch (e) {
    return errorResponse(e);
  }
}
