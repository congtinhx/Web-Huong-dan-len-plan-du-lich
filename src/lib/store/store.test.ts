import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateRaw } from 'pako';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadPlaces, placesById } from '@/lib/data';
import type { DayPlan, Plan, PlanItem, TripRequest } from '@/lib/types';
import { FileStore, SupabaseStore, decodePlan, encodePlan, getStore, isValidPlanId, storeMode } from './index';
import { nanoid } from './nanoid';

const places = loadPlaces('da-lat');

/**
 * Plan mẫu tất định, cùng hình dạng output planner (3 bữa + 4/5/6 hoạt động mỗi ngày, id thật của Đà Lạt,
 * note tiếng Việt). Không gọi generatePlan để test store/codec không phụ thuộc planner đang được sửa song song.
 */
function makePlan(days: number, pace: TripRequest['pace'] = 'normal', extra: Partial<TripRequest> = {}): Plan {
  const request: TripRequest = {
    city: 'da-lat', days, people: 2, budget: 'mid', interests: ['song-ao'], pace, startDate: '2026-12-04', ...extra,
  };
  const meals = places.filter((p) => p.category === 'food' && p.meals?.length);
  const acts = places.filter((p) => !(p.category === 'food' && p.meals?.length));
  const nAct = pace === 'relaxed' ? 4 : pace === 'packed' ? 6 : 5;
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  let mi = 0;
  let ai = 0;
  const locked = new Set(request.lockedIds ?? []);
  const out: DayPlan[] = [];
  for (let d = 0; d < days; d++) {
    const seq: { id: string; meal?: PlanItem['meal']; dur: number }[] = [];
    seq.push({ id: meals[mi++ % meals.length].id, meal: 'breakfast', dur: 45 });
    for (let k = 0; k < Math.ceil(nAct / 2); k++) seq.push({ id: acts[ai++ % acts.length].id, dur: 75 });
    seq.push({ id: meals[mi++ % meals.length].id, meal: 'lunch', dur: 60 });
    for (let k = 0; k < Math.floor(nAct / 2); k++) seq.push({ id: acts[ai++ % acts.length].id, dur: 70 });
    seq.push({ id: meals[mi++ % meals.length].id, meal: 'dinner', dur: 60 });
    if (d === 0 && locked.size) seq.splice(1, 0, { id: [...locked][0], dur: 60 });
    let t = 7 * 60 + 15;
    let travel = 0;
    const items: PlanItem[] = seq.map((s, k) => {
      const tr = 5 + ((d * 7 + k * 11) % 30);
      travel += tr;
      t += tr;
      const it: PlanItem = { placeId: s.id, start: fmt(t), end: fmt(t + s.dur), travelMinFromPrev: tr };
      t += s.dur;
      if (s.meal) it.meal = s.meal;
      if (locked.has(s.id)) it.note = 'Bạn đã ghim';
      else if (k === 3) it.note = 'Có ~50 phút tự do trước mục này';
      return it;
    });
    const day: DayPlan = { day: d + 1, date: `2026-12-${String(4 + d).padStart(2, '0')}`, area: places[d * 3].area, items, totalTravelMin: travel + 12 };
    if (d % 2 === 0) {
      day.freeSlots = [
        { start: '14:10', end: '15:30', minutes: 80, label: 'Nghỉ/tự do', suggestionIds: [acts[0].id, acts[1].id] },
        { start: '21:00', end: '22:30', minutes: 90, label: 'Nghỉ/tự do' },
      ];
    }
    out.push(day);
  }
  return {
    request,
    days: out,
    createdAt: '2026-11-29T03:00:00.000Z',
    warnings: days >= 4 ? ['Ngày 3 chỉ xếp được 4/5 hoạt động vì các điểm ở xa trung tâm.'] : [],
  };
}

describe('data', () => {
  it('loadPlaces đọc Đà Lạt, city lạ → rỗng', () => {
    expect(places.length).toBeGreaterThanOrEqual(80);
    expect(loadPlaces('da-nang')).toEqual([]);
    expect(loadPlaces('khong-co')).toEqual([]);
    expect(loadPlaces('__proto__')).toEqual([]);
  });
  it('placesById', () => {
    const m = placesById(places);
    expect(m[places[0].id]).toBe(places[0]);
    expect(Object.keys(m).length).toBe(new Set(places.map((p) => p.id)).size);
  });
});

