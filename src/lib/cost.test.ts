import { describe, expect, it } from 'vitest';
import { loadPlaces } from '@/lib/data';
import { generatePlan } from '@/lib/planner';
import { indexPlaces } from '@/lib/planView';
import type { Place, Plan } from '@/lib/types';
import { estimateDayCost, estimateTripCost, formatVnd, placeCostVnd } from './cost';

const p = (id: string, priceLevel: 0 | 1 | 2 | 3, avgCostVnd?: number): Place => ({
  id, name: id, city: 'da-lat', area: 'trung-tam', category: 'food', tags: [], lat: 11.94, lng: 108.44,
  priceLevel, durationMin: 60, openingHours: [], description: '', needsVerification: false, ...(avgCostVnd !== undefined ? { avgCostVnd } : {}),
});

describe('ước tính chi phí', () => {
  it('dùng avgCostVnd, thiếu thì suy từ priceLevel', () => {
    expect(placeCostVnd(p('a', 2, 70_000))).toBe(70_000);
    expect(placeCostVnd(p('b', 2))).toBe(100_000);
    expect(placeCostVnd(p('c', 0))).toBe(0);
    expect(placeCostVnd(undefined)).toBe(0);
  });

  it('theo người và cả nhóm; báo vượt mức ngân sách', () => {
    const known = indexPlaces([p('a', 2, 70_000), p('b', 3, 400_000)]);
    const day = { day: 1, area: 'trung-tam', totalTravelMin: 0, items: ['a', 'b'].map((id) => ({ placeId: id, start: '09:00', end: '10:00', travelMinFromPrev: 0 })) };
    expect(estimateDayCost(day, known, { people: 4, budget: 'low' })).toEqual({ day: 1, perPerson: 470_000, group: 1_880_000, overBudget: true });
    expect(estimateDayCost(day, known, { people: 4, budget: 'high' }).overBudget).toBe(false);
  });

  it('cả chuyến = tổng các ngày; nhiều người nhân theo số người', () => {
    const PLACES = loadPlaces('da-lat');
    const plan: Plan = generatePlan(
      { city: 'da-lat', days: 3, people: 5, budget: 'mid', interests: [], startDate: '2026-12-04' },
      PLACES,
      { now: new Date('2026-11-29T03:00:00Z') },
    );
    const c = estimateTripCost(plan, indexPlaces(PLACES));
    expect(c.days).toHaveLength(3);
    expect(c.perPerson).toBe(c.days.reduce((s, d) => s + d.perPerson, 0));
    expect(c.group).toBe(c.perPerson * 5);
    expect(c.perPerson).toBeGreaterThan(0);
  });

  it('định dạng', () => {
    expect(formatVnd(85_000)).toBe('85k');
    expect(formatVnd(1_250_000)).toBe('1,25 triệu');
    expect(formatVnd(0)).toBe('0đ');
  });
});
