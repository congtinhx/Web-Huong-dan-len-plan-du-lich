import type { Category, Place, PlacePhoto, PhotoSource } from '@/lib/types';
import { pickPhoto, type PhotoChoice } from '@/lib/photoDisplay';
import { citiesWithData, loadPlaces } from '@/lib/data';
import { features } from '@/lib/env';
import photoFile from '../../data/place-photos.json';

/**
 * Ảnh địa điểm (hợp đồng: ke_hoach.md "Hợp đồng dữ liệu").
 * Module dùng được cả ở Client Component: không đụng fs, dữ liệu là JSON import tĩnh.
 * Cờ Google chỉ đọc ở server bằng googlePhotosEnabled() rồi truyền xuống client qua prop.
 */

export type { PhotoChoice };

export const PHOTO_SOURCES: readonly PhotoSource[] = ['commons', 'pexels', 'unsplash', 'override'];

const UNSPLASH_IMG_PREFIX = 'https://images.unsplash.com/';

/**
 * Giấy phép cho phép dùng thương mại: PD, Public domain, CC0, CC BY x.y, CC BY-SA x.y
 * (có thể kèm hậu tố khu vực như "IGO", "de"), Pexels License, Unsplash License.
 * Loại: NC, ND, GFDL-only, Fair use, mọi thứ ngoài whitelist.
 */
export function isAllowedLicense(license: string): boolean {
  if (typeof license !== 'string') return false;
  const l = license.trim().replace(/\s+/g, ' ');
  if (!l) return false;
  if (/\b(NC|ND)\b/i.test(l) || /non-?commercial|no-?deriv/i.test(l)) return false;
  return (
    /^PD(-[\w-]+)?$/i.test(l) ||
    /^public domain$/i.test(l) ||
    /^CC0( 1\.0)?$/i.test(l) ||
    /^CC BY(-SA)? \d\.\d( [A-Za-z]{2,5})?$/i.test(l) ||
    /^(Pexels|Unsplash) License$/i.test(l)
  );
}

