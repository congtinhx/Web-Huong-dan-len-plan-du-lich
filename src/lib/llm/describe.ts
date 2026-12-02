import type { DayPlan, Place } from '@/lib/types';
import { getCity } from '@/lib/geo';
import { callGeminiJson } from './gemini';
import { BEAT_LABEL, BEAT_ORDER, beatOf, templateStory, type DayStory, type StoryBeat } from '@/lib/story';
import { plainVi } from './text';

/**
 * Mô tả một ngày trong lịch trình.
 * - storyDay (dùng bởi /api/plan): "AI Travel Story" nhiều nhịp Sáng – Trưa/Chiều – Tối, kiểu tạp chí du lịch.
 * - describeDay: đoạn văn 2–3 câu (giữ lại cho tương thích).
 * - Có key: Gemini viết 2–3 câu, chỉ được nhắc các địa điểm đã chốt; hậu kiểm tên riêng.
 * - Không key / LLM lỗi / hậu kiểm trượt: mô tả mẫu sinh từ template.
 */

const AREA_LABELS: Record<string, string> = {
  'trung-tam': 'trung tâm',
  'trai-mat': 'Trại Mát',
  'phia-bac': 'phía Bắc',
  'phia-tay': 'phía Tây',
  'phia-nam': 'phía Nam',
  'phia-dong': 'phía Đông',
  'tuyen-lam': 'hồ Tuyền Lâm',
  langbiang: 'Langbiang',
  'cau-dat': 'Cầu Đất',
};

export function areaLabel(area: string): string {
  return AREA_LABELS[area] ?? area.replace(/-/g, ' ');
}

function hourOf(hhmm: string): number {
  const h = parseInt(hhmm.split(':')[0] ?? '', 10);
  return Number.isFinite(h) ? h : 12;
}

function timeVerb(hhmm: string, isMeal: boolean): string {
  const h = hourOf(hhmm);
  if (isMeal) {
    if (h < 10) return 'sáng ăn';
    if (h < 15) return 'trưa ăn';
    return 'tối ăn';
  }
  if (h < 11) return 'sáng ghé';
  if (h < 14) return 'trưa ghé';
  if (h < 18) return 'chiều dạo';
  return 'tối quẩy ở';
}

/** Mô tả mẫu, không cần LLM. Luôn chỉ dùng địa điểm có trong plan. */
export function templateDescription(day: DayPlan, places: Record<string, Place>): string {
  const items = day.items.filter((it) => places[it.placeId]);
  const label = areaLabel(day.area);
  if (!items.length) return `Ngày ${day.day} ở khu ${label}: lịch còn trống, thêm vài điểm bạn thích nhé!`;

  const parts = items.map((it) => {
    const p = places[it.placeId];
    return `${timeVerb(it.start, !!it.meal || p.category === 'food')} ${p.name}`;
  });
  const first = `Ngày ${day.day} khám phá khu ${label}: ${parts.join(', ')}.`;

  const tags = new Set(items.flatMap((it) => places[it.placeId].tags));
  const cityId = places[items[0].placeId].city;
  let tip: string;
  if (tags.has('song-ao') || tags.has('check-in')) tip = 'Nhớ sạc đầy pin điện thoại, nhiều góc sống ảo cực xịn đó!';
  else if (tags.has('thien-nhien')) tip = 'Mang giày thoải mái để đi bộ và hít hà không khí trong lành nha.';
  else if (tags.has('dem')) tip = 'Để dành sức cho buổi tối, đây là lúc khu này vui nhất!';
  else tip = 'Cứ thong thả tận hưởng, lịch đã sắp gọn đường cho bạn rồi.';
  const travel = day.totalTravelMin > 0 ? ` Tổng thời gian di chuyển khoảng ${day.totalTravelMin} phút.` : '';
  const weather = cityId === 'da-lat' ? ' Tối Đà Lạt se lạnh, mang thêm áo khoác nhé.' : '';
  return `${first} ${tip}${travel}${weather}`.replace(/\s+/g, ' ').trim();
}

/** Từ viết hoa hợp lệ dù không nằm trong tên địa điểm. */
const CAPITAL_WHITELIST = new Set(
  ['ngày', 'sáng', 'trưa', 'chiều', 'tối', 'buổi', 'tiktok', 'gen', 'z', 'ok', 'việt', 'nam', 'đừng', 'nhớ'].map(plainVi),
);

