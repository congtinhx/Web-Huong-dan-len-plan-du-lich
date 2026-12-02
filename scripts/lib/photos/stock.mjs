// Pexels / Unsplash: dựng request + đọc kết quả (thuần). Chỉ dùng khi có key và điểm chưa có ảnh Commons.

export const PEXELS_API = 'https://api.pexels.com/v1/search';
export const UNSPLASH_API = 'https://api.unsplash.com/search/photos';
export const UTM = 'utm_source=trip_planner_vn&utm_medium=referral';

export function pexelsRequest(query, key, perPage = 10) {
  const qs = new URLSearchParams({ query, per_page: String(perPage), orientation: 'landscape' });
  return { url: `${PEXELS_API}?${qs}`, headers: { Authorization: key } };
}

export function unsplashRequest(query, key, perPage = 10) {
  const qs = new URLSearchParams({ query, per_page: String(perPage), orientation: 'landscape', content_filter: 'high' });
  return { url: `${UNSPLASH_API}?${qs}`, headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' } };
}

export function withUtm(url) {
  if (!url) return url;
  return url.includes('?') ? `${url}&${UTM}` : `${url}?${UTM}`;
}

/** Pexels: ảnh ngang đầu tiên chưa dùng. Trả ứng viên chuẩn hóa (download = URL ảnh để tải về). */
export function pickPexels(json, usedIds = new Set()) {
  const list = (json?.photos ?? []).filter(p => p?.src && p.width > p.height && !usedIds.has(`pexels:${p.id}`));
  const p = list[0];
  if (!p) return null;
  return {
    id: `pexels:${p.id}`,
    download: p.src.large || p.src.landscape || p.src.medium || p.src.original,
    width: p.width,
    height: p.height,
    author: p.photographer || 'Pexels',
    authorUrl: p.photographer_url || undefined,
    license: 'Pexels License',
    licenseUrl: 'https://www.pexels.com/license/',
    sourceUrl: p.url,
    caption: p.alt || undefined,
  };
}

/**
 * Unsplash: KHÔNG tải về — src là URL images.unsplash.com (hotlink, rộng 640 webp),
 * lưu downloadLocation để UI gọi khi hiển thị. Link tác giả/nguồn gắn utm.
 */
export function pickUnsplash(json, usedIds = new Set()) {
  const list = (json?.results ?? []).filter(p => p?.urls?.raw && p.width > p.height && !usedIds.has(`unsplash:${p.id}`));
  const p = list[0];
  if (!p) return null;
  const raw = p.urls.raw;
  const src = `${raw}${raw.includes('?') ? '&' : '?'}w=640&fm=webp&q=70&fit=max`;
  const h = Math.round((640 * p.height) / p.width);
  return {
    id: `unsplash:${p.id}`,
    src,
    width: 640,
    height: h,
    author: p.user?.name || 'Unsplash',
    authorUrl: p.user?.links?.html ? withUtm(p.user.links.html) : undefined,
    license: 'Unsplash License',
    licenseUrl: 'https://unsplash.com/license',
    sourceUrl: withUtm(p.links?.html || 'https://unsplash.com/'),
    downloadLocation: p.links?.download_location,
    caption: p.alt_description || undefined,
  };
}
