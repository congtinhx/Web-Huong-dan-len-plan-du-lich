import type { TripRequest } from '@/lib/types';
import { CITIES } from '@/lib/geo';
import { callGeminiJson } from './gemini';
import { hasPhrase, lowerVi, plainVi } from './text';
import { MIN_DAYS, PARSE_MAX_DAYS as MAX_DAYS, MIN_PEOPLE, MAX_PEOPLE } from '@/lib/tripLimits';

/**
 * Parse yêu cầu chuyến đi viết tự do (tiếng Việt).
 * - Luôn chạy heuristic (không cần key).
 * - Có GEMINI_API_KEY: gọi Gemini, validate từng trường; trường hợp lệ của LLM được ưu tiên,
 *   trường sai/thiếu dùng heuristic. Interests = hợp của hai bên (chỉ tag đã biết).
 */

export { MIN_DAYS, PARSE_MAX_DAYS as MAX_DAYS, MIN_PEOPLE, MAX_PEOPLE } from '@/lib/tripLimits';

/** Rule từ khóa: `raw` so với chuỗi có dấu (chữ thường), `plain` so với chuỗi bỏ dấu. */
interface KeywordRule {
  raw?: string[];
  plain?: string[];
}

function matches(rule: KeywordRule, raw: string, plain: string): boolean {
  return (
    (rule.raw ?? []).some((k) => hasPhrase(raw, k)) || (rule.plain ?? []).some((k) => hasPhrase(plain, k))
  );
}

/** Tag sở thích ↔ từ khóa. Tag trùng với tag trong dữ liệu địa điểm. */
export const INTEREST_RULES: Record<string, KeywordRule> = {
  'song-ao': { raw: ['sống ảo', 'chụp ảnh', 'chụp hình', 'ảnh đẹp', 'hình đẹp'], plain: ['song ao', 'chup anh', 'chup hinh'] },
  'check-in': { raw: ['điểm hot', 'nổi tiếng'], plain: ['check in', 'checkin', 'check-in', 'tiktok', 'hot trend'] },
  'thien-nhien': {
    raw: ['thiên nhiên', 'núi', 'rừng', 'thác', 'hồ', 'đồi', 'leo núi', 'cắm trại', 'cây xanh', 'đồi thông', 'rừng thông', 'săn mây'],
    plain: ['thien nhien', 'trekking', 'leo nui', 'cam trai', 'nature'],
  },
  'san-may': { raw: ['săn mây'], plain: ['san may'] },
  'an-vat': {
    raw: ['ăn vặt', 'quà vặt', 'ăn uống', 'ẩm thực', 'đồ ăn', 'ăn ngon', 'món ngon'],
    plain: ['an vat', 'qua vat', 'street food', 'am thuc', 'an uong', 'food tour'],
  },
  'dac-san': { raw: ['đặc sản', 'món địa phương'], plain: ['dac san'] },
  'lang-man': {
    raw: ['lãng mạn', 'cặp đôi', 'người yêu', 'hẹn hò', 'trăng mật', 'vợ chồng', 'bạn gái', 'bạn trai'],
    plain: ['lang man', 'cap doi', 'nguoi yeu', 'ny', 'honeymoon', 'hen ho', 'trang mat', 'couple'],
  },
  'gia-dinh': {
    raw: ['gia đình', 'trẻ em', 'con nhỏ', 'em bé', 'bố mẹ', 'ba mẹ', 'cả nhà', 'con nít', 'các bé'],
    plain: ['gia dinh', 'tre em', 'con nho', 'bo me', 'ca nha', 'family'],
  },
  dem: {
    raw: ['về đêm', 'đi đêm', 'chợ đêm', 'cuộc sống đêm', 'buổi tối', 'đi bar', 'quẩy'],
    plain: ['ve dem', 'cho dem', 'nightlife', 'bar', 'pub', 'quay dem'],
  },
  chay: { raw: ['ăn chay', 'đồ chay', 'món chay', 'chay'], plain: ['an chay', 'do chay', 'mon chay', 'vegan', 'vegetarian'] },
  chill: { raw: ['cà phê', 'thư giãn', 'quán cafe'], plain: ['cafe', 'coffee', 'chill', 'ca phe', 'thu gian'] },
  'mao-hiem': { raw: ['mạo hiểm', 'phiêu lưu', 'máng trượt'], plain: ['mao hiem', 'zipline', 'canyoning', 'phieu luu'] },
  'lich-su': { raw: ['lịch sử', 'di tích', 'bảo tàng'], plain: ['lich su', 'di tich', 'bao tang'] },
  'kien-truc': { raw: ['kiến trúc'], plain: ['kien truc'] },
  'tam-linh': { raw: ['chùa', 'tâm linh', 'thiền viện'], plain: ['tam linh', 'thien vien'] },
  hoa: { raw: ['hoa', 'vườn hoa', 'cánh đồng hoa'], plain: ['vuon hoa'] },
};

