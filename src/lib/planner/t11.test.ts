// Test cho T11 (sửa theo kiem_thu/T3_lan2*.md): 10 mục B1–B3, săn mây, chặng sunrise 55', an toàn, sameAs,
// buổi tối theo pace, khung hoàng hôn, ghim id lạ / giờ về quá sớm.
import { describe, expect, it } from 'vitest';
import data from '../../../data/places/da-lat.json';
import { travelMinutes } from '@/lib/geo';
import type { Place, Plan, TripRequest } from '@/lib/types';
import { generatePlan, PLAN_ERROR, sameAsGroups, SAFETY_NOTE, validatePlan } from './index';
import { activityWindows, BEST_TIME_START, SUNRISE_MAX_LEG_MIN, SUNSET_STAY_UNTIL, toMin } from './time';
import { cityConfigFor } from './validate';

const PLACES = data as unknown as Place[];
const NOW = new Date('2026-11-29T03:00:00Z');
const byId = new Map(PLACES.map((p) => [p.id, p]));
const P = (id: string) => byId.get(id)!;
const city = cityConfigFor('da-lat', PLACES);
const GROUP = sameAsGroups(PLACES);

const req = (over: Partial<TripRequest> = {}): TripRequest => ({
  city: 'da-lat',
  days: 1,
  people: 2,
  budget: 'mid',
  interests: [],
  pace: 'normal',
  startDate: '2026-12-05',
  ...over,
});
const gen = (over: Partial<TripRequest> = {}, seed = 1) => generatePlan(req(over), PLACES, { now: NOW, seed });
const codes = (p: Plan) => (p.errors ?? []).map((e) => e.code);
const acts = (d: Plan['days'][number]) => d.items.filter((i) => !i.meal);
const sunriseDayIdx = (p: Plan) =>
  p.days.filter((d) => d.items.some((i) => !i.meal && P(i.placeId).bestTime === 'sunrise')).map((d) => d.day);

const HOTEL_CHO = { lat: 11.942, lng: 108.439, name: 'gần chợ' };
const HOTEL_LD = { lat: 12.004, lng: 108.426, name: 'Lạc Dương' };
const HOTEL_EAST = { lat: 11.95, lng: 108.47, name: 'phía Đông' };

/** Ma trận có giờ đến/về, KS nhiều khu, có/không thích săn mây (dùng chung cho nhiều mục). */
const MATRIX: { r: TripRequest; plan: Plan }[] = [];
{
  let k = 0;
  for (const days of [1, 2, 3, 4, 5])
    for (const pace of ['relaxed', 'normal', 'packed'] as const)
      for (const [arriveTime, departTime] of [
        [undefined, undefined],
        ['05:00', '15:00'],
        ['14:00', '12:00'],
        ['09:30', '21:00'],
      ] as const)
        for (const interests of [[], ['săn mây']]) {
          const hotel = [HOTEL_CHO, HOTEL_LD, HOTEL_EAST, undefined][k++ % 4];
          const r = req({ days, pace, arriveTime, departTime, interests, ...(hotel ? { hotel } : {}) });
          MATRIX.push({ r, plan: generatePlan(r, PLACES, { now: NOW, seed: k }) });
        }
}

describe('ràng buộc cứng trên ma trận T11 (120 plan có giờ đến/về)', () => {
  it('validatePlan rỗng, không trùng (kể cả sameAs), ≤7 điểm, status/errors nhất quán', () => {
    for (const { r, plan } of MATRIX) {
      const tag = JSON.stringify({ d: r.days, p: r.pace, a: r.arriveTime, dp: r.departTime, i: r.interests });
      if (r.days === 1 && r.arriveTime && r.departTime && toMin(r.departTime) <= toMin(r.arriveTime)) {
        expect(plan.status, tag).toBe('failed');
        expect(codes(plan), tag).toEqual([PLAN_ERROR.INVALID_TIMES]);
        expect(plan.days).toEqual([]);
        continue;
      }
      expect(validatePlan(plan, PLACES), tag).toEqual([]);
      expect(plan.status, tag).not.toBe('failed');
      if (plan.status === 'ok') expect(plan.errors, tag).toEqual([]);
      if (plan.status === 'partial') expect(plan.errors!.length, tag).toBeGreaterThan(0);
      const groups = plan.days.flatMap((d) => d.items.map((i) => GROUP.get(i.placeId) ?? i.placeId));
      expect(new Set(groups).size, tag).toBe(groups.length);
      for (const d of plan.days) expect(acts(d).length).toBeLessThanOrEqual(7);
    }
  });
});

