#!/usr/bin/env node
// Tải ảnh cho từng địa điểm → public/places/<id>.webp + data/place-photos.json (hợp đồng: ke_hoach.md).
//
//   node scripts/fetch-photos.mjs [--only id1,id2] [--force] [--dry-run] [--limit N]
//                                 [--source commons|pexels|unsplash] [--no-cache]
//
// Thứ tự: override thủ công (data/photo-overrides) → ghim (data/photo-pins.json) → Wikimedia Commons
// (search tên + geosearch ≤ 300 m; quán ăn/cafe/chợ: ảnh món theo data/photo-dishes.json)
// → Pexels (PEXELS_API_KEY, tải về) → Unsplash (UNSPLASH_ACCESS_KEY, hotlink, không tải về).
// Idempotent: điểm đã có ảnh hợp lệ thì bỏ qua (trừ --force). Request tuần tự, ≤ 2 req/s, maxlag=5, backoff 429/503.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseDotEnv } from './lib/places-utils.mjs';
import { createClient, USER_AGENT } from './lib/photos/http.mjs';
import {
  buildSearchUrl, buildGeoUrl, buildTitleUrl, parseResponse, rejectReason, dedupeCandidates, pickBest,
  scorePlaceCandidate, scoreDishCandidate, placePhrases, placeQueries,
} from './lib/photos/commons.mjs';
import { resolveDishes, dishAllowed, validateDishMap } from './lib/photos/dishes.mjs';
import { isAllowedLicense } from './lib/photos/license.mjs';
import { pexelsRequest, unsplashRequest, pickPexels, pickUnsplash } from './lib/photos/stock.mjs';
import { encodeWebp } from './lib/photos/image.mjs';
import { asciiFold } from './lib/photos/text.mjs';
import {
  parseArgs, parsePin, excludedFiles, decide, makeRecord, buildPhotoFile, summarize, commonsTitleOf,
} from './lib/photos/plan.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => join(ROOT, ...a);
const OUT_DIR = P('public', 'places');
const PHOTO_FILE = P('data', 'place-photos.json');
const OVERRIDE_DIR = P('data', 'photo-overrides');
const CACHE_DIR = P('node_modules', '.cache', 'trip-planner-photos');
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;

const HELP = `Dùng: npm run photos:fetch -- [--only id1,id2] [--force] [--dry-run] [--limit N] [--source commons|pexels|unsplash] [--no-cache]
  --only      chỉ xử lý các id này
  --force     tải lại cả điểm đã có ảnh hợp lệ
  --dry-run   chỉ tìm và in kết quả, không tải ảnh / không ghi file
  --limit N   xử lý tối đa N điểm cần tải
  --source    chỉ dùng 1 nguồn (mặc định: commons → pexels → unsplash)
  --no-cache  không dùng cache kết quả API (node_modules/.cache/trip-planner-photos, 7 ngày)
Key tùy chọn: PEXELS_API_KEY, UNSPLASH_ACCESS_KEY (env hoặc .env.local). Liên hệ trong User-Agent: PHOTO_FETCH_CONTACT.`;

const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : fallback);

function loadEnv(name) {
  const v = (process.env[name] || '').trim();
  if (v) return v;
  const f = P('.env.local');
  if (existsSync(f)) {
    try { return (parseDotEnv(readFileSync(f, 'utf8'))[name] || '').trim(); } catch { /* bỏ qua */ }
  }
  return '';
}

function loadPlaces() {
  const dir = P('data', 'places');
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    .flatMap(f => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

let opts;
try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); console.error(HELP); process.exit(1); }
if (opts.help) { console.log(HELP); process.exit(0); }

const log = (...a) => console.log(...a);
const client = createClient({ minIntervalMs: 500, log });
const memo = new Map();

/** GET JSON có cache đĩa (chỉ kết quả API, không cache ảnh). */
async function getJson(url, headers) {
  if (memo.has(url)) return memo.get(url);
  const file = join(CACHE_DIR, `${createHash('sha1').update(url).digest('hex')}.json`);
  if (opts.cache && existsSync(file) && Date.now() - statSync(file).mtimeMs < CACHE_TTL_MS) {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    memo.set(url, j);
    return j;
  }
  const j = await client.json(url, headers);
  if (j?.error) throw new Error(`API lỗi ${j.error.code}: ${j.error.info}`);
  memo.set(url, j);
  if (opts.cache) { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(file, JSON.stringify(j)); }
  return j;
}

