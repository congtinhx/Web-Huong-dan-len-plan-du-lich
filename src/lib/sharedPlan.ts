/**
 * Làm sạch plan TRƯỚC KHI HIỂN THỊ CHO NGƯỜI KHÁC (link chia sẻ /plan?c=…, /p/<id>) và trước khi lưu.
 *
 * Vì sao: plan trong link / trong body POST /api/plans do client gửi, nên người xấu có thể nhét chữ tùy ý
 * (vd "Đặt cọc qua STK …") vào cảnh báo, ghi chú, nhãn khoảng nghỉ, tên khu, tên khách sạn rồi gửi link
 * mang domain của app cho nạn nhân. Ở đây chỉ GIỮ những câu khớp đúng mẫu planner/API tự sinh, với tham số
 * thuộc loại cho phép (số, giờ, id/tên địa điểm có thật…). Mọi thứ khác bị bỏ hoặc thay bằng chữ cố định.
 *
 * Hàm thuần, không phụ thuộc node → dùng được ở server (trang, API) và client.
 * Khi planner thêm câu cảnh báo mới: thêm mẫu vào WARN_RULES (test sharedPlan.test.ts sẽ báo nếu quên).
 */
import { HOTEL_AREAS } from '@/components/meta';
import { getCity } from '@/lib/geo';
import type { DayPlan, FreeSlot, Place, Plan, PlanItem } from '@/lib/types';

type Kind =
  | 'int' // số nguyên ≤ 4 chữ số
  | 'time' // HH:MM
  | 'id' // id địa điểm có thật
  | 'slug' // chuỗi dạng id (a-z0-9-), không nhất thiết có thật
  | 'name' // tên địa điểm có thật
  | 'nameOrId'
  | 'city' // id thành phố dạng slug
  | 'rawTime' // giá trị giờ người dùng nhập sai (chỉ số và : . - h)
  | 'rawDate' // giá trị ngày người dùng nhập sai (chỉ số và - / .)
  | 'span'; // "" hoặc " (đến HH:MM, về HH:MM)"

const SAFETY =
  'An toàn: đi trước 06:00 — đèo tối, sương mù, 12–15°C; nên đi taxi/xe có người lái quen đường, mang áo ấm';
export const FREE_LABEL = 'Nghỉ/tự do';
const NOTE_SEP = ' · ';

/** Mẫu cảnh báo / thông điệp lỗi do planner + API tự sinh. `{}` = tham số, kèm loại tham số. */
const WARN_RULES: readonly [string, Kind[]][] = [
  ["Ngày {}: chặng từ khách sạn tới {} ~{}' (vượt 45', ngoại lệ ≤55' cho săn mây/bình minh).", ['int', 'name', 'int']],
  [`Ngày {}: ${SAFETY}.`, ['int']],
  ['Ngày {}: giờ về {} quá sớm nên không còn thời gian tham quan/ăn uống — ngày này chỉ còn trả phòng và di chuyển.', ['int', 'time']],
  ['Ngày {}: đến lúc {} nên chỉ còn nhận phòng, nghỉ ngơi.', ['int', 'time']],
  ["Ngày {}: chỉ xếp được {}/{} điểm (giờ mở cửa / chặng ≤45').", ['int', 'int', 'int']],
  ["Ngày {}: không tìm được lịch khả thi (thiếu quán ăn mở cửa hoặc chặng >45').", ['int']],
  ["Ngày {}: không xếp được điểm xa trung tâm trong giới hạn chặng 45'.", ['int']],
  ["Ngày {}: không thể xếp hết điểm bắt buộc trong giờ mở cửa/chặng ≤45'.", ['int']],
  ['Không xếp được điểm ghim {}.', ['id']],
  ['Điểm ghim {} không tồn tại trong dữ liệu, bỏ qua.', ['slug']],
  ['Điểm ghim {} sai thành phố hoặc đã đóng cửa, bỏ qua.', ['id']],
  ['Điểm {} vừa ghim vừa loại — ưu tiên loại.', ['id']],
  ['Điểm ghim {} là cùng địa điểm với {} (đã ghim) — chỉ xếp {}.', ['id', 'id', 'id']],
  ['Thiếu điểm cụ thể nên có dùng điểm chung theo khu vực (tag khu-vuc).', []],
  ['Đã ghim điểm xa trung tâm (Cầu Đất) dù chuyến dưới 3 ngày — dành riêng 1 ngày.', []],
  ['Không còn bữa trống để đặt quán ghim {}.', ['id']],
  ['Điểm ghim {} không mở cửa/không đúng khung giờ vào ngày nào của chuyến.', ['id']],
  ['Quá nhiều điểm ghim, không đặt được {}.', ['id']],
  ['Bản thử nghiệm chỉ lập tối đa {} ngày, mình đã rút gọn lịch trình.', ['int']],
  ['"{}" được nhiều người báo đã đóng cửa nên tạm ẩn khỏi lịch trình.', ['nameOrId']],
  ['Ngày bắt đầu "{}" không hợp lệ, dùng ngày mai.', ['rawDate']],
  ['Giờ đến "{}" không hợp lệ (cần HH:MM), bỏ qua.', ['rawTime']],
  ['Giờ về "{}" không hợp lệ (cần HH:MM), bỏ qua.', ['rawTime']],
  ['Giờ về {} phải sau giờ đến {} khi đi 1 ngày.', ['time', 'time']],
  ['Số ngày phải là số nguyên từ {} đến {} (nhận được: {}).', ['int', 'int', 'rawDate']],
  ['Không có địa điểm nào cho thành phố "{}".', ['city']],
  [
    'Không còn khung giờ nào để xếp hoạt động hay bữa ăn{}: hãy đến sớm hơn, về muộn hơn hoặc tăng số ngày.',
    ['span'],
  ],
];

