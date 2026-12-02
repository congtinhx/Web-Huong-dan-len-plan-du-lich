import { describe, expect, it } from 'vitest';
import { encodePlan, decodePlan } from '@/lib/store/urlCodec';
import type { Place, Plan } from '@/lib/types';
import { extraWarnings, friendlyError, humanizeMessage, nextRequestLists, sanitizePlan, timeline } from './planView';

const place = (id: string, name: string): Place => ({
  id, name, city: 'da-lat', area: 'trung-tam', category: 'sight', tags: [], lat: 11.94, lng: 108.44,
  priceLevel: 0, durationMin: 60, openingHours: [], description: '', needsVerification: true,
});
const known = { 'dl-a': place('dl-a', 'Hồ Xuân Hương'), 'dl-b': place('dl-b', 'Chợ Đà Lạt') };

const plan: Plan = {
  request: { city: 'da-lat', days: 1, people: 2, budget: 'mid', interests: [] },
  createdAt: '2026-11-29T00:00:00.000Z',
  warnings: ['Điểm ghim dl-a không tồn tại', 'Ngày 1 thiếu'],
  errors: [{ code: 'DAY_INFEASIBLE', message: 'Ngày 1 thiếu' }],
  status: 'partial',
  days: [
    {
      day: 1, area: 'trung-tam', totalTravelMin: 20,
      items: [
        { placeId: 'dl-a', start: '08:00', end: '09:00', travelMinFromPrev: 10 },
        { placeId: 'dl-da-xoa', start: '09:10', end: '10:00', travelMinFromPrev: 5 },
        { placeId: 'dl-b', start: '13:00', end: '14:00', travelMinFromPrev: 5, note: 'Nghỉ/tự do ~180 phút' },
      ],
      freeSlots: [{ start: '10:00', end: '13:00', minutes: 180, label: 'Nghỉ/tự do', suggestionIds: ['dl-b', 'dl-khong-co'] }],
    },
  ],
};

describe('sanitizePlan', () => {
  it('bỏ mục có placeId không còn tồn tại và báo lại, gợi ý lạ bị lọc', () => {
    const r = sanitizePlan(plan, known);
    expect(r.missingIds).toEqual(['dl-da-xoa']);
    expect(r.plan.days[0].items.map((i) => i.placeId)).toEqual(['dl-a', 'dl-b']);
    expect(r.plan.days[0].freeSlots![0].suggestionIds).toEqual(['dl-b']);
    expect(plan.days[0].items).toHaveLength(3); // không sửa object gốc
  });
  it('link url-mode: decode → sanitize vẫn hiển thị được phần còn lại', () => {
    const decoded = decodePlan(encodePlan(plan));
    expect(decoded).not.toBeNull();
    const r = sanitizePlan(decoded!, known);
    expect(r.missingIds).toEqual(['dl-da-xoa']);
    expect(r.plan.days[0].items).toHaveLength(2);
  });
});

describe('timeline', () => {
  it('trộn mục và Nghỉ/tự do theo giờ', () => {
    const t = timeline(plan.days[0]);
    expect(t.map((e) => e.kind)).toEqual(['item', 'item', 'free', 'item']);
    expect(t[2].start).toBe('10:00');
  });
});

describe('thông điệp', () => {
  it('đổi id thành tên, giữ id lạ', () => {
    expect(humanizeMessage('Điểm ghim dl-a không tồn tại', known)).toBe('Điểm ghim “Hồ Xuân Hương” không tồn tại');
    expect(humanizeMessage('tag khu-vuc', known)).toBe('tag khu-vuc');
  });
  it('lỗi thân thiện + cảnh báo không trùng lỗi', () => {
    expect(friendlyError({ code: 'DAY_INFEASIBLE', message: 'x' }, known).title).toMatch(/không xếp đủ/);
    expect(friendlyError({ code: 'LA', message: 'x' }, known).title).toBe('Có lỗi khi lên lịch.');
    expect(extraWarnings(plan)).toEqual(['Điểm ghim dl-a không tồn tại']);
  });
  it('nextRequestLists: loại thắng khóa, giữ 40 điểm loại mới nhất, báo các điểm được trả lại', () => {
    const r = nextRequestLists(['a', 'b', 'a'], ['b', ...Array.from({ length: 60 }, (_, i) => `x${i}`)]);
    expect(r.lockedIds).toEqual(['a', 'b'].filter((id) => !r.excludedIds.includes(id)));
    expect(r.excludedIds).toHaveLength(40);
    expect(r.excludedIds.at(-1)).toBe('x59');
    expect(r.released).toHaveLength(21);
    expect(r.released[0]).toBe('b');
    expect(nextRequestLists([], ['a']).released).toEqual([]);
  });
});