describe('1 (B1). mọi ngày rỗng → failed có mã NO_TIME_WINDOW, days []', () => {
  const cases: Partial<TripRequest>[] = [
    { arriveTime: '21:00' },
    { arriveTime: '10:00', departTime: '10:30' },
    { pace: 'relaxed', departTime: '08:00' },
    { arriveTime: '17:30', departTime: '18:00' },
    { days: 2, arriveTime: '21:00', departTime: '08:00' },
  ];
  for (const c of cases)
    it(JSON.stringify(c), () => {
      const plan = gen(c);
      expect(plan.status).toBe('failed');
      expect(plan.days).toEqual([]);
      expect(codes(plan)).toEqual([PLAN_ERROR.NO_TIME_WINDOW]);
      expect(plan.errors![0].message).toMatch(/khung giờ/);
      expect(plan.warnings).toContain(plan.errors![0].message);
    });

  it('mọi ngày rỗng vì thiếu quán ăn → failed, mã DAY_INFEASIBLE, days []', () => {
    const plan = gen({ days: 3, excludedIds: PLACES.filter((p) => p.category === 'food').map((p) => p.id) });
    expect(plan.status).toBe('failed');
    expect(plan.days).toEqual([]);
    expect(codes(plan)).toContain(PLAN_ERROR.DAY_INFEASIBLE);
  });
});

describe('2 (B2). không FEW_ACTIVITIES giả cho ngày đến/về ngắn; nhất quán 1/2/4 ngày', () => {
  it('3 ca tái hiện của kiểm thử không còn FEW_ACTIVITIES', () => {
    const a = gen({ days: 2, pace: 'relaxed', departTime: '10:00', hotel: HOTEL_LD });
    const b = gen({ days: 4, pace: 'packed', arriveTime: '21:00' });
    const c = gen({ days: 3, pace: 'normal', arriveTime: '17:30' });
    for (const p of [a, b, c]) {
      expect(codes(p)).not.toContain(PLAN_ERROR.FEW_ACTIVITIES);
      expect(p.status).toBe('ok');
      expect(validatePlan(p, PLACES)).toEqual([]);
    }
  });

  it('đến 21:00: ngày 1 rỗng như nhau ở 2/4 ngày (ok, có ghi chú), 1 ngày → failed NO_TIME_WINDOW', () => {
    for (const pace of ['relaxed', 'normal', 'packed'] as const) {
      for (const days of [2, 4]) {
        const p = gen({ days, pace, arriveTime: '21:00' });
        expect(p.status, `${pace} ${days}`).toBe('ok');
        expect(p.days[0].items).toEqual([]);
        expect(p.warnings.some((w) => w.startsWith('Ngày 1: đến lúc 21:00'))).toBe(true);
      }
      const one = gen({ days: 1, pace, arriveTime: '21:00' });
      expect(one.status).toBe('failed');
      expect(codes(one)).toEqual([PLAN_ERROR.NO_TIME_WINDOW]);
    }
  });

  it('trong ma trận T11 (có giờ đến/về) không có FEW_ACTIVITIES ở ngày đến/về', () => {
    for (const { r, plan } of MATRIX)
      for (const e of plan.errors ?? []) {
        if (e.code !== PLAN_ERROR.FEW_ACTIVITIES) continue;
        const day = Number(/Ngày (\d+)/.exec(e.message)![1]);
        const cut = (day === 1 && r.arriveTime) || (day === r.days && r.departTime);
        expect(cut, `${JSON.stringify(r)} → ${e.message}`).toBeFalsy();
      }
  });
});

