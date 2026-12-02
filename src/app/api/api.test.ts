import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validatePlan } from '@/lib/planner';
import { loadPlaces } from '@/lib/data';
import { decodePlan } from '@/lib/store';
import type { Place, Plan } from '@/lib/types';
import { POST as postPlan } from './plan/route';
import { POST as postPlans } from './plans/route';
import { GET as getPlan } from './plans/[id]/route';

let ipCounter = 0;
/** Mỗi request một IP giả để không đụng rate limit giữa các test. */
function jsonReq(url: string, body: unknown, raw = false): Request {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++ipCounter}` },
    body: raw ? (body as string) : JSON.stringify(body),
  });
}

interface PlanResponse {
  plan: Plan;
  descriptions: string[];
  places: Place[];
}

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'trip-api-'));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_KEY', '');
  vi.stubEnv('VERCEL', '');
  // T9a: clientKey chỉ tin X-Forwarded-For khi TRUST_PROXY=1. Test này CỐ Ý đổi XFF để mỗi request một IP
  // (tránh rate limit giữa các test / giả nhiều client) nên bật TRUST_PROXY.
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('PLAN_STORE_DIR', path.join(tmp, 'plans'));
});

describe('POST /api/plan', () => {
  it('text tự do → plan hợp lệ, mô tả mỗi ngày, places đúng các điểm dùng', async () => {
    const res = await postPlan(jsonReq('/api/plan', { text: 'Đà Lạt 3 ngày 2 đêm nhóm 4 người thích sống ảo' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    const data = (await res.json()) as PlanResponse;
    expect(data.plan.request).toMatchObject({ city: 'da-lat', days: 3, people: 4, budget: 'mid', pace: 'normal' });
    expect(data.plan.request.interests).toContain('song-ao');
    expect(data.plan.days).toHaveLength(3);
    expect(data.descriptions).toHaveLength(3);
    for (const d of data.descriptions) expect(d.length).toBeGreaterThan(10);
    const used = new Set(data.plan.days.flatMap((d) => d.items.map((i) => i.placeId)));
    expect(new Set(data.places.map((p) => p.id))).toEqual(used);
    expect(validatePlan(data.plan, loadPlaces('da-lat'))).toEqual([]);
  });

  it('request tường minh ghi đè text; mặc định days=2', async () => {
    const res = await postPlan(
      jsonReq('/api/plan', { text: 'Đà Lạt 3 ngày', request: { days: 1, budget: 'low', startDate: '2026-12-05' }, seed: 3 }),
    );
    const data = (await res.json()) as PlanResponse;
    expect(res.status).toBe(200);
    expect(data.plan.days).toHaveLength(1);
    expect(data.plan.request.budget).toBe('low');
    expect(data.plan.days[0].date).toBe('2026-12-05');

    const res2 = await postPlan(jsonReq('/api/plan', { request: {} }));
    const d2 = (await res2.json()) as PlanResponse;
    expect(d2.plan.request).toMatchObject({ city: 'da-lat', days: 2, people: 2, budget: 'mid', interests: [], pace: 'normal' });
  });

  it('cùng seed → cùng plan (trừ createdAt)', async () => {
    const body = { request: { days: 2, startDate: '2026-12-05' }, seed: 9 };
    const a = ((await (await postPlan(jsonReq('/api/plan', body))).json()) as PlanResponse).plan;
    const b = ((await (await postPlan(jsonReq('/api/plan', body))).json()) as PlanResponse).plan;
    expect({ ...a, createdAt: '' }).toEqual({ ...b, createdAt: '' });
  });

  it.each([
    [{ request: { days: 0 } }, /Số ngày/],
    [{ request: { days: 6 } }, /Số ngày/],
    [{ request: { arriveTime: '25:00' } }, /arriveTime/],
    [{ request: { city: 'x'.repeat(100) } }, /Thành phố/],
    [{ request: { days: 'ba' } }, /Số ngày/],
    [{ request: { people: 100 } }, /Số người/],
    [{ request: { budget: 'vip' } }, /Ngân sách/],
    [{ request: { city: 'ha-noi' } }, /Chưa hỗ trợ/],
    [{ request: { city: 'da-nang' } }, /Chưa có dữ liệu/],
    [{ request: { startDate: '05/12/2026' } }, /YYYY-MM-DD/],
    [{ request: { hotel: { lat: 'x', lng: 1 } } }, /Khách sạn/],
    [{ request: { interests: 'song-ao' } }, /interests/],
    [{ text: 123 }, /text/],
    [{ text: 'a'.repeat(1001) }, /1000/],
    [{}, /mô tả chuyến đi/],
    [{ request: {}, seed: -1 }, /Seed/],
    [[1, 2], /object/],
  ])('đầu vào sai %j → 400 tiếng Việt', async (body, msg) => {
    const res = await postPlan(jsonReq('/api/plan', body));
    expect(res.status).toBe(400);
    const data = (await res.json()) as { error: string };
    expect(data.error).toMatch(msg);
  });

  it('JSON hỏng → 400; body quá lớn → 413', async () => {
    const r1 = await postPlan(jsonReq('/api/plan', '{"text": ', true));
    expect(r1.status).toBe(400);
    expect(((await r1.json()) as { error: string }).error).toMatch(/JSON/);
    const r2 = await postPlan(jsonReq('/api/plan', { text: 'x', pad: 'y'.repeat(20000) }));
    expect(r2.status).toBe(413);
    expect(((await r2.json()) as { error: string }).error).toMatch(/quá lớn/);
  });

  it('Content-Type không phải JSON → 415; body rỗng → 400 {error}', async () => {
    const r1 = await postPlan(
      new Request('http://localhost/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-forwarded-for': '10.1.0.1' },
        body: '{"request":{}}',
      }),
    );
    expect(r1.status).toBe(415);
    expect(((await r1.json()) as { error: string }).error).toMatch(/application\/json/);
    const r2 = await postPlan(jsonReq('/api/plan', '', true));
    expect(r2.status).toBe(400);
    expect(((await r2.json()) as { error: string }).error).toBeTruthy();
  });

  it('text xin 7 ngày → kẹp về 5 ngày kèm cảnh báo', async () => {
    const res = await postPlan(jsonReq('/api/plan', { text: 'Đà Lạt 7 ngày' }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as PlanResponse;
    expect(data.plan.request.days).toBe(5);
    expect(data.plan.days).toHaveLength(5);
    expect(data.plan.warnings.join(' ')).toMatch(/tối đa 5 ngày/);
  });

  it('describeDay lỗi không làm hỏng response (dùng template)', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'fake');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    try {
      const res = await postPlan(jsonReq('/api/plan', { text: 'Đà Lạt 2 ngày' }));
      expect(res.status).toBe(200);
      const data = (await res.json()) as PlanResponse;
      expect(data.descriptions).toHaveLength(2);
      expect(data.descriptions.every((d) => d.length > 10)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rate limit: quá 30 yêu cầu/phút cùng IP → 429', async () => {
    const mk = () =>
      new Request('http://localhost/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' },
        body: '[]',
      });
    for (let i = 0; i < 30; i++) expect((await postPlan(mk())).status).toBe(400);
    expect((await postPlan(mk())).status).toBe(429);
  });

  it('T9a: không TRUST_PROXY → đổi X-Forwarded-For mỗi lần KHÔNG lách được rate limit (khoá chung "anon")', async () => {
    vi.stubEnv('TRUST_PROXY', '');
    const mk = (i: number) =>
      new Request('http://localhost/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${i}` },
        body: '[]',
      });
    for (let i = 0; i < 30; i++) expect((await postPlan(mk(i))).status).toBe(400);
    expect((await postPlan(mk(99))).status).toBe(429);
  });
});

