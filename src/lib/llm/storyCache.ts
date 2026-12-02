/**
 * Giảm số lần gọi Gemini cho câu chuyện từng ngày:
 *  1. Bộ đệm LRU trong bộ nhớ (mỗi instance) theo daySig: ngày có cùng điểm/bữa/nhịp → dùng lại câu chuyện cũ.
 *  (Trần số lần gọi LLM mỗi giờ nằm ở gemini.ts — env GEMINI_HOURLY_CAP.)
 *  2. Client gửi `storySigs` các ngày nó đã có câu chuyện để server bỏ qua hẳn — xem /api/plan.
 */
import type { DayStory } from '@/lib/story';

const MAX_ENTRIES = 500;
const TTL_MS = 24 * 3600_000;
const cache = new Map<string, { at: number; story: DayStory }>();

export function getCachedStory(sig: string, now = Date.now()): DayStory | undefined {
  const e = cache.get(sig);
  if (!e) return undefined;
  if (now - e.at > TTL_MS) {
    cache.delete(sig);
    return undefined;
  }
  // làm "mới" để LRU giữ lại mục hay dùng
  cache.delete(sig);
  cache.set(sig, e);
  return e.story;
}

export function setCachedStory(sig: string, story: DayStory, now = Date.now()): void {
  cache.delete(sig);
  cache.set(sig, { at: now, story });
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearStoryCache(): void {
  cache.clear();
}