describe('3 (B3). khoảng trống đầu/cuối ngày đến/về thành freeSlot', () => {
  it('1 ngày relaxed 09:30–18:00: có freeSlot cuối ngày kết thúc trước giờ phải về', () => {
    const p = gen({ pace: 'relaxed', arriveTime: '09:30', departTime: '18:00' });
    const d = p.days[0];
    const last = d.items[d.items.length - 1];
    const back = travelMinutes(P(last.placeId), city.center, city);
    const slot = d.freeSlots!.find((f) => f.start === last.end)!;
    expect(slot).toBeDefined();
    expect(toMin(slot.end)).toBe(18 * 60 - back);
    expect(slot.minutes).toBe(toMin(slot.end) - toMin(slot.start));
    expect(slot.label).toBe('Nghỉ/tự do');
  });

  it('ma trận: mọi khoảng đầu ngày đến / cuối ngày về ≥90\' (relaxed ≥60\') đều có freeSlot khớp giờ', () => {
    let lead = 0;
    let trail = 0;
    for (const { r, plan } of MATRIX) {
      const thr = r.pace === 'relaxed' ? 60 : 90;
      const hotel = r.hotel ?? city.center;
      plan.days.forEach((d, i) => {
        if (!d.items.length) return;
        const slots = d.freeSlots ?? [];
        for (const f of slots) {
          expect(f.minutes).toBe(toMin(f.end) - toMin(f.start));
          for (const it of d.items) expect(toMin(it.start) < toMin(f.end) && toMin(it.end) > toMin(f.start)).toBe(false);
        }
        if (i === 0 && r.arriveTime) {
          const start = Math.max(toMin(r.arriveTime), r.pace === 'relaxed' ? 480 : 420);
          const leave = toMin(d.items[0].start) - d.items[0].travelMinFromPrev;
          if (leave - start >= thr) {
            lead++;
            expect(slots.some((f) => toMin(f.start) === start && toMin(f.end) === leave)).toBe(true);
          }
        }
        if (i === plan.days.length - 1 && r.departTime) {
          const last = d.items[d.items.length - 1];
          const leaveBy = toMin(r.departTime) - travelMinutes(P(last.placeId), hotel, city);
          if (leaveBy - toMin(last.end) >= thr) {
            trail++;
            expect(slots.some((f) => f.start === last.end && toMin(f.end) === leaveBy)).toBe(true);
          }
        }
      });
    }
    expect(lead + trail).toBeGreaterThan(0);
  });
});

describe('4. săn mây/bình minh chỉ khi thích hoặc ghim; tối đa 1 ngày (packed 2, không liền nhau); không ngày về / ngày đến', () => {
  it('không thích săn mây/bình minh, không ghim → không dậy sớm ở mọi pace', () => {
    for (const { r, plan } of MATRIX.filter((m) => m.r.interests.length === 0)) {
      expect(sunriseDayIdx(plan), JSON.stringify(r)).toEqual([]);
      for (const d of plan.days) for (const it of d.items) expect(toMin(it.start)).toBeGreaterThanOrEqual(7 * 60);
    }
  });

  it('thích săn mây: normal/relaxed ≤1 ngày, packed ≤2 ngày không liền nhau; không ngày về; không ngày đến có arriveTime', () => {
    let total = 0;
    for (const { r, plan } of MATRIX.filter((m) => m.r.interests.length > 0)) {
      const sd = sunriseDayIdx(plan);
      total += sd.length;
      expect(sd.length).toBeLessThanOrEqual(r.pace === 'packed' ? 2 : 1);
      for (let k = 1; k < sd.length; k++) expect(sd[k] - sd[k - 1]).toBeGreaterThan(1);
      if (r.days > 1) expect(sd).not.toContain(r.days);
      if (r.arriveTime) expect(sd).not.toContain(1);
    }
    expect(total).toBeGreaterThan(0);
  });

  it('packed 5 ngày thích săn mây (KS phía Đông): đúng 2 ngày, không liền nhau', () => {
    const p = gen({ days: 5, pace: 'packed', interests: ['săn mây'], hotel: HOTEL_EAST });
    const sd = sunriseDayIdx(p);
    expect(sd).toHaveLength(2);
    expect(sd[1] - sd[0]).toBeGreaterThan(1);
  });

  it('xe đêm đến 05:00 (thích bình minh): ngày 1 không săn; ghim Horizon không cần sở thích vẫn được xếp lúc bình minh', () => {
    const night = gen({ days: 3, arriveTime: '05:00', interests: ['bình minh'] });
    expect(sunriseDayIdx(night)).not.toContain(1);
    expect(night.days[0].items[0] && toMin(night.days[0].items[0].start)).toBeGreaterThanOrEqual(7 * 60);
    const pin = gen({ days: 2, lockedIds: ['dl-horizon-coffee'] });
    const it = pin.days.flatMap((d) => d.items).find((i) => i.placeId === 'dl-horizon-coffee')!;
    const [s, e] = BEST_TIME_START.sunrise;
    expect(toMin(it.start)).toBeGreaterThanOrEqual(s);
    expect(toMin(it.start)).toBeLessThanOrEqual(e);
    expect(sunriseDayIdx(pin)).toEqual([1]); // không vào ngày về (ngày 2)
  });
});

