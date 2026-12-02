import { describe, expect, it } from 'vitest';
import { API_MAX_DAYS, DEFAULT_REQUEST, checkPartialRequest } from '@/lib/api/tripRequest';
import { MAX_PEOPLE as PARSE_MAX_PEOPLE } from '@/lib/llm/parseRequest';
import * as L from '@/lib/tripLimits';

describe('tripLimits: form và server dùng chung giá trị', () => {
  it('mặc định server = hằng số chung (form cũng khởi tạo từ đây)', () => {
    expect(DEFAULT_REQUEST.days).toBe(L.DEFAULT_DAYS);
    expect(DEFAULT_REQUEST.people).toBe(L.DEFAULT_PEOPLE);
    expect(API_MAX_DAYS).toBe(L.API_MAX_DAYS);
    expect(PARSE_MAX_PEOPLE).toBe(L.MAX_PEOPLE);
  });

  it('giá trị mặc định nằm trong khoảng hợp lệ', () => {
    expect(L.DEFAULT_DAYS).toBeGreaterThanOrEqual(L.MIN_DAYS);
    expect(L.DEFAULT_DAYS).toBeLessThanOrEqual(L.API_MAX_DAYS);
    expect(L.DEFAULT_PEOPLE).toBeGreaterThanOrEqual(L.MIN_PEOPLE);
    expect(L.DEFAULT_PEOPLE).toBeLessThanOrEqual(L.MAX_PEOPLE);
  });

  it('server nhận đúng MAX_PEOPLE, từ chối MAX_PEOPLE + 1 (nút + của form dừng ở MAX_PEOPLE)', () => {
    expect(checkPartialRequest({ people: L.MAX_PEOPLE }).people).toBe(L.MAX_PEOPLE);
    expect(() => checkPartialRequest({ people: L.MAX_PEOPLE + 1 })).toThrow();
  });
});
