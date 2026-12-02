import { getCity } from '@/lib/geo';
import type { DayPlan, Place } from '@/lib/types';

/**
 * "AI Travel Story" của một ngày — hàm thuần, dùng được cả server (fallback khi không có LLM)
 * lẫn client (link chia sẻ không kèm câu chuyện).
 * Tên địa điểm / món nổi bật được bọc **…** để giao diện in đậm.
 */

export type BeatKey = 'morning' | 'afternoon' | 'evening';

export interface StoryBeat {
  key: BeatKey;
  text: string;
}

export interface DayStory {
  /** Tiêu đề chủ đề của ngày, ≤ ~70 ký tự, không emoji. */
  title: string;
  /** Câu dẫn giàu hình ảnh về không khí trong ngày. */
  intro: string;
  /** Các nhịp Sáng – Trưa/Chiều – Tối (chỉ nhịp có điểm). */
  beats: StoryBeat[];
}

export const BEAT_ORDER: BeatKey[] = ['morning', 'afternoon', 'evening'];
export const BEAT_LABEL: Record<BeatKey, string> = { morning: 'Sáng', afternoon: 'Trưa & Chiều', evening: 'Tối' };
export const BEAT_EMOJI: Record<BeatKey, string> = { morning: '🌤️', afternoon: '☀️', evening: '🌙' };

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

export function storyAreaLabel(area: string): string {
  return AREA_LABELS[area] ?? area.replace(/-/g, ' ');
}

const minOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 12) * 60 + (Number.isFinite(m) ? m : 0);
};

/** 04:00–10:59 sáng · 11:00–17:29 trưa/chiều · còn lại tối. */
export function beatOf(hhmm: string): BeatKey {
  const t = minOf(hhmm);
  if (t < 11 * 60) return 'morning';
  if (t < 17 * 60 + 30) return 'afternoon';
  return 'evening';
}

