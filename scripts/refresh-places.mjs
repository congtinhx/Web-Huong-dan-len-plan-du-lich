#!/usr/bin/env node
// Làm mới dữ liệu điểm từ Google Places API (New). Node thuần (>=18, dùng fetch có sẵn).
//
//   node scripts/refresh-places.mjs [--city da-lat] [--mode status|hours|match] [--limit N] [--dry-run]
//
//   match  : điểm chưa có googlePlaceId → Text Search (Pro), nhận kết quả gần nhất < 1.5 km.
//   status : điểm có googlePlaceId → Place Details `id,businessStatus` (Pro).
//   hours  : điểm có googlePlaceId → Place Details `id,regularOpeningHours` (Enterprise).
//
// Key: GOOGLE_PLACES_KEY (env, hoặc .env.local). Không có key / --dry-run → chỉ in kế hoạch + chi phí, exit 0.
// ToS: chỉ ghi googlePlaceId, businessStatus, openingHours, verifiedAt. KHÔNG lưu rating/review của Google.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODES, VALID_STATUS, MATCH_MAX_KM,
  estimateCost, pickMatch, convertPeriods, parseDotEnv, parseArgs, selectTargets,
} from './lib/places-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// PLACES_API_BASE chỉ để test với server giả lập; mặc định là API thật.
const API = (process.env.PLACES_API_BASE || 'https://places.googleapis.com/v1').replace(/\/$/, '');
const MIN_INTERVAL_MS = 200; // 5 req/s
const TIMEOUT_MS = 15000;

const HELP = `Dùng: node scripts/refresh-places.mjs [--city da-lat] [--mode status|hours|match] [--limit N] [--dry-run]
  --limit mặc định 200 (chặn hóa đơn bất ngờ). Key: GOOGLE_PLACES_KEY (env hoặc .env.local).`;

function loadKey() {
  const fromEnv = (process.env.GOOGLE_PLACES_KEY || '').trim();
  if (fromEnv) return fromEnv;
  const f = join(ROOT, '.env.local');
  if (existsSync(f)) {
    try { return (parseDotEnv(readFileSync(f, 'utf8')).GOOGLE_PLACES_KEY || '').trim(); } catch { /* bỏ qua */ }
  }
  return '';
}

