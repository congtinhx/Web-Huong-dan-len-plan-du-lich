'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { canMarkVisited, closedFeedback, hasVisited, markVisited, reportClosed, trackEvents, type Feedback } from '@/lib/communityClient';
import { estimateDayCost, estimateTripCost, formatVnd } from '@/lib/cost';
import { getCity } from '@/lib/geo';
import { dayDirections, placeSearchUrl, SPLIT_NOTE, type MapPoint } from '@/lib/mapsLinks';
import {
  applyManualOrder,
  extraWarnings,
  formatDayDate,
  friendlyError,
  humanizeMessage,
  indexPlaces,
  nextRequestLists,
  reorderDay,
  sanitizePlan,
  timeline,
} from '@/lib/planView';
import { BEAT_EMOJI, BEAT_LABEL, dayTakeaways, richParts, templateStory, type DayStory } from '@/lib/story';
import type { DayPlan, FreeSlot, Place, Plan, PlanItem } from '@/lib/types';
import { parseLastPlan, readLastPlanRaw, requestPlan, savePlan, storeLastPlan, type PlanBundle } from './clientApi';
import { Icon, type IconName } from './icons';
import { AREA_LABEL, BUDGETS, CATEGORY, CATEGORY_TONE, CITY_LABEL, MEAL_LABEL, PACES, PRICE_LABEL } from './meta';
import { PhotoHero, PhotoThumb } from './PlacePhoto';
import TripMap, { type MapStop } from './TripMap';

const MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY?.trim() || '';

/**
 * - session: lịch vừa tạo (sessionStorage / localStorage).
 * - saved:   lịch được chia sẻ — server đã giải mã + làm sạch (sanitizeSharedPlan) trước khi truyền vào.
 */
type Props = { source: 'session' } | { source: 'saved'; bundle: PlanBundle; sharePath: string };

const noopSubscribe = () => () => {};

type Action = { kind: 'lock' | 'swap' | 'remove' | 'reroll'; placeId?: string };
type Drag = { from: number; over: number };

function initialFromProps(props: Props): { bundle: PlanBundle | null; sharePath: string | null } {
  if (props.source === 'saved') return { bundle: props.bundle, sharePath: props.sharePath };
  return { bundle: null, sharePath: null };
}

/** Bỏ dấu tiếng Việt + lowercase để tìm kiếm "ho xuan huong" vẫn khớp "Hồ Xuân Hương". */
const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .trim();

function matches(p: Place | undefined, q: string): boolean {
  if (!p || !q) return !q;
  const cat = CATEGORY[p.category]?.label ?? '';
  return norm(`${p.name} ${cat} ${p.tags.join(' ')}`).includes(q);
}

