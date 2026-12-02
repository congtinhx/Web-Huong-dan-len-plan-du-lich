/**
 * Ước tính chi phí ăn uống + vé tham quan của lịch (KHÔNG gồm khách sạn, di chuyển, mua sắm).
 * Dữ liệu: `avgCostVnd` (VND/người) của từng điểm; thiếu thì suy từ priceLevel.
 * Hàm thuần, dùng được ở client.
 */
import type { DayPlan, Place, Plan, TripRequest } from '@/lib/types';

/** Giá trung bình/người theo priceLevel khi điểm chưa có avgCostVnd (0 free, 1 <50k, 2 50–150k, 3 >150k). */
export const PRICE_LEVEL_VND = [0, 35_000, 100_000, 220_000] as const;

/** Mức chi tiêu tham khảo mỗi người mỗi ngày (ăn uống + vé) theo ngân sách — dùng để nhắc khi vượt. */
export const BUDGET_DAY_CAP_VND: Readonly<Record<TripRequest['budget'], number>> = {
  low: 350_000,
  mid: 800_000,
  high: Infinity,
};

export function placeCostVnd(p: Place | undefined): number {
  if (!p) return 0;
  if (typeof p.avgCostVnd === 'number' && Number.isFinite(p.avgCostVnd) && p.avgCostVnd >= 0) return p.avgCostVnd;
  return PRICE_LEVEL_VND[p.priceLevel] ?? 0;
}

export interface DayCost {
  day: number;
  /** VND / người. */
  perPerson: number;
  /** VND cho cả nhóm. */
  group: number;
  /** Vượt mức tham khảo của ngân sách đã chọn. */
  overBudget: boolean;
}

export interface TripCost {
  perPerson: number;
  group: number;
  people: number;
  days: DayCost[];
  overBudget: boolean;
}

/** Làm tròn lên bội 10.000đ cho dễ đọc. */
const round10k = (v: number) => Math.ceil(v / 10_000) * 10_000;

export function estimateDayCost(day: DayPlan, known: Record<string, Place>, req: Pick<TripRequest, 'people' | 'budget'>): DayCost {
  const people = Math.max(1, Math.floor(req.people) || 1);
  const perPerson = round10k(day.items.reduce((s, it) => s + placeCostVnd(known[it.placeId]), 0));
  return {
    day: day.day,
    perPerson,
    group: perPerson * people,
    overBudget: perPerson > (BUDGET_DAY_CAP_VND[req.budget] ?? Infinity),
  };
}

export function estimateTripCost(plan: Plan, known: Record<string, Place>): TripCost {
  const people = Math.max(1, Math.floor(plan.request.people) || 1);
  const days = plan.days.map((d) => estimateDayCost(d, known, plan.request));
  const perPerson = days.reduce((s, d) => s + d.perPerson, 0);
  return { perPerson, group: perPerson * people, people, days, overBudget: days.some((d) => d.overBudget) };
}

/** 1250000 → "1,25 triệu"; 85000 → "85k"; 0 → "0đ". */
export function formatVnd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0đ';
  if (v >= 1_000_000) {
    const m = Math.round(v / 10_000) / 100;
    return `${m.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} triệu`;
  }
  return `${Math.round(v / 1000)}k`;
}