function wordsOf(s: string): string[] {
  return (s.match(new RegExp('[\\p{L}\\p{N}]+', 'gu')) ?? []).map(plainVi);
}

/**
 * Hậu kiểm đơn giản: mọi từ viết hoa KHÔNG đứng đầu câu phải thuộc tên/khu vực/thành phố
 * của các địa điểm đã chốt (hoặc whitelist). Ngược lại coi như LLM bịa địa điểm → false.
 */
export function mentionsOnlyKnownNames(text: string, day: DayPlan, places: Record<string, Place>): boolean {
  const allowed = new Set<string>(CAPITAL_WHITELIST);
  for (const it of day.items) {
    const p = places[it.placeId];
    if (!p) continue;
    for (const w of wordsOf(p.name)) allowed.add(w);
    const city = getCity(p.city);
    if (city) for (const w of wordsOf(city.name)) allowed.add(w);
  }
  for (const w of wordsOf(areaLabel(day.area))) allowed.add(w);

  const tokenRe = new RegExp('[\\p{L}\\p{N}]+|[.!?…:\\n]', 'gu');
  const upperRe = new RegExp('^\\p{Lu}', 'u');
  let sentenceStart = true;
  for (const tok of text.match(tokenRe) ?? []) {
    if (/^[.!?…:\n]$/.test(tok)) {
      sentenceStart = true;
      continue;
    }
    if (upperRe.test(tok) && !sentenceStart && !allowed.has(plainVi(tok))) return false;
    sentenceStart = false;
  }
  return true;
}

const DESCRIBE_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
};

const DESCRIBE_SYSTEM = [
  'Bạn là người viết lịch trình du lịch giọng trẻ trung, thân thiện (Gen Z) bằng tiếng Việt.',
  'Viết 2–3 câu ngắn mô tả một ngày đi chơi, theo đúng thứ tự các điểm được cho.',
  'TUYỆT ĐỐI chỉ nhắc các địa điểm trong danh sách; không thêm địa điểm, quán, món hay tên riêng nào khác.',
  'Không bịa giá vé, giờ mở cửa. Không dùng emoji. Trả JSON {"text": "..."}.',
].join('\n');

function buildPrompt(day: DayPlan, places: Record<string, Place>): string {
  const lines = day.items
    .filter((it) => places[it.placeId])
    .map((it) => {
      const p = places[it.placeId];
      return `- ${it.start}-${it.end}: ${p.name}${it.meal ? ` (bữa ${it.meal})` : ''} — ${p.description.slice(0, 160)}`;
    });
  return `Ngày ${day.day}, khu ${areaLabel(day.area)}. Danh sách địa điểm đã chốt:\n${lines.join('\n')}`;
}

export async function describeDay(day: DayPlan, places: Record<string, Place>): Promise<string> {
  const fallback = templateDescription(day, places);
  if (!day.items.some((it) => places[it.placeId])) return fallback;

  const res = await callGeminiJson({
    system: DESCRIBE_SYSTEM,
    prompt: buildPrompt(day, places),
    schema: DESCRIBE_SCHEMA,
    temperature: 0.7,
    maxOutputTokens: 300,
  });
  if (!res || typeof res !== 'object') return fallback;
  const text = (res as { text?: unknown }).text;
  if (typeof text !== 'string') return fallback;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length < 20 || clean.length > 600) return fallback;
  if (!mentionsOnlyKnownNames(clean, day, places)) return fallback;
  return clean;
}

/* ---------------- AI Travel Story (kể chuyện theo nhịp ngày) ---------------- */

const STORY_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    intro: { type: 'string' },
    morning: { type: 'string' },
    afternoon: { type: 'string' },
    evening: { type: 'string' },
  },
  required: ['title', 'intro', 'morning', 'afternoon', 'evening'],
};

