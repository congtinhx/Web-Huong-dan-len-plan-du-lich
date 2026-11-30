import { describe, expect, it } from 'vitest';
import { buildPlanBody } from './planBody';

const form = { city: 'da-lat', days: 3, people: 2, pace: 'normal' as const, budget: 'mid' as const, interests: [], arriveTime: '' };

describe('buildPlanBody', () => {
  it('có câu tự do, không chỉnh gì → không gửi request (không đè people/days parse từ text)', () => {
    const b = buildPlanBody(' Đà Lạt 2 ngày 4 người ', form, []);
    expect(b).toEqual({ text: 'Đà Lạt 2 ngày 4 người', seed: 1 });
    expect(b.request).toBeUndefined();
  });
  it('có câu tự do + chỉnh vài ô → chỉ gửi ô đã chỉnh', () => {
    const b = buildPlanBody('Đà Lạt 4 người', form, ['days', 'budget']);
    expect(b.request).toEqual({ days: 3, budget: 'mid' });
    expect(b.request).not.toHaveProperty('people');
  });
  it('ô đã chỉnh nhưng rỗng (giờ đến xoá trắng) → không gửi', () => {
    expect(buildPlanBody('x', form, ['arriveTime'])).toEqual({ text: 'x', seed: 1 });
  });
  it('không có câu → gửi đủ form (bỏ trường rỗng)', () => {
    const b = buildPlanBody('  ', form, [], 5);
    expect(b.text).toBeUndefined();
    expect(b.seed).toBe(5);
    expect(b.request).toEqual({ city: 'da-lat', days: 3, people: 2, pace: 'normal', budget: 'mid', interests: [] });
  });
});
