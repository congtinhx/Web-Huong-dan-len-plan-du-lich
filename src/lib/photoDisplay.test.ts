import { describe, expect, it } from 'vitest';
import type { Category, Place, PlacePhoto } from '@/lib/types';
import {
  creditText,
  displayFromFile,
  displayFromGoogle,
  isUnsplashDownloadUrl,
  parseGooglePhoto,
  photoAlt,
  pickPhoto,
  resolveDisplay,
  safeHttpsUrl,
  type GooglePhoto,
} from '@/lib/photoDisplay';
import { photoFor } from '@/lib/photos';

function place(id: string, category: Category, name = `Tên ${id}`): Place {
  return {
    id, name, city: 'da-lat', area: 'x', category, tags: [], lat: 11.9, lng: 108.4,
    priceLevel: 1, durationMin: 60, openingHours: [], description: '', needsVerification: false,
  };
}

function photo(over: Partial<PlacePhoto> = {}): PlacePhoto {
  return {
    placeId: 'p1', kind: 'place', real: true, src: '/places/p1.webp', width: 640, height: 427,
    source: 'commons', author: 'Nguyễn A', authorUrl: 'https://commons.wikimedia.org/wiki/User:A', license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg',
    fetchedAt: '2026-12-02T00:00:00.000Z', ...over,
  };
}

const unsplash = (over: Partial<PlacePhoto> = {}) =>
  photo({
    kind: 'dish', real: false, caption: 'Bánh căn', source: 'unsplash', src: 'https://images.unsplash.com/photo-1?w=1080',
    author: 'Jane', authorUrl: 'https://unsplash.com/@jane', license: 'Unsplash License', licenseUrl: 'https://unsplash.com/license',
    sourceUrl: 'https://unsplash.com/photos/abc', downloadLocation: 'https://api.unsplash.com/photos/abc/download?ixid=1', ...over,
  });

const google: GooglePhoto = {
  photoUri: 'https://lh3.googleusercontent.com/p/abc=w1600',
  width: 1600, height: 1067,
  attributions: [{ displayName: 'Trần B', uri: 'https://maps.google.com/maps/contrib/1' }],
};

describe('pickPhoto (= photoFor với map truyền vào)', () => {
  it('khớp photoFor', () => {
    const pl = place('p1', 'sight');
    const photos = { p1: photo() };
    expect(pickPhoto(pl, photos, true)).toEqual(photoFor(pl, { photos, googleEnabled: true }));
    expect(pickPhoto(pl, {}, false)).toEqual(photoFor(pl, { photos: {} }));
  });
});

describe('displayFromFile', () => {
  it('ảnh Commons thật: local, không nhãn, credit đủ 3 link, alt = tên địa điểm', () => {
    const d = displayFromFile(photo(), place('p1', 'sight', 'Hồ Xuân Hương'));
    expect(d.local).toBe(true);
    expect(d.label).toBe('');
    expect(d.alt).toBe('Hồ Xuân Hương');
    expect(d.trackUnsplash).toBe(false);
    expect(d.credit).toBe('Ảnh: Nguyễn A · CC BY-SA 4.0 · Wikimedia Commons');
    expect(d.creditParts).toEqual([
      { text: 'Nguyễn A', href: 'https://commons.wikimedia.org/wiki/User:A' },
      { text: 'CC BY-SA 4.0', href: 'https://creativecommons.org/licenses/by-sa/4.0' },
      { text: 'Wikimedia Commons', href: 'https://commons.wikimedia.org/wiki/File:X.jpg' },
    ]);
  });

  it('các đoạn credit nối lại đúng bằng creditText (kể cả "đã chỉnh sửa")', () => {
    for (const p of [photo(), photo({ modified: true }), unsplash(), photo({ source: 'pexels', license: 'Pexels License', authorUrl: undefined })]) {
      const d = displayFromFile(p, place('p1', 'food'));
      expect(`Ảnh: ${d.creditParts.map((x) => x.text).join(' · ')}`).toBe(creditText(p));
    }
  });

  it('ảnh món Unsplash: remote, nhãn "Ảnh minh họa món", alt = caption, link có utm, cần báo download', () => {
    const d = displayFromFile(unsplash(), place('p1', 'food', 'Quán X'));
    expect(d.local).toBe(false);
    expect(d.label).toBe('Ảnh minh họa món');
    expect(d.alt).toBe('Bánh căn');
    expect(d.trackUnsplash).toBe(true);
    expect(d.creditParts[0].href).toContain('utm_source=trip_planner_vn');
    expect(d.creditParts[2].href).toContain('utm_medium=referral');
  });

  it('ảnh địa điểm minh họa: nhãn "Ảnh minh họa"; ảnh món không caption → alt tên địa điểm', () => {
    expect(displayFromFile(photo({ real: false }), place('p1', 'sight')).label).toBe('Ảnh minh họa');
    expect(photoAlt(photo({ kind: 'dish', real: false }), place('p1', 'food', 'Quán Y'))).toBe('Quán Y');
  });
});

