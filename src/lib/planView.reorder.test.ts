import { describe, expect, it } from 'vitest';
import type { DayPlan, Place } from '@/lib/types';
import { reorderDay } from './planView';

const place = (id: string, lat: number, lng: number, extra: Partial<Place> = {}): Place => ({
  id, name: id, city: 'da-lat', area: 'trung-tam', category: 'sight', tags: [], lat, lng,
  priceLevel: 0, durationMin: 60, openingHours: [], description: '', needsVerification: true, ...extra,
});
const known: Record<string, Place> = {
  a: place('a', 11.94, 108.44),
  b: place('b', 11.95, 108.45),
  c: place('c', 11.94, 108.441, { openingHours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day: d, open: '17:00', close: '22:00' })) }),
};
const day: DayPlan = {
  day: 1, date: '2026-12-05', area: 'trung-tam', totalTravelMin: 30,
  items: [
    { placeId: 'a', start: '08:00', end: '09:00', travelMinFromPrev: 10 },
    { placeId: 'b', start: '09:15', end: '10:15', travelMinFromPrev: 15 },
    { placeId: 'c', start: '17:00', end: '18:00', travelMinFromPrev: 5 },
  ],
  freeSlots: [{ start: '10:15', end: '17:00', minutes: 405, label: 'Nghỉ/tự do' }],
};

describe('reorderDay', () => {
  it('giữ nguyên khi from = to hoặc chỉ số sai', () => {
    expect(reorderDay(day, 1, 1, known, { city: 'da-lat' }).day).toBe(day);
    expect(reorderDay(day, 0, 9, known, { city: 'da-lat' }).day).toBe(day);
  });

  it('đổi thứ tự, giữ thời lượng, giờ tăng dần, bỏ freeSlots, không sửa object gốc', () => {
    const { day: out, conflicts } = reorderDay(day, 1, 0, known, { city: 'da-lat' });
    expect(out.items.map((i) => i.placeId)).toEqual(['b', 'a', 'c']);
    expect(out.items[0].start).toBe('08:00');
    expect(out.items[0].end).toBe('09:00');
    expect(out.items[0].travelMinFromPrev).toBe(0);
    expect(out.items[1].travelMinFromPrev).toBeGreaterThan(0);
    expect(out.freeSlots).toBeUndefined();
    expect(conflicts).toEqual([]);
    expect(day.items[0].placeId).toBe('a');
    expect(day.freeSlots).toHaveLength(1);
  });

  it('chờ tới giờ mở cửa khi biết ngày', () => {
    const { day: out } = reorderDay(day, 2, 0, known, { city: 'da-lat' });
    expect(out.items[0].placeId).toBe('c');
    expect(out.items[0].start).toBe('17:00');
  });

  it('có khách sạn: tính chặng từ khách sạn và chặng quay về', () => {
    const hotel = { lat: 11.93, lng: 108.43 };
    const { day: out } = reorderDay(day, 0, 1, known, { city: 'da-lat', hotel });
    expect(out.items[0].placeId).toBe('b');
    expect(out.items[0].travelMinFromPrev).toBeGreaterThan(0);
    const sum = out.items.reduce((s, i) => s + i.travelMinFromPrev, 0);
    expect(out.totalTravelMin).toBeGreaterThan(sum);
  });
});

describe('applyManualOrder: giữ thứ tự kéo thả sau khi xếp lại', () => {
  it('áp lại thứ tự nếu ngày vẫn đúng các điểm; khác điểm → null', async () => {
    const { applyManualOrder } = await import('./planView');
    const { generatePlan } = await import('@/lib/planner');
    const { loadPlaces } = await import('@/lib/data');
    const PL = loadPlaces('da-lat');
    const known = Object.fromEntries(PL.map((p) => [p.id, p]));
    const plan = generatePlan(
      { city: 'da-lat', days: 1, people: 2, budget: 'mid', interests: [], startDate: '2026-12-04' },
      PL,
      { now: new Date('2026-11-29T03:00:00Z') },
    );
    const day = plan.days[0];
    const ids = day.items.map((i) => i.placeId);
    const wanted = [...ids].reverse();
    const r = applyManualOrder(day, wanted, known, { city: 'da-lat' })!;
    expect(r.day.items.map((i) => i.placeId)).toEqual(wanted);
    expect(applyManualOrder(day, ids, known, { city: 'da-lat' })!.day).toBe(day);
    expect(applyManualOrder(day, ids.slice(1), known, { city: 'da-lat' })).toBeNull();
    expect(applyManualOrder(day, [...ids.slice(1), 'dl-khac'], known, { city: 'da-lat' })).toBeNull();
  });
});
