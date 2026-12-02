import { beatOf } from '@/lib/story';
import type { DayPlan } from '@/lib/types';

/**
 * "Chữ ký" nội dung một ngày, dùng để biết câu chuyện (AI Travel Story) của ngày đó có cần viết lại không.
 * Gồm: số thứ tự ngày, khu, và chuỗi (placeId, bữa, nhịp Sáng/Chiều/Tối) theo thứ tự — đúng những gì câu chuyện
 * nhắc tới. Giờ lệch vài phút trong cùng nhịp không đổi chữ ký.
 * Hàm thuần, chạy được cả client lẫn server → hai bên tính ra cùng một giá trị.
 */
export function daySig(day: DayPlan): string {
  const parts = day.items.map((it) => `${it.placeId}${it.meal ? `@${it.meal}` : ''}~${beatOf(it.start)[0]}`);
  return fnv1a64(`${day.day}|${day.area}|${parts.join(',')}`);
}

/** Hai hash FNV-1a 32-bit (2 offset khác nhau) ghép lại → 16 ký tự hex. Không dùng cho bảo mật. */
export function fnv1a64(s: string): string {
  const h32 = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return h32(0x811c9dc5) + h32(0x9747b28c);
}

export const DAY_SIG_RE = /^[0-9a-f]{16}$/;