describe('Google', () => {
  it('parseGooglePhoto: nhận JSON hợp lệ, bỏ attribution sai, uri "//" → https', () => {
    const g = parseGooglePhoto({
      photoUri: google.photoUri, width: 800, height: 600,
      attributions: [{ displayName: ' Trần B ', uri: '//maps.google.com/maps/contrib/1' }, { displayName: '' }, null, { displayName: 'C', uri: 'javascript:alert(1)' }],
    });
    expect(g).toEqual({
      photoUri: google.photoUri, width: 800, height: 600,
      attributions: [{ displayName: 'Trần B', uri: 'https://maps.google.com/maps/contrib/1' }, { displayName: 'C', uri: undefined }],
    });
  });

  it('parseGooglePhoto: sai dạng / không https → null; thiếu kích thước → mặc định', () => {
    expect(parseGooglePhoto(null)).toBeNull();
    expect(parseGooglePhoto({ error: 'x' })).toBeNull();
    expect(parseGooglePhoto({ photoUri: 'http://x/y.jpg' })).toBeNull();
    expect(parseGooglePhoto({ photoUri: 'https://x/y.jpg' })).toMatchObject({ width: 1600, height: 900, attributions: [] });
  });

  it('displayFromGoogle: credit "Ảnh: <displayName> · Google Maps", không nhãn', () => {
    const d = displayFromGoogle(google, place('p1', 'food', 'Quán Z'));
    expect(d.credit).toBe('Ảnh: Trần B · Google Maps');
    expect(d.creditParts[0]).toEqual({ text: 'Trần B', href: 'https://maps.google.com/maps/contrib/1' });
    expect(d.label).toBe('');
    expect(d.alt).toBe('Quán Z');
    expect(d.local).toBe(false);
    expect(displayFromGoogle({ ...google, attributions: [] }, place('p1', 'food')).credit).toBe('Ảnh: Google Maps');
  });
});

describe('resolveDisplay', () => {
  const pl = place('p1', 'food');

  it('không có ảnh, không Google → null (giữ ô emoji)', () => {
    expect(resolveDisplay(pickPhoto(pl, {}), pl, 'off')).toBeNull();
  });

  it('ảnh file; onError → null', () => {
    const c = pickPhoto(pl, { p1: photo() });
    expect(resolveDisplay(c, pl, 'off')?.src).toBe('/places/p1.webp');
    expect(resolveDisplay(c, pl, 'off', ['/places/p1.webp'])).toBeNull();
  });

  it('ảnh thật luôn thắng Google (không gọi Google)', () => {
    const c = pickPhoto(pl, { p1: photo() }, true);
    expect(c.useGoogle).toBe(false);
    expect(resolveDisplay(c, pl, google)?.src).toBe('/places/p1.webp');
  });

  it('Google bật: đang tải → null; có ảnh → Google; lỗi → ảnh minh họa dự phòng; không dự phòng → null', () => {
    const c = pickPhoto(pl, { p1: unsplash() }, true);
    expect(c.useGoogle).toBe(true);
    expect(resolveDisplay(c, pl, 'loading')).toBeNull();
    expect(resolveDisplay(c, pl, google)?.src).toBe(google.photoUri);
    expect(resolveDisplay(c, pl, 'error')?.src).toBe(unsplash().src);
    expect(resolveDisplay(c, pl, google, [google.photoUri])?.src).toBe(unsplash().src);
    const bare = pickPhoto(pl, {}, true);
    expect(resolveDisplay(bare, pl, 'error')).toBeNull();
    expect(resolveDisplay(bare, pl, google, [google.photoUri])).toBeNull();
  });
});

describe('safeHttpsUrl / isUnsplashDownloadUrl', () => {
  it('safeHttpsUrl', () => {
    expect(safeHttpsUrl('https://a.b/c')).toBe('https://a.b/c');
    expect(safeHttpsUrl('//a.b/c')).toBe('https://a.b/c');
    expect(safeHttpsUrl('http://a.b')).toBeUndefined();
    expect(safeHttpsUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpsUrl(1)).toBeUndefined();
  });

  it('chỉ https://api.unsplash.com', () => {
    expect(isUnsplashDownloadUrl('https://api.unsplash.com/photos/abc/download?ixid=1')).toBe(true);
    for (const u of [
      'http://api.unsplash.com/photos/abc/download',
      'https://api.unsplash.com.evil.com/x',
      'https://evil.com/?https://api.unsplash.com/',
      'https://user:pw@api.unsplash.com/x',
      'https://api.unsplash.com:8443/x',
      'https://images.unsplash.com/photo-1',
      'not a url',
      undefined,
    ])
      expect(isUnsplashDownloadUrl(u)).toBe(false);
  });
});
