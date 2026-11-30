import type { LatLng } from '@/lib/geo';
import { DAY_END, DAY_START, MAX_LEG_MIN, MEAL_ORDER, MEAL_WINDOWS, earliestFit } from './time';
import type { RouteNode, RouteResult, RouteStep } from './types';

/** Số nút hoạt động tối đa đưa vào DP (2^A trạng thái mask). */
export const MAX_ACT_CANDIDATES = 10;

/** Thưởng cho mỗi hoạt động được xếp (để ưu tiên lấp đủ số điểm theo pace). */
const FILL_BONUS = 0.3;
const DIVERSITY_WEIGHT = 0.1;
const MEAL_WEIGHT = 0.3;
const TRAVEL_PENALTY = 0.003;
/** Phạt thời gian chờ/trống (phút) vượt quá ngưỡng – để rải hoạt động sang buổi chiều. */
const IDLE_PENALTY = 0.0015;
const IDLE_FREE_MIN = 60;

export interface RouteDayInput {
  hotel: LatLng;
  acts: RouteNode[];
  /** Ứng viên bữa ăn; mỗi nút phải có slot. */
  meals: RouteNode[];
  /** Số hoạt động tối đa được chọn. */
  maxAct: number;
  /** Chỉ số (trong acts) bắt buộc phải có. */
  required: number[];
  travel: (a: LatLng, b: LatLng) => number;
  dayStart?: number;
  dayEnd?: number;
  maxLeg?: number;
  /** Số hoạt động tối đa trước bữa trưa (để rải đều sáng/chiều). */
  morningCap?: number;
  /** Bữa bắt buộc là đoạn MEAL_ORDER[startStage..endStage) (mặc định 0..3 = đủ 3 bữa). */
  startStage?: number;
  endStage?: number;
  /** Nếu có: mục cuối + chặng về khách sạn phải xong trước giờ này. */
  returnBy?: number;
  /** Giờ rời khách sạn sớm nhất cho mục đầu KHÔNG phải điểm bình minh (mặc định = dayStart). */
  normalStart?: number;
  /** Chặng tối đa từ khách sạn tới điểm bình minh (early) đầu ngày; mặc định = maxLeg. */
  earlyMaxLeg?: number;
  /**
   * Cho phép hoạt động sau bữa tối trong DP: 'all' (mặc định) | 'locked' (chỉ điểm ghim).
   * Planner dùng 'locked': hoạt động buổi tối do bước riêng (addEvening) quyết theo pace.
   */
  afterDinnerActs?: 'all' | 'locked';
}

/**
 * Xếp lịch một ngày bằng DP bitmask (Held–Karp có time window):
 * trạng thái (tập hoạt động đã đi, số bữa đã ăn, nút cuối) → giờ kết thúc sớm nhất.
 * Bữa ăn đi theo thứ tự sáng → trưa → tối, mỗi bữa đúng 1 quán; hoạt động chỉ sau bữa sáng.
 * Ràng buộc cứng: mọi chặng (kể cả từ/về khách sạn) ≤ maxLeg, đúng giờ mở cửa, khung giờ bữa,
 * kết thúc ≤ dayEnd. Chọn tập con có giá trị lớn nhất (tự "bỏ điểm thấp nhất" khi không khả thi).
 */
