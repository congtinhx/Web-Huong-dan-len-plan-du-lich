import { travelMinutes, type LatLng } from '@/lib/geo';
import type { DayPlan, FreeSlot, MealSlot, Place, Plan, PlanItem, TripRequest } from '@/lib/types';
import { kMedoids } from './cluster';
import { mulberry32, shuffle } from './rng';
import { MAX_ACT_CANDIDATES, routeDay } from './route';
import {
  baseScore,
  interestKeys,
  isHot,
  isLowProfile,
  LARGE_GROUP,
  makeScoreContext,
  mealAdjust,
  type ScoreContext,
} from './score';
import {
  DAY_END,
  DAY_START,
  MAX_ACTIVITIES_PER_DAY,
  MAX_LEG_MIN,
  MAX_TRIP_DAYS,
  MEAL_ORDER,
  MEAL_WINDOWS,
  MIN_TRIP_DAYS,
  PREDAWN_SAFETY_BEFORE,
  RELAXED_START,
  SUNRISE_MAX_LEG_MIN,
  activityWindows,
  addDays,
  clipWindows,
  dayFrame,
  defaultStartDate,
  earliestFit,
  fmtMin,
  isValidDate,
  openWindows,
  parseClock,
  weekdayOf,
  type DayFrame,
} from './time';
import type { PlannerOptions, RouteNode, RouteResult, RouteStep } from './types';
import { cityConfigFor, resolveCityId, sameAsGroups, validatePlan } from './validate';

export { sameAsGroups, validatePlan } from './validate';
export type { PlannerOptions } from './types';
export { MAX_TRIP_DAYS, MIN_TRIP_DAYS } from './time';

/** Mã lỗi/cảnh báo có cấu trúc trong Plan.errors. */
export const PLAN_ERROR = {
  DAYS_OUT_OF_RANGE: 'DAYS_OUT_OF_RANGE',
  NO_PLACES: 'NO_PLACES',
  INVALID_TIMES: 'INVALID_TIMES',
  DAY_INFEASIBLE: 'DAY_INFEASIBLE',
  FEW_ACTIVITIES: 'FEW_ACTIVITIES',
  LOCKED_NOT_PLACED: 'LOCKED_NOT_PLACED',
  /** Id ghim không có trong dữ liệu (hoặc sai thành phố / đã đóng cửa). */
  LOCKED_NOT_FOUND: 'LOCKED_NOT_FOUND',
  /** Mọi ngày đều không còn khung giờ dùng được (giờ đến/về quá sát) → status failed, days []. */
  NO_TIME_WINDOW: 'NO_TIME_WINDOW',
  VALIDATION: 'VALIDATION',
} as const;

export const FAR_TAG = 'xa-trung-tam';
export const AREA_TAG = 'khu-vuc';
export const PACE_COUNT: Record<NonNullable<TripRequest['pace']>, number> = {
  relaxed: 4,
  normal: 5,
  packed: 6,
};
/** Thưởng điểm cho slot "khám phá" (chỉ khi dữ liệu có tín hiệu trend/rating) và cho điểm Cầu Đất trong ngày đi xa. */
const EXPLORE_BONUS = 0.08;
const FAR_BONUS = 0.5;
/** Thưởng cho điểm bình minh được xếp đúng giờ (bù cho việc dậy sớm). */
const SUNRISE_BONUS = 0.15;
/** Bán kính (phút) để mượn điểm từ cụm khác khi cụm thiếu. */
const BORROW_RADIUS_MIN = 25;
/** Điểm trong cụm nhưng xa medoid hơn ngưỡng này (phút) thì không đưa vào ngày đó (giữ "1 ngày 1 khu"). */
const CLUSTER_RADIUS_MIN = 35;
/** Phạt nhẹ điểm mượn từ cụm khác. */
const BORROW_PENALTY = 0.1;
/** Phạt (phút ảo) khi 2 điểm khác khu trong k-medoids. */
const AREA_MISMATCH_MIN = 15;
/** Slot buổi tối: mục sau bữa tối phải bắt đầu trước giờ này. */
const EVENING_LATEST_START = 21 * 60 + 30;
/** Khoảng trống tối thiểu (phút) để xuất mục "Nghỉ/tự do": relaxed 60', còn lại 90'. */
const FREE_MIN_RELAXED = 60;
const FREE_MIN = 90;
const FREE_LABEL = 'Nghỉ/tự do';
/** Pace normal: điểm buổi tối chỉ thêm khi lệch khỏi đường (bữa tối → khách sạn) không quá ngần này phút. */
const EVENING_DETOUR_NORMAL = 10;
/** Khi so lịch "đủ ban ngày" với "bớt 1 điểm ban ngày + slot tối": slot tối được cộng như 1 điểm được lấp (≈FILL_BONUS của DP). */
const EVENING_FILL_BONUS = 0.3;
/** Thời lượng ước tính (ăn + đi) một bữa chính khi ước số điểm "kỳ vọng" của ngày. */
const MEAL_BLOCK_MIN = 70;
/** Hoạt động ban ngày (để ước số điểm kỳ vọng) chỉ tính tới giờ này; sau đó là bữa tối/buổi tối (tùy pace). */
const DAYTIME_END = 18 * 60;
export const SAFETY_NOTE =
  'An toàn: đi trước 06:00 — đèo tối, sương mù, 12–15°C; nên đi taxi/xe có người lái quen đường, mang áo ấm';

const isClosed = (p: Place) =>
  p.businessStatus === 'CLOSED_TEMPORARILY' || p.businessStatus === 'CLOSED_PERMANENTLY';
const isMealPlace = (p: Place) => p.category === 'food' && (p.meals?.length ?? 0) > 0;
const isFar = (p: Place) => p.tags.includes(FAR_TAG);
const isAreaGeneric = (p: Place) => p.tags.includes(AREA_TAG);
const isSunrise = (p: Place) => p.bestTime === 'sunrise';
/** Điểm hợp với slot buổi tối (sau bữa tối). */
export const isEveningPlace = (p: Place) =>
  !isMealPlace(p) && (p.bestTime === 'evening' || p.category === 'nightlife' || p.tags.includes('dem'));
const actDur = (p: Place) => Math.max(15, p.durationMin || 60);
/** Ngân sách "Tiết kiệm": giá/người từ mức này trở lên thì không xếp (trừ khi ghim). */
const LOW_BUDGET_HARD_CAP = 400_000;
const isTooPricey = (p: Place) =>
  (p.category === 'food' && p.priceLevel >= 3) || (p.avgCostVnd ?? 0) >= LOW_BUDGET_HARD_CAP;

