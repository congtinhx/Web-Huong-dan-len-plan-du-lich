import type { Category, Place, PlacePhoto, PhotoSource } from '@/lib/types';
import { CATEGORY } from '@/components/meta';

/**
 * Logic hiển thị ảnh địa điểm — THUẦN, không import dữ liệu (JSON địa điểm/ảnh),
 * nên dùng được trong Client Component mà không kéo data/places/*.json vào bundle client.
 * `@/lib/photos` re-export các hàm credit/nhãn ở đây và thêm loadPhotos()/photoFor() (có dữ liệu).
 */

const SOURCE_NAME: Record<PhotoSource, string> = {
  commons: 'Wikimedia Commons',
  pexels: 'Pexels',
  unsplash: 'Unsplash',
  override: '',
};

export interface PhotoChoice {
  /**
   * Ảnh trong file để hiển thị. Khi useGoogle = true, đây là ảnh minh họa dự phòng
   * (dùng nếu proxy Google lỗi); có thể undefined.
   */
  photo?: PlacePhoto;
  /** Thử ảnh Google qua /api/place-photo/[id] trước. */
  useGoogle: boolean;
  /** Khung dự phòng cuối cùng theo category. */
  fallback: { emoji: string; label: string; card: string; category: Category };
}

/**
 * Chọn ảnh theo thứ tự: ảnh real:true → Google (nếu bật) → ảnh real:false → khung emoji.
 * Bản thuần của photoFor(): map ảnh truyền vào (client nhận từ server qua prop).
 */
export function pickPhoto(place: Place, photos: Record<string, PlacePhoto>, googleEnabled = false): PhotoChoice {
  const meta = CATEGORY[place.category];
  const fallback = { emoji: meta?.emoji ?? '📍', label: meta?.label ?? '', card: meta?.card ?? '', category: place.category };
  const p = Object.prototype.hasOwnProperty.call(photos, place.id) ? photos[place.id] : undefined;
  if (p?.real) return { photo: p, useGoogle: false, fallback };
  return { photo: p, useGoogle: !!googleEnabled, fallback };
}

/** Thêm utm theo yêu cầu Unsplash API Guidelines. URL không hợp lệ → trả nguyên. */
export function unsplashCreditUrl(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.set('utm_source', 'trip_planner_vn');
    u.searchParams.set('utm_medium', 'referral');
    return u.toString();
  } catch {
    return url;
  }
}