export function routeDay(input: RouteDayInput): RouteResult | null {
  const dayStart = input.dayStart ?? DAY_START;
  const dayEnd = input.dayEnd ?? DAY_END;
  const maxLeg = input.maxLeg ?? MAX_LEG_MIN;
  const earlyMaxLeg = Math.max(maxLeg, input.earlyMaxLeg ?? maxLeg);
  const lockedOnlyAfterDinner = input.afterDinnerActs === 'locked';
  const acts = input.acts.slice(0, MAX_ACT_CANDIDATES);
  const A = acts.length;
  const meals = input.meals;
  const nodes: RouteNode[] = [...acts, ...meals];
  const N = nodes.length;
  const H = N; // nút khách sạn
  const W = N + 1;
  const stageOf = new Int8Array(N).fill(-1);
  for (let i = 0; i < meals.length; i++) stageOf[A + i] = MEAL_ORDER.indexOf(meals[i].slot!);

  // ma trận di chuyển
  const pts: LatLng[] = [...nodes.map((n) => ({ lat: n.place.lat, lng: n.place.lng })), input.hotel];
  const T = new Int32Array(W * W);
  for (let i = 0; i < W; i++)
    for (let j = i + 1; j < W; j++) {
      const t = input.travel(pts[i], pts[j]);
      T[i * W + j] = t;
      T[j * W + i] = t;
    }

  let requiredMask = 0;
  for (const r of input.required) if (r < A) requiredMask |= 1 << r;
  const maxAct = Math.max(0, Math.min(input.maxAct, A));
  const morningCap = input.morningCap ?? Infinity;
  const startStage = Math.max(0, Math.min(3, input.startStage ?? 0));
  const endStage = Math.max(startStage, Math.min(3, input.endStage ?? 3));
  const returnBy = input.returnBy ?? Infinity;
  const normalStart = Math.max(dayStart, input.normalStart ?? dayStart);
  // hoạt động chỉ sau bữa sáng — trừ khi ngày không có bữa sáng, hoặc là điểm bình minh (early)
  const actsAnytime = startStage >= 1 || endStage === 0;

  const masks = 1 << A;
  const S = masks * 4 * W;
  const INF = 1 << 30;
  const finish = new Int32Array(S).fill(INF);
  const travel = new Int32Array(S);
  const mealVal = new Float64Array(S);
  const busy = new Int32Array(S);
  const parent = new Int32Array(S).fill(-1);
  const idx = (mask: number, stage: number, last: number) => (mask * 4 + stage) * W + last;

  const s0 = idx(0, startStage, H);
  finish[s0] = dayStart;

  const popcount = (x: number) => {
    let c = 0;
    while (x) {
      x &= x - 1;
      c++;
    }
    return c;
  };

  const relax = (ns: number, f: number, tr: number, mv: number, from: number, bz: number) => {
    const cf = finish[ns];
    if (
      f < cf ||
      (f === cf && (tr < travel[ns] || (tr === travel[ns] && mv > mealVal[ns] + 1e-12)))
    ) {
      finish[ns] = f;
      travel[ns] = tr;
      mealVal[ns] = mv;
      parent[ns] = from;
      busy[ns] = bz;
    }
  };

  for (let mask = 0; mask < masks; mask++) {
    const pc = popcount(mask);
    for (let stage = 0; stage < 4; stage++) {
      for (let last = 0; last < W; last++) {
        const s = idx(mask, stage, last);
        const t = finish[s];
        if (t >= INF) continue;
        const row = last * W;
        // → hoạt động
        if (pc < maxAct) {
          for (let j = 0; j < A; j++) {
            if (mask & (1 << j)) continue;
            const n = acts[j];
            if (stage < 1 && !actsAnytime && !n.early) continue;
            if (stage >= 3 && lockedOnlyAfterDinner && !n.locked) continue;
            const tr = T[row + j];
            if (tr > (s === s0 && n.early ? earlyMaxLeg : maxLeg)) continue;
            const dep = s === s0 && !n.early ? Math.max(t, normalStart) : t;
            const st = earliestFit(n.windows, dep + tr, n.dur);
            if (st < 0 || st + n.dur > dayEnd) continue;
            // chờ trước mục đầu tiên (ở khách sạn) không tính là thời gian trống
            const bz = s === s0 ? st + n.dur - dayStart : busy[s] + tr + n.dur;
            relax(idx(mask | (1 << j), stage, j), st + n.dur, travel[s] + tr, mealVal[s], s, bz);
          }
        }
        // → bữa tiếp theo
        if (stage < endStage && !(stage === 1 && pc > morningCap)) {
          const [ws, we] = MEAL_WINDOWS[MEAL_ORDER[stage]];
          for (let j = A; j < N; j++) {
            if (stageOf[j] !== stage) continue;
            const tr = T[row + j];
            if (tr > maxLeg) continue;
            const n = nodes[j];
            const dep = s === s0 ? Math.max(t, normalStart) : t;
            const st = earliestFit(n.windows, Math.max(dep + tr, ws), n.dur, we);
            if (st < 0 || st + n.dur > dayEnd) continue;
            const bz = s === s0 ? st + n.dur - dayStart : busy[s] + tr + n.dur;
            relax(idx(mask, stage + 1, j), st + n.dur, travel[s] + tr, mealVal[s] + n.score, s, bz);
          }
        }
      }
    }
  }

  // giá trị theo tập hoạt động: điểm + thưởng lấp chỗ + đa dạng (1/r cho mục thứ r cùng danh mục)
  const actValue = (mask: number) => {
    let v = 0;
    const cnt: Record<string, number> = {};
    for (let j = 0; j < A; j++) {
      if (!(mask & (1 << j))) continue;
      const c = acts[j].place.category;
      cnt[c] = (cnt[c] ?? 0) + 1;
      v += acts[j].score + FILL_BONUS + DIVERSITY_WEIGHT / cnt[c];
    }
    return v;
  };

  let bestS = -1;
  let bestV = -Infinity;
  let bestRet = 0;
  for (let mask = 0; mask < masks; mask++) {
    if ((mask & requiredMask) !== requiredMask) continue;
    const av = actValue(mask);
    for (let last = 0; last < W; last++) {
      if (last === H && mask !== 0) continue;
      const s = idx(mask, endStage, last);
      if (finish[s] >= INF) continue;
      const ret = last === H ? 0 : T[last * W + H];
      if (ret > maxLeg || finish[s] + ret > returnBy) continue;
      const idle = Math.max(0, finish[s] - dayStart - busy[s] - IDLE_FREE_MIN);
      const v = av + MEAL_WEIGHT * mealVal[s] - TRAVEL_PENALTY * (travel[s] + ret) - IDLE_PENALTY * idle;
      if (v > bestV + 1e-9) {
        bestV = v;
        bestS = s;
        bestRet = ret;
      }
    }
  }
  if (bestS < 0) return null;

  // dựng lại đường đi
  const chain: number[] = [];
  for (let s = bestS; s >= 0 && s !== s0; s = parent[s]) chain.push(s);
  chain.reverse();
  const steps: RouteStep[] = [];
  let prevLast = H;
  for (const s of chain) {
    const last = s % W;
    const node = nodes[last];
    const tr = T[prevLast * W + last];
    const end = finish[s];
    steps.push({ node, start: end - node.dur, end, travel: tr });
    prevLast = last;
  }
  const totalTravel = steps.reduce((a, b) => a + b.travel, 0) + bestRet;
  return { steps, returnTravel: bestRet, totalTravel, value: bestV };
}
