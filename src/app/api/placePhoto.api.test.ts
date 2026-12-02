import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '@/lib/types';
import { _resetPlacePhotoUsage } from '@/lib/api/placePhoto';
import { GET } from './place-photo/[id]/route';

const KEY = 'AIzaTESTKEY_should_never_leak_123';
const GID = 'ChIJ_fake-Google_ID1';
const PHOTO_NAME = `places/${GID}/photos/AXCi2Q_ref-123`;

// Thêm 1 place giả có googlePlaceId (dữ liệu thật hiện chưa có googlePlaceId nào).
vi.mock('@/lib/trend/client', async (orig) => {
  const mod = await orig<typeof import('@/lib/trend/client')>();
  const fake = { ...mod.findPlace('dl-ho-xuan-huong')!, id: 'test-google-place', googlePlaceId: 'ChIJ_fake-Google_ID1' } as Place;
  return { ...mod, findPlace: (id: unknown) => (id === fake.id ? fake : mod.findPlace(id)) };
});

let ip = 0;
function call(id: string) {
  const req = new Request(`http://localhost/api/place-photo/${encodeURIComponent(id)}`, {
    headers: { 'x-forwarded-for': `10.9.0.${++ip}` },
  });
  return GET(req, { params: Promise.resolve({ id }) });
}

const details = {
  photos: [
    {
      name: PHOTO_NAME,
      widthPx: 4032,
      heightPx: 3024,
      authorAttributions: [
        { displayName: 'Nguyễn A', uri: 'https://maps.google.com/maps/contrib/1', photoUri: 'https://lh3/x' },
        { displayName: '', uri: 'https://x' },
      ],
    },
    { name: `places/${GID}/photos/second` },
  ],
};
const PHOTO_URI = 'https://lh3.googleusercontent.com/places/abc=s640';

function okFetch() {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith('/media?maxWidthPx=640&skipHttpRedirect=true')) return Response.json({ name: PHOTO_NAME, photoUri: PHOTO_URI });
    return Response.json(details);
  });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUST_PROXY', '1');
  vi.stubEnv('GOOGLE_PLACES_KEY', KEY);
  vi.stubEnv('PLACE_PHOTOS_GOOGLE', '1');
  vi.stubEnv('PLACE_PHOTOS_DAILY_CAP', '');
  _resetPlacePhotoUsage();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('GET /api/place-photo/[id]', () => {
  it('tắt (thiếu key hoặc cờ ≠ 1) → 404, không gọi Google', async () => {
    const f = okFetch();
    vi.stubGlobal('fetch', f);
    vi.stubEnv('PLACE_PHOTOS_GOOGLE', '');
    let res = await call('test-google-place');
    expect(res.status).toBe(404);
    expect(await res.json()).toHaveProperty('error');
    vi.stubEnv('PLACE_PHOTOS_GOOGLE', '1');
    vi.stubEnv('GOOGLE_PLACES_KEY', '');
    res = await call('test-google-place');
    expect(res.status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });

  it('id không tồn tại / sai định dạng / place không có googlePlaceId → 404', async () => {
    const f = okFetch();
    vi.stubGlobal('fetch', f);
    for (const id of ['khong-co-dau', '../../etc/passwd', '..%2F..', 'A B', 'x'.repeat(200), 'dl-ho-xuan-huong']) {
      const res = await call(id);
      expect(res.status, id).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBeTruthy();
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('bật → JSON đúng shape, đúng URL + field mask, key chỉ ở header, không lộ trong response', async () => {
    const f = okFetch();
    vi.stubGlobal('fetch', f);
    const res = await call('test-google-place');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=0, no-store');
    const text = await res.text();
    expect(text).not.toContain(KEY);
    expect(JSON.parse(text)).toEqual({
      photoUri: PHOTO_URI,
      width: 640,
      height: 480,
      attributions: [{ displayName: 'Nguyễn A', uri: 'https://maps.google.com/maps/contrib/1' }],
    });

    expect(f).toHaveBeenCalledTimes(2);
    const [u1, init1] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(u1).toBe(`https://places.googleapis.com/v1/places/${GID}`);
    const h1 = init1.headers as Record<string, string>;
    expect(h1['X-Goog-FieldMask']).toBe('photos');
    expect(h1['X-Goog-Api-Key']).toBe(KEY);
    const [u2, init2] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(u2).toBe(`https://places.googleapis.com/v1/${PHOTO_NAME}/media?maxWidthPx=640&skipHttpRedirect=true`);
    expect((init2.headers as Record<string, string>)['X-Goog-Api-Key']).toBe(KEY);
    expect(u1 + u2).not.toContain(KEY);
  });

  it('không cache: gọi lại → lại gọi Details + media', async () => {
    const f = okFetch();
    vi.stubGlobal('fetch', f);
    await call('test-google-place');
    await call('test-google-place');
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('vượt PLACE_PHOTOS_DAILY_CAP → 429 và không gọi thêm Google', async () => {
    vi.stubEnv('PLACE_PHOTOS_DAILY_CAP', '2');
    const f = okFetch();
    vi.stubGlobal('fetch', f);
    expect((await call('test-google-place')).status).toBe(200);
    expect((await call('test-google-place')).status).toBe(200);
    const res = await call('test-google-place');
    expect(res.status).toBe(429);
    expect(await res.json()).toHaveProperty('error');
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('rate limit theo client → 429', async () => {
    vi.stubGlobal('fetch', okFetch());
    vi.stubEnv('PLACE_PHOTOS_GOOGLE', ''); // không tốn lượt Google
    const req = () =>
      GET(new Request('http://localhost/api/place-photo/x', { headers: { 'x-forwarded-for': '10.250.1.1' } }), {
        params: Promise.resolve({ id: 'dl-ho-xuan-huong' }),
      });
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) codes.push((await req()).status);
    expect(codes.slice(0, 60).every((c) => c === 404)).toBe(true);
    expect(codes[60]).toBe(429);
  });

  it('upstream lỗi (HTTP 5xx, 403, mạng, photoUri sai) → 502, không lộ key trong response/log', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cases: Array<ReturnType<typeof vi.fn>> = [
      vi.fn(async () => new Response('boom', { status: 500 })),
      vi.fn(async () => new Response(`bad key ${KEY}`, { status: 403 })),
      vi.fn(async () => {
        throw new Error(`fetch failed for key=${KEY}`);
      }),
      vi.fn(async (url: string) =>
        String(url).includes('/media') ? Response.json({ photoUri: 'http://insecure/x' }) : Response.json(details),
      ),
      vi.fn(async (url: string) =>
        String(url).includes('/media') ? new Response('x', { status: 503 }) : Response.json(details),
      ),
    ];
    for (const f of cases) {
      vi.stubGlobal('fetch', f);
      const res = await call('test-google-place');
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(text).not.toContain(KEY);
      expect(JSON.parse(text)).toHaveProperty('error');
    }
    for (const c of err.mock.calls) expect(c.join(' ')).not.toContain(KEY);
  });

  it('Google không có ảnh → 404', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
    expect((await call('test-google-place')).status).toBe(404);
  });
});
