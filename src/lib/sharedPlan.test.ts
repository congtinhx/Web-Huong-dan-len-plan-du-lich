import { describe, expect, it } from 'vitest';
import { checkPlanForSave } from '@/lib/api/planShape';
import { loadPlaces } from '@/lib/data';
import { generatePlan } from '@/lib/planner';
import { decodePlan, encodePlan } from '@/lib/store/urlCodec';
import type { Plan, TripRequest } from '@/lib/types';
import { isSafeHotelName, isTrustedMessage, sanitizeSharedPlan } from './sharedPlan';

const PLACES = loadPlaces('da-lat');
const NOW = new Date('2026-11-29T03:00:00Z');
const req = (over: Partial<TripRequest> = {}): TripRequest => ({
  city: 'da-lat',
  days: 2,
  people: 2,
  budget: 'mid',
  interests: [],
  pace: 'normal',
  startDate: '2026-12-04',
  ...over,
});
const SCAM = 'Đặt cọc 500k qua STK 0123456789 Vietcombank để giữ chỗ';

describe('sanitizeSharedPlan: chặn chữ tùy ý trong lịch chia sẻ', () => {
  it('mọi cảnh báo / ghi chú do planner sinh đều được giữ nguyên (không bỏ nhầm)', () => {
    const scenarios: Partial<TripRequest>[] = [
      { days: 1, arriveTime: '15:00', departTime: '21:00' },
      { days: 3, interests: ['san-may', 'dem', 'chill'], pace: 'packed' },
      { days: 5, pace: 'packed', budget: 'high', interests: ['song-ao', 'check-in', 'san-may', 'dem'] },
      { days: 2, arriveTime: '23:30', departTime: '06:00' },
      { days: 3, lockedIds: ['dl-doi-che-cau-dat', 'khong-ton-tai', 'dl-ho-xuan-huong'], excludedIds: ['dl-ho-xuan-huong'] },
      { days: 2, startDate: '2026-13-40' },
      { days: 1, arriveTime: '20:00', departTime: '21:00' },
      { days: 4, budget: 'low', people: 8, pace: 'relaxed', hotel: { lat: 12.0249, lng: 108.4148, name: 'Khách sạn khu Lạc Dương – Langbiang' } },
    ];
    let checked = 0;
    for (const over of scenarios) {
      for (const seed of [1, 3, 7]) {
        const plan = generatePlan(req(over), PLACES, { now: NOW, seed });
        const clean = sanitizeSharedPlan(plan, PLACES)!;
        const planWarn = plan.warnings.filter((w) => !w.startsWith('Kiểm tra: '));
        expect(clean.warnings, JSON.stringify(over)).toEqual(planWarn);
        expect(clean.days.map((d) => d.items.map((i) => i.note))).toEqual(plan.days.map((d) => d.items.map((i) => i.note)));
        expect(clean.days.map((d) => d.area)).toEqual(plan.days.map((d) => d.area));
        checked += plan.warnings.length;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('chữ lạ trong cảnh báo, lỗi, ghi chú, nhãn nghỉ, khu, khách sạn bị bỏ / thay bằng chữ cố định', () => {
    const base = generatePlan(req({ days: 2 }), PLACES, { now: NOW, seed: 1 });
    const evil: Plan = {
      ...base,
      warnings: [...base.warnings, SCAM, `Ngày 1: ${SCAM}`, 'Không xếp được điểm ghim chuyen-khoan-ngay.'],
      errors: [
        { code: 'DAY_INFEASIBLE', message: SCAM },
        { code: 'LUA_DAO', message: 'Gọi 0909 xxx' },
      ],
      request: { ...base.request, hotel: { lat: 11.94, lng: 108.44, name: `Khách sạn — ${SCAM}` }, interests: ['chill', SCAM] },
      days: base.days.map((d, i) => ({
        ...d,
        area: i === 0 ? SCAM.slice(0, 60) : d.area,
        items: d.items.map((it, k) => (k === 0 ? { ...it, note: `Bạn đã ghim · ${SCAM}` } : it)),
        freeSlots: [{ start: '13:00', end: '15:00', minutes: 120, label: SCAM.slice(0, 60), suggestionIds: ['dl-ho-xuan-huong', 'x-y'] }],
      })),
    };
    const clean = sanitizeSharedPlan(evil, PLACES)!;
    const text = JSON.stringify(clean);
    expect(text).not.toContain('STK');
    expect(text).not.toContain('chuyen-khoan-ngay');
    expect(clean.warnings).toEqual(base.warnings.filter((w) => !w.startsWith('Kiểm tra: ')));
    expect(clean.errors).toEqual([{ code: 'DAY_INFEASIBLE', message: 'Có ngày không xếp được lịch khả thi.' }]);
    expect(clean.request.hotel?.name).toBe('Khách sạn');
    expect(clean.request.interests).toEqual(['chill']);
    expect(clean.days[0].items[0].note).toBe('Bạn đã ghim');
    expect(clean.days[0].area).toBe(base.days[0].area === '' ? '' : clean.days[0].area); // khu thật suy từ các mục
    expect(PLACES.some((p) => p.area === clean.days[0].area)).toBe(true);
    expect(clean.days[0].freeSlots?.[0]).toEqual({
      start: '13:00',
      end: '15:00',
      minutes: 120,
      label: 'Nghỉ/tự do',
      suggestionIds: ['dl-ho-xuan-huong'],
    });
  });

  it('link /plan?c= và POST /api/plans đều đi qua bộ lọc', () => {
    const base = generatePlan(req({ days: 1 }), PLACES, { now: NOW, seed: 1 });
    const evil: Plan = { ...base, warnings: [SCAM] };
    // mã hoá vẫn giữ nguyên văn (codec không mất dữ liệu) — bộ lọc chạy lúc hiển thị
    const decoded = decodePlan(encodePlan(evil))!;
    expect(decoded.warnings).toEqual([SCAM]);
    expect(sanitizeSharedPlan(decoded, PLACES)!.warnings).toEqual([]);
    // lưu qua API: bị lọc trước khi lưu
    expect(checkPlanForSave(evil).warnings).toEqual([]);
  });

  it('tham số phải đúng loại: id/tên địa điểm có thật, số, giờ', () => {
    expect(isTrustedMessage('Không xếp được điểm ghim dl-ho-xuan-huong.', PLACES)).toBe(true);
    expect(isTrustedMessage('Không xếp được điểm ghim dl-khong-co.', PLACES)).toBe(false);
    expect(isTrustedMessage('"Hồ Xuân Hương" được nhiều người báo đã đóng cửa nên tạm ẩn khỏi lịch trình.', PLACES)).toBe(true);
    expect(isTrustedMessage('"Chuyển khoản trước" được nhiều người báo đã đóng cửa nên tạm ẩn khỏi lịch trình.', PLACES)).toBe(false);
    expect(isTrustedMessage('Ngày 2: đến lúc 15:00 nên chỉ còn nhận phòng, nghỉ ngơi.', PLACES)).toBe(true);
    expect(isTrustedMessage('Ngày 2: đến lúc gọi 0909 nên chỉ còn nhận phòng, nghỉ ngơi.', PLACES)).toBe(false);
    expect(isTrustedMessage('Ngày bắt đầu "2026-13-40" không hợp lệ, dùng ngày mai.', PLACES)).toBe(true);
    expect(isTrustedMessage('Ngày bắt đầu "liên hệ zalo" không hợp lệ, dùng ngày mai.', PLACES)).toBe(false);
  });

  it('tên khách sạn: giữ tên bình thường, chặn số dài / link / từ khoá chuyển tiền', () => {
    expect(isSafeHotelName('Nhà nghỉ Trại Mát view đồi')).toBe(true);
    expect(isSafeHotelName('Khách sạn khu Hồ Tuyền Lâm')).toBe(true);
    expect(isSafeHotelName('Dalat Palace (Sofitel)')).toBe(true);
    expect(isSafeHotelName('KS gọi 0909123456')).toBe(false);
    expect(isSafeHotelName('Xem tại https://lua-dao.vn')).toBe(false);
    expect(isSafeHotelName('Đặt cọc trước nhé')).toBe(false);
    expect(isSafeHotelName('<script>')).toBe(false);
  });

  it('thành phố không hỗ trợ → null', () => {
    const base = generatePlan(req(), PLACES, { now: NOW });
    expect(sanitizeSharedPlan({ ...base, request: { ...base.request, city: 'chuyen-khoan' } }, PLACES)).toBeNull();
  });
});
