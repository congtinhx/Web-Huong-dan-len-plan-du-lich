/** Tiện ích cho route handler: đọc body có giới hạn, trả lỗi JSON tiếng Việt, rate limit đơn giản. */

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Mọi lỗi API đều có dạng `{ error: string, ...extra }`. */
export function jsonError(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ ...extra, error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return jsonError(e.status, e.message);
  console.error('[api] lỗi không mong đợi:', e);
  return jsonError(500, 'Lỗi máy chủ, vui lòng thử lại sau.');
}

const TOO_LARGE = 'Dữ liệu gửi lên quá lớn.';

/**
 * Đọc JSON body, tối đa maxBytes (mặc định 32 KB), dừng đọc ngay khi vượt (không nạp hết vào RAM).
 * - Content-Type phải là application/json (chặn form cross-site kiểu "simple request") → 415.
 * - Body rỗng → {} ; JSON hỏng → 400 ; quá lớn → 413.
 */
export async function readJson(req: Request, maxBytes = 32 * 1024): Promise<unknown> {
  const ct = req.headers.get('content-type') ?? '';
  if (!/^application\/json\b/i.test(ct.trim())) {
    throw new HttpError(415, 'Content-Type phải là application/json.');
  }
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, TOO_LARGE);

  let text = '';
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, TOO_LARGE);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Dữ liệu gửi lên không phải JSON hợp lệ.');
  }
}

/**
 * Rate limit cửa sổ cố định, lưu trong bộ nhớ của 1 instance.
 * Trên serverless mỗi instance có bộ đếm riêng → chỉ chống spam thô; muốn chặt hơn cần Redis/Upstash.
 */
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; reset: number }>();
  return function check(key: string, now = Date.now()): boolean {
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      if (hits.size > 5000) hits.clear(); // chống phình bộ nhớ khi bị spam nhiều IP
    }
    const h = hits.get(key);
    if (!h || h.reset <= now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    h.count++;
    return h.count <= limit;
  };
}

/** Khoá chung khi không xác định được IP một cách đáng tin (mọi client chung 1 bộ đếm). */
export const ANON_CLIENT_KEY = 'anon';

const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;

function cleanIp(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  let ip = v.trim();
  // "[::1]:1234" / "1.2.3.4:5678" → bỏ cổng; "::ffff:1.2.3.4" giữ nguyên.
  const br = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (br) ip = br[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(':'));
  return IP_RE.test(ip) ? ip : undefined;
}

/** Số proxy tin cậy đứng trước app (TRUST_PROXY=1 → 1 hop; "true" coi như 1; trống/0 → không tin). */
function trustedHops(): number {
  const v = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!v || v === '0' || v === 'false') return 0;
  if (v === 'true' || v === 'yes') return 1;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10) : 0;
}

/**
 * Nền tảng ghi đè header IP của client (client không tự giả được) → đọc thẳng, không cần TRUST_PROXY.
 * Chỉ dùng khi biến môi trường của nền tảng có mặt.
 */
const PLATFORM_IP_HEADERS: readonly { env: string; header: string }[] = [
  { env: 'NETLIFY', header: 'x-nf-client-connection-ip' },
  { env: 'FLY_APP_NAME', header: 'fly-client-ip' },
  { env: 'CF_PAGES', header: 'cf-connecting-ip' },
];

let warnedAnon = false;
/** Cảnh báo (1 lần / process) khi production không xác định được IP người dùng. */
function warnAnonOnce(): void {
  if (warnedAnon || process.env.NODE_ENV !== 'production') return;
  warnedAnon = true;
  console.warn(
    '[trip-planner] Không xác định được IP người dùng: mọi người đang dùng CHUNG một bộ đếm rate limit, ' +
      'và báo đóng cửa / sự kiện trend sẽ không được ghi. Nếu self-host sau nginx/caddy, hãy đặt TRUST_PROXY=1 ' +
      'và cấu hình proxy ghi IP thật vào X-Forwarded-For (xem README, mục Biến môi trường).',
  );
}

/** Đã xác định được IP người dùng cho request này chưa (false = đang dùng khoá chung "anon"). */
export function hasClientIdentity(req: Request): boolean {
  return clientKey(req) !== ANON_CLIENT_KEY;
}

/**
 * Khoá rate limit / định danh client theo IP — chỉ tin header khi môi trường đảm bảo header do hạ tầng ghi:
 *  1. Trên Vercel (env VERCEL): `x-vercel-forwarded-for`, rồi `x-real-ip` (nền tảng ghi đè, client không giả được).
 *  1b. Netlify / Fly.io / Cloudflare Pages: header IP do nền tảng ghi (xem PLATFORM_IP_HEADERS).
 *  2. TRUST_PROXY=N (N ≥ 1, thường là 1): đứng sau N proxy tin cậy nối thêm vào `x-forwarded-for`
 *     → lấy phần tử thứ N tính từ PHẢI (phần tử do proxy gần nhất thêm; phần bên trái client tự gửi được).
 *     Không có XFF thì thử `x-real-ip`.
 *  3. Mặc định: KHÔNG tin `x-forwarded-for`/`x-real-ip` (client tự gửi được → lách rate limit, giả nhiều "client").
 *     Dùng IP kết nối nếu tầng chạy cung cấp (`connectionIp` truyền vào, hoặc thuộc tính `ip` trên request
 *     mà một số adapter gắn); không có → khoá chung "anon".
 *     Lưu ý: Next route handler KHÔNG lộ IP socket, nên self-host không đặt TRUST_PROXY thì mọi người chung
 *     khoá "anon": rate limit thành giới hạn chung của instance, báo đóng cửa / events bị từ chối (no-client-id),
 *     server in cảnh báo 1 lần và trang /admin hiện cảnh báo.
 *     Self-host sau nginx/caddy: đặt TRUST_PROXY=1 và cấu hình proxy nối IP thật vào X-Forwarded-For.
 */
export function clientKey(req: Request, connectionIp?: string): string {
  const h = req.headers;
  if (process.env.VERCEL?.trim()) {
    const v = cleanIp(h.get('x-vercel-forwarded-for')?.split(',')[0]) ?? cleanIp(h.get('x-real-ip'));
    if (v) return v;
  }
  for (const p of PLATFORM_IP_HEADERS) {
    if (!process.env[p.env]?.trim()) continue;
    const v = cleanIp(h.get(p.header));
    if (v) return v;
  }
  const hops = trustedHops();
  if (hops > 0) {
    const parts = (h.get('x-forwarded-for') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    const v = parts.length ? cleanIp(parts[Math.max(0, parts.length - hops)]) : cleanIp(h.get('x-real-ip'));
    if (v) return v;
  }
  const reqIp = (req as Request & { ip?: unknown }).ip;
  const conn = cleanIp(connectionIp) ?? cleanIp(typeof reqIp === 'string' ? reqIp : undefined);
  if (conn) return conn;
  warnAnonOnce();
  return ANON_CLIENT_KEY;
}