// ---------- dữ liệu ----------
const places = loadPlaces();
const placeIds = new Set(places.map(p => p.id));
const photoData = readJson(PHOTO_FILE, { version: 1, photos: {} });
const photos = { ...(photoData.photos ?? {}) };
const dishMap = readJson(P('data', 'photo-dishes.json'), { dishes: {} });
const queryCfg = readJson(P('data', 'photo-queries.json'), {});
const pins = readJson(P('data', 'photo-pins.json'), {});
const dishErrs = validateDishMap(dishMap);
if (dishErrs.length) { console.error('photo-dishes.json lỗi:\n  ' + dishErrs.join('\n  ')); process.exit(1); }
for (const id of opts.only ?? []) if (!placeIds.has(id)) { console.error(`--only: không có id "${id}"`); process.exit(1); }

const PEXELS_KEY = loadEnv('PEXELS_API_KEY');
const UNSPLASH_KEY = loadEnv('UNSPLASH_ACCESS_KEY');
const sources = opts.source ? [opts.source] : ['commons', 'pexels', 'unsplash'];
if (sources.includes('pexels') && !PEXELS_KEY) log('Pexels: chưa có PEXELS_API_KEY → bỏ qua nguồn này.');
if (sources.includes('unsplash') && !UNSPLASH_KEY) log('Unsplash: chưa có UNSPLASH_ACCESS_KEY → bỏ qua nguồn này.');

const outFile = id => join(OUT_DIR, `${id}.webp`);
// --force: ảnh cũ của các điểm sắp tải lại không tính là "đã dùng" → kết quả như chạy lần đầu.
const pendingIds = new Set();
/** File Commons đang dùng cho các điểm KHÁC (để đa dạng ảnh; không tính ảnh cũ của chính điểm đang xử lý). */
const usedFilesExcept = id => new Set(Object.entries(photos)
  .filter(([k, r]) => k !== id && r.source === 'commons' && !(opts.force && pendingIds.has(k))).map(([, r]) => commonsTitleOf(r.sourceUrl)));
const usedStock = new Set();

function saveData() {
  if (opts.dryRun) return;
  for (const k of Object.keys(photos)) if (!placeIds.has(k)) delete photos[k];
  writeFileSync(PHOTO_FILE, JSON.stringify(buildPhotoFile(photos), null, 2) + '\n');
}

function findOverride(id) {
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const f = join(OVERRIDE_DIR, `${id}.${ext}`);
    if (existsSync(f)) return f;
  }
  return null;
}

// ---------- tìm ảnh ----------
async function commonsSearch(url, via) {
  return parseResponse(await getJson(url), via);
}

async function findCommons(place, pin) {
  const excluded = excludedFiles(pins, pin);
  if (pin?.mode === 'file') {
    const [c] = await commonsSearch(buildTitleUrl(pin.file), 'pin');
    const why = c ? rejectReason(c) : 'không tìm thấy file';
    if (why && !(c && /^nhỏ|^tên chứa/.test(why))) { log(`  ! ghim ${pin.file} bị loại: ${why}`); return null; }
    const kind = pin.kind === 'dish' && dishAllowed(place.category) ? 'dish' : 'place';
    return { cand: c, kind, real: kind === 'place' ? pin.real ?? true : false, caption: pin.caption, note: 'ghim' };
  }

  const usedFiles = usedFilesExcept(place.id);
  const cfg = queryCfg[place.id] ?? {};
  const isArea = !!cfg.area || (place.tags ?? []).includes('khu-vuc');
  const dishOk = dishAllowed(place.category);
  const doPlace = !dishOk || !(place.tags ?? []).includes('khu-vuc') || !!queryCfg[place.id];

  if (doPlace) {
    let cands = [];
    for (const q of placeQueries(place, cfg)) cands.push(...await commonsSearch(buildSearchUrl(q), 'search'));
    cands.push(...await commonsSearch(buildGeoUrl(place.lat, place.lng), 'geo'));
    cands = dedupeCandidates(cands).filter(c => !excluded.has(c.title));
    const ctx = { place, phrases: placePhrases(place, cfg), area: isArea, usedFiles };
    const best = pickBest(cands, c => scorePlaceCandidate(c, ctx));
    if (best) return { cand: best.cand, kind: 'place', real: best.result.real, note: best.result.reason };
  }

  if (dishOk) {
    let overall = null;
    const dishes = resolveDishes(place, dishMap);
    for (const [i, dish] of dishes.entries()) {
      let cands = [];
      for (const q of dish.queries.slice(0, 2)) cands.push(...await commonsSearch(buildSearchUrl(q, 20), 'search'));
      cands = dedupeCandidates(cands).filter(c => !excluded.has(c.title));
      const best = pickBest(cands, c => scoreDishCandidate(c, { dish, dishRank: i, usedFiles }));
      if (best && (!overall || best.result.score > overall.best.result.score)) overall = { best, dish };
      if (best && best.result.score >= 8) break; // đủ tốt: món ưu tiên, khớp tên file, ảnh ngang
    }
    if (overall) return { cand: overall.best.cand, kind: 'dish', real: false, caption: overall.dish.caption, note: overall.best.result.reason };
  }
  return null;
}