/** Mẫu ghi chú từng mục (planner nối các đoạn bằng " · "). */
const NOTE_RULES: readonly [string, Kind[]][] = [
  ['Bạn đã ghim', []],
  ['Khám phá: điểm ít người biết', []],
  ['Đang hot', []],
  ['Săn mây/bình minh: dậy sớm, mang áo ấm', []],
  ['Ngắm hoàng hôn', []],
  ['Buổi tối', []],
  ["Chặng sáng sớm ~{}' (ngoại lệ ≤55' cho săn mây/bình minh)", ['int']],
  [SAFETY, []],
  ['Nghỉ/tự do ~{} phút trước mục này', ['int']],
  ['Có ~{} phút tự do trước mục này', ['int']],
];

/** Lỗi có mã: thông điệp gốc không khớp mẫu → thay bằng câu cố định theo mã. */
const ERROR_FALLBACK: Readonly<Record<string, string>> = {
  DAYS_OUT_OF_RANGE: 'Số ngày nằm ngoài phạm vi hỗ trợ.',
  NO_PLACES: 'Thành phố này chưa có dữ liệu địa điểm.',
  INVALID_TIMES: 'Giờ đến / giờ về chưa hợp lý.',
  DAY_INFEASIBLE: 'Có ngày không xếp được lịch khả thi.',
  FEW_ACTIVITIES: 'Có ngày hơi ít điểm tham quan.',
  LOCKED_NOT_PLACED: 'Có điểm đã khóa nhưng không xếp được vào lịch.',
  LOCKED_NOT_FOUND: 'Có điểm đã khóa không còn trong dữ liệu.',
  NO_TIME_WINDOW: 'Không còn khung giờ nào để xếp hoạt động.',
  VALIDATION: 'Lịch có chỗ chưa thật chuẩn, bạn kiểm tra lại giờ giấc giúp mình.',
};

const RE: Record<Exclude<Kind, 'id' | 'name' | 'nameOrId'>, RegExp> = {
  int: /^\d{1,4}$/,
  time: /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/,
  slug: /^[a-z0-9]+(-[a-z0-9]+)*$/,
  city: /^[a-z]+(-[a-z]+)*$/,
  rawTime: /^[0-9:.\-hH ]{0,10}$/,
  rawDate: /^[0-9\-/.]{0,12}$/,
  span: /^(| \((đến ([01]\d|2[0-3]):[0-5]\d|về ([01]\d|2[0-3]):[0-5]\d|đến ([01]\d|2[0-3]):[0-5]\d, về ([01]\d|2[0-3]):[0-5]\d)\))$/,
};

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
interface Rule {
  parts: string[];
  re: RegExp;
  kinds: Kind[];
}
const compile = ([t, kinds]: [string, Kind[]]): Rule => {
  const parts = t.split('{}');
  if (parts.length - 1 !== kinds.length) throw new Error(`Mẫu sai số tham số: ${t}`);
  return { parts, kinds, re: new RegExp(`^${parts.map(escRe).join('([^]*?)')}$`) };
};
const WARN_C = WARN_RULES.map(compile);
const NOTE_C = NOTE_RULES.map(compile);

interface Known {
  ids: Set<string>;
  names: Set<string>;
}

function paramOk(kind: Kind, v: string, k: Known): boolean {
  if (v.length > 120) return false;
  if (kind === 'id') return k.ids.has(v);
  if (kind === 'name') return k.names.has(v);
  if (kind === 'nameOrId') return k.names.has(v) || k.ids.has(v);
  if (kind === 'slug') return v.length <= 80 && RE.slug.test(v);
  return RE[kind].test(v);
}

function matches(rules: Rule[], text: string, k: Known): boolean {
  for (const r of rules) {
    const m = r.re.exec(text);
    if (!m) continue;
    const params = m.slice(1);
    // Regex lười có thể chia tham số sai khi mẫu lặp chữ → dựng lại để chắc chắn khớp đúng chuỗi.
    let rebuilt = r.parts[0];
    params.forEach((p, i) => (rebuilt += p + r.parts[i + 1]));
    if (rebuilt !== text) continue;
    if (params.every((p, i) => paramOk(r.kinds[i], p, k))) return true;
  }
  return false;
}

