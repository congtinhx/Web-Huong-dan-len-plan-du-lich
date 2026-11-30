#!/usr/bin/env node
// Kiểm tra dữ liệu Place[] theo hợp đồng trong ke_hoach.md. Node thuần, không thư viện.
// Dùng: node validate-data.mjs data/places/da-lat.json
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('Usage: node validate-data.mjs <places.json>'); process.exit(2); }

const CATEGORIES = ['food', 'cafe', 'sight', 'nature', 'market', 'nightlife', 'shopping', 'activity'];
const MEALS = ['breakfast', 'lunch', 'dinner'];
const AREAS = ['trung-tam', 'phia-bac', 'tuyen-lam', 'langbiang', 'trai-mat', 'phia-tay', 'cau-dat'];
const STATUS = ['OPERATIONAL', 'CLOSED_TEMPORARILY', 'CLOSED_PERMANENTLY'];
const KEYS = new Set(['id', 'name', 'city', 'area', 'category', 'meals', 'tags', 'lat', 'lng', 'priceLevel', 'avgCostVnd', 'durationMin', 'openingHours', 'rating', 'editorPick', 'hotUntil', 'googlePlaceId', 'businessStatus', 'description', 'needsVerification', 'verifiedAt', 'bestTime', 'sameAs']);
const BEST_TIMES = ['sunrise', 'morning', 'afternoon', 'sunset', 'evening'];
const BOX = { latMin: 11.7, latMax: 12.1, lngMin: 108.25, lngMax: 108.65 };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const SLUG = /^dl-[a-z0-9]+(-[a-z0-9]+)*$/;
const TAG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const errors = [], warnings = [];
let data;
try { data = JSON.parse(readFileSync(file, 'utf8')); }
catch (e) { console.error('JSON không hợp lệ:', e.message); process.exit(1); }
if (!Array.isArray(data)) { console.error('Gốc phải là mảng Place[]'); process.exit(1); }

const isStr = v => typeof v === 'string' && v.trim().length > 0;
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const ids = new Set();

data.forEach((p, i) => {
  const at = `[${i}] ${p && p.id}`;
  const err = m => errors.push(`${at}: ${m}`);
  if (!p || typeof p !== 'object' || Array.isArray(p)) return err('không phải object');
  for (const k of Object.keys(p)) if (!KEYS.has(k)) err(`khoá lạ "${k}"`);
  if (!isStr(p.id) || !SLUG.test(p.id)) err('id phải dạng dl-<slug>');
  else if (ids.has(p.id)) err('id trùng'); else ids.add(p.id);
  if (!isStr(p.name)) err('name rỗng');
  if (p.city !== 'da-lat') err('city phải là "da-lat"');
  if (!AREAS.includes(p.area)) err(`area không thuộc khoá chuẩn: ${p.area}`);
  if (!CATEGORIES.includes(p.category)) err(`category sai: ${p.category}`);
  if (p.meals !== undefined) {
    if (!Array.isArray(p.meals) || p.meals.length === 0) err('meals phải là mảng không rỗng');
    else {
      for (const m of p.meals) if (!MEALS.includes(m)) err(`meal sai: ${m}`);
      if (new Set(p.meals).size !== p.meals.length) err('meals trùng');
    }
    if (p.category !== 'food') warnings.push(`${at}: có meals nhưng category=${p.category}`);
  }
  if (!Array.isArray(p.tags) || p.tags.length === 0) err('tags phải là mảng không rỗng');
  else for (const t of p.tags) if (typeof t !== 'string' || !TAG.test(t)) err(`tag không phải kebab không dấu: ${t}`);
  if (!isNum(p.lat) || p.lat < BOX.latMin || p.lat > BOX.latMax) err(`lat ngoài hộp: ${p.lat}`);
  if (!isNum(p.lng) || p.lng < BOX.lngMin || p.lng > BOX.lngMax) err(`lng ngoài hộp: ${p.lng}`);
  if (![0, 1, 2, 3].includes(p.priceLevel)) err(`priceLevel sai: ${p.priceLevel}`);
  if (p.avgCostVnd !== undefined && (!isNum(p.avgCostVnd) || p.avgCostVnd < 0)) err('avgCostVnd sai');
  if (!Number.isInteger(p.durationMin) || p.durationMin < 10 || p.durationMin > 300) err(`durationMin bất hợp lý: ${p.durationMin}`);
  if (!Array.isArray(p.openingHours)) err('openingHours phải là mảng');
  else {
    const days = new Set();
    for (const o of p.openingHours) {
      if (!o || !Number.isInteger(o.day) || o.day < 0 || o.day > 6) { err(`day sai: ${JSON.stringify(o)}`); continue; }
      if (!TIME.test(o.open) || o.open === '24:00') err(`open sai định dạng: ${o.open}`);
      if (!TIME.test(o.close)) err(`close sai định dạng: ${o.close}`);
      if (o.open === o.close) err(`open == close: ${o.open}`);
      days.add(o.day);
    }
    if (p.openingHours.length && days.size < 7 && p.category !== 'nightlife')
      warnings.push(`${at}: openingHours chỉ có ${days.size}/7 ngày`);
  }
  if (p.rating !== undefined && (!isNum(p.rating) || p.rating < 0 || p.rating > 5)) err('rating sai');
  if (p.editorPick !== undefined && typeof p.editorPick !== 'boolean') err('editorPick phải boolean');
  if (p.hotUntil !== undefined && isNaN(Date.parse(p.hotUntil))) err('hotUntil không phải ISO');
  if (p.googlePlaceId !== undefined && !isStr(p.googlePlaceId)) err('googlePlaceId sai');
  if (p.businessStatus !== undefined && !STATUS.includes(p.businessStatus)) err('businessStatus sai');
  if (!isStr(p.description)) err('description rỗng');
  if (typeof p.needsVerification !== 'boolean') err('needsVerification phải boolean');
  if (p.verifiedAt !== undefined && isNaN(Date.parse(p.verifiedAt))) err('verifiedAt không phải ISO');
  if (p.bestTime !== undefined && !BEST_TIMES.includes(p.bestTime)) err(`bestTime sai: ${p.bestTime}`);
  if (p.area === 'cau-dat' && !(p.tags || []).includes('xa-trung-tam')) err('điểm Cầu Đất thiếu tag xa-trung-tam');
});

