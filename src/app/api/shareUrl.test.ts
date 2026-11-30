import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodePlan, decodePlan } from '@/lib/store/urlCodec';
import type { Plan, TripRequest } from '@/lib/types';
import { POST as postPlan } from './plan/route';
import { POST as postPlans } from './plans/route';

/**
 * T9a: đo độ dài link chia sẻ url-mode (Vercel không Supabase) cho 25 plan 5 ngày packed
 * (5 khách sạn × 5 seed), đi qua đúng đường server: POST /api/plan → POST /api/plans (mode url).
 * URL đầy đủ = https://trip-planner-xxxxx.vercel.app/plan?c=<code> phải ≤ 2048 ký tự.
 */
const ORIGIN_PREFIX = 'https://trip-planner-xxxxx.vercel.app/plan?c=';
const URL_LIMIT = 2048;

const HOTELS = [
  { lat: 11.942, lng: 108.439, name: 'Khách sạn gần chợ Đà Lạt' },
  { lat: 11.95, lng: 108.47, name: 'Homestay phía Đông Trại Mát' },
  { lat: 12.004, lng: 108.426, name: 'Resort Lạc Dương Langbiang' },
  { lat: 11.905, lng: 108.44, name: 'Khu nghỉ dưỡng Hồ Tuyền Lâm' },
  { lat: 11.96, lng: 108.49, name: 'Nhà nghỉ Trại Mát view đồi' },
];
/** Nhiều sở thích (có săn mây → note an toàn/sunrise, về đêm → hoạt động tối) để plan "nặng" nhất. */
const INTERESTS = ['song-ao', 'check-in', 'chill', 'san-may', 'dem', 'an-vat', 'thien-nhien', 'dac-san'];