/** Ảnh món (kind 'dish') chỉ được dùng cho quán ăn, cafe, chợ. */
export function dishAllowed(category: Category): boolean {
  return category === 'food' || category === 'cafe' || category === 'market';
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isHttpsUrl(v: unknown): boolean {
  if (!nonEmpty(v)) return false;
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Kiểm tra 1 bản ghi ảnh so với địa điểm của nó. Trả danh sách lỗi (rỗng = hợp lệ). */
export function validatePhoto(p: unknown, place: Place | undefined): string[] {
  const errors: string[] = [];
  if (!p || typeof p !== 'object') return ['bản ghi không phải object'];
  const ph = p as Partial<PlacePhoto>;
  if (!place) errors.push(`không tìm thấy địa điểm "${String(ph.placeId)}"`);
  else if (ph.placeId !== place.id) errors.push(`placeId "${String(ph.placeId)}" khác id địa điểm "${place.id}"`);

  if (ph.kind !== 'place' && ph.kind !== 'dish') errors.push(`kind không hợp lệ: ${String(ph.kind)}`);
  else if (ph.kind === 'dish' && place && !dishAllowed(place.category))
    errors.push(`ảnh món (dish) không được dùng cho category "${place.category}"`);
  if (typeof ph.real !== 'boolean') errors.push('thiếu real (boolean)');

  if (!PHOTO_SOURCES.includes(ph.source as PhotoSource)) errors.push(`source không hợp lệ: ${String(ph.source)}`);
  if (!nonEmpty(ph.src)) errors.push('thiếu src');
  else if (ph.source === 'unsplash') {
    if (!ph.src.startsWith(UNSPLASH_IMG_PREFIX)) errors.push('ảnh Unsplash phải hotlink https://images.unsplash.com/');
    if (!isHttpsUrl(ph.downloadLocation)) errors.push('ảnh Unsplash thiếu downloadLocation');
  } else if (!ph.src.startsWith('/places/')) errors.push('src phải bắt đầu bằng "/places/"');

  if (!(typeof ph.width === 'number' && ph.width > 0) || !(typeof ph.height === 'number' && ph.height > 0))
    errors.push('width/height phải là số dương');
  if (!nonEmpty(ph.author)) errors.push('thiếu author');
  if (!nonEmpty(ph.license)) errors.push('thiếu license');
  else if (!isAllowedLicense(ph.license)) errors.push(`giấy phép không cho phép: "${ph.license}"`);
  if (!isHttpsUrl(ph.sourceUrl)) errors.push('thiếu sourceUrl (https)');
  if (ph.authorUrl !== undefined && !isHttpsUrl(ph.authorUrl)) errors.push('authorUrl phải là https');
  if (ph.licenseUrl !== undefined && !isHttpsUrl(ph.licenseUrl)) errors.push('licenseUrl phải là https');
  if (!nonEmpty(ph.fetchedAt) || Number.isNaN(Date.parse(ph.fetchedAt))) errors.push('fetchedAt không phải ISO');
  return errors;
}

export interface PhotoFile {
  version: number;
  photos: Record<string, unknown>;
}

/** Lọc file ảnh: chỉ giữ bản ghi hợp lệ với key = placeId và địa điểm tồn tại. */
export function parsePhotoFile(file: unknown, places: Record<string, Place>): Record<string, PlacePhoto> {
  const out: Record<string, PlacePhoto> = {};
  if (!file || typeof file !== 'object') return out;
  const f = file as Partial<PhotoFile>;
  if (f.version !== 1 || !f.photos || typeof f.photos !== 'object') return out;
  for (const [key, p] of Object.entries(f.photos)) {
    const place = Object.prototype.hasOwnProperty.call(places, key) ? places[key] : undefined;
    if ((p as Partial<PlacePhoto> | null)?.placeId !== key) continue;
    if (validatePhoto(p, place).length === 0) out[key] = p as PlacePhoto;
  }
  return out;
}

function allPlacesById(): Record<string, Place> {
  const out: Record<string, Place> = {};
  for (const city of citiesWithData()) for (const p of loadPlaces(city)) out[p.id] = p;
  return out;
}

let cache: Record<string, PlacePhoto> | undefined;

/** Ảnh hợp lệ từ data/place-photos.json (bỏ bản ghi sai), map placeId → PlacePhoto. */
export function loadPhotos(): Record<string, PlacePhoto> {
  if (!cache) cache = parsePhotoFile(photoFile, allPlacesById());
  return cache;
}

/** Server-only: bật ảnh Google Places khi có GOOGLE_PLACES_KEY và PLACE_PHOTOS_GOOGLE=1. */
export function googlePhotosEnabled(): boolean {
  return features.places() && process.env.PLACE_PHOTOS_GOOGLE?.trim() === '1';
}

/**
 * Chọn ảnh theo thứ tự: ảnh real:true → Google (nếu bật) → ảnh real:false → khung emoji.
 * `googleEnabled`: cờ từ server (googlePhotosEnabled()) truyền xuống qua prop; mặc định false.
 * `photos`: map ảnh (mặc định loadPhotos()).
 * Client Component nên dùng pickPhoto() trong '@/lib/photoDisplay' (không kéo JSON dữ liệu vào bundle).
 */
export function photoFor(
  place: Place,
  opts: { googleEnabled?: boolean; photos?: Record<string, PlacePhoto> } = {},
): PhotoChoice {
  return pickPhoto(place, opts.photos ?? loadPhotos(), opts.googleEnabled);
}

// Hàm credit/nhãn thuần nằm ở photoDisplay.ts (dùng được ở client), re-export để giữ API cũ.
export { creditLinks, creditText, photoLabel, sourceName, unsplashCreditUrl } from '@/lib/photoDisplay';
