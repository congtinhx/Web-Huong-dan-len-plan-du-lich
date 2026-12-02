import { adminToken, isAdmin } from '@/lib/trend/client';
import { clientKey, jsonError } from './http';

/**
 * Chặn cửa cho mọi API quản trị (bảo vệ bằng env ADMIN_TOKEN ≥16 ký tự):
 *   header `Authorization: Bearer <ADMIN_TOKEN>` (hoặc `x-admin-token`).
 * Không có ADMIN_TOKEN → 404 (tính năng tắt). Quá nhanh → 429. Sai token → 401. Hợp lệ → null.
 */
export function adminGuard(req: Request, limiter: (key: string) => boolean): Response | null {
  const token = adminToken();
  if (!token) return jsonError(404, 'Tính năng quản trị chưa bật (thiếu ADMIN_TOKEN).');
  if (!limiter(clientKey(req))) return jsonError(429, 'Quá nhiều yêu cầu, thử lại sau 1 phút.');
  if (!isAdmin(req, token)) return jsonError(401, 'Sai hoặc thiếu token quản trị.');
  return null;
}
