import { Deflate, Inflate } from 'pako';
import type { DayPlan, FreeSlot, MealSlot, Plan, PlanItem, TripRequest } from '@/lib/types';

/**
 * Mã hoá plan vào URL (fallback khi không có store bền, vd Vercel không có Supabase).
 *
 * Định dạng: `<ký tự phiên bản><base64url>` — ký tự đầu là "version byte":
 * - '2' = v2 (mặc định từ T9a): mảng tối giản (khoá vị trí, không tên khoá), nén deflate-raw (pako, mức 9).
 * - 'k' = v2 không nén (chỉ để debug / test).
 * - 'z' = v1 (T4) JSON tối giản có tên khoá, nén deflate-raw — vẫn GIẢI MÃ được (link cũ), không còn sinh mới
 *         trừ khi gọi `encodePlan(plan, { format: 'v1' })`.
 * - 'j' = v1 không nén.
 *
 * v2 rút gọn mà vẫn round-trip ĐÚNG Y plan gốc (decode(encode(p)) toEqual p):
 * - note do planner tự sinh ("Bạn đã ghim", "Săn mây/bình minh…", ghi chú an toàn trước 06:00, "Chặng sáng sớm ~X'…",
 *   "Nghỉ/tự do ~N phút…", "Có ~N phút tự do…") → mã 1 ký tự; tham số X/N được TÍNH LẠI khi decode từ dữ liệu mục
 *   (phút di chuyển, khoảng trống giữa 2 mục) — chỉ ghi số khi khác giá trị tính lại.
 * - warnings/errors do planner/API tự sinh → [mã mẫu, ...tham số] (vd [1, 2] = "Ngày 2: An toàn: …");
 *   errors trỏ tới chỉ số warning trùng nội dung thay vì lặp lại message.
 * - giờ mục lưu dạng (khoảng chờ, thời lượng) thay vì 2 mốc HH:MM; ngày của từng DayPlan suy ra từ ngày đầu nếu liên tiếp;
 *   createdAt lưu epoch ms; budget/pace/meal/status/mã lỗi lưu chỉ số.
 * Chuỗi không khớp mẫu nào → giữ nguyên văn (không mất dữ liệu). Bảng mẫu ĐÓNG BĂNG theo phiên bản: đổi câu chữ
 * planner thì code cũ vẫn giải đúng (mẫu cũ), câu mới chỉ rơi về dạng nguyên văn — muốn rút gọn câu mới thì thêm
 * mẫu vào CUỐI bảng (không sửa/xoá mẫu cũ) hoặc ra v3.
 *
 * Không phụ thuộc node:fs/Buffer → client có thể import thẳng `@/lib/store/urlCodec`
 * (đừng import `@/lib/store` ở client vì index kéo theo FileStore/node:fs).
 */

const MEALS: (MealSlot | undefined)[] = [undefined, 'breakfast', 'lunch', 'dinner'];
/** Giới hạn sau giải nén → chống "zip bomb". Plan 5 ngày tối giản ~3 KB. */
export const MAX_DECODED_BYTES = 64 * 1024;
/** Giới hạn độ dài mã nhận vào (URL thực tế ~1.5 KB). */
export const MAX_CODE_LEN = 12 * 1024;
const MAX_DAYS = 14;
const MAX_ITEMS = 30;
const MAX_STR = 300;
const MAX_LIST = 50;

const HHMM = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const minOf = (hhmm: string) => {
  if (!HHMM.test(hhmm)) throw new Error(`Giờ không hợp lệ: ${hhmm}`);
  return toMin(hhmm);
};
const fmt = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// ---------- kiểm tra dữ liệu giải mã (không tin URL) ----------
const isStr = (v: unknown, max = MAX_STR): v is string => typeof v === 'string' && v.length <= max;
const isInt = (v: unknown, max = 100000): v is number =>
  Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const isSInt = (v: unknown, lim = 1440): v is number => Number.isInteger(v) && Math.abs(v as number) <= lim;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= MAX_LIST && v.every((s) => isStr(s, 80));