/** "a", "a và b", "a, b và c". */
function joinVi(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} và ${parts[parts.length - 1]}`;
}

function phrase(p: Place, meal: string | undefined): string {
  const n = `**${p.name}**`;
  if (meal === 'breakfast') return `ăn sáng ở ${n}`;
  if (meal === 'lunch') return `dùng bữa trưa ở ${n}`;
  if (meal === 'dinner') return `quây quần bữa tối ở ${n}`;
  switch (p.category) {
    case 'food':
      return `ghé ${n} ăn vặt`;
    case 'cafe':
      return `nhâm nhi cà phê ở ${n}`;
    case 'nature':
      return `dạo bước ở ${n}`;
    case 'market':
      return `lượn một vòng ${n}`;
    case 'nightlife':
      return `hòa nhịp phố đêm ở ${n}`;
    case 'shopping':
      return `mua sắm ở ${n}`;
    case 'activity':
      return `thử trải nghiệm ở ${n}`;
    default:
      return `ghé thăm ${n}`;
  }
}

/** Câu chuyện mẫu (không LLM). Chỉ nhắc địa điểm có trong ngày. */
export function templateStory(day: DayPlan, places: Record<string, Place>): DayStory {
  const items = day.items.filter((it) => places[it.placeId]);
  const area = storyAreaLabel(day.area);
  const cityId = items[0] ? places[items[0].placeId].city : '';
  const cityName = getCity(cityId)?.name ?? '';
  const where = `${area}${cityName ? ` ${cityName}` : ''}`;
  if (!items.length) {
    return { title: `Ngày ${day.day} ở khu ${area}`, intro: 'Lịch hôm nay còn trống — thêm vài điểm bạn thích nhé!', beats: [] };
  }

  const tags = new Set(items.flatMap((it) => places[it.placeId].tags));
  const cats = new Set(items.map((it) => places[it.placeId].category));
  const title =
    cats.has('nature') && (tags.has('thien-nhien') || tags.has('san-may'))
      ? `Một ngày hít thở giữa thiên nhiên ${where}`
      : tags.has('dem') || cats.has('nightlife')
        ? `Từ sớm mai tới phố đêm ${where}`
        : `Khám phá trọn vẹn nhịp sống ${where}`;

  const intros =
    cityId === 'da-lat'
      ? [
          `Đà Lạt sáng nay se lạnh, sương còn vương trên những mái nhà — một ngày thong thả ở khu ${area} bắt đầu.`,
          `Nắng nhẹ rót qua hàng thông, không khí trong veo đúng chất Đà Lạt — hôm nay mình rong ruổi quanh khu ${area}.`,
        ]
      : [
          `Một ngày mới ở ${cityName || 'thành phố'} mở ra với nhịp phố chậm rãi — hôm nay mình rong ruổi quanh khu ${area}.`,
          `Nắng sớm vừa lên, phố xá còn thưa người — thời điểm đẹp để khám phá khu ${area}.`,
        ];
  const intro = intros[(day.day - 1) % intros.length];

  const groups: Record<BeatKey, string[]> = { morning: [], afternoon: [], evening: [] };
  for (const it of items) groups[beatOf(it.start)].push(phrase(places[it.placeId], it.meal));

  const beats: StoryBeat[] = [];
  if (groups.morning.length) {
    const [a, ...rest] = groups.morning;
    beats.push({
      key: 'morning',
      text: rest.length ? `Mở đầu bằng việc ${a}, rồi ${joinVi(rest)} khi không khí còn trong lành.` : `Mở đầu ngày mới bằng việc ${a} khi không khí còn trong lành.`,
    });
  }
  if (groups.afternoon.length) {
    beats.push({ key: 'afternoon', text: `Trưa và chiều dành để ${joinVi(groups.afternoon)}.` });
  }
  if (groups.evening.length) {
    beats.push({ key: 'evening', text: `Khi phố lên đèn, ${joinVi(groups.evening)} để khép lại một ngày trọn vẹn.` });
  }
  return { title, intro, beats };
}

export interface Takeaway {
  emoji: string;
  text: string;
}

/** Lưu ý nhanh (pill) cho footer: tính từ dữ liệu, không phụ thuộc LLM. Tối đa 4. */
export function dayTakeaways(day: DayPlan, places: Record<string, Place>): Takeaway[] {
  const items = day.items.filter((it) => places[it.placeId]);
  const out: Takeaway[] = [];
  if (day.totalTravelMin > 0) out.push({ emoji: '🛵', text: `Tổng di chuyển ~${day.totalTravelMin} phút` });
  if (!items.length) return out;
  const ps = items.map((it) => places[it.placeId]);
  const tags = new Set(ps.flatMap((p) => p.tags));
  if (items.some((it) => minOf(it.start) < 6 * 60)) out.push({ emoji: '⏰', text: 'Dậy sớm, đi đèo chậm và cẩn thận' });
  if (ps[0].city === 'da-lat') out.push({ emoji: '🧥', text: 'Tối se lạnh, nhớ mang áo khoác' });
  if (tags.has('song-ao') || tags.has('check-in')) out.push({ emoji: '🔋', text: 'Sạc đầy pin sống ảo' });
  if (ps.some((p) => p.category === 'nature') || tags.has('di-bo')) out.push({ emoji: '👟', text: 'Mang giày êm để đi bộ' });
  return out.slice(0, 4);
}

/** Văn bản thuần (bỏ **), dùng cho trường `descriptions` cũ của API. */
export function storyToText(s: DayStory): string {
  return [s.intro, ...s.beats.map((b) => b.text)].join(' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

export type RichPart = { text: string; bold: boolean };

/**
 * Tách đoạn văn thành phần thường / in đậm: tôn trọng **…** có sẵn, và tự in đậm tên các địa điểm
 * xuất hiện trong phần thường (tên dài khớp trước).
 */
export function richParts(text: string, names: string[]): RichPart[] {
  const out: RichPart[] = [];
  const push = (t: string, bold: boolean) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.bold === bold) last.text += t;
    else out.push({ text: t, bold });
  };
  const sorted = [...new Set(names.filter((n) => n.trim().length >= 3))].sort((a, b) => b.length - a.length);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameRe = sorted.length ? new RegExp(`(${sorted.map(esc).join('|')})`, 'g') : null;

  text.split(/(\*\*[^*]+\*\*)/g).forEach((seg) => {
    if (/^\*\*[^*]+\*\*$/.test(seg)) return push(seg.slice(2, -2), true);
    const clean = seg.replace(/\*\*/g, '');
    if (!nameRe) return push(clean, false);
    clean.split(nameRe).forEach((piece, i) => push(piece, i % 2 === 1));
  });
  return out;
}
