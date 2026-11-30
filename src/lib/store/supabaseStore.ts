import type { Plan } from '@/lib/types';
import { nanoid } from './nanoid';
import { isValidPlanId, type PlanStore } from './types';

export const SUPABASE_TIMEOUT_MS = 5000;

export interface SupabaseConfig {
  url: string;
  serviceKey: string;
  timeoutMs?: number;
}

/**
 * Lưu plan vào bảng `plans(id text pk, data jsonb, created_at)` qua PostgREST (fetch, không SDK).
 * Dùng service key → CHỈ chạy ở server. Bảng bật RLS, không có policy public (supabase/migrations/001_init.sql).
 * Lỗi không bao giờ chứa key; chỉ ghi HTTP status.
 */
export class SupabaseStore implements PlanStore {
  private readonly base: string;
  private readonly key: string;
  private readonly timeoutMs: number;

  constructor(cfg: SupabaseConfig) {
    let u: URL;
    try {
      u = new URL(cfg.url);
    } catch {
      throw new Error('SUPABASE_URL không hợp lệ.');
    }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
      // Không gửi service key qua http thường.
      throw new Error('SUPABASE_URL phải dùng https.');
    }
    this.base = u.origin + u.pathname.replace(/\/+$/, '') + '/rest/v1';
    this.key = cfg.serviceKey;
    this.timeoutMs = cfg.timeoutMs ?? SUPABASE_TIMEOUT_MS;
  }

  async save(plan: Plan): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = nanoid();
      const res = await this.request('/plans', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ id, data: { ...plan, id } }),
      });
      await res.body?.cancel().catch(() => {});
      if (res.ok) return id;
      // 409 = trùng khoá chính → thử id khác.
      if (res.status !== 409) throw new Error(`Supabase lưu plan lỗi HTTP ${res.status}`);
    }
    throw new Error('Không tạo được id mới cho plan.');
  }

  async get(id: string): Promise<Plan | null> {
    if (!isValidPlanId(id)) return null;
    const res = await this.request(`/plans?id=eq.${encodeURIComponent(id)}&select=data&limit=1`, {
      method: 'GET',
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Supabase đọc plan lỗi HTTP ${res.status}`);
    }
    const rows = (await res.json()) as unknown;
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const data = (rows[0] as { data?: unknown } | null)?.data as Plan | undefined;
    return data && typeof data === 'object' && Array.isArray(data.days) ? data : null;
  }

  private async request(pathAndQuery: string, init: RequestInit): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      return await fetch(this.base + pathAndQuery, {
        ...init,
        headers: {
          apikey: this.key,
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: ctrl.signal,
        cache: 'no-store',
      });
    } catch (e) {
      if (ctrl.signal.aborted) throw new Error(`Supabase quá thời gian chờ (${this.timeoutMs} ms).`);
      throw new Error(`Không kết nối được Supabase: ${(e as Error)?.message ?? 'lỗi mạng'}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