function checkRequest(q: unknown): TripRequest | null {
  if (!isObj(q)) return null;
  if (!isStr(q.city, 40) || !isInt(q.days, MAX_DAYS) || (q.days as number) < 1) return null;
  if (!isInt(q.people, 1000) || (q.people as number) < 1) return null;
  if (q.budget !== 'low' && q.budget !== 'mid' && q.budget !== 'high') return null;
  if (!strList(q.interests)) return null;
  if (q.pace !== undefined && q.pace !== 'relaxed' && q.pace !== 'normal' && q.pace !== 'packed') return null;
  if (q.startDate !== undefined && !(isStr(q.startDate, 10) && DATE_RE.test(q.startDate))) return null;
  for (const k of ['arriveTime', 'departTime'] as const) {
    if (q[k] !== undefined && !(typeof q[k] === 'string' && HHMM.test(q[k] as string))) return null;
  }
  for (const k of ['lockedIds', 'excludedIds'] as const) {
    if (q[k] !== undefined && !strList(q[k])) return null;
  }
  if (q.hotel !== undefined) {
    const h = q.hotel;
    if (
      !isObj(h) ||
      typeof h.lat !== 'number' ||
      typeof h.lng !== 'number' ||
      !(Math.abs(h.lat) <= 90) ||
      !(Math.abs(h.lng) <= 180) ||
      !isStr(h.name, 120)
    ) {
      return null;
    }
  }
  return q as unknown as TripRequest;
}

// =====================================================================================================
// v1 (T4) — giữ để giải mã link cũ
// =====================================================================================================

type CItem = [string, number, number, number, number?, string?];
/** FreeSlot: [phút bắt đầu, phút kết thúc, minutes, label, suggestionIds?] */
type CFree = [number, number, number, string, string[]?];
type CDay = [string, string, number, CItem[], CFree[]?]; // date ('' nếu không có), area, totalTravelMin, items, freeSlots
interface Compact {
  v: 1;
  q: TripRequest;
  c: string;
  w?: string[];
  s?: Plan['status'];
  e?: Plan['errors'];
  d: CDay[];
}

function toCompactV1(plan: Plan): Compact {
  const c: Compact = {
    v: 1,
    q: plan.request,
    c: plan.createdAt,
    d: plan.days.map((day) => {
      const row: CDay = [
        day.date ?? '',
        day.area,
        day.totalTravelMin,
        day.items.map((it) => {
          const r: CItem = [it.placeId, minOf(it.start), minOf(it.end), it.travelMinFromPrev];
          const meal = it.meal ? MEALS.indexOf(it.meal) : 0;
          if (meal > 0 || it.note !== undefined) r.push(meal);
          if (it.note !== undefined) r.push(it.note);
          return r;
        }),
      ];
      if (day.freeSlots) {
        row.push(
          day.freeSlots.map((f) => {
            const r: CFree = [minOf(f.start), minOf(f.end), f.minutes, f.label];
            if (f.suggestionIds) r.push(f.suggestionIds);
            return r;
          }),
        );
      }
      return row;
    }),
  };
  if (plan.warnings.length) c.w = plan.warnings;
  if (plan.status) c.s = plan.status;
  if (plan.errors) c.e = plan.errors;
  return c;
}