// ---- sameAs: id tồn tại, không trỏ chính nó, đối xứng, các điểm gần nhau (≤1 km) ----
const byId = new Map(data.filter(p => p && isStr(p.id)).map(p => [p.id, p]));
const kmBetween = (a, b) => {
  const r = d => (d * Math.PI) / 180, dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
};
for (const p of data) {
  if (!p || p.sameAs === undefined) continue;
  const at = `${p.id}`;
  if (!Array.isArray(p.sameAs) || p.sameAs.length === 0) { errors.push(`${at}: sameAs phải là mảng id không rỗng`); continue; }
  for (const id of p.sameAs) {
    const q = byId.get(id);
    if (id === p.id) errors.push(`${at}: sameAs trỏ chính nó`);
    else if (!q) errors.push(`${at}: sameAs id không tồn tại ${id}`);
    else {
      if (!(q.sameAs || []).includes(p.id)) errors.push(`${at}: sameAs không đối xứng (${id} thiếu ${p.id})`);
      const k = kmBetween(p, q);
      if (k > 1) errors.push(`${at}: sameAs ${id} cách ${k.toFixed(2)} km (>1 km, khó là cùng địa điểm)`);
    }
  }
}
// gợi ý: 2 điểm cùng category (trừ quán ăn) gần như trùng tọa độ (<50 m) mà chưa khai sameAs
for (let i = 0; i < data.length; i++)
  for (let j = i + 1; j < data.length; j++) {
    const a = data[i], b = data[j];
    if (!a || !b || !isNum(a.lat) || !isNum(b.lat)) continue;
    if (a.category !== b.category || a.category === 'food') continue;
    if (kmBetween(a, b) < 0.05 && !(a.sameAs || []).includes(b.id)) warnings.push(`${a.id} và ${b.id} cách <50 m mà chưa khai sameAs (kiểm tra có phải cùng địa điểm)`);
  }

// ---- Thống kê ----
const count = f => data.reduce((n, p) => n + (f(p) ? 1 : 0), 0);
const byCat = Object.fromEntries(CATEGORIES.map(c => [c, count(p => p.category === c)]));
const byArea = Object.fromEntries(AREAS.map(a => [a, count(p => p.area === a)]));
const byMeal = Object.fromEntries(MEALS.map(m => [m, count(p => p.category === 'food' && (p.meals || []).includes(m))]));
const foodWithMeals = count(p => p.category === 'food' && (p.meals || []).length > 0);
const stats = {
  total: data.length, byCategory: byCat, byArea, byMeal, foodWithMeals,
  sightNature: byCat.sight + byCat.nature, marketNightlife: byCat.market + byCat.nightlife,
  areasWithData: AREAS.filter(a => byArea[a] > 0).length,
  editorPick: count(p => p.editorPick === true), khuVuc: count(p => (p.tags || []).includes('khu-vuc')),
  sameAsGroups: count(p => Array.isArray(p.sameAs) && p.sameAs.length > 0),
  open247: count(p => Array.isArray(p.openingHours) && p.openingHours.length === 0),
  needsVerification: count(p => p.needsVerification === true),
};

// ---- Ngưỡng theo yêu cầu T2 ----
const need = (ok, m) => { if (!ok) errors.push(`NGƯỠNG: ${m}`); };
need(stats.total >= 80, `tổng ≥80 (có ${stats.total})`);
need(foodWithMeals >= 30, `food có meals ≥30 (có ${foodWithMeals})`);
need(byMeal.breakfast >= 10, `breakfast ≥10 (có ${byMeal.breakfast})`);
need(byMeal.lunch >= 12, `lunch ≥12 (có ${byMeal.lunch})`);
need(byMeal.dinner >= 12, `dinner ≥12 (có ${byMeal.dinner})`);
need(byCat.cafe >= 12, `cafe ≥12 (có ${byCat.cafe})`);
need(stats.sightNature >= 25, `sight+nature ≥25 (có ${stats.sightNature})`);
need(stats.marketNightlife >= 5, `market+nightlife ≥5 (có ${stats.marketNightlife})`);
need(stats.areasWithData >= 6, `≥6 khu có dữ liệu (có ${stats.areasWithData})`);
need(stats.needsVerification === stats.total, 'mọi điểm needsVerification=true');

console.log(JSON.stringify(stats, null, 2));
for (const w of warnings) console.log('WARN', w);
if (errors.length) { for (const e of errors) console.error('ERR ', e); console.error(`FAIL: ${errors.length} lỗi`); process.exit(1); }
console.log(`PASS: ${data.length} điểm hợp lệ`);
