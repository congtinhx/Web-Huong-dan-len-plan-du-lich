import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCommunitySignals, resetCommunityCache } from '@/lib/trend/applyCommunity';
import type { Plan } from '@/lib/types';
import { GET as adminGet, POST as adminPost } from './admin/trend/route';
import { GET as adminPlacesGet, POST as adminPlacesPost } from './admin/places/route';
import { POST as postEvent } from './events/route';
import { POST as postPlan } from './plan/route';
import { POST as postReport } from './reports/closed/route';
import { POST as postTikTok } from './trend/tiktok/route';

let ip = 0;
const nextIp = () => `10.7.${Math.floor(++ip / 250)}.${ip % 250}`;
function jsonReq(url: string, body: unknown, opts: { ip?: string; headers?: Record<string, string>; raw?: boolean } = {}) {
  return new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': opts.ip ?? nextIp(), ...opts.headers },
    body: opts.raw ? (body as string) : JSON.stringify(body),
  });
}
const TOKEN = 'test-admin-token-1234567890';
const adminHeaders = { authorization: `Bearer ${TOKEN}` };

let tmp: string;
let dir: string;
let n = 0;
beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'trip-trend-api-'));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  // Không key nào: không Gemini, không Supabase, không Vercel.
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_KEY', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  vi.stubEnv('VERCEL', '');
  // T9a: clientKey chỉ tin X-Forwarded-For khi TRUST_PROXY=1. Test này CỐ Ý đổi XFF để mỗi request một IP
  // (tránh rate limit giữa các test / giả nhiều client) nên bật TRUST_PROXY.
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('PLAN_STORE', '');
  vi.stubEnv('ADMIN_TOKEN', '');
  dir = path.join(tmp, `c${++n}`);
  vi.stubEnv('COMMUNITY_STORE_DIR', dir);
  vi.stubEnv('PLAN_STORE_DIR', path.join(tmp, 'plans'));
  resetCommunityCache();
  // Mặc định: không có mạng.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new TypeError('fetch failed (offline)');
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const VIDEO = 'https://www.tiktok.com/@dalat.travel/video/7301234567890123456';

