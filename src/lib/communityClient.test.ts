import { describe, expect, it, vi } from 'vitest';
import { closedFeedback, createEventQueue, postJsonReply, submitTikTok, tiktokFeedback, type ApiReply } from './communityClient';

const reply = (status: number, data: Record<string, unknown> | null): ApiReply => ({ status, data });

function fakeFetch(statuses: number[] = []) {
  const calls: { url: string; body: unknown; keepalive?: boolean }[] = [];
  let i = 0;
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), keepalive: init.keepalive });
    const status = statuses[i++] ?? 201;
    return new Response(JSON.stringify({ stored: true }), { status, headers: { 'Content-Type': 'application/json' } });
  });
  return { fn, calls };
}

describe('tiktokFeedback', () => {
  it('201 → hàng chờ duyệt, kèm tên điểm đoán được', () => {
    const f = tiktokFeedback(reply(201, { stored: true, duplicate: false, link: { guessedPlaceName: 'Thác Datanla', status: 'pending' } }));
    expect(f.tone).toBe('success');
    expect(f.text).toContain('hàng chờ duyệt');
    expect(f.text).toContain('Thác Datanla');
  });
  it('200 duplicate → báo trùng, theo trạng thái', () => {
    expect(tiktokFeedback(reply(200, { stored: true, duplicate: true, link: { status: 'pending' } })).text).toContain('có người gửi rồi');
    expect(tiktokFeedback(reply(200, { stored: true, duplicate: true, link: { status: 'approved' } })).text).toContain('đã được duyệt');
  });
  it('202 stored:false → máy chủ chưa bật lưu trữ', () => {
    const f = tiktokFeedback(reply(202, { stored: false, reason: 'no-store', link: {} }));
    expect(f.tone).toBe('warn');
    expect(f.text).toContain('không lưu trữ');
  });
  it('400 → câu lỗi của server (link không hợp lệ); 429; lỗi mạng', () => {
    expect(tiktokFeedback(reply(400, { error: 'Link TikTok không hợp lệ. X' })).text).toBe('Link TikTok không hợp lệ. X');
    expect(tiktokFeedback(reply(400, null)).text).toContain('không hợp lệ');
    expect(tiktokFeedback(reply(429, { error: 'Bạn gửi quá nhiều link' })).tone).toBe('error');
    expect(tiktokFeedback(reply(0, null)).text).toContain('Không kết nối');
    expect(tiktokFeedback(reply(500, null)).text).toContain('500');
  });
});

describe('closedFeedback', () => {
  it('201 chưa ẩn / đã ẩn', () => {
    expect(closedFeedback(reply(201, { stored: true, duplicate: false, reporters: 1, hidden: false }), 'A').text).toContain('1 người báo');
    const h = closedFeedback(reply(201, { stored: true, duplicate: false, reporters: 2, hidden: true }), 'Hồ Xuân Hương');
    expect(h.text).toContain('tạm ẩn');
    expect(h.text).toContain('Hồ Xuân Hương');
  });
  it('200 duplicate, 202 no-store, 404, lỗi mạng', () => {
    expect(closedFeedback(reply(200, { stored: true, duplicate: true, reporters: 1, hidden: false }), 'A').text).toContain('đã báo');
    expect(closedFeedback(reply(202, { stored: false, reason: 'no-store' }), 'A').tone).toBe('warn');
    expect(closedFeedback(reply(404, { error: 'x' }), 'A').text).toContain('không còn');
    expect(closedFeedback(reply(0, null), 'A').tone).toBe('error');
  });
});

describe('postJsonReply / submitTikTok', () => {
  it('gửi JSON đúng Content-Type, lỗi mạng → status 0 (không ném)', async () => {
    const { fn, calls } = fakeFetch([201]);
    const r = await submitTikTok('  https://www.tiktok.com/@a/video/1  ', '  Thác Datanla ', 'da-lat', fn);
    expect(r.status).toBe(201);
    expect(calls[0].url).toBe('/api/trend/tiktok');
    expect(calls[0].body).toEqual({ url: 'https://www.tiktok.com/@a/video/1', city: 'da-lat', hint: 'Thác Datanla' });
    expect((fn.mock.calls[0][1].headers as Record<string, string>)['Content-Type']).toBe('application/json');
    const bad = await postJsonReply('/x', {}, async () => {
      throw new Error('offline');
    });
    expect(bad).toEqual({ status: 0, data: null });
  });
  it('hint rỗng không gửi', async () => {
    const { fn, calls } = fakeFetch();
    await submitTikTok('u', '   ', 'da-lat', fn);
    expect(calls[0].body).toEqual({ url: 'u', city: 'da-lat' });
  });
});

describe('createEventQueue', () => {
  it('gom event, gộp trùng, gửi một lượt sau delay, keepalive', async () => {
    const { fn, calls } = fakeFetch();
    let scheduled: (() => void) | null = null;
    const q = createEventQueue({ fetchImpl: fn, schedule: (f) => (scheduled = f) });
    q.track({ placeId: 'a', type: 'keep' });
    q.track([{ placeId: 'a', type: 'keep' }, { placeId: 'b', type: 'remove' }, { placeId: '', type: 'save' }]);
    expect(q.pendingCount()).toBe(2);
    expect(fn).not.toHaveBeenCalled(); // không gửi ngay → không chặn UI
    expect(scheduled).not.toBeNull();
    await q.flush();
    expect(calls.map((c) => c.body)).toEqual([
      { placeId: 'a', type: 'keep' },
      { placeId: 'b', type: 'remove' },
    ]);
    expect(calls.every((c) => c.url === '/api/events' && c.keepalive)).toBe(true);
    // đã gửi rồi thì không gửi lại trong phiên
    q.track({ placeId: 'a', type: 'keep' });
    expect(q.pendingCount()).toBe(0);
  });
  it('lỗi bị bỏ qua im lặng; 429 dừng lượt; giới hạn maxPerFlush', async () => {
    const throwing = vi.fn(async () => {
      throw new Error('net');
    });
    const q1 = createEventQueue({ fetchImpl: throwing, schedule: () => 0 });
    q1.track([{ placeId: 'a', type: 'save' }, { placeId: 'b', type: 'save' }]);
    await expect(q1.flush()).resolves.toBeUndefined();
    expect(throwing).toHaveBeenCalledTimes(2);

    const { fn, calls } = fakeFetch([201, 429, 201]);
    const q2 = createEventQueue({ fetchImpl: fn, schedule: () => 0 });
    q2.track(['a', 'b', 'c', 'd'].map((placeId) => ({ placeId, type: 'save' as const })));
    await q2.flush();
    expect(calls).toHaveLength(2);

    const f3 = fakeFetch();
    const q3 = createEventQueue({ fetchImpl: f3.fn, schedule: () => 0, maxPerFlush: 3 });
    q3.track(Array.from({ length: 10 }, (_, i) => ({ placeId: `p${i}`, type: 'save' as const })));
    await q3.flush();
    expect(f3.calls).toHaveLength(3);
  });
});

describe('"Tôi đã đến"', () => {
  it('canMarkVisited: chỉ khi ngày của mục đã tới', async () => {
    const { canMarkVisited } = await import('./communityClient');
    const now = new Date(2026, 11, 5, 10, 0); // 05/12/2026 giờ máy
    expect(canMarkVisited('2026-12-05', now)).toBe(true);
    expect(canMarkVisited('2026-12-04', now)).toBe(true);
    expect(canMarkVisited('2026-12-06', now)).toBe(false);
    expect(canMarkVisited(undefined, now)).toBe(false);
    expect(canMarkVisited('hôm nay', now)).toBe(false);
  });
});
