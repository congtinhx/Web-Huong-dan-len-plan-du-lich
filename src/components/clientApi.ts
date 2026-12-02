import type { DayStory } from '@/lib/story';
import type { Place, Plan, TripRequest } from '@/lib/types';

/** Gói dữ liệu một lịch trình phía client. */
export interface PlanBundle {
  plan: Plan;
  places: Place[];
  descriptions?: string[];
  /** Câu chuyện theo nhịp Sáng – Trưa/Chiều – Tối cho từng ngày (API mới). */
  stories?: DayStory[];
  seed: number;
}

export interface PlanApiBody {
  text?: string;
  request?: Partial<TripRequest>;
  seed?: number;
}

const SESSION_KEY = 'tp:last-plan';

async function postJson<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại nhé.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* body không phải JSON */
  }
  if (!res.ok) {
    const msg = (data as { error?: unknown } | null)?.error;
    throw new Error(typeof msg === 'string' ? msg : `Máy chủ báo lỗi (${res.status}). Thử lại sau nhé.`);
  }
  return data as T;
}

/** POST /api/plan → { plan, descriptions, places }. */
export async function requestPlan(body: PlanApiBody): Promise<PlanBundle> {
  const data = await postJson<{ plan: Plan; descriptions?: string[]; stories?: DayStory[]; places?: Place[] }>('/api/plan', body);
  if (!data?.plan || !Array.isArray(data.plan.days)) throw new Error('Máy chủ trả dữ liệu lạ, thử lại nhé.');
  return { plan: data.plan, places: data.places ?? [], descriptions: data.descriptions, stories: data.stories, seed: body.seed ?? 1 };
}

export interface SaveResult {
  mode: 'file' | 'supabase' | 'url';
  id?: string;
  code?: string;
  url: string;
  fallback?: boolean;
}

/** POST /api/plans → link chia sẻ (đường dẫn tương đối). url-mode dùng /plan?c=<code>. */
export async function savePlan(plan: Plan): Promise<{ path: string; result: SaveResult }> {
  const data = await postJson<SaveResult>('/api/plans', { plan });
  if (data.mode === 'url' && data.code) return { path: `/plan?c=${data.code}`, result: data };
  if (data.id) return { path: `/p/${encodeURIComponent(data.id)}`, result: data };
  if (typeof data.url === 'string' && data.url.startsWith('/')) return { path: data.url, result: data };
  throw new Error('Không nhận được link chia sẻ.');
}

export function storeLastPlan(b: PlanBundle) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(b));
  } catch {
    /* private mode / đầy bộ nhớ: bỏ qua */
  }
}

export function readLastPlanRaw(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function parseLastPlan(raw: string | null): PlanBundle | null {
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as PlanBundle;
    if (!b?.plan || !Array.isArray(b.plan.days) || !Array.isArray(b.places)) return null;
    return b;
  } catch {
    return null;
  }
}
