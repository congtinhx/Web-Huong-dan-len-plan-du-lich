import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPlaces } from '@/lib/data';
import { generatePlan } from '@/lib/planner';
import { applyCommunity } from './applyCommunity';
import { guessPlaceId, normalizeText } from './match';
import {
  APPROVED_TIKTOK_WEIGHT,
  approvedLinkSignals,
  closedReporters,
  computeTrendScores,
  decayFactor,
  EVENT_WEIGHTS,
  hiddenPlaceIds,
  reportsSinceMs,
  resolveClosedStatus,
  TREND_HALF_LIFE_DAYS,
} from './score';
import { FileCommunityStore } from './store';
import { lookupTikTok, parseTikTokUrl, pickOEmbedMeta } from './tiktok';
import type { ClosedReport, CommunityEvent, CommunitySignals, TikTokLink } from './types';

const NOW = new Date('2026-11-29T05:00:00.000Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const PLACES = loadPlaces('da-lat');

describe('trend_score – half-life 45 ngày', () => {
  it('decayFactor: 1 → 0.5 sau 45 ngày → 0.25 sau 90 ngày', () => {
    expect(TREND_HALF_LIFE_DAYS).toBe(45);
    expect(decayFactor(ago(0), NOW)).toBe(1);
    expect(decayFactor(ago(45), NOW)).toBeCloseTo(0.5, 12);
    expect(decayFactor(ago(90), NOW)).toBeCloseTo(0.25, 12);
    expect(decayFactor(ago(22.5), NOW)).toBeCloseTo(Math.SQRT1_2, 12);
    expect(decayFactor(ago(135), NOW)).toBeCloseTo(0.125, 12);
  });

  it('thời điểm ở tương lai không được nhân >1; thời điểm hỏng → 0', () => {
    expect(decayFactor(ago(-10), NOW)).toBe(1);
    expect(decayFactor('không phải ngày', NOW)).toBe(0);
  });

  it('trọng số: keep/save/visited dương, remove âm, link TikTok đã duyệt cộng thêm', () => {
    expect(EVENT_WEIGHTS.keep).toBeGreaterThan(0);
    expect(EVENT_WEIGHTS.save).toBeGreaterThan(0);
    expect(EVENT_WEIGHTS.visited).toBeGreaterThan(0);
    expect(EVENT_WEIGHTS.remove).toBeLessThan(0);
    const ev: CommunityEvent[] = [
      { placeId: 'a', type: 'keep', at: ago(0), client: 'c1' },
      { placeId: 'a', type: 'save', at: ago(0), client: 'c1' },
      { placeId: 'a', type: 'visited', at: ago(0), client: 'c1' },
      { placeId: 'b', type: 'remove', at: ago(0), client: 'c1' },
    ];
    const s = computeTrendScores(ev, [{ placeId: 'b', at: ago(0) }, { placeId: 'c', at: ago(45) }], NOW);
    expect(s.a).toBeCloseTo(1 + 2 + 3, 12);
    expect(s.b).toBeCloseTo(-2 + APPROVED_TIKTOK_WEIGHT, 12);
    expect(s.c).toBeCloseTo(APPROVED_TIKTOK_WEIGHT / 2, 12);
  });

  it('cùng một tín hiệu: sau 45 ngày còn đúng một nửa, sau 90 ngày còn 1/4', () => {
    const at = (d: number) => computeTrendScores([{ placeId: 'x', type: 'visited', at: ago(d), client: 'k' }], [], NOW).x;
    expect(at(45) / at(0)).toBeCloseTo(0.5, 12);
    expect(at(90) / at(0)).toBeCloseTo(0.25, 12);
    // remove cũ ít âm hơn remove mới
    const r = (d: number) => computeTrendScores([{ placeId: 'x', type: 'remove', at: ago(d) }], [], NOW).x;
    expect(r(45)).toBeCloseTo(-1, 12);
  });

  it('chống spam: cùng client + điểm + loại chỉ tính 1 lần (bản mới nhất)', () => {
    const spam: CommunityEvent[] = Array.from({ length: 50 }, (_, i) => ({
      placeId: 'p',
      type: 'save' as const,
      at: ago(i),
      client: 'same',
    }));
    expect(computeTrendScores(spam, [], NOW).p).toBeCloseTo(2, 12);
    const many = Array.from({ length: 5 }, (_, i) => ({ placeId: 'p', type: 'save' as const, at: ago(0), client: `c${i}` }));
    expect(computeTrendScores(many, [], NOW).p).toBeCloseTo(10, 12);
  });

  it('loại sự kiện lạ bị bỏ qua; không có tín hiệu → {}', () => {
    expect(computeTrendScores([], [], NOW)).toEqual({});
    const bad = [{ placeId: 'p', type: 'like', at: ago(0) }] as unknown as CommunityEvent[];
    expect(computeTrendScores(bad, [], NOW)).toEqual({});
  });
});

describe('T9a: decay link đã duyệt tính từ reviewedAt', () => {
  const link = (o: Partial<TikTokLink>): TikTokLink => ({
    id: 'l1', url: 'https://www.tiktok.com/@a/video/7300000000000000001', metaOk: true, status: 'approved',
    placeId: 'dl-ho-xuan-huong', createdAt: ago(90), ...o,
  });

  it('link chờ 90 ngày rồi mới được duyệt hôm nay → đủ +4 (không bị "già" từ lúc gửi)', () => {
    const sig = approvedLinkSignals([link({ reviewedAt: ago(0) })]);
    expect(sig).toEqual([{ placeId: 'dl-ho-xuan-huong', at: ago(0) }]);
    expect(computeTrendScores([], sig, NOW)['dl-ho-xuan-huong']).toBeCloseTo(APPROVED_TIKTOK_WEIGHT, 12);
  });

  it('duyệt 45 ngày trước → còn một nửa, dù gửi từ 90 ngày trước', () => {
    const sig = approvedLinkSignals([link({ reviewedAt: ago(45) })]);
    expect(computeTrendScores([], sig, NOW)['dl-ho-xuan-huong']).toBeCloseTo(APPROVED_TIKTOK_WEIGHT / 2, 12);
  });

  it('không có reviewedAt (dữ liệu cũ) hoặc reviewedAt hỏng → fallback createdAt', () => {
    for (const l of [link({}), link({ reviewedAt: 'không-phải-ngày' })]) {
      const sig = approvedLinkSignals([l]);
      expect(sig).toEqual([{ placeId: 'dl-ho-xuan-huong', at: ago(90) }]);
      expect(computeTrendScores([], sig, NOW)['dl-ho-xuan-huong']).toBeCloseTo(APPROVED_TIKTOK_WEIGHT / 4, 12);
    }
  });

  it('bỏ link chưa duyệt / bị từ chối / không có placeId', () => {
    expect(
      approvedLinkSignals([
        link({ status: 'pending', reviewedAt: ago(0) }),
        link({ status: 'rejected', reviewedAt: ago(0) }),
        link({ placeId: undefined, reviewedAt: ago(0) }),
      ]),
    ).toEqual([]);
  });

  it('FileCommunityStore: approve → loadCommunitySignals dùng reviewedAt', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'trip-t9a-'));
    try {
      const s = new FileCommunityStore(d);
      const { link: l } = await s.addLink({ url: 'https://www.tiktok.com/@a/video/7300000000000000002', metaOk: false, status: 'pending', createdAt: ago(100) });
      const reviewed = await s.reviewLink(l.id, 'approved', 'dl-ho-xuan-huong');
      expect(reviewed?.reviewedAt).toBeDefined();
      const [sig] = approvedLinkSignals(await s.listLinks('approved'));
      expect(sig.at).toBe(reviewed!.reviewedAt);
      expect(await s.findLink({ url: 'https://www.tiktok.com/@x/video/1', videoId: undefined })).toBeNull();
      expect((await s.findLink({ url: l.url }))?.id).toBe(l.id);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

describe('kiểm duyệt báo đóng cửa (resolveClosedStatus)', () => {
  const rep = (placeId: string, client: string, days = 0): ClosedReport => ({ placeId, client, at: ago(days) });
  const three = [rep('p', 'a'), rep('p', 'b'), rep('p', 'c')];
  const auto = { threshold: 3, requireReview: false, windowDays: 90 };
  const review = { ...auto, requireReview: true };

  it('không duyệt: đủ ngưỡng → auto-hidden; chưa đủ → reported', () => {
    expect(resolveClosedStatus(three, [], NOW, auto).get('p')).toMatchObject({ state: 'auto-hidden', hidden: true, reporters: 3 });
    expect(resolveClosedStatus(three.slice(0, 2), [], NOW, auto).get('p')).toMatchObject({ state: 'reported', hidden: false });
  });

  it('chế độ duyệt: đủ ngưỡng chỉ vào hàng chờ, KHÔNG ẩn', () => {
    expect(resolveClosedStatus(three, [], NOW, review).get('p')).toMatchObject({ state: 'pending-review', hidden: false });
  });

  it('quản trị viên "còn mở": bỏ ẩn, báo cáo trước quyết định không tính, báo cáo sau chỉ vào hàng chờ', () => {
    const mod = { placeId: 'p', status: 'visible' as const, at: ago(1) };
    const st = resolveClosedStatus(three.map((r) => ({ ...r, at: ago(2) })), [mod], NOW, auto).get('p');
    expect(st).toMatchObject({ state: 'admin-visible', hidden: false, reporters: 0 });
    const after = [...three, rep('p', 'd')]; // báo sau quyết định
    expect(resolveClosedStatus(after, [mod], NOW, auto).get('p')).toMatchObject({ state: 'admin-visible', hidden: false, reporters: 4 });
  });

  it('quản trị viên "đã đóng": ẩn dù không có báo cáo; applyCommunity áp dụng moderation', () => {
    const mod = { placeId: 'dl-ga-da-lat', status: 'hidden' as const, at: ago(0) };
    expect(resolveClosedStatus([], [mod], NOW, auto).get('dl-ga-da-lat')).toMatchObject({ state: 'admin-hidden', hidden: true });
    const r = applyCommunity(PLACES, { events: [], approvedLinks: [], reports: [], moderation: [mod] }, NOW);
    expect(r.hiddenIds).toEqual(['dl-ga-da-lat']);
  });

  it('reportsSinceMs: lấy mốc muộn hơn giữa đầu cửa sổ 90 ngày và quyết định quản trị', () => {
    const win = NOW.getTime() - 90 * 86_400_000;
    expect(reportsSinceMs(NOW, undefined)).toBe(win);
    expect(reportsSinceMs(NOW, { placeId: 'p', status: 'visible', at: ago(200) })).toBe(win);
    expect(reportsSinceMs(NOW, { placeId: 'p', status: 'visible', at: ago(3) })).toBe(Date.parse(ago(3)));
  });

  it('FileCommunityStore: báo lại được sau 90 ngày; moderation set/clear', async () => {
    const d = await mkdtemp(path.join(os.tmpdir(), 'trip-mod-'));
    try {
      const s = new FileCommunityStore(d);
      expect(await s.addReport({ placeId: 'p', client: 'a', at: ago(100) })).toEqual({ duplicate: false });
      // báo cáo cũ đã hết hiệu lực → báo lại hôm nay được tính
      expect(await s.addReport({ placeId: 'p', client: 'a', at: ago(0) })).toEqual({ duplicate: false });
      expect(await s.addReport({ placeId: 'p', client: 'a', at: ago(0) })).toEqual({ duplicate: true });
      // sau quyết định "còn mở" cách đây 1 ngày, báo cáo 2 ngày trước không chặn báo lại
      expect(await s.addReport({ placeId: 'q', client: 'a', at: ago(2) })).toEqual({ duplicate: false });
      expect(await s.addReport({ placeId: 'q', client: 'a', at: ago(0) }, ago(1))).toEqual({ duplicate: false });

      await s.setModeration({ placeId: 'p', status: 'hidden', at: ago(0) });
      await s.setModeration({ placeId: 'p', status: 'visible', at: ago(0), note: 'đã gọi điện' });
      expect(await s.listModeration()).toEqual([{ placeId: 'p', status: 'visible', at: ago(0), note: 'đã gọi điện' }]);
      expect(await s.clearModeration('p')).toBe(true);
      expect(await s.clearModeration('p')).toBe(false);
      expect(await s.listModeration()).toEqual([]);
    } finally {
      await rm(d, { recursive: true, force: true });
    }
  });
});

describe('báo đóng cửa → ẩn điểm', () => {
  const rep = (placeId: string, client: string, days = 0): ClosedReport => ({ placeId, client, at: ago(days) });

  it('mặc định cần 3 client khác nhau: 2 client chưa ẩn, cùng client báo nhiều lần không tính', () => {
    expect(hiddenPlaceIds([rep('p', 'a')], NOW).has('p')).toBe(false);
    expect(hiddenPlaceIds([rep('p', 'a'), rep('p', 'a'), rep('p', 'a')], NOW).has('p')).toBe(false);
    expect(hiddenPlaceIds([rep('p', 'a'), rep('p', 'b')], NOW).has('p')).toBe(false);
    expect(hiddenPlaceIds([rep('p', 'a'), rep('p', 'b'), rep('p', 'c')], NOW).has('p')).toBe(true);
    expect(hiddenPlaceIds([rep('p', 'a'), rep('p', 'b')], NOW, 2).has('p')).toBe(true); // ngưỡng tuỳ chỉnh
    expect(closedReporters([rep('p', 'a'), rep('p', 'b'), rep('p', 'b'), rep('q', 'a')], NOW).get('p')).toBe(2);
  });

  it('báo cáo cũ hơn 90 ngày không còn tính', () => {
    expect(hiddenPlaceIds([rep('p', 'a', 100), rep('p', 'b'), rep('p', 'c')], NOW).has('p')).toBe(false);
    expect(hiddenPlaceIds([rep('p', 'a', 80), rep('p', 'b'), rep('p', 'c')], NOW).has('p')).toBe(true);
  });

  it('applyCommunity loại điểm bị ẩn và gắn trendScores (đúng tên planner đọc)', () => {
    const signals: CommunitySignals = {
      events: [
        { placeId: 'dl-thac-cam-ly', type: 'visited', at: ago(1), client: 'a' },
        { placeId: 'dl-ho-xuan-huong', type: 'save', at: ago(0), client: 'a' },
        { placeId: 'dl-ga-da-lat', type: 'remove', at: ago(0), client: 'a' },
      ],
      approvedLinks: [],
      reports: [
        rep('dl-ho-xuan-huong', 'a'),
        rep('dl-ho-xuan-huong', 'b'),
        rep('dl-ho-xuan-huong', 'c'),
        rep('dl-ga-da-lat', 'a'),
        rep('dl-ga-da-lat', 'b'),
      ],
    };
    const r = applyCommunity(PLACES, signals, NOW);
    expect(r.hiddenIds).toEqual(['dl-ho-xuan-huong']);
    expect(r.places.some((p) => p.id === 'dl-ho-xuan-huong')).toBe(false);
    expect(r.places.some((p) => p.id === 'dl-ga-da-lat')).toBe(true); // 2 báo cáo chưa ẩn
    expect(r.places).toHaveLength(PLACES.length - 1);
    // chỉ giá trị dương, chỉ điểm còn hiển thị
    expect(Object.keys(r.trendScores ?? {})).toEqual(['dl-thac-cam-ly']);
    expect(applyCommunity(PLACES, { events: [], approvedLinks: [], reports: [] }, NOW).trendScores).toBeUndefined();
  });

  it('điểm bị ẩn không xuất hiện trong plan kể cả khi người dùng ghim', () => {
    const reports = [rep('dl-ho-xuan-huong', 'a'), rep('dl-ho-xuan-huong', 'b'), rep('dl-ho-xuan-huong', 'c')];
    const r = applyCommunity(PLACES, { events: [], approvedLinks: [], reports }, NOW);
    const plan = generatePlan(
      { city: 'da-lat', days: 2, people: 2, budget: 'mid', interests: [], lockedIds: ['dl-ho-xuan-huong'], startDate: '2026-12-05' },
      r.places,
      { seed: 1, now: NOW, trendScores: r.trendScores },
    );
    const used = plan.days.flatMap((d) => d.items.map((i) => i.placeId));
    expect(used.length).toBeGreaterThan(0);
    expect(used).not.toContain('dl-ho-xuan-huong');
  });
});

describe('parseTikTokUrl – validate chặt', () => {
  it.each([
    ['https://www.tiktok.com/@dalat.travel/video/7301234567890123456', 'full'],
    ['https://www.tiktok.com/@dalat_travel/video/7301234567890123456?is_from_webapp=1&sender_device=pc', 'full'],
    ['  https://www.tiktok.com/@a/video/12345678/  ', 'full'],
    ['https://vm.tiktok.com/ZSabc123/', 'short'],
    ['https://vm.tiktok.com/ZSabc123', 'short'],
  ])('nhận %s', (u, kind) => {
    expect(parseTikTokUrl(u)?.kind).toBe(kind);
  });

  it('chuẩn hoá: bỏ query, giữ user + id', () => {
    expect(parseTikTokUrl('https://www.tiktok.com/@dalat.travel/video/7301234567890123456?x=1#y')).toEqual({
      kind: 'full',
      url: 'https://www.tiktok.com/@dalat.travel/video/7301234567890123456',
      author: 'dalat.travel',
      videoId: '7301234567890123456',
    });
  });

  it.each([
    'http://www.tiktok.com/@a/video/7301234567890123456',
    'https://tiktok.com/@a/video/7301234567890123456',
    'https://m.tiktok.com/@a/video/7301234567890123456',
    'https://vt.tiktok.com/ZSabc123/',
    'https://www.tiktok.com.evil.com/@a/video/7301234567890123456',
    'https://evil.com/?u=https://www.tiktok.com/@a/video/7301234567890123456',
    'https://user:pw@www.tiktok.com/@a/video/7301234567890123456',
    'https://www.tiktok.com:8443/@a/video/7301234567890123456',
    'https://www.tiktok.com/@a/photo/7301234567890123456',
    'https://www.tiktok.com/@a/video/abc',
    'https://www.tiktok.com/@a/video/7301234567890123456/extra',
    'https://www.tiktok.com/@a/video/7301234567890123456\nfoo',
    'https://vm.tiktok.com/ZS/abc/',
    'https://vm.tiktok.com/../../x',
    'javascript:alert(1)',
    'file:///etc/passwd',
    '',
    'x'.repeat(600),
  ])('từ chối %s', (u) => {
    expect(parseTikTokUrl(u)).toBeNull();
  });

  it('không phải chuỗi → null', () => {
    expect(parseTikTokUrl(undefined)).toBeNull();
    expect(parseTikTokUrl({ url: 'https://vm.tiktok.com/ZSabc123/' })).toBeNull();
  });
});

describe('lookupTikTok – oEmbed best-effort', () => {
  const full = parseTikTokUrl('https://www.tiktok.com/@dalat.travel/video/7301234567890123456')!;
  const json = (o: unknown, status = 200) =>
    new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

  it('thành công: lấy title/author/id, KHÔNG giữ thumbnail_url, html', async () => {
    const calls: string[] = [];
    const r = await lookupTikTok(full, {
      fetchImpl: async (u) => {
        calls.push(u);
        return json({
          title: 'Săn mây Cầu Đất 5h sáng',
          author_name: 'Dalat Travel',
          embed_product_id: '7301234567890123456',
          thumbnail_url: 'https://p16-sign.tiktokcdn.com/x?x-expires=1',
          html: '<blockquote>...</blockquote><script src="https://www.tiktok.com/embed.js"></script>',
        });
      },
    });
    expect(calls).toEqual([
      'https://www.tiktok.com/oembed?url=' + encodeURIComponent('https://www.tiktok.com/@dalat.travel/video/7301234567890123456'),
    ]);
    expect(r).toEqual({
      ok: true,
      meta: { title: 'Săn mây Cầu Đất 5h sáng', authorName: 'Dalat Travel', videoId: '7301234567890123456' },
      resolved: undefined,
    });
  });

  it('HTTP 404 / JSON hỏng / lỗi mạng → ok:false, meta rỗng, không ném', async () => {
    expect(await lookupTikTok(full, { fetchImpl: async () => json({}, 404) })).toMatchObject({ ok: false, meta: {} });
    expect(await lookupTikTok(full, { fetchImpl: async () => new Response('<html>') })).toMatchObject({ ok: false, meta: {} });
    const net = await lookupTikTok(full, {
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(net).toMatchObject({ ok: false, meta: {} });
    expect(net.error).toMatch(/mạng/);
  });

  it('timeout (fetch treo) → trả về sau timeoutMs, ok:false', async () => {
    const t0 = Date.now();
    const r = await lookupTikTok(full, {
      timeoutMs: 80,
      fetchImpl: (_u, init) =>
        new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted')))),
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/thời gian/);
  });

  it('body quá lớn bị cắt', async () => {
    const big = JSON.stringify({ title: 'x'.repeat(200_000) });
    const r = await lookupTikTok(full, { fetchImpl: async () => new Response(big) });
    expect(r.ok).toBe(false);
  });

  it('link vm.tiktok.com: giải Location hợp lệ; Location tới host lạ bị bỏ qua', async () => {
    const short = parseTikTokUrl('https://vm.tiktok.com/ZSabc123/')!;
    const seen: string[] = [];
    const ok = await lookupTikTok(short, {
      fetchImpl: async (u, init) => {
        seen.push(u);
        expect(init?.redirect).toBe('manual');
        if (u.startsWith('https://vm.tiktok.com/')) {
          return new Response(null, {
            status: 301,
            headers: { location: 'https://www.tiktok.com/@abc/video/7300000000000000001?_r=1' },
          });
        }
        return json({ title: 'Hồ Tuyền Lâm' });
      },
    });
    expect(ok.resolved).toEqual({ url: 'https://www.tiktok.com/@abc/video/7300000000000000001', author: 'abc', videoId: '7300000000000000001' });
    expect(seen[1]).toContain(encodeURIComponent('https://www.tiktok.com/@abc/video/7300000000000000001'));

    const seen2: string[] = [];
    const evil = await lookupTikTok(short, {
      fetchImpl: async (u) => {
        seen2.push(u);
        if (u.startsWith('https://vm.tiktok.com/')) {
          return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } });
        }
        return json({}, 400);
      },
    });
    expect(evil.resolved).toBeUndefined();
    expect(seen2).toHaveLength(2);
    expect(seen2.every((u) => u.startsWith('https://vm.tiktok.com/') || u.startsWith('https://www.tiktok.com/oembed?'))).toBe(true);
  });

  it('pickOEmbedMeta bỏ trường sai kiểu, cắt độ dài', () => {
    expect(pickOEmbedMeta(null)).toEqual({});
    expect(pickOEmbedMeta({ title: 5, author_name: ['x'], embed_product_id: '../1' })).toEqual({});
    expect(pickOEmbedMeta({ title: 'a'.repeat(1000) }).title).toHaveLength(300);
  });
});

describe('guessPlaceId – khớp tên trong title', () => {
  it('normalizeText bỏ dấu, đ → d', () => {
    expect(normalizeText('Đồi chè Cầu Đất!!')).toBe('doi che cau dat');
  });

  it.each([
    ['Chiều nay ở Hồ Xuân Hương đẹp xỉu 😍 #dalat', 'dl-ho-xuan-huong'],
    ['ho xuan huong luc hoang hon', 'dl-ho-xuan-huong'],
    ['Check-in Crazy House cực chất', 'dl-biet-thu-hang-nga'],
    ['Leo #langbiang ngắm mây', 'dl-langbiang'],
    ['Thác Datanla mùa mưa', 'dl-thac-datanla'],
    ['Săn mây tại #DoiCheCauDat', 'dl-doi-che-cau-dat'],
    ['Cafe Thủy Tạ bên Hồ Xuân Hương', 'dl-ho-xuan-huong'], // "Cà phê Thủy Tạ" không khớp nguyên văn
    ['Cà phê Thủy Tạ (Hồ Xuân Hương) sáng sớm', 'dl-cafe-thuy-ta'],
  ])('%s → %s', (title, id) => {
    expect(guessPlaceId(title, PLACES)).toBe(id);
  });

  it('không khớp / rỗng → undefined', () => {
    expect(guessPlaceId('Một ngày đẹp trời ở Đà Lạt', PLACES)).toBeUndefined();
    expect(guessPlaceId(undefined, PLACES)).toBeUndefined();
    expect(guessPlaceId('dinh iii', PLACES)).toBe('dl-dinh-bao-dai-iii');
  });
});

describe('FileCommunityStore', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'trip-community-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('ghi song song không mất sự kiện; list theo since', async () => {
    const s = new FileCommunityStore(dir);
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => s.addEvent({ placeId: 'dl-ga-da-lat', type: 'keep', at: ago(i), client: `c${i}` })),
    );
    expect(await s.listEvents(ago(1000))).toHaveLength(25);
    expect(await s.listEvents(ago(9.5))).toHaveLength(10);
    const raw = await readFile(path.join(dir, 'events.json'), 'utf8');
    expect(raw).not.toMatch(/\d+\.\d+\.\d+\.\d+/); // không có IP
  });

  it('báo cáo trùng client chỉ lưu 1 lần', async () => {
    const s = new FileCommunityStore(dir);
    expect(await s.addReport({ placeId: 'p', client: 'a', at: ago(0) })).toEqual({ duplicate: false });
    expect(await s.addReport({ placeId: 'p', client: 'a', at: ago(0) })).toEqual({ duplicate: true });
    expect(await s.addReport({ placeId: 'p', client: 'b', at: ago(0) })).toEqual({ duplicate: false });
    expect(await s.listReports(ago(1), 'p')).toHaveLength(2);
  });

  it('link: trùng videoId → duplicate; duyệt đổi trạng thái', async () => {
    const s = new FileCommunityStore(dir);
    const base = { url: 'https://www.tiktok.com/@a/video/7300000000000000009', videoId: '7300000000000000009', metaOk: false, status: 'pending' as const, createdAt: ago(0) };
    const a = await s.addLink(base);
    expect(a.duplicate).toBe(false);
    const b = await s.addLink({ ...base, url: 'https://www.tiktok.com/@b/video/7300000000000000009' });
    expect(b).toEqual({ link: a.link, duplicate: true });
    expect((await s.listLinks('pending')).map((l) => l.id)).toEqual([a.link.id]);
    const r = await s.reviewLink(a.link.id, 'approved', 'dl-ga-da-lat');
    expect(r).toMatchObject({ status: 'approved', placeId: 'dl-ga-da-lat' });
    expect(await s.listLinks('pending')).toEqual([]);
    expect(await s.reviewLink('khong-co', 'rejected')).toBeNull();
  });

  it('file hỏng → đọc như rỗng, không ném', async () => {
    const d2 = await mkdtemp(path.join(os.tmpdir(), 'trip-community-bad-'));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(d2, 'events.json'), '{hỏng', 'utf8');
    expect(await new FileCommunityStore(d2).listEvents(ago(10))).toEqual([]);
    await rm(d2, { recursive: true, force: true });
  });
});