describe('nanoid', () => {
  it('url-safe, độ dài đúng, không trùng', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => nanoid()));
    expect(ids.size).toBe(2000);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{10}$/);
    expect(nanoid(16)).toHaveLength(16);
  });
});

describe('FileStore', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'trip-store-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('save → get trả lại đúng plan (kèm id)', async () => {
    const store = new FileStore(path.join(dir, 'plans'));
    const plan = makePlan(2);
    const id = await store.save(plan);
    expect(id).toMatch(/^[A-Za-z0-9_-]{10}$/);
    const got = await store.get(id);
    expect(got).toEqual({ ...plan, id });
    expect(await readdir(path.join(dir, 'plans'))).toContain(`${id}.json`);
  });

  it('nhiều lần save → id khác nhau', async () => {
    const store = new FileStore(path.join(dir, 'plans'));
    const plan = makePlan(1);
    const ids = await Promise.all([1, 2, 3, 4, 5].map(() => store.save(plan)));
    expect(new Set(ids).size).toBe(5);
  });

  it('id không tồn tại / id độc hại → null', async () => {
    const store = new FileStore(path.join(dir, 'plans'));
    expect(await store.get('khongtonTai1')).toBeNull();
    expect(await store.get('../../package')).toBeNull();
    expect(await store.get('a/b')).toBeNull();
    expect(await store.get('')).toBeNull();
    expect(await store.get('..\\..\\package')).toBeNull();
    expect(await store.get('%2e%2e%2fx')).toBeNull();
    expect(await store.get('a'.repeat(33))).toBeNull();
  });

  it('isValidPlanId chỉ nhận [A-Za-z0-9_-]{4,32}', () => {
    for (const ok of ['abcd', 'A1_-b2C3d4', 'x'.repeat(32)]) expect(isValidPlanId(ok)).toBe(true);
    for (const no of ['abc', '../x', 'a b c d', 'abcd.json', 'ab/cd', 'ab\\cd', 'x'.repeat(33), 123, null, undefined]) {
      expect(isValidPlanId(no)).toBe(false);
    }
  });

  it('thư mục không ghi được → save ném lỗi (route sẽ chuyển sang link mã hoá)', async () => {
    const blocker = path.join(dir, 'la-file');
    await writeFile(blocker, 'x');
    await expect(new FileStore(path.join(blocker, 'plans')).save(makePlan(1))).rejects.toThrow();
  });

  it('file JSON hỏng → get ném lỗi (route trả 502); file không phải plan → null', async () => {
    const d = path.join(dir, 'hong');
    const store = new FileStore(d);
    await store.save(makePlan(1));
    await writeFile(path.join(d, 'broken01.json'), '{oops');
    await writeFile(path.join(d, 'notplan1.json'), '{"a":1}');
    await expect(store.get('broken01')).rejects.toThrow();
    expect(await store.get('notplan1')).toBeNull();
  });
});

