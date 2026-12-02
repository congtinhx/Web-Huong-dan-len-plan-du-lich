import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Category, Place, PlacePhoto } from '@/lib/types';
import { citiesWithData, loadPlaces } from '@/lib/data';
import {
  creditLinks,
  creditText,
  dishAllowed,
  googlePhotosEnabled,
  isAllowedLicense,
  loadPhotos,
  parsePhotoFile,
  photoFor,
  photoLabel,
  unsplashCreditUrl,
  validatePhoto,
} from '@/lib/photos';
import photoFile from '../../data/place-photos.json';

afterEach(() => vi.unstubAllEnvs());

function place(id: string, category: Category): Place {
  return {
    id, name: id, city: 'da-lat', area: 'x', category, tags: [], lat: 11.9, lng: 108.4,
    priceLevel: 1, durationMin: 60, openingHours: [], description: '', needsVerification: false,
  };
}

function photo(over: Partial<PlacePhoto> = {}): PlacePhoto {
  return {
    placeId: 'p1', kind: 'place', real: true, src: '/places/p1.webp', width: 640, height: 427,
    source: 'commons', author: 'Nguyễn A', license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:X.jpg',
    fetchedAt: '2026-12-02T00:00:00.000Z', ...over,
  };
}

describe('isAllowedLicense', () => {
  it.each(['PD', 'Public domain', 'public domain', 'CC0', 'CC0 1.0', 'CC BY 2.0', 'CC BY 4.0', 'CC BY-SA 3.0',
    'CC BY-SA 4.0', 'CC BY-SA 3.0 IGO', 'Pexels License', 'Unsplash License'])('cho phép %s', (l) => {
    expect(isAllowedLicense(l)).toBe(true);
  });
  it.each(['CC BY-NC 4.0', 'CC BY-NC-SA 2.0', 'CC BY-ND 4.0', 'CC BY-NC-ND 3.0', 'GFDL', 'GFDL 1.2', 'Fair use',
    '', '   ', 'All rights reserved', 'CC BY', 'FAL'])('loại %j', (l) => {
    expect(isAllowedLicense(l)).toBe(false);
  });
});

describe('dishAllowed', () => {
  it('chỉ food | cafe | market', () => {
    const all: Category[] = ['food', 'cafe', 'sight', 'nature', 'market', 'nightlife', 'shopping', 'activity'];
    expect(all.filter(dishAllowed)).toEqual(['food', 'cafe', 'market']);
  });
});

