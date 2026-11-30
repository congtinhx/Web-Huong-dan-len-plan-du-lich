// Logic thuần cho scripts/refresh-places.mjs (không I/O, không mạng) để test được bằng Vitest.

/** Bảng giá Places API (New), USD / 1000 request, free = số request miễn phí mỗi tháng cho SKU đó. */
export const PRICING = {
  textSearchPro: { label: 'Text Search Pro', usdPer1000: 32, freePerMonth: 5000 },
  detailsPro: { label: 'Place Details Pro', usdPer1000: 17, freePerMonth: 5000 },
  detailsEnterprise: { label: 'Place Details Enterprise', usdPer1000: 20, freePerMonth: 1000 },
};

/** mode → SKU + field mask. Chỉ những trường được phép lưu lâu dài / cần thiết. */
export const MODES = {
  match: { sku: 'textSearchPro', fieldMask: 'places.id,places.displayName,places.location' },
  status: { sku: 'detailsPro', fieldMask: 'id,businessStatus' },
  hours: { sku: 'detailsEnterprise', fieldMask: 'id,regularOpeningHours' },
};

export const MATCH_MAX_KM = 1.5;
export const VALID_STATUS = ['OPERATIONAL', 'CLOSED_TEMPORARILY', 'CLOSED_PERMANENTLY'];

/**
 * Chi phí ước tính (USD) cho `calls` request của SKU, giả định chưa dùng free tier tháng này
 * (usedThisMonth = số request đã dùng trước đó trong tháng).
 */
export function estimateCost(calls, skuKey, usedThisMonth = 0) {
  const sku = PRICING[skuKey];
  if (!sku) throw new Error(`SKU không biết: ${skuKey}`);
  const n = Math.max(0, Math.floor(calls));
  const freeLeft = Math.max(0, sku.freePerMonth - Math.max(0, usedThisMonth));
  const billable = Math.max(0, n - freeLeft);
  const usd = Math.round((billable / 1000) * sku.usdPer1000 * 100) / 100;
  return { calls: n, billable, usd, sku: sku.label, usdPer1000: sku.usdPer1000, freePerMonth: sku.freePerMonth };
}

const R_KM = 6371;
const rad = d => (d * Math.PI) / 180;

/** Khoảng cách great-circle (km) giữa {lat,lng}. */
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Chọn kết quả Text Search gần nhất trong bán kính maxKm.
 * `results` là mảng `places` của API: [{id, displayName:{text}, location:{latitude,longitude}}].
 * Trả {id, name, distanceKm} hoặc null.
 */
export function pickMatch(place, results, maxKm = MATCH_MAX_KM) {
  let best = null;
  for (const r of results || []) {
    if (!r || !r.id || !r.location) continue;
    const { latitude, longitude } = r.location;
    if (typeof latitude !== 'number' || typeof longitude !== 'number') continue;
    const d = haversineKm(place, { lat: latitude, lng: longitude });
    if (d < maxKm && (!best || d < best.distanceKm)) {
      best = { id: r.id, name: r.displayName?.text ?? '', distanceKm: Math.round(d * 1000) / 1000 };
    }
  }
  return best;
}

const pad = n => String(n).padStart(2, '0');
const hhmm = (h, m) => `${pad(h ?? 0)}:${pad(m ?? 0)}`;
const MIN_PER_DAY = 24 * 60;
const MIN_PER_WEEK = 7 * MIN_PER_DAY;

/**
 * Chuyển `regularOpeningHours.periods` của Places API (New) sang OpeningPeriod[] của hợp đồng.
 * - day: 0 = CN … 6 = T7 (giống Google).
 * - 24/7: Google trả 1 period open {day:0,0:00} không có close → [] (hợp đồng: rỗng = mở 24/7).
 * - Qua đêm ≤ 24h: giữ 1 period, close < open (vd 19:00–01:00); đóng đúng nửa đêm → "24:00".
 * - Khoảng > 24h: tách thành từng ngày (open–24:00, 00:00–24:00, …, 00:00–close).
 * Trả null nếu không có dữ liệu (để caller giữ nguyên giờ cũ).
 */
