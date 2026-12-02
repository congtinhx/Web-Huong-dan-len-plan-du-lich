/**
 * Lưu tín hiệu cộng đồng. Cùng cơ chế chọn với plan store (`storeMode()`):
 *  - 'supabase' → bảng events / user_links / reports (supabase/migrations/001 + 002), qua PostgREST;
 *  - 'file'     → data/runtime/community/*.json (dev/local; đổi bằng COMMUNITY_STORE_DIR);
 *  - 'url'      → null: không có chỗ lưu bền, API trả 202 { stored:false }.
 * Chỉ dùng ở server.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { serverEnv } from '@/lib/env';
import { storeMode, type StoreMode } from '@/lib/store';
import { nanoid } from '@/lib/store/nanoid';
import { CLOSED_REPORT_WINDOW_DAYS } from './score';
import {
  isEventType,
  type ClosedReport,
  type CommunityEvent,
  type LinkStatus,
  type PlaceModeration,
  type TikTokLink,
} from './types';

export const LINK_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

/** Khoá kiểm trùng link: url đã chuẩn hoá và/hoặc videoId. */
export interface LinkQuery {
  url: string;
  videoId?: string;
}

/** Hai link coi là trùng khi cùng url chuẩn hoá hoặc cùng videoId. */
export function isSameLink(r: Pick<TikTokLink, 'url' | 'videoId'>, q: LinkQuery): boolean {
  return r.url === q.url || (!!q.videoId && r.videoId === q.videoId);
}

export interface CommunityStore {
  readonly mode: Exclude<StoreMode, 'url'>;
  addEvent(e: CommunityEvent): Promise<void>;
  /** Sự kiện có at ≥ sinceIso (mới nhất trước). */
  listEvents(sinceIso: string): Promise<CommunityEvent[]>;
  /** Tìm link đã có theo url (đã chuẩn hoá) hoặc videoId — dùng để kiểm trùng TRƯỚC khi gọi oEmbed. */
  findLink(q: LinkQuery): Promise<TikTokLink | null>;
  /** Thêm link; nếu đã có (trùng videoId hoặc url) trả link cũ + duplicate:true. */
  addLink(l: Omit<TikTokLink, 'id'>): Promise<{ link: TikTokLink; duplicate: boolean }>;
  listLinks(status?: LinkStatus): Promise<TikTokLink[]>;
  /** Đổi trạng thái link; null nếu không có id. */
  reviewLink(id: string, status: Exclude<LinkStatus, 'pending'>, placeId?: string): Promise<TikTokLink | null>;
  /**
   * Thêm báo cáo. Trùng = cùng (placeId, client) đã có báo cáo từ `sinceIso` trở đi
   * (mặc định: 90 ngày trước `r.at`). Báo cáo cũ hơn đã hết hiệu lực nên client được báo lại.
   */
  addReport(r: ClosedReport, sinceIso?: string): Promise<{ duplicate: boolean }>;
  listReports(sinceIso: string, placeId?: string): Promise<ClosedReport[]>;
  /** Quyết định của quản trị viên (mỗi điểm tối đa 1 bản ghi). */
  listModeration(): Promise<PlaceModeration[]>;
  setModeration(m: PlaceModeration): Promise<void>;
  /** Xoá quyết định → quay về luật tự động. Trả false nếu không có. */
  clearModeration(placeId: string): Promise<boolean>;
}

/** Mốc mặc định để kiểm trùng báo cáo: 90 ngày trước thời điểm báo. */
export function defaultReportSince(atIso: string): string {
  const t = Date.parse(atIso);
  return new Date((Number.isFinite(t) ? t : Date.now()) - CLOSED_REPORT_WINDOW_DAYS * 86_400_000).toISOString();
}

// ---------------------------------------------------------------- File store

export const DEFAULT_COMMUNITY_DIR = path.join(process.cwd(), 'data', 'runtime', 'community');
const CAP = { events: 50_000, links: 5_000, reports: 20_000, moderation: 5_000 } as const;

