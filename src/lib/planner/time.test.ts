import { describe, expect, it } from 'vitest';
import type { OpeningPeriod } from '@/lib/types';
import {
  addDays,
  defaultStartDate,
  earliestFit,
  fmtMin,
  isWithinOpening,
  openWindows,
  toMin,
  weekdayOf,
} from './time';

const daily = (open: string, close: string): OpeningPeriod[] =>
  Array.from({ length: 7 }, (_, day) => ({ day, open, close }));

describe('time helpers', () => {
  it('toMin / fmtMin', () => {
    expect(toMin('07:00')).toBe(420);
    expect(toMin('24:00')).toBe(1440);
    expect(Number.isNaN(toMin('7h'))).toBe(true);
    expect(Number.isNaN(toMin('24:30'))).toBe(true);
    expect(fmtMin(1350)).toBe('22:30');
    expect(fmtMin(65)).toBe('01:05');
  });

  it('weekday và addDays theo lịch', () => {
    expect(weekdayOf('2026-11-29')).toBe(0); // Chủ nhật
    expect(weekdayOf('2026-12-04')).toBe(5); // Thứ sáu
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('ngày bắt đầu mặc định = ngày mai theo giờ Việt Nam', () => {
    // 18:00Z 29/11 = 01:00 30/11 ở VN → ngày mai là 01/12
    expect(defaultStartDate(new Date('2026-11-29T18:00:00Z'))).toBe('2026-12-01');
    // 10:00Z 29/11 = 17:00 29/11 ở VN → ngày mai là 30/11
    expect(defaultStartDate(new Date('2026-11-29T10:00:00Z'))).toBe('2026-11-30');
  });
});

describe('openWindows', () => {
  it('mảng rỗng = mở 24/7', () => {
    const w = openWindows({ openingHours: [] }, 3);
    expect(isWithinOpening({ openingHours: [] }, 3, 0, 1439)).toBe(true);
    expect(w[0][0]).toBe(0);
  });

  it('"24:00" là nửa đêm', () => {
    const p = { openingHours: daily('08:00', '24:00') };
    expect(isWithinOpening(p, 1, 22 * 60, 23 * 60 + 59)).toBe(true);
    expect(isWithinOpening(p, 1, 7 * 60, 9 * 60)).toBe(false);
  });

  it('qua đêm (close < open): tối hôm nay và rạng sáng hôm sau', () => {
    const p = { openingHours: daily('19:00', '01:00') };
    expect(isWithinOpening(p, 2, 20 * 60, 22 * 60 + 30)).toBe(true);
    expect(isWithinOpening(p, 2, 23 * 60, 24 * 60 + 30)).toBe(true); // tới 00:30 hôm sau
    expect(isWithinOpening(p, 2, 0, 50)).toBe(true); // 00:00–00:50 thuộc ca tối hôm trước
    expect(isWithinOpening(p, 2, 12 * 60, 13 * 60)).toBe(false);
    expect(isWithinOpening(p, 2, 18 * 60 + 30, 19 * 60 + 30)).toBe(false);
  });

  it('qua đêm chỉ một ngày: rạng sáng hôm sau mở, hôm kia không', () => {
    const p = { openingHours: [{ day: 5, open: '20:00', close: '02:00' }] }; // chỉ tối thứ sáu
    expect(isWithinOpening(p, 5, 21 * 60, 23 * 60)).toBe(true);
    expect(isWithinOpening(p, 6, 0, 90)).toBe(true); // rạng sáng thứ bảy
    expect(isWithinOpening(p, 6, 21 * 60, 22 * 60)).toBe(false); // tối thứ bảy đóng
    expect(isWithinOpening(p, 4, 21 * 60, 22 * 60)).toBe(false);
  });

  it('ngày không có period = đóng cửa; nhiều ca trong ngày', () => {
    const p = {
      openingHours: [
        { day: 1, open: '07:30', close: '11:30' },
        { day: 1, open: '13:30', close: '16:30' },
      ],
    };
    expect(openWindows(p, 2)).toEqual([]);
    expect(isWithinOpening(p, 1, 10 * 60, 11 * 60 + 30)).toBe(true);
    expect(isWithinOpening(p, 1, 11 * 60, 12 * 60)).toBe(false);
    // đến 11:00, cần 60 phút → phải chờ ca chiều 13:30
    expect(earliestFit(openWindows(p, 1), 11 * 60, 60)).toBe(13 * 60 + 30);
    expect(earliestFit(openWindows(p, 1), 16 * 60, 60)).toBe(-1);
  });
});