function fromCompactV1(raw: unknown): Plan | null {
  if (!isObj(raw)) return null;
  const c = raw as Partial<Compact>;
  if (c.v !== 1 || !isStr(c.c, 40) || !Array.isArray(c.d) || c.d.length === 0 || c.d.length > MAX_DAYS) return null;
  const request = checkRequest(c.q);
  if (!request) return null;
  const days: DayPlan[] = [];
  for (let i = 0; i < c.d.length; i++) {
    const d = c.d[i];
    if (!Array.isArray(d) || !isStr(d[0], 10) || !isStr(d[1], 60) || !isInt(d[2], 24 * 60)) return null;
    if (!Array.isArray(d[3]) || d[3].length > MAX_ITEMS) return null;
    const items: PlanItem[] = [];
    for (const r of d[3]) {
      if (!Array.isArray(r) || !isStr(r[0], 80) || !isInt(r[1], 1440) || !isInt(r[2], 1440) || !isInt(r[3], 1440)) {
        return null;
      }
      const it: PlanItem = { placeId: r[0], start: fmt(r[1]), end: fmt(r[2]), travelMinFromPrev: r[3] };
      if (r[4] !== undefined && !isInt(r[4], MEALS.length - 1)) return null;
      const meal = MEALS[r[4] ?? 0];
      if (meal) it.meal = meal;
      if (r[5] !== undefined) {
        if (!isStr(r[5])) return null;
        it.note = r[5];
      }
      items.push(it);
    }
    const day: DayPlan = { day: i + 1, area: d[1], items, totalTravelMin: d[2] };
    if (d[0]) day.date = d[0];
    if (d[4] !== undefined) {
      if (!Array.isArray(d[4]) || d[4].length > MAX_ITEMS) return null;
      const slots: FreeSlot[] = [];
      for (const f of d[4]) {
        if (!Array.isArray(f) || !isInt(f[0], 1440) || !isInt(f[1], 1440) || !isInt(f[2], 1440) || !isStr(f[3], 80)) {
          return null;
        }
        const slot: FreeSlot = { start: fmt(f[0]), end: fmt(f[1]), minutes: f[2], label: f[3] };
        if (f[4] !== undefined) {
          if (!Array.isArray(f[4]) || f[4].length > 10 || !f[4].every((x) => isStr(x, 80))) return null;
          slot.suggestionIds = f[4];
        }
        slots.push(slot);
      }
      day.freeSlots = slots;
    }
    days.push(day);
  }
  const plan: Plan = {
    request,
    days,
    createdAt: c.c,
    warnings: Array.isArray(c.w) ? c.w.filter((w) => isStr(w)).slice(0, MAX_LIST) : [],
  };
  if (c.s === 'ok' || c.s === 'partial' || c.s === 'failed') plan.status = c.s;
  if (Array.isArray(c.e)) {
    const errs = c.e
      .filter((x): x is { code: string; message: string } => isObj(x) && isStr(x.code, 60) && isStr(x.message))
      .slice(0, MAX_LIST)
      .map((x) => ({ code: x.code, message: x.message }));
    plan.errors = errs;
  }
  return plan;
}

// =====================================================================================================
// v2 (T9a)
// =====================================================================================================

/** Mẫu câu: `{}` = tham số. ĐÓNG BĂNG theo v2 — chỉ được THÊM vào cuối. */
const SAFETY =
  'An toàn: đi trước 06:00 — đèo tối, sương mù, 12–15°C; nên đi taxi/xe có người lái quen đường, mang áo ấm';
const NOTE_SEP = ' · ';
/** Mẫu note (mỗi đoạn note planner nối bằng " · "). Mã = chỉ số (ghi bằng 1 ký tự base36). */
const NOTE_TPL: readonly string[] = [
  'Bạn đã ghim', // 0
  'Khám phá: điểm ít người biết', // 1
  'Đang hot', // 2
  'Săn mây/bình minh: dậy sớm, mang áo ấm', // 3
  'Ngắm hoàng hôn', // 4
  'Buổi tối', // 5
  "Chặng sáng sớm ~{}' (ngoại lệ ≤55' cho săn mây/bình minh)", // 6: {} = phút di chuyển của mục
  SAFETY, // 7
  'Nghỉ/tự do ~{} phút trước mục này', // 8: {} = khoảng chờ trước mục
  'Có ~{} phút tự do trước mục này', // 9: {} = khoảng chờ trước mục
];
/** Tham số mặc định tính lại được của mẫu note. */
const NOTE_DERIVE: Readonly<Record<number, 'travel' | 'gap'>> = { 6: 'travel', 8: 'gap', 9: 'gap' };