describe('5. chặng sunrise đầu ngày được tới 55\' (kèm warning); chặng khác vẫn ≤45\'', () => {
  it('KS gần chợ → Cà phê săn mây Cầu Đất (>45\', ≤55\'): được xếp, có warning + note; chặng khác ≤45\'', () => {
    const leg = travelMinutes(HOTEL_CHO, P('dl-cafe-san-may-cau-dat'), city);
    expect(leg).toBeGreaterThan(45);
    expect(leg).toBeLessThanOrEqual(SUNRISE_MAX_LEG_MIN);
    const p = gen({ days: 3, hotel: HOTEL_CHO, interests: ['săn mây'] });
    expect(validatePlan(p, PLACES)).toEqual([]);
    expect(p.status).toBe('ok');
    const day = p.days.find((d) => d.items[0]?.placeId === 'dl-cafe-san-may-cau-dat')!;
    expect(day).toBeDefined();
    expect(day.items[0].travelMinFromPrev).toBe(leg);
    expect(day.items[0].note).toContain('ngoại lệ');
    expect(p.warnings.some((w) => w.includes(`Ngày ${day.day}: chặng từ khách sạn`) && w.includes('55'))).toBe(true);
    for (const d of p.days) d.items.slice(d === day ? 1 : 0).forEach((i) => expect(i.travelMinFromPrev).toBeLessThanOrEqual(45));
  });

  it('ma trận: chặng >45\' chỉ có ở mục đầu ngày là điểm bình minh, và ≤55\'', () => {
    for (const { plan } of MATRIX)
      for (const d of plan.days)
        d.items.forEach((i, k) => {
          if (i.travelMinFromPrev <= 45) return;
          expect(k).toBe(0);
          expect(P(i.placeId).bestTime).toBe('sunrise');
          expect(i.travelMinFromPrev).toBeLessThanOrEqual(SUNRISE_MAX_LEG_MIN);
        });
  });

  it('validatePlan vẫn bắt chặng >45\' nếu không phải điểm bình minh đầu ngày', () => {
    const p = gen({ days: 3, hotel: HOTEL_CHO, interests: ['săn mây'] });
    const bad = structuredClone(p);
    const d = bad.days.find((x) => x.items[0]?.placeId === 'dl-cafe-san-may-cau-dat')!;
    d.items[0] = { ...d.items[0], placeId: 'dl-doi-che-cau-dat', start: '07:00', end: '09:00' };
    expect(validatePlan(bad, PLACES).some((e) => e.includes("> 45'"))).toBe(true);
  });
});

