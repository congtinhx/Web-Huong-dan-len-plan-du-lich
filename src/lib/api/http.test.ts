import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ANON_CLIENT_KEY, clientKey } from './http';

/** T9a: clientKey chỉ tin header IP khi hạ tầng đảm bảo (Vercel / TRUST_PROXY). */
const req = (headers: Record<string, string> = {}, ip?: unknown) => {
  const r = new Request('http://localhost/api/x', { headers });
  if (ip !== undefined) Object.defineProperty(r, 'ip', { value: ip });
  return r;
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUST_PROXY', '');
});

describe('clientKey — mặc định (không VERCEL, không TRUST_PROXY)', () => {
  it('KHÔNG tin X-Forwarded-For / X-Real-IP do client tự gửi → khoá chung "anon"', () => {
    expect(ANON_CLIENT_KEY).toBe('anon');
    expect(clientKey(req())).toBe('anon');
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }))).toBe('anon');
    expect(clientKey(req({ 'x-forwarded-for': '1.1.1.1, 2.2.2.2', 'x-real-ip': '3.3.3.3' }))).toBe('anon');
    expect(clientKey(req({ 'x-vercel-forwarded-for': '4.4.4.4' }))).toBe('anon');
  });

  it('đổi XFF không lách được: 2 request "khác IP" vẫn cùng khoá', () => {
    expect(clientKey(req({ 'x-forwarded-for': '192.0.2.11' }))).toBe(clientKey(req({ 'x-forwarded-for': '192.0.2.22' })));
  });

  it('có IP kết nối (tham số hoặc thuộc tính ip do adapter gắn) → dùng IP đó, bỏ qua XFF', () => {
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }), '203.0.113.5')).toBe('203.0.113.5');
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }, '198.51.100.7'))).toBe('198.51.100.7');
    expect(clientKey(req({}, '::ffff:198.51.100.7'))).toBe('::ffff:198.51.100.7');
    expect(clientKey(req({}, '[2001:db8::1]:443'))).toBe('2001:db8::1');
    // IP rác / không phải chuỗi → anon
    expect(clientKey(req({}, 'not an ip'))).toBe('anon');
    expect(clientKey(req({}, 12345))).toBe('anon');
    expect(clientKey(req(), 'x'.repeat(100))).toBe('anon');
  });
});

describe('clientKey — TRUST_PROXY', () => {
  it('TRUST_PROXY=1 → tin XFF, lấy phần tử do proxy gần nhất thêm (phải cùng)', () => {
    vi.stubEnv('TRUST_PROXY', '1');
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9');
    // client tự gửi "1.1.1.1" ở bên trái, proxy nối IP thật 203.0.113.9 → lấy IP thật
    expect(clientKey(req({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientKey(req({ 'x-real-ip': '203.0.113.10' }))).toBe('203.0.113.10');
    expect(clientKey(req())).toBe('anon');
    expect(clientKey(req({ 'x-forwarded-for': 'rác<script>' }))).toBe('anon');
    expect(clientKey(req({ 'x-forwarded-for': '203.0.113.9:5555' }))).toBe('203.0.113.9');
  });

  it('TRUST_PROXY=2 → phần tử thứ 2 từ phải; "true" = 1; "0"/"false"/rác = không tin', () => {
    vi.stubEnv('TRUST_PROXY', '2');
    expect(clientKey(req({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9');
    expect(clientKey(req({ 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
    vi.stubEnv('TRUST_PROXY', 'true');
    expect(clientKey(req({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))).toBe('203.0.113.9');
    for (const v of ['0', 'false', 'abc', '-1']) {
      vi.stubEnv('TRUST_PROXY', v);
      expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }))).toBe('anon');
    }
  });
});

describe('clientKey — Vercel (env VERCEL)', () => {
  beforeEach(() => vi.stubEnv('VERCEL', '1'));

  it('dùng x-vercel-forwarded-for, rồi x-real-ip; KHÔNG dùng x-forwarded-for', () => {
    expect(clientKey(req({ 'x-vercel-forwarded-for': '203.0.113.20', 'x-forwarded-for': '9.9.9.9' }))).toBe('203.0.113.20');
    expect(clientKey(req({ 'x-vercel-forwarded-for': '203.0.113.21, 10.0.0.1' }))).toBe('203.0.113.21');
    expect(clientKey(req({ 'x-real-ip': '203.0.113.22', 'x-forwarded-for': '9.9.9.9' }))).toBe('203.0.113.22');
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }))).toBe('anon');
    expect(clientKey(req({ 'x-vercel-forwarded-for': '2001:db8::5' }))).toBe('2001:db8::5');
  });

  it('Vercel + TRUST_PROXY: header Vercel ưu tiên, không có thì mới xét XFF', () => {
    vi.stubEnv('TRUST_PROXY', '1');
    expect(clientKey(req({ 'x-vercel-forwarded-for': '203.0.113.30', 'x-forwarded-for': '9.9.9.9' }))).toBe('203.0.113.30');
    expect(clientKey(req({ 'x-forwarded-for': '9.9.9.9' }))).toBe('9.9.9.9');
  });
});
