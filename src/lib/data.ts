import type { Place } from '@/lib/types';
import daLat from '../../data/places/da-lat.json';

/**
 * Dữ liệu địa điểm theo thành phố. Import JSON tĩnh (bundle vào build) để chạy được
 * trên Vercel/serverless, không phụ thuộc ổ đĩa lúc chạy.
 * Thêm thành phố mới: tạo data/places/<city>.json rồi thêm 1 dòng import + 1 khoá ở đây.
 */
const PLACES_BY_CITY: Record<string, Place[]> = {
  'da-lat': daLat as Place[],
};

/** Danh sách Place của thành phố; thành phố chưa có file → mảng rỗng. */
export function loadPlaces(city: string): Place[] {
  return Object.prototype.hasOwnProperty.call(PLACES_BY_CITY, city) ? PLACES_BY_CITY[city] : [];
}

/** Các thành phố đã có dữ liệu địa điểm. */
export function citiesWithData(): string[] {
  return Object.keys(PLACES_BY_CITY).filter((c) => PLACES_BY_CITY[c].length > 0);
}

/** Map id → Place. */
export function placesById(places: Place[]): Record<string, Place> {
  const out: Record<string, Place> = {};
  for (const p of places) out[p.id] = p;
  return out;
}
