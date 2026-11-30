import { describe, expect, it } from 'vitest';
import data from '../../../data/places/da-lat.json';
import type { Place, Plan, TripRequest } from '@/lib/types';
import { FAR_TAG, generatePlan, validatePlan } from './index';
import { baseScore, interestMatch, makeScoreContext, normalizeKey } from './score';
import { toMin, weekdayOf } from './time';

const PLACES = data as unknown as Place[];
const NOW = new Date('2026-11-29T03:00:00Z');
const byId = new Map(PLACES.map((p) => [p.id, p]));

const req = (over: Partial<TripRequest> = {}): TripRequest => ({
  city: 'da-lat',
  days: 3,
  people: 2,
  budget: 'mid',
  interests: [],
  pace: 'normal',
  startDate: '2026-12-04',
  ...over,
});

const ids = (plan: Plan) => plan.days.flatMap((d) => d.items.map((i) => i.placeId));
const acts = (d: Plan['days'][number]) => d.items.filter((i) => !i.meal);

describe('generatePlan – ma trận ngày × pace × ngân sách (dữ liệu thật Đà Lạt)', () => {
  for (const days of [1, 2, 3, 4, 5])
    for (const pace of ['relaxed', 'normal', 'packed'] as const)
      for (const budget of ['low', 'mid', 'high'] as const) {
        it(`${days} ngày · ${pace} · ${budget}`, () => {
          const plan = generatePlan(req({ days, pace, budget }), PLACES, { now: NOW, seed: 7 });
          expect(validatePlan(plan, PLACES)).toEqual([]);
          expect(plan.status).not.toBe('failed');
          expect(plan.days).toHaveLength(days);
          for (const d of plan.days) {
            expect(d.items.filter((i) => i.meal).map((i) => i.meal)).toEqual(['breakfast', 'lunch', 'dinner']);
            expect(acts(d).length).toBeGreaterThanOrEqual(2);
            expect(acts(d).length).toBeLessThanOrEqual(7);
            expect(d.area).not.toBe('');
          }
          expect(plan.warnings.filter((w) => w.startsWith('Kiểm tra:'))).toEqual([]);
        });
      }

  it('không có startDate → bắt đầu từ ngày mai theo giờ VN, vẫn hợp lệ', () => {
    const plan = generatePlan(req({ startDate: undefined, days: 2 }), PLACES, {
      now: new Date('2026-11-29T18:00:00Z'),
    });
    expect(plan.days[0].date).toBe('2026-12-01');
    expect(plan.days[1].date).toBe('2026-12-02');
    expect(validatePlan(plan, PLACES)).toEqual([]);
  });

  it('nhiều seed và sở thích khác nhau vẫn hợp lệ', () => {
    for (const seed of [1, 2, 3, 42, 999])
      for (const interests of [['thiên nhiên'], ['cà phê', 'check-in'], ['ẩm thực', 'đêm']]) {
        const plan = generatePlan(req({ days: 3, interests }), PLACES, { now: NOW, seed });
        expect(validatePlan(plan, PLACES)).toEqual([]);
      }
  });

  it('khách sạn tùy chọn (gần Hồ Tuyền Lâm) vẫn hợp lệ', () => {
    const plan = generatePlan(
      req({ days: 2, hotel: { lat: 11.905, lng: 108.44, name: 'Resort Tuyền Lâm' } }),
      PLACES,
      { now: NOW },
    );
    expect(validatePlan(plan, PLACES)).toEqual([]);
  });
});

