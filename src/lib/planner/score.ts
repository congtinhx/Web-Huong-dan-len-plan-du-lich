import type { Place, TripRequest } from '@/lib/types';

/** Bỏ dấu tiếng Việt, về dạng kebab không dấu: "Thiên nhiên" → "thien-nhien". */
export function normalizeKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Sở thích phổ biến → danh mục/tag tương ứng trong dữ liệu. */
const INTEREST_SYNONYMS: Record<string, string[]> = {
  'thien-nhien': ['nature', 'thien-nhien', 'ho', 'thac', 'nui', 'rung-thong', 'vuon'],
  nature: ['nature', 'thien-nhien'],
  'ca-phe': ['cafe'],
  cafe: ['cafe'],
  coffee: ['cafe'],
  'an-uong': ['food', 'dac-san', 'an-vat'],
  'am-thuc': ['food', 'dac-san', 'an-vat'],
  food: ['food', 'dac-san', 'an-vat'],
  'an-vat': ['an-vat'],
  'check-in': ['check-in', 'song-ao', 'doc-la'],
  'song-ao': ['check-in', 'song-ao'],
  checkin: ['check-in'],
  dem: ['nightlife', 'dem'],
  'cuoc-song-dem': ['nightlife', 'dem'],
  nightlife: ['nightlife', 'dem'],
  'van-hoa': ['van-hoa', 'lich-su', 'bao-tang', 'chua', 'kien-truc'],
  'lich-su': ['lich-su', 'bao-tang', 'kien-truc'],
  'kien-truc': ['kien-truc', 'kien-truc-phap'],
  'tam-linh': ['chua', 'tam-linh'],
  'mua-sam': ['shopping', 'market', 'mua-sam', 'qua'],
  shopping: ['shopping', 'market', 'mua-sam'],
  cho: ['market'],
  'mao-hiem': ['mao-hiem', 'zipline', 'trekking', 'activity'],
  adventure: ['mao-hiem', 'zipline', 'trekking'],
  'lang-man': ['lang-man', 'hoang-hon'],
  'gia-dinh': ['gia-dinh', 'tre-em'],
  'tre-em': ['gia-dinh', 'tre-em'],
  'hoa': ['hoa', 'lang-hoa', 'vuon'],
  'chill': ['chill', 'yen-tinh', 'cafe'],
  'san-may': ['san-may', 'binh-minh'],
  'binh-minh': ['san-may', 'binh-minh'],
  'hoang-hon': ['hoang-hon'],
  'cho-dem': ['market', 'dem'],
  'dac-san': ['dac-san', 'dia-phuong'],
  thac: ['thac'],
};

/** Danh sách khoá (danh mục + tag) mà sở thích này khớp. */
export function interestKeys(interest: string): string[] {
  const k = normalizeKey(interest);
  if (!k) return [];
  return Array.from(new Set([k, ...(INTEREST_SYNONYMS[k] ?? [])]));
}

/** 0..1: mức khớp sở thích. Không có sở thích → 0.5 (trung tính). */
export function interestMatch(place: Place, interests: string[]): number {
  const keys = interests.map(interestKeys).filter((k) => k.length > 0);
  if (keys.length === 0) return 0.5;
  const own = new Set<string>([place.category, ...place.tags]);
  let hit = 0;
  for (const ks of keys) if (ks.some((k) => own.has(k))) hit++;
  if (hit === 0) return 0;
  return Math.min(1, 0.7 + 0.3 * (hit / keys.length));
}

/**
 * Phạt theo ngân sách (≥0, tối đa 0.3 = mất hết điểm "hợp ngân sách"). low ưu tiên priceLevel ≤1
 * (quán ăn >150k và điểm ≥400k còn bị loại hẳn khỏi pool ở planner, trừ khi ghim); high cho phép mọi mức.
 */
export function budgetPenalty(place: Place, budget: TripRequest['budget']): number {
  if (budget === 'low') return place.priceLevel >= 3 ? 0.3 : place.priceLevel === 2 ? 0.15 : 0;
  if (budget === 'mid') return place.priceLevel >= 3 ? 0.15 : 0;
  return 0;
}

/** Nhóm từ ngần này người trở lên được coi là "nhóm đông" (ưu tiên chỗ rộng, bữa ăn lâu hơn). */
export const LARGE_GROUP = 6;
/** Tag hợp nhóm đông / không hợp nhóm đông trong dữ liệu. */
const GROUP_FRIENDLY_TAGS = ['nhom', 'gia-dinh'];
const SMALL_VENUE_TAGS = ['nho-xinh'];

/** Điều chỉnh theo số người: nhóm đông ưu tiên chỗ hợp nhóm, tránh quán nhỏ. */
export function groupAdjust(place: Place, people: number): number {
  if (!(people >= LARGE_GROUP)) return 0;
  let v = 0;
  if (place.tags.some((t) => GROUP_FRIENDLY_TAGS.includes(t))) v += 0.04;
  if (place.tags.some((t) => SMALL_VENUE_TAGS.includes(t))) v -= 0.1;
  return v;
}

export interface ScoreContext {
  interests: string[];
  budget: TripRequest['budget'];
  /** Số người trong đoàn. */
  people: number;
  trend: Record<string, number>;
  trendMax: number;
  nowMs: number;
  seed: number;
  /** Dữ liệu có tín hiệu thật (trend hoặc rating) để slot "khám phá" có ý nghĩa. */
  hasSignals: boolean;
}