export function convertPeriods(periods) {
  if (!Array.isArray(periods) || periods.length === 0) return null;
  if (periods.some(p => p && p.open && !p.close)) return [];
  const out = [];
  for (const p of periods) {
    if (!p || !p.open || !p.close) continue;
    const o = p.open, c = p.close;
    const start = o.day * MIN_PER_DAY + (o.hour ?? 0) * 60 + (o.minute ?? 0);
    let end = c.day * MIN_PER_DAY + (c.hour ?? 0) * 60 + (c.minute ?? 0);
    if (end <= start) end += MIN_PER_WEEK; // vòng tuần (vd T7 22:00 → CN 02:00)
    const len = end - start;
    if (len >= MIN_PER_WEEK) return [];
    if (len <= MIN_PER_DAY) {
      const endOfDay = (Math.floor(start / MIN_PER_DAY) + 1) * MIN_PER_DAY;
      const close = end === endOfDay ? '24:00' : hhmm(c.hour, c.minute);
      out.push({ day: o.day, open: hhmm(o.hour, o.minute), close });
      continue;
    }
    // > 24h: tách theo ngày
    let cur = start;
    while (cur < end) {
      const dayIdx = Math.floor(cur / MIN_PER_DAY);
      const dayEnd = (dayIdx + 1) * MIN_PER_DAY;
      const segEnd = Math.min(end, dayEnd);
      const fromMin = cur - dayIdx * MIN_PER_DAY;
      const toMin = segEnd - dayIdx * MIN_PER_DAY;
      out.push({
        day: dayIdx % 7,
        open: hhmm(Math.floor(fromMin / 60), fromMin % 60),
        close: toMin === MIN_PER_DAY ? '24:00' : hhmm(Math.floor(toMin / 60), toMin % 60),
      });
      cur = segEnd;
    }
  }
  if (out.length === 0) return null;
  out.sort((a, b) => a.day - b.day || a.open.localeCompare(b.open));
  return out;
}

/** Parse .env đơn giản: KEY=VALUE, bỏ comment/dòng trống, gỡ nháy đơn/kép. */
export function parseDotEnv(text) {
  const env = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    env[m[1]] = v;
  }
  return env;
}

/** Parse argv: --city X --mode Y --limit N --dry-run (hỗ trợ cả --key=value). */
export function parseArgs(argv) {
  const opts = { city: 'da-lat', mode: 'status', limit: 200, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], val;
    if (a.includes('=')) [a, val] = a.split(/=(.*)/s);
    const next = () => (val !== undefined ? val : argv[++i]);
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--city') opts.city = next();
    else if (a === '--mode') opts.mode = next();
    else if (a === '--limit') opts.limit = Number(next());
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Tham số lạ: ${argv[i]}`);
  }
  if (!MODES[opts.mode]) throw new Error(`--mode phải là ${Object.keys(MODES).join('|')}`);
  if (!Number.isInteger(opts.limit) || opts.limit < 0) throw new Error('--limit phải là số nguyên ≥ 0');
  if (!/^[a-z0-9-]+$/.test(opts.city || '')) throw new Error('--city không hợp lệ');
  return opts;
}

/**
 * Danh sách điểm sẽ gọi API cho mode (trước khi áp limit).
 * @template {{ googlePlaceId?: string, businessStatus?: string }} T
 * @param {T[]} places
 * @param {string} mode
 * @returns {T[]}
 */
export function selectTargets(places, mode) {
  if (mode === 'match') return places.filter(p => !p.googlePlaceId);
  return places.filter(p => p.googlePlaceId && p.businessStatus !== 'CLOSED_PERMANENTLY');
}
