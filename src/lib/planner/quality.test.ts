// Test cho bản làm lại lần 2 của T3 (9 điểm nhận xét: kiem_thu/T3*.md).
import { describe, expect, it } from 'vitest';
import data from '../../../data/places/da-lat.json';
import { travelMinutes } from '@/lib/geo';
import type { Place, Plan, TripRequest } from '@/lib/types';
import { generatePlan, isEveningPlace, MAX_TRIP_DAYS, validatePlan } from './index';
import { baseScore, hotUntilMs, isHot, makeScoreContext, popularity, TIE_EPS } from './score';
import { BEST_TIME_START, dayFrame, toMin } from './time';
import { cityConfigFor } from './validate';

const PLACES = data as unknown as Place[];
const NOW = new Date('2026-11-29T03:00:00Z');
const byId = new Map(PLACES.map((p) => [p.id, p]));
const city = cityConfigFor('da-lat', PLACES);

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
const P = (id: string) => byId.get(id)!;
const acts = (d: Plan['days'][number]) => d.items.filter((i) => !i.meal);

/** Ma trận dùng chung: 1..5 ngày × 3 pace × 3 ngân sách × 2 seed = 90 plan. */
const MATRIX: { r: TripRequest; plan: Plan }[] = [];
for (const days of [1, 2, 3, 4, 5])
  for (const pace of ['relaxed', 'normal', 'packed'] as const)
    for (const budget of ['low', 'mid', 'high'] as const)
      for (const seed of [1, 7]) {
        const r = req({ days, pace, budget });
        MATRIX.push({ r, plan: generatePlan(r, PLACES, { now: NOW, seed }) });
      }
const allDays = MATRIX.flatMap((m) => m.plan.days);