let ip = 0;
const jsonReq = (url: string, body: unknown) =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.33.0.${++ip}` },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_KEY', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  vi.stubEnv('PLAN_STORE', '');
  vi.stubEnv('VERCEL', '1'); // → storeMode 'url'
  vi.stubEnv('TRUST_PROXY', '1'); // mỗi request một IP giả (tránh rate limit 10 lần/phút của /api/plans)
});

interface Row {
  hotel: string;
  seed: number;
  items: string;
  notes: number;
  warnings: number;
  v1: number;
  v2: number;
}

/** Những gì PlanView hiển thị (đối chiếu src/components/PlanView.tsx + src/lib/planView.ts). */
function uiView(p: Plan) {
  return {
    request: p.request, // city, days, people, budget, pace, interests, hotel (chỉ đường), lockedIds/excludedIds (nút Khóa/Đổi/Xóa)
    status: p.status,
    errors: p.errors,
    warnings: p.warnings,
    days: p.days.map((d) => ({
      day: d.day,
      date: d.date,
      area: d.area,
      totalTravelMin: d.totalTravelMin,
      items: d.items.map((i) => [i.placeId, i.start, i.end, i.travelMinFromPrev, i.meal, i.note]),
      freeSlots: d.freeSlots?.map((f) => [f.start, f.end, f.minutes, f.label, f.suggestionIds]),
    })),
  };
}

describe('T9a: độ dài link chia sẻ url-mode, 25 plan 5 ngày packed', () => {
  it(
    'mọi URL đầy đủ ≤ 2048 ký tự, decode giữ nguyên plan (và mọi trường UI hiển thị)',
    async () => {
      const rows: Row[] = [];
      for (const [hi, hotel] of HOTELS.entries()) {
        for (let seed = 1; seed <= 5; seed++) {
          const request: Partial<TripRequest> = {
            city: 'da-lat',
            days: 5,
            people: 4,
            budget: 'high',
            pace: 'packed',
            startDate: '2026-12-04',
            interests: INTERESTS.slice(0, 3 + ((seed + hi) % 6)),
            hotel,
            arriveTime: '06:00',
            departTime: '22:00',
          };
          const r1 = await postPlan(jsonReq('/api/plan', { request, seed }));
          expect(r1.status).toBe(200);
          const { plan } = (await r1.json()) as { plan: Plan };
          expect(plan.days).toHaveLength(5);

          const r2 = await postPlans(jsonReq('/api/plans', { plan }));
          expect(r2.status).toBe(200);
          const saved = (await r2.json()) as { mode: string; code: string; url: string };
          expect(saved.mode).toBe('url');
          expect(saved.code[0]).toBe('2');

          const url = ORIGIN_PREFIX + saved.code;
          const back = decodePlan(saved.code);
          expect(back).not.toBeNull();
          expect(decodePlan(encodePlan(back!))).toEqual(back); // ổn định khi mã hoá lại
          expect(uiView(back!)).toEqual(uiView(plan));
          expect(back).toEqual(plan); // round-trip đúng y plan /api/plan trả về

          rows.push({
            hotel: hotel.name,
            seed,
            items: plan.days.map((d) => d.items.length).join('/'),
            notes: plan.days.reduce((n, d) => n + d.items.filter((i) => i.note).length, 0),
            warnings: plan.warnings.length,
            v1: ORIGIN_PREFIX.length + encodePlan(back!, { format: 'v1' }).length,
            v2: url.length,
          });
        }
      }
      const v2 = rows.map((r) => r.v2);
      const v1 = rows.map((r) => r.v1);
      console.log(
        [
          `[T9a] tiền tố "${ORIGIN_PREFIX}" = ${ORIGIN_PREFIX.length} ký tự`,
          '| Khách sạn | seed | mục/ngày | note | warnings | URL v1 (cũ) | URL v2 (mới) |',
          '|---|---|---|---|---|---|---|',
          ...rows.map((r) => `| ${r.hotel} | ${r.seed} | ${r.items} | ${r.notes} | ${r.warnings} | ${r.v1} | ${r.v2} |`),
          `v1: min ${Math.min(...v1)} / max ${Math.max(...v1)} / vượt 2048: ${v1.filter((x) => x > URL_LIMIT).length}/25`,
          `v2: min ${Math.min(...v2)} / max ${Math.max(...v2)} / vượt 2048: ${v2.filter((x) => x > URL_LIMIT).length}/25`,
        ].join('\n'),
      );
      expect(rows).toHaveLength(25);
      for (const r of rows) expect(r.v2, `${r.hotel} seed ${r.seed}`).toBeLessThanOrEqual(URL_LIMIT);
    },
    60_000,
  );

  it('bảng mẫu v2 phủ hết note/warning planner đang sinh (không rơi về nguyên văn)', async () => {
    // Nếu planner đổi câu chữ, test này đỏ → thêm mẫu mới vào CUỐI NOTE_TPL/WARN_TPL trong urlCodec.ts.
    const r1 = await postPlan(
      jsonReq('/api/plan', {
        request: { city: 'da-lat', days: 5, people: 4, budget: 'high', pace: 'packed', interests: INTERESTS, hotel: HOTELS[0], arriveTime: '06:00', departTime: '22:00' },
        seed: 1,
      }),
    );
    const { plan } = (await r1.json()) as { plan: Plan };
    expect(plan.warnings.length).toBeGreaterThan(0);
    expect(plan.days.some((d) => d.items.some((i) => i.note))).toBe(true);
    const raw = encodePlan(plan, { noCompression: true }).slice(1);
    const compact = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    const [, , , days, warnings] = compact as [unknown, unknown, unknown, unknown[][], unknown[]];
    for (const w of warnings) expect(typeof w, JSON.stringify(w)).not.toBe('string');
    for (const d of days) {
      for (const it of d[2] as unknown[][]) {
        if (it[5] !== undefined) expect(typeof it[5], JSON.stringify(it[5])).toBe('string'); // chuỗi mã, không nguyên văn
      }
    }
  });
});
