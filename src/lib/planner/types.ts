import type { MealSlot, Place } from '@/lib/types';

/** Tuỳ chọn cho generatePlan. Mọi trường đều không bắt buộc. */
export interface PlannerOptions {
  /** Thời điểm "bây giờ" (để tính ngày mặc định, hotUntil, createdAt). Mặc định new Date(). */
  now?: Date;
  /** trend_score nội bộ theo placeId (thang bất kỳ, sẽ chuẩn hoá 0..1 theo max). */
  trendScores?: Record<string, number>;
  /** Seed cho phần ngẫu nhiên (khởi tạo k-medoids, chọn điểm "khám phá"). Mặc định 1. */
  seed?: number;
}

/** Khoảng mở cửa trong một ngày, đơn vị phút tính từ 00:00 của ngày đó (có thể >1440 nếu qua đêm). */
export type TimeWindow = [number, number];

/** Một nút trong bài toán xếp lịch một ngày. */
export interface RouteNode {
  place: Place;
  /** 'act' = tham quan/cafe/chợ/ăn vặt; 'meal' = bữa chính. */
  kind: 'act' | 'meal';
  /** Chỉ với kind='meal'. */
  slot?: MealSlot;
  /** Điểm chấm (đã gồm thưởng/phạt). */
  score: number;
  windows: TimeWindow[];
  dur: number;
  locked?: boolean;
  explore?: boolean;
  /** Điểm bình minh: được xếp trước bữa sáng. */
  early?: boolean;
  hot?: boolean;
}

export interface RouteStep {
  node: RouteNode;
  start: number;
  end: number;
  travel: number;
}

export interface RouteResult {
  steps: RouteStep[];
  /** Phút di chuyển về khách sạn sau mục cuối. */
  returnTravel: number;
  totalTravel: number;
  value: number;
}
