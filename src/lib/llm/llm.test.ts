import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayPlan, Place } from '@/lib/types';
import { callGeminiJson } from './gemini';
import { heuristicParse, parseTripText, validateLlmRequest } from './parseRequest';
import { describeDay, mentionsOnlyKnownNames, templateDescription } from './describe';

/** Response giả của generateContent chứa `text` ở candidates[0]. */
function geminiResponse(text: string, status = 200) {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setKey(key: string) {
  vi.stubEnv('GEMINI_API_KEY', key);
}

beforeEach(() => {
  setKey('');
  vi.stubEnv('GEMINI_MODEL', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('callGeminiJson', () => {
  it('không key → null, không gọi fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await callGeminiJson({ prompt: 'x', schema: {} })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key: gửi đúng URL, header, generationConfig', async () => {
    setKey('test-key');
    vi.stubEnv('GEMINI_MODEL', 'gemini-test');
    const fetchMock = vi.fn<typeof fetch>(async () => geminiResponse('{"a":1}'));
    vi.stubGlobal('fetch', fetchMock);
    const out = await callGeminiJson({ system: 'sys', prompt: 'hello', schema: { type: 'object' } });
    expect(out).toEqual({ a: 1 });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toEqual({ type: 'object' });
    expect(body.systemInstruction.parts[0].text).toBe('sys');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('HTTP lỗi / JSON rác / fetch ném lỗi → null', async () => {
    setKey('k');
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse('{}', 500)));
    expect(await callGeminiJson({ prompt: 'x', schema: {} })).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse('không phải json {{')));
    expect(await callGeminiJson({ prompt: 'x', schema: {} })).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200 })));
    expect(await callGeminiJson({ prompt: 'x', schema: {} })).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(await callGeminiJson({ prompt: 'x', schema: {} })).toBeNull();
  });

  it('timeout → abort và trả null', async () => {
    setKey('k');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      ),
    );
    const t0 = Date.now();
    expect(await callGeminiJson({ prompt: 'x', schema: {}, timeoutMs: 50 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('heuristicParse – câu tiếng Việt mẫu', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['Đà Lạt 3 ngày 2 đêm, 2 người, thích sống ảo', { city: 'da-lat', days: 3, people: 2, interests: ['song-ao'] }],
    ['da lat 3N2Đ nhom 5 tiet kiem', { city: 'da-lat', days: 3, people: 5, budget: 'low' }],
    ['Đi dalat 2 ngày một mình, ăn vặt và chợ đêm', { city: 'da-lat', days: 2, people: 1, interests: ['an-vat', 'dem'] }],
    ['Đà Nẵng 4 ngày gia đình 2 người lớn 2 trẻ em', { city: 'da-nang', days: 4, people: 4, interests: ['gia-dinh'] }],
    ['Phú Quốc 5N4Đ cặp đôi, đi sang chảnh, lãng mạn', { city: 'phu-quoc', days: 5, people: 2, budget: 'high', interests: ['lang-man'] }],
    ['phu quoc 3 ngay cao cap', { city: 'phu-quoc', days: 3, budget: 'high' }],
    ['Muốn đi Đà Lạt 2 đêm, ăn chay, thiên nhiên', { city: 'da-lat', days: 3, interests: ['thien-nhien', 'chay'] }],
    ['Đà Lạt ba ngày, nhóm 8 đứa sinh viên, check-in', { city: 'da-lat', days: 3, people: 8, budget: 'low', interests: ['check-in'] }],
    ['đi đà lạt cuối tuần với người yêu, rẻ thôi', { city: 'da-lat', days: 2, people: 2, budget: 'low', interests: ['lang-man'] }],
    ['Da Lat 10 ngay 50 nguoi', { city: 'da-lat', days: 7, people: 30 }],
    ['Đà Lạt 3 ngày, thích săn mây, đi nhẹ nhàng thong thả', { city: 'da-lat', days: 3, pace: 'relaxed', interests: ['thien-nhien', 'san-may'] }],
    ['Hà Nội 3 ngày 4 người', { days: 3, people: 4 }],
    ['đà lạt sáng sớm đi cafe chill, 3 ngày', { city: 'da-lat', days: 3, interests: ['chill'] }],
  ];

  it.each(cases)('%s', (text, expected) => {
    const got = heuristicParse(text);
    for (const [k, v] of Object.entries(expected)) {
      if (k === 'interests') expect(got.interests ?? []).toEqual(expect.arrayContaining(v as string[]));
      else expect(got[k as keyof typeof got]).toEqual(v);
    }
  });

  it('"sáng" không bị hiểu là "sang"; "Hà Nội" không ra city', () => {
    const got = heuristicParse('Đà Lạt 2 ngày, buổi sáng đi dạo');
    expect(got.budget).toBeUndefined();
    expect(heuristicParse('Hà Nội 3 ngày').city).toBeUndefined();
    expect(heuristicParse('')).toEqual({});
  });
});

describe('validateLlmRequest', () => {
  it('chỉ nhận trường hợp lệ', () => {
    expect(
      validateLlmRequest({ city: 'ha-noi', days: 9, people: 0, budget: 'super', interests: ['song-ao', 'abc', 3] }),
    ).toEqual({ interests: ['song-ao'] });
    expect(validateLlmRequest({ city: 'da-lat', days: 3, people: 30, budget: 'mid' })).toEqual({
      city: 'da-lat', days: 3, people: 30, budget: 'mid',
    });
    expect(validateLlmRequest('rác')).toEqual({});
    expect(validateLlmRequest({ days: 2.5 })).toEqual({});
  });
});

describe('parseTripText', () => {
  const text = 'Đà Lạt 3 ngày 2 người tiết kiệm, thích sống ảo';

  it('không key → kết quả heuristic, không gọi fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await parseTripText(text)).toEqual(heuristicParse(text));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key + JSON hợp lệ → dùng LLM, gộp interests', async () => {
    setKey('k');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => geminiResponse(JSON.stringify({ city: 'da-lat', days: 4, people: 3, budget: 'mid', interests: ['dem'] }))),
    );
    // câu không có số ngày/người viết rõ → LLM bù days/people
    const got = await parseTripText('Đà Lạt đi chơi tiết kiệm, thích sống ảo');
    expect(got.city).toBe('da-lat');
    expect(got.days).toBe(4);
    expect(got.people).toBe(3);
    expect(got.budget).toBe('mid');
    expect(got.interests).toEqual(expect.arrayContaining(['dem', 'song-ao']));
  });

  it('có key + LLM trả days/people khác con số viết rõ → giữ heuristic (T10)', async () => {
    setKey('k');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => geminiResponse(JSON.stringify({ city: 'da-lat', days: 4, people: 2, budget: 'mid', interests: ['chill'] }))),
    );
    const got = await parseTripText('Đà Lạt 2 ngày 4 người thích cafe chill');
    expect(got.days).toBe(2);
    expect(got.people).toBe(4);
    expect(got.budget).toBe('mid');
  });

  it('có key + LLM trả giá trị sai → từng trường rơi về heuristic', async () => {
    setKey('k');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => geminiResponse(JSON.stringify({ city: 'ha-noi', days: 12, people: 99, budget: null, interests: [] }))),
    );
    expect(await parseTripText(text)).toEqual(heuristicParse(text));
  });

  it('có key + rác → heuristic', async () => {
    setKey('k');
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse('xin lỗi tôi không hiểu')));
    expect(await parseTripText(text)).toEqual(heuristicParse(text));
  });

  it('có key + timeout/lỗi mạng → heuristic', async () => {
    setKey('k');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); }));
    expect(await parseTripText(text)).toEqual(heuristicParse(text));
  });
});

