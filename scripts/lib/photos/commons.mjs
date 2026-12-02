// Wikimedia Commons: dựng URL, đọc kết quả imageinfo, chấm điểm ứng viên (thuần, không I/O).
import { normalizeForMatch, containsPhrase, stripHtml, firstHref, fileBaseName, asciiFold } from './text.mjs';
import { normalizeLicense, isAllowedLicense, defaultLicenseUrl } from './license.mjs';

export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
export const THUMB_WIDTH = 960; // cỡ thumbnail chuẩn của Commons (không tự ghép cỡ lạ)
export const MIN_WIDTH = 800;
export const GEO_RADIUS_M = 300;
export const MAX_PLACE_KM = 20; // xa hơn → chắc chắn sai địa điểm
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/tiff'];
const META_FIELDS = 'Artist|Credit|LicenseShortName|LicenseUrl|ImageDescription|ObjectName';

/** Từ trong tên file → loại (bản đồ, logo, sơ đồ...). So trên chuỗi đã normalize (không dấu). */
const EXCLUDE_WORDS = ['map', 'maps', 'logo', 'logos', 'diagram', 'locator', 'flag', 'icon', 'emblem', 'seal',
  'screenshot', 'chart', 'svg', 'coat of arms', 'ban do', 'so do', 'location', 'plan', 'blueprint', 'stamp', 'banknote'];
const STOREFRONT = ['panoramio', 'restaurant', 'shop', 'store', 'storefront', 'market', 'street', 'menu', 'signage', 'sign', 'building', 'exterior'];
const INTERIOR = ['interior', 'inside', 'ben trong', 'noi that', 'detail', 'chi tiet', 'ceiling', 'altar'];
/** Dấu hiệu "ở Đà Lạt / Lâm Đồng" trong tên/mô tả. */
const CONTEXT_PHRASES = ['dalat', 'lam dong', 'lac duong', 'trai mat', 'cau dat', 'langbiang', 'lam vien'];

function baseParams() {
  return {
    action: 'query', format: 'json', formatversion: '2', maxlag: '5',
    prop: 'imageinfo|coordinates', iiprop: 'url|size|mime|extmetadata',
    iiurlwidth: String(THUMB_WIDTH), iiextmetadatafilter: META_FIELDS, iiextmetadatalanguage: 'en',
  };
}

function toUrl(params) {
  return `${COMMONS_API}?${new URLSearchParams(params).toString()}`;
}

/** Tìm file (namespace 6) theo từ khóa, chỉ ảnh bitmap (loại svg ngay từ server). */
export function buildSearchUrl(query, limit = 15) {
  return toUrl({ ...baseParams(), generator: 'search', gsrsearch: `${query} filetype:bitmap`, gsrnamespace: '6', gsrlimit: String(limit) });
}

/** File trong bán kính radius m quanh tọa độ. */
export function buildGeoUrl(lat, lng, radius = GEO_RADIUS_M, limit = 20) {
  return toUrl({ ...baseParams(), generator: 'geosearch', ggscoord: `${lat}|${lng}`, ggsradius: String(radius), ggsnamespace: '6', ggslimit: String(limit) });
}

/** Một file cụ thể (ghim). */
export function buildTitleUrl(title) {
  const t = /^File:/i.test(title) ? title : `File:${title}`;
  return toUrl({ ...baseParams(), titles: t });
}

const meta = (em, k) => (em?.[k]?.value == null ? '' : String(em[k].value));

