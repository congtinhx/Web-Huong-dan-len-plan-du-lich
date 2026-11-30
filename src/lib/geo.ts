import citiesData from '../../data/cities.json';

export interface LatLng { lat: number; lng: number }

/** Một bậc tốc độ: áp dụng cho phần quãng đường chim bay (km) tới `upToKm`. kmh là tốc độ quy theo đường chim bay. */
export interface SpeedTier { upToKm: number; kmh: number }

export interface CityConfig {
  id: string;
  name: string;
  center: LatLng;
  /** Tốc độ xe máy trên đường thật trong nội đô (km/h). */
  speedKmh: number;
  /** Hệ số đường vòng nội đô (đường thật / chim bay). */
  detourFactor: number;
  /** (tùy chọn) Bậc tốc độ riêng; không có thì suy ra từ speedKmh/detourFactor (xem speedTiersFor). */
  speedTiers?: SpeedTier[];
}

export const CITIES: CityConfig[] = citiesData as CityConfig[];

/** Phút "đỗ xe/tìm chỗ" cộng thêm mỗi chặng. */
export const PARKING_MIN = 5;
/** Dưới ngưỡng này (km) coi như cùng một điểm, không tốn thời gian di chuyển. */
export const SAME_PLACE_KM = 0.05;
/** Chặng ngoại ô/đèo: từ ngưỡng này (km chim bay) cộng thêm thời gian dốc/đèo/dừng nghỉ. */
export const LONG_LEG_KM = 6;
export const LONG_LEG_EXTRA_MIN = 3;

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Khoảng cách đường chim bay (km) giữa 2 tọa độ WGS84. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

type SpeedCfg = Pick<CityConfig, 'speedKmh' | 'detourFactor'> & Partial<Pick<CityConfig, 'speedTiers'>>;

/**
 * Bậc tốc độ (theo km chim bay, kiểu "bậc thang thuế": mỗi phần quãng đường đi với tốc độ của bậc đó).
 * Mặc định suy ra từ cấu hình nội đô v = speedKmh/detourFactor (Đà Lạt: 22/1.4 ≈ 15.7 km/h chim bay):
 *  - 0–2 km   : v        (nội ô: dốc, một chiều, đèn, tìm đường)
 *  - 2–6 km   : 1.4·v    (đường vành đai/ra ven đô, ≈22 km/h chim bay ≈ 28–30 km/h đường thật)
 *  - > 6 km   : 2·v      (QL20/QL27C/ĐT723, đường ít vòng, ≈31 km/h chim bay ≈ 35–40 km/h đường thật)
 */
export function speedTiersFor(city: SpeedCfg): SpeedTier[] {
  if (city.speedTiers && city.speedTiers.length > 0) return city.speedTiers;
  const v = city.speedKmh / city.detourFactor;
  return [
    { upToKm: 2, kmh: v },
    { upToKm: LONG_LEG_KM, kmh: v * 1.4 },
    { upToKm: Infinity, kmh: v * 2 },
  ];
}

/**
 * Thời gian di chuyển ước tính (phút, xe máy):
 * round(Σ phần quãng đường theo bậc / tốc độ bậc × 60) + 5' đỗ xe (+3' nếu chặng ≥ 6 km chim bay: đèo/dốc/dừng).
 * Cùng điểm (< 0.05 km) → 0. Hàm không giảm theo khoảng cách.
 * Mốc Đà Lạt (trung tâm →): Hồ Xuân Hương ~9', Datanla ~19', Trúc Lâm ~20', Langbiang ~35', Cầu Đất ~44–46'.
 */
export function travelMinutes(a: LatLng, b: LatLng, city: SpeedCfg): number {
  const km = haversineKm(a, b);
  if (km < SAME_PLACE_KM) return 0;
  let rest = km;
  let from = 0;
  let hours = 0;
  for (const t of speedTiersFor(city)) {
    const seg = Math.min(rest, t.upToKm - from);
    if (seg <= 0) {
      from = t.upToKm;
      continue;
    }
    hours += seg / t.kmh;
    rest -= seg;
    from = t.upToKm;
    if (rest <= 0) break;
  }
  return Math.round(hours * 60) + PARKING_MIN + (km >= LONG_LEG_KM ? LONG_LEG_EXTRA_MIN : 0);
}

export function getCity(id: string): CityConfig | undefined {
  return CITIES.find((c) => c.id === id);
}