export const KNOWN_INTERESTS: string[] = Object.keys(INTEREST_RULES);

const BUDGET_RULES: Record<TripRequest['budget'], KeywordRule> = {
  low: {
    raw: ['tiết kiệm', 'rẻ', 'bình dân', 'ít tiền', 'sinh viên', 'eo hẹp', 'giá rẻ', 'kinh phí thấp'],
    plain: ['tiet kiem', 'binh dan', 'sinh vien', 'budget', 'cheap', 'backpack', 'phuot'],
  },
  high: {
    raw: ['sang chảnh', 'sang trọng', 'cao cấp', 'xịn', 'thoải mái chi', 'không lo tiền'],
    plain: ['sang chanh', 'sang trong', 'cao cap', 'luxury', 'vip', 'resort 5 sao'],
  },
  mid: { raw: ['vừa phải', 'trung bình', 'tầm trung', 'vừa túi tiền'], plain: ['tam trung', 'trung binh', 'vua phai'] },
};

/** "sang" (giàu) nhưng không phải "sang năm", "đi sang Đà Lạt"... */
const SANG_RE = new RegExp(
  '(?<![\\p{L}\\p{N}])sang(?![\\p{L}\\p{N}])(?!\\s+(?:năm|tuần|tháng|ngày|bên|đó|đây|chơi|đà|phú|hội|thăm))',
  'u',
);

const PACE_RULES: Record<NonNullable<TripRequest['pace']>, KeywordRule> = {
  relaxed: { raw: ['nhẹ nhàng', 'thong thả', 'thư thả', 'không vội', 'chậm rãi', 'đi chậm'], plain: ['thong tha', 'nhe nhang', 'slow'] },
  packed: { raw: ['đi nhiều', 'kín lịch', 'tranh thủ', 'càng nhiều càng tốt', 'dày đặc'], plain: ['kin lich', 'tranh thu'] },
  normal: {},
};

/** Bí danh thành phố (bỏ dấu). Chỉ id có trong CITIES mới được dùng. */
const CITY_ALIASES: Record<string, string[]> = {
  'da-lat': ['da lat', 'dalat', 'dl', 'thanh pho ngan hoa', 'xu suong mu'],
  'da-nang': ['da nang', 'danang', 'dn', 'hoi an', 'hoian'],
  'phu-quoc': ['phu quoc', 'phuquoc', 'pq', 'dao ngoc'],
};

function cityAliasList(): { id: string; aliases: string[] }[] {
  return CITIES.map((c) => {
    const base = new Set<string>([plainVi(c.name), plainVi(c.name).replace(/\s+/g, ''), c.id.replace(/-/g, ' '), c.id]);
    for (const a of CITY_ALIASES[c.id] ?? []) base.add(a);
    // alias dài trước để ưu tiên khớp cụ thể
    return { id: c.id, aliases: [...base].sort((a, b) => b.length - a.length) };
  });
}

const NUMBER_WORDS: Record<string, number> = {
  mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10,
};
const NUM = '(\\d{1,2}|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)';