/** Mẫu warning/error message do planner/API tự sinh. */
const WARN_TPL: readonly string[] = [
  "Ngày {}: chặng từ khách sạn tới {} ~{}' (vượt 45', ngoại lệ ≤55' cho săn mây/bình minh).", // 0
  `Ngày {}: ${SAFETY}.`, // 1
  'Ngày {}: giờ về {} quá sớm nên không còn thời gian tham quan/ăn uống — ngày này chỉ còn trả phòng và di chuyển.', // 2
  'Ngày {}: đến lúc {} nên chỉ còn nhận phòng, nghỉ ngơi.', // 3
  "Ngày {}: chỉ xếp được {}/{} điểm (giờ mở cửa / chặng ≤45').", // 4
  "Ngày {}: không tìm được lịch khả thi (thiếu quán ăn mở cửa hoặc chặng >45').", // 5
  "Ngày {}: không xếp được điểm xa trung tâm trong giới hạn chặng 45'.", // 6
  "Ngày {}: không thể xếp hết điểm bắt buộc trong giờ mở cửa/chặng ≤45'.", // 7
  'Không xếp được điểm ghim {}.', // 8
  'Điểm ghim {} không tồn tại trong dữ liệu, bỏ qua.', // 9
  'Điểm ghim {} sai thành phố hoặc đã đóng cửa, bỏ qua.', // 10
  'Điểm {} vừa ghim vừa loại — ưu tiên loại.', // 11
  'Điểm ghim {} là cùng địa điểm với {} (đã ghim) — chỉ xếp {}.', // 12
  'Thiếu điểm cụ thể nên có dùng điểm chung theo khu vực (tag khu-vuc).', // 13
  'Đã ghim điểm xa trung tâm (Cầu Đất) dù chuyến dưới 3 ngày — dành riêng 1 ngày.', // 14
  'Không còn bữa trống để đặt quán ghim {}.', // 15
  'Điểm ghim {} không mở cửa/không đúng khung giờ vào ngày nào của chuyến.', // 16
  'Quá nhiều điểm ghim, không đặt được {}.', // 17
  'Bản thử nghiệm chỉ lập tối đa {} ngày, mình đã rút gọn lịch trình.', // 18
  '"{}" được nhiều người báo đã đóng cửa nên tạm ẩn khỏi lịch trình.', // 19
  'Ngày bắt đầu "{}" không hợp lệ, dùng ngày mai.', // 20
  'Kiểm tra: {}', // 21
];
const ERROR_CODES: readonly string[] = [
  'FEW_ACTIVITIES',
  'DAY_INFEASIBLE',
  'LOCKED_NOT_FOUND',
  'LOCKED_NOT_PLACED',
  'VALIDATION',
  'NO_TIME_WINDOW',
  'DAYS_OUT_OF_RANGE',
  'NO_PLACES',
  'INVALID_TIMES',
];
const BUDGETS = ['low', 'mid', 'high'] as const;
const PACES = [undefined, 'relaxed', 'normal', 'packed'] as const;
const STATUSES = [undefined, 'ok', 'partial', 'failed'] as const;
const FREE_LABEL = 'Nghỉ/tự do';
const MAX_PARAMS = 5;
const MAX_NOTE_TOKENS = 20;

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
interface Tpl {
  parts: string[];
  re: RegExp | null;
}
const compile = (t: string): Tpl => {
  const parts = t.split('{}');
  return { parts, re: parts.length > 1 ? new RegExp(`^${parts.map(escRe).join('([^]*?)')}$`) : null };
};
const NOTE_C = NOTE_TPL.map(compile);
const WARN_C = WARN_TPL.map(compile);

function render(t: Tpl, params: string[]): string {
  let s = t.parts[0];
  for (let i = 1; i < t.parts.length; i++) s += params[i - 1] + t.parts[i];
  return s;
}
/** Khớp chuỗi với mẫu → danh sách tham số (mẫu không tham số → []), không khớp → null. */
function matchTpl(t: Tpl, s: string): string[] | null {
  if (!t.re) return s === t.parts[0] ? [] : null;
  const m = t.re.exec(s);
  if (!m) return null;
  const params = m.slice(1);
  return render(t, params) === s ? params : null;
}
const INT_STR = /^(0|[1-9]\d{0,8})$/;
/** Tham số dạng số nguyên ghi bằng số (ngắn hơn, không cần ngoặc kép). */
const packParam = (p: string): string | number => (INT_STR.test(p) ? Number(p) : p);
const unpackParam = (p: unknown): string | null =>
  typeof p === 'number' ? (isInt(p, 999_999_999) ? String(p) : null) : isStr(p) ? p : null;

