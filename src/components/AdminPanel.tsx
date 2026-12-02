'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

/* ------------------------------------------------------------------ kiểu dữ liệu API */

interface PlaceLite {
  id: string;
  name: string;
  area: string;
  city: string;
}
type ClosedState = 'pending-review' | 'auto-hidden' | 'admin-hidden' | 'admin-visible' | 'reported';
interface ReportRow {
  placeId: string;
  name: string;
  reporters: number;
  hidden: boolean;
  state: ClosedState;
  lastAt?: string;
  reasons: string[];
  moderation?: { status: 'hidden' | 'visible'; at: string; note?: string };
}
interface PlacesResp {
  mode: string;
  policy: { threshold: number; requireReview: boolean; windowDays: number };
  clientIdentity: boolean;
  places: PlaceLite[];
  reports: ReportRow[];
}
type LinkStatus = 'pending' | 'approved' | 'rejected';
interface LinkRow {
  id: string;
  url: string;
  author?: string;
  authorName?: string;
  title?: string;
  hint?: string;
  metaOk: boolean;
  guessedPlaceId?: string;
  guessedPlaceName?: string;
  placeId?: string;
  placeName?: string;
  status: LinkStatus;
  createdAt: string;
  reviewedAt?: string;
}

const TOKEN_KEY = 'tp:admin-token';

const STATE_LABEL: Record<ClosedState, { text: string; cls: string }> = {
  'pending-review': { text: 'Chờ duyệt', cls: 'bg-amber-100 text-amber-800' },
  'auto-hidden': { text: 'Đang tự ẩn', cls: 'bg-red-100 text-red-700' },
  'admin-hidden': { text: 'Đã xác nhận đóng', cls: 'bg-red-100 text-red-700' },
  'admin-visible': { text: 'Đã xác nhận còn mở', cls: 'bg-emerald-100 text-emerald-700' },
  reported: { text: 'Chưa đủ báo cáo', cls: 'bg-slate-100 text-slate-600' },
};

const fmtTime = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
};

/** Gọi API quản trị; lỗi → ném Error có câu tiếng Việt. */
async function api<T>(token: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new Error('Không kết nối được máy chủ.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* không phải JSON */
  }
  if (!res.ok) {
    const msg = (data as { error?: unknown } | null)?.error;
    throw Object.assign(new Error(typeof msg === 'string' ? msg : `Lỗi máy chủ (${res.status}).`), { status: res.status });
  }
  return data as T;
}