function stockQuery(place) {
  const ascii = s => /^[\x20-\x7e]+$/.test(s);
  if (dishAllowed(place.category)) {
    const d = resolveDishes(place, dishMap)[0];
    if (d) return { q: d.queries.find(ascii) || asciiFold(d.caption), kind: 'dish', caption: d.caption };
  }
  const cfg = queryCfg[place.id] ?? {};
  const q = (cfg.queries ?? []).find(ascii) || `${asciiFold(place.name.replace(/\([^)]*\)/g, ''))} Da Lat Vietnam`;
  return { q, kind: 'place' };
}

async function findPexels(place) {
  if (!PEXELS_KEY) return null;
  const { q, kind, caption } = stockQuery(place);
  const req = pexelsRequest(q, PEXELS_KEY);
  const pick = pickPexels(await getJson(req.url, req.headers), usedStock);
  return pick ? { pick, kind, caption: kind === 'dish' ? caption : undefined } : null;
}

async function findUnsplash(place) {
  if (!UNSPLASH_KEY) return null;
  const { q, kind, caption } = stockQuery(place);
  const req = unsplashRequest(q, UNSPLASH_KEY);
  const pick = pickUnsplash(await getJson(req.url, req.headers), usedStock);
  return pick ? { pick, kind, caption: kind === 'dish' ? caption : undefined } : null;
}

// ---------- ghi ảnh ----------
async function writeImage(id, buf) {
  const enc = await encodeWebp(buf);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(outFile(id), enc.data);
  return enc;
}

