/**
 * k-medoids có trọng số (PAM kiểu Voronoi iteration) với khởi tạo k-medoids++ theo seed.
 * dist(i,j) là ma trận khoảng cách (phút di chuyển), w là trọng số (điểm cao → kéo medoid về gần).
 */
export interface KMedoidsResult {
  medoids: number[];
  /** assign[i] = chỉ số cụm (0..k-1) của điểm i. */
  assign: number[];
  cost: number;
}

export function kMedoids(
  dist: number[][],
  weights: number[],
  k: number,
  rnd: () => number,
  restarts = 6,
): KMedoidsResult {
  const n = dist.length;
  if (n === 0 || k <= 0) return { medoids: [], assign: new Array(n).fill(0), cost: 0 };
  if (k >= n) {
    const medoids = Array.from({ length: n }, (_, i) => i);
    return { medoids, assign: medoids.slice(), cost: 0 };
  }

  let best: KMedoidsResult | null = null;
  for (let r = 0; r < restarts; r++) {
    // k-medoids++
    const medoids: number[] = [pickWeighted(weights, rnd)];
    while (medoids.length < k) {
      const d2 = weights.map((w, i) => {
        if (medoids.includes(i)) return 0;
        let m = Infinity;
        for (const c of medoids) m = Math.min(m, dist[i][c]);
        return w * m * m;
      });
      medoids.push(pickWeighted(d2, rnd, medoids));
    }

    let assign = assignAll(dist, medoids);
    for (let it = 0; it < 30; it++) {
      let changed = false;
      for (let c = 0; c < k; c++) {
        const members: number[] = [];
        for (let i = 0; i < n; i++) if (assign[i] === c) members.push(i);
        let bestM = medoids[c];
        let bestCost = Infinity;
        for (const cand of members) {
          let s = 0;
          for (const i of members) s += weights[i] * dist[i][cand];
          if (s < bestCost - 1e-9 || (Math.abs(s - bestCost) <= 1e-9 && cand < bestM)) {
            bestCost = s;
            bestM = cand;
          }
        }
        if (bestM !== medoids[c]) {
          medoids[c] = bestM;
          changed = true;
        }
      }
      const next = assignAll(dist, medoids);
      if (!changed && next.every((v, i) => v === assign[i])) break;
      assign = next;
    }
    let cost = 0;
    for (let i = 0; i < n; i++) cost += weights[i] * dist[i][medoids[assign[i]]];
    if (!best || cost < best.cost - 1e-9) best = { medoids: medoids.slice(), assign, cost };
  }
  return best!;
}

function assignAll(dist: number[][], medoids: number[]): number[] {
  return dist.map((row) => {
    let bc = 0;
    for (let c = 1; c < medoids.length; c++) if (row[medoids[c]] < row[medoids[bc]]) bc = c;
    return bc;
  });
}

function pickWeighted(w: number[], rnd: () => number, exclude: number[] = []): number {
  let total = 0;
  for (let i = 0; i < w.length; i++) if (!exclude.includes(i)) total += Math.max(0, w[i]);
  if (total <= 0) {
    for (let i = 0; i < w.length; i++) if (!exclude.includes(i)) return i;
    return 0;
  }
  let x = rnd() * total;
  for (let i = 0; i < w.length; i++) {
    if (exclude.includes(i)) continue;
    x -= Math.max(0, w[i]);
    if (x <= 0) return i;
  }
  for (let i = w.length - 1; i >= 0; i--) if (!exclude.includes(i)) return i;
  return 0;
}