/** Ngữ cảnh tính lại tham số note của một mục. */
interface NoteCtx {
  travel: number;
  gap: number | undefined;
}
const derived = (code: number, ctx: NoteCtx): string | undefined => {
  const k = NOTE_DERIVE[code];
  if (k === 'travel') return String(ctx.travel);
  if (k === 'gap') return ctx.gap === undefined ? undefined : String(ctx.gap);
  return undefined;
};
const B36 = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Note → chuỗi mã (mọi đoạn khớp mẫu, tham số tính lại được) hoặc mảng token [mã | [mã, tham số] | nguyên văn]. */
function packNote(note: string, ctx: NoteCtx): string | unknown[] {
  const tokens: (number | [number, string | number] | string)[] = [];
  let allBare = true;
  for (const frag of note.split(NOTE_SEP)) {
    let tok: number | [number, string | number] | string = frag;
    for (let c = 0; c < NOTE_C.length; c++) {
      const params = matchTpl(NOTE_C[c], frag);
      if (!params) continue;
      if (params.length === 0) tok = c;
      else if (params.length === 1 && derived(c, ctx) === params[0]) tok = c;
      else if (params.length === 1) tok = [c, packParam(params[0])];
      else continue;
      break;
    }
    if (typeof tok !== 'number') allBare = false;
    tokens.push(tok);
  }
  return allBare && tokens.length <= MAX_NOTE_TOKENS ? tokens.map((c) => B36[c as number]).join('') : tokens;
}

function unpackNote(raw: unknown, ctx: NoteCtx): string | null {
  const frags: string[] = [];
  const code = (c: unknown, param?: unknown): boolean => {
    if (!isInt(c, NOTE_C.length - 1)) return false;
    const t = NOTE_C[c];
    if (t.parts.length === 1) {
      if (param !== undefined) return false;
      frags.push(t.parts[0]);
      return true;
    }
    const p = param === undefined ? derived(c, ctx) : unpackParam(param);
    if (p === undefined || p === null) return false;
    frags.push(render(t, [p]));
    return true;
  };
  if (typeof raw === 'string') {
    if (raw.length === 0 || raw.length > MAX_NOTE_TOKENS) return null;
    for (const ch of raw) if (!code(B36.indexOf(ch))) return null;
  } else if (Array.isArray(raw)) {
    if (raw.length === 0 || raw.length > MAX_NOTE_TOKENS) return null;
    for (const t of raw) {
      if (typeof t === 'string') {
        if (!isStr(t)) return null;
        frags.push(t);
      } else if (typeof t === 'number') {
        if (!code(t)) return null;
      } else if (Array.isArray(t) && t.length === 2) {
        if (!code(t[0], t[1])) return null;
      } else return null;
    }
  } else return null;
  const note = frags.join(NOTE_SEP);
  return note.length <= MAX_STR ? note : null;
}

function packMsg(msg: string): unknown {
  for (let c = 0; c < WARN_C.length; c++) {
    const params = matchTpl(WARN_C[c], msg);
    if (!params) continue;
    return params.length === 0 ? c : [c, ...params.map(packParam)];
  }
  return msg;
}