type DaySpec =
  | { kind: 'regular'; cluster: number; center: LatLng; area?: string }
  | { kind: 'far'; center: LatLng };

function mean(pts: LatLng[], fallback: LatLng): LatLng {
  if (pts.length === 0) return fallback;
  return {
    lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length,
    lng: pts.reduce((a, p) => a + p.lng, 0) / pts.length,
  };
}

type PlanError = NonNullable<Plan['errors']>[number];

/**
 * Sinh lịch trình. Hàm thuần, đồng bộ, không I/O; cùng (req, places, opts) → cùng kết quả.
 * Hợp đồng: luôn trả Plan; Plan.status = 'ok' | 'partial' | 'failed', Plan.errors = [{code, message}].
 * - days phải là số nguyên 1..5 (MAX_TRIP_DAYS), ngoài phạm vi → status 'failed', code DAYS_OUT_OF_RANGE, days [].
 * Xem lam_viec/T3_bao_cao.md và T3_bao_cao_lan2.md cho mô tả thuật toán.
 */
export function generatePlan(req: TripRequest, places: Place[], opts: PlannerOptions = {}): Plan {
  const now = opts.now ?? new Date();
  const seed = opts.seed ?? 1;
  const rnd = mulberry32(seed);
  const warnings: string[] = [];
  const errors: PlanError[] = [];
  const problem = (code: string, message: string) => {
    errors.push({ code, message });
    warnings.push(message);
  };
  const failed = (code: string, message: string): Plan => {
    problem(code, message);
    return { request: req, days: [], createdAt: now.toISOString(), warnings, status: 'failed', errors };
  };

  // ---------- 0. Kiểm tra đầu vào ----------
  const days = Number(req.days);
  if (!Number.isInteger(days) || days < MIN_TRIP_DAYS || days > MAX_TRIP_DAYS) {
    return failed(
      PLAN_ERROR.DAYS_OUT_OF_RANGE,
      `Số ngày phải là số nguyên từ ${MIN_TRIP_DAYS} đến ${MAX_TRIP_DAYS} (nhận được: ${String(req.days)}).`,
    );
  }
  const cityId = resolveCityId(req.city, places);
  const city = cityConfigFor(cityId, places);
  const travel = (a: LatLng, b: LatLng) => travelMinutes(a, b, city);
  const paceN = PACE_COUNT[req.pace ?? 'normal'] ?? 5;
  const hotel: LatLng = req.hotel ?? city.center;

  for (const [k, label] of [
    ['arriveTime', 'Giờ đến'],
    ['departTime', 'Giờ về'],
  ] as const) {
    const v = req[k];
    if (v !== undefined && v !== '' && parseClock(v) === null) {
      warnings.push(`${label} "${v}" không hợp lệ (cần HH:MM), bỏ qua.`);
    }
  }
  const arrive = parseClock(req.arriveTime);
  const depart = parseClock(req.departTime);
  if (days === 1 && arrive !== null && depart !== null && depart <= arrive) {
    return failed(PLAN_ERROR.INVALID_TIMES, `Giờ về ${req.departTime} phải sau giờ đến ${req.arriveTime} khi đi 1 ngày.`);
  }
  const frames: DayFrame[] = Array.from({ length: days }, (_, i) => dayFrame(req, i, days));

  let startDate: string;
  if (isValidDate(req.startDate)) startDate = req.startDate;
  else {
    if (req.startDate) warnings.push(`Ngày bắt đầu "${req.startDate}" không hợp lệ, dùng ngày mai.`);
    startDate = defaultStartDate(now);
  }
  const dates = Array.from({ length: days }, (_, i) => addDays(startDate, i));
  const weekdays = dates.map(weekdayOf);

  // ---------- 1. Lọc ----------
  const excluded = new Set(req.excludedIds ?? []);
  const lockedReq = new Set(req.lockedIds ?? []);
  const seenIds = new Set<string>();
  const pool = places.filter((p) => {
    if (p.city !== cityId || isClosed(p) || excluded.has(p.id) || seenIds.has(p.id)) return false;
    // Ngân sách "Tiết kiệm": bỏ hẳn quán ăn >150k/người và điểm rất đắt (≥ LOW_BUDGET_HARD_CAP), trừ khi tự ghim.
    // Điểm tham quan 150–400k (vd thác, thung lũng có vé) vẫn giữ nhưng bị trừ điểm mạnh (budgetPenalty).
    if (req.budget === 'low' && !lockedReq.has(p.id) && isTooPricey(p)) return false;
    seenIds.add(p.id);
    return true;
  });
  if (pool.length === 0) {
    return failed(PLAN_ERROR.NO_PLACES, `Không có địa điểm nào cho thành phố "${req.city}".`);
  }
  const byId = new Map(pool.map((p) => [p.id, p]));

  // Nhóm "cùng một địa điểm thực tế" (sameAs, đối xứng + bắc cầu): không xếp 2 điểm cùng nhóm trong 1 chuyến.
  const groupOf = sameAsGroups(pool);
  const gk = (p: Place) => groupOf.get(p.id) ?? p.id;

  const locked = new Set<string>();
  const lockedGroupFirst = new Map<string, string>();
  for (const id of req.lockedIds ?? []) {
    if (excluded.has(id)) warnings.push(`Điểm ${id} vừa ghim vừa loại — ưu tiên loại.`);
    else if (!byId.has(id)) {
      const known = places.some((p) => p.id === id);
      problem(
        PLAN_ERROR.LOCKED_NOT_FOUND,
        known
          ? `Điểm ghim ${id} sai thành phố hoặc đã đóng cửa, bỏ qua.`
          : `Điểm ghim ${id} không tồn tại trong dữ liệu, bỏ qua.`,
      );
    } else {
      const g = gk(byId.get(id)!);
      const first = lockedGroupFirst.get(g);
      if (first !== undefined && first !== id) {
        warnings.push(`Điểm ghim ${id} là cùng địa điểm với ${first} (đã ghim) — chỉ xếp ${first}.`);
        continue;
      }
      lockedGroupFirst.set(g, id);
      locked.add(id);
    }
  }

  // ---------- 2. Chấm điểm ----------
  const ctx: ScoreContext = makeScoreContext(req, opts.trendScores, now, seed, pool);
  const score = new Map<string, number>();
  for (const p of pool) score.set(p.id, baseScore(p, ctx));
  const sc = (p: Place) => score.get(p.id) ?? 0;
  /** Thời lượng bữa chính; nhóm đông (≥ LARGE_GROUP người) ăn lâu hơn ~15'. */
  const mealDur = (p: Place) => Math.max(30, p.durationMin || 45) + (ctx.people >= LARGE_GROUP ? 15 : 0);
  const ms = (p: Place) => sc(p) + mealAdjust(p, ctx);
  const byScore = (a: Place, b: Place) => sc(b) - sc(a) || (a.id < b.id ? -1 : 1);

  const interestKeySet = new Set((req.interests ?? []).flatMap(interestKeys));
  // Săn mây/bình minh chỉ khi người dùng thích (hoặc ghim một điểm bình minh — xử lý khi chọn ngày).
  const wantSunrise = interestKeySet.has('san-may') || interestKeySet.has('binh-minh');

  const mealPool = pool.filter(isMealPlace);
  const acts = pool.filter((p) => !isMealPlace(p));
  // điểm bình minh được xử lý riêng (thêm làm nút "early" khi ngày cho phép dậy sớm)
  const sunriseActs = acts.filter((p) => isSunrise(p) && !isFar(p)).sort(byScore);
  const farActs = acts.filter(isFar).sort(byScore);
  const regularAll = acts.filter((p) => !isFar(p) && !isSunrise(p));
  const specific = regularAll.filter((p) => !isAreaGeneric(p) || locked.has(p.id));
  let regularUse = specific;
  if (specific.length < days * paceN * 1.5 + 4) {
    regularUse = regularAll;
    if (regularAll.length > specific.length) {
      warnings.push('Thiếu điểm cụ thể nên có dùng điểm chung theo khu vực (tag khu-vuc).');
    }
  }
  regularUse = regularUse.slice().sort(byScore);

  // ---------- Ngày đi xa (Cầu Đất) ----------
  const lockedFar = farActs.filter((p) => locked.has(p.id));
  let useFar = false;
  if (farActs.length > 0) {
    if (lockedFar.length > 0) {
      useFar = true;
      if (days < 3) warnings.push('Đã ghim điểm xa trung tâm (Cầu Đất) dù chuyến dưới 3 ngày — dành riêng 1 ngày.');
    } else if (days >= 3) {
      const regScores = regularUse.map(sc);
      const cut = regScores[Math.min(regScores.length - 1, (days - 1) * paceN - 1)] ?? -Infinity;
      useFar = sc(farActs[0]) >= cut;
    }
  }
  const R = days - (useFar ? 1 : 0);

  // ---------- 3. Phân ngày: k-medoids ----------
  const clusterPts = regularUse.slice(0, Math.max(20, R * paceN * 2));
  for (const p of regularUse) if (locked.has(p.id) && !clusterPts.includes(p)) clusterPts.push(p);
  const clusterDist = (a: Place, b: Place) => travel(a, b) + (a.area === b.area ? 0 : AREA_MISMATCH_MIN);
  let medoids: Place[] = [];
  if (R > 0 && clusterPts.length > 0) {
    const dist = clusterPts.map((a) => clusterPts.map((b) => clusterDist(a, b)));
    const w = clusterPts.map((p) => Math.max(0.1, sc(p) + 0.5));
    const km = kMedoids(dist, w, R, rnd);
    medoids = km.medoids.map((i) => clusterPts[i]);
  }
  const medoidPts: LatLng[] = medoids.map((m) => ({ lat: m.lat, lng: m.lng }));
  while (medoidPts.length < R) medoidPts.push(hotel);
  const distToMedoid = (p: Place, c: number) =>
    c < medoids.length ? clusterDist(p, medoids[c]) : travel(p, medoidPts[c]);
  const clusterOf = new Map<string, number>();
  for (const p of regularUse) {
    let best = 0;
    for (let c = 1; c < medoidPts.length; c++) if (distToMedoid(p, c) < distToMedoid(p, best)) best = c;
    clusterOf.set(p.id, best);
  }

  // Thứ tự ngày: cụm gần khách sạn trước; ngày đi xa là ngày 2 (nếu ≥3 ngày) hoặc ngày cuối.
  const regularOrder = medoidPts
    .map((m, c) => ({ c, m, d: travel(hotel, m) }))
    .sort((a, b) => a.d - b.d || a.c - b.c);
  const specs: DaySpec[] = regularOrder.map((o) => ({
    kind: 'regular',
    cluster: o.c,
    center: o.m,
    area: medoids[o.c]?.area,
  }));
  const farCenter = mean(farActs, hotel);
  if (useFar) specs.splice(days >= 3 ? 1 : specs.length, 0, { kind: 'far', center: farCenter });

  // Số hoạt động theo độ dài ngày (ngày đến/về ngắn hơn → ít điểm hơn).
  // - targetActs: trần số hoạt động cho DP (theo tỉ lệ độ dài ngày, kể cả buổi tối);
  // - expectedActs: số "kỳ vọng" để cảnh báo FEW_ACTIVITIES — chỉ tính thời gian BAN NGÀY còn lại sau khi trừ
  //   bữa sáng/trưa và chặng về (giờ về). Ngày đến/về vốn không đủ chỗ → kỳ vọng 0, không cảnh báo giả.
  const dayBase = req.pace === 'relaxed' ? RELAXED_START : DAY_START;
  const fullSpan = DAY_END - dayBase;
  const perAct = (DAYTIME_END - dayBase - 2 * MEAL_BLOCK_MIN) / paceN;
  const expectedActs = frames.map((f) => {
    const nonDinner = f.meals.filter((m) => m !== 'dinner').length;
    const avail =
      Math.max(0, Math.min(f.end, DAYTIME_END) - f.start) -
      MEAL_BLOCK_MIN * nonDinner -
      (f.returnBy !== undefined ? 20 : 0);
    // Ngày bị cắt (giờ đến/về): trừ 1 điểm "biên" vì thời lượng thật của điểm (60–120') thô hơn perAct.
    const cut = f.start > dayBase || f.returnBy !== undefined || f.end < DAY_END ? 1 : 0;
    return Math.max(0, Math.min(paceN, Math.floor(avail / perAct + 0.05) - cut));
  });
  const targetActs = frames.map((f, i) =>
    Math.max(
      expectedActs[i],
      Math.min(paceN, Math.round((paceN * Math.max(0, f.end - f.start)) / fullSpan)),
    ),
  );

  // ---------- 7. Gán điểm ghim vào ngày có cụm gần nhất ----------
  const lockedByDay: string[][] = specs.map(() => []);
  const lockedMealByDay: Place[][] = specs.map(() => []);
  const farDayIdx = specs.findIndex((s) => s.kind === 'far');
  const nearestDay = (p: Place, filter: (i: number) => boolean) => {
    let bi = -1;
    for (let i = 0; i < specs.length; i++) {
      if (!filter(i)) continue;
      if (bi < 0 || travel(p, specs[i].center) < travel(p, specs[bi].center)) bi = i;
    }
    return bi;
  };
  const openOn = (p: Place, i: number) => {
    if (isMealPlace(p)) return openWindows(p, weekdays[i]).length > 0 && frames[i].meals.some((m) => p.meals!.includes(m));
    if (isSunrise(p) && frames[i].earlyStart === null) return false;
    const from = frames[i].earlyStart ?? frames[i].start;
    return activityWindows(p, weekdays[i], actDur(p)).some(([a, b]) => b > from && a < frames[i].end);
  };
  for (const id of Array.from(locked).sort()) {
    const p = byId.get(id)!;
    if (isMealPlace(p)) {
      let di = nearestDay(p, (i) => lockedMealByDay[i].length < frames[i].meals.length && openOn(p, i));
      if (di < 0) di = nearestDay(p, (i) => lockedMealByDay[i].length < frames[i].meals.length);
      if (di >= 0) lockedMealByDay[di].push(p);
      else warnings.push(`Không còn bữa trống để đặt quán ghim ${id}.`);
    } else if (isFar(p) && farDayIdx >= 0) {
      lockedByDay[farDayIdx].push(id);
    } else {
      const free = (i: number) => lockedByDay[i].length < MAX_ACTIVITIES_PER_DAY;
      const c = clusterOf.get(id);
      let di = c !== undefined ? specs.findIndex((s) => s.kind === 'regular' && s.cluster === c) : -1;
      if (di < 0 || !free(di) || !openOn(p, di)) {
        di = nearestDay(p, (i) => specs[i].kind === 'regular' && free(i) && openOn(p, i));
      }
      if (di < 0) di = nearestDay(p, (i) => free(i) && openOn(p, i));
      if (di < 0) {
        di = nearestDay(p, free);
        if (di >= 0) warnings.push(`Điểm ghim ${id} không mở cửa/không đúng khung giờ vào ngày nào của chuyến.`);
      }
      if (di >= 0) lockedByDay[di].push(id);
      else warnings.push(`Quá nhiều điểm ghim, không đặt được ${id}.`);
    }
  }
  const lockedDayOf = new Map<string, number>();
  lockedByDay.forEach((ids, i) => ids.forEach((id) => lockedDayOf.set(id, i)));
  lockedMealByDay.forEach((ps, i) => ps.forEach((p) => lockedDayOf.set(p.id, i)));
  const lockedGroupDay = new Map<string, { id: string; day: number }>();
  for (const [id, day] of lockedDayOf) lockedGroupDay.set(gk(byId.get(id)!), { id, day });

  // ---------- 2b. Slot khám phá (chỉ khi dữ liệu có tín hiệu trend/rating) ----------
  const explore = new Set<string>();
  const regularDayIdx = specs.map((s, i) => (s.kind === 'regular' ? i : -1)).filter((i) => i >= 0);
  if (ctx.hasSignals) {
    const E = Math.floor(R * paceN * 0.15);
    regularDayIdx.forEach((di, k) => {
      const quota = Math.floor(E / regularDayIdx.length) + (k < E % regularDayIdx.length ? 1 : 0);
      if (quota <= 0) return;
      const spec = specs[di] as Extract<DaySpec, { kind: 'regular' }>;
      const cands = regularUse.filter(
        (p) => clusterOf.get(p.id) === spec.cluster && isLowProfile(p, ctx) && !locked.has(p.id),
      );
      for (const p of shuffle(cands, rnd).slice(0, quota)) explore.add(p.id);
    });
  }

  // ---------- 4–5. Xếp từng ngày ----------
  const used = new Set<string>();
  const usedGroup = new Set<string>();
  const results: (RouteResult | null)[] = specs.map(() => null);
  const processOrder = specs.map((_, i) => i).sort((a, b) => {
    const fa = specs[a].kind === 'far' ? 0 : 1;
    const fb = specs[b].kind === 'far' ? 0 : 1;
    return fa - fb || a - b;
  });
  /** Đã dùng (kể cả điểm cùng nhóm sameAs) hoặc nhóm của nó đã được ghim cho ngày khác / cho điểm khác. */
  const takenElsewhere = (p: Place, di: number) => {
    if (used.has(p.id) || usedGroup.has(gk(p))) return true;
    const lg = lockedGroupDay.get(gk(p));
    return lg !== undefined && (lg.id !== p.id || lg.day !== di);
  };

  const actNode = (p: Place, weekday: number, bonus = 0): RouteNode => {
    const dur = actDur(p);
    return {
      place: p,
      kind: 'act',
      score: sc(p) + bonus + (explore.has(p.id) ? EXPLORE_BONUS : 0) + (isSunrise(p) ? SUNRISE_BONUS : 0),
      windows: activityWindows(p, weekday, dur),
      dur,
      locked: locked.has(p.id),
      explore: explore.has(p.id),
      hot: isHot(p, ctx),
      early: isSunrise(p),
    };
  };

  const mealCandidates = (
    di: number,
    centroid: LatLng,
    weekday: number,
    slots: MealSlot[],
    wide: boolean,
  ): RouteNode[] => {
    const out: RouteNode[] = [];
    const forced = new Map<MealSlot, Place>();
    for (const p of lockedMealByDay[di]) {
      const slot = (['lunch', 'dinner', 'breakfast'] as MealSlot[]).find(
        (s) => slots.includes(s) && p.meals!.includes(s) && !forced.has(s),
      );
      if (slot) forced.set(slot, p);
    }
    const forcedIds = new Set(Array.from(forced.values()).map((p) => p.id));
    const k1 = wide ? 6 : 3;
    const k2 = wide ? 4 : 2;
    for (const slot of (['breakfast', 'dinner', 'lunch'] as MealSlot[]).filter((s) => slots.includes(s))) {
      const [ws, we] = MEAL_WINDOWS[slot];
      const mk = (p: Place): RouteNode => ({
        place: p,
        kind: 'meal',
        slot,
        score: ms(p),
        windows: openWindows(p, weekday),
        dur: mealDur(p),
        locked: locked.has(p.id),
        hot: isHot(p, ctx),
      });
      const f = forced.get(slot);
      if (f && !wide) {
        out.push(mk(f));
        continue;
      }
      const elig = mealPool.filter((p) => {
        if (takenElsewhere(p, di) || !p.meals!.includes(slot)) return false;
        if (forcedIds.has(p.id) && forced.get(slot) !== p) return false;
        if (lockedDayOf.get(p.id) === di && forced.get(slot) !== p && !wide) return false;
        const dur = mealDur(p);
        return earliestFit(openWindows(p, weekday), ws, dur, we) >= 0;
      });
      const rank = (from: LatLng) =>
        elig
          .map((p) => ({ p, k: travel(from, p) - 15 * ms(p) }))
          .sort((a, b) => a.k - b.k || (a.p.id < b.p.id ? -1 : 1))
          .map((x) => x.p);
      const chosen: Place[] = [];
      for (const p of rank(centroid)) {
        if (chosen.length >= k1) break;
        chosen.push(p);
      }
      if (slot !== 'lunch') {
        let added = 0;
        for (const p of rank(hotel)) {
          if (added >= k2) break;
          if (!chosen.includes(p)) {
            chosen.push(p);
            added++;
          }
        }
      }
      if (f && !chosen.includes(f)) chosen.unshift(f);
      for (const p of chosen) out.push(mk(p));
    }
    return out;
  };

  /**
   * Giải DP một ngày. `requiredNodes` = các nút hoạt động bắt buộc (ghim…).
   * Trả `dropped` = true nếu phải bỏ điểm bắt buộc mới khả thi (cảnh báo do nơi gọi phát, tránh trùng khi giải lại).
   */
  const runRoute = (
    di: number,
    actNodes: RouteNode[],
    requiredNodes: Set<RouteNode>,
    maxAct: number,
    centroid: LatLng,
  ): { r: RouteResult | null; dropped: boolean } => {
    const wd = weekdays[di];
    const frame = frames[di];
    const slots = frame.meals;
    const startStage = slots.length ? MEAL_ORDER.indexOf(slots[0]) : frame.start >= 12 * 60 ? 3 : 0;
    const endStage = startStage + slots.length;
    const hasEarly = frame.earlyStart !== null && actNodes.some((n) => n.early);
    const dayStart = hasEarly ? frame.earlyStart! : frame.start;
    const morningCap = Math.ceil(maxAct / 2) + (hasEarly ? 1 : 0);
    // Hai bước cùng địa điểm (cùng id hoặc cùng nhóm sameAs, vd 1 quán cho 2 bữa, hoặc "ăn tối khu chợ đêm" + "chợ đêm")
    // → cấm lần lượt từng nút (không cấm nút bắt buộc) và giải lại, lấy nghiệm tốt hơn.
    const solve = (
      aNodes: RouteNode[],
      meals: RouteNode[],
      reqSet: Set<RouteNode>,
      cap: number | undefined,
      depth: number,
    ): RouteResult | null => {
      const r = routeDay({
        hotel,
        acts: aNodes,
        meals,
        maxAct,
        required: aNodes.map((n, i) => (reqSet.has(n) ? i : -1)).filter((i) => i >= 0),
        travel,
        morningCap: cap,
        dayStart,
        normalStart: frame.start,
        dayEnd: frame.end,
        returnBy: frame.returnBy,
        startStage,
        endStage,
        earlyMaxLeg: SUNRISE_MAX_LEG_MIN,
        afterDinnerActs: 'locked',
      });
      if (!r) return null;
      const pair = dupPair(r, gk);
      if (!pair) return r;
      if (depth >= 4) return null;
      const opts = pair
        .filter((ban) => !reqSet.has(ban))
        .map((ban) =>
          ban.kind === 'meal'
            ? solve(aNodes, meals.filter((m) => m !== ban), reqSet, cap, depth + 1)
            : solve(aNodes.filter((a) => a !== ban), meals, reqSet, cap, depth + 1),
        );
      const ok = opts.filter((x): x is RouteResult => x !== null && dupPair(x, gk) === null);
      if (ok.length === 0) return null;
      return ok.reduce((x, y) => (y.value > x.value + 1e-9 ? y : x));
    };
    const attempt = (wide: boolean, reqSet: Set<RouteNode>) => {
      const meals = mealCandidates(di, centroid, wd, slots, wide);
      const capped = solve(actNodes, meals, reqSet, morningCap, 0);
      // chỉ giải bản "không giới hạn buổi sáng" khi bản giới hạn thiếu điểm (tiết kiệm thời gian)
      if (capped && countActs(capped) >= Math.min(maxAct, actNodes.length)) return capped;
      const free = solve(actNodes, meals, reqSet, undefined, 0);
      if (!capped) return free;
      if (free && countActs(free) > countActs(capped)) return free;
      return capped;
    };
    let r = attempt(false, requiredNodes);
    if (!r) r = attempt(true, requiredNodes);
    let dropped = false;
    if (!r && requiredNodes.size > 0) {
      r = attempt(true, new Set());
      dropped = r !== null;
    }
    return { r, dropped };
  };

  type EveningMode = 'none' | 'onway' | 'any';
  /** Hoạt động buổi tối theo pace: relaxed không có; normal chỉ khi nằm gần đường về KS (lệch ≤10'); packed có. */
  const eveningMode: EveningMode =
    req.pace === 'relaxed' ? 'none' : req.pace === 'packed' ? 'any' : 'onway';

  /**
   * Slot buổi tối: nếu sau bữa tối chưa có hoạt động, thêm 1 điểm đêm (chợ đêm, phố đi bộ, cafe/bar tối…).
   * Slot này TÍNH VÀO giới hạn điểm/ngày của pace (`maxAct`).
   */
  const addEvening = (di: number, r: RouteResult, maxAct: number, mode: EveningMode): RouteResult => {
    if (mode === 'none') return r;
    const frame = frames[di];
    const steps = r.steps;
    const dIdx = steps.findIndex((s) => s.node.kind === 'meal' && s.node.slot === 'dinner');
    if (dIdx < 0 || dIdx !== steps.length - 1) return r;
    if (countActs(r) >= Math.min(maxAct, MAX_ACTIVITIES_PER_DAY)) return r;
    const last = steps[dIdx];
    const wd = weekdays[di];
    const dayGroups = new Set(steps.map((s) => gk(s.node.place)));
    const direct = travel(last.node.place, hotel);
    let best: { step: RouteStep; ret: number; v: number } | null = null;
    for (const p of acts) {
      if (!isEveningPlace(p) || takenElsewhere(p, di) || dayGroups.has(gk(p))) continue;
      const leg = travel(last.node.place, p);
      if (leg > MAX_LEG_MIN) continue;
      const ret = travel(p, hotel);
      if (ret > MAX_LEG_MIN) continue;
      if (mode === 'onway' && leg + ret - direct > EVENING_DETOUR_NORMAL) continue;
      const node = actNode(p, wd);
      const st = earliestFit(node.windows, last.end + leg, node.dur, EVENING_LATEST_START);
      if (st < 0 || st + node.dur > frame.end) continue;
      if (frame.returnBy !== undefined && st + node.dur + ret > frame.returnBy) continue;
      const v = node.score + (p.bestTime === 'evening' ? 0.1 : 0) - 0.004 * (leg + ret) - 0.002 * (st - last.end - leg);
      if (!best || v > best.v + 1e-9) best = { step: { node, start: st, end: st + node.dur, travel: leg }, ret, v };
    }
    if (!best) return r;
    return {
      steps: [...steps, best.step],
      returnTravel: best.ret,
      totalTravel: r.totalTravel - r.returnTravel + best.step.travel + best.ret,
      value: r.value + best.v,
    };
  };

  // Danh sách ứng viên "của riêng" từng ngày thường (đặt chỗ trước để ngày khác không mượn mất).
  const candTarget = (maxAct: number) => Math.min(MAX_ACT_CANDIDATES, maxAct + 4);
  const maxActOf = (di: number) =>
    Math.min(MAX_ACTIVITIES_PER_DAY, Math.max(targetActs[di], lockedByDay[di].length));
  const ownCands: Place[][] = specs.map(() => []);
  const reserved = new Map<string, number>();
  specs.forEach((spec, di) => {
    if (spec.kind !== 'regular') return;
    ownCands[di] = regularUse
      .filter(
        (p) =>
          clusterOf.get(p.id) === spec.cluster &&
          !locked.has(p.id) &&
          travel(p, spec.center) + (spec.area && p.area !== spec.area ? AREA_MISMATCH_MIN : 0) <= CLUSTER_RADIUS_MIN,
      )
      .sort((a, b) => {
        const ea = explore.has(a.id) ? EXPLORE_BONUS : 0;
        const eb = explore.has(b.id) ? EXPLORE_BONUS : 0;
        return sc(b) + eb - (sc(a) + ea) || (a.id < b.id ? -1 : 1);
      });
    for (const p of ownCands[di].slice(0, candTarget(maxActOf(di)))) reserved.set(p.id, di);
  });

  // ---------- Chọn ngày săn mây/bình minh ----------
  // Chỉ khi thích săn mây/bình minh hoặc ghim điểm bình minh; tối đa 1 ngày/chuyến (packed 2, không liền nhau);
  // không vào ngày về, không vào ngày đến có arriveTime (xe đêm chưa nhận phòng) — xem dayFrame().earlyStart.
  const sunriseCap = req.pace === 'packed' ? 2 : 1;
  const sunriseDays = new Set<number>();
  specs.forEach((_, i) => {
    if (lockedByDay[i].some((id) => isSunrise(byId.get(id)!))) sunriseDays.add(i);
  });
  if (wantSunrise) {
    const reach = (p: Place) => travel(hotel, p) <= SUNRISE_MAX_LEG_MIN;
    let regularLeft = sunriseActs.filter((p) => reach(p) && !lockedDayOf.has(p.id)).length;
    const farLeft = farActs.some((p) => isSunrise(p) && reach(p) && !lockedDayOf.has(p.id));
    const order = specs
      .map((s, i) => ({ i, rank: s.kind === 'far' ? 0 : i > 0 && i < days - 1 ? 1 : 2 }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.i);
    for (const i of order) {
      if (sunriseDays.size >= sunriseCap) break;
      if (sunriseDays.has(i) || frames[i].earlyStart === null || maxActOf(i) < 2) continue;
      if (sunriseDays.has(i - 1) || sunriseDays.has(i + 1)) continue;
      if (specs[i].kind === 'far') {
        if (!farLeft) continue;
      } else {
        if (regularLeft <= 0) continue;
        regularLeft--;
      }
      sunriseDays.add(i);
    }
  }

  const dropRequiredWarn = (di: number) =>
    warnings.push(`Ngày ${di + 1}: không thể xếp hết điểm bắt buộc trong giờ mở cửa/chặng ≤45'.`);

  for (const di of processOrder) {
    const spec = specs[di];
    const wd = weekdays[di];
    const frame = frames[di];
    const lockedIds = lockedByDay[di];
    const maxAct = maxActOf(di);
    const nodes: RouteNode[] = [];
    const add = (p: Place, bonus = 0) => {
      if (nodes.length >= MAX_ACT_CANDIDATES || nodes.some((n) => n.place.id === p.id)) return;
      if (isSunrise(p) && frame.earlyStart === null) return;
      const node = actNode(p, wd, bonus);
      // Hoạt động (không ghim) trong DP phải BẮT ĐẦU trước 18:00 (≤17:59); buổi tối chỉ do addEvening thêm theo pace
      // (tránh lách luật bằng cách xếp chợ đêm/quảng trường 18:xx rồi ăn tối muộn).
      if (!node.locked) node.windows = clipWindows(node.windows, 0, DAYTIME_END - 1 + node.dur);
      if (node.windows.length === 0) return;
      nodes.push(node);
    };
    for (const id of lockedIds) add(byId.get(id)!, isFar(byId.get(id)!) ? FAR_BONUS : 0);
    const earlyOk = frame.earlyStart !== null && sunriseDays.has(di) && maxAct >= 2;
    let required = new Set<RouteNode>();
    let centroid: LatLng = spec.center;
    let empty = false;

    if (maxAct === 0 && frame.meals.length === 0) {
      empty = true;
    } else if (spec.kind === 'far') {
      for (const p of farActs) {
        if (takenElsewhere(p, di) || nodes.length >= 5) continue;
        if (isSunrise(p) && !earlyOk) continue;
        add(p, FAR_BONUS);
      }
      const bridges = regularUse
        .filter((p) => !takenElsewhere(p, di) && !locked.has(p.id))
        .map((p) => ({ p, d: travel(p, spec.center) }))
        .sort((a, b) => a.d - b.d || (a.p.id < b.p.id ? -1 : 1));
      for (const { p } of bridges) add(p);
      const farNodes = nodes.filter((n) => isFar(n.place) && !n.early);
      required = new Set([...nodes.filter((n) => n.locked), ...farNodes.slice(0, 1)]);
    } else {
      if (earlyOk && !nodes.some((n) => n.early)) {
        const sr = sunriseActs.find((p) => !takenElsewhere(p, di) && travel(hotel, p) <= SUNRISE_MAX_LEG_MIN);
        if (sr) add(sr);
      }
      const own = ownCands[di].filter((p) => !takenElsewhere(p, di));
      const target = candTarget(maxAct);
      for (const p of own) if (nodes.length < target) add(p);
      if (nodes.length < target) {
        const others = regularUse
          .filter((p) => {
            const rv = reserved.get(p.id);
            return !takenElsewhere(p, di) && (rv === undefined || rv === di) && !locked.has(p.id);
          })
          .map((p) => ({ p, d: travel(p, spec.center) }))
          .filter((x) => x.d <= BORROW_RADIUS_MIN)
          .sort((a, b) => a.d - b.d || sc(b.p) - sc(a.p) || (a.p.id < b.p.id ? -1 : 1));
        for (const { p } of others) if (nodes.length < target) add(p, -BORROW_PENALTY);
      }
      required = new Set(nodes.filter((n) => n.locked));
      centroid = nodes.length ? mean(nodes.filter((n) => !n.early).map((n) => n.place), spec.center) : spec.center;
    }

    let result: RouteResult | null = null;
    if (empty) {
      result = { steps: [], returnTravel: 0, totalTravel: 0, value: 0 };
    } else {
      // Buổi tối tính vào giới hạn của pace (maxAct).
      // - packed: giải ban ngày với (maxAct − 1) rồi thêm slot tối; không có điểm tối phù hợp thì giải lại đủ maxAct.
      // - normal: giải đủ maxAct; còn chỗ thì thêm slot tối (chỉ điểm gần đường về). Nếu đã đầy, thử bản (maxAct − 1)
      //   + slot tối và chỉ lấy khi giá trị không kém. Ngày đã dậy sớm săn mây thì không thêm buổi tối.
      // - relaxed: không có hoạt động tối.
      const mode: EveningMode =
        !frame.meals.includes('dinner') || (eveningMode === 'onway' && sunriseDays.has(di)) ? 'none' : eveningMode;
      const canReserve = mode !== 'none' && maxAct >= 2 && maxAct - 1 >= required.size;
      let out: { r: RouteResult | null; dropped: boolean } | null = null;
      if (mode === 'any' && canReserve) {
        const r1 = runRoute(di, nodes, required, maxAct - 1, centroid);
        if (r1.r) {
          const e = addEvening(di, r1.r, maxAct, mode);
          if (e !== r1.r) out = { r: e, dropped: r1.dropped };
        }
      }
      if (!out) {
        out = runRoute(di, nodes, required, maxAct, centroid);
        const full = out.r;
        if (full) {
          const e = addEvening(di, full, maxAct, mode);
          if (e !== full) out = { r: e, dropped: out.dropped };
          else if (mode === 'onway' && canReserve && countActs(full) >= maxAct) {
            const r1 = runRoute(di, nodes, required, maxAct - 1, centroid);
            if (r1.r) {
              const e1 = addEvening(di, r1.r, maxAct, mode);
              if (e1 !== r1.r && e1.value + EVENING_FILL_BONUS >= full.value) out = { r: e1, dropped: r1.dropped };
            }
          }
        }
      }
      result = out.r;
      if (out.dropped) dropRequiredWarn(di);
      if (result && spec.kind === 'far' && !result.steps.some((s) => isFar(s.node.place))) {
        warnings.push(`Ngày ${di + 1}: không xếp được điểm xa trung tâm trong giới hạn chặng 45'.`);
      }
    }

    if (!result) {
      problem(
        PLAN_ERROR.DAY_INFEASIBLE,
        `Ngày ${di + 1}: không tìm được lịch khả thi (thiếu quán ăn mở cửa hoặc chặng >45').`,
      );
    } else {
      for (const s of result.steps) {
        used.add(s.node.place.id);
        usedGroup.add(gk(s.node.place));
      }
      const nAct = countActs(result);
      if (nAct < expectedActs[di] && lockedIds.length <= targetActs[di]) {
        problem(
          PLAN_ERROR.FEW_ACTIVITIES,
          `Ngày ${di + 1}: chỉ xếp được ${nAct}/${expectedActs[di]} điểm (giờ mở cửa / chặng ≤45').`,
        );
      }
    }
    results[di] = result;
  }

  for (const id of locked) {
    if (!used.has(id)) problem(PLAN_ERROR.LOCKED_NOT_PLACED, `Không xếp được điểm ghim ${id}.`);
  }

  // ---------- Mọi ngày đều rỗng → failed có mã, days [] (hợp đồng: failed ⇒ days rỗng) ----------
  if (results.every((r) => !r || r.steps.length === 0)) {
    if (!errors.some((e) => e.code === PLAN_ERROR.DAY_INFEASIBLE || e.code === PLAN_ERROR.FEW_ACTIVITIES)) {
      const span = [
        req.arriveTime && arrive !== null ? `đến ${req.arriveTime}` : '',
        req.departTime && depart !== null ? `về ${req.departTime}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      problem(
        PLAN_ERROR.NO_TIME_WINDOW,
        `Không còn khung giờ nào để xếp hoạt động hay bữa ăn${span ? ` (${span})` : ''}: hãy đến sớm hơn, về muộn hơn hoặc tăng số ngày.`,
      );
    }
    return { request: req, days: [], createdAt: now.toISOString(), warnings, status: 'failed', errors };
  }

  // ---------- Dựng Plan ----------
  const freeMin = req.pace === 'relaxed' ? FREE_MIN_RELAXED : FREE_MIN;
  const freeSuggestions = (from: LatLng, startMin: number, endMin: number, wd: number): string[] =>
    acts
      .filter(
        (p) =>
          (p.category === 'cafe' || (p.category === 'food' && p.tags.includes('an-vat'))) &&
          !used.has(p.id) &&
          !usedGroup.has(gk(p)) &&
          travel(from, p) <= 15 &&
          earliestFit(activityWindows(p, wd, 30), startMin + travel(from, p), 30, endMin - 30) >= 0,
      )
      .sort((a, b) => sc(b) - sc(a) + 0.01 * (travel(from, a) - travel(from, b)) || (a.id < b.id ? -1 : 1))
      .slice(0, 2)
      .map((p) => p.id);
  const freeSlot = (from: LatLng, start: number, end: number, wd: number): FreeSlot => {
    const sug = freeSuggestions(from, start, end, wd);
    return {
      start: fmtMin(start),
      end: fmtMin(end),
      minutes: end - start,
      label: FREE_LABEL,
      ...(sug.length ? { suggestionIds: sug } : {}),
    };
  };

  const dayPlans: DayPlan[] = specs.map((spec, di) => {
    const r = results[di];
    const frame = frames[di];
    const wd = weekdays[di];
    const items: PlanItem[] = [];
    const freeSlots: FreeSlot[] = [];
    const steps = r?.steps ?? [];
    let prev: RouteStep | null = null;
    const isArrivalDay = di === 0 && arrive !== null;
    const isDepartDay = di === days - 1 && frame.returnBy !== undefined;
    // Khoảng trống đầu ngày đến: từ giờ đến tới lúc phải rời KS đi mục đầu.
    if (isArrivalDay && steps.length > 0) {
      const leave = steps[0].start - steps[0].travel;
      if (leave - frame.start >= freeMin) freeSlots.push(freeSlot(hotel, frame.start, leave, wd));
    }
    let predawn = false;
    for (const s of steps) {
      const notes: string[] = [];
      if (s.node.locked) notes.push('Bạn đã ghim');
      if (s.node.explore) notes.push('Khám phá: điểm ít người biết');
      if (s.node.hot) notes.push('Đang hot');
      const bt = s.node.place.bestTime;
      if (s.node.kind === 'act') {
        if (bt === 'sunrise') notes.push('Săn mây/bình minh: dậy sớm, mang áo ấm');
        else if (bt === 'sunset') notes.push('Ngắm hoàng hôn');
        else if (prev?.node.kind === 'meal' && prev.node.slot === 'dinner' && isEveningPlace(s.node.place)) {
          notes.push('Buổi tối');
        }
      }
      if (!prev && s.node.early && s.travel > MAX_LEG_MIN) {
        notes.push(`Chặng sáng sớm ~${s.travel}' (ngoại lệ ≤${SUNRISE_MAX_LEG_MIN}' cho săn mây/bình minh)`);
        warnings.push(
          `Ngày ${di + 1}: chặng từ khách sạn tới ${s.node.place.name} ~${s.travel}' (vượt 45', ngoại lệ ≤${SUNRISE_MAX_LEG_MIN}' cho săn mây/bình minh).`,
        );
      }
      // Rời khách sạn / bắt đầu trước 06:00 → ghi chú an toàn.
      if (s.start - (prev ? 0 : s.travel) < PREDAWN_SAFETY_BEFORE) {
        notes.push(SAFETY_NOTE);
        predawn = true;
      }
      if (prev) {
        const gap = s.start - prev.end - s.travel;
        if (gap >= freeMin) {
          freeSlots.push(freeSlot(prev.node.place, prev.end, s.start - s.travel, wd));
          notes.push(`${FREE_LABEL} ~${gap} phút trước mục này`);
        } else if (gap >= 45) {
          notes.push(`Có ~${gap} phút tự do trước mục này`);
        }
      }
      const it: PlanItem = {
        placeId: s.node.place.id,
        start: fmtMin(s.start),
        end: fmtMin(s.end),
        travelMinFromPrev: s.travel,
      };
      if (s.node.kind === 'meal' && s.node.slot) it.meal = s.node.slot;
      if (notes.length) it.note = notes.join(' · ');
      items.push(it);
      prev = s;
    }
    if (predawn) warnings.push(`Ngày ${di + 1}: ${SAFETY_NOTE}.`);
    // Khoảng trống cuối ngày về: từ mục cuối tới lúc phải rời đi để kịp về KS trước giờ về.
    if (isDepartDay && prev && r) {
      const leaveBy = frame.returnBy! - r.returnTravel;
      if (leaveBy - prev.end >= freeMin) freeSlots.push(freeSlot(prev.node.place, prev.end, leaveBy, wd));
    }
    // Ngày trống/nửa ngày: phần còn lại của buổi là tự do.
    if (r && frame.end - frame.start >= freeMin && items.length === 0) {
      freeSlots.push({ start: fmtMin(frame.start), end: fmtMin(frame.end), minutes: frame.end - frame.start, label: FREE_LABEL });
    }
    if (r && items.length === 0 && expectedActs[di] === 0 && frame.meals.length === 0) {
      if (isDepartDay) {
        warnings.push(
          `Ngày ${di + 1}: giờ về ${req.departTime} quá sớm nên không còn thời gian tham quan/ăn uống — ngày này chỉ còn trả phòng và di chuyển.`,
        );
      } else if (isArrivalDay) {
        warnings.push(`Ngày ${di + 1}: đến lúc ${req.arriveTime} nên chỉ còn nhận phòng, nghỉ ngơi.`);
      }
    }
    const out: DayPlan = {
      day: di + 1,
      date: dates[di],
      area: majorityArea(r, spec.kind === 'far' ? farActs[0]?.area : regularUse[0]?.area),
      items,
      totalTravelMin: r?.totalTravel ?? 0,
    };
    if (freeSlots.length) out.freeSlots = freeSlots;
    return out;
  });

  const plan: Plan = {
    request: req,
    days: dayPlans,
    createdAt: now.toISOString(),
    warnings,
  };
  // Lưới an toàn: nếu engine có lỗi logic, báo ra warnings/errors thay vì im lặng.
  for (const e of validatePlan(plan, places)) problem(PLAN_ERROR.VALIDATION, `Kiểm tra: ${e}`);
  plan.status = errors.length > 0 ? 'partial' : 'ok';
  plan.errors = errors;
  return plan;
}