function cityName(cityId) {
  try {
    const cities = JSON.parse(readFileSync(join(ROOT, 'data', 'cities.json'), 'utf8'));
    return cities.find(c => c.id === cityId)?.name || cityId;
  } catch { return cityId; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;
async function throttle() {
  const wait = lastCall + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

async function callApi(url, { key, fieldMask, body }) {
  await throttle();
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': fieldMask,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 200) }; }
  if (!res.ok) {
    const msg = json?.error?.message || json?.raw || res.statusText;
    const err = new Error(`HTTP ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function doMatch(p, ctx) {
  const json = await callApi(`${API}/places:searchText`, {
    key: ctx.key,
    fieldMask: MODES.match.fieldMask,
    body: {
      textQuery: `${p.name} ${ctx.cityName}`,
      languageCode: 'vi',
      regionCode: 'VN',
      pageSize: 5,
      locationBias: { circle: { center: { latitude: p.lat, longitude: p.lng }, radius: 2000 } },
    },
  });
  const m = pickMatch(p, json.places || [], MATCH_MAX_KM);
  if (!m) return { changed: false, note: `không có kết quả < ${MATCH_MAX_KM} km` };
  p.googlePlaceId = m.id;
  return { changed: true, note: `→ ${m.id} "${m.name}" (${m.distanceKm} km)` };
}

async function doStatus(p, ctx) {
  const json = await callApi(`${API}/places/${encodeURIComponent(p.googlePlaceId)}`, { key: ctx.key, fieldMask: MODES.status.fieldMask });
  const s = json.businessStatus;
  if (!VALID_STATUS.includes(s)) return { changed: false, note: `businessStatus không dùng được: ${s ?? '(trống)'}` };
  const before = p.businessStatus;
  p.businessStatus = s;
  p.verifiedAt = ctx.now;
  return { changed: true, note: before === s ? s : `${before ?? '(trống)'} → ${s}`, statusChanged: before !== s };
}

async function doHours(p, ctx) {
  const json = await callApi(`${API}/places/${encodeURIComponent(p.googlePlaceId)}`, { key: ctx.key, fieldMask: MODES.hours.fieldMask });
  const hours = convertPeriods(json.regularOpeningHours?.periods);
  if (hours === null) return { changed: false, note: 'không có regularOpeningHours, giữ giờ cũ' };
  const same = JSON.stringify(hours) === JSON.stringify(p.openingHours);
  p.openingHours = hours;
  p.verifiedAt = ctx.now;
  return { changed: true, note: hours.length === 0 ? '24/7' : `${hours.length} khoảng${same ? ' (không đổi)' : ' (đã cập nhật)'}` };
}

const HANDLERS = { match: doMatch, status: doStatus, hours: doHours };

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); console.error(HELP); process.exit(2); }
  if (opts.help) { console.log(HELP); return; }

  const file = join(ROOT, 'data', 'places', `${opts.city}.json`);
  if (!existsSync(file)) { console.error(`Không thấy file dữ liệu: ${relative(ROOT, file)}`); process.exit(2); }
  const places = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(places)) { console.error('File dữ liệu phải là mảng Place[]'); process.exit(2); }

  const mode = MODES[opts.mode];
  const all = selectTargets(places, opts.mode);
  const targets = all.slice(0, opts.limit);
  const cost = estimateCost(targets.length, mode.sku);
  const key = loadKey();

  console.log(`== refresh-places | city=${opts.city} | mode=${opts.mode} | file=${relative(ROOT, file)}`);
  console.log(`Tổng điểm: ${places.length} | đủ điều kiện: ${all.length} | sẽ gọi: ${targets.length} (limit ${opts.limit})`);
  console.log(`SKU: ${cost.sku} — $${cost.usdPer1000}/1000 sau ${cost.freePerMonth} free/tháng | field mask: ${mode.fieldMask}`);
  console.log(`Ước tính chi phí: $${cost.usd.toFixed(2)} (${cost.billable} request tính phí, giả định chưa dùng free tier tháng này)`);
  const worst = estimateCost(targets.length, mode.sku, Infinity);
  console.log(`Trường hợp xấu nhất (đã hết free tier): $${worst.usd.toFixed(2)}`);
  if (opts.mode !== 'match' && all.length === 0) {
    console.log('Gợi ý: chưa có điểm nào có googlePlaceId — chạy `npm run refresh:match` trước.');
  }

  if (opts.dryRun || !key) {
    console.log(opts.dryRun ? 'DRY-RUN: không gọi mạng, không ghi file.' : 'Không có GOOGLE_PLACES_KEY: bỏ qua (dry-run), không gọi mạng.');
    if (targets.length) {
      const preview = targets.slice(0, 10).map(p => `  - ${p.id} | ${p.name}`).join('\n');
      console.log(`Điểm đầu tiên:\n${preview}${targets.length > 10 ? `\n  … và ${targets.length - 10} điểm khác` : ''}`);
    }
    return;
  }

  const ctx = { key, now: new Date().toISOString(), cityName: cityName(opts.city) };
  const handler = HANDLERS[opts.mode];
  let ok = 0, changed = 0, failed = 0, skipped = 0;
  const statusChanges = [];
  for (const [i, p] of targets.entries()) {
    const tag = `[${i + 1}/${targets.length}] ${p.id}`;
    try {
      const r = await handler(p, ctx);
      ok++;
      if (r.changed) changed++; else skipped++;
      if (r.statusChanged) statusChanges.push(`${p.id}: ${r.note}`);
      console.log(`${tag} ${r.changed ? 'OK' : 'SKIP'} ${r.note}`);
    } catch (e) {
      failed++;
      console.warn(`${tag} LỖI ${e.message}`);
      if (e.status === 403 || e.status === 401) { console.error('Key bị từ chối — dừng job.'); break; }
    }
  }

  if (changed > 0) {
    writeFileSync(file, JSON.stringify(places, null, 2) + '\n', 'utf8');
    console.log(`Đã ghi ${relative(ROOT, file)}.`);
  } else {
    console.log('Không có thay đổi, không ghi file.');
  }
  console.log(`== Tóm tắt: gọi ${ok + failed} | thành công ${ok} (cập nhật ${changed}, bỏ qua ${skipped}) | lỗi ${failed}`);
  if (statusChanges.length) console.log(`Đổi businessStatus:\n  ${statusChanges.join('\n  ')}`);
  if (failed > 0 && ok === 0) process.exit(1);
}

main().catch(e => { console.error(e); process.exit(1); });