function toNumber(tok: string): number {
  return /^\d+$/.test(tok) ? parseInt(tok, 10) : NUMBER_WORDS[tok] ?? NaN;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Cụm "3N2Đ" (đã bỏ dấu, chữ thường): "3n2d", "3 n 2 d". */
const NxD_RE = /(?<![a-z0-9])(\d{1,2})\s*n\s*(\d{1,2})\s*d(?![a-z])/;

function parseDays(plain: string): number | undefined {
  // 3N2Đ / 3n2d / 3 n 2 d
  let m = plain.match(NxD_RE);
  if (m) return clamp(parseInt(m[1], 10), MIN_DAYS, MAX_DAYS);
  m = plain.match(new RegExp(`(?<![a-z0-9])${NUM}\\s*ngay(?![a-z])`));
  if (m) {
    const n = toNumber(m[1]);
    if (n > 0) return clamp(n, MIN_DAYS, MAX_DAYS);
  }
  m = plain.match(new RegExp(`(?<![a-z0-9])${NUM}\\s*dem(?![a-z])`));
  if (m) {
    const n = toNumber(m[1]);
    if (n > 0) return clamp(n + 1, MIN_DAYS, MAX_DAYS);
  }
  if (/(?<![a-z0-9])(mot|1)\s*tuan/.test(plain)) return 7;
  if (/cuoi tuan/.test(plain)) return 2;
  return undefined;
}

/** Danh từ đếm người sau số: "4 người", "4 ng", "5 bạn", "8 đứa", "3 khách", "4 pax", "4 mạng". */
const PEOPLE_NOUN = '(?:nguoi|ng|ban|dua|khach|thanh vien|mang|pax)';
/** Trẻ em đi kèm: "2 trẻ em", "1 bé", "2 con". */
const KID_NOUN = '(?:tre em|tre nho|be|chau|dua tre|con|nhoc)';

function parsePeople(raw: string, plain: string): number | undefined {
  // Xoá cụm số ngày/đêm/tuần trước để số ngày không bị đọc thành số người ("3N2Đ", "2 ngày", "1 đêm").
  const p = plain
    .replace(new RegExp(NxD_RE.source, 'g'), ' ')
    .replace(new RegExp(`(?<![a-z0-9])${NUM}\\s*(?:ngay|dem|tuan)(?![a-z])`, 'g'), ' ');

  // "nhóm 5", "nhóm bạn 5 người", "đoàn gồm 10"
  let m = p.match(new RegExp(`(?:nhom|team|hoi|doan)\\s*(?:ban\\s*)?(?:gom\\s*|co\\s*)?${NUM}(?![a-z0-9])`));
  if (m) {
    const n = toNumber(m[1]);
    if (n > 0) return clamp(n, MIN_PEOPLE, MAX_PEOPLE);
  }
  const kids = p.match(new RegExp(`(?<![a-z0-9])${NUM}\\s*${KID_NOUN}(?![a-z])`));
  const kidCount = kids ? toNumber(kids[1]) || 0 : 0;
  // "2 người lớn 1 trẻ em" → cộng dồn
  const adults = p.match(new RegExp(`(?<![a-z0-9])${NUM}\\s*nguoi lon`));
  if (adults) {
    const n = toNumber(adults[1]) + kidCount;
    if (n > 0) return clamp(n, MIN_PEOPLE, MAX_PEOPLE);
  }
  m = p.match(new RegExp(`(?<![a-z0-9])${NUM}\\s*${PEOPLE_NOUN}(?![a-z])`));
  if (m) {
    const n = toNumber(m[1]);
    if (n > 0) return clamp(n, MIN_PEOPLE, MAX_PEOPLE);
  }
  if (hasPhrase(raw, 'một mình') || hasPhrase(plain, 'solo') || hasPhrase(plain, 'mot minh') || hasPhrase(plain, '1 minh')) {
    return 1;
  }
  // "2 vợ chồng", "cặp đôi", "người yêu" = 2 người; kèm "1 bé"/"2 con" thì cộng thêm.
  if (
    matches(
      { raw: ['cặp đôi', 'vợ chồng', 'hai đứa', 'người yêu', 'bạn gái', 'bạn trai'], plain: ['cap doi', 'couple', 'ny', 'vo chong'] },
      raw,
      plain,
    )
  ) {
    return clamp(2 + kidCount, MIN_PEOPLE, MAX_PEOPLE);
  }
  return undefined;
}

/**
 * Cứu một phần chữ bị hỏng mã hoá khi client gửi không phải UTF-8 (vd. PowerShell 5.1
 * Invoke-RestMethod biến "người" → "ng??i", "ngày" → "ng\uFFFDy"). Chỉ sửa các từ quyết định số ngày/người.
 */
function repairLossy(plain: string): string {
  if (!/[?\uFFFD]/.test(plain)) return plain;
  return plain
    .replace(/(?<![a-z])ng[?\uFFFD]y(?![a-z])/g, 'ngay')
    .replace(/(?<![a-z])ng[?\uFFFD]{1,2}i(?![a-z])/g, 'nguoi')
    .replace(/(?<![a-z])[?\uFFFD]{1,2}m(?![a-z])/g, 'dem')
    .replace(/(?<![a-z])[?\uFFFD]{1,3}\s*l[?\uFFFD]t(?![a-z])/g, 'da lat');
}

/** Parser heuristic tiếng Việt, không cần key. Chỉ trả các trường nhận ra được. */
export function heuristicParse(text: string): Partial<TripRequest> {
  const raw = lowerVi(text ?? '');
  const plain = repairLossy(plainVi(text ?? ''));
  const out: Partial<TripRequest> = {};
  if (!plain) return out;

  for (const c of cityAliasList()) {
    if (c.aliases.some((a) => hasPhrase(plain, a))) {
      out.city = c.id;
      break;
    }
  }

  const days = parseDays(plain);
  if (days !== undefined) out.days = days;

  const people = parsePeople(raw, plain);
  if (people !== undefined) out.people = people;

  // high trước low: "không cần tiết kiệm, đi sang" hiếm; ưu tiên low nếu cả hai (an toàn chi phí)
  if (matches(BUDGET_RULES.low, raw, plain)) out.budget = 'low';
  else if (matches(BUDGET_RULES.high, raw, plain) || SANG_RE.test(raw)) out.budget = 'high';
  else if (matches(BUDGET_RULES.mid, raw, plain)) out.budget = 'mid';

  if (matches(PACE_RULES.relaxed, raw, plain)) out.pace = 'relaxed';
  else if (matches(PACE_RULES.packed, raw, plain)) out.pace = 'packed';

  const interests = KNOWN_INTERESTS.filter((tag) => matches(INTEREST_RULES[tag], raw, plain));
  if (interests.length) out.interests = interests;

  return out;
}

/* ---------------- Validator nhẹ cho output LLM (không thêm dependency) ---------------- */

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

/** Validate từng trường của output LLM; trả các trường hợp lệ. */
export function validateLlmRequest(value: unknown): Partial<TripRequest> {
  const out: Partial<TripRequest> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const v = value as Record<string, unknown>;

  if (typeof v.city === 'string' && CITIES.some((c) => c.id === v.city)) out.city = v.city;
  if (isInt(v.days) && v.days >= MIN_DAYS && v.days <= MAX_DAYS) out.days = v.days;
  if (isInt(v.people) && v.people >= MIN_PEOPLE && v.people <= MAX_PEOPLE) out.people = v.people;
  if (v.budget === 'low' || v.budget === 'mid' || v.budget === 'high') out.budget = v.budget;
  if (v.pace === 'relaxed' || v.pace === 'normal' || v.pace === 'packed') out.pace = v.pace;
  if (Array.isArray(v.interests)) {
    const tags = [...new Set(v.interests.filter((t): t is string => typeof t === 'string' && KNOWN_INTERESTS.includes(t)))];
    if (tags.length) out.interests = tags;
  }
  return out;
}

function requestSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      city: { type: ['string', 'null'], enum: [...CITIES.map((c) => c.id), null] },
      days: { type: ['integer', 'null'], minimum: MIN_DAYS, maximum: MAX_DAYS },
      people: { type: ['integer', 'null'], minimum: MIN_PEOPLE, maximum: MAX_PEOPLE },
      budget: { type: ['string', 'null'], enum: ['low', 'mid', 'high', null] },
      pace: { type: ['string', 'null'], enum: ['relaxed', 'normal', 'packed', null] },
      interests: { type: 'array', items: { type: 'string', enum: KNOWN_INTERESTS } },
    },
    required: ['city', 'days', 'people', 'budget', 'interests'],
  };
}

