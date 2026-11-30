import { describe, expect, it } from 'vitest';
import { dayDirections, directionsUrl, MAX_MOBILE_WAYPOINTS, placeSearchUrl, type MapPoint } from './mapsLinks';

const pts = (n: number): MapPoint[] =>
  Array.from({ length: n }, (_, i) => ({ lat: 11.9 + i / 1000, lng: 108.4 + i / 1000, name: `Điểm ${i}` }));

function parse(url: string) {
  const u = new URL(url);
  const wp = u.searchParams.get('waypoints');
  return {
    host: u.host,
    path: u.pathname,
    api: u.searchParams.get('api'),
    origin: u.searchParams.get('origin'),
    destination: u.searchParams.get('destination'),
    waypoints: wp ? wp.split('|') : [],
    mode: u.searchParams.get('travelmode'),
  };
}
const r6 = (n: number) => Number(n.toFixed(6));
const c = (p: MapPoint) => `${r6(p.lat)},${r6(p.lng)}`;

describe('directionsUrl', () => {
  it('đúng định dạng Maps URLs (api=1, origin, destination, waypoints mã hoá |)', () => {
    const p = pts(4);
    const url = directionsUrl(p);
    expect(url.startsWith('https://www.google.com/maps/dir/?api=1&')).toBe(true);
    expect(url).toContain('%7C'); // dấu | được mã hoá
    expect(url).toContain('%2C'); // dấu phẩy được mã hoá
    const q = parse(url);
    expect(q.api).toBe('1');
    expect(q.origin).toBe(c(p[0]));
    expect(q.destination).toBe(c(p[3]));
    expect(q.waypoints).toEqual([c(p[1]), c(p[2])]);
    expect(q.mode).toBe('two-wheeler');
  });
  it('2 điểm → không có waypoints', () => {
    expect(parse(directionsUrl(pts(2))).waypoints).toEqual([]);
    expect(directionsUrl(pts(2))).not.toContain('waypoints');
  });
  it('travelmode tuỳ chọn; < 2 điểm ném lỗi', () => {
    expect(parse(directionsUrl(pts(2), 'driving')).mode).toBe('driving');
    expect(() => directionsUrl(pts(1))).toThrow();
  });
});

describe('dayDirections — chia chặng tối đa 3 waypoints', () => {
  it('0 hoặc 1 điểm → không có link', () => {
    expect(dayDirections([])).toEqual([]);
    expect(dayDirections(pts(1))).toEqual([]);
  });
  it('≤ 5 điểm (≤3 trung gian) → đúng 1 link, không label chặng', () => {
    for (const n of [2, 3, 4, 5]) {
      const legs = dayDirections(pts(n));
      expect(legs).toHaveLength(1);
      expect(legs[0].label).toBe('');
      expect(legs[0].total).toBe(1);
      expect(legs[0].waypointCount).toBe(n - 2);
      expect(legs[0].from).toBe(0);
      expect(legs[0].to).toBe(n - 1);
    }
  });
  it('6 điểm (4 trung gian) → 2 chặng, nối tiếp nhau', () => {
    const p = pts(6);
    const legs = dayDirections(p);
    expect(legs.map((l) => l.label)).toEqual(['Chặng 1', 'Chặng 2']);
    const [a, b] = legs.map((l) => parse(l.url));
    expect(a.origin).toBe(c(p[0]));
    expect(a.waypoints).toEqual([c(p[1]), c(p[2]), c(p[3])]);
    expect(a.destination).toBe(c(p[4]));
    expect(b.origin).toBe(c(p[4]));
    expect(b.destination).toBe(c(p[5]));
    expect(b.waypoints).toEqual([]);
  });
  it('mọi n từ 2..20: mỗi link ≤3 waypoints, chặng sau bắt đầu ở điểm cuối chặng trước, phủ đủ mọi điểm theo thứ tự', () => {
    for (let n = 2; n <= 20; n++) {
      const p = pts(n);
      const legs = dayDirections(p);
      expect(legs.length).toBe(Math.ceil((n - 1) / (MAX_MOBILE_WAYPOINTS + 1)));
      const seen: string[] = [];
      legs.forEach((leg, k) => {
        const q = parse(leg.url);
        expect(q.host).toBe('www.google.com');
        expect(q.path).toBe('/maps/dir/');
        expect(q.api).toBe('1');
        expect(q.waypoints.length).toBeLessThanOrEqual(MAX_MOBILE_WAYPOINTS);
        expect(leg.index).toBe(k + 1);
        expect(leg.total).toBe(legs.length);
        if (k > 0) {
          expect(q.origin).toBe(parse(legs[k - 1].url).destination);
          expect(leg.from).toBe(legs[k - 1].to);
        }
        if (k === 0) seen.push(q.origin!);
        seen.push(...q.waypoints, q.destination!);
      });
      expect(seen).toEqual(p.map(c));
    }
  });
  it('13 điểm → 3 chặng (Chặng 1/2/3)', () => {
    expect(dayDirections(pts(13)).map((l) => l.label)).toEqual(['Chặng 1', 'Chặng 2', 'Chặng 3']);
  });
  it('bỏ qua điểm có toạ độ hỏng, from/to là chỉ số trong mảng gốc', () => {
    const p: MapPoint[] = [...pts(3), { lat: NaN, lng: 1 }, { lat: 200, lng: 1 }, ...pts(3).map((x) => ({ ...x, lat: x.lat + 0.01 }))];
    const legs = dayDirections(p);
    expect(legs).toHaveLength(2);
    expect(legs[0].to).toBe(6);
    expect(legs[1].from).toBe(6);
    expect(legs[1].to).toBe(7);
    for (const l of legs) expect(l.url).not.toContain('NaN');
  });
  it('maxWaypoints tuỳ chỉnh (desktop 9)', () => {
    expect(dayDirections(pts(11), { maxWaypoints: 9 })).toHaveLength(1);
    expect(dayDirections(pts(12), { maxWaypoints: 9 })).toHaveLength(2);
  });
});