describe('POST /api/events', () => {
  it('lưu sự kiện (file store), không lưu IP thô', async () => {
    const res = await postEvent(jsonReq('/api/events', { placeId: 'dl-ho-xuan-huong', type: 'save' }, { ip: '203.0.113.9' }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ stored: true });
    const raw = await readFile(path.join(dir, 'events.json'), 'utf8');
    expect(raw).toContain('dl-ho-xuan-huong');
    expect(raw).not.toContain('203.0.113.9');
    const sig = await loadCommunitySignals();
    expect(sig.events).toHaveLength(1);
    expect(sig.events[0]).toMatchObject({ placeId: 'dl-ho-xuan-huong', type: 'save' });
    expect(sig.events[0].client).toMatch(/^[0-9a-f]{32}$/);
  });

  it('placeId không tồn tại → 404; type sai / thiếu → 400; không phải JSON → 415', async () => {
    expect((await postEvent(jsonReq('/api/events', { placeId: 'dl-khong-co', type: 'keep' }))).status).toBe(404);
    expect((await postEvent(jsonReq('/api/events', { placeId: '../../etc/passwd', type: 'keep' }))).status).toBe(404);
    expect((await postEvent(jsonReq('/api/events', { placeId: 'dl-ho-xuan-huong', type: 'like' }))).status).toBe(400);
    expect((await postEvent(jsonReq('/api/events', { type: 'keep' }))).status).toBe(400);
    expect((await postEvent(jsonReq('/api/events', [1, 2]))).status).toBe(400);
    expect((await postEvent(jsonReq('/api/events', '{"placeId":', { raw: true }))).status).toBe(400);
    expect((await postEvent(jsonReq('/api/events', 'x'.repeat(3000), { raw: true }))).status).toBe(413);
    const r = await postEvent(
      new Request('http://localhost/api/events', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }),
    );
    expect(r.status).toBe(415);
    expect((await r.json()).error).toMatch(/Content-Type/);
  });

  it('rate limit: >60 lần/phút/IP → 429', async () => {
    const same = '198.51.100.77';
    let last = 0;
    for (let i = 0; i < 61; i++) {
      last = (await postEvent(jsonReq('/api/events', { placeId: 'dl-ga-da-lat', type: 'keep' }, { ip: same }))).status;
      if (i < 60) expect(last).toBe(201);
    }
    expect(last).toBe(429);
  }, 30_000);

  it('chế độ url (VERCEL, không Supabase) → 202 {stored:false}, không lỗi', async () => {
    vi.stubEnv('VERCEL', '1');
    const res = await postEvent(jsonReq('/api/events', { placeId: 'dl-ho-xuan-huong', type: 'keep' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stored: false, reason: 'no-store' });
    await expect(readdir(dir)).rejects.toThrow();
  });

  it('store lỗi (thư mục không ghi được) → 202 store-error', async () => {
    const { writeFile } = await import('node:fs/promises');
    const blocker = path.join(tmp, `blocker${n}`);
    await writeFile(blocker, 'x');
    vi.stubEnv('COMMUNITY_STORE_DIR', path.join(blocker, 'sub'));
    const res = await postEvent(jsonReq('/api/events', { placeId: 'dl-ho-xuan-huong', type: 'keep' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stored: false, reason: 'store-error' });
  });
});

describe('POST /api/trend/tiktok', () => {
  it('không có mạng → vẫn lưu pending với meta rỗng', async () => {
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO + '?is_from_webapp=1' }));
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d).toMatchObject({ stored: true, duplicate: false });
    expect(d.link).toMatchObject({ url: VIDEO, videoId: '7301234567890123456', author: 'dalat.travel', metaOk: false, status: 'pending' });
    expect(d.link.title).toBeUndefined();
    expect(d.link.client).toBeUndefined();
    expect(d.link.id).toMatch(/^[A-Za-z0-9_-]+$/);
    // KHÔNG tự công bố: chưa có link đã duyệt nào ảnh hưởng trend
    expect((await loadCommunitySignals()).approvedLinks).toEqual([]);
  });

  it('oEmbed trả title → đoán placeId; gửi lại → duplicate 200', async () => {
    const fetchMock = vi.fn(async (u: string) => {
      expect(u).toBe('https://www.tiktok.com/oembed?url=' + encodeURIComponent(VIDEO));
      return Response.json({ title: 'Hoàng hôn Hồ Xuân Hương 🌅 #dalat', author_name: 'Dalat Travel', thumbnail_url: 'https://sig/x' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO }));
    expect(res.status).toBe(201);
    const d = await res.json();
    expect(d.link).toMatchObject({
      metaOk: true,
      title: 'Hoàng hôn Hồ Xuân Hương 🌅 #dalat',
      authorName: 'Dalat Travel',
      guessedPlaceId: 'dl-ho-xuan-huong',
      guessedPlaceName: 'Hồ Xuân Hương',
      status: 'pending',
    });
    expect(JSON.stringify(d)).not.toContain('thumbnail');
    const again = await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO }));
    expect(again.status).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
  });

  it('T9a: link đã có trong store (kể cả khác query/ khác author cùng videoId) → 200 duplicate, KHÔNG gọi oEmbed', async () => {
    const first = vi.fn(async () => Response.json({ title: 'Hồ Xuân Hương' }));
    vi.stubGlobal('fetch', first);
    const r1 = await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO }));
    expect(r1.status).toBe(201);
    expect(first).toHaveBeenCalledTimes(1);
    const id = (await r1.json()).link.id;

    const fetchMock = vi.fn(async () => Response.json({ title: 'không được gọi' }));
    vi.stubGlobal('fetch', fetchMock);
    for (const url of [VIDEO, VIDEO + '?is_from_webapp=1&sender_device=pc', 'https://www.tiktok.com/@nguoi.khac/video/7301234567890123456']) {
      const res = await postTikTok(jsonReq('/api/trend/tiktok', { url }));
      expect(res.status).toBe(200);
      const d = await res.json();
      expect(d).toMatchObject({ stored: true, duplicate: true, link: { id, url: VIDEO } });
      expect(d.link.client).toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // link mới (videoId khác) vẫn gọi oEmbed như thường
    const r2 = await postTikTok(jsonReq('/api/trend/tiktok', { url: 'https://www.tiktok.com/@a/video/7309999999999999999' }));
    expect(r2.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('T9a: link vm.* chưa giải được đã lưu → gửi lại cũng không gọi oEmbed', async () => {
    const short = 'https://vm.tiktok.com/ZSabc123/';
    expect((await postTikTok(jsonReq('/api/trend/tiktok', { url: short }))).status).toBe(201); // offline → lưu url rút gọn
    const fetchMock = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url: short }));
    expect(res.status).toBe(200);
    expect((await res.json()).duplicate).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('oEmbed không có title (thực tế hiện nay) → đoán từ hint người gửi; hint quá dài → 400', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ embed_product_id: '7301234567890123456', type: 'video' })));
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO, hint: 'Đồi chè Cầu Đất' }));
    expect(res.status).toBe(201);
    expect((await res.json()).link).toMatchObject({ metaOk: true, hint: 'Đồi chè Cầu Đất', guessedPlaceId: 'dl-doi-che-cau-dat' });
    expect((await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO, hint: 'x'.repeat(121) }))).status).toBe(400);
  });

  it.each([
    'http://www.tiktok.com/@a/video/7301234567890123456',
    'https://tiktok.com/@a/video/7301234567890123456',
    'https://vt.tiktok.com/ZSabc123/',
    'https://evil.example/@a/video/7301234567890123456',
    'http://169.254.169.254/latest/meta-data',
    'javascript:alert(1)',
  ])('link không hợp lệ %s → 400, không gọi mạng', async (url) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Link TikTok không hợp lệ/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('chế độ url → 202 {stored:false} kèm bản xem trước', async () => {
    vi.stubEnv('VERCEL', '1');
    const res = await postTikTok(jsonReq('/api/trend/tiktok', { url: 'https://vm.tiktok.com/ZSabc123/' }));
    expect(res.status).toBe(202);
    const d = await res.json();
    expect(d).toMatchObject({ stored: false, reason: 'no-store', link: { url: 'https://vm.tiktok.com/ZSabc123/', status: 'pending', metaOk: false } });
  });
});