describe('lockedIds / excludedIds', () => {
  it('điểm ghim phải có mặt (cả hoạt động lẫn quán ăn)', () => {
    const locked = ['dl-thac-cam-ly', 'dl-cho-dem-da-lat', 'dl-nem-nuong-ba-hung', 'dl-dinh-bao-dai-iii'];
    const plan = generatePlan(req({ days: 2, lockedIds: locked }), PLACES, { now: NOW });
    const got = new Set(ids(plan));
    for (const id of locked) expect(got.has(id)).toBe(true);
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const item = plan.days.flatMap((d) => d.items).find((i) => i.placeId === 'dl-thac-cam-ly')!;
    expect(item.note).toContain('ghim');
  });

  it('điểm ghim được đặt vào ngày có cụm gần nhất', () => {
    const plan = generatePlan(req({ days: 3, lockedIds: ['dl-ho-tuyen-lam'] }), PLACES, { now: NOW });
    const day = plan.days.find((d) => d.items.some((i) => i.placeId === 'dl-ho-tuyen-lam'))!;
    expect(day).toBeDefined();
    const areas = acts(day).map((i) => byId.get(i.placeId)!.area);
    expect(areas.filter((a) => a === 'tuyen-lam').length).toBeGreaterThanOrEqual(2);
  });

  it('điểm bị loại không xuất hiện', () => {
    const first = generatePlan(req({ days: 3 }), PLACES, { now: NOW });
    const excluded = ids(first).slice(0, 8);
    const plan = generatePlan(req({ days: 3, excludedIds: excluded }), PLACES, { now: NOW });
    const got = new Set(ids(plan));
    for (const id of excluded) expect(got.has(id)).toBe(false);
    expect(validatePlan(plan, PLACES)).toEqual([]);
  });

  it('vừa ghim vừa loại → loại thắng, có cảnh báo', () => {
    const plan = generatePlan(
      req({ days: 1, lockedIds: ['dl-ho-xuan-huong'], excludedIds: ['dl-ho-xuan-huong'] }),
      PLACES,
      { now: NOW },
    );
    expect(ids(plan)).not.toContain('dl-ho-xuan-huong');
    expect(plan.warnings.some((w) => w.includes('dl-ho-xuan-huong'))).toBe(true);
    expect(validatePlan(plan, PLACES)).toEqual([]);
  });

  it('địa điểm CLOSED_* bị lọc bỏ', () => {
    const places = PLACES.map((p) =>
      p.id === 'dl-ho-xuan-huong' || p.id === 'dl-banh-can-le'
        ? { ...p, businessStatus: 'CLOSED_PERMANENTLY' as const }
        : p,
    );
    for (const days of [1, 2]) {
      const plan = generatePlan(req({ days }), places, { now: NOW });
      expect(ids(plan)).not.toContain('dl-ho-xuan-huong');
      expect(ids(plan)).not.toContain('dl-banh-can-le');
      expect(validatePlan(plan, places)).toEqual([]);
    }
  });
});