const countActs = (r: RouteResult) => r.steps.filter((s) => s.node.kind === 'act').length;
/** Cặp bước đầu tiên cùng địa điểm (cùng id hoặc cùng nhóm sameAs), hoặc null. */
const dupPair = (r: RouteResult, key: (p: Place) => string): [RouteNode, RouteNode] | null => {
  const seen = new Map<string, RouteNode>();
  for (const s of r.steps) {
    const k = key(s.node.place);
    const o = seen.get(k);
    if (o) return [o, s.node];
    seen.set(k, s.node);
  }
  return null;
};

function majorityArea(r: RouteResult | null, fallback?: string): string {
  if (!r || r.steps.length === 0) return fallback ?? '';
  const count = (steps: RouteResult['steps']) => {
    const m = new Map<string, number>();
    // ngày đi xa: điểm xa trung tâm được tính trọng số cao hơn (đó là mục đích của ngày)
    for (const s of steps) m.set(s.node.place.area, (m.get(s.node.place.area) ?? 0) + (isFar(s.node.place) ? 1.5 : 1));
    let best = '';
    let bc = 0;
    for (const [a, c] of m) if (c > bc) [best, bc] = [a, c];
    return best;
  };
  const acts = r.steps.filter((s) => s.node.kind === 'act');
  return count(acts.length ? acts : r.steps);
}