describe('dayDirections — chặng quay về khách sạn (returnTo)', () => {
  const hotel: MapPoint = { lat: 11.95, lng: 108.45, name: 'Khách sạn' };
  const dayPts = (n: number) => [hotel, ...pts(n)];

  it('khách sạn + 3 điểm → 1 link KS→…→KS, 3 waypoints, đánh dấu returnsHome', () => {
    const legs = dayDirections(dayPts(3), { returnTo: hotel });
    expect(legs).toHaveLength(1);
    const q = parse(legs[0].url);
    expect(q.origin).toBe(c(hotel));
    expect(q.destination).toBe(c(hotel));
    expect(q.waypoints).toHaveLength(3);
    expect(legs[0].returnsHome).toBe(true);
    expect(legs[0].to).toBe(4); // chỉ số ảo = input.length
  });
  it('khách sạn + 4 điểm → thêm chặng thứ 2 về khách sạn (vì 4 waypoints > 3)', () => {
    const p = dayPts(4);
    const legs = dayDirections(p, { returnTo: hotel });
    expect(legs.map((l) => l.label)).toEqual(['Chặng 1', 'Chặng 2']);
    const [a, b] = legs.map((l) => parse(l.url));
    expect(a.destination).toBe(c(p[4]));
    expect(b.origin).toBe(c(p[4]));
    expect(b.destination).toBe(c(hotel));
    expect(legs.map((l) => l.returnsHome)).toEqual([false, true]);
  });
  it('mọi n 1..20: ≤3 waypoints/link, chặng nối liền, kết thúc ở khách sạn, phủ đủ điểm', () => {
    for (let n = 1; n <= 20; n++) {
      const p = dayPts(n);
      const legs = dayDirections(p, { returnTo: hotel });
      const total = p.length + 1; // + điểm quay về
      expect(legs.length).toBe(Math.ceil((total - 1) / (MAX_MOBILE_WAYPOINTS + 1)));
      const seen: string[] = [];
      legs.forEach((leg, k) => {
        const q = parse(leg.url);
        expect(q.waypoints.length).toBeLessThanOrEqual(MAX_MOBILE_WAYPOINTS);
        if (k > 0) expect(q.origin).toBe(parse(legs[k - 1].url).destination);
        if (k === 0) seen.push(q.origin!);
        seen.push(...q.waypoints, q.destination!);
        expect(leg.returnsHome).toBe(k === legs.length - 1);
      });
      expect(seen).toEqual([...p.map(c), c(hotel)]);
    }
  });
  it('không có returnTo → không chặng về, returnsHome luôn false (giữ hành vi cũ)', () => {
    const legs = dayDirections(dayPts(6));
    expect(legs.every((l) => !l.returnsHome)).toBe(true);
    expect(parse(legs[legs.length - 1].url).destination).not.toBe(c(hotel));
  });
  it('bỏ qua returnTo khi: chỉ có khách sạn, điểm cuối trùng khách sạn, toạ độ hỏng', () => {
    expect(dayDirections([hotel], { returnTo: hotel })).toEqual([]);
    const endAtHotel = [...dayPts(2), hotel];
    const legs = dayDirections(endAtHotel, { returnTo: hotel });
    expect(legs).toHaveLength(1);
    expect(parse(legs[0].url).waypoints).toHaveLength(2);
    expect(dayDirections(dayPts(2), { returnTo: { lat: NaN, lng: 1 } }).every((l) => !l.returnsHome)).toBe(true);
  });
  it('không có khách sạn ở đầu nhưng có returnTo: 1 điểm → vẫn chỉ đường điểm → khách sạn', () => {
    const legs = dayDirections(pts(1), { returnTo: hotel });
    expect(legs).toHaveLength(1);
    expect(parse(legs[0].url).destination).toBe(c(hotel));
  });
});

describe('placeSearchUrl', () => {
  it('không có place id → tìm theo toạ độ', () => {
    const u = new URL(placeSearchUrl({ lat: 11.9429, lng: 108.4371, name: 'Chợ Đà Lạt' }));
    expect(u.pathname).toBe('/maps/search/');
    expect(u.searchParams.get('api')).toBe('1');
    expect(u.searchParams.get('query')).toBe('11.9429,108.4371');
  });
  it('có place id → query = tên + query_place_id', () => {
    const u = new URL(placeSearchUrl({ lat: 1, lng: 2, name: 'Chợ Đà Lạt', googlePlaceId: 'ChIJabc' }));
    expect(u.searchParams.get('query')).toBe('Chợ Đà Lạt');
    expect(u.searchParams.get('query_place_id')).toBe('ChIJabc');
  });
});
