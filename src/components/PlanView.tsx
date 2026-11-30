'use client';

import Link from 'next/link';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { closedFeedback, reportClosed, trackEvents, type Feedback } from '@/lib/communityClient';
import { dayDirections, placeSearchUrl, SPLIT_NOTE, type MapPoint } from '@/lib/mapsLinks';
import {
  extraWarnings,
  formatDayDate,
  friendlyError,
  humanizeMessage,
  indexPlaces,
  nextRequestLists,
  sanitizePlan,
  timeline,
} from '@/lib/planView';
import { decodePlan } from '@/lib/store/urlCodec';
import type { DayPlan, FreeSlot, Place, Plan, PlanItem } from '@/lib/types';
import { parseLastPlan, readLastPlanRaw, requestPlan, savePlan, storeLastPlan, type PlanBundle } from './clientApi';
import DayMap from './DayMap';
import { AREA_LABEL, BUDGETS, CATEGORY, CITY_LABEL, DAY_GRADIENTS, MEAL_LABEL, PACES, PRICE_LABEL } from './meta';

const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY?.trim() || '';

type Props =
  | { source: 'session' }
  | { source: 'code'; code: string; places: Place[] }
  | { source: 'saved'; bundle: PlanBundle; sharePath: string };

const noopSubscribe = () => () => {};

type Action = { kind: 'lock' | 'swap' | 'remove' | 'reroll'; placeId?: string };

function initialFromProps(props: Props): { bundle: PlanBundle | null; broken: boolean; sharePath: string | null } {
  if (props.source === 'saved') return { bundle: props.bundle, broken: false, sharePath: props.sharePath };
  if (props.source === 'code') {
    const plan = decodePlan(props.code); // giải mã ở client (hàm đồng bộ, không phụ thuộc node)
    if (!plan) return { bundle: null, broken: true, sharePath: null };
    return { bundle: { plan, places: props.places, seed: 1 }, broken: false, sharePath: `/plan?c=${props.code}` };
  }
  return { bundle: null, broken: false, sharePath: null };
}