describe('SupabaseStore (fetch mock)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const cfg = { url: 'https://abc.supabase.co/', serviceKey: 'svc-key' };

  it('save gọi POST /rest/v1/plans với header service key', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const plan = makePlan(1);
    const id = await new SupabaseStore(cfg).save(plan);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://abc.supabase.co/rest/v1/plans');
    expect(init.method).toBe('POST');
    const h = init.headers as Record<string, string>;
    expect(h.apikey).toBe('svc-key');
    expect(h.Authorization).toBe('Bearer svc-key');
    expect(h.Prefer).toBe('return=minimal');
    const body = JSON.parse(String(init.body));
    expect(body.id).toBe(id);
    expect(body.data).toEqual({ ...plan, id });
  });

  it('save: 409 trùng id → thử lại; 500 → ném lỗi', async () => {
    const fetch409 = vi
      .fn()
      .mockResolvedValueOnce(new Response('dup', { status: 409 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal('fetch', fetch409);
    await expect(new SupabaseStore(cfg).save(makePlan(1))).resolves.toMatch(/^[A-Za-z0-9_-]{10}$/);
    expect(fetch409).toHaveBeenCalledTimes(2);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('err', { status: 500 })));
    await expect(new SupabaseStore(cfg).save(makePlan(1))).rejects.toThrow(/500/);
  });

  it('get: có dữ liệu / rỗng / id độc hại / HTTP lỗi', async () => {
    const plan = { ...makePlan(1), id: 'abcDEF1234' };
    const fetchMock = vi.fn(async () => Response.json([{ data: plan }]));
    vi.stubGlobal('fetch', fetchMock);
    const store = new SupabaseStore(cfg);
    expect(await store.get('abcDEF1234')).toEqual(plan);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://abc.supabase.co/rest/v1/plans?id=eq.abcDEF1234&select=data&limit=1');
    expect(init.method).toBe('GET');

    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
    expect(await store.get('abcDEF1234')).toBeNull();

    const never = vi.fn();
    vi.stubGlobal('fetch', never);
    expect(await store.get('x&id=neq.0')).toBeNull();
    expect(never).not.toHaveBeenCalled();

    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 503 })));
    await expect(store.get('abcDEF1234')).rejects.toThrow(/503/);
  });

  it('timeout → abort và ném lỗi', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_u: string, init: RequestInit) =>
          new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
      ),
    );
    await expect(new SupabaseStore({ ...cfg, timeoutMs: 30 }).get('abcDEF1234')).rejects.toThrow(/thời gian/);
  });

  it('lỗi mạng không lộ service key; dữ liệu trả về sai dạng → null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    const err = await new SupabaseStore(cfg).save(makePlan(1)).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).not.toContain('svc-key');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ data: 'rac' }])));
    expect(await new SupabaseStore(cfg).get('abcDEF1234')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ khong: 'phai mang' })));
    expect(await new SupabaseStore(cfg).get('abcDEF1234')).toBeNull();
  });

  it('từ chối SUPABASE_URL http (trừ localhost) / sai định dạng', () => {
    expect(() => new SupabaseStore({ url: 'http://abc.supabase.co', serviceKey: 'k' })).toThrow(/https/);
    expect(() => new SupabaseStore({ url: 'khong phai url', serviceKey: 'k' })).toThrow();
    expect(() => new SupabaseStore({ url: 'http://localhost:54321', serviceKey: 'k' })).not.toThrow();
  });
});

describe('getStore', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('Supabase nếu có env, FileStore nếu không Vercel, null nếu Vercel không key', () => {
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_KEY', 'k');
    expect(getStore()).toBeInstanceOf(SupabaseStore);
    vi.stubEnv('SUPABASE_SERVICE_KEY', '');
    vi.stubEnv('VERCEL', '');
    expect(getStore()).toBeInstanceOf(FileStore);
    vi.stubEnv('VERCEL', '1');
    expect(getStore()).toBeNull();
    expect(storeMode()).toBe('url');
  });
  it('alias SUPABASE_SERVICE_ROLE_KEY; PLAN_STORE ép chế độ; Netlify/Lambda → url', () => {
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('SUPABASE_URL', 'https://abc.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_KEY', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k2');
    expect(storeMode()).toBe('supabase');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect(storeMode()).toBe('file');
    vi.stubEnv('PLAN_STORE', 'url');
    expect(storeMode()).toBe('url');
    vi.stubEnv('PLAN_STORE', '');
    vi.stubEnv('NETLIFY', 'true');
    expect(storeMode()).toBe('url');
    vi.stubEnv('NETLIFY', '');
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'fn');
    expect(getStore()).toBeNull();
  });
});