async function processOverride(place, file) {
  const metaFile = file.replace(/\.[a-z]+$/i, '.json');
  const m = readJson(metaFile, null);
  const errs = [];
  if (!m) errs.push(`thiếu ${relative(ROOT, metaFile)}`);
  else {
    if (!m.author) errs.push('thiếu author');
    if (!isAllowedLicense(m.license)) errs.push(`license không cho phép: ${m.license}`);
    if (!/^https:\/\//.test(m.sourceUrl ?? '')) errs.push('sourceUrl phải là https');
  }
  if (errs.length) { log(`  ! override ${place.id} bị bỏ: ${errs.join('; ')}`); return null; }
  const kind = m.kind === 'dish' && dishAllowed(place.category) ? 'dish' : 'place';
  if (opts.dryRun) return { dry: true, label: `override ${relative(ROOT, file)}` };
  const enc = await writeImage(place.id, readFileSync(file));
  log(`  ✓ override ${relative(ROOT, file)} [${kind}] ${Math.round(enc.data.length / 1024)} KB`);
  return makeRecord({
    placeId: place.id, kind, real: kind === 'place' ? m.real ?? true : false, src: `/places/${place.id}.webp`,
    width: enc.width, height: enc.height, source: 'override', author: m.author, authorUrl: m.authorUrl,
    license: m.license, licenseUrl: m.licenseUrl, sourceUrl: m.sourceUrl, caption: m.caption, modified: true,
    fetchedAt: new Date().toISOString(),
  });
}

async function processPlace(place, pin) {
  for (const src of sources) {
    if (src === 'commons') {
      const r = await findCommons(place, pin);
      if (!r) continue;
      const label = `${r.cand.title} [${r.kind}${r.real ? ', real' : ''}${r.caption ? `, ${r.caption}` : ''}] (${r.note})`;
      if (opts.dryRun) return { dry: true, label };
      const enc = await writeImage(place.id, await client.buffer(r.cand.thumbUrl));
      log(`  ✓ ${label} ${Math.round(enc.data.length / 1024)} KB`);
      return makeRecord({
        placeId: place.id, kind: r.kind, real: r.real, src: `/places/${place.id}.webp`,
        width: enc.width, height: enc.height, source: 'commons', author: r.cand.author, authorUrl: r.cand.authorUrl,
        license: r.cand.license, licenseUrl: r.cand.licenseUrl, sourceUrl: r.cand.sourceUrl,
        caption: r.caption, modified: true, fetchedAt: new Date().toISOString(),
      });
    }
    if (pin?.mode === 'file') continue; // ghim chỉ áp dụng Commons
    if (src === 'pexels') {
      const r = await findPexels(place);
      if (!r) continue;
      if (opts.dryRun) return { dry: true, label: `Pexels ${r.pick.sourceUrl} [${r.kind}]` };
      const enc = await writeImage(place.id, await client.buffer(r.pick.download));
      usedStock.add(r.pick.id);
      log(`  ✓ Pexels ${r.pick.sourceUrl} [${r.kind}] ${Math.round(enc.data.length / 1024)} KB`);
      return makeRecord({
        placeId: place.id, kind: r.kind, real: false, src: `/places/${place.id}.webp`, width: enc.width, height: enc.height,
        source: 'pexels', author: r.pick.author, authorUrl: r.pick.authorUrl, license: r.pick.license, licenseUrl: r.pick.licenseUrl,
        sourceUrl: r.pick.sourceUrl, caption: r.caption, modified: true, fetchedAt: new Date().toISOString(),
      });
    }
    if (src === 'unsplash') {
      const r = await findUnsplash(place);
      if (!r) continue;
      if (opts.dryRun) return { dry: true, label: `Unsplash ${r.pick.sourceUrl} [${r.kind}]` };
      usedStock.add(r.pick.id);
      log(`  ✓ Unsplash (hotlink) ${r.pick.sourceUrl} [${r.kind}]`);
      return makeRecord({
        placeId: place.id, kind: r.kind, real: false, src: r.pick.src, width: r.pick.width, height: r.pick.height,
        source: 'unsplash', author: r.pick.author, authorUrl: r.pick.authorUrl, license: r.pick.license, licenseUrl: r.pick.licenseUrl,
        sourceUrl: r.pick.sourceUrl, caption: r.caption, fetchedAt: new Date().toISOString(), downloadLocation: r.pick.downloadLocation,
      });
    }
  }
  return null;
}

function removePhoto(id) {
  if (opts.dryRun) return;
  delete photos[id];
  if (existsSync(outFile(id))) unlinkSync(outFile(id));
}

// ---------- chạy ----------
log(`User-Agent: ${USER_AGENT}`);
log(`Nguồn: ${sources.join(' → ')}${opts.dryRun ? ' (dry-run)' : ''}${opts.force ? ' (force)' : ''}`);
const targets = opts.only ? places.filter(p => opts.only.includes(p.id)) : places;
for (const p of targets) pendingIds.add(p.id);
let processed = 0, skipped = 0, failed = 0;
for (const place of targets) {
  pendingIds.delete(place.id);
  const pin = parsePin(pins, place.id);
  const override = findOverride(place.id);
  const record = photos[place.id];
  const action = decide(place, record, { force: opts.force, fileExists: existsSync(outFile(place.id)), pin, hasOverride: !!override, excluded: excludedFiles(pins, pin) });
  if (action === 'skip') { skipped++; continue; }
  if (action === 'remove') { log(`- ${place.id}: ghim null → gỡ ảnh`); removePhoto(place.id); saveData(); continue; }
  if (processed >= opts.limit) { log(`Đạt --limit ${opts.limit}, dừng.`); break; }
  processed++;
  log(`• ${place.id} (${place.category}) ${place.name}`);
  try {
    const rec = override ? await processOverride(place, override) : await processPlace(place, pin);
    if (rec?.dry) log(`  → ${rec.label}`);
    else if (rec) { photos[place.id] = rec; saveData(); }
    else {
      log('  ✗ không có ảnh phù hợp');
      if (record && !opts.dryRun) { removePhoto(place.id); saveData(); }
    }
  } catch (e) {
    failed++;
    log(`  ! lỗi: ${e.message}`);
  }
}

// Dọn file ảnh mồ côi (không còn bản ghi tự host)
if (!opts.dryRun && existsSync(OUT_DIR)) {
  for (const f of readdirSync(OUT_DIR)) {
    const id = f.replace(/\.webp$/, '');
    if (f.endsWith('.webp') && placeIds.has(id) && (!photos[id] || photos[id].source === 'unsplash')) unlinkSync(join(OUT_DIR, f));
  }
}
saveData();

const sizes = {};
for (const p of places) if (existsSync(outFile(p.id))) sizes[p.id] = statSync(outFile(p.id)).size;
const s = summarize(places, photos, sizes);
const kb = b => `${(b / 1024).toFixed(0)} KB`;
log('\n=== Thống kê ===');
log(`Đã xử lý: ${processed}, bỏ qua (đã có): ${skipped}, lỗi: ${failed}, request: ${client.count}`);
log(`Có ảnh: ${s.withPhoto}/${s.total} (${((100 * s.withPhoto) / s.total).toFixed(0)}%) — ảnh thật: ${s.real}, minh họa: ${s.illustrative} (ảnh món: ${s.dish}), không có: ${s.none}`);
log(`Theo nguồn: ${Object.entries(s.bySource).map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`);
log(`Dung lượng public/places: ${(s.bytes / 1024 / 1024).toFixed(2)} MB (lớn nhất ${kb(s.maxBytes)})`);
if (failed) process.exitCode = 1;