export default function AdminPanel() {
  const [token, setToken] = useState('');
  const [input, setInput] = useState('');
  const [tab, setTab] = useState<'reports' | 'links'>('reports');
  const [places, setPlaces] = useState<PlacesResp | null>(null);
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [linkFilter, setLinkFilter] = useState<LinkStatus | 'all'>('pending');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    try {
      const t = sessionStorage.getItem(TOKEN_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- đọc token đã lưu của tab một lần khi mở trang
      if (t) setToken(t);
    } catch {
      /* bỏ qua */
    }
  }, []);

  const fail = useCallback((e: unknown) => {
    const err = e as Error & { status?: number };
    setError(err.message);
    if (err.status === 401) {
      setToken('');
      try {
        sessionStorage.removeItem(TOKEN_KEY);
      } catch {
        /* bỏ qua */
      }
    }
  }, []);

  const loadPlaces = useCallback(async () => {
    if (!token) return;
    try {
      setPlaces(await api<PlacesResp>(token, '/api/admin/places'));
    } catch (e) {
      fail(e);
    }
  }, [token, fail]);

  const loadLinks = useCallback(async () => {
    if (!token) return;
    try {
      const r = await api<{ links: LinkRow[] }>(token, `/api/admin/trend?status=${linkFilter}`);
      setLinks(r.links);
    } catch (e) {
      fail(e);
    }
  }, [token, linkFilter, fail]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tải dữ liệu khi có token
    void loadPlaces();
  }, [loadPlaces]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tải lại khi đổi bộ lọc
    void loadLinks();
  }, [loadLinks]);

  function login(e: React.FormEvent) {
    e.preventDefault();
    const t = input.trim();
    if (!t) return;
    setError(null);
    try {
      sessionStorage.setItem(TOKEN_KEY, t);
    } catch {
      /* bỏ qua */
    }
    setToken(t);
    setInput('');
  }

  function logout() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* bỏ qua */
    }
    setToken('');
    setPlaces(null);
    setLinks(null);
  }

  async function moderate(row: ReportRow, action: 'hide' | 'show' | 'reset', note: string) {
    setBusy(`${row.placeId}:${action}`);
    setError(null);
    try {
      await api(token, '/api/admin/places', { placeId: row.placeId, action, ...(note.trim() ? { note: note.trim().slice(0, 200) } : {}) });
      setNotice(
        action === 'hide'
          ? `Đã ẩn “${row.name}” khỏi lịch mới.`
          : action === 'show'
            ? `Đã xác nhận “${row.name}” còn mở — không tự ẩn nữa.`
            : `Đã đặt lại “${row.name}” về luật tự động.`,
      );
      await loadPlaces();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function review(link: LinkRow, action: 'approve' | 'reject', placeId: string) {
    setBusy(`${link.id}:${action}`);
    setError(null);
    try {
      await api(token, '/api/admin/trend', { id: link.id, action, ...(action === 'approve' ? { placeId } : {}) });
      setNotice(action === 'approve' ? 'Đã duyệt link — tính vào điểm hot.' : 'Đã từ chối link.');
      await loadLinks();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  const pendingReports = places?.reports.filter((r) => r.state === 'pending-review' || r.state === 'auto-hidden').length ?? 0;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-600">Trip Planner VN</p>
          <h1 className="text-2xl font-bold text-slate-900">Quản trị cộng đồng</h1>
        </div>
        {token && (
          <button type="button" onClick={logout} className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
            Đăng xuất
          </button>
        )}
      </header>

      {error && (
        <p role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </p>
      )}

      {!token ? (
        <form onSubmit={login} className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <label htmlFor="admin-token" className="text-sm font-semibold text-slate-700">
            Token quản trị (biến môi trường ADMIN_TOKEN)
          </label>
          <input
            id="admin-token"
            type="password"
            autoComplete="off"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-2 outline-none focus:ring-2 focus:ring-emerald-300"
          />
          <p className="text-xs text-slate-500">Token chỉ lưu trong tab này (sessionStorage) và chỉ gửi tới /api/admin của chính trang này.</p>
          <button type="submit" className="self-start rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
            Vào trang quản trị
          </button>
        </form>
      ) : (
        <>
          {places && (
            <section className="flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
              <p>
                Lưu trữ: <b>{places.mode}</b> · Ẩn điểm khi có <b>{places.policy.threshold}</b> người khác nhau báo trong{' '}
                {places.policy.windowDays} ngày ·{' '}
                {places.policy.requireReview ? (
                  <b className="text-amber-700">cần quản trị viên duyệt trước khi ẩn</b>
                ) : (
                  <b className="text-red-700">tự ẩn khi đủ người báo (không duyệt)</b>
                )}
              </p>
              {!places.clientIdentity && (
                <p className="rounded-xl bg-amber-50 p-2 text-amber-900">
                  ⚠️ Máy chủ không xác định được IP người dùng (self-host chưa đặt TRUST_PROXY). Mọi người đang dùng chung bộ
                  đếm rate limit; báo đóng cửa và tín hiệu trend sẽ không được ghi. Xem README, mục Biến môi trường.
                </p>
              )}
            </section>
          )}

          <nav className="flex gap-2" role="tablist">
            <TabBtn active={tab === 'reports'} onClick={() => setTab('reports')}>
              Báo đóng cửa{pendingReports ? ` (${pendingReports})` : ''}
            </TabBtn>
            <TabBtn active={tab === 'links'} onClick={() => setTab('links')}>
              Link TikTok
            </TabBtn>
          </nav>

          {tab === 'reports' ? (
            <ReportsTab rows={places?.reports ?? null} busy={busy} onModerate={moderate} onReload={loadPlaces} />
          ) : (
            <LinksTab
              rows={links}
              places={places?.places ?? []}
              filter={linkFilter}
              onFilter={setLinkFilter}
              busy={busy}
              onReview={review}
              onReload={loadLinks}
            />
          )}
        </>
      )}
    </>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${
        active ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
      }`}
    >
      {children}
    </button>
  );
}

function ReportsTab({
  rows,
  busy,
  onModerate,
  onReload,
}: {
  rows: ReportRow[] | null;
  busy: string | null;
  onModerate: (row: ReportRow, action: 'hide' | 'show' | 'reset', note: string) => void;
  onReload: () => void;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  if (!rows) return <p className="text-sm text-slate-500">Đang tải…</p>;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">{rows.length ? `${rows.length} địa điểm có báo cáo hoặc quyết định` : 'Chưa có báo cáo nào.'}</p>
        <button type="button" onClick={onReload} className="text-sm font-medium text-emerald-700 hover:underline">
          Tải lại
        </button>
      </div>
      {rows.map((r) => {
        const st = STATE_LABEL[r.state];
        const note = notes[r.placeId] ?? '';
        const b = (a: string) => busy === `${r.placeId}:${a}`;
        return (
          <article key={r.placeId} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-semibold text-slate-900">{r.name}</h2>
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>{st.text}</span>
              <span className="text-xs text-slate-500">
                {r.reporters} người báo{r.lastAt ? ` · gần nhất ${fmtTime(r.lastAt)}` : ''}
              </span>
            </div>
            {r.reasons.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-sm text-slate-600">
                {r.reasons.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            )}
            {r.moderation && (
              <p className="mt-2 text-xs text-slate-500">
                Quyết định lúc {fmtTime(r.moderation.at)}
                {r.moderation.note ? ` — ghi chú: ${r.moderation.note}` : ''}
              </p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                value={note}
                onChange={(e) => setNotes((n) => ({ ...n, [r.placeId]: e.target.value }))}
                maxLength={200}
                placeholder="Ghi chú (tuỳ chọn), vd: đã gọi điện xác nhận"
                className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
              />
              <button
                type="button"
                disabled={!!busy}
                onClick={() => onModerate(r, 'hide', note)}
                className="rounded-xl bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {b('hide') ? 'Đang lưu…' : 'Xác nhận đã đóng'}
              </button>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => onModerate(r, 'show', note)}
                className="rounded-xl bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {b('show') ? 'Đang lưu…' : 'Còn mở (bỏ ẩn)'}
              </button>
              {r.moderation && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => onModerate(r, 'reset', note)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  {b('reset') ? 'Đang lưu…' : 'Đặt lại'}
                </button>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}

function LinksTab({
  rows,
  places,
  filter,
  onFilter,
  busy,
  onReview,
  onReload,
}: {
  rows: LinkRow[] | null;
  places: PlaceLite[];
  filter: LinkStatus | 'all';
  onFilter: (f: LinkStatus | 'all') => void;
  busy: string | null;
  onReview: (l: LinkRow, action: 'approve' | 'reject', placeId: string) => void;
  onReload: () => void;
}) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const sorted = useMemo(() => [...places].sort((a, b) => a.name.localeCompare(b.name, 'vi')), [places]);
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select
          value={filter}
          onChange={(e) => onFilter(e.target.value as LinkStatus | 'all')}
          className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm"
          aria-label="Lọc theo trạng thái"
        >
          <option value="pending">Chờ duyệt</option>
          <option value="approved">Đã duyệt</option>
          <option value="rejected">Đã từ chối</option>
          <option value="all">Tất cả</option>
        </select>
        <button type="button" onClick={onReload} className="text-sm font-medium text-emerald-700 hover:underline">
          Tải lại
        </button>
      </div>
      {!rows ? (
        <p className="text-sm text-slate-500">Đang tải…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-500">Không có link nào.</p>
      ) : (
        rows.map((l) => {
          const pid = chosen[l.id] ?? l.placeId ?? l.guessedPlaceId ?? '';
          const b = (a: string) => busy === `${l.id}:${a}`;
          return (
            <article key={l.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{l.status}</span>
                <span>gửi {fmtTime(l.createdAt)}</span>
                {l.reviewedAt && <span>· xử lý {fmtTime(l.reviewedAt)}</span>}
                {!l.metaOk && <span>· không lấy được thông tin video</span>}
              </div>
              <a href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 block break-all text-sm font-medium text-sky-700 hover:underline">
                {l.url}
              </a>
              {(l.title || l.authorName || l.author) && (
                <p className="mt-1 text-sm text-slate-700">
                  {l.authorName ?? (l.author ? `@${l.author}` : '')}
                  {l.title ? ` — ${l.title}` : ''}
                </p>
              )}
              {l.hint && <p className="mt-1 text-sm text-slate-500">Người gửi ghi: {l.hint}</p>}
              <p className="mt-1 text-xs text-slate-500">
                {l.placeName ? `Đã gắn: ${l.placeName}` : l.guessedPlaceName ? `Máy đoán: ${l.guessedPlaceName}` : 'Chưa đoán được địa điểm'}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <select
                  value={pid}
                  onChange={(e) => setChosen((c) => ({ ...c, [l.id]: e.target.value }))}
                  className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm"
                  aria-label="Địa điểm của video"
                >
                  <option value="">— Chọn địa điểm —</option>
                  {sorted.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!!busy || !pid}
                  onClick={() => onReview(l, 'approve', pid)}
                  className="rounded-xl bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {b('approve') ? 'Đang lưu…' : 'Duyệt'}
                </button>
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => onReview(l, 'reject', pid)}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  {b('reject') ? 'Đang lưu…' : 'Từ chối'}
                </button>
              </div>
            </article>
          );
        })
      )}
    </section>
  );
}
