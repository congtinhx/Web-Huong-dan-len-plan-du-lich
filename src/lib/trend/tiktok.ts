/**
 * Link TikTok: kiểm tra chặt + lấy metadata qua oEmbed (best-effort).
 * oEmbed của TikTok "sắp deprecated", không SLA → mọi lỗi/timeout đều trả meta rỗng, KHÔNG ném.
 * Chống SSRF: chỉ gọi tới 2 host cố định (www.tiktok.com/oembed và vm.tiktok.com), không theo redirect tự động.
 */

export const OEMBED_ENDPOINT = 'https://www.tiktok.com/oembed';
export const TIKTOK_TIMEOUT_MS = 5000;
const MAX_URL_LEN = 500;
const MAX_OEMBED_BYTES = 64 * 1024;

const FULL_PATH_RE = /^\/@([A-Za-z0-9._]{1,64})\/video\/(\d{8,25})\/?$/;
const SHORT_PATH_RE = /^\/([A-Za-z0-9]{5,16})\/?$/;

export type ParsedTikTokUrl =
  | { kind: 'full'; url: string; author: string; videoId: string }
  | { kind: 'short'; url: string; code: string };

/**
 * Chỉ nhận:
 *  - https://www.tiktok.com/@<user>/video/<số> (query/hash bị bỏ khi chuẩn hoá)
 *  - https://vm.tiktok.com/<mã>/
 * Không nhận http, host khác (kể cả tiktok.com không www, m.tiktok.com, vt.tiktok.com), user:pass@, port.
 */
export function parseTikTokUrl(raw: unknown): ParsedTikTokUrl | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > MAX_URL_LEN || /[\s\u0000-\u001f\\]/.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (u.hostname === 'www.tiktok.com') {
    const m = FULL_PATH_RE.exec(u.pathname);
    if (!m) return null;
    return { kind: 'full', url: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`, author: m[1], videoId: m[2] };
  }
  if (u.hostname === 'vm.tiktok.com') {
    const m = SHORT_PATH_RE.exec(u.pathname);
    if (!m) return null;
    return { kind: 'short', url: `https://vm.tiktok.com/${m[1]}/`, code: m[1] };
  }
  return null;
}

export interface TikTokMeta {
  title?: string;
  authorName?: string;
  /** embed_product_id (id video) nếu oEmbed trả về. */
  videoId?: string;
}

export interface TikTokLookup {
  ok: boolean;
  meta: TikTokMeta;
  /** URL đầy đủ sau khi giải link rút gọn (nếu giải được). */
  resolved?: { url: string; author: string; videoId: string };
  error?: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function clip(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // Bỏ ký tự điều khiển; giữ emoji/tiếng Việt.
  const t = v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return t ? t.slice(0, max) : undefined;
}

async function readLimitedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let total = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('oEmbed trả về quá lớn');
    }
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}

/** Trích các trường cần lưu từ JSON oEmbed. KHÔNG lưu thumbnail_url (URL ký, hết hạn) hay html. */
export function pickOEmbedMeta(json: unknown): TikTokMeta {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return {};
  const j = json as Record<string, unknown>;
  const meta: TikTokMeta = {};
  const title = clip(j.title, 300);
  if (title) meta.title = title;
  const author = clip(j.author_name, 100);
  if (author) meta.authorName = author;
  if (typeof j.embed_product_id === 'string' && /^\d{8,25}$/.test(j.embed_product_id)) {
    meta.videoId = j.embed_product_id;
  }
  return meta;
}

/**
 * Gọi oEmbed cho link đã qua parseTikTokUrl. Tổng thời gian ≤ timeoutMs (mặc định 5 s).
 * Link vm.tiktok.com: thử đọc header Location (redirect: 'manual') để lấy URL đầy đủ; Location phải
 * lại qua parseTikTokUrl dạng 'full', nếu không thì gọi oEmbed bằng chính link rút gọn.
 */
export async function lookupTikTok(
  link: ParsedTikTokUrl,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<TikTokLookup> {
  const f: FetchLike = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? TIKTOK_TIMEOUT_MS);
  const common: RequestInit = {
    signal: ctrl.signal,
    redirect: 'manual',
    cache: 'no-store',
    headers: { Accept: 'application/json', 'User-Agent': 'trip-planner/0.1 (+oembed)' },
  };
  let resolved: TikTokLookup['resolved'];
  try {
    let target = link.url;
    if (link.kind === 'short') {
      try {
        const r = await f(link.url, { ...common, method: 'GET' });
        await r.body?.cancel().catch(() => {});
        const loc = r.headers.get('location');
        const p = loc && r.status >= 300 && r.status < 400 ? parseTikTokUrl(loc) : null;
        if (p?.kind === 'full') {
          resolved = { url: p.url, author: p.author, videoId: p.videoId };
          target = p.url;
        }
      } catch (e) {
        if (ctrl.signal.aborted) throw e;
        // không giải được → vẫn thử oEmbed với link rút gọn
      }
    }
    const res = await f(`${OEMBED_ENDPOINT}?url=${encodeURIComponent(target)}`, { ...common, method: 'GET' });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, meta: {}, resolved, error: `oEmbed HTTP ${res.status}` };
    }
    const text = await readLimitedText(res, MAX_OEMBED_BYTES);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, meta: {}, resolved, error: 'oEmbed không trả JSON' };
    }
    const meta = pickOEmbedMeta(json);
    return { ok: Object.keys(meta).length > 0, meta, resolved };
  } catch (e) {
    const error = ctrl.signal.aborted ? 'oEmbed quá thời gian chờ' : `oEmbed lỗi mạng: ${(e as Error)?.message ?? ''}`;
    return { ok: false, meta: {}, resolved, error };
  } finally {
    clearTimeout(timer);
  }
}