export const STORY_SYSTEM = [
  'Bạn là một người bạn bản địa đang dẫn tour, viết "câu chuyện hành trình" cho MỘT ngày du lịch bằng tiếng Việt.',
  'Giọng văn tự nhiên, gần gũi, truyền cảm hứng như một bài tạp chí du lịch hiện đại — kể chuyện, KHÔNG liệt kê khô khan.',
  'Cấu trúc, tổng cộng 4–5 câu súc tích:',
  '- title: tiêu đề chủ đề của ngày, 5–10 chữ, không emoji, không dấu chấm cuối (ví dụ: Khám phá trọn vẹn nhịp sống trung tâm Đà Lạt).',
  '- intro: MỘT câu mở đầu giàu hình ảnh về không khí, ánh sáng, thời tiết, cảm giác của ngày hôm đó.',
  '- morning, afternoon, evening: mỗi nhịp 1 câu (tối đa 2), dẫn dắt mạch lạc theo đúng thứ tự giờ đã cho:',
  '  sáng thưởng thức đặc sản và dạo bước trong không khí trong lành → trưa/chiều khám phá kiến trúc, trải nghiệm độc đáo → tối quây quần ăn ngon và hòa nhịp phố đêm.',
  '  Nhịp nào không có địa điểm thì trả chuỗi rỗng "".',
  'Bọc tên mỗi địa điểm và món ăn nổi bật trong hai dấu sao để in đậm, ví dụ **Hồ Xuân Hương**, **bánh căn**.',
  'TUYỆT ĐỐI chỉ nhắc các địa điểm trong danh sách; không thêm địa điểm, quán hay tên riêng nào khác.',
  'Chỉ nhắc món ăn nếu món đó có trong mô tả của địa điểm; viết tên món bằng chữ thường.',
  'Không bịa giá vé, giờ mở cửa. Không dùng emoji. Không đưa lời khuyên mang áo khoác, sạc pin, giờ di chuyển (đã có ở phần lưu ý riêng).',
  'Trả JSON {"title","intro","morning","afternoon","evening"}.',
].join('\n');

export function buildStoryPrompt(day: DayPlan, places: Record<string, Place>): string {
  const items = day.items.filter((it) => places[it.placeId]);
  const cityName = items[0] ? (getCity(places[items[0].placeId].city)?.name ?? '') : '';
  const blocks = BEAT_ORDER.map((key) => {
    const lines = items
      .filter((it) => beatOf(it.start) === key)
      .map((it) => {
        const p = places[it.placeId];
        return `- ${it.start}–${it.end}: ${p.name}${it.meal ? ` (bữa ${it.meal})` : ''} — ${p.description.slice(0, 180)}`;
      });
    return `${key} (${BEAT_LABEL[key]}):\n${lines.length ? lines.join('\n') : '(không có địa điểm → trả "")'}`;
  });
  return `Ngày ${day.day} ở khu ${areaLabel(day.area)}${cityName ? `, ${cityName}` : ''}. Các địa điểm đã chốt theo từng nhịp:\n\n${blocks.join('\n\n')}`;
}

const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/**
 * Câu chuyện của một ngày. Có key: Gemini viết theo STORY_SYSTEM rồi hậu kiểm tên riêng từng phần;
 * phần nào trượt thì thay bằng phần tương ứng của templateStory. Không key / lỗi → templateStory.
 */
export async function storyDay(day: DayPlan, places: Record<string, Place>): Promise<DayStory> {
  const fallback = templateStory(day, places);
  const items = day.items.filter((it) => places[it.placeId]);
  if (!items.length) return fallback;

  const res = await callGeminiJson({
    system: STORY_SYSTEM,
    prompt: buildStoryPrompt(day, places),
    schema: STORY_SCHEMA,
    temperature: 0.8,
    maxOutputTokens: 700,
  });
  if (!res || typeof res !== 'object') return fallback;
  const r = res as Record<string, unknown>;
  const ok = (t: string) => mentionsOnlyKnownNames(t.replace(/\*\*/g, ''), day, places);

  const title = clean(r.title).replace(/\*\*/g, '').replace(/[.!]+$/, '');
  const intro = clean(r.intro);
  if (title.length < 8 || title.length > 90 || intro.length < 15 || intro.length > 320) return fallback;
  if (!ok(title) || !ok(intro)) return fallback;

  const present = new Set(items.map((it) => beatOf(it.start)));
  const beats: StoryBeat[] = [];
  for (const key of BEAT_ORDER) {
    if (!present.has(key)) continue;
    const t = clean(r[key]);
    const tpl = fallback.beats.find((b) => b.key === key);
    if (t.length >= 15 && t.length <= 420 && ok(t)) beats.push({ key, text: t });
    else if (tpl) beats.push(tpl);
  }
  return { title, intro, beats };
}
