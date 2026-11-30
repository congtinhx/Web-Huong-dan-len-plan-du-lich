import type { TripRequest } from '@/lib/types';

export interface PlanBody {
  text?: string;
  request?: Partial<TripRequest>;
  seed?: number;
}

/**
 * Body gửi POST /api/plan từ form trang chủ.
 * - Không có câu tự do → gửi đủ các trường của form (giá trị mặc định cũng gửi).
 * - Có câu tự do → CHỈ gửi các trường người dùng đã chỉnh. Lý do (T10): request tường minh ghi đè
 *   giá trị parse từ text, vd "4 người" trong câu sẽ bị people=2 mặc định của form đè mất.
 * Trường rỗng/undefined không bao giờ được gửi.
 */
export function buildPlanBody(
  text: string,
  form: Partial<TripRequest>,
  touched: Iterable<keyof TripRequest>,
  seed = 1,
): PlanBody {
  const clean: Partial<TripRequest> = {};
  for (const [k, v] of Object.entries(form)) {
    if (v !== undefined && v !== null && v !== '') (clean as Record<string, unknown>)[k] = v;
  }
  const t = text.trim();
  if (!t) return { request: clean, seed };
  const partial: Partial<TripRequest> = {};
  for (const k of new Set(touched)) {
    if (k in clean) (partial as Record<string, unknown>)[k] = clean[k];
  }
  return Object.keys(partial).length ? { text: t, request: partial, seed } : { text: t, seed };
}
