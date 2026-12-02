/**
 * Client cho các API cộng đồng (T7): /api/events, /api/trend/tiktok, /api/reports/closed.
 * - Không ném lỗi ra UI: mọi kết quả quy về { status, data } rồi đổi thành câu tiếng Việt thân thiện.
 * - Events được gom (debounce) và gửi nền; lỗi bị bỏ qua im lặng, không bao giờ chặn UI.
 */

export type EventType = 'keep' | 'remove' | 'save' | 'visited';
export interface TrackEvent {
  placeId: string;
  type: EventType;
}

export interface ApiReply {
  /** 0 = lỗi mạng. */
  status: number;
  data: Record<string, unknown> | null;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export async function postJsonReply(url: string, body: unknown, fetchImpl: FetchLike = fetch, keepalive = false): Promise<ApiReply> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(keepalive ? { keepalive: true } : {}),
    });
  } catch {
    return { status: 0, data: null };
  }
  let data: Record<string, unknown> | null = null;
  try {
    const j = (await res.json()) as unknown;
    if (j && typeof j === 'object' && !Array.isArray(j)) data = j as Record<string, unknown>;
  } catch {
    /* không phải JSON */
  }
  return { status: res.status, data };
}

export type Tone = 'success' | 'info' | 'warn' | 'error';
export interface Feedback {
  tone: Tone;
  text: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const serverError = (r: ApiReply, fallback: string) => str(r.data?.error) || fallback;
const NO_NET = 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại nhé.';
const NO_STORE =
  'Máy chủ đang chạy chế độ không lưu trữ (chưa cấu hình Supabase) nên chưa ghi nhận được. Cảm ơn bạn đã gửi!';
const NO_CLIENT_ID =
  'Máy chủ chưa xác định được người gửi (cấu hình proxy chưa đúng) nên chưa ghi nhận báo cáo. Cảm ơn bạn!';

/** Kết quả POST /api/trend/tiktok → câu hiển thị. */
export function tiktokFeedback(r: ApiReply): Feedback {
  if (r.status === 0) return { tone: 'error', text: NO_NET };
  const link = (r.data?.link ?? null) as Record<string, unknown> | null;
  const guess = str(link?.guessedPlaceName);
  const guessText = guess ? ` Mình đoán là “${guess}”.` : '';
  if (r.status === 201 && r.data?.stored === true) {
    return {
      tone: 'success',
      text: `🎉 Đã nhận link! Link đang nằm trong hàng chờ duyệt, được duyệt xong mới tính vào điểm hot.${guessText}`,
    };
  }
  if (r.status === 200 && r.data?.duplicate === true) {
    const st = str(link?.status);
    const where = st === 'approved' ? 'đã được duyệt' : st === 'rejected' ? 'đã được xem xét' : 'đang trong hàng chờ duyệt';
    return { tone: 'info', text: `🙌 Link này có người gửi rồi (${where}). Cảm ơn bạn nhé!` };
  }
  if (r.status === 202 && r.data?.stored === false) return { tone: 'warn', text: `🗄️ ${NO_STORE}` };
  if (r.status === 400) {
    return {
      tone: 'error',
      text: serverError(r, 'Link TikTok không hợp lệ. Dán link dạng https://www.tiktok.com/@ten/video/<số> hoặc https://vm.tiktok.com/<mã>/.'),
    };
  }
  if (r.status === 429) return { tone: 'error', text: serverError(r, 'Bạn gửi hơi nhanh, thử lại sau 1 phút nhé.') };
  return { tone: 'error', text: serverError(r, `Máy chủ báo lỗi (${r.status}). Thử lại sau nhé.`) };
}

/** Kết quả POST /api/reports/closed → câu hiển thị. */
export function closedFeedback(r: ApiReply, placeName: string): Feedback {
  if (r.status === 0) return { tone: 'error', text: NO_NET };
  const hidden = r.data?.hidden === true;
  const review = r.data?.pendingReview === true;
  const n = typeof r.data?.reporters === 'number' ? r.data.reporters : 0;
  if (r.status === 201 && r.data?.stored === true) {
    if (hidden) {
      return {
        tone: 'success',
        text: `Cảm ơn bạn! Đã có ${n} người báo “${placeName}” đóng cửa — điểm này sẽ tạm ẩn khỏi lịch mới. Bấm “Xếp lại” để thay điểm khác.`,
      };
    }
    return review
      ? { tone: 'success', text: `Cảm ơn bạn! Báo cáo (${n} người báo) đã được chuyển cho quản trị viên kiểm tra trước khi ẩn điểm.` }
      : { tone: 'success', text: `Cảm ơn bạn! Đã ghi nhận báo cáo (${n} người báo). Khi đủ người báo, điểm sẽ tạm ẩn.` };
  }
  if (r.status === 200 && r.data?.duplicate === true) {
    return { tone: 'info', text: `Bạn đã báo “${placeName}” rồi${hidden ? ' — điểm này đang được tạm ẩn' : ''}. Cảm ơn nhé!` };
  }
  if (r.status === 202 && r.data?.reason === 'no-client-id') return { tone: 'warn', text: NO_CLIENT_ID };
  if (r.status === 202 && r.data?.stored === false) return { tone: 'warn', text: NO_STORE };
  if (r.status === 404) return { tone: 'error', text: 'Điểm này không còn trong dữ liệu.' };
  if (r.status === 429) return { tone: 'error', text: serverError(r, 'Bạn gửi hơi nhanh, thử lại sau 1 phút nhé.') };
  return { tone: 'error', text: serverError(r, `Máy chủ báo lỗi (${r.status}). Thử lại sau nhé.`) };
}

export function submitTikTok(url: string, hint: string, city = 'da-lat', fetchImpl?: FetchLike) {
  const h = hint.trim().slice(0, 120);
  return postJsonReply('/api/trend/tiktok', { url: url.trim(), city, ...(h ? { hint: h } : {}) }, fetchImpl);
}

export function reportClosed(placeId: string, fetchImpl?: FetchLike) {
  return postJsonReply('/api/reports/closed', { placeId }, fetchImpl);
}

/* ----------------------------- "Tôi đã đến" ----------------------------- */

const VISITED_KEY = 'tp:visited';
const MAX_VISITED = 500;

function readVisited(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(VISITED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Người dùng đã bấm "Tôi đã đến" điểm này (trên trình duyệt này) chưa. */
export function hasVisited(placeId: string): boolean {
  return readVisited().includes(placeId);
}

export function markVisited(placeId: string): void {
  try {
    const list = readVisited().filter((x) => x !== placeId);
    list.push(placeId);
    localStorage.setItem(VISITED_KEY, JSON.stringify(list.slice(-MAX_VISITED)));
  } catch {
    /* private mode: bỏ qua */
  }
}

/**
 * Chỉ cho bấm "Tôi đã đến" khi ngày của mục đã tới (hôm nay hoặc trước đó, theo ngày ở máy người dùng):
 * lịch cho tương lai thì chưa thể "đã đến". Không có ngày → không cho.
 */
export function canMarkVisited(dayDate: string | undefined, now: Date = new Date()): boolean {
  if (!dayDate || !/^\d{4}-\d{2}-\d{2}$/.test(dayDate)) return false;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return dayDate <= today;
}

/* ----------------------------- Hàng đợi events ----------------------------- */

export interface EventQueueOptions {
  fetchImpl?: FetchLike;
  /** Gom các event trong khoảng này rồi gửi một lượt (ms). */
  delayMs?: number;
  /** Số event tối đa mỗi lượt (API giới hạn 60 lần/phút/IP). */
  maxPerFlush?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
}

/**
 * Hàng đợi gửi nền: `track()` trả về ngay; sau `delayMs` gửi tuần tự từng event (API nhận 1 event/request).
 * - Gộp trùng (cùng placeId + type) trong hàng đợi và không gửi lại event đã gửi trong phiên.
 * - Lỗi mạng/4xx/5xx bỏ qua im lặng; gặp 429 thì dừng lượt đó (bỏ phần còn lại).
 */
export function createEventQueue(opts: EventQueueOptions = {}) {
  const delay = opts.delayMs ?? 1500;
  const maxPer = opts.maxPerFlush ?? 40;
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const pending = new Map<string, TrackEvent>();
  const sent = new Set<string>();
  let timer: unknown = null;
  let running: Promise<void> | null = null;

  const key = (e: TrackEvent) => `${e.type}:${e.placeId}`;

  function track(events: TrackEvent | TrackEvent[]) {
    for (const e of Array.isArray(events) ? events : [events]) {
      if (!e || typeof e.placeId !== 'string' || !e.placeId) continue;
      const k = key(e);
      if (sent.has(k) || pending.has(k)) continue;
      pending.set(k, { placeId: e.placeId, type: e.type });
    }
    if (pending.size && timer === null) {
      timer = schedule(() => {
        timer = null;
        void flush();
      }, delay);
    }
  }

  async function flush(): Promise<void> {
    if (running) await running;
    const batch = [...pending.entries()].slice(0, maxPer);
    pending.clear(); // phần vượt maxPer bị bỏ (tín hiệu phụ, không cần đủ)
    if (!batch.length) return;
    running = (async () => {
      for (const [k, e] of batch) {
        sent.add(k);
        try {
          const r = await postJsonReply('/api/events', e, opts.fetchImpl, true);
          if (r.status === 429) break;
        } catch {
          /* bỏ qua */
        }
      }
    })();
    try {
      await running;
    } finally {
      running = null;
    }
  }

  return { track, flush, pendingCount: () => pending.size };
}

let shared: ReturnType<typeof createEventQueue> | null = null;

/** Ghi event từ UI (singleton phía trình duyệt). An toàn gọi khi SSR: không làm gì. */
export function trackEvents(events: TrackEvent | TrackEvent[]) {
  if (typeof window === 'undefined') return;
  try {
    if (!shared) {
      shared = createEventQueue();
      const q = shared;
      window.addEventListener('pagehide', () => void q.flush());
    }
    shared.track(events);
  } catch {
    /* không bao giờ chặn UI */
  }
}
