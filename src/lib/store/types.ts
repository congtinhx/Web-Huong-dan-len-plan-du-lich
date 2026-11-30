import type { Plan } from '@/lib/types';

/** Lưu plan ẩn danh. save trả id ngắn; get trả null nếu không có. */
export interface PlanStore {
  save(plan: Plan): Promise<string>;
  get(id: string): Promise<Plan | null>;
}

/** Cách lưu đang dùng: 'supabase' | 'file' (dev) | 'url' (không có ổ bền → mã hoá plan vào link). */
export type StoreMode = 'supabase' | 'file' | 'url';

/** Id hợp lệ: 4–32 ký tự [A-Za-z0-9_-]. Dùng để chặn path traversal / query injection. */
export const PLAN_ID_RE = /^[A-Za-z0-9_-]{4,32}$/;

export function isValidPlanId(id: unknown): id is string {
  return typeof id === 'string' && PLAN_ID_RE.test(id);
}