describe('Cầu Đất (xa-trung-tam)', () => {
  const isFar = (id: string) => byId.get(id)!.tags.includes(FAR_TAG);

  it('chuyến 1–2 ngày không có điểm xa trung tâm', () => {
    for (const days of [1, 2])
      for (const pace of ['relaxed', 'normal', 'packed'] as const) {
        const plan = generatePlan(req({ days, pace }), PLACES, { now: NOW });
        expect(ids(plan).filter(isFar)).toEqual([]);
      }
  });

  it('chuyến ≥3 ngày: điểm xa trung tâm (nếu có) gom vào đúng 1 ngày riêng, mọi chặng ≤45\'', () => {
    for (const days of [3, 4]) {
      const plan = generatePlan(req({ days }), PLACES, { now: NOW });
      const farDays = plan.days.filter((d) => d.items.some((i) => isFar(i.placeId)));
      expect(farDays.length).toBeLessThanOrEqual(1);
      expect(validatePlan(plan, PLACES)).toEqual([]);
    }
  });

  it('ghim Đồi chè Cầu Đất trong chuyến 3 ngày → có một ngày Cầu Đất hợp lệ', () => {
    const plan = generatePlan(req({ days: 3, lockedIds: ['dl-doi-che-cau-dat'] }), PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const farDays = plan.days.filter((d) => d.items.some((i) => isFar(i.placeId)));
    expect(farDays).toHaveLength(1);
    expect(farDays[0].area).toBe('cau-dat');
    expect(farDays[0].items.every((i) => i.travelMinFromPrev <= 45)).toBe(true);
    // các ngày còn lại không có điểm xa
    for (const d of plan.days) if (d !== farDays[0]) expect(d.items.some((i) => isFar(i.placeId))).toBe(false);
  });
});

describe('giờ mở cửa', () => {
  it('quán bar mở qua đêm (20:00–02:00) được xếp sau bữa tối, trong giờ mở cửa', () => {
    const bar: Place = {
      ...byId.get('dl-bar-truong-cong-dinh')!,
      id: 'dl-test-bar-qua-dem',
      tags: ['bar', 'dem'],
      openingHours: Array.from({ length: 7 }, (_, day) => ({ day, open: '20:00', close: '02:00' })),
      durationMin: 90,
    };
    const places = [...PLACES, bar];
    const plan = generatePlan(req({ days: 1, lockedIds: [bar.id] }), places, { now: NOW });
    expect(validatePlan(plan, places)).toEqual([]);
    const day = plan.days[0];
    const idx = day.items.findIndex((i) => i.placeId === bar.id);
    expect(idx).toBeGreaterThan(-1);
    expect(toMin(day.items[idx].start)).toBeGreaterThanOrEqual(20 * 60);
    const dinnerIdx = day.items.findIndex((i) => i.meal === 'dinner');
    expect(idx).toBeGreaterThan(dinnerIdx);
  });

  it('điểm chỉ mở cuối tuần (Phố đi bộ) rơi vào ngày Thứ 6/7/CN', () => {
    // 2026-12-03 là thứ năm
    const plan = generatePlan(req({ days: 3, startDate: '2026-12-03', lockedIds: ['dl-pho-di-bo-da-lat'] }), PLACES, {
      now: NOW,
    });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const day = plan.days.find((d) => d.items.some((i) => i.placeId === 'dl-pho-di-bo-da-lat'))!;
    expect([5, 6, 0]).toContain(weekdayOf(day.date!));
  });

  it('mọi mục nằm trong 07:00–22:30 (riêng điểm bình minh được từ 05:00)', () => {
    const plan = generatePlan(req({ days: 4, pace: 'packed' }), PLACES, { now: NOW });
    for (const d of plan.days)
      for (const it of d.items) {
        const sunrise = byId.get(it.placeId)!.bestTime === 'sunrise';
        expect(toMin(it.start)).toBeGreaterThanOrEqual(sunrise ? 5 * 60 : 7 * 60);
        expect(toMin(it.end)).toBeLessThanOrEqual(22 * 60 + 30);
      }
  });
});

describe('hiệu năng & tính tất định', () => {
  it('plan 4 ngày (packed) sinh < 2000ms', () => {
    const t = performance.now();
    const plan = generatePlan(req({ days: 4, pace: 'packed', budget: 'high' }), PLACES, { now: NOW });
    const ms = performance.now() - t;
    expect(plan.days).toHaveLength(4);
    expect(ms).toBeLessThan(2000);
  });

  it('cùng seed → cùng kết quả', () => {
    const r = req({ days: 4, interests: ['cà phê'] });
    const a = generatePlan(r, PLACES, { now: NOW, seed: 123 });
    const b = generatePlan(r, PLACES, { now: NOW, seed: 123 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('có slot "khám phá" (10–15%) khi chuyến đủ dài và dữ liệu có tín hiệu trend', () => {
    const trendScores = { 'dl-ho-xuan-huong': 10, 'dl-thac-datanla': 5 };
    const noSignal = generatePlan(req({ days: 4, pace: 'packed' }), PLACES, { now: NOW, seed: 5 });
    expect(noSignal.days.flatMap((d) => d.items).some((i) => i.note?.includes('Khám phá'))).toBe(false);
    const plan = generatePlan(req({ days: 4, pace: 'packed' }), PLACES, { now: NOW, seed: 5, trendScores });
    const explore = plan.days.flatMap((d) => d.items).filter((i) => i.note?.includes('Khám phá'));
    const total = plan.days.reduce((a, d) => a + acts(d).length, 0);
    expect(explore.length).toBeGreaterThanOrEqual(1);
    expect(explore.length / total).toBeLessThanOrEqual(0.2);
  });

  it('thành phố không có dữ liệu → không throw, status failed + mã NO_PLACES', () => {
    const plan = generatePlan(req({ city: 'khong-co', days: 2 }), PLACES, { now: NOW });
    expect(plan.status).toBe('failed');
    expect(plan.errors?.map((e) => e.code)).toEqual(['NO_PLACES']);
    expect(plan.days).toEqual([]);
    expect(plan.warnings.length).toBeGreaterThan(0);
  });
});

describe('validatePlan bắt lỗi', () => {
  const good = () => generatePlan(req({ days: 2 }), PLACES, { now: NOW });

  it('plan hợp lệ → rỗng', () => {
    expect(validatePlan(good(), PLACES)).toEqual([]);
  });

  it('trùng địa điểm, thiếu bữa, chặng >45\', ngoài giờ mở cửa, sai thứ tự', () => {
    const plan = good();
    // trùng địa điểm
    const dup = structuredClone(plan);
    dup.days[1].items[1] = { ...dup.days[1].items[1], placeId: dup.days[0].items[1].placeId };
    expect(validatePlan(dup, PLACES).some((e) => e.includes('trùng'))).toBe(true);
    // thiếu bữa
    const noMeal = structuredClone(plan);
    noMeal.days[0].items = noMeal.days[0].items.filter((i) => i.meal !== 'lunch');
    expect(validatePlan(noMeal, PLACES).some((e) => e.includes('bữa ăn'))).toBe(true);
    // chặng >45' (chèn Đồi chè Cầu Đất giữa ngày trung tâm)
    const far = structuredClone(plan);
    const it1 = far.days[0].items[1];
    far.days[0].items[1] = { ...it1, placeId: 'dl-doi-che-cau-dat' };
    expect(validatePlan(far, PLACES).some((e) => e.includes('> 45'))).toBe(true);
    // ngoài giờ mở cửa (Le Rabelais mở 18:00)
    const closed = structuredClone(plan);
    const lunch = closed.days[0].items.find((i) => i.meal === 'lunch')!;
    lunch.placeId = 'dl-le-rabelais';
    expect(validatePlan(closed, PLACES).some((e) => e.includes('ngoài giờ mở cửa'))).toBe(true);
    // sai thứ tự / start ≥ end
    const order = structuredClone(plan);
    order.days[0].items[2] = { ...order.days[0].items[2], start: '06:00', end: '05:00' };
    const errs = validatePlan(order, PLACES);
    expect(errs.some((e) => e.includes('không nhỏ hơn end'))).toBe(true);
    expect(errs.some((e) => e.includes('trước khi mục trước kết thúc'))).toBe(true);
  });

  it('quá 7 hoạt động/ngày và thiếu điểm ghim', () => {
    const plan = good();
    const many = structuredClone(plan);
    const extra = Array.from({ length: 8 }, () => ({ ...many.days[0].items[1] }));
    many.days[0].items.splice(1, 0, ...extra);
    expect(validatePlan(many, PLACES).some((e) => e.includes('> 7'))).toBe(true);
    const lockedMissing = structuredClone(plan);
    lockedMissing.request = { ...lockedMissing.request, lockedIds: ['dl-langbiang'] };
    if (!ids(plan).includes('dl-langbiang')) {
      expect(validatePlan(lockedMissing, PLACES).some((e) => e.includes('ghim'))).toBe(true);
    }
  });
});

describe('chấm điểm', () => {
  it('normalizeKey bỏ dấu', () => {
    expect(normalizeKey('Thiên nhiên')).toBe('thien-nhien');
    expect(normalizeKey('Đồi chè')).toBe('doi-che');
  });

  it('sở thích, trend, hotUntil và ngân sách ảnh hưởng điểm', () => {
    const p = byId.get('dl-thac-cam-ly')!;
    const base = makeScoreContext(req(), undefined, NOW);
    expect(interestMatch(p, ['thiên nhiên'])).toBeGreaterThan(interestMatch(p, ['mua sắm']));
    const trend = makeScoreContext(req(), { 'dl-thac-cam-ly': 10, other: 20 }, NOW);
    expect(baseScore(p, trend)).toBeGreaterThan(baseScore(p, base));
    const hot = { ...p, hotUntil: '2026-12-31T00:00:00Z' };
    const expired = { ...p, hotUntil: '2026-01-01T00:00:00Z' };
    expect(baseScore(hot, base)).toBeGreaterThan(baseScore(expired, base));
    const pricey = byId.get('dl-le-rabelais')!;
    const low = makeScoreContext(req({ budget: 'low' }), undefined, NOW);
    const high = makeScoreContext(req({ budget: 'high' }), undefined, NOW);
    expect(baseScore(pricey, low)).toBeLessThan(baseScore(pricey, high));
  });

  it('ngân sách thấp ưu tiên quán rẻ hơn ngân sách cao', () => {
    const avgPrice = (b: TripRequest['budget']) => {
      const plan = generatePlan(req({ days: 3, budget: b }), PLACES, { now: NOW });
      const meals = plan.days.flatMap((d) => d.items).filter((i) => i.meal);
      return meals.reduce((a, i) => a + byId.get(i.placeId)!.priceLevel, 0) / meals.length;
    };
    expect(avgPrice('low')).toBeLessThanOrEqual(avgPrice('high'));
  });
});