/** Khoá ghi theo file trong 1 process (đọc-sửa-ghi tuần tự). */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(file) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    file,
    next.catch(() => {}),
  );
  return next;
}

export class FileCommunityStore implements CommunityStore {
  readonly mode = 'file' as const;
  private readonly dir: string;

  constructor(dir?: string) {
    this.dir = path.resolve(dir ?? (process.env.COMMUNITY_STORE_DIR?.trim() || DEFAULT_COMMUNITY_DIR));
  }

  private file(name: keyof typeof CAP): string {
    return path.join(this.dir, `${name}.json`);
  }

  private async read<T>(name: keyof typeof CAP): Promise<T[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file(name), 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw e;
    }
    try {
      const v = JSON.parse(raw) as unknown;
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      // File hỏng → coi như rỗng (không chặn sinh lịch trình), lần ghi sau sẽ ghi đè.
      return [];
    }
  }

  private async write<T>(name: keyof typeof CAP, rows: T[]): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const f = this.file(name);
    const tmp = `${f}.${process.pid}.${nanoid(6)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(rows.slice(-CAP[name])), 'utf8');
    await fs.rename(tmp, f);
  }

  private update<T, R>(name: keyof typeof CAP, fn: (rows: T[]) => { rows?: T[]; result: R }): Promise<R> {
    return withLock(this.file(name), async () => {
      const rows = await this.read<T>(name);
      const { rows: next, result } = fn(rows);
      if (next) await this.write(name, next);
      return result;
    });
  }

  async addEvent(e: CommunityEvent): Promise<void> {
    await this.update<CommunityEvent, void>('events', (rows) => ({ rows: [...rows, e], result: undefined }));
  }

  async listEvents(sinceIso: string): Promise<CommunityEvent[]> {
    const since = Date.parse(sinceIso);
    const rows = await this.read<CommunityEvent>('events');
    return rows.filter((e) => e && isEventType(e.type) && Date.parse(e.at) >= since).reverse();
  }

  async findLink(q: LinkQuery): Promise<TikTokLink | null> {
    const rows = await this.read<TikTokLink>('links');
    return rows.find((r) => r && isSameLink(r, q)) ?? null;
  }

  async addLink(l: Omit<TikTokLink, 'id'>): Promise<{ link: TikTokLink; duplicate: boolean }> {
    return this.update<TikTokLink, { link: TikTokLink; duplicate: boolean }>('links', (rows) => {
      const dup = rows.find((r) => r && isSameLink(r, l));
      if (dup) return { result: { link: dup, duplicate: true } };
      const link: TikTokLink = { ...l, id: nanoid(10) };
      return { rows: [...rows, link], result: { link, duplicate: false } };
    });
  }

  async listLinks(status?: LinkStatus): Promise<TikTokLink[]> {
    const rows = await this.read<TikTokLink>('links');
    return rows.filter((r) => r && (!status || r.status === status)).reverse();
  }

  async reviewLink(id: string, status: Exclude<LinkStatus, 'pending'>, placeId?: string): Promise<TikTokLink | null> {
    return this.update<TikTokLink, TikTokLink | null>('links', (rows) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return { result: null };
      const link: TikTokLink = { ...rows[i], status, reviewedAt: new Date().toISOString() };
      if (status === 'approved') link.placeId = placeId;
      else delete link.placeId;
      const next = rows.slice();
      next[i] = link;
      return { rows: next, result: link };
    });
  }

  async addReport(r: ClosedReport, sinceIso = defaultReportSince(r.at)): Promise<{ duplicate: boolean }> {
    const since = Date.parse(sinceIso);
    return this.update<ClosedReport, { duplicate: boolean }>('reports', (rows) => {
      const dup = rows.some((x) => x && x.placeId === r.placeId && x.client === r.client && Date.parse(x.at) >= since);
      if (dup) return { result: { duplicate: true } };
      return { rows: [...rows, r], result: { duplicate: false } };
    });
  }

  async listReports(sinceIso: string, placeId?: string): Promise<ClosedReport[]> {
    const since = Date.parse(sinceIso);
    const rows = await this.read<ClosedReport>('reports');
    return rows.filter((r) => r && Date.parse(r.at) >= since && (!placeId || r.placeId === placeId));
  }

  async listModeration(): Promise<PlaceModeration[]> {
    const rows = await this.read<PlaceModeration>('moderation');
    return rows.filter((m) => m && typeof m.placeId === 'string' && (m.status === 'hidden' || m.status === 'visible'));
  }

  async setModeration(m: PlaceModeration): Promise<void> {
    await this.update<PlaceModeration, void>('moderation', (rows) => ({
      rows: [...rows.filter((x) => x && x.placeId !== m.placeId), m],
      result: undefined,
    }));
  }

  async clearModeration(placeId: string): Promise<boolean> {
    return this.update<PlaceModeration, boolean>('moderation', (rows) => {
      const next = rows.filter((x) => x && x.placeId !== placeId);
      return next.length === rows.length ? { result: false } : { rows: next, result: true };
    });
  }
}

// ---------------------------------------------------------------- Supabase store

const SUPABASE_TIMEOUT_MS = 5000;
const MAX_ROWS = 20_000;

interface LinkRow {
  id: number | string;
  url: string;
  video_id: string | null;
  author: string | null;
  author_name: string | null;
  title: string | null;
  hint: string | null;
  meta_ok: boolean | null;
  matched_place_id: string | null;
  place_id: string | null;
  status: string;
  created_at: string;
  reviewed_at: string | null;
  client_hash: string | null;
}

function rowToLink(r: LinkRow): TikTokLink {
  const link: TikTokLink = {
    id: String(r.id),
    url: r.url,
    metaOk: !!r.meta_ok,
    status: r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending',
    createdAt: r.created_at,
  };
  if (r.video_id) link.videoId = r.video_id;
  if (r.author) link.author = r.author;
  if (r.author_name) link.authorName = r.author_name;
  if (r.title) link.title = r.title;
  if (r.hint) link.hint = r.hint;
  if (r.matched_place_id) link.guessedPlaceId = r.matched_place_id;
  if (r.place_id) link.placeId = r.place_id;
  if (r.reviewed_at) link.reviewedAt = r.reviewed_at;
  if (r.client_hash) link.client = r.client_hash;
  return link;
}

const LINK_COLS =
  'id,url,video_id,author,author_name,title,hint,meta_ok,matched_place_id,place_id,status,created_at,reviewed_at,client_hash';

/** PostgREST qua fetch (không SDK), service key chỉ ở server, lỗi chỉ ghi HTTP status. */
export class SupabaseCommunityStore implements CommunityStore {
  readonly mode = 'supabase' as const;
  private readonly base: string;
  private readonly key: string;
  private readonly timeoutMs: number;

  constructor(cfg: { url: string; serviceKey: string; timeoutMs?: number }) {
    let u: URL;
    try {
      u = new URL(cfg.url);
    } catch {
      throw new Error('SUPABASE_URL không hợp lệ.');
    }
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('SUPABASE_URL phải dùng https.');
    this.base = u.origin + u.pathname.replace(/\/+$/, '') + '/rest/v1';
    this.key = cfg.serviceKey;
    this.timeoutMs = cfg.timeoutMs ?? SUPABASE_TIMEOUT_MS;
  }

  private async req(pathAndQuery: string, init: RequestInit): Promise<Response> {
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
    } catch {
      throw new Error(ctrl.signal.aborted ? 'Supabase quá thời gian chờ.' : 'Không kết nối được Supabase.');
    } finally {
      clearTimeout(timer);
    }
  }

  private async rows<T>(pathAndQuery: string, what: string): Promise<T[]> {
    const res = await this.req(pathAndQuery, { method: 'GET' });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Supabase đọc ${what} lỗi HTTP ${res.status}`);
    }
    const data = (await res.json()) as unknown;
    return Array.isArray(data) ? (data as T[]) : [];
  }

  private async insert(table: string, row: unknown, query = '', prefer = 'return=minimal'): Promise<Response> {
    return this.req(`/${table}${query}`, { method: 'POST', headers: { Prefer: prefer }, body: JSON.stringify(row) });
  }

  async addEvent(e: CommunityEvent): Promise<void> {
    const res = await this.insert('events', {
      place_id: e.placeId,
      type: e.type,
      created_at: e.at,
      client_hash: e.client ?? null,
    });
    await res.body?.cancel().catch(() => {});
    if (!res.ok) throw new Error(`Supabase lưu event lỗi HTTP ${res.status}`);
  }

  async listEvents(sinceIso: string): Promise<CommunityEvent[]> {
    const q = `/events?select=place_id,type,created_at,client_hash&created_at=gte.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=${MAX_ROWS}`;
    const rows = await this.rows<{ place_id: string; type: string; created_at: string; client_hash: string | null }>(q, 'events');
    const out: CommunityEvent[] = [];
    for (const r of rows) {
      if (!isEventType(r.type) || typeof r.place_id !== 'string') continue;
      const e: CommunityEvent = { placeId: r.place_id, type: r.type, at: r.created_at };
      if (r.client_hash) e.client = r.client_hash;
      out.push(e);
    }
    return out;
  }

  async findLink(l: LinkQuery): Promise<TikTokLink | null> {
    const filter = l.videoId
      ? `or=(video_id.eq.${encodeURIComponent(l.videoId)},url.eq.${encodeURIComponent(l.url)})`
      : `url=eq.${encodeURIComponent(l.url)}`;
    const rows = await this.rows<LinkRow>(`/user_links?select=${LINK_COLS}&${filter}&limit=1`, 'user_links');
    return rows[0] ? rowToLink(rows[0]) : null;
  }

  async addLink(l: Omit<TikTokLink, 'id'>): Promise<{ link: TikTokLink; duplicate: boolean }> {
    const existing = await this.findLink(l);
    if (existing) return { link: existing, duplicate: true };
    const res = await this.insert(
      'user_links',
      {
        url: l.url,
        video_id: l.videoId ?? null,
        author: l.author ?? null,
        author_name: l.authorName ?? null,
        title: l.title ?? null,
        hint: l.hint ?? null,
        meta_ok: l.metaOk,
        matched_place_id: l.guessedPlaceId ?? null,
        status: 'pending',
        created_at: l.createdAt,
        client_hash: l.client ?? null,
      },
      `?select=${LINK_COLS}`,
      'return=representation',
    );
    if (res.status === 409) {
      await res.body?.cancel().catch(() => {});
      const again = await this.findLink(l);
      if (again) return { link: again, duplicate: true };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Supabase lưu link lỗi HTTP ${res.status}`);
    }
    const data = (await res.json()) as unknown;
    const row = Array.isArray(data) ? (data[0] as LinkRow | undefined) : undefined;
    if (!row) throw new Error('Supabase không trả link vừa lưu.');
    return { link: rowToLink(row), duplicate: false };
  }

  async listLinks(status?: LinkStatus): Promise<TikTokLink[]> {
    const f = status ? `&status=eq.${status}` : '';
    const rows = await this.rows<LinkRow>(`/user_links?select=${LINK_COLS}${f}&order=created_at.desc&limit=${MAX_ROWS}`, 'user_links');
    return rows.map(rowToLink);
  }

  async reviewLink(id: string, status: Exclude<LinkStatus, 'pending'>, placeId?: string): Promise<TikTokLink | null> {
    if (!/^\d{1,18}$/.test(id)) return null; // id bigserial
    const res = await this.req(`/user_links?id=eq.${id}&select=${LINK_COLS}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        status,
        place_id: status === 'approved' ? (placeId ?? null) : null,
        reviewed_at: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Supabase duyệt link lỗi HTTP ${res.status}`);
    }
    const data = (await res.json()) as unknown;
    const row = Array.isArray(data) ? (data[0] as LinkRow | undefined) : undefined;
    return row ? rowToLink(row) : null;
  }

  async addReport(r: ClosedReport, sinceIso = defaultReportSince(r.at)): Promise<{ duplicate: boolean }> {
    // Migration 003 bỏ unique (place_id, client_hash) để client báo lại được sau 90 ngày / sau khi quản trị
    // viên xác nhận "còn mở". Kiểm trùng trong cửa sổ ở đây; nếu 2 request trùng chạy song song lọt cả hai thì
    // vẫn vô hại vì phần đếm chỉ tính client KHÁC NHAU.
    const existing = await this.rows<{ id: number }>(
      `/reports?select=id&place_id=eq.${encodeURIComponent(r.placeId)}&client_hash=eq.${encodeURIComponent(r.client)}` +
        `&created_at=gte.${encodeURIComponent(sinceIso)}&limit=1`,
      'reports',
    );
    if (existing.length) return { duplicate: true };
    const res = await this.insert('reports', {
      place_id: r.placeId,
      client_hash: r.client,
      reason: r.reason ?? null,
      created_at: r.at,
    });
    await res.body?.cancel().catch(() => {});
    if (res.status === 409) return { duplicate: true }; // DB chưa chạy migration 003 (còn unique cũ)
    if (!res.ok) throw new Error(`Supabase lưu báo cáo lỗi HTTP ${res.status}`);
    return { duplicate: false };
  }

  async listReports(sinceIso: string, placeId?: string): Promise<ClosedReport[]> {
    const pf = placeId ? `&place_id=eq.${encodeURIComponent(placeId)}` : '';
    const q = `/reports?select=place_id,client_hash,created_at,reason${pf}&created_at=gte.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=${MAX_ROWS}`;
    const rows = await this.rows<{ place_id: string; client_hash: string | null; created_at: string; reason: string | null }>(q, 'reports');
    return rows
      .filter((r) => typeof r.place_id === 'string' && !!r.client_hash)
      .map((r) => ({
        placeId: r.place_id,
        client: r.client_hash as string,
        at: r.created_at,
        ...(r.reason ? { reason: r.reason } : {}),
      }));
  }

  async listModeration(): Promise<PlaceModeration[]> {
    const rows = await this.rows<{ place_id: string; status: string; note: string | null; updated_at: string }>(
      `/place_moderation?select=place_id,status,note,updated_at&limit=${MAX_ROWS}`,
      'place_moderation',
    );
    const out: PlaceModeration[] = [];
    for (const r of rows) {
      if (typeof r.place_id !== 'string' || (r.status !== 'hidden' && r.status !== 'visible')) continue;
      out.push({ placeId: r.place_id, status: r.status, at: r.updated_at, ...(r.note ? { note: r.note } : {}) });
    }
    return out;
  }

  async setModeration(m: PlaceModeration): Promise<void> {
    const res = await this.insert(
      'place_moderation',
      { place_id: m.placeId, status: m.status, note: m.note ?? null, updated_at: m.at },
      '?on_conflict=place_id',
      'resolution=merge-duplicates,return=minimal',
    );
    await res.body?.cancel().catch(() => {});
    if (!res.ok) throw new Error(`Supabase lưu quyết định lỗi HTTP ${res.status}`);
  }

  async clearModeration(placeId: string): Promise<boolean> {
    const res = await this.req(`/place_moderation?place_id=eq.${encodeURIComponent(placeId)}&select=place_id`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Supabase xoá quyết định lỗi HTTP ${res.status}`);
    }
    const data = (await res.json()) as unknown;
    return Array.isArray(data) && data.length > 0;
  }
}

/** Store cộng đồng theo storeMode(); null = chế độ url (không lưu được). */
export function getCommunityStore(): CommunityStore | null {
  const mode = storeMode();
  if (mode === 'supabase') return new SupabaseCommunityStore(serverEnv().supabase!);
  if (mode === 'file') return new FileCommunityStore();
  return null;
}
