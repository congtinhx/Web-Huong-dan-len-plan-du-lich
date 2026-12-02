import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storyDay, STORY_SYSTEM } from '@/lib/llm/describe';
import type { DayPlan, Place } from '@/lib/types';
import { beatOf, dayTakeaways, richParts, storyToText, templateStory } from './story';

function place(id: string, name: string, extra: Partial<Place> = {}): Place {
  return {
    id, name, city: 'da-lat', area: 'trung-tam', category: 'sight', tags: [], lat: 11.94, lng: 108.44,
    priceLevel: 0, durationMin: 60, openingHours: [], description: `Mô tả ${name}`, needsVerification: true, ...extra,
  };
}
const places: Record<string, Place> = {
  a: place('a', 'Bánh căn Nhà Chung', { category: 'food', description: 'Quán bánh căn nóng hổi' }),
  b: place('b', 'Hồ Xuân Hương', { category: 'nature', tags: ['thien-nhien', 'check-in'] }),
  c: place('c', 'Chợ đêm Đà Lạt', { category: 'market', tags: ['dem'] }),
};
const day: DayPlan = {
  day: 1, area: 'trung-tam', totalTravelMin: 106,
  items: [
    { placeId: 'a', start: '07:30', end: '08:15', travelMinFromPrev: 0, meal: 'breakfast' },
    { placeId: 'b', start: '08:30', end: '09:30', travelMinFromPrev: 10 },
    { placeId: 'c', start: '19:00', end: '20:30', travelMinFromPrev: 10 },
  ],
};

function geminiResponse(text: string) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GEMINI_MODEL', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('story (thuần)', () => {
  it('beatOf chia Sáng / Trưa-Chiều / Tối', () => {
    expect(beatOf('07:30')).toBe('morning');
    expect(beatOf('11:00')).toBe('afternoon');
    expect(beatOf('17:29')).toBe('afternoon');
    expect(beatOf('17:30')).toBe('evening');
  });

  it('templateStory: có tiêu đề, câu dẫn, đúng các nhịp có điểm và bọc ** tên địa điểm', () => {
    const s = templateStory(day, places);
    expect(s.title).toMatch(/Đà Lạt/);
    expect(s.intro.length).toBeGreaterThan(20);
    expect(s.beats.map((b) => b.key)).toEqual(['morning', 'evening']);
    expect(s.beats[0].text).toContain('**Bánh căn Nhà Chung**');
    expect(s.beats[0].text).toContain('**Hồ Xuân Hương**');
    expect(s.beats[1].text).toContain('**Chợ đêm Đà Lạt**');
    expect(storyToText(s)).not.toContain('**');
    expect(templateStory({ ...day, items: [] }, places).beats).toEqual([]);
  });

  it('dayTakeaways: di chuyển, áo khoác, pin, giày', () => {
    const t = dayTakeaways(day, places).map((x) => x.text);
    expect(t[0]).toBe('Tổng di chuyển ~106 phút');
    expect(t).toContain('Tối se lạnh, nhớ mang áo khoác');
    expect(t).toContain('Sạc đầy pin sống ảo');
    expect(t.length).toBeLessThanOrEqual(4);
  });

  it('richParts: giữ **…** và tự in đậm tên địa điểm', () => {
    const parts = richParts('Sáng ăn **bánh căn** rồi ra Hồ Xuân Hương.', ['Hồ Xuân Hương']);
    expect(parts).toEqual([
      { text: 'Sáng ăn ', bold: false },
      { text: 'bánh căn', bold: true },
      { text: ' rồi ra ', bold: false },
      { text: 'Hồ Xuân Hương', bold: true },
      { text: '.', bold: false },
    ]);
  });
});

describe('storyDay (LLM)', () => {
  it('không key → templateStory, không gọi fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await storyDay(day, places)).toEqual(templateStory(day, places));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key + nội dung hợp lệ → dùng LLM; nhịp không có điểm bị bỏ; prompt chia theo nhịp', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'k');
    const llm = {
      title: 'Khám phá trọn vẹn nhịp sống trung tâm Đà Lạt.',
      intro: 'Sương sớm còn vương trên mặt hồ, phố núi thức dậy thật chậm.',
      morning: 'Làm một đĩa **bánh căn** nóng hổi ở **Bánh căn Nhà Chung** rồi thả bộ quanh **Hồ Xuân Hương**.',
      afternoon: 'Câu này không được dùng vì buổi chiều không có điểm nào.',
      evening: 'Tối xuống **Chợ đêm Đà Lạt**, vừa ăn vặt vừa hòa vào nhịp phố đêm.',
    };
    const fetchMock = vi.fn<typeof fetch>(async () => geminiResponse(JSON.stringify(llm)));
    vi.stubGlobal('fetch', fetchMock);
    const s = await storyDay(day, places);
    expect(s.title).toBe('Khám phá trọn vẹn nhịp sống trung tâm Đà Lạt');
    expect(s.intro).toBe(llm.intro);
    expect(s.beats).toEqual([
      { key: 'morning', text: llm.morning },
      { key: 'evening', text: llm.evening },
    ]);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.systemInstruction.parts[0].text).toBe(STORY_SYSTEM);
    expect(body.contents[0].parts[0].text).toMatch(/morning \(Sáng\):\n- 07:30–08:15: Bánh căn Nhà Chung/);
    expect(body.contents[0].parts[0].text).toMatch(/afternoon \(Trưa & Chiều\):\n\(không có địa điểm/);
  });

  it('một nhịp bịa địa điểm → nhịp đó dùng bản mẫu; tiêu đề bịa → toàn bộ bản mẫu', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'k');
    const base = {
      title: 'Khám phá trọn vẹn nhịp sống trung tâm Đà Lạt',
      intro: 'Sương sớm còn vương trên mặt hồ, phố núi thức dậy thật chậm.',
      morning: 'Sáng ghé **Hồ Xuân Hương** rồi bay qua Thung lũng Tình Yêu.',
      afternoon: '',
      evening: 'Tối xuống **Chợ đêm Đà Lạt** ăn vặt.',
    };
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse(JSON.stringify(base))));
    const tpl = templateStory(day, places);
    const s = await storyDay(day, places);
    expect(s.beats[0]).toEqual(tpl.beats[0]);
    expect(s.beats[1].text).toBe(base.evening);

    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse(JSON.stringify({ ...base, title: 'Một ngày ở Đồi Mộng Mơ' }))));
    expect(await storyDay(day, places)).toEqual(tpl);
  });

  it('rác / lỗi mạng → templateStory', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse('@@@')));
    expect(await storyDay(day, places)).toEqual(templateStory(day, places));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await storyDay(day, places)).toEqual(templateStory(day, places));
  });
});
