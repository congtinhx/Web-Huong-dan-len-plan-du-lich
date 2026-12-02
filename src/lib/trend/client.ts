/** Danh tính client ẩn danh + kiểm token admin + tra placeId. Chỉ dùng ở server. */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ANON_CLIENT_KEY, clientKey } from '@/lib/api/http';
import { citiesWithData, loadPlaces } from '@/lib/data';
import type { Place } from '@/lib/types';
import {
  CLOSED_REPORT_THRESHOLD,
  CLOSED_REPORT_WINDOW_DAYS,
  MAX_CLOSED_REPORT_THRESHOLD,
  MIN_CLOSED_REPORT_THRESHOLD,
  type ClosedPolicy,
} from './score';

const DEFAULT_SALT = 'trip-planner-community-v1';

/**
 * Hash ẩn danh của client = HMAC-SHA256(salt, IP) cắt 32 hex. KHÔNG lưu IP thô.
 * Salt lấy từ COMMUNITY_HASH_SALT (nên đặt ở production để hash không dò ngược được từ danh sách IP).
 * Chỉ dùng IP (không dùng User-Agent/fingerprint do client tự gửi) để 1 người không tự tạo nhiều "client"
 * bằng cách đổi header. Sau NAT/CGNAT nhiều người có thể chung 1 hash — chấp nhận ở MVP.
 */
export function clientHash(req: Request): string | undefined {
  const key = clientKey(req);
  // Không xác định được IP (self-host thiếu TRUST_PROXY): mọi người chung khoá "anon" → KHÔNG có danh tính.
  // Trả undefined để API không gộp mọi người thành 1 "client" (báo đóng cửa) hay đếm trùng không giới hạn (events).
  if (key === ANON_CLIENT_KEY) return undefined;
  const salt = process.env.COMMUNITY_HASH_SALT?.trim() || DEFAULT_SALT;
  return createHmac('sha256', salt).update(key).digest('hex').slice(0, 32);
}

export const PLACE_ID_RE = /^[a-z0-9-]{1,80}$/;

/** Tìm Place theo id trong mọi thành phố có dữ liệu; id sai định dạng → undefined. */
export function findPlace(id: unknown): Place | undefined {
  if (typeof id !== 'string' || !PLACE_ID_RE.test(id)) return undefined;
  for (const c of citiesWithData()) {
    const p = loadPlaces(c).find((x) => x.id === id);
    if (p) return p;
  }
  return undefined;
}

/** Mọi Place (để đoán placeId từ caption) hoặc theo city. */
export function placesForGuess(city?: string): Place[] {
  if (city && citiesWithData().includes(city)) return loadPlaces(city);
  return citiesWithData().flatMap((c) => loadPlaces(c));
}

export const MIN_ADMIN_TOKEN_LEN = 16;

/** Token admin hợp lệ (≥16 ký tự) hoặc undefined = tính năng duyệt TẮT. */
export function adminToken(): string | undefined {
  const t = process.env.ADMIN_TOKEN?.trim();
  return t && t.length >= MIN_ADMIN_TOKEN_LEN ? t : undefined;
}

/** So khớp token hằng thời gian. Nhận `Authorization: Bearer <t>` hoặc `x-admin-token: <t>`. */
export function isAdmin(req: Request, token: string): boolean {
  const auth = req.headers.get('authorization') ?? '';
  const given = (/^Bearer\s+(.+)$/i.exec(auth)?.[1] ?? req.headers.get('x-admin-token') ?? '').trim();
  if (!given) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(token).digest();
  return timingSafeEqual(a, b);
}

/**
 * Chính sách ẩn điểm bị báo đóng cửa (đọc env, chỉ dùng ở server):
 *  - CLOSED_REPORT_THRESHOLD: số client khác nhau để tự ẩn (2–50, mặc định 3);
 *  - CLOSED_REPORT_REVIEW: 1 = chỉ ẩn khi quản trị viên xác nhận, 0 = tự ẩn khi đủ ngưỡng.
 *    Không đặt → BẬT duyệt nếu có ADMIN_TOKEN (có người duyệt), TẮT nếu không có.
 */
export function closedPolicy(): ClosedPolicy {
  const n = Number(process.env.CLOSED_REPORT_THRESHOLD?.trim());
  const threshold =
    Number.isInteger(n) && n >= MIN_CLOSED_REPORT_THRESHOLD && n <= MAX_CLOSED_REPORT_THRESHOLD ? n : CLOSED_REPORT_THRESHOLD;
  const r = process.env.CLOSED_REPORT_REVIEW?.trim().toLowerCase();
  const requireReview = r === '1' || r === 'true' || r === 'yes' ? true : r === '0' || r === 'false' || r === 'no' ? false : !!adminToken();
  return { threshold, requireReview, windowDays: CLOSED_REPORT_WINDOW_DAYS };
}
