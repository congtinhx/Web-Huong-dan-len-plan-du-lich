// Logic điều phối thuần: tham số dòng lệnh, idempotent, dựng bản ghi, ghim ảnh, thống kê.
import { isAllowedLicense, normalizeLicense } from './license.mjs';
import { dishAllowed } from './dishes.mjs';

export const SOURCES = ['commons', 'pexels', 'unsplash'];

export function parseArgs(argv) {
  const o = { only: null, force: false, dryRun: false, limit: Infinity, source: null, cache: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (v == null || v.startsWith('--')) throw new Error(`Thiếu giá trị cho ${a}`);
      return v;
    };
    const k = a.split('=')[0];
    if (k === '--only') o.only = val().split(',').map(s => s.trim()).filter(Boolean);
    else if (k === '--force') o.force = true;
    else if (k === '--dry-run') o.dryRun = true;
    else if (k === '--no-cache') o.cache = false;
    else if (k === '--limit') {
      const n = Number(val());
      if (!Number.isInteger(n) || n < 1) throw new Error('--limit phải là số nguyên ≥ 1');
      o.limit = n;
    } else if (k === '--source') {
      const s = val();
      if (!SOURCES.includes(s)) throw new Error(`--source phải là ${SOURCES.join('|')}`);
      o.source = s;
    } else if (k === '--help' || k === '-h') o.help = true;
    else throw new Error(`Tham số không biết: ${a}`);
  }
  return o;
}

/**
 * Ghim ảnh (data/photo-pins.json): giá trị
 *   null                          → cấm ảnh (điểm dùng khung dự phòng)
 *   "File:Tên.jpg"                → dùng đúng file Commons này
 *   { file, kind?, real?, caption? } → như trên, chỉ định thêm loại ảnh
 *   { exclude: ["File:..."] }     → vẫn tự tìm nhưng loại các file này
 * Trả undefined nếu không có ghim.
 */
export function parsePin(pins, id) {
  if (!pins || !Object.prototype.hasOwnProperty.call(pins, id)) return undefined;
  const v = pins[id];
  const fileTitle = f => (/^File:/i.test(f) ? f : `File:${f}`);
  if (v === null) return { mode: 'none' };
  if (typeof v === 'string') return { mode: 'file', file: fileTitle(v) };
  if (v && typeof v === 'object') {
    if (v.file) return { mode: 'file', file: fileTitle(v.file), kind: v.kind, real: v.real, caption: v.caption };
    if (Array.isArray(v.exclude)) return { mode: 'exclude', exclude: v.exclude.map(fileTitle) };
  }
  throw new Error(`photo-pins.json: giá trị không hợp lệ cho "${id}"`);
}

/** File loại trừ toàn cục ("_exclude") + riêng điểm. */
export function excludedFiles(pins, pin) {
  const all = (pins?._exclude ?? []).map(f => (/^File:/i.test(f) ? f : `File:${f}`));
  return new Set([...all, ...(pin?.mode === 'exclude' ? pin.exclude : [])]);
}

/** Bản ghi có còn dùng được không (giấy phép, dish đúng category, file tự host còn trên đĩa). */
export function recordValid(record, place, fileExists) {
  if (!record || record.placeId !== place.id) return false;
  if (!isAllowedLicense(record.license) || !record.author || !record.sourceUrl) return false;
  if (record.kind === 'dish' && !dishAllowed(place.category)) return false;
  if (record.source !== 'unsplash' && !fileExists) return false;
  return true;
}

const commonsTitleOf = url => {
  try { return decodeURIComponent(new URL(url).pathname.replace(/^\/wiki\//, '')).replace(/_/g, ' '); } catch { return ''; }
};

/**
 * Quyết định cho một điểm: 'remove' | 'fetch' | 'skip'.
 * @param {{id: string, category: string}} place
 * @param {any} record
 * @param {{force?: boolean, fileExists?: boolean, pin?: any, hasOverride?: boolean, excluded?: Set<string>}} [o]
 */
export function decide(place, record, { force = false, fileExists = false, pin, hasOverride = false, excluded } = {}) {
  if (hasOverride) return force || record?.source !== 'override' || !fileExists ? 'fetch' : 'skip';
  if (pin?.mode === 'none') return record || fileExists ? 'remove' : 'skip';
  if (force) return 'fetch';
  if (!recordValid(record, place, fileExists)) return 'fetch';
  if (record.source === 'override') return 'fetch'; // override đã bị xóa
  if (pin?.mode === 'file' && commonsTitleOf(record.sourceUrl) !== pin.file) return 'fetch';
  if (pin?.mode === 'exclude' && pin.exclude.includes(commonsTitleOf(record.sourceUrl))) return 'fetch';
  if (record.source === 'commons' && excluded?.has(commonsTitleOf(record.sourceUrl))) return 'fetch';
  return 'skip';
}

export { commonsTitleOf };

/** Dựng PlacePhoto đúng hợp đồng (bỏ trường undefined). */
export function makeRecord(fields) {
  const r = {
    placeId: fields.placeId,
    kind: fields.kind,
    real: !!fields.real,
    src: fields.src,
    width: fields.width,
    height: fields.height,
    source: fields.source,
    author: fields.author,
    authorUrl: fields.authorUrl,
    license: normalizeLicense(fields.license),
    licenseUrl: fields.licenseUrl,
    sourceUrl: fields.sourceUrl,
    caption: fields.caption,
    modified: fields.modified,
    fetchedAt: fields.fetchedAt,
    downloadLocation: fields.downloadLocation,
  };
  if (r.kind === 'dish') r.real = false;
  for (const k of Object.keys(r)) if (r[k] === undefined || r[k] === '') delete r[k];
  return r;
}

/** { version: 1, photos } với khóa sắp theo id. */
export function buildPhotoFile(photos) {
  const sorted = {};
  for (const k of Object.keys(photos).sort()) sorted[k] = photos[k];
  return { version: 1, photos: sorted };
}

/** Thống kê cuối. sizes: { [placeId]: bytes } cho ảnh tự host. */
export function summarize(places, photos, sizes = {}) {
  let real = 0, illus = 0, dish = 0, bytes = 0, maxBytes = 0;
  const bySource = {};
  for (const p of places) {
    const r = photos[p.id];
    if (!r) continue;
    if (r.real) real++; else illus++;
    if (r.kind === 'dish') dish++;
    bySource[r.source] = (bySource[r.source] ?? 0) + 1;
    const b = sizes[p.id] ?? 0;
    bytes += b;
    maxBytes = Math.max(maxBytes, b);
  }
  const withPhoto = real + illus;
  return { total: places.length, withPhoto, real, illustrative: illus, dish, none: places.length - withPhoto, bytes, maxBytes, bySource };
}