describe('urlCodec', () => {
  it('round-trip giữ nguyên plan (1–4 ngày, mọi pace)', async () => {
    for (const days of [1, 2, 3, 4]) {
      for (const pace of ['relaxed', 'normal', 'packed'] as const) {
        const plan = makePlan(days, pace);
        const code = await encodePlan(plan);
        expect(code[0]).toBe('2'); // T9a: định dạng mặc định v2 (trước là 'z' = v1)
        expect(decodePlan(encodePlan(plan, { format: 'v1' }))).toEqual(plan); // link v1 cũ vẫn giải được
        expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(await decodePlan(code)).toEqual(plan);
      }
    }
  });

  it('giữ hotel, lockedIds, note, warnings', async () => {
    const lockId = places.find((p) => p.category === 'sight')!.id;
    const plan = makePlan(2, 'normal', {
      hotel: { lat: 11.94, lng: 108.44, name: 'KS Hồ Xuân Hương' },
      lockedIds: [lockId],
      excludedIds: ['khong-ton-tai'],
    });
    plan.warnings.push('Cảnh báo thử có dấu tiếng Việt');
    const back = await decodePlan(await encodePlan(plan));
    expect(back).toEqual(plan);
    expect(back!.days.flatMap((d) => d.items).some((it) => it.note === 'Bạn đã ghim')).toBe(true);
  });

  it('round-trip 5 ngày mọi pace, giữ status/errors', () => {
    for (const pace of ['relaxed', 'normal', 'packed'] as const) {
      const plan = makePlan(5, pace);
      expect(decodePlan(encodePlan(plan))).toEqual(plan);
    }
    const p = { ...makePlan(1), status: 'partial' as const, errors: [{ code: 'X', message: 'Lỗi thử' }] };
    expect(decodePlan(encodePlan(p))).toEqual(p);
  });

  it.each([4, 5])('nén pako: plan %i ngày packed ngắn hơn rõ rệt JSON+base64, URL ≤ 2000 ký tự', (days) => {
    const plan = makePlan(days, 'packed', { interests: ['song-ao', 'chill', 'an-vat', 'thien-nhien'] });
    const code = encodePlan(plan);
    const url = `https://trip-planner.vercel.app/plan?c=${code}`;
    const fullJson = JSON.stringify(plan);
    const plainB64 = btoa(String.fromCharCode(...new TextEncoder().encode(fullJson))).replace(/=+$/, '');
    const compactNoZip = encodePlan(plan, { noCompression: true });
    // ghi lại để báo cáo
    console.log(
      `[urlCodec] ${days} ngày packed: JSON đầy đủ ${fullJson.length} ký tự, JSON+base64 ${plainB64.length}, ` +
        `JSON tối giản+base64 ${compactNoZip.length}, nén pako ${code.length} → URL ${url.length} ký tự`,
    );
    expect(decodePlan(code)).toEqual(plan);
    expect(code.length).toBeLessThan(plainB64.length * 0.35);
    expect(code.length).toBeLessThan(compactNoZip.length * 0.7);
    expect(url.length).toBeLessThanOrEqual(2000);
  });

  it('fallback không nén (tiền tố k = v2, j = v1 cũ) vẫn round-trip', async () => {
    const plan = makePlan(2);
    const code = await encodePlan(plan, { noCompression: true });
    expect(code[0]).toBe('k'); // T9a: trước là 'j' (v1)
    expect(await decodePlan(code)).toEqual(plan);
    const v1 = encodePlan(plan, { noCompression: true, format: 'v1' });
    expect(v1[0]).toBe('j');
    expect(decodePlan(v1)).toEqual(plan);
  });

  it('dữ liệu hỏng → null, không ném lỗi', async () => {
    const code = await encodePlan(makePlan(1));
    expect(await decodePlan('')).toBeNull();
    expect(await decodePlan('zzzz')).toBeNull();
    expect(await decodePlan('q' + code.slice(1))).toBeNull();
    expect(await decodePlan(code.slice(0, code.length - 10))).toBeNull();
    expect(await decodePlan('z<script>')).toBeNull();
    expect(await decodePlan('j' + btoa('{"v":2}'))).toBeNull();
    expect(await decodePlan('j' + btoa('[1,2,3]'))).toBeNull();
    expect(await decodePlan('z' + 'A'.repeat(20000))).toBeNull();
    expect(decodePlan(undefined)).toBeNull();
    expect(decodePlan(123)).toBeNull();
    expect(decodePlan('z')).toBeNull();
    expect(decodePlan('z' + code.slice(2))).toBeNull(); // lệch bit
  });

  const b64u = (b: Uint8Array) =>
    btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const enc = (o: unknown) => 'z' + b64u(deflateRaw(new TextEncoder().encode(JSON.stringify(o)), { level: 9 }));

  it('zip bomb (giải nén > 64 KB) → null', () => {
    const code = enc({ v: 1, pad: ' '.repeat(2_000_000) });
    expect(code.length).toBeLessThan(12 * 1024); // lọt qua giới hạn độ dài mã, bị chặn khi giải nén
    expect(decodePlan(code)).toBeNull();
  });

  it('JSON giải mã đúng cú pháp nhưng sai dữ liệu → null (v1 cũ)', () => {
    // T9a: test này mutate cấu trúc v1 ({v,q,d}) nên sinh code bằng format 'v1'; bản v2 ở test kế tiếp.
    const j = encodePlan(makePlan(1), { noCompression: true, format: 'v1' }).slice(1).replace(/-/g, '+').replace(/_/g, '/');
    const good = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(j), (c) => c.charCodeAt(0))));
    expect(decodePlan(enc(good))).not.toBeNull();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cases: Array<(g: any) => void> = [
      (g) => (g.q.days = 0),
      (g) => (g.q.budget = 'vip'),
      (g) => (g.q.hotel = { lat: 999, lng: 1, name: 'x' }),
      (g) => (g.q.interests = 'song-ao'),
      (g) => (g.d = []),
      (g) => (g.d[0][3][0][1] = 99999),
      (g) => (g.d[0][3][0][0] = 5),
      (g) => (g.d[0][3][0][4] = 9),
      (g) => (g.d[0][1] = 'a'.repeat(500)),
      (g) => (g.d = Array.from({ length: 20 }, () => g.d[0])),
    ];
    for (const mut of cases) {
      const g = structuredClone(good);
      mut(g);
      expect(decodePlan(enc(g))).toBeNull();
    }
  });

  it('T9a v2: JSON giải mã đúng cú pháp nhưng sai dữ liệu → null', () => {
    const enc2 = (o: unknown) => '2' + b64u(deflateRaw(new TextEncoder().encode(JSON.stringify(o)), { level: 9 }));
    const plan = makePlan(1, 'normal', { hotel: { lat: 11.94, lng: 108.44, name: 'KS' }, arriveTime: '07:00' });
    const k = encodePlan(plan, { noCompression: true }).slice(1).replace(/-/g, '+').replace(/_/g, '/');
    const good = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(k), (c) => c.charCodeAt(0))));
    expect(decodePlan(enc2(good))).toEqual(plan);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cases: Array<(g: any) => void> = [
      (g) => (g[0][1] = 0), // days 0
      (g) => (g[0][3] = 9), // budget lạ
      (g) => (g[0][5] = 7), // pace lạ
      (g) => (g[0][9] = [999, 1, 'x']), // hotel lat sai
      (g) => (g[0][7] = '25:99'), // arriveTime sai
      (g) => (g[0][4] = 'song-ao'),
      (g) => (g[0] = { city: 'da-lat' }),
      (g) => (g[1] = -5), // createdAt âm
      (g) => (g[1] = 1e20),
      (g) => (g[2] = '2026-02-30'), // ngày không có thật
      (g) => (g[2] = ['2026-12-04', '2026-12-05']), // số ngày lệch
      (g) => (g[3] = []),
      (g) => (g[3] = Array.from({ length: 20 }, () => g[3][0])),
      (g) => (g[3][0][0] = 'a'.repeat(500)),
      (g) => (g[3][0][2][0][0] = 5), // placeId không phải chuỗi
      (g) => (g[3][0][2][0][1] = 99999), // giờ vượt 24h
      (g) => (g[3][0][2][0][1] = -999), // giờ âm
      (g) => (g[3][0][2][0][4] = 9), // meal lạ
      (g) => (g[3][0][2][0][5] = 'z'), // mã note ngoài bảng
      (g) => (g[3][0][2][0][5] = '8'), // note "Nghỉ ~N phút" ở mục đầu: không tính lại được N
      (g) => (g[3][0][2][1][5] = [[0, 1]]), // mẫu không tham số nhưng có tham số
      (g) => (g[3][0][2][1][5] = [{}]),
      (g) => (g[3][0][2][1][5] = 'x'.repeat(400)),
      (g) => (g[3][0][3] = [[1400, 100]]), // freeSlot vượt 24h
      (g) => (g[3][0][3] = [[600, 60, 'dl-a']]), // suggestionIds không phải mảng
      (g) => (g[4] = [[999, 1]]), // mã warning ngoài bảng
      (g) => (g[4] = [[1]]), // thiếu tham số
      (g) => (g[4] = [[1, 2, 3]]), // thừa tham số
      (g) => (g[5] = 9), // status lạ
      (g) => (g[6] = [[0, 99]]), // error trỏ warning không có
      (g) => (g[6] = [[99, 'x']]), // mã lỗi ngoài bảng
      (g) => g.push(0, 0, 0, 0, 0),
    ];
    for (const [i, mut] of cases.entries()) {
      const g = structuredClone(good);
      while (g.length < 7) g.push(0);
      mut(g);
      expect(decodePlan(enc2(g)), `case ${i}`).toBeNull();
    }
  });
});