function unpackMsg(raw: unknown): string | null {
  let out: string | null = null;
  if (typeof raw === 'string') out = raw;
  else if (typeof raw === 'number') {
    if (!isInt(raw, WARN_C.length - 1) || WARN_C[raw].parts.length !== 1) return null;
    out = WARN_C[raw].parts[0];
  } else if (Array.isArray(raw) && raw.length >= 2 && raw.length <= MAX_PARAMS + 1) {
    const c = raw[0];
    if (!isInt(c, WARN_C.length - 1) || WARN_C[c].parts.length !== raw.length) return null;
    const params: string[] = [];
    for (const p of raw.slice(1)) {
      const s = unpackParam(p);
      if (s === null) return null;
      params.push(s);
    }
    out = render(WARN_C[c], params);
  }
  return out !== null && isStr(out) ? out : null;
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const validDate = (s: string) => DATE_RE.test(s) && addDays(s, 0) === s;

/** Bỏ các phần tử "rỗng" (0) ở cuối mảng tối giản. */
function trim<T extends unknown[]>(a: T): T {
  while (a.length && a[a.length - 1] === 0) a.pop();
  return a;
}

function packRequest(q: TripRequest): unknown[] {
  const opt = <T>(v: T | undefined): T | 0 => (v === undefined ? 0 : v);
  return trim([
    q.city,
    q.days,
    q.people,
    BUDGETS.indexOf(q.budget),
    q.interests,
    PACES.indexOf(q.pace),
    opt(q.startDate),
    opt(q.arriveTime),
    opt(q.departTime),
    q.hotel ? [q.hotel.lat, q.hotel.lng, q.hotel.name] : 0,
    opt(q.lockedIds),
    opt(q.excludedIds),
  ]);
}

function unpackRequest(raw: unknown): TripRequest | null {
  if (!Array.isArray(raw) || raw.length < 5 || raw.length > 12) return null;
  const [city, days, people, budget, interests, pace = 0, startDate = 0, arrive = 0, depart = 0, hotel = 0, locked = 0, excluded = 0] =
    raw as unknown[];
  if (!isInt(budget, BUDGETS.length - 1) || !isInt(pace, PACES.length - 1)) return null;
  const q: Record<string, unknown> = { city, days, people, budget: BUDGETS[budget], interests };
  if (pace) q.pace = PACES[pace];
  if (startDate !== 0) q.startDate = startDate;
  if (arrive !== 0) q.arriveTime = arrive;
  if (depart !== 0) q.departTime = depart;
  if (hotel !== 0) {
    if (!Array.isArray(hotel) || hotel.length !== 3) return null;
    q.hotel = { lat: hotel[0], lng: hotel[1], name: hotel[2] };
  }
  if (locked !== 0) q.lockedIds = locked;
  if (excluded !== 0) q.excludedIds = excluded;
  return checkRequest(q);
}

function packDates(days: DayPlan[]): unknown {
  if (days.every((d) => d.date === undefined)) return 0;
  const first = days[0].date;
  if (first !== undefined && validDate(first) && days.every((d, i) => d.date === addDays(first, i))) return first;
  return days.map((d) => d.date ?? '');
}

function toCompactV2(plan: Plan): unknown[] {
  const warnings = plan.warnings.map((w) => w.slice(0, MAX_STR)).slice(0, MAX_LIST);
  const days = plan.days.map((day) => {
    let prevEnd: number | undefined;
    const items = day.items.map((it) => {
      const s = minOf(it.start);
      const e = minOf(it.end);
      const gap = s - (prevEnd ?? 0) - it.travelMinFromPrev;
      const r: unknown[] = [it.placeId, gap, e - s, it.travelMinFromPrev, it.meal ? MEALS.indexOf(it.meal) : 0];
      if (it.note !== undefined) {
        r.push(packNote(it.note.slice(0, MAX_STR), { travel: it.travelMinFromPrev, gap: prevEnd === undefined ? undefined : gap }));
      }
      prevEnd = e;
      return trim(r);
    });
    const row: unknown[] = [day.area, day.totalTravelMin, items];
    if (day.freeSlots) {
      row.push(
        day.freeSlots.map((f) => {
          const s = minOf(f.start);
          const len = minOf(f.end) - s;
          const r: unknown[] = [s, len, f.suggestionIds ?? 0];
          if (f.minutes !== len || f.label !== FREE_LABEL) r.push(f.minutes);
          if (f.label !== FREE_LABEL) r.push(f.label);
          return trim(r);
        }),
      );
    }
    return row;
  });
  const errors =
    plan.errors === undefined
      ? 0
      : plan.errors.slice(0, MAX_LIST).map((e) => {
          const ci = ERROR_CODES.indexOf(e.code);
          const wi = warnings.indexOf(e.message);
          return [ci >= 0 ? ci : e.code, wi >= 0 ? wi : e.message];
        });
  const created = Date.parse(plan.createdAt);
  return trim([
    packRequest(plan.request),
    Number.isFinite(created) && new Date(created).toISOString() === plan.createdAt ? created : plan.createdAt,
    packDates(plan.days),
    days,
    warnings.length ? warnings.map(packMsg) : 0,
    STATUSES.indexOf(plan.status),
    errors,
  ]);
}

function fromCompactV2(raw: unknown): Plan | null {
  if (!Array.isArray(raw) || raw.length < 4 || raw.length > 7) return null;
  const [q, created, dates, rawDays, rawWarn = 0, status = 0, rawErr = 0] = raw as unknown[];
  const request = unpackRequest(q);
  if (!request) return null;

  let createdAt: string;
  if (typeof created === 'number') {
    if (!isInt(created, 4_102_444_800_000)) return null; // ≤ năm 2100
    createdAt = new Date(created).toISOString();
  } else if (isStr(created, 40)) createdAt = created;
  else return null;

  if (!Array.isArray(rawDays) || rawDays.length === 0 || rawDays.length > MAX_DAYS) return null;
  let dateOf: (i: number) => string | undefined;
  if (dates === 0) dateOf = () => undefined;
  else if (typeof dates === 'string') {
    if (!validDate(dates)) return null;
    dateOf = (i) => addDays(dates, i);
  } else if (Array.isArray(dates) && dates.length === rawDays.length && dates.every((d) => isStr(d, 10))) {
    dateOf = (i) => (dates[i] as string) || undefined;
  } else return null;

  const days: DayPlan[] = [];
  for (let i = 0; i < rawDays.length; i++) {
    const d = rawDays[i];
    if (!Array.isArray(d) || d.length < 3 || d.length > 4 || !isStr(d[0], 60) || !isInt(d[1], 24 * 60)) return null;
    if (!Array.isArray(d[2]) || d[2].length > MAX_ITEMS) return null;
    const items: PlanItem[] = [];
    let prevEnd: number | undefined;
    for (const r of d[2] as unknown[]) {
      // Phần tử 0 ở cuối bị cắt khi mã hoá → mặc định 0.
      if (!Array.isArray(r) || r.length < 1 || r.length > 6 || !isStr(r[0], 80)) return null;
      const [id, gap = 0, dur = 0, travel = 0, meal = 0, note] = r as unknown[];
      if (!isSInt(gap) || !isSInt(dur) || !isInt(travel, 1440) || !isInt(meal, MEALS.length - 1)) return null;
      const s = (prevEnd ?? 0) + travel + gap;
      const e = s + dur;
      if (!isInt(s, 1440) || !isInt(e, 1440)) return null;
      const it: PlanItem = { placeId: id as string, start: fmt(s), end: fmt(e), travelMinFromPrev: travel };
      if (MEALS[meal]) it.meal = MEALS[meal];
      if (note !== undefined) {
        const n = unpackNote(note, { travel, gap: prevEnd === undefined ? undefined : gap });
        if (n === null) return null;
        it.note = n;
      }
      prevEnd = e;
      items.push(it);
    }
    const day: DayPlan = { day: i + 1, area: d[0], items, totalTravelMin: d[1] };
    const date = dateOf(i);
    if (date) day.date = date;
    if (d[3] !== undefined) {
      if (!Array.isArray(d[3]) || d[3].length > MAX_ITEMS) return null;
      const slots: FreeSlot[] = [];
      for (const f of d[3] as unknown[]) {
        if (!Array.isArray(f) || f.length > 5) return null;
        const [s = 0, len = 0, sugg = 0, minutes = len, label = FREE_LABEL] = f as unknown[];
        if (!isInt(s, 1440) || !isSInt(len) || !isInt(s + len, 1440) || !isInt(minutes, 1440) || !isStr(label, 80)) {
          return null;
        }
        const slot: FreeSlot = { start: fmt(s), end: fmt(s + len), minutes, label };
        if (sugg !== 0) {
          if (!Array.isArray(sugg) || sugg.length > 10 || !sugg.every((x) => isStr(x, 80))) return null;
          slot.suggestionIds = sugg as string[];
        }
        slots.push(slot);
      }
      day.freeSlots = slots;
    }
    days.push(day);
  }

  const warnings: string[] = [];
  if (rawWarn !== 0) {
    if (!Array.isArray(rawWarn) || rawWarn.length > MAX_LIST) return null;
    for (const w of rawWarn) {
      const s = unpackMsg(w);
      if (s === null) return null;
      warnings.push(s);
    }
  }
  const plan: Plan = { request, days, createdAt, warnings };
  if (!isInt(status, STATUSES.length - 1)) return null;
  if (STATUSES[status]) plan.status = STATUSES[status];
  if (rawErr !== 0) {
    if (!Array.isArray(rawErr) || rawErr.length > MAX_LIST) return null;
    const errs: { code: string; message: string }[] = [];
    for (const x of rawErr) {
      if (!Array.isArray(x) || x.length !== 2) return null;
      const code = typeof x[0] === 'number' ? (isInt(x[0], ERROR_CODES.length - 1) ? ERROR_CODES[x[0]] : null) : isStr(x[0], 60) ? x[0] : null;
      const message = typeof x[1] === 'number' ? (isInt(x[1], warnings.length - 1) ? warnings[x[1]] : null) : isStr(x[1]) ? x[1] : null;
      if (code === null || message === null) return null;
      errs.push({ code, message });
    }
    plan.errors = errs;
  }
  return plan;
}

// ---------- base64url (không dùng Buffer để chạy được ở browser) ----------
function bytesToB64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(s: string): Uint8Array {
  if (s.length % 4 === 1) throw new Error('base64url sai độ dài');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function deflateRaw(data: Uint8Array): Uint8Array {
  const d = new Deflate({ raw: true, level: 9 });
  d.push(data, true);
  if (d.err) throw new Error(`deflate lỗi: ${d.msg}`);
  return d.result as Uint8Array;
}

/** Giải nén có giới hạn: vượt `limit` byte → ném lỗi ngay (không giải nén hết). */
function inflateRawLimited(data: Uint8Array, limit: number): Uint8Array {
  const inf = new Inflate({ raw: true, chunkSize: 16 * 1024 });
  const chunks: Uint8Array[] = [];
  let total = 0;
  inf.onData = (chunk: Uint8Array) => {
    total += chunk.length;
    if (total > limit) throw new Error('Dữ liệu giải nén quá lớn.');
    chunks.push(chunk);
  };
  let ended = false;
  inf.onEnd = (status: number) => {
    ended = status === 0;
  };
  inf.push(data, true);
  if (inf.err || !ended) throw new Error(`inflate lỗi: ${inf.msg || 'dữ liệu không trọn vẹn'}`);
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.length;
  }
  return out;
}

/** Ký tự phiên bản (ký tự đầu của code). */
export const CODE_VERSION = { v2: '2', v2Raw: 'k', v1: 'z', v1Raw: 'j' } as const;

export interface EncodeOptions {
  /** Không nén (tiền tố 'k' với v2, 'j' với v1), dùng để debug/so sánh. */
  noCompression?: boolean;
  /** Sinh định dạng cũ v1 (chỉ để test tương thích ngược). Mặc định v2. */
  format?: 'v1' | 'v2';
}

/** Plan → chuỗi base64url an toàn cho query string (không cần encodeURIComponent). */
export function encodePlan(plan: Plan, opts: EncodeOptions = {}): string {
  const v1 = opts.format === 'v1';
  const json = new TextEncoder().encode(JSON.stringify(v1 ? toCompactV1(plan) : toCompactV2(plan)));
  if (opts.noCompression) return (v1 ? CODE_VERSION.v1Raw : CODE_VERSION.v2Raw) + bytesToB64url(json);
  return (v1 ? CODE_VERSION.v1 : CODE_VERSION.v2) + bytesToB64url(deflateRaw(json));
}

/** Chuỗi từ encodePlan (v2 hoặc v1 cũ) → Plan; dữ liệu hỏng/không hợp lệ/quá lớn → null (không ném lỗi). */
export function decodePlan(code: unknown): Plan | null {
  if (typeof code !== 'string' || code.length < 2 || code.length > MAX_CODE_LEN) return null;
  if (!/^[zj2k][A-Za-z0-9_-]+$/.test(code)) return null;
  const ver = code[0];
  try {
    let bytes = b64urlToBytes(code.slice(1));
    if (ver === 'z' || ver === '2') bytes = inflateRawLimited(bytes, MAX_DECODED_BYTES);
    else if (bytes.length > MAX_DECODED_BYTES) return null;
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    return ver === 'z' || ver === 'j' ? fromCompactV1(data) : fromCompactV2(data);
  } catch {
    return null;
  }
}