export function makeScoreContext(
  req: TripRequest,
  trendScores: Record<string, number> | undefined,
  now: Date,
  seed = 1,
  places: Place[] = [],
): ScoreContext {
  const trend = trendScores ?? {};
  let trendMax = 0;
  for (const v of Object.values(trend)) if (Number.isFinite(v) && v > trendMax) trendMax = v;
  const hasSignals = trendMax > 0 || places.some((p) => typeof p.rating === 'number');
  return {
    interests: req.interests ?? [],
    budget: req.budget,
    people: Number.isFinite(req.people) && req.people > 0 ? req.people : 2,
    trend,
    trendMax,
    nowMs: now.getTime(),
    seed: Math.floor(seed) >>> 0,
    hasSignals,
  };
}

export function trendOf(place: Place, ctx: ScoreContext): number {
  const v = ctx.trend[place.id];
  if (!ctx.trendMax || !Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, v / ctx.trendMax);
}

/**
 * Hạn hotUntil (ms). Dạng ngày "YYYY-MM-DD" = hết ngày đó theo giờ VN (23:59:59 +07:00),
 * không parse theo UTC (lỗi lệch 7 giờ ở bản 1).
 */
export function hotUntilMs(hotUntil: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(hotUntil)) return Date.parse(`${hotUntil}T23:59:59+07:00`);
  return Date.parse(hotUntil);
}

export function isHot(place: Place, ctx: ScoreContext): boolean {
  if (!place.hotUntil) return false;
  const t = hotUntilMs(place.hotUntil);
  return Number.isFinite(t) && t > ctx.nowMs;
}

export const HOT_BONUS = 0.1;

/** Tag cho thấy điểm "nổi tiếng/được nhiều người tìm" (độ phổ biến biên tập). */
const POPULAR_TAGS = ['check-in', 'bieu-tuong', 'view', 'dac-san', 'song-ao', 'san-may', 'hoang-hon'];
/** Tag "địa phương" – ưu tiên cho bữa chính. */
const LOCAL_TAGS = ['dac-san', 'dia-phuong', 'mon-viet'];
/** Tag ẩm thực cho khách nước ngoài – phạt nhẹ ở bữa chính nếu người dùng không chọn. */
const FOREIGN_TAGS = ['am-thuc-an-do', 'am-thuc-au', 'am-thuc-phap', 'pizza'];

/**
 * Độ phổ biến 0..1 từ dữ liệu biên tập (dữ liệu chưa có rating):
 * 0.45 nền, +0.3 editorPick, +0.08/tag phổ biến (tối đa 0.16), −0.15 nếu chỉ là "khu vực" chung.
 */
export function popularity(place: Place): number {
  let v = 0.45;
  if (place.editorPick) v += 0.3;
  v += Math.min(0.16, 0.08 * place.tags.filter((t) => POPULAR_TAGS.includes(t)).length);
  if (place.tags.includes('khu-vuc')) v -= 0.15;
  return Math.max(0, Math.min(1, v));
}

/** Chất lượng 0..1: rating (3→0, 5→1) nếu có; không có thì dùng độ phổ biến. */
export function quality(place: Place): number {
  if (typeof place.rating === 'number' && Number.isFinite(place.rating)) {
    return Math.max(0, Math.min(1, (place.rating - 3) / 2));
  }
  return popularity(place);
}

/** Hash 32-bit (FNV-1a) của (seed, id) → [0,1). Dùng làm tie-break tất định thay cho thứ tự chữ cái. */
export function tieBreak(id: string, seed: number): number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}
export const TIE_EPS = 0.004;

/**
 * Điểm "tĩnh" của một địa điểm (chưa gồm phần đa dạng – tính theo tổ hợp trong ngày):
 * 0.30·chất lượng(rating | độ phổ biến) + 0.15·độ phổ biến + 0.25·khớp sở thích + 0.15·trend
 * + 0.15·hợp ngân sách (+0.1 nếu hotUntil còn hạn) + tie-break tất định ≤0.004 theo hash(seed,id).
 */
export function baseScore(place: Place, ctx: ScoreContext): number {
  const q = quality(place);
  const pop = popularity(place);
  const m = interestMatch(place, ctx.interests);
  const t = trendOf(place, ctx);
  const b = 1 - Math.min(1, budgetPenalty(place, ctx.budget) / 0.3);
  let s = 0.3 * q + 0.15 * pop + 0.25 * m + 0.15 * t + 0.15 * b + groupAdjust(place, ctx.people);
  if (isHot(place, ctx)) s += HOT_BONUS;
  return s + TIE_EPS * tieBreak(place.id, ctx.seed);
}

/** Điều chỉnh cho quán làm bữa chính: ưu tiên món địa phương, phạt nhẹ quán "khách Tây" nếu không ai chọn. */
export function mealAdjust(place: Place, ctx: ScoreContext): number {
  const own = new Set(place.tags);
  let v = 0;
  if (LOCAL_TAGS.some((t) => own.has(t))) v += 0.06;
  const wantsForeign = ctx.interests.some((i) => {
    const k = normalizeKey(i);
    return k.includes('tay') || k.includes('au') || k.includes('an-do') || k.includes('pizza') || k.includes('quoc-te');
  });
  if (!wantsForeign && FOREIGN_TAGS.some((t) => own.has(t))) v -= 0.2;
  else if (!wantsForeign && own.has('du-khach')) v -= 0.03;
  if (own.has('khu-vuc')) v -= 0.05;
  // Ngân sách cho bữa chính: "Thoải mái" ưu tiên nhà hàng ≥50k, "Tiết kiệm" tránh thêm.
  if (ctx.budget === 'high' && place.priceLevel >= 2) v += 0.15;
  if (ctx.budget === 'low' && place.priceLevel >= 2) v -= 0.15;
  return v;
}

/** Điểm "ít phổ biến" có thể dùng cho slot khám phá. */
export function isLowProfile(place: Place, ctx: ScoreContext): boolean {
  return !place.editorPick && trendOf(place, ctx) === 0 && !isHot(place, ctx);
}
