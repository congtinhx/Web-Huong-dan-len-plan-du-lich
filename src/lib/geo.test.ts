import { describe, expect, it } from 'vitest';
import { getCity, haversineKm, speedTiersFor, travelMinutes } from '@/lib/geo';

const daLat = { speedKmh: 22, detourFactor: 1.4 };

describe('haversineKm', () => {
  it('= 0 cho cùng một điểm', () => {
    expect(haversineKm({ lat: 11.94, lng: 108.44 }, { lat: 11.94, lng: 108.44 })).toBe(0);
  });

  it('1 độ vĩ ≈ 111.19 km', () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });

  it('đối xứng', () => {
    const a = { lat: 11.9429, lng: 108.4371 };
    const b = { lat: 11.9017, lng: 108.437 };
    expect(haversineKm(a, b)).toBeCloseTo(haversineKm(b, a), 10);
  });

  it('Chợ Đà Lạt → Thiền viện Trúc Lâm ≈ 4.58 km', () => {
    const km = haversineKm({ lat: 11.9429, lng: 108.4371 }, { lat: 11.9017, lng: 108.437 });
    expect(km).toBeGreaterThan(4.5);
    expect(km).toBeLessThan(4.7);
  });
});

describe('travelMinutes', () => {
  it('= 0 khi cùng điểm hoặc < 0.05 km', () => {
    expect(travelMinutes({ lat: 11.94, lng: 108.44 }, { lat: 11.94, lng: 108.44 }, daLat)).toBe(0);
    // ~0.033 km
    expect(travelMinutes({ lat: 11.94, lng: 108.44 }, { lat: 11.9403, lng: 108.44 }, daLat)).toBe(0);
  });

  it('theo bậc tốc độ: phần 0–2 km chậm (nội ô), 2–6 km nhanh hơn, >6 km nhanh nhất +3 phút đèo/dốc', () => {
    const tiers = speedTiersFor(daLat);
    expect(tiers.map((t) => t.upToKm)).toEqual([2, 6, Infinity]);
    expect(tiers[0].kmh).toBeCloseTo(22 / 1.4, 6);
    expect(tiers[1].kmh).toBeGreaterThan(tiers[0].kmh);
    expect(tiers[2].kmh).toBeGreaterThan(tiers[1].kmh);
    // Chợ → Trúc Lâm 4.58 km: 2 km nội ô + 2.58 km ven đô
    const a = { lat: 11.9429, lng: 108.4371 };
    const b = { lat: 11.9017, lng: 108.437 };
    const km = haversineKm(a, b);
    const expected = Math.round((2 / tiers[0].kmh + (km - 2) / tiers[1].kmh) * 60) + 5;
    expect(travelMinutes(a, b, daLat)).toBe(expected);
    expect(expected).toBe(20);
  });

  it('không giảm theo khoảng cách', () => {
    const o = { lat: 11.9404, lng: 108.4583 };
    let prev = 0;
    for (let i = 1; i <= 300; i++) {
      const m = travelMinutes(o, { lat: o.lat + i * 0.0006, lng: o.lng }, daLat);
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
  });

  it('mốc thực tế Đà Lạt (xe máy, gồm 5 phút đỗ xe): ngoại ô không còn bị ước quá cao', () => {
    const center = { lat: 11.9404, lng: 108.4583 };
    const cho = { lat: 11.9429, lng: 108.4371 };
    // 1 km nội ô ≈ 9' (dốc, một chiều, tìm chỗ đỗ) – giữ như cũ
    expect(travelMinutes(cho, { lat: cho.lat + 0.009, lng: cho.lng }, daLat)).toBe(9);
    // Trung tâm → Langbiang ~12 km đường thật: thực tế 25–30' chạy + đỗ xe (bản cũ: 45')
    const lb = travelMinutes(center, { lat: 12.0335, lng: 108.4385 }, daLat);
    expect(lb).toBeGreaterThanOrEqual(30);
    expect(lb).toBeLessThanOrEqual(38);
    // Chợ → Datanla: thực tế 12–15' + đỗ xe (bản cũ: 22')
    const dt = travelMinutes(cho, { lat: 11.902, lng: 108.4497 }, daLat);
    expect(dt).toBeGreaterThanOrEqual(15);
    expect(dt).toBeLessThanOrEqual(21);
    // Làng Cù Lần (~20 km đường thật) ≈ 40–45' (bản cũ: 66')
    const cl = travelMinutes(center, { lat: 12.08, lng: 108.42 }, daLat);
    expect(cl).toBeGreaterThanOrEqual(38);
    expect(cl).toBeLessThanOrEqual(48);
  });

  it('cấu hình speedTiers riêng của thành phố được ưu tiên', () => {
    const custom = { ...daLat, speedTiers: [{ upToKm: Infinity, kmh: 60 }] };
    const a = { lat: 11.9429, lng: 108.4371 };
    const b = { lat: 11.9017, lng: 108.437 };
    expect(travelMinutes(a, b, custom)).toBe(Math.round((haversineKm(a, b) / 60) * 60) + 5);
  });

  it('chặng nội ô ngắn (Chợ → Hồ Xuân Hương) < 15 phút', () => {
    const m = travelMinutes({ lat: 11.9429, lng: 108.4371 }, { lat: 11.941, lng: 108.445 }, daLat);
    expect(m).toBeGreaterThanOrEqual(5);
    expect(m).toBeLessThan(15);
  });

  it('Cầu Đất xa trung tâm > 45 phút (từ chợ Đà Lạt)', () => {
    const m = travelMinutes({ lat: 11.9429, lng: 108.4371 }, { lat: 11.837, lng: 108.562 }, daLat);
    expect(m).toBeGreaterThan(45);
  });
});

describe('getCity', () => {
  it('đọc cấu hình Đà Lạt', () => {
    const c = getCity('da-lat');
    expect(c).toBeDefined();
    expect(c!.center).toEqual({ lat: 11.9404, lng: 108.4583 });
    expect(c!.speedKmh).toBe(22);
    expect(c!.detourFactor).toBe(1.4);
  });

  it('có khung da-nang, phu-quoc', () => {
    expect(getCity('da-nang')).toBeDefined();
    expect(getCity('phu-quoc')).toBeDefined();
  });

  it('undefined nếu không có', () => {
    expect(getCity('ha-noi')).toBeUndefined();
  });
});