/** Một page của API → ứng viên chuẩn hóa (hoặc null nếu thiếu imageinfo). */
export function parsePage(page, via = 'search') {
  const ii = page?.imageinfo?.[0];
  if (!ii) return null;
  const em = ii.extmetadata ?? {};
  const artistHtml = meta(em, 'Artist');
  let author = stripHtml(artistHtml);
  if (!author || /^unknown( author)?$/i.test(author)) author = stripHtml(meta(em, 'Credit')) || author;
  author = cleanAuthor(author);
  const license = normalizeLicense(meta(em, 'LicenseShortName'));
  let licenseUrl = meta(em, 'LicenseUrl').trim();
  if (licenseUrl.startsWith('//')) licenseUrl = `https:${licenseUrl}`;
  if (licenseUrl.startsWith('http://')) licenseUrl = `https://${licenseUrl.slice(7)}`;
  if (!/^https:\/\//.test(licenseUrl)) licenseUrl = defaultLicenseUrl(license) ?? '';
  const co = page.coordinates?.[0];
  return {
    title: page.title,
    via,
    sourceUrl: ii.descriptionurl,
    thumbUrl: ii.thumburl || ii.url,
    thumbWidth: ii.thumbwidth || ii.width,
    thumbHeight: ii.thumbheight || ii.height,
    width: ii.width,
    height: ii.height,
    mime: ii.mime,
    license,
    licenseUrl: licenseUrl || undefined,
    author: author || '',
    authorUrl: firstHref(artistHtml),
    description: stripHtml(meta(em, 'ImageDescription')).slice(0, 600),
    objectName: stripHtml(meta(em, 'ObjectName')),
    lat: typeof co?.lat === 'number' ? co.lat : undefined,
    lng: typeof co?.lon === 'number' ? co.lon : undefined,
  };
}

/** Response JSON → danh sách ứng viên (giữ thứ tự xếp hạng của search nếu có `index`). */
export function parseResponse(json, via = 'search') {
  const pages = json?.query?.pages ?? [];
  const list = Array.isArray(pages) ? pages : Object.values(pages);
  return list
    .slice()
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map(p => parsePage(p, via))
    .filter(/** @returns {c is NonNullable<typeof c>} */ c => c != null);
}

const rad = d => (d * Math.PI) / 180;
export function distanceM(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** Lý do loại cứng (giấy phép, định dạng, kích thước, bản đồ/logo...). null = qua vòng loại. */
export function rejectReason(c) {
  if (!c?.thumbUrl || !c.sourceUrl) return 'thiếu url';
  if (!ALLOWED_MIME.includes(c.mime)) return `mime ${c.mime}`;
  if (!isAllowedLicense(c.license)) return `license ${c.license ?? '?'}`;
  if (!c.author) return 'thiếu tác giả';
  if (!(c.width >= MIN_WIDTH)) return `nhỏ ${c.width}px`;
  const t = normalizeForMatch(fileBaseName(c.title));
  for (const w of EXCLUDE_WORDS) if (containsPhrase(t, w)) return `tên chứa "${w}"`;
  return null;
}

/** Điểm hình thức: kích thước, hướng ngang. */
function shapeScore(c) {
  let s = 0;
  if (c.width >= 1280) s += 1;
  const r = c.width / c.height;
  if (r >= 1.2 && r <= 2.2) s += 2;
  else if (r > 2.2) s -= 2; // panorama
  else if (r < 0.95) s -= 4; // ảnh dọc
  return s;
}

/**
 * Cụm từ dùng để khớp ảnh địa điểm: tên (bỏ ngoặc), phần trong ngoặc, + alias viết tay.
 * Nếu cấu hình có `match` thì dùng đúng danh sách đó (thay mặc định).
 * Cụm 1 từ ngắn (< 5 ký tự) bị bỏ vì quá dễ khớp nhầm.
 */
export function placePhrases(place, cfg = {}) {
  let list;
  if (cfg.match?.length) list = cfg.match;
  else {
    const name = String(place.name);
    const main = name.replace(/\([^)]*\)/g, ' ').trim();
    const paren = [...name.matchAll(/\(([^)]*)\)/g)].map(m => m[1]);
    list = [main, ...paren, ...(cfg.queries ?? [])];
  }
  const out = [];
  for (const p of list) {
    const n = normalizeForMatch(p).trim();
    if (!n) continue;
    const toks = n.split(' ');
    if (toks.length < 2 && toks[0].length < 5) continue;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Truy vấn search cho địa điểm: tên có dấu + "Đà Lạt", tên không dấu + "Da Lat", alias. Tối đa `max`. */
export function placeQueries(place, cfg = {}, max = 4) {
  const qs = [];
  const push = q => { const t = q.replace(/\s+/g, ' ').trim(); if (t && !qs.includes(t)) qs.push(t); };
  for (const q of cfg.queries ?? []) push(q);
  if (!cfg.noNameSearch) {
    const name = String(place.name).replace(/\([^)]*\)/g, ' ').replace(/[–—-]/g, ' ').trim();
    const hasCity = /da lat|dalat/i.test(asciiFold(name));
    push(hasCity ? name : `${name} Đà Lạt`);
    push(hasCity ? asciiFold(name) : `${asciiFold(name)} Da Lat`);
  }
  return qs.slice(0, max);
}

function hasContext(normText) {
  return CONTEXT_PHRASES.some(p => normText.includes(` ${p} `));
}

/**
 * Chấm điểm ứng viên ẢNH ĐỊA ĐIỂM. Trả { ok, score, real, reason }.
 * Bắt buộc khớp tên (tên file hoặc mô tả). Phải có ngữ cảnh Đà Lạt (chữ trong tên/mô tả, hoặc tọa độ ≤ 1.5 km).
 * Chỉ khớp mô tả → phải có tọa độ ≤ 1.5 km.
 * real = khớp tên trong TÊN FILE (hoặc khớp mô tả + tọa độ ≤ 500 m) và điểm không phải "khu vực".
 */
export function scorePlaceCandidate(c, ctx) {
  const why = rejectReason(c);
  if (why) return { ok: false, score: 0, real: false, reason: why };
  const titleN = normalizeForMatch(`${fileBaseName(c.title)} ${c.objectName ?? ''}`);
  const descN = normalizeForMatch(c.description);
  const inTitle = ctx.phrases.some(p => containsPhrase(titleN, p));
  const inDesc = !inTitle && ctx.phrases.some(p => containsPhrase(descN, p));
  if (!inTitle && !inDesc) return { ok: false, score: 0, real: false, reason: 'không khớp tên' };
  const dist = c.lat != null && ctx.place?.lat != null ? distanceM(ctx.place, { lat: c.lat, lng: c.lng }) : null;
  if (dist != null && dist > MAX_PLACE_KM * 1000) return { ok: false, score: 0, real: false, reason: `xa ${Math.round(dist / 1000)} km` };
  // Chỉ khớp mô tả (tên file không nói gì) dễ nhầm → bắt buộc có tọa độ gần.
  if (!inTitle && !(dist != null && dist <= 1500)) return { ok: false, score: 0, real: false, reason: 'chỉ khớp mô tả, không có tọa độ gần' };
  const daLat = hasContext(titleN) || hasContext(descN) || ctx.phrases.some(p => hasContext(` ${p} `));
  const near = dist != null && dist <= 1500;
  if (!daLat && !near) return { ok: false, score: 0, real: false, reason: 'không rõ ở Đà Lạt' };
  let score = inTitle ? 10 : 5;
  if (hasContext(titleN) || hasContext(descN)) score += 2;
  if (dist != null) score += dist <= GEO_RADIUS_M ? 4 : dist <= 1000 ? 2 : dist > 5000 ? -4 : 0;
  score += shapeScore(c);
  if (ctx.usedFiles?.has(c.title)) score -= 3;
  if (INTERIOR.some(w => containsPhrase(titleN, w))) score -= 2; // ưu tiên ảnh toàn cảnh/bên ngoài
  const real = !ctx.area && (inTitle || (inDesc && dist != null && dist <= 500));
  return { ok: true, score, real, reason: inTitle ? 'khớp tên file' : 'khớp mô tả' };
}

/**
 * Chấm điểm ứng viên ẢNH MÓN. Bắt buộc tên món (cụm `match`) có trong TÊN FILE (mô tả không tính:
 * dễ lệch nội dung so với nhãn món). Ảnh đã dùng cho điểm khác bị trừ mạnh để đa dạng.
 */
export function scoreDishCandidate(c, ctx) {
  const why = rejectReason(c);
  if (why) return { ok: false, score: 0, reason: why };
  const titleN = normalizeForMatch(`${fileBaseName(c.title)} ${c.objectName ?? ''}`);
  if (!ctx.dish.match.some(p => containsPhrase(titleN, p))) return { ok: false, score: 0, reason: 'tên file không có tên món' };
  let score = 8;
  score -= Math.min(3, ctx.dishRank ?? 0); // món ưu tiên trước
  if (hasContext(titleN) || hasContext(normalizeForMatch(c.description))) score += 1;
  score += shapeScore(c);
  if (ctx.usedFiles?.has(c.title)) score -= 10;
  // Ảnh mặt tiền quán/cửa hàng (không phải món) → trừ điểm (trừ ảnh chợ)
  if (!ctx.dish.match.some(m => /market|\bcho\b/.test(m)) && STOREFRONT.some(w => containsPhrase(titleN, w))) score -= 4;
  return { ok: true, score, reason: 'khớp món ở tên file' };
}

/** Bỏ trùng theo title; nếu trùng thì giữ bản có tọa độ / đến từ geosearch. */
export function dedupeCandidates(list) {
  const m = new Map();
  for (const c of list) {
    const old = m.get(c.title);
    if (!old || (old.lat == null && c.lat != null)) m.set(c.title, c);
  }
  return [...m.values()];
}

/**
 * Chọn ứng viên điểm cao nhất (ổn định: hòa điểm → title). scorer trả {ok, score}.
 * @template {{title: string}} C
 * @template {{ok: boolean, score: number}} R
 * @param {C[]} cands
 * @param {(c: C) => R} scorer
 * @returns {{cand: C, result: R} | null}
 */
export function pickBest(cands, scorer) {
  let best = null;
  for (const c of cands) {
    const r = scorer(c);
    if (!r.ok) continue;
    if (!best || r.score > best.result.score || (r.score === best.result.score && c.title < best.cand.title)) {
      best = { cand: c, result: r };
    }
  }
  return best;
}

/** Chuẩn hóa tên tác giả Commons: bỏ "(talk)", tiền tố "vi:User:"/"User:", khoảng trắng thừa, cắt ≤120 ký tự. */
export function cleanAuthor(raw) {
  let author = String(raw ?? '')
    .replace(/\s*\(\s*(talk|thảo luận|contribs?|discussion|disc)\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[a-z]{2,3}(?:-[a-z]+)?:)?User:/i, '')
    .trim();
  if (author.length > 120) author = `${author.slice(0, 117)}…`;
  return author;
}