/** Tên nguồn hiển thị: Wikimedia Commons | Pexels | Unsplash | (override) tên miền sourceUrl. */
export function sourceName(photo: PlacePhoto): string {
  if (photo.source !== 'override') return SOURCE_NAME[photo.source];
  try {
    return new URL(photo.sourceUrl).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** "Ảnh: <tác giả> · <license> · <nguồn>" (+ " · đã chỉnh sửa" khi modified, theo yêu cầu CC BY-SA). */
export function creditText(photo: PlacePhoto): string {
  const parts = [`Ảnh: ${photo.author.trim()}`, photo.license.trim(), sourceName(photo)].filter(Boolean);
  if (photo.modified) parts.push('đã chỉnh sửa');
  return parts.join(' · ');
}

/** Link credit (Unsplash: kèm utm). */
export function creditLinks(photo: PlacePhoto): { authorUrl?: string; sourceUrl: string; licenseUrl?: string } {
  const fix = (u: string) => (photo.source === 'unsplash' ? unsplashCreditUrl(u) : u);
  return {
    authorUrl: photo.authorUrl ? fix(photo.authorUrl) : undefined,
    sourceUrl: fix(photo.sourceUrl),
    licenseUrl: photo.licenseUrl,
  };
}

/** Nhãn ảnh: "Ảnh minh họa món" | "Ảnh minh họa" | "" (ảnh thật). */
export function photoLabel(photo: PlacePhoto): string {
  if (photo.real) return '';
  return photo.kind === 'dish' ? 'Ảnh minh họa món' : 'Ảnh minh họa';
}

/* ───────────────────────── Ảnh hiển thị (UI) ───────────────────────── */

/** JSON của GET /api/place-photo/<placeId> (route do A3 làm). */
export interface GooglePhoto {
  photoUri: string;
  width: number;
  height: number;
  attributions: { displayName: string; uri?: string }[];
}

/** Trạng thái ảnh Google của 1 điểm: tắt | đang tải | lỗi (404/429/502/mạng) | có ảnh. */
export type GoogleState = 'off' | 'loading' | 'error' | GooglePhoto;

/** Đoạn credit: text, có link nếu href. Nối các đoạn bằng " · " sau tiền tố "Ảnh: ". */
export interface CreditPart {
  text: string;
  href?: string;
}

export interface DisplayPhoto {
  src: string;
  width: number;
  height: number;
  alt: string;
  /** Nhãn góc ảnh ("Ảnh minh họa món" / "Ảnh minh họa"), rỗng với ảnh thật. */
  label: string;
  /** Credit dạng chuỗi (để title/kiểm thử). */
  credit: string;
  /** Credit dạng đoạn có link; nối bằng " · ", đứng sau "Ảnh: ". */
  creditParts: CreditPart[];
  /** Ảnh tự host trong /places/ → tối ưu bằng next/image; còn lại là ảnh remote (không tối ưu). */
  local: boolean;
  /** Unsplash: phải báo "download" (gọi downloadLocation qua /api/photo-download) khi hiển thị. */
  trackUnsplash: boolean;
}

/** Chỉ nhận URL https (hoặc "//host/..." → https). Khác → undefined. */
export function safeHttpsUrl(u: unknown): string | undefined {
  if (typeof u !== 'string' || !u.trim()) return undefined;
  const s = u.trim().startsWith('//') ? `https:${u.trim()}` : u.trim();
  try {
    return new URL(s).protocol === 'https:' ? s : undefined;
  } catch {
    return undefined;
  }
}

/** Kiểm tra JSON từ /api/place-photo; sai dạng → null (UI coi như lỗi, dùng dự phòng). */
export function parseGooglePhoto(v: unknown): GooglePhoto | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<GooglePhoto>;
  const photoUri = safeHttpsUrl(o.photoUri);
  if (!photoUri) return null;
  const width = typeof o.width === 'number' && o.width > 0 ? o.width : 0;
  const height = typeof o.height === 'number' && o.height > 0 ? o.height : 0;
  const attributions = Array.isArray(o.attributions)
    ? o.attributions
        .filter((a) => a && typeof a === 'object' && typeof a.displayName === 'string' && a.displayName.trim())
        .map((a) => ({ displayName: a.displayName.trim(), uri: safeHttpsUrl(a.uri) }))
    : [];
  return { photoUri, width: width || 1600, height: height || 900, attributions };
}

/** alt: ảnh món → tên món (caption), ảnh khác → tên địa điểm. */
export function photoAlt(photo: PlacePhoto, place: Place): string {
  if (photo.kind === 'dish' && photo.caption?.trim()) return photo.caption.trim();
  return place.name;
}

/** Ảnh trong data/place-photos.json → dữ liệu hiển thị. */
export function displayFromFile(photo: PlacePhoto, place: Place): DisplayPhoto {
  const links = creditLinks(photo);
  const parts: CreditPart[] = [
    { text: photo.author.trim(), href: links.authorUrl },
    { text: photo.license.trim(), href: links.licenseUrl },
  ];
  const src = sourceName(photo);
  if (src) parts.push({ text: src, href: links.sourceUrl });
  if (photo.modified) parts.push({ text: 'đã chỉnh sửa' });
  return {
    src: photo.src,
    width: photo.width,
    height: photo.height,
    alt: photoAlt(photo, place),
    label: photoLabel(photo),
    credit: creditText(photo),
    creditParts: parts.filter((p) => p.text),
    local: photo.src.startsWith('/places/'),
    trackUnsplash: photo.source === 'unsplash' && !!photo.downloadLocation,
  };
}

/** Ảnh Google Places → dữ liệu hiển thị. Credit: "Ảnh: <displayName> · Google Maps". */
export function displayFromGoogle(g: GooglePhoto, place: Place): DisplayPhoto {
  const authors: CreditPart[] = g.attributions.map((a) => ({ text: a.displayName, href: a.uri }));
  const parts = [...authors, { text: 'Google Maps' }];
  return {
    src: g.photoUri,
    width: g.width,
    height: g.height,
    alt: place.name,
    label: '',
    credit: `Ảnh: ${parts.map((p) => p.text).join(' · ')}`,
    creditParts: parts,
    local: false,
    trackUnsplash: false,
  };
}

/**
 * Ảnh sẽ hiển thị cho 1 điểm, hoặc null → ô emoji.
 * - Không dùng Google: ảnh trong file (nếu chưa lỗi).
 * - Dùng Google: đang tải → null (emoji tạm); có ảnh (chưa lỗi) → Google; lỗi → ảnh file dự phòng.
 * `failed`: các src đã báo onError.
 */
export function resolveDisplay(
  choice: PhotoChoice,
  place: Place,
  google: GoogleState,
  failed: readonly string[] = [],
): DisplayPhoto | null {
  const fromFile = () => (choice.photo && !failed.includes(choice.photo.src) ? displayFromFile(choice.photo, place) : null);
  if (!choice.useGoogle) return fromFile();
  if (google === 'loading' || google === 'off') return google === 'off' ? fromFile() : null;
  if (google !== 'error' && !failed.includes(google.photoUri)) return displayFromGoogle(google, place);
  return fromFile();
}

/** Server: chỉ gọi downloadLocation của Unsplash khi là https://api.unsplash.com/... */
export function isUnsplashDownloadUrl(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && url.hostname === 'api.unsplash.com' && !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
}
