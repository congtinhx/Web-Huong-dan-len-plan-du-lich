import { beforeEach, describe, expect, it, vi } from 'vitest';
import { heuristicParse } from '@/lib/llm/parseRequest';
import { API_MAX_DAYS, buildTripRequest } from './tripRequest';

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('VERCEL', '');
  // T9a: clientKey chỉ tin X-Forwarded-For khi TRUST_PROXY=1. Test này CỐ Ý đổi XFF để mỗi request một IP
  // (tránh rate limit giữa các test / giả nhiều client) nên bật TRUST_PROXY.
  vi.stubEnv('TRUST_PROXY', '1');
});

describe('buildTripRequest + parser (T10)', () => {
  it('"Đà Lạt 2 ngày 4 người thích cafe chill" → days=2, people=4 (không bị mặc định people=2 đè)', () => {
    const req = buildTripRequest(heuristicParse('Đà Lạt 2 ngày 4 người thích cafe chill'), {});
    expect(req).toMatchObject({ city: 'da-lat', days: 2, people: 4 });
    expect(req.interests).toContain('chill');
  });

  it('số ngày > 5 từ text bị rút về API_MAX_DAYS (5)', () => {
    expect(API_MAX_DAYS).toBe(5);
    expect(buildTripRequest(heuristicParse('Đà Lạt 7 ngày 3 người'), {})).toMatchObject({ days: 5, people: 3 });
    expect(buildTripRequest(heuristicParse('Đà Lạt 10 ngày'), {}).days).toBe(5);
  });

  it('POST /api/plan: text 7 ngày → plan 5 ngày kèm cảnh báo rút gọn, people giữ đúng', async () => {
    const { POST } = await import('@/app/api/plan/route');
    const res = await POST(
      new Request('http://localhost/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.1' },
        body: JSON.stringify({ text: 'Đà Lạt 7 ngày 4 người thích cafe chill' }),
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { plan: { request: { days: number; people: number }; days: unknown[]; warnings: string[] } };
    expect(data.plan.request).toMatchObject({ days: 5, people: 4 });
    expect(data.plan.days).toHaveLength(5);
    expect(data.plan.warnings.some((w) => w.includes(`tối đa ${API_MAX_DAYS} ngày`))).toBe(true);
  });

  it('POST /api/plan: "Đà Lạt 2 ngày 4 người thích cafe chill" → request days=2, people=4', async () => {
    const { POST } = await import('@/app/api/plan/route');
    const res = await POST(
      new Request('http://localhost/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.2' },
        body: JSON.stringify({ text: 'Đà Lạt 2 ngày 4 người thích cafe chill' }),
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { plan: { request: { days: number; people: number } } };
    expect(data.plan.request).toMatchObject({ city: 'da-lat', days: 2, people: 4 });
  });
});