describe('POST /api/reports/closed → ẩn điểm', () => {
  it('không duyệt: ≥3 client khác nhau → điểm bị ẩn khỏi /api/plan (kể cả khi ghim)', async () => {
    const r1 = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ho-xuan-huong' }, { ip: '192.0.2.1' }));
    expect(r1.status).toBe(201);
    expect(await r1.json()).toEqual({ stored: true, duplicate: false, reporters: 1, hidden: false, pendingReview: false });
    // cùng client báo lại → không tính thêm
    const dup = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ho-xuan-huong' }, { ip: '192.0.2.1' }));
    expect(dup.status).toBe(200);
    expect(await dup.json()).toEqual({ stored: true, duplicate: true, reporters: 1, hidden: false, pendingReview: false });

    const body = { request: { days: 2, startDate: '2026-12-05', lockedIds: ['dl-ho-xuan-huong'] }, seed: 1 };
    const before = (await (await postPlan(jsonReq('/api/plan', body))).json()) as { plan: Plan };
    expect(before.plan.days.flatMap((d) => d.items.map((i) => i.placeId))).toContain('dl-ho-xuan-huong');

    const r2 = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ho-xuan-huong', reason: 'Đóng cửa sửa chữa' }, { ip: '192.0.2.2' }));
    expect(r2.status).toBe(201);
    // 2 người (vd wifi + 4G của cùng một người) chưa đủ để ẩn
    expect(await r2.json()).toEqual({ stored: true, duplicate: false, reporters: 2, hidden: false, pendingReview: false });
    const mid = (await (await postPlan(jsonReq('/api/plan', body))).json()) as { plan: Plan };
    expect(mid.plan.days.flatMap((d) => d.items.map((i) => i.placeId))).toContain('dl-ho-xuan-huong');

    const r3 = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ho-xuan-huong' }, { ip: '192.0.2.3' }));
    expect(r3.status).toBe(201);
    expect(await r3.json()).toEqual({ stored: true, duplicate: false, reporters: 3, hidden: true, pendingReview: false });

    const after = await postPlan(jsonReq('/api/plan', body));
    expect(after.status).toBe(200);
    const a = (await after.json()) as { plan: Plan; places: { id: string }[] };
    expect(a.plan.days.flatMap((d) => d.items.map((i) => i.placeId))).not.toContain('dl-ho-xuan-huong');
    expect(a.places.map((p) => p.id)).not.toContain('dl-ho-xuan-huong');
    expect(a.plan.warnings.join('\n')).toMatch(/Hồ Xuân Hương" được nhiều người báo đã đóng cửa/);
    expect((a.plan.errors ?? []).map((e) => e.code)).not.toContain('LOCKED_NOT_FOUND');

    const raw = await readFile(path.join(dir, 'reports.json'), 'utf8');
    expect(raw).not.toContain('192.0.2.');
  });

  it('có ADMIN_TOKEN: đủ ngưỡng chỉ chờ duyệt; quản trị viên ẩn / bỏ ẩn / đặt lại qua /api/admin/places', async () => {
    vi.stubEnv('ADMIN_TOKEN', TOKEN);
    const id = 'dl-ga-da-lat';
    const req = { request: { days: 2, startDate: '2026-12-05', lockedIds: [id] }, seed: 1 };
    const used = async () =>
      ((await (await postPlan(jsonReq('/api/plan', req))).json()) as { plan: Plan }).plan.days.flatMap((d) => d.items.map((i) => i.placeId));
    for (const n of [1, 2, 3]) {
      const r = await postReport(jsonReq('/api/reports/closed', { placeId: id, reason: `lý do ${n}` }, { ip: `192.0.3.${n}` }));
      expect(await r.json()).toMatchObject({ stored: true, reporters: n, hidden: false, pendingReview: true });
    }
    expect(await used()).toContain(id); // chưa ai duyệt → chưa ẩn

    const noAuth = await adminPlacesGet(new Request('http://localhost/api/admin/places'));
    expect(noAuth.status).toBe(401);
    const list = (await (await adminPlacesGet(new Request('http://localhost/api/admin/places', { headers: adminHeaders }))).json()) as {
      policy: { threshold: number; requireReview: boolean };
      reports: { placeId: string; state: string; reporters: number; reasons: string[] }[];
      places: { id: string }[];
    };
    expect(list.policy).toMatchObject({ threshold: 3, requireReview: true });
    expect(list.reports[0]).toMatchObject({ placeId: id, state: 'pending-review', reporters: 3 });
    expect(list.reports[0].reasons).toHaveLength(3);
    expect(list.places.some((p) => p.id === id)).toBe(true);

    const act = (action: string) =>
      adminPlacesPost(
        new Request('http://localhost/api/admin/places', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...adminHeaders },
          body: JSON.stringify({ placeId: id, action, note: 'đã kiểm tra' }),
        }),
      );
    expect(await (await act('hide')).json()).toEqual({ placeId: id, state: 'admin-hidden', hidden: true });
    expect(await used()).not.toContain(id);
    expect(await (await act('show')).json()).toEqual({ placeId: id, state: 'admin-visible', hidden: false });
    expect(await used()).toContain(id);
    // sau "còn mở", người đã báo được báo lại nhưng không tự ẩn nữa
    const again = await postReport(jsonReq('/api/reports/closed', { placeId: id }, { ip: '192.0.3.1' }));
    expect(await again.json()).toMatchObject({ duplicate: false, reporters: 1, hidden: false });
    expect(await (await act('reset')).json()).toMatchObject({ placeId: id, hidden: false });
    expect((await act('xoa')).status).toBe(400);
  });

  it('không xác định được IP (self-host thiếu TRUST_PROXY) → không lưu báo cáo / event (no-client-id)', async () => {
    vi.stubEnv('TRUST_PROXY', '');
    const r = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ga-da-lat' }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ stored: false, reason: 'no-client-id' });
    const e = await postEvent(jsonReq('/api/events', { placeId: 'dl-ga-da-lat', type: 'keep' }));
    expect(e.status).toBe(202);
    expect(await e.json()).toEqual({ stored: false, reason: 'no-client-id' });
  });

  it('placeId không tồn tại → 404; reason quá dài → 400; url mode → 202', async () => {
    expect((await postReport(jsonReq('/api/reports/closed', { placeId: 'x-y' }))).status).toBe(404);
    expect((await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ga-da-lat', reason: 'x'.repeat(201) }))).status).toBe(400);
    vi.stubEnv('VERCEL', '1');
    const r = await postReport(jsonReq('/api/reports/closed', { placeId: 'dl-ga-da-lat' }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ stored: false, reason: 'no-store' });
  });
});

describe('/api/plan với tín hiệu cộng đồng', () => {
  it('chạy không key và không store (url mode) như cũ', async () => {
    vi.stubEnv('VERCEL', '1');
    const res = await postPlan(jsonReq('/api/plan', { request: { days: 1, startDate: '2026-12-05' } }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { plan: Plan }).plan.days).toHaveLength(1);
  });

  it('cùng seed + không có tín hiệu → plan giống hệt khi không có thư mục community', async () => {
    const body = { request: { days: 2, startDate: '2026-12-05' }, seed: 4 };
    const ra = await postPlan(jsonReq('/api/plan', body));
    expect(ra.status).toBe(200);
    const a = ((await ra.json()) as { plan: Plan }).plan;
    vi.stubEnv('VERCEL', '1');
    const rb = await postPlan(jsonReq('/api/plan', body));
    expect(rb.status).toBe(200);
    const b = ((await rb.json()) as { plan: Plan }).plan;
    expect(a.days.length).toBe(2);
    expect({ ...a, createdAt: '' }).toEqual({ ...b, createdAt: '' });
  });
});

describe('/api/admin/trend (ADMIN_TOKEN)', () => {
  const adminGetReq = (q = '', headers: Record<string, string> = adminHeaders) =>
    new Request(`http://localhost/api/admin/trend${q}`, { headers: { 'x-forwarded-for': nextIp(), ...headers } });

  it('không có ADMIN_TOKEN → 404 (tắt); token quá ngắn cũng tắt', async () => {
    expect((await adminGet(adminGetReq())).status).toBe(404);
    expect((await adminPost(jsonReq('/api/admin/trend', { id: 'x', action: 'reject' }, { headers: adminHeaders }))).status).toBe(404);
    vi.stubEnv('ADMIN_TOKEN', 'short');
    expect((await adminGet(adminGetReq('', { authorization: 'Bearer short' }))).status).toBe(404);
  });

  it('sai/thiếu token → 401; đúng → duyệt được, link duyệt mới cộng trend', async () => {
    vi.stubEnv('ADMIN_TOKEN', TOKEN);
    expect((await adminGet(adminGetReq('', {}))).status).toBe(401);
    expect((await adminGet(adminGetReq('', { authorization: 'Bearer wrong-token-xxxxxxxxxxxx' }))).status).toBe(401);

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ title: 'Thác Datanla mùa nước' })));
    const sub = await (await postTikTok(jsonReq('/api/trend/tiktok', { url: VIDEO }))).json();
    const id = sub.link.id as string;
    expect(sub.link.guessedPlaceId).toBe('dl-thac-datanla');

    const list = await (await adminGet(adminGetReq('?status=pending'))).json();
    expect(list.links.map((l: { id: string }) => l.id)).toEqual([id]);
    expect(list.links[0].client).toBeUndefined();

    // placeId không tồn tại → 400
    expect((await adminPost(jsonReq('/api/admin/trend', { id, action: 'approve', placeId: 'dl-khong-co' }, { headers: adminHeaders }))).status).toBe(400);
    expect((await adminPost(jsonReq('/api/admin/trend', { id: 'khongco', action: 'reject' }, { headers: adminHeaders }))).status).toBe(404);
    expect((await adminPost(jsonReq('/api/admin/trend', { id, action: 'publish' }, { headers: adminHeaders }))).status).toBe(400);

    expect((await loadCommunitySignals()).approvedLinks).toEqual([]);
    const ok = await adminPost(jsonReq('/api/admin/trend', { id, action: 'approve' }, { headers: adminHeaders }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).link).toMatchObject({ id, status: 'approved', placeId: 'dl-thac-datanla', placeName: 'Thác Datanla' });
    const sig = await loadCommunitySignals();
    expect(sig.approvedLinks).toHaveLength(1);
    expect(sig.approvedLinks[0].placeId).toBe('dl-thac-datanla');
    expect((await (await adminGet(adminGetReq())).json()).links).toEqual([]);
  });

  it('chế độ url → 503', async () => {
    vi.stubEnv('ADMIN_TOKEN', TOKEN);
    vi.stubEnv('VERCEL', '1');
    expect((await adminGet(adminGetReq())).status).toBe(503);
  });
});
