import type { DayStory } from '@/lib/story';
import type { Place, Plan, TripRequest } from '@/lib/types';

/** Gói dữ liệu một lịch trình phía client. */
export interface PlanBundle {
  plan: Plan;
  places: Place[];
  descriptions?: string[];
  /** Câu chuyện theo nhịp Sáng – Trưa/Chiều – Tối cho từng ngày (API mới). */
  stories?: DayStory[];
  /** Chữ ký nội dung từng ngày (daySig) ứng với `stories` — để lần xếp lại sau không bắt server viết lại. */
  storySigs?: string[];
  /**
   * Thứ tự người dùng tự kéo thả: số thứ tự ngày → danh sách placeId theo thứ tự mong muốn.
   * Khi xếp lại (Khóa/Đổi/Xóa/Xếp lại), ngày nào vẫn đúng các điểm đó thì áp lại thứ tự này.
   */
  manualOrder?: Record<number, string[]>;
  seed: number;
}

export interface PlanApiBody {
  text?: string;
  request?: Partial<TripRequest>;
  seed?: number;
  storySigs?: string[];
}

const SESSION_KEY = 'tp:last-plan';
/** Bản sao ở localStorage để mở /plan trong tab mới vẫn thấy lịch vừa tạo. */
const LOCAL_KEY = 'tp:last-plan';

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

/** Tối đa số chữ ký gửi kèm (API nhận ≤20). */
const MAX_STORY_SIGS = 20;

/**
 * POST /api/plan → bundle mới. Có `prev` (lịch đang xem): gửi chữ ký các ngày đã có câu chuyện để server
 * KHÔNG gọi lại Gemini cho ngày không đổi, rồi ghép câu chuyện cũ vào chỗ server trả null.
 */
export async function requestPlan(body: PlanApiBody, prev?: PlanBundle | null): Promise<PlanBundle> {
  const known = new Map<string, { story: DayStory; description?: string }>();
  if (prev?.stories && prev.storySigs) {
    prev.storySigs.forEach((sig, i) => {
      const story = prev.stories?.[i];
      if (sig && story) known.set(sig, { story, description: prev.descriptions?.[i] });
    });
  }
  const sigs = [...known.keys()].slice(-MAX_STORY_SIGS);
  const data = await postJson<{
    plan: Plan;
    descriptions?: string[];
    stories?: (DayStory | null)[];
    storySigs?: string[];
    places?: Place[];
  }>('/api/plan', sigs.length ? { ...body, storySigs: sigs } : body);
  if (!data?.plan || !Array.isArray(data.plan.days)) throw new Error('Máy chủ trả dữ liệu lạ, thử lại nhé.');
  const outSigs = Array.isArray(data.storySigs) ? data.storySigs : undefined;
  let stories: DayStory[] | undefined;
  let descriptions = data.descriptions;
  if (Array.isArray(data.stories)) {
    descriptions = [...(data.descriptions ?? [])];
    stories = data.stories.map((st, i) => {
      if (st) return st;
      const old = outSigs?.[i] ? known.get(outSigs[i]) : undefined;
      if (old?.description && descriptions) descriptions[i] = old.description;
      return old?.story as DayStory; // không có (hiếm) → PlanView tự dựng câu chuyện mẫu
    });
  }
  return {
    plan: data.plan,
    places: data.places ?? [],
    descriptions,
    stories,
    storySigs: outSigs,
    seed: body.seed ?? 1,
  };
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

/** Lưu lịch đang xem vào sessionStorage (tab này) và localStorage (để tab mới / mở lại trình duyệt vẫn thấy). */
export function storeLastPlan(b: PlanBundle) {
  const raw = JSON.stringify(b);
  try {
    sessionStorage.setItem(SESSION_KEY, raw);
  } catch {
    /* private mode / đầy bộ nhớ: bỏ qua */
  }
  try {
    localStorage.setItem(LOCAL_KEY, raw);
  } catch {
    /* bỏ qua */
  }
}

/** Ưu tiên lịch của tab hiện tại; tab mới (sessionStorage rỗng) thì lấy lịch gần nhất ở localStorage. */
export function readLastPlanRaw(): string | null {
  try {
    const s = sessionStorage.getItem(SESSION_KEY);
    if (s) return s;
  } catch {
    /* bỏ qua */
  }
  try {
    return localStorage.getItem(LOCAL_KEY);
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
