import { serverEnv } from '@/lib/env';
import { FileStore } from './fileStore';
import { SupabaseStore } from './supabaseStore';
import type { PlanStore, StoreMode } from './types';

export type { PlanStore, StoreMode } from './types';
export { isValidPlanId, PLAN_ID_RE } from './types';
export { FileStore, isReadOnlyFsError } from './fileStore';
export { SupabaseStore } from './supabaseStore';
export { encodePlan, decodePlan } from './urlCodec';

/** Biến môi trường báo nền tảng serverless có ổ đĩa read-only / tạm thời (không lưu file bền được). */
const EPHEMERAL_FS_ENVS = ['VERCEL', 'NETLIFY', 'CF_PAGES', 'AWS_LAMBDA_FUNCTION_NAME'];

/**
 * Chọn cách lưu (chỉ gọi ở server):
 * 1. có SUPABASE_URL + SUPABASE_SERVICE_KEY → 'supabase';
 * 2. PLAN_STORE=url → 'url'; PLAN_STORE=file → 'file' (ép, kể cả trên serverless — tự chịu);
 * 3. chạy trên Vercel/Netlify/Cloudflare/Lambda → 'url' (ổ read-only hoặc /tmp không bền);
 * 4. còn lại (local/dev, VPS) → 'file' (data/runtime/plans).
 */
export function storeMode(): StoreMode {
  if (serverEnv().supabase) return 'supabase';
  const forced = process.env.PLAN_STORE?.trim().toLowerCase();
  if (forced === 'url' || forced === 'file') return forced;
  if (EPHEMERAL_FS_ENVS.some((k) => !!process.env[k]?.trim())) return 'url';
  return 'file';
}

/** Store theo storeMode(); null nghĩa là 'url' — caller mã hoá plan vào link bằng urlCodec. */
export function getStore(): PlanStore | null {
  const mode = storeMode();
  if (mode === 'supabase') return new SupabaseStore(serverEnv().supabase!);
  if (mode === 'file') return new FileStore();
  return null;
}
