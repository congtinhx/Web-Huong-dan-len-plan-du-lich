import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlacePhoto } from '@/lib/types';

// Bản ghi giả: KHÔNG ghi vào data/place-photos.json thật.
const fake: Record<string, PlacePhoto> = {
  'u-ok': {
    placeId: 'u-ok', kind: 'dish', real: false, src: 'https://images.unsplash.com/photo-1', width: 1080, height: 720,
    source: 'unsplash', author: 'Jane', license: 'Unsplash License', sourceUrl: 'https://unsplash.com/photos/abc',
    fetchedAt: '2026-12-02T00:00:00.000Z', downloadLocation: 'https://api.unsplash.com/photos/abc/download?ixid=1',
  },
  'u-evil': {
    placeId: 'u-evil', kind: 'dish', real: false, src: 'https://images.unsplash.com/photo-2', width: 1080, height: 720,
    source: 'unsplash', author: 'Jane', license: 'Unsplash License', sourceUrl: 'https://unsplash.com/photos/def',
    fetchedAt: '2026-12-02T00:00:00.000Z', downloadLocation: 'https://evil.example.com/steal',
  },
  'c-1': {
    placeId: 'c-1', kind: 'place', real: true, src: '/places/c-1.webp', width: 640, height: 427,
    source: 'commons', author: 'A', license: 'CC0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg',
    fetchedAt: '2026-12-02T00:00:00.000Z',
  },
};
vi.mock('@/lib/photos', () => ({ loadPhotos: () => fake }));

const { POST } = await import('./route');

let ip = 0;
const req = (body: unknown) =>
  new Request('http://localhost/api/photo-download', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.0.${++ip}` },
    body: JSON.stringify(body),
  });

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST /api/photo-download', () => {
  it('400 khi thiếu placeId', async () => {
    expect((await POST(req({}))).status).toBe(400);
    expect((await POST(req({ placeId: 5 }))).status).toBe(400);
  });

  it('404 khi placeId không có / không phải Unsplash / downloadLocation sai host — không gọi ra ngoài', async () => {
    vi.stubEnv('UNSPLASH_ACCESS_KEY', 'k');
    for (const placeId of ['khong-co', 'c-1', 'u-evil', '__proto__']) expect((await POST(req({ placeId }))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('chưa có key → 202 no-key, không gọi Unsplash', async () => {
    vi.stubEnv('UNSPLASH_ACCESS_KEY', '');
    const r = await POST(req({ placeId: 'u-ok' }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ tracked: false, reason: 'no-key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('có key → gọi đúng downloadLocation với Client-ID ở server', async () => {
    vi.stubEnv('UNSPLASH_ACCESS_KEY', 'secret-key');
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    const r = await POST(req({ placeId: 'u-ok' }));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ tracked: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.unsplash.com/photos/abc/download?ixid=1');
    expect(init.headers.Authorization).toBe('Client-ID secret-key');
  });

  it('Unsplash lỗi → 202 upstream-error (không lộ key)', async () => {
    vi.stubEnv('UNSPLASH_ACCESS_KEY', 'secret-key');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response('no', { status: 500 }));
    const r = await POST(req({ placeId: 'u-ok' }));
    const body = await r.json();
    expect(body).toEqual({ tracked: false, reason: 'upstream-error' });
    expect(JSON.stringify(body)).not.toContain('secret-key');
  });
});