/** Câu cảnh báo / thông điệp lỗi có thuộc danh sách câu do planner/API sinh không. */
export function isTrustedMessage(text: string, places: readonly Place[]): boolean {
  return typeof text === 'string' && matches(WARN_C, text, knownOf(places));
}

function knownOf(places: readonly Place[]): Known {
  return { ids: new Set(places.map((p) => p.id)), names: new Set(places.map((p) => p.name)) };
}

function cleanNote(note: string | undefined, k: Known): string | undefined {
  if (!note) return undefined;
  const kept = note.split(NOTE_SEP).filter((frag) => matches(NOTE_C, frag, k));
  return kept.length ? kept.join(NOTE_SEP) : undefined;
}

const HOTEL_NAMES = new Set(['Khách sạn', ...HOTEL_AREAS.map((a) => `Khách sạn khu ${a.label}`)]);
/** Tên khách sạn tự nhập (qua API) chỉ được hiển thị nếu trông như một cái tên: ngắn, chỉ chữ/số/dấu cơ bản. */
const HOTEL_NAME_RE = /^[\p{L}\p{M}\d .,'&()–-]{2,60}$/u;
/** Dấu hiệu nội dung lừa đảo / liên hệ: dãy số dài (STK, SĐT), link, từ khoá chuyển tiền. */
const HOTEL_NAME_BAD =
  /\d{4,}|https?|www|\.(com|vn|net|me|io)\b|@|zalo|telegram|liên hệ|lien he|chuyển khoản|chuyen khoan|stk|số tài khoản|so tai khoan|đặt cọc|dat coc|ngân hàng|ngan hang|momo|bank|hotline/iu;

export function isSafeHotelName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (HOTEL_NAMES.has(name)) return true;
  return HOTEL_NAME_RE.test(name) && !HOTEL_NAME_BAD.test(name);
}

/** Khu của ngày: phải là khu có thật của thành phố; không thì lấy khu xuất hiện nhiều nhất trong các mục. */
function cleanArea(area: string, items: PlanItem[], byId: Map<string, Place>, areas: Set<string>): string {
  if (areas.has(area)) return area;
  const count = new Map<string, number>();
  for (const it of items) {
    const a = byId.get(it.placeId)?.area;
    if (a) count.set(a, (count.get(a) ?? 0) + 1);
  }
  let best = '';
  let n = 0;
  for (const [a, c] of count) if (c > n) [best, n] = [a, c];
  return best;
}

/**
 * Bản plan an toàn để hiển thị cho người khác. `places` = TOÀN BỘ địa điểm của thành phố (để nhận ra tên/id
 * trong câu cảnh báo). Trả null nếu thành phố không được hỗ trợ.
 */
export function sanitizeSharedPlan(plan: Plan, places: readonly Place[]): Plan | null {
  if (!plan || !plan.request || !getCity(plan.request.city)) return null;
  const k = knownOf(places);
  const byId = new Map(places.map((p) => [p.id, p]));
  const areas = new Set(places.map((p) => p.area));

  const days: DayPlan[] = plan.days.map((d) => {
    const items: PlanItem[] = d.items.map((it) => {
      const out: PlanItem = { placeId: it.placeId, start: it.start, end: it.end, travelMinFromPrev: it.travelMinFromPrev };
      if (it.meal) out.meal = it.meal;
      const note = cleanNote(it.note, k);
      if (note) out.note = note;
      return out;
    });
    const day: DayPlan = { ...d, items, area: cleanArea(d.area, items, byId, areas) };
    if (d.freeSlots) {
      day.freeSlots = d.freeSlots.map((f): FreeSlot => {
        const slot: FreeSlot = { start: f.start, end: f.end, minutes: f.minutes, label: FREE_LABEL };
        if (f.suggestionIds) slot.suggestionIds = f.suggestionIds.filter((id) => k.ids.has(id));
        return slot;
      });
    }
    return day;
  });

  const warnings = plan.warnings.filter((w) => matches(WARN_C, w, k));
  const out: Plan = { ...plan, days, warnings };
  if (plan.errors) {
    out.errors = plan.errors
      .filter((e) => Object.prototype.hasOwnProperty.call(ERROR_FALLBACK, e.code))
      .map((e) => ({ code: e.code, message: matches(WARN_C, e.message, k) ? e.message : ERROR_FALLBACK[e.code] }));
  }
  const req = { ...plan.request };
  req.interests = (req.interests ?? []).filter((x) => typeof x === 'string' && RE.slug.test(x) && x.length <= 40);
  if (req.hotel) req.hotel = { ...req.hotel, name: isSafeHotelName(req.hotel.name) ? req.hotel.name : 'Khách sạn' };
  out.request = req;
  return out;
}
