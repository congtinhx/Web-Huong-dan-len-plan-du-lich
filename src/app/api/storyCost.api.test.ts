import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { daySig } from '@/lib/daySig';
import { resetLlmBudget, takeLlmBudget } from '@/lib/llm/gemini';
import { clearStoryCache } from '@/lib/llm/storyCache';
import type { Plan } from '@/lib/types';
import { POST as postPlan } from './plan/route';

let ip = 0;
const jsonReq = (body: unknown) =>
  new Request('http://localhost/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.44.0.${++ip}` },
    body: JSON.stringify(body),
  });

/** Gemini giả: trả câu chuyện viết thường (qua được bộ kiểm tên riêng), đếm số lần gọi. */
const storyJson = {
  title: 'một ngày thong thả giữa phố núi',
  intro: 'buổi sáng se lạnh, sương còn đọng trên mái nhà và mùi cà phê lan khắp con dốc.',
  morning: 'bắt đầu ngày mới thật chậm, đi bộ quanh khu trung tâm và hít thở không khí trong lành.',
  afternoon: 'buổi chiều nắng nhẹ, ghé vài góc nhỏ yên tĩnh để nghỉ chân và ngắm phố.',
  evening: 'buổi tối dạo phố, ăn món nóng hổi rồi về nghỉ sớm cho ngày mai.',
};
let calls = 0;
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('GEMINI_API_KEY', 'test-key');
  vi.stubEnv('GEMINI_HOURLY_CAP', '');
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_KEY', '');
  vi.stubEnv('VERCEL', '1');
  vi.stubEnv('TRUST_PROXY', '1');
  clearStoryCache();
  resetLlmBudget();
  calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      calls++;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(storyJson) }] } }] }), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Out = { plan: Plan; stories: (unknown | null)[]; storySigs: string[]; descriptions: string[] };
const body = { request: { days: 3, startDate: '2026-12-05' }, seed: 1 };

describe('/api/plan: tiết kiệm lượt gọi Gemini cho câu chuyện', () => {
  it('trả storySigs = daySig từng ngày; lần đầu gọi LLM cho mỗi ngày', async () => {
    const r = (await (await postPlan(jsonReq(body))).json()) as Out;
    expect(r.storySigs).toEqual(r.plan.days.map(daySig));
    expect(r.stories.every((s) => s && (s as { title: string }).title === storyJson.title)).toBe(true);
    expect(calls).toBe(3);
  });

  it('ngày client đã có câu chuyện (storySigs) → server trả null, không gọi LLM', async () => {
    const first = (await (await postPlan(jsonReq(body))).json()) as Out;
    clearStoryCache();
    calls = 0;
    const again = (await (await postPlan(jsonReq({ ...body, storySigs: first.storySigs }))).json()) as Out;
    expect(again.stories).toEqual([null, null, null]);
    expect(again.descriptions).toEqual(['', '', '']);
    expect(calls).toBe(0);
  });

  it('bộ đệm phía server: cùng nội dung ngày → không gọi lại LLM', async () => {
    await postPlan(jsonReq(body));
    calls = 0;
    const r = (await (await postPlan(jsonReq(body))).json()) as Out;
    expect(calls).toBe(0);
    expect(r.stories.every((s) => s !== null)).toBe(true);
  });

  it('storySigs sai định dạng → 400', async () => {
    expect((await postPlan(jsonReq({ ...body, storySigs: ['<script>'] }))).status).toBe(400);
    expect((await postPlan(jsonReq({ ...body, storySigs: Array(21).fill('0123456789abcdef') }))).status).toBe(400);
  });

  it('trần GEMINI_HOURLY_CAP: vượt thì dùng câu chuyện mẫu, không gọi LLM', async () => {
    vi.stubEnv('GEMINI_HOURLY_CAP', '1');
    const r = (await (await postPlan(jsonReq(body))).json()) as Out;
    expect(calls).toBe(1);
    expect(r.stories.filter((s) => (s as { title: string }).title === storyJson.title)).toHaveLength(1);
    expect(takeLlmBudget()).toBe(false);
    vi.stubEnv('GEMINI_HOURLY_CAP', '0');
    resetLlmBudget();
    expect(takeLlmBudget()).toBe(false);
  });
});