const SYSTEM_PROMPT = [
  'Bạn trích xuất yêu cầu chuyến du lịch từ câu tiếng Việt. Chỉ trả JSON đúng schema.',
  `city là một trong: ${CITIES.map((c) => `${c.id} (${c.name})`).join(', ')}; không rõ thì null.`,
  'days: số ngày (3N2Đ = 3). people: số người. budget: low (tiết kiệm/rẻ), mid, high (sang/cao cấp).',
  `interests chỉ chọn trong: ${KNOWN_INTERESTS.join(', ')}.`,
  'Không đoán bừa: trường nào không có thông tin thì để null.',
].join('\n');

/** Parse câu tự do → Partial<TripRequest>. Không key / LLM lỗi → chỉ heuristic. */
export async function parseTripText(text: string): Promise<Partial<TripRequest>> {
  const heuristic = heuristicParse(text);
  if (!text || !text.trim()) return heuristic;

  const llmRaw = await callGeminiJson({
    system: SYSTEM_PROMPT,
    prompt: text.slice(0, 1000),
    schema: requestSchema(),
    temperature: 0.1,
  });
  if (llmRaw === null) return heuristic;

  const llm = validateLlmRequest(llmRaw);
  const merged: Partial<TripRequest> = { ...heuristic, ...llm };
  // Số ngày/người mà heuristic đọc được là từ con số viết rõ trong câu ("2 ngày 4 người", "3N2Đ"):
  // giữ heuristic để LLM không tráo ngày ↔ người hay trả số khác; LLM chỉ bù khi heuristic không thấy.
  if (heuristic.days !== undefined) merged.days = heuristic.days;
  if (heuristic.people !== undefined) merged.people = heuristic.people;
  const interests = [...new Set([...(llm.interests ?? []), ...(heuristic.interests ?? [])])];
  if (interests.length) merged.interests = interests;
  else delete merged.interests;
  return merged;
}