describe('validatePhoto', () => {
  it('bản ghi đúng → không lỗi', () => {
    expect(validatePhoto(photo(), place('p1', 'sight'))).toEqual([]);
  });
  it('ảnh món cho điểm tham quan → lỗi; cho quán ăn → ok', () => {
    expect(validatePhoto(photo({ kind: 'dish', real: false }), place('p1', 'sight')).join()).toMatch(/dish/);
    expect(validatePhoto(photo({ kind: 'dish', real: false }), place('p1', 'food'))).toEqual([]);
    expect(validatePhoto(photo({ kind: 'dish', real: false }), place('p1', 'market'))).toEqual([]);
  });
  it('license NC → lỗi', () => {
    expect(validatePhoto(photo({ license: 'CC BY-NC 4.0' }), place('p1', 'sight')).join()).toMatch(/giấy phép/);
  });
  it('src phải là /places/ (trừ Unsplash)', () => {
    expect(validatePhoto(photo({ src: 'https://upload.wikimedia.org/x.jpg' }), place('p1', 'sight')).join()).toMatch(/\/places\//);
  });
  it('Unsplash: hotlink images.unsplash.com + downloadLocation', () => {
    const u = photo({ source: 'unsplash', license: 'Unsplash License', src: 'https://images.unsplash.com/photo-1?w=640',
      downloadLocation: 'https://api.unsplash.com/photos/1/download', real: false, kind: 'dish' });
    expect(validatePhoto(u, place('p1', 'cafe'))).toEqual([]);
    expect(validatePhoto({ ...u, src: '/places/p1.webp' }, place('p1', 'cafe')).length).toBeGreaterThan(0);
    expect(validatePhoto({ ...u, downloadLocation: undefined }, place('p1', 'cafe')).join()).toMatch(/downloadLocation/);
  });
  it('thiếu author/sourceUrl, sai kích thước, sai placeId, không có địa điểm → lỗi', () => {
    const p = place('p1', 'sight');
    expect(validatePhoto(photo({ author: ' ' }), p).join()).toMatch(/author/);
    expect(validatePhoto(photo({ sourceUrl: '' }), p).join()).toMatch(/sourceUrl/);
    expect(validatePhoto(photo({ width: 0 }), p).join()).toMatch(/width/);
    expect(validatePhoto(photo({ placeId: 'khac' }), p).join()).toMatch(/placeId/);
    expect(validatePhoto(photo(), undefined).join()).toMatch(/không tìm thấy/);
    expect(validatePhoto(null, p)).toEqual(['bản ghi không phải object']);
  });
});

describe('parsePhotoFile', () => {
  it('lọc bản ghi sai, key phải trùng placeId, version phải là 1', () => {
    const places = { p1: place('p1', 'sight'), p2: place('p2', 'sight'), p3: place('p3', 'food') };
    const file = {
      version: 1,
      photos: {
        p1: photo(),
        p2: photo({ placeId: 'p2', kind: 'dish' }), // dish cho sight → bỏ
        p3: photo({ placeId: 'p1' }), // key ≠ placeId → bỏ
        ghost: photo({ placeId: 'ghost' }), // không có địa điểm → bỏ
      },
    };
    expect(Object.keys(parsePhotoFile(file, places))).toEqual(['p1']);
    expect(parsePhotoFile({ ...file, version: 2 }, places)).toEqual({});
    expect(parsePhotoFile(null, places)).toEqual({});
  });
});

describe('photoFor — thứ tự ưu tiên', () => {
  const food = place('p1', 'food');
  const real = photo({ real: true });
  const illus = photo({ real: false, kind: 'dish' });

  it('ảnh real:true thắng cả Google', () => {
    const r = photoFor(food, { googleEnabled: true, photos: { p1: real } });
    expect(r.photo).toBe(real);
    expect(r.useGoogle).toBe(false);
  });
  it('không có ảnh thật + Google bật → Google trước, ảnh minh họa làm dự phòng', () => {
    const r = photoFor(food, { googleEnabled: true, photos: { p1: illus } });
    expect(r.useGoogle).toBe(true);
    expect(r.photo).toBe(illus);
  });
  it('Google tắt → ảnh minh họa', () => {
    const r = photoFor(food, { googleEnabled: false, photos: { p1: illus } });
    expect(r.useGoogle).toBe(false);
    expect(r.photo).toBe(illus);
  });
  it('không có gì → khung emoji theo category', () => {
    const r = photoFor(food, { photos: {} });
    expect(r.photo).toBeUndefined();
    expect(r.useGoogle).toBe(false);
    expect(r.fallback.emoji).toBe('🍜');
    expect(r.fallback.category).toBe('food');
    expect(photoFor(place('x', 'nature'), { photos: {} }).fallback.emoji).toBe('🌲');
  });
  it('không truyền photos → dùng loadPhotos()', () => {
    const p = loadPlaces('da-lat')[0];
    expect(photoFor(p).photo).toBe(loadPhotos()[p.id]);
  });
});

describe('googlePhotosEnabled', () => {
  it('cần cả GOOGLE_PLACES_KEY và PLACE_PHOTOS_GOOGLE=1', () => {
    vi.stubEnv('GOOGLE_PLACES_KEY', 'k');
    vi.stubEnv('PLACE_PHOTOS_GOOGLE', '');
    expect(googlePhotosEnabled()).toBe(false);
    vi.stubEnv('PLACE_PHOTOS_GOOGLE', '1');
    expect(googlePhotosEnabled()).toBe(true);
    vi.stubEnv('GOOGLE_PLACES_KEY', '');
    expect(googlePhotosEnabled()).toBe(false);
  });
});

describe('credit & nhãn', () => {
  it('creditText theo nguồn', () => {
    expect(creditText(photo())).toBe('Ảnh: Nguyễn A · CC BY-SA 4.0 · Wikimedia Commons');
    expect(creditText(photo({ modified: true }))).toBe('Ảnh: Nguyễn A · CC BY-SA 4.0 · Wikimedia Commons · đã chỉnh sửa');
    expect(creditText(photo({ source: 'pexels', license: 'Pexels License', author: 'B' }))).toBe('Ảnh: B · Pexels License · Pexels');
    expect(creditText(photo({ source: 'unsplash', license: 'Unsplash License', author: 'C' }))).toBe('Ảnh: C · Unsplash License · Unsplash');
  });
  it('photoLabel', () => {
    expect(photoLabel(photo({ kind: 'dish', real: false }))).toBe('Ảnh minh họa món');
    expect(photoLabel(photo({ kind: 'place', real: false }))).toBe('Ảnh minh họa');
    expect(photoLabel(photo({ real: true }))).toBe('');
  });
  it('unsplashCreditUrl thêm utm, giữ query cũ', () => {
    const u = new URL(unsplashCreditUrl('https://unsplash.com/@abc?foo=1'));
    expect(u.searchParams.get('utm_source')).toBe('trip_planner_vn');
    expect(u.searchParams.get('utm_medium')).toBe('referral');
    expect(u.searchParams.get('foo')).toBe('1');
    expect(unsplashCreditUrl('khong-phai-url')).toBe('khong-phai-url');
  });
  it('creditLinks: chỉ Unsplash gắn utm', () => {
    const u = photo({ source: 'unsplash', authorUrl: 'https://unsplash.com/@abc', sourceUrl: 'https://unsplash.com/photos/1' });
    expect(creditLinks(u).authorUrl).toContain('utm_medium=referral');
    expect(creditLinks(u).sourceUrl).toContain('utm_source=trip_planner_vn');
    expect(creditLinks(photo()).sourceUrl).toBe('https://commons.wikimedia.org/wiki/File:X.jpg');
  });
});

describe('data/place-photos.json hiện tại', () => {
  const placesById: Record<string, Place> = {};
  for (const c of citiesWithData()) for (const p of loadPlaces(c)) placesById[p.id] = p;
  const raw = photoFile as { version: number; photos: Record<string, unknown> };

  it('đúng khung { version: 1, photos }', () => {
    expect(raw.version).toBe(1);
    expect(typeof raw.photos).toBe('object');
  });
  it('mọi bản ghi hợp lệ với dữ liệu places (không bị loadPhotos lọc bỏ)', () => {
    const bad: Record<string, string[]> = {};
    for (const [key, p] of Object.entries(raw.photos)) {
      const errs = validatePhoto(p, placesById[key]);
      if ((p as PlacePhoto)?.placeId !== key) errs.push('key khác placeId');
      if (errs.length) bad[key] = errs;
    }
    expect(bad).toEqual({});
    expect(Object.keys(loadPhotos()).length).toBe(Object.keys(raw.photos).length);
  });
  it('ảnh tự host tồn tại trong public/', () => {
    const missing = Object.values(loadPhotos())
      .filter((p) => p.src.startsWith('/places/'))
      .filter((p) => !existsSync(path.join(process.cwd(), 'public', p.src)))
      .map((p) => p.src);
    expect(missing).toEqual([]);
  });
});
