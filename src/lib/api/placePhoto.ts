import { googlePhotosEnabled } from '@/lib/photos';
import type { Place } from '@/lib/types';

/**
 * Proxy ảnh Google Places (New) cho /api/place-photo/[id] — CHỈ dùng phía server.
 *
 * Điều khoản Google (xem nghien_cuu.md mục 4):
 *  - Không lưu/pre-fetch ảnh, KHÔNG cache photo name (name hết hạn) → mỗi request gọi lại Place Details.
 *  - Phải hiển thị authorAttributions + chữ "Google Maps" (UI làm).
 * Vì vậy module này KHÔNG có cache nào (kể cả bộ nhớ): photoUri cũng là nội dung Google, không chắc
 * được phép giữ lại → bỏ hẳn. Chỉ giữ bộ đếm số lượt gọi media theo ngày (không phải nội dung Google).
 *
 * Key chỉ gửi qua header X-Goog-Api-Key (không nằm trong URL) và không bao giờ đưa vào response/log.
 */

export const PLACES_API_BASE = 'https://places.googleapis.com/v1';
export const MAX_WIDTH_PX = 640;
export const DEFAULT_DAILY_CAP = 200;
const TIMEOUT_MS = 8000;

export interface GoogleAttribution {
  displayName: string;
  /** Link trang tác giả trên Google Maps (chỉ giữ khi là https). */
  uri?: string;
}

export interface GooglePlacePhoto {
  photoUri: string;
  width: number;
  height: number;
  attributions: GoogleAttribution[];
}

export type PlacePhotoResult =
  | { ok: true; photo: GooglePlacePhoto }
  | { ok: false; status: 404 | 429 | 502; error: string };

/** googlePlaceId của Google: chữ, số, '_' và '-'. Chặn mọi ký tự có thể đổi đường dẫn URL upstream. */
const GOOGLE_PLACE_ID_RE = /^[A-Za-z0-9_-]{1,300}$/;
/** photo.name dạng places/<placeId>/photos/<ref>. */
const PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]{1,300}\/photos\/[A-Za-z0-9_-]{1,2000}$/;

/** Trần lượt gọi media/ngày (PLACE_PHOTOS_DAILY_CAP, mặc định 200; giá trị sai → mặc định; 0 = chặn hết). */
export function dailyCap(): number {
  const raw = process.env.PLACE_PHOTOS_DAILY_CAP?.trim();
  if (!raw) return DEFAULT_DAILY_CAP;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
}

// Bộ đếm trong bộ nhớ của 1 instance (serverless: mỗi instance riêng → trần thực tế = cap × số instance;
// muốn chặt hơn cần Redis). Ngày tính theo giờ Việt Nam (UTC+7).
let usage = { day: '', count: 0 };

function vnDay(now: number): string {
  return new Date(now + 7 * 3600_000).toISOString().slice(0, 10);
}

/** Giữ chỗ 1 lượt media; false nếu đã chạm trần hôm nay. */
function reserveMediaCall(now: number): boolean {
  const day = vnDay(now);
  if (usage.day !== day) usage = { day, count: 0 };
  if (usage.count >= dailyCap()) return false;
  usage.count++;
  return true;
}

function capReached(now: number): boolean {
  const day = vnDay(now);
  return usage.day === day && usage.count >= dailyCap();
}

/** Chỉ cho test. */
export function _resetPlacePhotoUsage(): void {
  usage = { day: '', count: 0 };
}

function isHttps(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Xóa key khỏi chuỗi trước khi log (phòng thông báo lỗi upstream/undici chứa key). */
function redact(s: string, key: string): string {
  return key ? s.split(key).join('***') : s;
}

interface RawPhoto {
  name?: unknown;
  widthPx?: unknown;
  heightPx?: unknown;
  authorAttributions?: unknown;
}

function scaledSize(w: unknown, h: unknown): { width: number; height: number } {
  const W = typeof w === 'number' && w > 0 ? w : 0;
  const H = typeof h === 'number' && h > 0 ? h : 0;
  if (!W || !H) return { width: MAX_WIDTH_PX, height: Math.round((MAX_WIDTH_PX * 3) / 4) };
  const width = Math.min(MAX_WIDTH_PX, W);
  return { width, height: Math.max(1, Math.round((H * width) / W)) };
}

function attributionsOf(raw: unknown): GoogleAttribution[] {
  if (!Array.isArray(raw)) return [];
  const out: GoogleAttribution[] = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const { displayName, uri } = a as { displayName?: unknown; uri?: unknown };
    if (typeof displayName !== 'string' || !displayName.trim()) continue;
    out.push(isHttps(uri) ? { displayName: displayName.trim(), uri } : { displayName: displayName.trim() });
  }
  return out;
}