describe('6. ghi chú an toàn cho mục trước 06:00', () => {
  it('mọi mục bắt đầu (hoặc rời KS) trước 06:00 có note an toàn + warning ngày đó', () => {
    let n = 0;
    for (const { plan } of MATRIX)
      for (const d of plan.days)
        d.items.forEach((i, k) => {
          const leave = toMin(i.start) - (k === 0 ? i.travelMinFromPrev : 0);
          if (leave >= 6 * 60) return;
          n++;
          expect(i.note).toContain(SAFETY_NOTE);
          expect(i.note).toMatch(/taxi/);
          expect(plan.warnings).toContain(`Ngày ${d.day}: ${SAFETY_NOTE}.`);
        });
    expect(n).toBeGreaterThan(0);
    expect(SAFETY_NOTE).toMatch(/đèo tối/);
    expect(SAFETY_NOTE).toMatch(/sương mù/);
    expect(SAFETY_NOTE).toMatch(/12–15°C/);
  });
});

describe('7. chống trùng địa điểm thực tế (sameAs)', () => {
  it('dữ liệu: khu ẩm thực chợ đêm ≡ chợ đêm (cùng tọa độ), nhóm đối xứng', () => {
    expect(P('dl-am-thuc-cho-dem').sameAs).toContain('dl-cho-dem-da-lat');
    expect(P('dl-cho-dem-da-lat').sameAs).toContain('dl-am-thuc-cho-dem');
    expect(GROUP.get('dl-am-thuc-cho-dem')).toBe(GROUP.get('dl-cho-dem-da-lat'));
    for (const p of PLACES)
      for (const q of p.sameAs ?? []) expect(travelMinutes(p, P(q), city)).toBeLessThanOrEqual(10);
  });

  it('ghim ăn tối khu chợ đêm → chợ đêm không xuất hiện ở slot khác trong chuyến (5 ngày packed)', () => {
    const p = gen({ days: 5, pace: 'packed', lockedIds: ['dl-am-thuc-cho-dem'] });
    const ids = p.days.flatMap((d) => d.items.map((i) => i.placeId));
    expect(ids).toContain('dl-am-thuc-cho-dem');
    expect(ids).not.toContain('dl-cho-dem-da-lat');
    expect(validatePlan(p, PLACES)).toEqual([]);
  });

  it('ghim cả hai điểm cùng nhóm → chỉ xếp 1, có cảnh báo, không lỗi validate', () => {
    const p = gen({ days: 2, pace: 'packed', lockedIds: ['dl-am-thuc-cho-dem', 'dl-cho-dem-da-lat'] });
    const ids = p.days.flatMap((d) => d.items.map((i) => i.placeId));
    expect(ids.filter((id) => id === 'dl-am-thuc-cho-dem' || id === 'dl-cho-dem-da-lat')).toHaveLength(1);
    expect(p.warnings.some((w) => w.includes('cùng địa điểm'))).toBe(true);
    expect(validatePlan(p, PLACES)).toEqual([]);
  });

  it('validatePlan bắt 2 điểm cùng nhóm sameAs ở 2 slot khác nhau', () => {
    const p = gen({ days: 2, pace: 'packed', lockedIds: ['dl-am-thuc-cho-dem'] });
    const bad = structuredClone(p);
    const d = bad.days.find((x) => x.items.some((i) => i.placeId === 'dl-am-thuc-cho-dem'))!;
    const other = bad.days.find((x) => x !== d)!;
    const k = other.items.findIndex((i) => !i.meal);
    other.items[k] = { ...other.items[k], placeId: 'dl-cho-dem-da-lat' };
    expect(validatePlan(bad, PLACES).some((e) => e.includes('sameAs'))).toBe(true);
  });
});