function durationLabel(days: number) {
  return days <= 1 ? '1 Ngày' : `${days} Ngày ${days - 1} Đêm`;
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
  // Trạng thái giao diện workspace
  const [dayIdx, setDayIdx] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [mapQuery, setMapQuery] = useState('');
  const [mobileTab, setMobileTab] = useState<'list' | 'map'>('list');
  const [bellOpen, setBellOpen] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [storyOpen, setStoryOpen] = useState(true);

  const known = useMemo(() => indexPlaces(bundle?.places ?? []), [bundle]);
  const view = useMemo(() => (bundle ? sanitizePlan(bundle.plan, known) : null), [bundle, known]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  if (!ready) return <LoadingCard text="Đang mở lịch trình…" />;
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
    const { released, ...lists } = nextRequestLists(lk, ex);
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const fresh = await requestPlan({ request: { ...req, ...lists }, seed }, bundle);
      // Giữ thứ tự người dùng đã kéo thả: ngày nào vẫn đúng các điểm cũ thì áp lại thứ tự đó.
      const kept: Record<number, string[]> = {};
      const keptDays: number[] = [];
      const lostDays: number[] = [];
      let next = fresh;
      if (bundle.manualOrder && Object.keys(bundle.manualOrder).length) {
        const nk = indexPlaces(fresh.places);
        const days = fresh.plan.days.slice();
        for (const [k, order] of Object.entries(bundle.manualOrder)) {
          const dn = Number(k);
          const i = days.findIndex((d) => d.day === dn);
          const r = i >= 0 ? applyManualOrder(days[i], order, nk, { city: fresh.plan.request.city, hotel: fresh.plan.request.hotel }) : null;
          if (r) {
            days[i] = r.day;
            kept[dn] = order;
            keptDays.push(dn);
          } else lostDays.push(dn);
        }
        next = { ...fresh, plan: { ...fresh.plan, days }, ...(keptDays.length ? { manualOrder: kept } : {}) };
      }
      const tail = [
        keptDays.length ? `Đã giữ thứ tự bạn tự sắp ở ngày ${keptDays.sort((a, b) => a - b).join(', ')}.` : '',
        lostDays.length
          ? `Thứ tự bạn tự sắp ở ngày ${lostDays.sort((a, b) => a - b).join(', ')} không giữ được vì các điểm trong ngày đã thay đổi.`
          : '',
        released.length
          ? `Danh sách điểm đã bỏ chỉ giữ ${lists.excludedIds.length} điểm gần nhất nên ${released.length} điểm bỏ từ lâu có thể xuất hiện lại.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      setBundle(next);
      storeLastPlan(next);
      setSharePath(null);
      setCopied(false);
      if (action.kind !== 'lock') setSelectedId(null);
      const name = id ? (known[id]?.name ?? id) : '';
      setNotice(
        (action.kind === 'lock'
          ? lk.has(id!)
            ? `Đã khóa “${name}” — lần xếp lại sau vẫn giữ điểm này.`
            : `Đã mở khóa “${name}”.`
          : action.kind === 'swap'
            ? `Đã đổi “${name}” sang điểm khác.`
            : action.kind === 'remove'
              ? `Đã bỏ “${name}” khỏi lịch và xếp lại.`
              : 'Đã xếp lại lịch (giữ các điểm đã khóa).') + (tail ? ` ${tail}` : ''),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Kéo thả / nút ↑↓: đổi thứ tự trong ngày ở client, giờ giấc ước tính lại theo quãng đường. */
  function reorder(dayIndex: number, from: number, to: number) {
    if (!bundle || !view || busy) return;
    const d = view.plan.days[dayIndex];
    if (!d) return;
    const res = reorderDay(d, from, to, known, { city: req.city, hotel: req.hotel });
    if (res.day === d) return;
    const days = view.plan.days.map((x, i) => (i === dayIndex ? res.day : x));
    const next: PlanBundle = {
      ...bundle,
      plan: { ...bundle.plan, days },
      // Ghi nhớ thứ tự tự sắp để lần xếp lại sau áp lại (nếu ngày vẫn đúng các điểm này).
      manualOrder: { ...bundle.manualOrder, [d.day]: res.day.items.map((it) => it.placeId) },
    };
    setBundle(next);
    storeLastPlan(next);
    setSharePath(null);
    setCopied(false);
    setError(null);
    const name = known[d.items[from].placeId]?.name ?? '';
    setNotice(
      res.conflicts.length
        ? `Đã chuyển “${name}”. Lưu ý: ${res.conflicts.map((id) => known[id]?.name ?? id).join(', ')} có thể ngoài giờ mở cửa.`
        : `Đã chuyển “${name}” — giờ giấc được ước tính lại theo quãng đường.`,
    );
  }

  async function share() {
    setSaving(true);
    setError(null);
    try {
      const { path } = await savePlan(bundle!.plan);
      setSharePath(path);
      // Chỉ tính "save" cho điểm người dùng CHỦ ĐỘNG khóa: điểm do thuật toán tự chọn mà cũng được cộng điểm thì
      // điểm hay được xếp sẽ càng được xếp nhiều (tự khuếch đại).
      const inPlan = new Set(bundle!.plan.days.flatMap((d) => d.items.map((it) => it.placeId)));
      const chosen = [...locked].filter((id) => inPlan.has(id));
      if (chosen.length) trackEvents(chosen.map((placeId) => ({ placeId, type: 'save' as const })));
      setCopied(false);
      setMobileTab('list');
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

  function selectDay(i: number) {
    setDayIdx(i);
    setSelectedId(null);
    setHoveredId(null);
  }
  function toggleSelect(id: string) {
    setSelectedId((cur) => (cur === id ? null : id));
  }
  function selectFromMap(id: string) {
    setSelectedId(id);
    requestAnimationFrame(() => document.getElementById(`stop-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  const tripCost = estimateTripCost(plan, known);
  const status = plan.status ?? 'ok';
  const errors = plan.errors ?? [];
  const warnings = extraWarnings(plan);
  const pace = PACES.find((p) => p.id === (req.pace ?? 'normal'));
  const budget = BUDGETS.find((b) => b.id === req.budget);
  const city = getCity(req.city);
  const cityName = CITY_LABEL[req.city] ?? city?.name ?? req.city;
  const days = plan.days;
  const di = days.length ? Math.min(dayIdx, days.length - 1) : 0;
  const day: DayPlan | undefined = days[di];
  const dayCost = day ? estimateDayCost(day, known, req) : null;
  const activeId = hoveredId ?? selectedId;
  const q = norm(query);

  const stops: MapStop[] = day
    ? day.items.map((it, i) => {
        const p = known[it.placeId];
        return { id: it.placeId, lat: p.lat, lng: p.lng, name: p.name, n: i + 1 };
      })
    : [];
  const center = req.hotel ?? city?.center ?? (stops[0] ? { lat: stops[0].lat, lng: stops[0].lng } : { lat: 11.9404, lng: 108.4583 });

  const entries = day ? timeline(day) : [];
  const shown = q ? entries.filter((e) => e.kind === 'item' && matches(known[e.item.placeId], q)) : entries;
  const otherMatches = q
    ? days
        .map((d, i) => ({ i, day: d.day, count: i === di ? 0 : d.items.filter((it) => matches(known[it.placeId], q)).length }))
        .filter((x) => x.count > 0)
    : [];

  const mq = norm(mapQuery);
  const mapResults = mq
    ? days
        .flatMap((d, i) => d.items.map((it, k) => ({ di: i, day: d.day, item: it, n: k + 1, place: known[it.placeId] })))
        .filter((r) => matches(r.place, mq))
        .slice(0, 6)
    : [];

  const legs = (() => {
    if (!day || day.items.length === 0) return [];
    const points: MapPoint[] = [
      ...(req.hotel ? [{ lat: req.hotel.lat, lng: req.hotel.lng, name: req.hotel.name }] : []),
      ...day.items.map((it) => known[it.placeId]).map((p) => ({ lat: p.lat, lng: p.lng, name: p.name, googlePlaceId: p.googlePlaceId })),
    ];
    return dayDirections(points, req.hotel ? { returnTo: { lat: req.hotel.lat, lng: req.hotel.lng, name: req.hotel.name } } : {});
  })();

  const notifCount = warnings.length + (status === 'partial' ? errors.length : 0) + (view.missingIds.length ? 1 : 0);
  const selectedItem = day && selectedId ? day.items.findIndex((it) => it.placeId === selectedId) : -1;

  const warningList = (
    <ul className="space-y-2">
      {status === 'partial' &&
        errors.map((e, i) => {
          const f = friendlyError(e, known);
          return (
            <li key={`e${i}`} className="flex gap-2">
              <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <span>
                {f.title} <span className="text-slate-400">({f.detail})</span>
              </span>
            </li>
          );
        })}
      {view.missingIds.length > 0 && (
        <li className="flex gap-2">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0 text-orange-500" />
          <span>{view.missingIds.length} điểm trong link không còn trong dữ liệu nên đã được bỏ qua.</span>
        </li>
      )}
      {warnings.map((w, i) => (
        <li key={`w${i}`} className="flex gap-2">
          <Icon name="sparkles" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
          <span>{humanizeMessage(w, known)}</span>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="workspace flex h-dvh w-full overflow-hidden bg-[#F8FAFC] text-slate-800" aria-busy={!!busy}>
      <Sidebar />

      <div className="flex min-w-0 flex-1">
        {/* ───────────── Cột trái: lịch trình ───────────── */}
        <section
          className={`${mobileTab === 'map' ? 'hidden' : 'flex'} min-w-0 flex-1 flex-col overflow-y-auto lg:flex lg:w-[55%] lg:flex-none`}
          aria-label="Lịch trình chi tiết"
        >
          <div className="sticky top-0 z-20 bg-[#F8FAFC]/85 backdrop-blur-md">
            <div className="flex items-center gap-3 px-5 py-4 sm:px-8">
              <Link href="/" className="md:hidden" aria-label="Trang chủ">
                <Logo />
              </Link>
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Tìm kiếm trong lịch trình</span>
                <Icon name="search" className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Tìm kiếm..."
                  className="w-full rounded-full bg-slate-100/80 py-2.5 pl-11 pr-4 text-sm text-slate-800 outline-none ring-1 ring-transparent transition-all duration-200 placeholder:text-slate-400 hover:bg-slate-100 focus:bg-white focus:ring-emerald-300"
                />
              </label>
              <button
                type="button"
                onClick={() => regenerate({ kind: 'reroll' })}
                disabled={!!busy || days.length === 0}
                title="Xếp lại lịch (giữ các điểm đã khóa)"
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm transition-all duration-200 hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
              >
                <Icon name="shuffle" className={`h-4 w-4 ${busy?.kind === 'reroll' ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{busy?.kind === 'reroll' ? 'Đang xếp…' : 'Xếp lại'}</span>
              </button>
              <button
                type="button"
                onClick={share}
                disabled={saving || !!busy || days.length === 0}
                aria-label="Lưu & chia sẻ"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white shadow-sm transition-all duration-200 hover:bg-emerald-600 disabled:opacity-50 lg:hidden"
              >
                <Icon name="share" className="h-4 w-4" />
              </button>
            </div>
            <div className={`h-0.5 w-full overflow-hidden transition-opacity duration-200 ${busy || saving ? 'opacity-100' : 'opacity-0'}`}>
              <div className="h-full w-full animate-pulse bg-emerald-400" />
            </div>
          </div>

          <div className="mx-auto w-full max-w-3xl px-5 pb-28 sm:px-8 lg:pb-12">
            {/* Header hành trình */}
            <header className="pt-2">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-600">Lịch trình · {cityName}</p>
              <h1 className="mt-1.5 text-[28px] font-bold leading-tight tracking-tight text-slate-900 sm:text-[32px]">
                Hành trình khám phá {cityName}
              </h1>
              <p className="mt-1 text-[15px] text-slate-500">{durationLabel(req.days)}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <MetaChip icon="people">{req.people} người</MetaChip>
                {pace && <MetaChip>{pace.emoji} {pace.label}</MetaChip>}
                {budget && <MetaChip>{budget.emoji} {budget.label}</MetaChip>}
                {tripCost.perPerson > 0 && (
                  <MetaChip>
                    <span title="Ước tính ăn uống + vé tham quan theo giá trung bình, chưa gồm khách sạn và di chuyển">
                      💰 ~{formatVnd(tripCost.perPerson)}/người
                      {tripCost.people > 1 ? ` · ~${formatVnd(tripCost.group)} cả nhóm` : ''}
                    </span>
                  </MetaChip>
                )}
                {req.hotel && <MetaChip icon="hotel">{req.hotel.name}</MetaChip>}
                <StatusBadge status={status} />
              </div>
            </header>

            {sharePath && (
              <div className="mt-5 flex flex-col gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3 sm:flex-row sm:items-center">
                <Icon name="check" className="hidden h-5 w-5 shrink-0 text-emerald-600 sm:block" />
                <input
                  id="share-link"
                  readOnly
                  value={shareUrl}
                  onFocus={(e) => e.target.select()}
                  className="min-w-0 flex-1 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:ring-2 focus:ring-emerald-300"
                  aria-label="Link chia sẻ"
                />
                <button
                  type="button"
                  onClick={copy}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-all duration-200 hover:bg-emerald-700"
                >
                  <Icon name={copied ? 'check' : 'copy'} className="h-4 w-4" />
                  {copied ? 'Đã copy' : 'Copy link'}
                </button>
              </div>
            )}

            {status === 'failed' && (
              <Callout tone="red" icon="ban" title="Chưa lên được lịch" role="alert">
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {(errors.length ? errors : [{ code: '', message: 'Không có ngày nào xếp được.' }]).map((e, i) => {
                    const f = friendlyError(e, known);
                    return (
                      <li key={i}>
                        <b className="font-medium">{f.title}</b> <span className="opacity-75">{f.detail}</span>
                      </li>
                    );
                  })}
                </ul>
                <Link
                  href="/"
                  className="mt-3 inline-flex rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white transition-all duration-200 hover:bg-red-700"
                >
                  Sửa lại thông tin
                </Link>
              </Callout>
            )}

            {notifCount > 0 && (
              <details className="group mt-5 rounded-2xl border border-amber-200/70 bg-amber-50/60 p-4 text-sm text-amber-950 lg:hidden">
                <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
                  <Icon name="bell" className="h-4 w-4 text-amber-500" />
                  {notifCount} lưu ý từ bộ xếp lịch
                  <Icon name="down" className="ml-auto h-4 w-4 transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <div className="mt-3 text-amber-900/90">{warningList}</div>
              </details>
            )}

            {notice && (
              <p
                role="status"
                className="mt-5 flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              >
                <Icon name="check" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <span className="flex-1">{notice}</span>
                <button type="button" onClick={() => setNotice(null)} aria-label="Đóng" className="text-emerald-700/60 hover:text-emerald-900">
                  <Icon name="x" className="h-4 w-4" />
                </button>
              </p>
            )}
            {error && (
              <p role="alert" className="mt-5 flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="flex-1">{error}</span>
                <button type="button" onClick={() => setError(null)} aria-label="Đóng" className="text-red-700/60 hover:text-red-900">
                  <Icon name="x" className="h-4 w-4" />
                </button>
              </p>
            )}

            {days.length > 0 && day && (
              <>
                {/* Tabs chọn ngày */}
                <div role="tablist" aria-label="Chọn ngày" className="-mx-1 mt-7 flex gap-1.5 overflow-x-auto px-1 pb-1">
                  {days.map((d, i) => (
                    <button
                      key={d.day}
                      type="button"
                      role="tab"
                      aria-selected={i === di}
                      title={formatDayDate(d.date) || undefined}
                      onClick={() => selectDay(i)}
                      className={`shrink-0 rounded-full px-4 py-2 text-sm transition-all duration-200 ${
                        i === di
                          ? 'bg-emerald-200/70 font-medium text-emerald-950 shadow-sm'
                          : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                      }`}
                    >
                      Ngày {d.day}
                    </button>
                  ))}
                </div>

                {/* Thông tin ngày */}
                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-500">
                  {formatDayDate(day.date) && (
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="calendar" className="h-4 w-4 text-slate-400" />
                      {formatDayDate(day.date)}
                    </span>
                  )}
                  {day.area && (
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="pin" className="h-4 w-4 text-slate-400" />
                      Khu {AREA_LABEL[day.area] ?? day.area}
                    </span>
                  )}
                  <span>{day.items.length} điểm</span>
                  {dayCost && dayCost.perPerson > 0 && (
                    <span
                      className={dayCost.overBudget ? 'font-medium text-amber-700' : ''}
                      title="Ước tính ăn uống + vé tham quan, chưa gồm khách sạn và di chuyển"
                    >
                      💰 ~{formatVnd(dayCost.perPerson)}/người
                      {req.people > 1 ? ` (~${formatVnd(dayCost.group)} cả nhóm)` : ''}
                      {dayCost.overBudget ? ' · vượt mức ngân sách đã chọn' : ''}
                    </span>
                  )}
                </div>

                {legs.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {legs.map((leg) => (
                      <a
                        key={leg.index}
                        href={leg.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-700 ring-1 ring-sky-100 transition-all duration-200 hover:bg-sky-100"
                      >
                        <Icon name="navigation" className="h-3.5 w-3.5" />
                        Chỉ đường{leg.label ? ` · ${leg.label}` : ''}
                        {leg.returnsHome ? ' · về KS' : ''}
                      </a>
                    ))}
                  </div>
                )}
                {legs.length > 1 && <p className="mt-2 text-xs leading-relaxed text-slate-400">{SPLIT_NOTE}</p>}

                <StoryCard
                  story={pickStory(bundle.stories?.[di], bundle.descriptions?.[di], day, known)}
                  takeaways={dayTakeaways(day, known)}
                  names={day.items.map((it) => known[it.placeId]?.name ?? '')}
                  open={storyOpen}
                  onToggle={() => setStoryOpen((o) => !o)}
                />

                {/* Timeline */}
                <ol className="mt-6">
                  {shown.map((e, k) =>
                    e.kind === 'free' ? (
                      <FreeRow key={`f-${e.slot.start}`} slot={e.slot} known={known} isLast={k === shown.length - 1} />
                    ) : (
                      <ItemRow
                        key={`i-${e.item.placeId}`}
                        item={e.item}
                        index={e.index}
                        total={day.items.length}
                        isFirst={k === 0}
                        isLast={k === shown.length - 1}
                        fromHotel={!!req.hotel && e.index === 0}
                        dayDate={day.date}
                        place={known[e.item.placeId]}
                        locked={locked.has(e.item.placeId)}
                        busy={busy}
                        active={activeId === e.item.placeId}
                        selected={selectedId === e.item.placeId}
                        drag={drag}
                        onSelect={() => toggleSelect(e.item.placeId)}
                        onHover={setHoveredId}
                        onAction={regenerate}
                        onMove={(to) => reorder(di, e.index, to)}
                        onDragStart={(i) => setDrag({ from: i, over: i })}
                        onDragOver={(i) => setDrag((d) => (d && d.over !== i ? { ...d, over: i } : d))}
                        onDrop={() => {
                          if (drag) reorder(di, drag.from, drag.over);
                          setDrag(null);
                        }}
                        onDragEnd={() => setDrag(null)}
                      />
                    ),
                  )}
                  {entries.length === 0 && (
                    <li className="rounded-2xl border border-dashed border-slate-200 bg-white/60 p-5 text-center text-sm text-slate-500">
                      Ngày này chưa xếp được điểm nào.
                    </li>
                  )}
                  {q && shown.length === 0 && entries.length > 0 && (
                    <li className="rounded-2xl border border-dashed border-slate-200 bg-white/60 p-5 text-center text-sm text-slate-500">
                      Không có điểm nào khớp “{query.trim()}” trong Ngày {day.day}.
                      {otherMatches.length > 0 && (
                        <span className="mt-3 flex flex-wrap justify-center gap-2">
                          {otherMatches.map((m) => (
                            <button
                              key={m.i}
                              type="button"
                              onClick={() => selectDay(m.i)}
                              className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 transition-all duration-200 hover:bg-emerald-100"
                            >
                              Ngày {m.day} · {m.count} kết quả
                            </button>
                          ))}
                        </span>
                      )}
                    </li>
                  )}
                </ol>

                <p className="mt-6 text-xs leading-relaxed text-slate-400">
                  Mẹo: bấm vào một điểm để khóa, đổi hoặc xóa · kéo biểu tượng <Icon name="grip" className="inline h-3.5 w-3.5" /> để sắp
                  xếp lại thứ tự trong ngày (giờ được ước tính lại theo quãng đường).
                </p>
              </>
            )}
          </div>
        </section>

        {/* ───────────── Cột phải: bản đồ ───────────── */}
        <section
          className={`${mobileTab === 'list' ? 'hidden' : 'block'} relative min-w-0 flex-1 lg:block lg:w-[45%] lg:flex-none lg:py-3 lg:pr-3`}
          aria-label="Bản đồ"
        >
          <div className="relative h-full w-full overflow-hidden lg:rounded-2xl lg:border lg:border-slate-200 lg:shadow-sm">
            <TripMap
              apiKey={MAPS_KEY || undefined}
              center={center}
              stops={stops}
              hotel={req.hotel}
              activeId={activeId}
              selectedId={selectedId}
              onSelect={selectFromMap}
              onHover={setHoveredId}
            >
              {/* Tìm địa điểm nổi */}
              <div className="absolute left-4 top-4 z-[1000] w-[min(20rem,calc(100%-11.5rem))]">
                <label className="relative block">
                  <span className="sr-only">Tìm điểm trên bản đồ</span>
                  <Icon name="search" className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={mapQuery}
                    onChange={(e) => setMapQuery(e.target.value)}
                    placeholder="Tìm địa điểm…"
                    className="w-full rounded-xl bg-white py-2.5 pl-10 pr-3 text-sm text-slate-800 shadow-md outline-none ring-1 ring-slate-900/5 transition-all duration-200 placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-300"
                  />
                </label>
                {mq && (
                  <div className="mt-2 overflow-hidden rounded-xl bg-white py-1 shadow-lg ring-1 ring-slate-900/5">
                    {mapResults.length === 0 && <p className="px-3 py-2.5 text-sm text-slate-400">Không có điểm nào khớp.</p>}
                    {mapResults.map((r) => (
                      <button
                        key={`${r.di}-${r.item.placeId}`}
                        type="button"
                        onClick={() => {
                          setDayIdx(r.di);
                          setHoveredId(null);
                          setMapQuery('');
                          selectFromMap(r.item.placeId);
                        }}
                        className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-200 hover:bg-emerald-50"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-500 text-[11px] font-bold text-white">
                          {r.n}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-slate-800">{r.place?.name}</span>
                          <span className="block text-xs text-slate-400">
                            Ngày {r.day} · {r.item.start}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Tiện ích nhanh */}
              <div className="absolute right-4 top-4 z-[1000] flex items-center gap-2">
                <button
                  type="button"
                  onClick={share}
                  disabled={saving || !!busy || days.length === 0}
                  title="Lưu & chia sẻ"
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-white px-3 text-sm font-medium text-slate-700 shadow-md ring-1 ring-slate-900/5 transition-all duration-200 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
                >
                  <Icon name="share" className="h-4 w-4" />
                  <span className="hidden xl:inline">{saving ? 'Đang lưu…' : 'Lưu & chia sẻ'}</span>
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setBellOpen((o) => !o)}
                    aria-expanded={bellOpen}
                    aria-label={`Thông báo (${notifCount})`}
                    className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-white text-slate-700 shadow-md ring-1 ring-slate-900/5 transition-all duration-200 hover:bg-slate-50"
                  >
                    <Icon name="bell" className="h-[18px] w-[18px]" />
                    {notifCount > 0 && (
                      <span className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-bold text-white ring-2 ring-white">
                        {notifCount}
                      </span>
                    )}
                  </button>
                  {bellOpen && (
                    <div className="absolute right-0 top-12 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-4 text-sm text-slate-600 shadow-xl ring-1 ring-slate-900/5">
                      <div className="mb-3 flex items-center justify-between">
                        <p className="font-semibold text-slate-900">Lưu ý từ bộ xếp lịch</p>
                        <button type="button" onClick={() => setBellOpen(false)} aria-label="Đóng" className="text-slate-400 hover:text-slate-700">
                          <Icon name="x" className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="max-h-72 overflow-y-auto pr-1">
                        {notifCount ? warningList : <p className="text-slate-400">Không có lưu ý nào — lịch trình ổn rồi 🎉</p>}
                      </div>
                    </div>
                  )}
                </div>
                <span
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-teal-500 text-sm font-semibold text-white shadow-md ring-2 ring-white"
                  title="Tài khoản (sắp ra mắt)"
                  aria-label="Tài khoản"
                >
                  B
                </span>
              </div>

              {/* Mobile: thẻ xem nhanh điểm đang chọn */}
              {day && selectedItem >= 0 && (
                <div className="absolute inset-x-4 bottom-20 z-[1000] lg:hidden">
                  <MapPeek
                    item={day.items[selectedItem]}
                    n={selectedItem + 1}
                    place={known[day.items[selectedItem].placeId]}
                    onOpen={() => {
                      setMobileTab('list');
                      selectFromMap(day.items[selectedItem].placeId);
                    }}
                    onClose={() => setSelectedId(null)}
                  />
                </div>
              )}
            </TripMap>
          </div>
        </section>
      </div>

      {/* Mobile: chuyển Danh sách ↔ Bản đồ */}
      <div className="fixed bottom-4 left-1/2 z-[1200] flex -translate-x-1/2 rounded-full border border-slate-200 bg-white/95 p-1 shadow-lg backdrop-blur lg:hidden">
        {(
          [
            ['list', 'list', 'Danh sách'],
            ['map', 'map', 'Bản đồ'],
          ] as const
        ).map(([id, icon, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setMobileTab(id)}
            aria-pressed={mobileTab === id}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition-all duration-200 ${
              mobileTab === id ? 'bg-emerald-500 font-medium text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Icon name={icon} className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ───────────────────────── AI Travel Story ───────────────────────── */

function isStory(v: unknown): v is DayStory {
  const s = v as DayStory | undefined;
  return !!s && typeof s.title === 'string' && typeof s.intro === 'string' && Array.isArray(s.beats);
}

/** Câu chuyện từ API → đoạn mô tả cũ (sessionStorage/link cũ) → câu chuyện mẫu dựng ở client. */
function pickStory(story: unknown, legacy: string | undefined, day: DayPlan, known: Record<string, Place>): DayStory {
  if (isStory(story) && (story.intro || story.beats.length)) return story;
  const tpl = templateStory(day, known);
  if (legacy && legacy.trim()) return { title: tpl.title, intro: legacy.trim(), beats: [] };
  return tpl;
}

function Rich({ text, names }: { text: string; names: string[] }) {
  return (
    <>
      {richParts(text, names).map((p, i) =>
        p.bold ? (
          <strong key={i} className="font-semibold text-slate-900">
            {p.text}
          </strong>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function StoryCard({
  story,
  takeaways,
  names,
  open,
  onToggle,
}: {
  story: DayStory;
  takeaways: { emoji: string; text: string }[];
  names: string[];
  open: boolean;
  onToggle: () => void;
}) {
  const hasBody = !!story.intro || story.beats.length > 0;
  return (
    <section
      aria-label="Câu chuyện hành trình trong ngày"
      className="mt-5 rounded-2xl border border-emerald-200/70 bg-gradient-to-br from-emerald-50/80 via-white to-teal-50/40 p-4 shadow-sm sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100/80 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
            ✨ AI Travel Story
          </span>
          <h2 className="mt-2 text-[17px] font-semibold leading-snug tracking-tight text-slate-900 sm:text-lg">{story.title}</h2>
        </div>
        {hasBody && (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-emerald-700 transition-all duration-200 hover:bg-emerald-100/70"
          >
            {open ? 'Thu gọn' : 'Đọc câu chuyện'}
            <Icon name="down" className={`h-3.5 w-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>

      {hasBody && (
        <div className={`grid transition-all duration-300 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
          <div className="overflow-hidden" inert={!open}>
            <div className="space-y-2.5 pt-3 text-[14.5px] leading-relaxed text-slate-700">
              {story.intro && (
                <p className="font-serif text-[15.5px] italic leading-relaxed text-slate-600">
                  <Rich text={story.intro} names={names} />
                </p>
              )}
              {story.beats.map((b) => (
                <div key={b.key} className="flex gap-3">
                  <span className="mt-[3px] inline-flex h-fit w-[5.5rem] shrink-0 items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                    <span aria-hidden>{BEAT_EMOJI[b.key]}</span>
                    {BEAT_LABEL[b.key]}
                  </span>
                  <p className="min-w-0 flex-1">
                    <Rich text={b.text} names={names} />
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {takeaways.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-emerald-100 pt-2.5">
          {takeaways.map((t) => (
            <span
              key={t.text}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/80 px-2.5 py-1 text-xs font-medium text-slate-600 ring-1 ring-emerald-100"
            >
              <span aria-hidden>{t.emoji}</span>
              {t.text}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

/* ───────────────────────── Sidebar ───────────────────────── */

function Logo() {
  return (
    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-white shadow-sm shadow-emerald-500/30">
      <Icon name="compass" className="h-5 w-5" strokeWidth={2} />
    </span>
  );
}

function NavItem({ icon, label, href, active, soon }: { icon: IconName; label: string; href?: string; active?: boolean; soon?: boolean }) {
  const cls = `group relative flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-200 ${
    active ? 'bg-emerald-50 text-emerald-600' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
  } ${soon ? 'cursor-default' : ''}`;
  const inner = (
    <>
      <Icon name={icon} className="h-5 w-5" />
      <span className="pointer-events-none absolute left-full z-50 ml-3 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs text-white opacity-0 shadow transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100">
        {label}
        {soon ? ' · sắp ra mắt' : ''}
      </span>
    </>
  );
  if (href) {
    return (
      <Link href={href} className={cls} aria-label={label}>
        {inner}
      </Link>
    );
  }
  return (
    <button type="button" className={cls} aria-label={label} aria-current={active ? 'page' : undefined} aria-disabled={soon || undefined}>
      {inner}
    </button>
  );
}

function Sidebar() {
  return (
    <aside className="hidden w-16 shrink-0 flex-col items-center border-r border-slate-200 bg-white py-4 md:flex">
      <Link href="/" aria-label="Trip Planner VN — trang chủ" className="transition-transform duration-200 hover:scale-105">
        <Logo />
      </Link>
      <nav className="mt-8 flex flex-1 flex-col items-center gap-2" aria-label="Điều hướng">
        <NavItem icon="home" label="Trang chủ" href="/" />
        <NavItem icon="route" label="Lịch trình" active />
        <NavItem icon="checklist" label="Checklist hành lý" soon />
        <NavItem icon="settings" label="Cài đặt" soon />
      </nav>
      <div className="flex flex-col items-center gap-2">
        <NavItem icon="help" label="Trợ giúp" soon />
        <NavItem icon="user" label="Tài khoản" soon />
      </div>
    </aside>
  );
}

/* ───────────────────────── Timeline ───────────────────────── */

function Rail({ time, line, active }: { time?: string; line: boolean; active?: boolean }) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center">
      {time && (
        <span
          className={`pt-4 text-[13px] font-semibold tabular-nums transition-colors duration-200 ${active ? 'text-emerald-600' : 'text-slate-500'}`}
        >
          {time}
        </span>
      )}
      {line && <span className={`${time ? 'mt-2' : ''} w-0 flex-1 border-l-2 border-dashed border-slate-300`} />}
    </div>
  );
}

function ItemRow({
  item,
  index,
  total,
  isFirst,
  isLast,
  fromHotel,
  dayDate,
  place,
  locked,
  busy,
  active,
  selected,
  drag,
  onSelect,
  onHover,
  onAction,
  onMove,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  item: PlanItem;
  index: number;
  total: number;
  isFirst: boolean;
  isLast: boolean;
  fromHotel: boolean;
  dayDate?: string;
  place: Place;
  locked: boolean;
  busy: Action | null;
  active: boolean;
  selected: boolean;
  drag: Drag | null;
  onSelect: () => void;
  onHover: (id: string | null) => void;
  onAction: (a: Action) => void;
  onMove: (to: number) => void;
  onDragStart: (i: number) => void;
  onDragOver: (i: number) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  const cat = CATEGORY[place.category] ?? CATEGORY.sight;
  const tone = CATEGORY_TONE[place.category] ?? CATEGORY_TONE.sight;
  const mine = busy?.placeId === place.id ? busy.kind : null;
  const [reporting, setReporting] = useState(false);
  const [report, setReport] = useState<Feedback | null>(null);
  // "Đã đến" chỉ bật khi ngày của mục đã tới (theo giờ máy người dùng) — tín hiệu visited mạnh nhất (+3).
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [visitedNow, setVisitedNow] = useState(false);
  const visited = visitedNow || (hydrated && hasVisited(place.id));
  const canVisit = hydrated && canMarkVisited(dayDate);
  const closed = place.businessStatus && place.businessStatus !== 'OPERATIONAL';
  const dragging = drag?.from === index;
  const dropHere = !!drag && drag.over === index && drag.from !== index;

  async function onReportClosed() {
    if (reporting) return;
    const ok = window.confirm(
      `Báo “${place.name}” đã đóng cửa?

Chỉ báo khi bạn chắc chắn (đã tới nơi hoặc thấy thông báo chính thức). Khi đủ người báo và được xác nhận, điểm sẽ tạm ẩn khỏi lịch trình.`,
    );
    if (!ok) return;
    setReporting(true);
    setReport(null);
    setReport(closedFeedback(await reportClosed(place.id), place.name));
    setReporting(false);
  }

  const cardState = selected
    ? 'border-emerald-400 bg-emerald-50/70 shadow-md ring-1 ring-emerald-400/20'
    : active
      ? 'border-emerald-400 bg-emerald-50/70 shadow-md'
      : 'border-slate-100 bg-white hover:border-slate-200 hover:shadow-md';

  return (
    <li
      id={`stop-${place.id}`}
      className="relative scroll-mt-24"
      onDragOver={(e: DragEvent) => {
        if (!drag) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onDragOver(index);
      }}
      onDrop={(e: DragEvent) => {
        if (!drag) return;
        e.preventDefault();
        onDrop();
      }}
    >
      {item.travelMinFromPrev > 0 && (
        <div className="flex gap-3 sm:gap-4">
          <Rail line={!isFirst} />
          <div className="flex items-center gap-2 py-1.5 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 font-medium text-sky-700">🛵 Di chuyển</span>~
            {item.travelMinFromPrev} phút{fromHotel ? ' từ khách sạn' : ''}
          </div>
        </div>
      )}
      <div className="flex gap-3 sm:gap-4">
        <Rail time={item.start} line={!isLast} active={active} />
        <div className="relative min-w-0 flex-1 pb-3">
          {dropHere && (
            <span
              className={`absolute inset-x-0 z-10 h-0.5 rounded-full bg-emerald-500 ${drag!.from > index ? '-top-1.5' : 'bottom-1.5'}`}
              aria-hidden
            />
          )}
          <article
            onMouseEnter={() => onHover(place.id)}
            onMouseLeave={() => onHover(null)}
            className={`rounded-2xl border shadow-sm transition-all duration-200 ${cardState} ${dragging ? 'scale-[0.98] opacity-50' : ''}`}
          >
            <div className="flex items-center gap-2 p-3">
              <button
                type="button"
                onClick={onSelect}
                aria-expanded={selected}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <PhotoThumb
                  place={place}
                  size={56}
                  className="h-14 w-14 rounded-xl"
                  fallback={
                    <span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-xl text-2xl ${tone.thumb}`} aria-hidden>
                      {cat.emoji}
                    </span>
                  }
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-xs text-slate-400">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold text-white transition-colors duration-200 ${
                        active ? 'bg-orange-700' : 'bg-orange-500'
                      }`}
                    >
                      {index + 1}
                    </span>
                    <span className="tabular-nums">
                      {item.start} – {item.end}
                    </span>
                    {locked && <Icon name="lock" className="h-3.5 w-3.5 text-slate-500" />}
                  </span>
                  <h3 className="mt-0.5 truncate text-[15px] font-semibold text-slate-900">{place.name}</h3>
                  <span className="mt-1.5 flex flex-wrap gap-1.5">
                    <Badge className={tone.badge}>{cat.label}</Badge>
                    {item.meal && <Badge className="bg-orange-50 text-orange-700 ring-1 ring-inset ring-orange-200">{MEAL_LABEL[item.meal]}</Badge>}
                    {PRICE_LABEL[place.priceLevel] && <Badge className="bg-slate-100 text-slate-600">{PRICE_LABEL[place.priceLevel]}</Badge>}
                    {place.needsVerification && (
                      <Badge
                        className="bg-amber-50 text-amber-700"
                        title="Thông tin do biên tập viên nhập, chưa đối chiếu Google — kiểm tra giờ mở cửa trước khi đi."
                      >
                        Cần kiểm chứng
                      </Badge>
                    )}
                    {closed && <Badge className="bg-red-50 text-red-700">Có thể đã đóng cửa</Badge>}
                  </span>
                </span>
              </button>
              <span
                draggable={total > 1 && !busy}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', place.id);
                  const card = e.currentTarget.closest('article');
                  if (card) e.dataTransfer.setDragImage(card, 24, 24);
                  onDragStart(index);
                }}
                onDragEnd={onDragEnd}
                title="Kéo để sắp xếp lại"
                aria-hidden
                className={`shrink-0 rounded-lg p-1.5 transition-all duration-200 ${
                  total > 1 ? 'cursor-grab text-slate-300 hover:bg-slate-100 hover:text-slate-500 active:cursor-grabbing' : 'text-slate-200'
                }`}
              >
                <Icon name="grip" className="h-5 w-5" />
              </span>
            </div>

            {selected && (
              <div className="border-t border-emerald-100 px-4 pb-4 pt-3">
                <PhotoHero place={place} className="mb-3" />
                {item.note && (
                  <p className="flex gap-1.5 text-xs font-medium text-emerald-700">
                    <Icon name="sparkles" className="h-3.5 w-3.5 shrink-0" />
                    {item.note}
                  </p>
                )}
                {place.description && <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{place.description}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <a href={placeSearchUrl(place)} target="_blank" rel="noopener noreferrer" className={`${actionCls} text-sky-700`}>
                    <Icon name="external" className="h-3.5 w-3.5" /> Mở Maps
                  </a>
                  <ActionBtn
                    icon={locked ? 'unlock' : 'lock'}
                    label={locked ? 'Mở khóa' : 'Khóa'}
                    pending={mine === 'lock'}
                    disabled={!!busy}
                    onClick={() => onAction({ kind: 'lock', placeId: place.id })}
                  />
                  <ActionBtn icon="swap" label="Đổi" pending={mine === 'swap'} disabled={!!busy} onClick={() => onAction({ kind: 'swap', placeId: place.id })} />
                  <ActionBtn icon="trash" label="Xóa" pending={mine === 'remove'} disabled={!!busy} onClick={() => onAction({ kind: 'remove', placeId: place.id })} />
                  {(canVisit || visited) && (
                    <button
                      type="button"
                      onClick={() => {
                        if (visited) return;
                        markVisited(place.id);
                        trackEvents({ placeId: place.id, type: 'visited' });
                        setVisitedNow(true);
                      }}
                      disabled={visited}
                      aria-pressed={visited}
                      title="Đánh dấu bạn đã tới điểm này — giúp người khác biết điểm nào đáng đi"
                      className={`${actionCls} ${visited ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'text-emerald-700'}`}
                    >
                      <Icon name="check" className="h-3.5 w-3.5" /> {visited ? 'Đã đến' : 'Tôi đã đến'}
                    </button>
                  )}
                  <button type="button" onClick={onReportClosed} disabled={reporting} className={`${actionCls} text-red-600 hover:border-red-200 hover:bg-red-50`}>
                    <Icon name="ban" className="h-3.5 w-3.5" /> {reporting ? 'Đang gửi…' : 'Báo đóng cửa'}
                  </button>
                  <span className="mx-1 h-5 w-px bg-slate-200" aria-hidden />
                  <button type="button" onClick={() => onMove(index - 1)} disabled={index === 0 || !!busy} className={actionCls} aria-label="Chuyển lên trước">
                    <Icon name="up" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMove(index + 1)}
                    disabled={index >= total - 1 || !!busy}
                    className={actionCls}
                    aria-label="Chuyển xuống sau"
                  >
                    <Icon name="down" className="h-3.5 w-3.5" />
                  </button>
                </div>
                {report && (
                  <p
                    role={report.tone === 'error' ? 'alert' : 'status'}
                    className={`mt-3 rounded-xl px-3 py-2 text-xs ${
                      report.tone === 'error'
                        ? 'bg-red-50 text-red-800'
                        : report.tone === 'warn'
                          ? 'bg-amber-50 text-amber-900'
                          : 'bg-emerald-50 text-emerald-900'
                    }`}
                  >
                    {report.text}
                  </p>
                )}
              </div>
            )}
          </article>
        </div>
      </div>
    </li>
  );
}

const actionCls =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-all duration-200 hover:border-slate-300 hover:bg-slate-50 disabled:opacity-40';

function ActionBtn({
  icon,
  label,
  pending,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  pending: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={actionCls}>
      <Icon name={icon} className={`h-3.5 w-3.5 ${pending ? 'animate-spin' : ''}`} />
      {pending ? 'Đang xếp…' : label}
    </button>
  );
}

function Badge({ className, title, children }: { className: string; title?: string; children: ReactNode }) {
  return (
    <span title={title} className={`rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 ${className}`}>
      {children}
    </span>
  );
}

function FreeRow({ slot, known, isLast }: { slot: FreeSlot; known: Record<string, Place>; isLast: boolean }) {
  const sug = (slot.suggestionIds ?? []).map((id) => known[id]).filter(Boolean);
  return (
    <li className="flex gap-3 sm:gap-4">
      <Rail time={slot.start} line={!isLast} />
      <div className="min-w-0 flex-1 pb-3">
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white/60 p-4">
          <p className="text-sm font-medium text-slate-700">
            😌 {slot.label || 'Nghỉ/tự do'} · {slot.minutes} phút{' '}
            <span className="font-normal text-slate-400">
              ({slot.start} – {slot.end})
            </span>
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Về khách sạn nghỉ, dạo quanh hoặc ghé quán gần đó.</p>
          {sug.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {sug.map((p) => (
                <a
                  key={p.id}
                  href={placeSearchUrl(p)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition-all duration-200 hover:border-emerald-300 hover:text-emerald-700"
                >
                  {CATEGORY[p.category]?.emoji} {p.name}
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function MapPeek({ item, n, place, onOpen, onClose }: { item: PlanItem; n: number; place: Place; onOpen: () => void; onClose: () => void }) {
  const cat = CATEGORY[place.category] ?? CATEGORY.sight;
  const tone = CATEGORY_TONE[place.category] ?? CATEGORY_TONE.sight;
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-white p-3 shadow-xl ring-1 ring-slate-900/5">
      <PhotoThumb
        place={place}
        size={48}
        className="h-12 w-12 rounded-xl"
        fallback={
          <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-xl ${tone.thumb}`} aria-hidden>
            {cat.emoji}
          </span>
        }
      />
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-2 text-xs text-slate-400">
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-orange-500 text-[11px] font-bold text-white">{n}</span>
          {item.start} – {item.end}
        </span>
        <span className="mt-0.5 block truncate text-sm font-semibold text-slate-900">{place.name}</span>
        <span className="text-xs font-medium text-emerald-600">Xem chi tiết →</span>
      </button>
      <button type="button" onClick={onClose} aria-label="Đóng" className="self-start text-slate-400 hover:text-slate-700">
        <Icon name="x" className="h-4 w-4" />
      </button>
    </div>
  );
}

/* ───────────────────────── Nhỏ lẻ ───────────────────────── */

function MetaChip({ icon, children }: { icon?: IconName; children: ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600">
      {icon && <Icon name={icon} className="h-3.5 w-3.5 text-slate-400" />}
      <span className="truncate">{children}</span>
    </span>
  );
}

function Callout({
  tone,
  icon,
  title,
  role,
  children,
}: {
  tone: 'red' | 'amber';
  icon: IconName;
  title: string;
  role?: string;
  children: ReactNode;
}) {
  const cls = tone === 'red' ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-950';
  return (
    <section role={role} className={`mt-5 rounded-2xl border p-4 text-sm ${cls}`}>
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Icon name={icon} className="h-5 w-5" /> {title}
      </h2>
      {children}
    </section>
  );
}

function StatusBadge({ status }: { status: NonNullable<Plan['status']> }) {
  if (status === 'ok')
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-medium text-emerald-700">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Đi được
      </span>
    );
  if (status === 'partial')
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-800">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" /> Gần đủ
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 px-3 py-1 text-xs font-medium text-red-700">
      <span className="h-1.5 w-1.5 rounded-full bg-red-500" /> Chưa xếp được
    </span>
  );
}

export function LoadingCard({ text }: { text: string }) {
  return (
    <div className="workspace flex h-dvh w-full overflow-hidden bg-[#F8FAFC]" role="status" aria-live="polite">
      <div className="hidden w-16 shrink-0 border-r border-slate-200 bg-white md:block" />
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-5 py-6 sm:px-8 lg:w-[55%] lg:flex-none">
        <div className="h-10 animate-pulse rounded-full bg-slate-200/70" />
        <div className="mt-4 h-8 w-2/3 animate-pulse rounded-lg bg-slate-200/70" />
        <div className="h-4 w-1/4 animate-pulse rounded bg-slate-200/60" />
        <p className="mt-2 text-sm text-slate-500">{text}</p>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-2xl border border-slate-100 bg-white" />
        ))}
      </div>
      <div className="hidden flex-1 p-3 pl-0 lg:block">
        <div className="h-full animate-pulse rounded-2xl bg-slate-200/50" />
      </div>
    </div>
  );
}

export function EmptyCard({ emoji, title, text }: { emoji: string; title: string; text: string }) {
  return (
    <div className="workspace flex min-h-dvh w-full flex-1 items-center justify-center bg-[#F8FAFC] p-6">
      <div className="w-full max-w-md rounded-3xl border border-slate-100 bg-white p-8 text-center shadow-sm">
        <p className="text-5xl" aria-hidden>
          {emoji}
        </p>
        <h1 className="mt-3 text-xl font-semibold text-slate-900">{title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-500">{text}</p>
        <Link
          href="/"
          className="mt-6 inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-medium text-white shadow-sm transition-all duration-200 hover:bg-emerald-600"
        >
          <Icon name="plusCircle" className="h-4 w-4" /> Lên lịch trình mới
        </Link>
      </div>
    </div>
  );
}