export default function PlanView(props: Props) {
  const init = useMemo(() => initialFromProps(props), [props]);
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => '');
  // Lịch vừa tạo ở trang chủ nằm trong sessionStorage (chuỗi JSON → snapshot ổn định).
  const sessionRaw = useSyncExternalStore(
    noopSubscribe,
    () => (props.source === 'session' ? readLastPlanRaw() : null),
    () => null,
  );
  const sessionBundle = useMemo(() => parseLastPlan(sessionRaw), [sessionRaw]);
  const [override, setBundle] = useState<PlanBundle | null>(null);
  const bundle = override ?? (props.source === 'session' ? sessionBundle : init.bundle);
  const ready = props.source !== 'session' || hydrated;
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sharePath, setSharePath] = useState<string | null>(init.sharePath);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const known = useMemo(() => indexPlaces(bundle?.places ?? []), [bundle]);
  const view = useMemo(() => (bundle ? sanitizePlan(bundle.plan, known) : null), [bundle, known]);

  if (!ready) return <LoadingCard text="Đang mở lịch trình…" />;
  if (init.broken) {
    return (
      <EmptyCard
        emoji="🔗"
        title="Link lịch trình bị hỏng"
        text="Mã trong link không đọc được (có thể bị cắt khi sao chép). Nhờ người gửi copy lại link đầy đủ nhé."
      />
    );
  }
  if (!bundle || !view) {
    return <EmptyCard emoji="🗺️" title="Chưa có lịch trình" text="Điền form ở trang chủ để mình xếp lịch cho bạn nhé." />;
  }

  const plan = view.plan;
  const req = plan.request;
  const locked = new Set(req.lockedIds ?? []);
  const excluded = req.excludedIds ?? [];

  async function regenerate(action: Action) {
    if (!bundle) return;
    const id = action.placeId;
    const lk = new Set(locked);
    const ex = [...excluded];
    let seed = bundle.seed;
    if (action.kind === 'lock' && id) {
      if (lk.has(id)) lk.delete(id);
      else lk.add(id);
    }
    if ((action.kind === 'swap' || action.kind === 'remove') && id) {
      ex.push(id);
      lk.delete(id);
    }
    if (action.kind === 'swap' || action.kind === 'reroll') seed = (seed % 100000) + 1;
    // Tín hiệu trend (gửi nền, lỗi bỏ qua): Khóa → keep, Đổi/Xóa → remove.
    if (id && action.kind === 'lock' && lk.has(id)) trackEvents({ placeId: id, type: 'keep' });
    if (id && (action.kind === 'swap' || action.kind === 'remove')) trackEvents({ placeId: id, type: 'remove' });
    const lists = nextRequestLists(lk, ex);
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const next = await requestPlan({ request: { ...req, ...lists }, seed });
      setBundle(next);
      storeLastPlan(next);
      setSharePath(null);
      setCopied(false);
      const name = id ? (known[id]?.name ?? id) : '';
      setNotice(
        action.kind === 'lock'
          ? lk.has(id!)
            ? `Đã khóa “${name}” — lần xếp lại sau vẫn giữ điểm này.`
            : `Đã mở khóa “${name}”.`
          : action.kind === 'swap'
            ? `Đã đổi “${name}” sang điểm khác.`
            : action.kind === 'remove'
              ? `Đã bỏ “${name}” khỏi lịch và xếp lại.`
              : 'Đã xếp lại lịch (giữ các điểm đã khóa).',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    setSaving(true);
    setError(null);
    try {
      const { path } = await savePlan(bundle!.plan);
      setSharePath(path);
      const ids = new Set(bundle!.plan.days.flatMap((d) => d.items.map((it) => it.placeId)));
      trackEvents([...ids].map((placeId) => ({ placeId, type: 'save' as const })));
      setCopied(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const shareUrl = sharePath ? `${origin}${sharePath}` : '';
  async function copy() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
    } catch {
      const el = document.getElementById('share-link') as HTMLInputElement | null;
      el?.select();
      setCopied(false);
      setError('Trình duyệt chặn copy tự động — link đã được bôi đen, bạn nhấn giữ để copy nhé.');
    }
  }

  const status = plan.status ?? 'ok';
  const errors = plan.errors ?? [];
  const warnings = extraWarnings(plan);
  const pace = PACES.find((p) => p.id === (req.pace ?? 'normal'));
  const budget = BUDGETS.find((b) => b.id === req.budget);

  return (
    <div className="flex flex-col gap-5" aria-busy={!!busy}>
      <header className="rounded-3xl bg-gradient-to-br from-violet-600 via-fuchsia-500 to-pink-500 p-5 text-white shadow-xl">
        <Link href="/" className="text-sm font-bold text-white/90 hover:underline">
          ← Lên lịch mới
        </Link>
        <h1 className="mt-1 font-display text-3xl font-extrabold leading-tight">
          {CITY_LABEL[req.city] ?? req.city} {req.days} ngày 🎒
        </h1>
        <div className="mt-3 flex flex-wrap gap-2 text-sm font-bold">
          <span className="rounded-full bg-white/20 px-3 py-1">👯 {req.people} người</span>
          {pace && <span className="rounded-full bg-white/20 px-3 py-1">{pace.emoji} {pace.label}</span>}
          {budget && <span className="rounded-full bg-white/20 px-3 py-1">{budget.emoji} {budget.label}</span>}
          {req.hotel && <span className="rounded-full bg-white/20 px-3 py-1">🏨 {req.hotel.name}</span>}
          <StatusBadge status={status} />
        </div>
      </header>

      {status === 'failed' && (
        <section role="alert" className="rounded-3xl border-2 border-red-300 bg-red-50 p-5 text-red-900">
          <h2 className="font-display text-xl font-extrabold">😢 Chưa lên được lịch</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {(errors.length ? errors : [{ code: '', message: 'Không có ngày nào xếp được.' }]).map((e, i) => {
              const f = friendlyError(e, known);
              return (
                <li key={i}>
                  <b>{f.title}</b> <span className="text-sm opacity-80">{f.detail}</span>
                </li>
              );
            })}
          </ul>
          <Link href="/" className="mt-4 inline-block rounded-2xl bg-red-600 px-4 py-2 font-bold text-white">
            Sửa lại thông tin
          </Link>
        </section>
      )}

      {status === 'partial' && errors.length > 0 && (
        <section className="rounded-3xl border-2 border-amber-300 bg-amber-50 p-4 text-amber-950">
          <h2 className="font-bold">⚠️ Lịch dùng được nhưng còn vài chỗ chưa trọn</h2>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
            {errors.map((e, i) => {
              const f = friendlyError(e, known);
              return (
                <li key={i}>
                  {f.title} <span className="opacity-75">({f.detail})</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {view.missingIds.length > 0 && (
        <section role="status" className="rounded-3xl border-2 border-orange-300 bg-orange-50 p-4 text-sm text-orange-950">
          🧹 {view.missingIds.length} điểm trong link này không còn trong dữ liệu (đã đổi tên hoặc ngừng hoạt động) nên mình đã
          bỏ qua. Bạn có thể bấm “Xếp lại” để lấp chỗ trống.
        </section>
      )}

      {warnings.length > 0 && (
        <details className="rounded-3xl bg-yellow-50 p-4 text-sm text-yellow-950 ring-2 ring-yellow-200">
          <summary className="cursor-pointer font-bold">💡 {warnings.length} lưu ý từ bộ xếp lịch</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {warnings.map((w, i) => (
              <li key={i}>{humanizeMessage(w, known)}</li>
            ))}
          </ul>
        </details>
      )}

      {notice && (
        <p role="status" className="rounded-2xl bg-teal-50 p-3 text-sm font-medium text-teal-900 ring-2 ring-teal-200">
          ✅ {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-2xl bg-red-50 p-3 text-sm font-medium text-red-800 ring-2 ring-red-200">
          😵 {error}
        </p>
      )}

      {plan.days.length > 0 && (
        <section className="flex flex-col gap-3 rounded-3xl bg-white p-4 shadow-md ring-2 ring-sky-200">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={share}
              disabled={saving || !!busy}
              className="flex-1 rounded-2xl bg-gradient-to-r from-sky-500 to-violet-600 px-4 py-3 font-bold text-white shadow-md disabled:opacity-60"
            >
              {saving ? 'Đang lưu…' : '💾 Lưu & chia sẻ'}
            </button>
            <button
              type="button"
              onClick={() => regenerate({ kind: 'reroll' })}
              disabled={!!busy}
              className="rounded-2xl bg-amber-300 px-4 py-3 font-bold text-ink shadow-md disabled:opacity-60"
            >
              {busy?.kind === 'reroll' ? 'Đang xếp…' : '🎲 Xếp lại'}
            </button>
          </div>
          {sharePath && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="share-link"
                readOnly
                value={shareUrl}
                onFocus={(e) => e.target.select()}
                className="min-w-0 flex-1 rounded-2xl border-2 border-sky-200 bg-sky-50 px-3 py-2 text-sm"
                aria-label="Link chia sẻ"
              />
              <button type="button" onClick={copy} className="rounded-2xl bg-sky-600 px-4 py-2 font-bold text-white">
                {copied ? 'Đã copy ✓' : '📋 Copy link'}
              </button>
            </div>
          )}
          <p className="text-xs text-ink/60">
            Mẹo: 🔒 khóa điểm bạn chắc chắn muốn đi, 🔄 đổi hoặc 🗑️ bỏ điểm không thích — lịch sẽ tự xếp lại.
          </p>
        </section>
      )}

      {plan.days.map((day, di) => (
        <DaySection
          key={day.day}
          day={day}
          index={di}
          description={bundle.descriptions?.[di]}
          known={known}
          locked={locked}
          busy={busy}
          hotel={req.hotel}
          onAction={regenerate}
        />
      ))}
    </div>
  );
}

function DaySection({
  day,
  index,
  description,
  known,
  locked,
  busy,
  hotel,
  onAction,
}: {
  day: DayPlan;
  index: number;
  description?: string;
  known: Record<string, Place>;
  locked: Set<string>;
  busy: Action | null;
  hotel?: { lat: number; lng: number; name: string };
  onAction: (a: Action) => void;
}) {
  const points: MapPoint[] = [
    ...(hotel ? [{ lat: hotel.lat, lng: hotel.lng, name: hotel.name }] : []),
    ...day.items.map((it) => known[it.placeId]).map((p) => ({ lat: p.lat, lng: p.lng, name: p.name, googlePlaceId: p.googlePlaceId })),
  ];
  const legs = dayDirections(points, hotel ? { returnTo: { lat: hotel.lat, lng: hotel.lng, name: hotel.name } } : {});
  const entries = timeline(day);
  const dateLabel = formatDayDate(day.date);

  return (
    <section className="overflow-hidden rounded-3xl bg-white shadow-md" aria-labelledby={`day-${day.day}`}>
      <div className={`bg-gradient-to-r ${DAY_GRADIENTS[index % DAY_GRADIENTS.length]} p-4 text-white`}>
        <h2 id={`day-${day.day}`} className="font-display text-2xl font-extrabold">
          Ngày {day.day}
          {dateLabel && <span className="ml-2 text-base font-semibold text-white/90">· {dateLabel}</span>}
        </h2>
        <p className="text-sm font-medium text-white/90">
          📍 Khu {AREA_LABEL[day.area] ?? day.area} · 🛵 đi lại ~{day.totalTravelMin} phút · {day.items.length} điểm
        </p>
      </div>

      <div className="flex flex-col gap-3 p-4">
        {description && <p className="rounded-2xl bg-violet-50 p-3 text-sm text-violet-950">{description}</p>}

        {MAPS_KEY && day.items.length > 0 && (
          <DayMap
            apiKey={MAPS_KEY}
            hotel={hotel}
            stops={day.items.map((it) => {
              const p = known[it.placeId];
              return { lat: p.lat, lng: p.lng, name: p.name, color: CATEGORY[p.category]?.dot ?? '#7c3aed' };
            })}
          />
        )}

        {legs.length > 0 && (
          <div className="rounded-2xl bg-sky-50 p-3 ring-2 ring-sky-100">
            <div className="flex flex-wrap gap-2">
              {legs.map((leg) => (
                <a
                  key={leg.index}
                  href={leg.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-2xl bg-sky-600 px-4 py-2 text-sm font-bold text-white shadow hover:bg-sky-700"
                >
                  🧭 Chỉ đường{leg.label ? ` · ${leg.label}` : ''}
                  {leg.returnsHome ? ' · 🏨 về KS' : ''}
                </a>
              ))}
            </div>
            {legs.some((l) => l.returnsHome) && (
              <p className="mt-2 text-xs text-sky-900">🏨 Đã gồm chặng quay về khách sạn cuối ngày.</p>
            )}
            {legs.length > 1 ? (
              <p className="mt-2 text-xs text-sky-900">
                ℹ️ {SPLIT_NOTE} Hết chặng này mở chặng tiếp theo nhé.
              </p>
            ) : (
              !MAPS_KEY && <p className="mt-2 text-xs text-sky-900">Mở Google Maps để xem bản đồ và chỉ đường cả ngày.</p>
            )}
          </div>
        )}

        <ol className="flex flex-col gap-3">
          {entries.map((e) =>
            e.kind === 'free' ? (
              <FreeCard key={`f-${e.slot.start}`} slot={e.slot} known={known} />
            ) : (
              <ItemCard
                key={`i-${e.item.placeId}`}
                item={e.item}
                n={e.index + 1}
                place={known[e.item.placeId]}
                locked={locked.has(e.item.placeId)}
                busy={busy}
                onAction={onAction}
              />
            ),
          )}
          {entries.length === 0 && (
            <li className="rounded-2xl bg-ink/5 p-4 text-sm">Ngày này chưa xếp được điểm nào.</li>
          )}
        </ol>
      </div>
    </section>
  );
}

function ItemCard({
  item,
  n,
  place,
  locked,
  busy,
  onAction,
}: {
  item: PlanItem;
  n: number;
  place: Place;
  locked: boolean;
  busy: Action | null;
  onAction: (a: Action) => void;
}) {
  const cat = CATEGORY[place.category] ?? CATEGORY.sight;
  const mine = busy?.placeId === place.id ? busy.kind : null;
  const [reporting, setReporting] = useState(false);
  const [report, setReport] = useState<Feedback | null>(null);
  async function onReportClosed() {
    if (reporting) return;
    const ok = window.confirm(
      `Báo “${place.name}” đã đóng cửa?

Chỉ báo khi bạn chắc chắn (đã tới nơi hoặc thấy thông báo chính thức). Khi đủ người báo, điểm sẽ tạm ẩn khỏi lịch trình.`,
    );
    if (!ok) return;
    setReporting(true);
    setReport(null);
    setReport(closedFeedback(await reportClosed(place.id), place.name));
    setReporting(false);
  }
  const closed = place.businessStatus && place.businessStatus !== 'OPERATIONAL';
  return (
    <li className={`rounded-2xl border-l-8 p-3 shadow-sm ring-1 ring-ink/5 ${cat.card}`}>
      {item.travelMinFromPrev > 0 && (
        <p className="mb-1 text-xs font-medium text-ink/60">🛵 di chuyển ~{item.travelMinFromPrev} phút</p>
      )}
      <div className="flex items-start gap-3">
        <span
          className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold text-white"
          style={{ background: cat.dot }}
          aria-hidden
        >
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-ink/80">
            {item.start} – {item.end}
          </p>
          <h3 className="font-display text-lg font-extrabold leading-snug">{place.name}</h3>
          <div className="mt-1 flex flex-wrap gap-1.5 text-xs font-bold">
            <span className={`rounded-full px-2 py-0.5 ${cat.chip}`}>
              {cat.emoji} {cat.label}
            </span>
            {item.meal && <span className="rounded-full bg-rose-500 px-2 py-0.5 text-white">🍽️ {MEAL_LABEL[item.meal]}</span>}
            <span className="rounded-full bg-white px-2 py-0.5 text-ink/80 ring-1 ring-ink/10">{PRICE_LABEL[place.priceLevel] ?? ''}</span>
            {locked && <span className="rounded-full bg-ink px-2 py-0.5 text-white">🔒 Đã khóa</span>}
            {place.needsVerification && (
              <span
                className="rounded-full bg-amber-300 px-2 py-0.5 text-ink"
                title="Thông tin do biên tập viên nhập, chưa đối chiếu Google — kiểm tra giờ mở cửa trước khi đi."
              >
                ⚠️ Cần kiểm chứng
              </span>
            )}
            {closed && <span className="rounded-full bg-red-600 px-2 py-0.5 text-white">⛔ Có thể đã đóng cửa</span>}
          </div>
          {item.note && <p className="mt-1 text-xs font-medium text-violet-800">✨ {item.note}</p>}
          {place.description && <p className="mt-1 line-clamp-3 text-sm text-ink/75">{place.description}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <a
              href={placeSearchUrl(place)}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-sky-700 ring-1 ring-sky-200"
            >
              🗺️ Mở Maps
            </a>
            <ActionBtn label={locked ? '🔓 Mở khóa' : '🔒 Khóa'} pending={mine === 'lock'} disabled={!!busy} onClick={() => onAction({ kind: 'lock', placeId: place.id })} />
            <ActionBtn label="🔄 Đổi" pending={mine === 'swap'} disabled={!!busy} onClick={() => onAction({ kind: 'swap', placeId: place.id })} />
            <ActionBtn label="🗑️ Xóa" pending={mine === 'remove'} disabled={!!busy} onClick={() => onAction({ kind: 'remove', placeId: place.id })} />
            <button
              type="button"
              onClick={onReportClosed}
              disabled={reporting}
              className="rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50"
            >
              {reporting ? '⏳ Đang gửi…' : '🚫 Báo đóng cửa'}
            </button>
          </div>
          {report && (
            <p
              role={report.tone === 'error' ? 'alert' : 'status'}
              className={`mt-2 rounded-xl p-2 text-xs font-medium ring-1 ${
                report.tone === 'error'
                  ? 'bg-red-50 text-red-900 ring-red-200'
                  : report.tone === 'warn'
                    ? 'bg-amber-50 text-amber-950 ring-amber-200'
                    : 'bg-lime-50 text-lime-950 ring-lime-200'
              }`}
            >
              {report.text}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

function ActionBtn({ label, pending, disabled, onClick }: { label: string; pending: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-xl bg-white px-3 py-1.5 text-xs font-bold text-ink ring-1 ring-ink/15 hover:bg-ink/5 disabled:opacity-50"
    >
      {pending ? '⏳ Đang xếp…' : label}
    </button>
  );
}

function FreeCard({ slot, known }: { slot: FreeSlot; known: Record<string, Place> }) {
  const sug = (slot.suggestionIds ?? []).map((id) => known[id]).filter(Boolean);
  return (
    <li className="rounded-2xl border-2 border-dashed border-teal-300 bg-teal-50/60 p-3">
      <p className="text-sm font-bold text-teal-900">
        😌 {slot.label || 'Nghỉ/tự do'} · {slot.minutes} phút{' '}
        <span className="font-medium text-teal-800/80">
          ({slot.start} – {slot.end})
        </span>
      </p>
      <p className="text-xs text-teal-900/80">Về khách sạn nghỉ, dạo quanh hoặc ghé quán gần đó.</p>
      {sug.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {sug.map((p) => (
            <a
              key={p.id}
              href={placeSearchUrl(p)}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-full bg-white px-3 py-1 text-xs font-bold text-teal-800 ring-1 ring-teal-200"
            >
              {CATEGORY[p.category]?.emoji} {p.name}
            </a>
          ))}
        </div>
      )}
    </li>
  );
}

function StatusBadge({ status }: { status: NonNullable<Plan['status']> }) {
  if (status === 'ok') return <span className="rounded-full bg-lime-300 px-3 py-1 text-ink">✅ Đi được</span>;
  if (status === 'partial') return <span className="rounded-full bg-amber-300 px-3 py-1 text-ink">⚠️ Gần đủ</span>;
  return <span className="rounded-full bg-red-200 px-3 py-1 text-red-900">❌ Chưa xếp được</span>;
}

export function LoadingCard({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-4" role="status" aria-live="polite">
      <div className="h-32 animate-pulse rounded-3xl bg-gradient-to-r from-pink-200 via-violet-200 to-sky-200" />
      <p className="text-center font-bold text-violet-800">⏳ {text}</p>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-20 animate-pulse rounded-2xl bg-white shadow-sm" />
      ))}
    </div>
  );
}

export function EmptyCard({ emoji, title, text }: { emoji: string; title: string; text: string }) {
  return (
    <div className="rounded-3xl bg-white p-6 text-center shadow-md ring-2 ring-pink-200">
      <p className="text-5xl" aria-hidden>
        {emoji}
      </p>
      <h1 className="mt-2 font-display text-2xl font-extrabold">{title}</h1>
      <p className="mt-2 text-ink/75">{text}</p>
      <Link
        href="/"
        className="mt-4 inline-block rounded-2xl bg-gradient-to-r from-pink-500 to-violet-600 px-5 py-3 font-bold text-white"
      >
        Lên lịch trình mới 🚀
      </Link>
    </div>
  );
}