describe('8. hoạt động tối theo pace (xem thêm quality §4)', () => {
  it('mọi pace: không có hoạt động KHÔNG ghim nào bắt đầu ≥18:00 trước bữa tối (không lách bằng ăn tối muộn)', () => {
    for (const { r, plan } of MATRIX)
      for (const d of plan.days) {
        const k = d.items.findIndex((i) => i.meal === 'dinner');
        const before = k < 0 ? d.items : d.items.slice(0, k);
        for (const it of before) if (!it.meal) expect(toMin(it.start), JSON.stringify(r)).toBeLessThan(18 * 60);
        if (r.pace === 'relaxed') expect(k < 0 ? [] : d.items.slice(k + 1)).toEqual([]);
      }
  });

  it('slot tối tính vào giới hạn pace (relaxed 4, normal 5, packed 6)', () => {
    const N = { relaxed: 4, normal: 5, packed: 6 } as const;
    for (const { r, plan } of MATRIX) for (const d of plan.days) expect(acts(d).length).toBeLessThanOrEqual(N[r.pace!]);
  });
});

describe('9. khung hoàng hôn 16:15–17:00, còn ở đó tới ≥17:15', () => {
  it('Lululola: mở 07:00–22:00 mọi ngày; khi được xếp thì bắt đầu 16:15–17:00 và kết thúc ≥17:15', () => {
    const lulu = P('dl-lululola-coffee');
    expect(lulu.bestTime).toBe('sunset');
    expect(lulu.openingHours).toHaveLength(7);
    const p = gen({ days: 2, lockedIds: ['dl-lululola-coffee'] });
    const it = p.days.flatMap((d) => d.items).find((i) => i.placeId === 'dl-lululola-coffee')!;
    expect(toMin(it.start)).toBeGreaterThanOrEqual(16 * 60 + 15);
    expect(toMin(it.start)).toBeLessThanOrEqual(17 * 60);
    expect(toMin(it.end)).toBeGreaterThanOrEqual(SUNSET_STAY_UNTIL);
    expect(it.note).toContain('hoàng hôn');
  });

  it('mọi mục sunset trong ma trận đúng khung; điểm sunset ngắn (30\') phải bắt đầu ≥16:45', () => {
    for (const { plan } of MATRIX)
      for (const d of plan.days)
        for (const i of d.items) {
          if (i.meal || P(i.placeId).bestTime !== 'sunset') continue;
          expect(toMin(i.start)).toBeGreaterThanOrEqual(16 * 60 + 15);
          expect(toMin(i.start)).toBeLessThanOrEqual(17 * 60);
          expect(toMin(i.end)).toBeGreaterThanOrEqual(SUNSET_STAY_UNTIL);
        }
    const short = { ...P('dl-ho-dankia-suoi-vang'), durationMin: 30 };
    expect(activityWindows(short, 1, 30)).toEqual([[16 * 60 + 45, 17 * 60 + 30]]);
  });
});

describe('10. ghim id không tồn tại; giờ về quá sớm', () => {
  it('lockedIds id lạ → warning + LOCKED_NOT_FOUND, status partial, lịch vẫn hợp lệ', () => {
    const p = gen({ days: 2, lockedIds: ['khong-ton-tai'] });
    expect(p.status).toBe('partial');
    expect(codes(p)).toEqual([PLAN_ERROR.LOCKED_NOT_FOUND]);
    expect(p.warnings.some((w) => w.includes('khong-ton-tai'))).toBe(true);
    expect(p.days).toHaveLength(2);
    expect(validatePlan(p, PLACES)).toEqual([]);
  });

  it('{days:2, departTime:"06:00"} → ngày 2 rỗng, có ghi chú giờ về quá sớm, status ok', () => {
    const p = gen({ days: 2, departTime: '06:00' });
    expect(p.status).toBe('ok');
    expect(p.days[1].items).toEqual([]);
    expect(p.warnings.some((w) => w.startsWith('Ngày 2: giờ về 06:00 quá sớm'))).toBe(true);
    expect(validatePlan(p, PLACES)).toEqual([]);
  });
});

describe('hiệu năng', () => {
  it('5 ngày packed (thích săn mây) < 2000 ms', () => {
    const t = performance.now();
    const p = gen({ days: 5, pace: 'packed', interests: ['săn mây', 'chợ đêm'], hotel: HOTEL_CHO });
    expect(performance.now() - t).toBeLessThan(2000);
    expect(p.days).toHaveLength(5);
  });
});