const UPSTREAM_ERROR = 'Không lấy được ảnh từ Google lúc này, thử lại sau nhé.';

/**
 * Lấy ảnh đầu tiên của place từ Google. Thứ tự kiểm tra: cờ bật → place có googlePlaceId hợp lệ
 * → còn trong trần ngày → Place Details (FieldMask: photos) → media (skipHttpRedirect=true).
 */
export async function fetchGooglePlacePhoto(
  place: Place | undefined,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<PlacePhotoResult> {
  if (!googlePhotosEnabled()) return { ok: false, status: 404, error: 'Ảnh Google chưa được bật.' };
  if (!place) return { ok: false, status: 404, error: 'Địa điểm không tồn tại.' };
  const gid = place.googlePlaceId?.trim();
  if (!gid || !GOOGLE_PLACE_ID_RE.test(gid)) return { ok: false, status: 404, error: 'Địa điểm chưa có ảnh Google.' };
  if (capReached(now)) return { ok: false, status: 429, error: 'Đã hết lượt ảnh Google hôm nay, thử lại vào ngày mai.' };

  const key = process.env.GOOGLE_PLACES_KEY?.trim() ?? '';
  const headers = { 'X-Goog-Api-Key': key };
  const fail = (stage: string, detail: string): PlacePhotoResult => {
    console.error(`[api/place-photo] ${stage} lỗi (${place.id}): ${redact(detail, key)}`);
    return { ok: false, status: 502, error: UPSTREAM_ERROR };
  };

  // 1) Place Details, chỉ trường photos (SKU Essentials IDs Only).
  let first: RawPhoto | undefined;
  try {
    const res = await fetchImpl(`${PLACES_API_BASE}/places/${encodeURIComponent(gid)}`, {
      headers: { ...headers, 'X-Goog-FieldMask': 'photos' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return fail('details', `HTTP ${res.status}`);
    const body = (await res.json()) as { photos?: unknown };
    first = Array.isArray(body?.photos) ? (body.photos[0] as RawPhoto | undefined) : undefined;
  } catch (e) {
    return fail('details', String((e as Error)?.message ?? e));
  }
  if (!first || typeof first !== 'object') return { ok: false, status: 404, error: 'Google không có ảnh cho địa điểm này.' };
  const name = first.name;
  if (typeof name !== 'string' || !PHOTO_NAME_RE.test(name)) return fail('details', 'photo.name không hợp lệ');

  // 2) Media (tính phí SKU Place Details Photos) → giữ chỗ trong trần ngày trước khi gọi.
  if (!reserveMediaCall(now)) return { ok: false, status: 429, error: 'Đã hết lượt ảnh Google hôm nay, thử lại vào ngày mai.' };
  let photoUri: unknown;
  try {
    const res = await fetchImpl(`${PLACES_API_BASE}/${name}/media?maxWidthPx=${MAX_WIDTH_PX}&skipHttpRedirect=true`, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return fail('media', `HTTP ${res.status}`);
    photoUri = ((await res.json()) as { photoUri?: unknown })?.photoUri;
  } catch (e) {
    return fail('media', String((e as Error)?.message ?? e));
  }
  if (!isHttps(photoUri)) return fail('media', 'photoUri không hợp lệ');
  if (key && photoUri.includes(key)) return fail('media', 'photoUri chứa key');

  return {
    ok: true,
    photo: { photoUri, ...scaledSize(first.widthPx, first.heightPx), attributions: attributionsOf(first.authorAttributions) },
  };
}