describe('POST /api/plans + GET /api/plans/[id]', () => {
  async function freshPlan(): Promise<Plan> {
    const res = await postPlan(jsonReq('/api/plan', { request: { days: 2, startDate: '2026-12-05' } }));
    return ((await res.json()) as PlanResponse).plan;
  }

  it('FileStore: lưu → {id,url} → GET trả plan; id lạ → 404', async () => {
    const plan = await freshPlan();
    const res = await postPlans(jsonReq('/api/plans', { plan }));
    expect(res.status).toBe(200);
    const { id, url, mode } = (await res.json()) as { id: string; url: string; mode: string };
    expect(mode).toBe('file');
    expect(url).toBe(`/p/${id}`);

    const g = await getPlan(new Request(`http://localhost/api/plans/${id}`), { params: Promise.resolve({ id }) });
    expect(g.status).toBe(200);
    expect(((await g.json()) as { plan: Plan }).plan).toEqual({ ...plan, id });

    const g404 = await getPlan(new Request('http://localhost/api/plans/zzzzzzzzzz'), {
      params: Promise.resolve({ id: 'zzzzzzzzzz' }),
    });
    expect(g404.status).toBe(404);
    const gBad = await getPlan(new Request('http://localhost/api/plans/..'), { params: Promise.resolve({ id: '../x' }) });
    expect(gBad.status).toBe(404);
  });

  it('không có store (Vercel, không key) → {code, url /plan?c=} giải mã lại được', async () => {
    vi.stubEnv('VERCEL', '1');
    const plan = await freshPlan();
    const res = await postPlans(jsonReq('/api/plans', { plan }));
    const data = (await res.json()) as { code: string; url: string; mode: string; fallback?: boolean };
    expect(res.status).toBe(200);
    expect(data.mode).toBe('url');
    expect(data.fallback).toBeUndefined();
    expect(data.url).toBe(`/plan?c=${data.code}`);
    expect(await decodePlan(data.code)).toEqual(plan);
    const g = await getPlan(new Request('http://localhost/api/plans/abcdabcd'), {
      params: Promise.resolve({ id: 'abcdabcd' }),
    });
    expect(g.status).toBe(404);
    expect(await g.json()).toMatchObject({ mode: 'url' });
  });

  it('FileStore không ghi được (ổ read-only/không quyền) → vẫn 200 {mode:"url", fallback:true}', async () => {
    const blocker = path.join(tmp, 'blocker-file');
    await writeFile(blocker, 'x');
    vi.stubEnv('PLAN_STORE_DIR', path.join(blocker, 'plans'));
    const plan = await freshPlan();
    const res = await postPlans(jsonReq('/api/plans', { plan }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { code: string; mode: string; fallback?: boolean };
    expect(data).toMatchObject({ mode: 'url', fallback: true });
    expect(decodePlan(data.code)).toEqual(plan);
  });

  it('Supabase (mock fetch): lưu → {mode:"supabase", id}; đọc lại; Supabase lỗi khi đọc → 502', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://demo.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'secret-service-key');
    const plan = await freshPlan();
    const db = new Map<string, unknown>();
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        const b = JSON.parse(String(init.body)) as { id: string; data: unknown };
        db.set(b.id, b.data);
        return new Response(null, { status: 201 });
      }
      const id = /id=eq\.([^&]+)/.exec(url)![1];
      return Response.json(db.has(id) ? [{ data: db.get(id) }] : []);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await postPlans(jsonReq('/api/plans', { plan }));
      const body = (await res.json()) as { id: string; mode: string; url: string };
      expect(res.status).toBe(200);
      expect(body.mode).toBe('supabase');
      expect(JSON.stringify(body)).not.toContain('secret-service-key');
      const g = await getPlan(new Request(`http://localhost/api/plans/${body.id}`), {
        params: Promise.resolve({ id: body.id }),
      });
      expect(((await g.json()) as { plan: Plan }).plan).toEqual({ ...plan, id: body.id });

      vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
      const g2 = await getPlan(new Request(`http://localhost/api/plans/${body.id}`), {
        params: Promise.resolve({ id: body.id }),
      });
      expect(g2.status).toBe(502);
      const e2 = (await g2.json()) as { error: string };
      expect(e2.error).toBeTruthy();
      expect(JSON.stringify(e2)).not.toContain('secret');
      // Supabase lỗi khi lưu → vẫn trả link mã hoá
      const r3 = await postPlans(jsonReq('/api/plans', { plan }));
      expect(await r3.json()).toMatchObject({ mode: 'url', fallback: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('plan rác / placeId lạ → 400', async () => {
    const plan = await freshPlan();
    const r1 = await postPlans(jsonReq('/api/plans', { plan: { foo: 1 } }));
    expect(r1.status).toBe(400);
    const tampered = structuredClone(plan);
    tampered.days[0].items[0].placeId = 'hack-place';
    const r2 = await postPlans(jsonReq('/api/plans', { plan: tampered }));
    expect(r2.status).toBe(400);
    expect(((await r2.json()) as { error: string }).error).toMatch(/không tồn tại/);
    const badReq = structuredClone(plan);
    (badReq.request as unknown as Record<string, unknown>).people = 10_000;
    const r3 = await postPlans(jsonReq('/api/plans', { plan: badReq }));
    expect(r3.status).toBe(400);
    expect(((await r3.json()) as { error: string }).error).toMatch(/Số người/);
    const r4 = await postPlans(jsonReq('/api/plans', '{bad', true));
    expect(r4.status).toBe(400);
    const r5 = await postPlans(jsonReq('/api/plans', { plan: { ...plan, days: [] } }));
    expect(r5.status).toBe(400);
  });
});
