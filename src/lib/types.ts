export type Category = 'food'|'cafe'|'sight'|'nature'|'market'|'nightlife'|'shopping'|'activity';
export type MealSlot = 'breakfast'|'lunch'|'dinner';
export interface OpeningPeriod { day: number /*0=CN..6*/; open: string /*"07:00"*/; close: string /*"22:00", "24:00" ok; close<open = qua đêm*/ }
export interface Place {
  id: string;             // slug, vd "dl-cho-dem"
  name: string; city: string /*"da-lat"*/; area: string /*khu vực*/;
  category: Category; meals?: MealSlot[]; tags: string[];
  lat: number; lng: number;
  priceLevel: 0|1|2|3;    // 0 free,1 <50k,2 50-150k,3 >150k VND/người
  avgCostVnd?: number; durationMin: number; // thời gian lưu lại
  openingHours: OpeningPeriod[]; // rỗng = mở 24/7
  rating?: number; editorPick?: boolean; hotUntil?: string /*ISO*/;
  googlePlaceId?: string; businessStatus?: 'OPERATIONAL'|'CLOSED_TEMPORARILY'|'CLOSED_PERMANENTLY';
  description: string; needsVerification: boolean; verifiedAt?: string;
  bestTime?: 'sunrise'|'morning'|'afternoon'|'sunset'|'evening'; // khung giờ đẹp nhất (tùy chọn)
  sameAs?: string[];      // (tùy chọn) id các điểm cùng một địa điểm thực tế (vd khu ẩm thực chợ đêm ≡ chợ đêm) → không xếp cả hai trong 1 chuyến
}
export interface TripRequest { city: string; days: number; startDate?: string /*YYYY-MM-DD*/; people: number; budget: 'low'|'mid'|'high'; interests: string[]; hotel?: {lat:number;lng:number;name:string}; pace?: 'relaxed'|'normal'|'packed'; lockedIds?: string[]; excludedIds?: string[]; arriveTime?: string /*"HH:MM" ngày đầu*/; departTime?: string /*"HH:MM" ngày cuối*/; }
export interface PlanItem { placeId: string; start: string /*"HH:MM"*/; end: string; travelMinFromPrev: number; meal?: MealSlot; note?: string; }
export interface FreeSlot { start: string /*"HH:MM"*/; end: string; minutes: number; label: string /*"Nghỉ/tự do"*/; suggestionIds?: string[] /*quán cafe/ăn vặt gần đó (không bắt buộc đi)*/; }
export interface DayPlan { day: number; date?: string; area: string; items: PlanItem[]; totalTravelMin: number; freeSlots?: FreeSlot[] /*tùy chọn: khoảng Nghỉ/tự do*/; }
export interface Plan { id?: string; request: TripRequest; days: DayPlan[]; createdAt: string; warnings: string[]; status?: 'ok'|'partial'|'failed'; errors?: { code: string; message: string }[]; }

/** Nguồn ảnh địa điểm lưu trong data/place-photos.json (Google Places KHÔNG nằm ở đây — không được lưu). */
export type PhotoSource = 'commons' | 'pexels' | 'unsplash' | 'override';
export interface PlacePhoto {
  placeId: string;
  kind: 'place' | 'dish';      // ảnh địa điểm hay ảnh món
  real: boolean;               // true = đúng địa điểm/quán này; false = ảnh minh họa
  src: string;                 // "/places/<id>.webp" (tự host) hoặc URL https (chỉ Unsplash)
  width: number; height: number;
  source: PhotoSource;
  author: string; authorUrl?: string;
  license: string; licenseUrl?: string;   // vd "CC BY-SA 4.0", "Pexels License", "Unsplash License"
  sourceUrl: string;           // trang gốc của ảnh
  caption?: string;            // vd "Bánh căn"
  modified?: boolean;          // đã resize/chuyển định dạng
  fetchedAt: string;           // ISO
  downloadLocation?: string;   // Unsplash: phải gọi khi ảnh được hiển thị
}