/* ---------------- describeDay ---------------- */

function place(id: string, name: string, extra: Partial<Place> = {}): Place {
  return {
    id, name, city: 'da-lat', area: 'trung-tam', category: 'sight', tags: [], lat: 11.94, lng: 108.44,
    priceLevel: 0, durationMin: 60, openingHours: [], description: `Mô tả ${name}`, needsVerification: true, ...extra,
  };
}

const places: Record<string, Place> = {
  a: place('a', 'Bánh căn Nhà Chung', { category: 'food', meals: ['breakfast'] }),
  b: place('b', 'Hồ Xuân Hương', { category: 'nature', tags: ['thien-nhien'] }),
  c: place('c', 'Chợ đêm Đà Lạt', { category: 'market', tags: ['dem'] }),
};
const day: DayPlan = {
  day: 1, area: 'trung-tam', totalTravelMin: 20,
  items: [
    { placeId: 'a', start: '07:30', end: '08:15', travelMinFromPrev: 0, meal: 'breakfast' },
    { placeId: 'b', start: '08:30', end: '09:30', travelMinFromPrev: 10 },
    { placeId: 'c', start: '19:00', end: '20:30', travelMinFromPrev: 10 },
  ],
};

describe('describeDay', () => {
  it('template chứa ngày, khu và đúng tên các điểm', () => {
    const t = templateDescription(day, places);
    expect(t).toMatch(/^Ngày 1 khám phá khu trung tâm: /);
    for (const p of Object.values(places)) expect(t).toContain(p.name);
    expect(templateDescription({ ...day, items: [] }, places)).toContain('Ngày 1');
  });

  it('không key → template, không gọi fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await describeDay(day, places)).toBe(templateDescription(day, places));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key + LLM chỉ nhắc địa điểm đã chốt → dùng LLM; prompt có tên điểm', async () => {
    setKey('k');
    const good = 'Sáng làm bát Bánh căn Nhà Chung nóng hổi rồi tản bộ quanh Hồ Xuân Hương. Tối ghé Chợ đêm Đà Lạt ăn vặt cho đã!';
    const fetchMock = vi.fn<typeof fetch>(async () => geminiResponse(JSON.stringify({ text: good })));
    vi.stubGlobal('fetch', fetchMock);
    expect(await describeDay(day, places)).toBe(good);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.contents[0].parts[0].text).toContain('Hồ Xuân Hương');
  });

  it('có key + LLM bịa địa điểm mới → template', async () => {
    setKey('k');
    const bad = 'Sáng ghé Hồ Xuân Hương, chiều bay qua Thung lũng Tình Yêu và Đồi Mộng Mơ nhé.';
    expect(mentionsOnlyKnownNames(bad, day, places)).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse(JSON.stringify({ text: bad }))));
    expect(await describeDay(day, places)).toBe(templateDescription(day, places));
  });

  it('có key + rác / sai schema / timeout → template', async () => {
    setKey('k');
    const tpl = templateDescription(day, places);
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse('@@@')));
    expect(await describeDay(day, places)).toBe(tpl);
    vi.stubGlobal('fetch', vi.fn(async () => geminiResponse(JSON.stringify({ text: 42 }))));
    expect(await describeDay(day, places)).toBe(tpl);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError'); }));
    expect(await describeDay(day, places)).toBe(tpl);
  });
});
