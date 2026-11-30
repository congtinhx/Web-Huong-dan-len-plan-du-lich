/**
 * Tạo link Google Maps (Maps URLs chính thức, không cần key) — hàm thuần, dùng được cả server lẫn client.
 *
 * Chỉ đường: https://www.google.com/maps/dir/?api=1&origin=..&destination=..&waypoints=a|b|c&travelmode=..
 * Google Maps trên trình duyệt điện thoại chỉ nhận tối đa 3 waypoints (desktop 9) và lặng lẽ cắt bớt phần dư,
 * nên một ngày có hơn 3 điểm trung gian được chia thành nhiều chặng: mỗi link tối đa 3 waypoints,
 * điểm cuối chặng trước là điểm đầu chặng sau.
 */

export interface MapPoint {
  lat: number;
  lng: number;
  name?: string;
  googlePlaceId?: string;
}

export type TravelMode = 'driving' | 'walking' | 'bicycling' | 'two-wheeler' | 'transit';

/** Số waypoint tối đa mỗi link (giới hạn của Google Maps trên trình duyệt điện thoại). */
export const MAX_MOBILE_WAYPOINTS = 3;

export const SPLIT_NOTE =
  'Google Maps trên trình duyệt điện thoại chỉ nhận tối đa 3 điểm dừng mỗi link và tự cắt bớt phần còn lại, nên lộ trình được chia thành nhiều chặng.';

export interface DirectionsLeg {
  /** 1-based. */
  index: number;
  total: number;
  /** "Chặng 1" … (rỗng nếu chỉ có một link). */
  label: string;
  url: string;
  /** Chỉ số điểm (trong mảng đầu vào) bắt đầu/kết thúc chặng, tính cả hai đầu. */
  from: number;
  to: number;
  waypointCount: number;
  /** true nếu chặng này kết thúc ở điểm quay về (khách sạn) — xem opts.returnTo của dayDirections. */
  returnsHome: boolean;
}

const coord = (p: MapPoint) => `${round(p.lat)},${round(p.lng)}`;
const round = (n: number) => Number(n.toFixed(6)).toString();
const valid = (p: MapPoint | null | undefined): p is MapPoint =>
  !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

/** Link tìm một địa điểm (ưu tiên place_id nếu có, không thì theo toạ độ). */
export function placeSearchUrl(p: MapPoint): string {
  const q = new URLSearchParams({ api: '1' });
  if (p.googlePlaceId) {
    q.set('query', p.name?.trim() || coord(p));
    q.set('query_place_id', p.googlePlaceId);
  } else {
    q.set('query', coord(p));
  }
  return `https://www.google.com/maps/search/?${q.toString()}`;
}

/** Một link chỉ đường từ points[0] tới points[n-1], các điểm giữa là waypoints (không tự giới hạn). */
export function directionsUrl(points: MapPoint[], travelMode: TravelMode = 'two-wheeler'): string {
  if (points.length < 2) throw new Error('Cần ít nhất 2 điểm để chỉ đường.');
  const origin = points[0];
  const dest = points[points.length - 1];
  const mid = points.slice(1, -1);
  const q = new URLSearchParams({ api: '1', origin: coord(origin), destination: coord(dest) });
  if (mid.length) q.set('waypoints', mid.map(coord).join('|'));
  q.set('travelmode', travelMode);
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/**
 * Chia lộ trình một ngày thành các chặng, mỗi chặng tối đa `maxWaypoints` điểm trung gian.
 * - < 2 điểm hợp lệ → [] (không có gì để chỉ đường).
 * - ≤ maxWaypoints+2 điểm → 1 link, label rỗng.
 * - Nhiều hơn → nhiều link "Chặng k"; điểm cuối chặng k là điểm đầu chặng k+1.
 * Điểm có toạ độ không hợp lệ bị bỏ qua.
 *
 * `returnTo` (vd khách sạn): thêm chặng quay về cuối ngày — nối vào sau điểm cuối, rồi chia chặng như thường
 * (vẫn ≤ maxWaypoints mỗi link). Bỏ qua nếu returnTo không hợp lệ, trùng toạ độ điểm cuối, hoặc trước đó
 * chưa có điểm nào khác returnTo. Khi đó `from`/`to` của điểm quay về = input.length (chỉ số ảo sau mảng gốc).
 */
export function dayDirections(
  input: MapPoint[],
  opts: { travelMode?: TravelMode; maxWaypoints?: number; returnTo?: MapPoint } = {},
): DirectionsLeg[] {
  const maxW = Math.max(0, Math.floor(opts.maxWaypoints ?? MAX_MOBILE_WAYPOINTS));
  const idx: (readonly [MapPoint, number])[] = input.map((p, i) => [p, i] as const).filter(([p]) => valid(p));
  const back = opts.returnTo;
  let hasReturn = false;
  if (valid(back) && idx.length > 0) {
    const last = idx[idx.length - 1][0];
    const someoneElse = idx.some(([p]) => coord(p) !== coord(back));
    if (coord(last) !== coord(back) && someoneElse) {
      idx.push([back, input.length] as const);
      hasReturn = true;
    }
  }
  if (idx.length < 2) return [];
  const step = maxW + 1; // số đoạn nối trong một chặng
  const ranges: [number, number][] = [];
  for (let s = 0; s < idx.length - 1; s += step) ranges.push([s, Math.min(s + step, idx.length - 1)]);
  const total = ranges.length;
  return ranges.map(([s, e], k) => {
    const pts = idx.slice(s, e + 1).map(([p]) => p);
    return {
      index: k + 1,
      total,
      label: total > 1 ? `Chặng ${k + 1}` : '',
      url: directionsUrl(pts, opts.travelMode),
      from: idx[s][1],
      to: idx[e][1],
      waypointCount: pts.length - 2,
      returnsHome: hasReturn && e === idx.length - 1,
    };
  });
}
