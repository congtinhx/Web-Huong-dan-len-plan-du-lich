import { describe, expect, it } from 'vitest';
import { loadPlaces } from '@/lib/data';
import type { TripRequest } from '@/lib/types';
import { generatePlan, PACE_COUNT, validatePlan } from './index';
import { MAX_ACTIVITIES_PER_DAY } from './time';

/**
 * T9a mục 4: kiểm thử T5 thấy plan packed có 9 mục/ngày. Ràng buộc "≤7 điểm/ngày" tính ĐIỂM THAM QUAN
 * (mục không phải bữa ăn); bữa sáng/trưa/tối là mục `meal`, còn "Nghỉ/tự do" là `freeSlots` (không phải mục).
 * Test khẳng định: 9 mục = 3 bữa + 6 điểm (= PACE_COUNT.packed), và trên ma trận rộng mọi ngày ≤7 điểm.
 */
const places = loadPlaces('da-lat');
const HOTELS = [
  { lat: 11.942, lng: 108.439, name: 'gần chợ' },
  { lat: 11.95, lng: 108.47, name: 'phía Đông' },
  { lat: 12.004, lng: 108.426, name: 'Lạc Dương' },
  { lat: 11.905, lng: 108.44, name: 'Tuyền Lâm' },
  { lat: 11.96, lng: 108.49, name: 'Trại Mát' },
];
const INTERESTS = ['song-ao', 'check-in', 'chill', 'san-may', 'dem', 'an-vat', 'thien-nhien'];
const acts = (items: { meal?: string }[]) => items.filter((i) => !i.meal).length;

describe('T9a: ≤7 điểm tham quan/ngày (không tính bữa ăn, Nghỉ/tự do)', () => {
  it('MAX_ACTIVITIES_PER_DAY = 7 và trần mọi pace ≤ 7', () => {
    expect(MAX_ACTIVITIES_PER_DAY).toBe(7);
    for (const n of Object.values(PACE_COUNT)) expect(n).toBeLessThanOrEqual(MAX_ACTIVITIES_PER_DAY);
  });

  it('5 ngày packed (ca kiểm thử báo 9 mục/ngày): 9 mục = 3 bữa + 6 điểm', () => {
    let nine = 0;
    for (const hotel of HOTELS) {
      for (let seed = 1; seed <= 5; seed++) {
        const req: TripRequest = {
          city: 'da-lat', days: 5, people: 4, budget: 'high', pace: 'packed', startDate: '2026-12-04',
          interests: INTERESTS.slice(0, 3 + (seed % 5)), hotel, arriveTime: '06:00', departTime: '22:00',
        };
        const plan = generatePlan(req, places, { seed });
        expect(validatePlan(plan, places)).toEqual([]);
        for (const d of plan.days) {
          const meals = d.items.filter((i) => i.meal).length;
          expect(meals).toBeLessThanOrEqual(3);
          expect(acts(d.items)).toBeLessThanOrEqual(PACE_COUNT.packed);
          expect(acts(d.items)).toBeLessThanOrEqual(MAX_ACTIVITIES_PER_DAY);
          // freeSlots ("Nghỉ/tự do") không nằm trong items
          for (const f of d.freeSlots ?? []) expect(d.items.some((i) => i.start === f.start && i.end === f.end)).toBe(false);
          if (d.items.length === 9) {
            nine++;
            expect(meals).toBe(3);
            expect(acts(d.items)).toBe(6);
          }
        }
      }
    }
    expect(nine).toBeGreaterThan(0); // tái hiện đúng ca "9 mục/ngày"
  }, 60_000); // 25 plan 5 ngày packed; máy bận khi chạy song song toàn bộ suite

  it('ma trận mọi pace × 1–5 ngày × khách sạn × giờ đến/về × có ghim: mọi ngày ≤7 điểm, ≤ pace (+ghim)', () => {
    const LOCKS = [undefined, ['dl-ho-xuan-huong', 'dl-cho-dem-da-lat', 'dl-langbiang']];
    let maxSeen = 0;
    let n = 0;
    for (const pace of ['relaxed', 'normal', 'packed'] as const) {
      for (let days = 1; days <= 5; days++) {
        for (const [hi, hotel] of HOTELS.entries()) {
          for (const lockedIds of LOCKS) {
            const req: TripRequest = {
              city: 'da-lat', days, people: 2, budget: 'mid', pace, interests: INTERESTS.slice(hi, hi + 3), hotel,
              ...(lockedIds ? { lockedIds } : {}),
              ...(hi % 2 ? { arriveTime: '09:30', departTime: '18:00' } : {}),
            };
            const plan = generatePlan(req, places, { seed: days * 10 + hi });
            n++;
            for (const d of plan.days) {
              const a = acts(d.items);
              maxSeen = Math.max(maxSeen, a);
              expect(a, `${pace} ${days}d ${hotel.name} ngày ${d.day}`).toBeLessThanOrEqual(MAX_ACTIVITIES_PER_DAY);
              const lockedHere = d.items.filter((i) => !i.meal && lockedIds?.includes(i.placeId)).length;
              expect(a).toBeLessThanOrEqual(Math.max(PACE_COUNT[pace], lockedHere));
            }
          }
        }
      }
    }
    expect(n).toBe(150);
    expect(maxSeen).toBeLessThanOrEqual(MAX_ACTIVITIES_PER_DAY);
  }, 60_000);
});