describe('1. tốc độ theo bậc → ngày Langbiang / Cầu Đất không còn sát 45\'', () => {
  it('ghim Langbiang + Cù Lần + Thung lũng Vàng: ngày phía Bắc đủ điểm theo pace, không cảnh báo thiếu điểm', () => {
    const locked = ['dl-langbiang', 'dl-lang-cu-lan', 'dl-thung-lung-vang'];
    const plan = generatePlan(req({ days: 3, lockedIds: locked }), PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const day = plan.days.find((d) => d.items.some((i) => i.placeId === 'dl-langbiang'))!;
    for (const id of locked) expect(day.items.some((i) => i.placeId === id)).toBe(true);
    expect(acts(day).length).toBeGreaterThanOrEqual(5);
    expect(plan.errors?.some((e) => e.code === 'FEW_ACTIVITIES')).toBe(false);
  });

  it('ngày Cầu Đất (ghim Đồi chè) có tổng di chuyển < 216\' của bản 1 và không quá 1 chặng 45\'', () => {
    const plan = generatePlan(req({ days: 3, lockedIds: ['dl-doi-che-cau-dat'] }), PLACES, { now: NOW });
    const far = plan.days.find((d) => d.area === 'cau-dat')!;
    expect(far.totalTravelMin).toBeLessThan(216);
    expect(far.items.filter((i) => i.travelMinFromPrev >= 45).length).toBeLessThanOrEqual(1);
  });
});

describe('2. chấm điểm có tín hiệu thật + tie-break tất định', () => {
  const ctx = makeScoreContext(req(), undefined, NOW, 1, PLACES);

  it('không có cặp điểm nào bằng điểm nhau (tie-break theo hash), và không còn xếp theo bảng chữ cái', () => {
    const scores = PLACES.map((p) => baseScore(p, ctx));
    expect(new Set(scores).size).toBe(scores.length);
    const top = PLACES.slice().sort((a, b) => baseScore(b, ctx) - baseScore(a, ctx)).slice(0, 15);
    // top 15 chủ yếu là điểm editorPick (độ phổ biến biên tập), không phải id "dl-a…/dl-b…"
    expect(top.filter((p) => p.editorPick).length).toBeGreaterThanOrEqual(12);
    const alpha = PLACES.map((p) => p.id).sort().slice(0, 15);
    expect(top.map((p) => p.id)).not.toEqual(alpha);
  });

  it('điểm khác nhau theo độ phổ biến, sở thích, ngân sách, trend', () => {
    expect(popularity(P('dl-ho-xuan-huong'))).toBeGreaterThan(popularity(P('dl-cafe-ba-thang-hai')));
    const nature = makeScoreContext(req({ interests: ['thiên nhiên'] }), undefined, NOW, 1, PLACES);
    expect(baseScore(P('dl-thac-cam-ly'), nature)).toBeGreaterThan(baseScore(P('dl-thac-cam-ly'), ctx));
    const low = makeScoreContext(req({ budget: 'low' }), undefined, NOW, 1, PLACES);
    expect(baseScore(P('dl-le-rabelais'), low)).toBeLessThan(baseScore(P('dl-le-rabelais'), ctx));
    const trend = makeScoreContext(req(), { 'dl-thac-cam-ly': 10 }, NOW, 1, PLACES);
    expect(baseScore(P('dl-thac-cam-ly'), trend)).toBeGreaterThan(baseScore(P('dl-thac-cam-ly'), ctx) + 0.1);
  });

  it('seed chỉ đổi phần tie-break (≤ TIE_EPS); cùng seed → cùng điểm và cùng plan', () => {
    const c2 = makeScoreContext(req(), undefined, NOW, 2, PLACES);
    for (const p of PLACES) expect(Math.abs(baseScore(p, ctx) - baseScore(p, c2))).toBeLessThanOrEqual(TIE_EPS);
    const c1b = makeScoreContext(req(), undefined, NOW, 1, PLACES);
    for (const p of PLACES) expect(baseScore(p, c1b)).toBe(baseScore(p, ctx));
    const a = generatePlan(req({ days: 5 }), PLACES, { now: NOW, seed: 9 });
    const b = generatePlan(req({ days: 5 }), PLACES, { now: NOW, seed: 9 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('3. bestTime: săn mây lúc bình minh, hoàng hôn, buổi tối', () => {
  it('dữ liệu có bestTime cho các điểm đặc trưng', () => {
    expect(P('dl-cafe-san-may-cau-dat').bestTime).toBe('sunrise');
    expect(P('dl-horizon-coffee').bestTime).toBe('sunrise');
    expect(P('dl-lululola-coffee').bestTime).toBe('sunset');
    expect(P('dl-cho-dem-da-lat').bestTime).toBe('evening');
  });

  it('trong 90 plan (+30 plan thích săn mây): mọi mục có bestTime đều bắt đầu đúng khung (không còn "săn mây 10h")', () => {
    let sunrise = 0;
    // T11: không thích săn mây/bình minh và không ghim điểm bình minh → không dậy sớm
    for (const d of allDays) expect(d.items.some((i) => P(i.placeId).bestTime === 'sunrise')).toBe(false);
    const sunriseDays = [1, 2, 3, 4, 5].flatMap((days) =>
      (['relaxed', 'normal', 'packed'] as const).flatMap((pace) =>
        [1, 7].flatMap((seed) => generatePlan(req({ days, pace, interests: ['săn mây'] }), PLACES, { now: NOW, seed }).days),
      ),
    );
    for (const d of [...allDays, ...sunriseDays])
      for (const it of d.items) {
        const bt = P(it.placeId).bestTime;
        if (!bt || it.meal) continue;
        const [s, e] = BEST_TIME_START[bt];
        expect(toMin(it.start)).toBeGreaterThanOrEqual(s);
        expect(toMin(it.start)).toBeLessThanOrEqual(e);
        if (bt === 'sunrise') {
          sunrise++;
          expect(toMin(it.start)).toBeLessThan(7 * 60);
          // điểm bình minh là mục đầu tiên, trước bữa sáng
          expect(d.items[0].placeId).toBe(it.placeId);
        }
      }
    expect(sunrise).toBeGreaterThan(0);
  });

  it('ngày Cầu Đất: cà phê săn mây được xếp lúc bình minh (05:00–06:45) khi khả thi từ khách sạn', () => {
    const plan = generatePlan(req({ days: 3, lockedIds: ['dl-cafe-san-may-cau-dat'] }), PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const it = plan.days.flatMap((d) => d.items).find((i) => i.placeId === 'dl-cafe-san-may-cau-dat')!;
    expect(toMin(it.start)).toBeGreaterThanOrEqual(5 * 60);
    expect(toMin(it.start)).toBeLessThanOrEqual(6 * 60 + 45);
    expect(it.note).toContain('bình minh');
  });

  it('pace relaxed không tự xếp dậy sớm, trừ khi người dùng thích "săn mây"', () => {
    const sunriseIn = (p: Plan) => p.days.some((d) => d.items.some((i) => P(i.placeId).bestTime === 'sunrise'));
    expect(sunriseIn(generatePlan(req({ days: 3, pace: 'relaxed' }), PLACES, { now: NOW }))).toBe(false);
    expect(sunriseIn(generatePlan(req({ days: 3, pace: 'relaxed', interests: ['săn mây'] }), PLACES, { now: NOW }))).toBe(true);
  });

  it('thiên nhiên mở 24/7 không có tag đêm không bị xếp sau 18:30', () => {
    for (const d of allDays)
      for (const it of d.items) {
        const p = P(it.placeId);
        if (p.category === 'nature' && p.openingHours.length === 0 && !p.tags.includes('dem') && !p.bestTime) {
          expect(toMin(it.end)).toBeLessThanOrEqual(18 * 60 + 30);
        }
      }
  });
});

describe('4. slot buổi tối (theo pace) + mục "Nghỉ/tự do"', () => {
  // T11: bỏ chỉ tiêu "100% ngày có hoạt động tối" (nhồi lịch). Buổi tối tùy pace:
  // relaxed không có; normal chỉ khi điểm nằm gần đường về KS (lệch ≤10'); packed có. Slot tối tính vào giới hạn pace.
  const PACE_N = { relaxed: 4, normal: 5, packed: 6 } as const;
  const afterDinner = (d: Plan['days'][number]) => {
    const k = d.items.findIndex((i) => i.meal === 'dinner');
    return k < 0 ? [] : d.items.slice(k + 1).filter((i) => !i.meal);
  };
  it('relaxed: không có hoạt động sau bữa tối; mọi pace: số hoạt động (kể cả buổi tối) ≤ pace', () => {
    for (const { r, plan } of MATRIX)
      for (const d of plan.days) {
        if (r.pace === 'relaxed') expect(afterDinner(d)).toEqual([]);
        expect(acts(d).length).toBeLessThanOrEqual(PACE_N[r.pace!]);
        for (const it of afterDinner(d)) expect(isEveningPlace(P(it.placeId))).toBe(true);
      }
  });
  it('packed: mọi ngày đủ khung đều có 1 hoạt động buổi tối ≥18:00', () => {
    for (const { r, plan } of MATRIX.filter((m) => m.r.pace === 'packed'))
      for (const d of plan.days) {
        const evening = afterDinner(d).filter((i) => toMin(i.start) >= 18 * 60);
        expect(evening.length, `${r.days} ngày ${r.budget}, ngày ${d.day}`).toBe(1);
      }
  });
  it('normal: hoạt động tối (nếu có) nằm gần đường từ bữa tối về khách sạn (lệch ≤10 phút)', () => {
    let n = 0;
    for (const { r, plan } of MATRIX.filter((m) => m.r.pace === 'normal'))
      for (const d of plan.days) {
        const k = d.items.findIndex((i) => i.meal === 'dinner');
        const ev = afterDinner(d);
        expect(ev.length).toBeLessThanOrEqual(1);
        if (!ev.length) continue;
        n++;
        const hotel = r.hotel ?? city.center;
        const dn = P(d.items[k].placeId);
        const e = P(ev[0].placeId);
        const detour = travelMinutes(dn, e, city) + travelMinutes(e, hotel, city) - travelMinutes(dn, hotel, city);
        expect(detour).toBeLessThanOrEqual(10);
      }
    expect(n).toBeGreaterThan(0);
  });

  it('chợ đêm (bestTime evening) không còn bị xếp lúc 17h', () => {
    for (const d of allDays) {
      const it = d.items.find((i) => i.placeId === 'dl-cho-dem-da-lat');
      if (it) expect(toMin(it.start)).toBeGreaterThanOrEqual(18 * 60);
    }
  });

  it('khoảng trống ≥90\' (relaxed ≥60\') được xuất thành freeSlots "Nghỉ/tự do", khớp giờ, gợi ý quán gần', () => {
    let n = 0;
    for (const { r, plan } of MATRIX)
      for (const d of plan.days) {
        const thr = r.pace === 'relaxed' ? 60 : 90;
        const gaps = d.items
          .slice(1)
          .map((it, k) => ({ it, gap: toMin(it.start) - toMin(d.items[k].end) - it.travelMinFromPrev }))
          .filter((g) => g.gap >= thr);
        expect((d.freeSlots ?? []).length).toBe(gaps.length);
        gaps.forEach((g, k) => {
          const fs = d.freeSlots![k];
          expect(fs.label).toBe('Nghỉ/tự do');
          expect(fs.minutes).toBe(g.gap);
          expect(toMin(fs.end) - toMin(fs.start)).toBe(g.gap);
          expect(g.it.note).toContain('Nghỉ/tự do');
          for (const id of fs.suggestionIds ?? []) expect(['cafe', 'food']).toContain(P(id).category);
          n++;
        });
      }
    expect(n).toBeGreaterThan(0);
  });
});

describe('5. giờ đến / giờ về cắt lịch ngày đầu/cuối', () => {
  it('đến 14:00 ngày 1, về 12:00 ngày cuối: chỉ còn bữa trong khung, mục đầu ≥14:00, về KS trước 12:00', () => {
    const r = req({ days: 3, arriveTime: '14:00', departTime: '12:00' });
    const plan = generatePlan(r, PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const d1 = plan.days[0];
    const d3 = plan.days[2];
    expect(d1.items.filter((i) => i.meal).map((i) => i.meal)).toEqual(['dinner']);
    expect(toMin(d1.items[0].start) - d1.items[0].travelMinFromPrev).toBeGreaterThanOrEqual(14 * 60);
    expect(d3.items.filter((i) => i.meal).map((i) => i.meal)).toEqual(['breakfast']);
    const last = d3.items[d3.items.length - 1];
    const hotel = city.center;
    expect(toMin(last.end) + travelMinutes(P(last.placeId), hotel, city)).toBeLessThanOrEqual(12 * 60);
    // ngày giữa vẫn đủ 3 bữa
    expect(plan.days[1].items.filter((i) => i.meal).map((i) => i.meal)).toEqual(['breakfast', 'lunch', 'dinner']);
    expect(acts(d1).length).toBeLessThan(5);
  });

  it('xe đêm đến 05:00: ngày 1 có thể săn bình minh; validatePlan chấp nhận', () => {
    const plan = generatePlan(req({ days: 2, arriveTime: '05:00' }), PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    expect(plan.days[0].items.filter((i) => i.meal)).toHaveLength(3);
  });

  it('đến muộn 21:00: ngày 1 không có bữa nào, không lỗi; 1 ngày mà về trước khi đến → failed INVALID_TIMES', () => {
    const late = generatePlan(req({ days: 2, arriveTime: '21:00' }), PLACES, { now: NOW });
    expect(validatePlan(late, PLACES)).toEqual([]);
    expect(late.days[0].items.filter((i) => i.meal)).toHaveLength(0);
    expect(late.status).not.toBe('failed');
    const bad = generatePlan(req({ days: 1, arriveTime: '15:00', departTime: '10:00' }), PLACES, { now: NOW });
    expect(bad.status).toBe('failed');
    expect(bad.errors?.[0].code).toBe('INVALID_TIMES');
  });

  it('giờ sai định dạng → cảnh báo và bỏ qua; dayFrame tính bữa đúng', () => {
    const plan = generatePlan(req({ days: 1, arriveTime: '2h chiều' }), PLACES, { now: NOW });
    expect(plan.warnings.some((w) => w.includes('Giờ đến'))).toBe(true);
    expect(validatePlan(plan, PLACES)).toEqual([]);
    expect(dayFrame({ arriveTime: '10:00' }, 0, 2).meals).toEqual(['lunch', 'dinner']);
    expect(dayFrame({ departTime: '15:00' }, 1, 2).meals).toEqual(['breakfast', 'lunch']);
    expect(dayFrame({ departTime: '15:00' }, 0, 2).meals).toEqual(['breakfast', 'lunch', 'dinner']);
    expect(dayFrame({ pace: 'relaxed' }, 0, 1).start).toBe(8 * 60);
  });
});

describe('6. days 1–5, ngoài phạm vi → lỗi rõ', () => {
  it(`MAX_TRIP_DAYS = 5; 1 và 5 ngày hợp lệ, 5 ngày packed < 2000ms`, () => {
    expect(MAX_TRIP_DAYS).toBe(5);
    for (const days of [1, 5]) {
      const t = performance.now();
      const plan = generatePlan(req({ days, pace: 'packed', budget: 'high' }), PLACES, { now: NOW });
      expect(performance.now() - t).toBeLessThan(2000);
      expect(plan.days).toHaveLength(days);
      expect(plan.status).toBe('ok');
      expect(validatePlan(plan, PLACES)).toEqual([]);
    }
  });

  it('5 ngày không lặp quán/điểm, mỗi ngày đủ 3 bữa', () => {
    for (const { r, plan } of MATRIX.filter((m) => m.r.days === 5)) {
      const ids = plan.days.flatMap((d) => d.items.map((i) => i.placeId));
      expect(new Set(ids).size).toBe(ids.length);
      for (const d of plan.days) expect(d.items.filter((i) => i.meal)).toHaveLength(3);
      expect(r.days).toBe(5);
    }
  });

  for (const bad of [0, 6, 7, 14, -1, 2.5, Number.NaN]) {
    it(`days = ${bad} → status failed, mã DAYS_OUT_OF_RANGE, không có ngày`, () => {
      const plan = generatePlan(req({ days: bad }), PLACES, { now: NOW });
      expect(plan.status).toBe('failed');
      expect(plan.errors).toEqual([{ code: 'DAYS_OUT_OF_RANGE', message: expect.stringContaining('1 đến 5') }]);
      expect(plan.days).toEqual([]);
      expect(plan.request.days).toBe(bad);
    });
  }
});

describe('7. Plan.status / Plan.errors', () => {
  it('plan bình thường: status ok, errors rỗng', () => {
    for (const { plan } of MATRIX) {
      expect(plan.status).toBe('ok');
      expect(plan.errors).toEqual([]);
    }
  });

  it('không đủ quán ăn → partial/failed với mã DAY_INFEASIBLE, vẫn không vi phạm ràng buộc', () => {
    // chỉ giữ 2 quán phục vụ bữa tối → chuyến 3 ngày không thể có 3 bữa tối khác nhau
    const dinners = PLACES.filter((p) => p.meals?.includes('dinner')).map((p) => p.id);
    const keep = new Set(dinners.slice(0, 2));
    const places = PLACES.filter((p) => !p.meals?.includes('dinner') || keep.has(p.id));
    const plan = generatePlan(req({ days: 3 }), places, { now: NOW });
    expect(plan.status).toBe('partial');
    expect(plan.errors!.some((e) => e.code === 'DAY_INFEASIBLE')).toBe(true);
    const ok = plan.days.filter((d) => d.items.length > 0);
    expect(ok.length).toBeGreaterThan(0);
    for (const d of ok) expect(d.items.filter((i) => i.meal)).toHaveLength(3);
  });

  it('ít điểm tham quan → partial với FEW_ACTIVITIES', () => {
    const places = PLACES.filter((p) => p.category === 'food' && p.meals).concat(P('dl-ho-xuan-huong'));
    const plan = generatePlan(req({ days: 2 }), places, { now: NOW });
    expect(plan.status).toBe('partial');
    expect(plan.errors!.some((e) => e.code === 'FEW_ACTIVITIES')).toBe(true);
    expect(validatePlan(plan, places)).toEqual([]);
  });

  it('điểm ghim không thể xếp → partial với LOCKED_NOT_PLACED', () => {
    // Phố đi bộ chỉ mở T6–CN; chuyến 1 ngày thứ Ba
    const plan = generatePlan(req({ days: 1, startDate: '2026-12-01', lockedIds: ['dl-pho-di-bo-da-lat'] }), PLACES, {
      now: NOW,
    });
    expect(plan.status).toBe('partial');
    expect(plan.errors!.some((e) => e.code === 'LOCKED_NOT_PLACED')).toBe(true);
  });
});

describe('8. quán ăn tối phía Bắc / Lạc Dương', () => {
  it('dữ liệu có ≥2 quán ăn tối ở phia-bac/langbiang', () => {
    const north = PLACES.filter((p) => p.meals?.includes('dinner') && (p.area === 'phia-bac' || p.area === 'langbiang'));
    expect(north.length).toBeGreaterThanOrEqual(2);
  });

  it('khách sạn ở Lạc Dương: có bữa tối ở quán phía Bắc/Lạc Dương (bản 1 không có quán nào), plan hợp lệ', () => {
    const hotel = { lat: 12.003, lng: 108.428, name: 'Homestay Lạc Dương' };
    const plan = generatePlan(req({ days: 2, hotel }), PLACES, { now: NOW });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    expect(plan.status).toBe('ok');
    const dinners = plan.days.map((d) => P(d.items.find((i) => i.meal === 'dinner')!.placeId));
    expect(dinners.some((p) => p.area === 'langbiang' || p.area === 'phia-bac')).toBe(true);
    for (const p of dinners) expect(travelMinutes(p, hotel, city)).toBeLessThanOrEqual(45);
  });

  it('ngày có Langbiang (ghim) + khách sạn Lạc Dương: bữa tối ngay phía Bắc, gần (≤20 phút)', () => {
    const hotel = { lat: 12.003, lng: 108.428, name: 'Homestay Lạc Dương' };
    const plan = generatePlan(req({ days: 2, hotel, lockedIds: ['dl-langbiang', 'dl-lang-cu-lan'] }), PLACES, {
      now: NOW,
    });
    expect(validatePlan(plan, PLACES)).toEqual([]);
    const day = plan.days.find((d) => d.items.some((i) => i.placeId === 'dl-langbiang'))!;
    const dn = P(day.items.find((i) => i.meal === 'dinner')!.placeId);
    expect(['langbiang', 'phia-bac']).toContain(dn.area);
    expect(travelMinutes(dn, hotel, city)).toBeLessThanOrEqual(20);
  });
});

describe('9. lỗi nhỏ còn lại', () => {
  it('hotUntil dạng "YYYY-MM-DD" hết hạn cuối ngày theo giờ VN, không lệch 7 giờ', () => {
    expect(hotUntilMs('2026-11-29')).toBe(Date.parse('2026-11-29T16:59:59Z'));
    const ctx = makeScoreContext(req(), undefined, new Date('2026-11-29T15:00:00Z'), 1, PLACES); // 22:00 VN
    expect(isHot({ ...P('dl-ho-xuan-huong'), hotUntil: '2026-11-29' }, ctx)).toBe(true);
    const after = makeScoreContext(req(), undefined, new Date('2026-11-29T17:30:00Z'), 1, PLACES); // 00:30 VN hôm sau
    expect(isHot({ ...P('dl-ho-xuan-huong'), hotUntil: '2026-11-29' }, after)).toBe(false);
  });

  it('city viết có dấu "Đà Lạt" vẫn ra plan hợp lệ', () => {
    const plan = generatePlan(req({ city: 'Đà Lạt', days: 2 }), PLACES, { now: NOW });
    expect(plan.status).toBe('ok');
    expect(validatePlan(plan, PLACES)).toEqual([]);
  });

  it('không có sở thích → bữa chính không chọn quán Ấn/Âu/Pháp (ưu tiên món địa phương)', () => {
    const foreign = ['am-thuc-an-do', 'am-thuc-au', 'am-thuc-phap', 'pizza'];
    for (const d of allDays)
      for (const it of d.items.filter((i) => i.meal)) {
        expect(P(it.placeId).tags.some((t) => foreign.includes(t))).toBe(false);
      }
  });

  it('không còn lỗi "Kiểm tra" giả và không có warning tự mâu thuẫn trong ma trận', () => {
    for (const { plan } of MATRIX) expect(plan.warnings.filter((w) => w.startsWith('Kiểm tra:'))).toEqual([]);
  });

  it('validatePlan bắt điểm bestTime sai khung (săn mây lúc 10:00)', () => {
    const plan = generatePlan(req({ days: 3, lockedIds: ['dl-cafe-san-may-cau-dat'] }), PLACES, { now: NOW });
    const bad = structuredClone(plan);
    const it = bad.days.flatMap((d) => d.items).find((i) => i.placeId === 'dl-cafe-san-may-cau-dat')!;
    it.start = '10:00';
    it.end = '11:15';
    expect(validatePlan(bad, PLACES).some((e) => e.includes('khung giờ đẹp'))).toBe(true);
  });
});
