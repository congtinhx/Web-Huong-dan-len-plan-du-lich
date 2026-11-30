/** Kiểu dữ liệu cho tín hiệu cộng đồng: sự kiện, link TikTok chờ duyệt, báo đóng cửa. */

export const EVENT_TYPES = ['keep', 'remove', 'visited', 'save'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export function isEventType(v: unknown): v is EventType {
  return typeof v === 'string' && (EVENT_TYPES as readonly string[]).includes(v);
}

/** Một tương tác của người dùng với 1 địa điểm. `client` = hash ẩn danh (không phải IP thô). */
export interface CommunityEvent {
  placeId: string;
  type: EventType;
  /** ISO time. */
  at: string;
  client?: string;
}

export type LinkStatus = 'pending' | 'approved' | 'rejected';

/** Link TikTok người dùng dán vào. Chỉ `approved` mới ảnh hưởng trend_score. */
export interface TikTokLink {
  id: string;
  /** URL chuẩn hoá (bỏ query) — https://www.tiktok.com/@user/video/<id> hoặc https://vm.tiktok.com/<code>/ */
  url: string;
  videoId?: string;
  /** @username lấy từ URL (nếu có). */
  author?: string;
  /** Từ oEmbed (best-effort, có thể rỗng). */
  title?: string;
  authorName?: string;
  /** Gợi ý tên địa điểm do người gửi tự nhập (oEmbed hiện thường KHÔNG trả title). */
  hint?: string;
  /** oEmbed trả về thành công hay không. */
  metaOk: boolean;
  /** Đoán theo tên địa điểm trong title (chỉ gợi ý cho người duyệt). */
  guessedPlaceId?: string;
  /** placeId do người duyệt xác nhận khi approve. */
  placeId?: string;
  status: LinkStatus;
  createdAt: string;
  reviewedAt?: string;
  client?: string;
}

/** Báo "điểm này đã đóng cửa". Mỗi client (hash) chỉ được tính 1 lần / điểm. */
export interface ClosedReport {
  placeId: string;
  client: string;
  at: string;
  reason?: string;
}

/** Link đã duyệt, rút gọn cho phần chấm điểm. */
export interface ApprovedLinkSignal {
  placeId: string;
  at: string;
}

/** Toàn bộ tín hiệu cộng đồng mà tầng gọi planner cần. */
export interface CommunitySignals {
  events: CommunityEvent[];
  approvedLinks: ApprovedLinkSignal[];
  reports: ClosedReport[];
}

export const EMPTY_SIGNALS: CommunitySignals = Object.freeze({
  events: [],
  approvedLinks: [],
  reports: [],
}) as CommunitySignals;
