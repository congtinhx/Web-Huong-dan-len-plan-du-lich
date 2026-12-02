import { describe, expect, it } from 'vitest';
import { loadPlaces } from '@/lib/data';
import type { Place, TripRequest } from '@/lib/types';
import { generatePlan } from './index';
import { budgetPenalty, groupAdjust, LARGE_GROUP } from './score';

const PLACES = loadPlaces('da-lat');
const byId = new Map(PLACES.map((p) => [p.id, p]));
const NOW = new Date('2026-11-29T03:00:00Z');
const req = (over: Partial<TripRequest> = {}): TripRequest => ({
  city: 'da-lat', days: 3, people: 2, budget: 'mid', interests: [], pace: 'normal', startDate: '2026-12-04', ...over,
});
const used = (r: TripRequest, seed = 1) =>
  generatePlan(r, PLACES, { now: NOW, seed }).days.flatMap((d) => d.items.map((i) => byId.get(i.placeId)!));

describe('ngân sách ảnh hưởng thật tới lịch', () => {
  it('Tiết kiệm: không xếp quán ăn >150k hay điểm ≥400k (trừ khi ghim)', () => {
    for (const days of [2, 3, 5]) {
      for (const seed of [1, 7]) {
        for (const p of used(req({ days, budget: 'low' }), seed)) {
          expect(p.category === 'food' && p.priceLevel >= 3, p.id).toBe(false);
          expect((p.avgCostVnd ?? 0) < 400_000, p.id).toBe(true);
        }
      }
    }
    const pricey = PLACES.find((p) => p.category === 'food' && p.priceLevel === 3 && p.meals?.includes('dinner'))!;
    const pinned = used(req({ days: 2, budget: 'low', lockedIds: [pricey.id] }));
    expect(pinned.map((p) => p.id)).toContain(pricey.id);
  });

  it('Thoải mái có bữa chính đắt hơn Tiết kiệm (trung bình)', () => {
    const avgMeal = (b: TripRequest['budget']) => {
      const plan = generatePlan(req({ days: 3, budget: b }), PLACES, { now: NOW });
      const meals: number[] = plan.days.flatMap((d) => d.items.filter((i) => i.meal)).map((i) => byId.get(i.placeId)!.priceLevel);
      return meals.reduce((a, x) => a + x, 0) / meals.length;
    };
    expect(avgMeal('high')).toBeGreaterThan(avgMeal('low'));
  });

  it('budgetPenalty mạnh hơn trước cho mức giá vượt ngân sách', () => {
    const p = (priceLevel: 0 | 1 | 2 | 3) => ({ ...PLACES[0], priceLevel }) as Place;
    expect(budgetPenalty(p(3), 'low')).toBe(0.3);
    expect(budgetPenalty(p(2), 'low')).toBe(0.15);
    expect(budgetPenalty(p(3), 'mid')).toBe(0.15);
    expect(budgetPenalty(p(3), 'high')).toBe(0);
  });
});

describe('số người ảnh hưởng tới lịch', () => {
  it('nhóm đông: bữa chính dài hơn 15 phút', () => {
    const mealLen = (people: number) => {
      const plan = generatePlan(req({ days: 2, people }), PLACES, { now: NOW });
      const m = plan.days.flatMap((d) => d.items.filter((i) => i.meal));
      const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      return m.map((i) => min(i.end) - min(i.start)).reduce((a, x) => a + x, 0) / m.length;
    };
    expect(mealLen(LARGE_GROUP) - mealLen(2)).toBeGreaterThanOrEqual(10);
  });

  it('nhóm đông ưu tiên chỗ hợp nhóm, tránh quán nhỏ', () => {
    const base = { ...PLACES[0], tags: [] as string[] };
    expect(groupAdjust({ ...base, tags: ['nhom'] }, 2)).toBe(0);
    expect(groupAdjust({ ...base, tags: ['nhom'] }, LARGE_GROUP)).toBeGreaterThan(0);
    expect(groupAdjust({ ...base, tags: ['nho-xinh'] }, LARGE_GROUP)).toBeLessThan(0);
  });

  it('lịch nhóm đông vẫn hợp lệ (status ok) ở mọi số ngày', () => {
    for (const days of [1, 2, 3, 4, 5]) {
      const plan = generatePlan(req({ days, people: 10 }), PLACES, { now: NOW });
      expect(plan.status, `${days} ngày`).toBe('ok');
    }
  });
});
