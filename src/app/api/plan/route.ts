import { loadPlaces, placesById } from '@/lib/data';
import { clientKey, createRateLimiter, errorResponse, HttpError, jsonError, readJson } from '@/lib/api/http';
import { API_MAX_DAYS, buildTripRequest, checkPartialRequest } from '@/lib/api/tripRequest';
import { storyDay } from '@/lib/llm/describe';
import { storyToText, templateStory, type DayStory } from '@/lib/story';
import { parseTripText } from '@/lib/llm/parseRequest';
import { generatePlan } from '@/lib/planner';
import { applyCommunity, dropHiddenLocks, loadCommunitySignals } from '@/lib/trend/applyCommunity';
import { closedPolicy } from '@/lib/trend/client';
import { DAY_SIG_RE, daySig } from '@/lib/daySig';
import { getCachedStory, setCachedStory } from '@/lib/llm/storyCache';
import type { Place, TripRequest } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_TEXT = 1000;
const MAX_STORY_SIGS = 20;
const limiter = createRateLimiter(30, 60_000);

/**
 * POST /api/plan
 * Content-Type: application/json, body ≤16 KB:
 *   { text?: string (≤1000 ký tự); request?: Partial<TripRequest>; seed?: number;
 *     storySigs?: string[] (≤20) — chữ ký (daySig) các ngày client ĐÃ có câu chuyện: server không viết lại }
 *   cần ít nhất `text` hoặc `request`. Thứ tự ưu tiên: mặc định ← text đã parse ← request.
 * 200 → { plan, descriptions: string[] (mỗi ngày 1 đoạn), stories: (DayStory | null)[] (null = ngày có chữ ký
 *         nằm trong storySigs, client dùng lại câu chuyện cũ), storySigs: string[] (chữ ký từng ngày),
 *         places: Place[] (chỉ các điểm có trong plan) }
 * Lỗi → { error } với 400 (đầu vào sai) / 413 (quá lớn) / 415 (không phải JSON) / 429 (rate limit) / 500.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Bạn gửi quá nhiều yêu cầu, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 16 * 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'Dữ liệu gửi lên phải là object JSON.');
    }
    const { text, request, seed, storySigs } = body as { text?: unknown; request?: unknown; seed?: unknown; storySigs?: unknown };

    if (text !== undefined && typeof text !== 'string') throw new HttpError(400, 'Trường "text" phải là chuỗi.');
    if (typeof text === 'string' && text.length > MAX_TEXT) {
      throw new HttpError(400, `Mô tả chuyến đi tối đa ${MAX_TEXT} ký tự.`);
    }
    if (seed !== undefined && (!Number.isInteger(seed) || (seed as number) < 0 || (seed as number) > 2 ** 31)) {
      throw new HttpError(400, 'Seed phải là số nguyên không âm.');
    }
    if (
      storySigs !== undefined &&
      (!Array.isArray(storySigs) || storySigs.length > MAX_STORY_SIGS || storySigs.some((x) => typeof x !== 'string' || !DAY_SIG_RE.test(x)))
    ) {
      throw new HttpError(400, `"storySigs" phải là danh sách tối đa ${MAX_STORY_SIGS} chữ ký hợp lệ.`);
    }
    const knownSigs = new Set((storySigs as string[] | undefined) ?? []);
    const explicit = checkPartialRequest(request);
    if (!text?.trim() && request === undefined) {
      throw new HttpError(400, 'Hãy nhập mô tả chuyến đi hoặc điền form.');
    }

    let parsed: Partial<TripRequest> = {};
    if (text?.trim()) {
      try {
        parsed = await parseTripText(text);
      } catch {
        parsed = {};
      }
    }
    const tripReq = buildTripRequest(parsed, explicit);
    // Tín hiệu cộng đồng (T7): bỏ điểm bị báo đóng cửa (≥2 client), gắn trend_score. Không có store → rỗng.
    const { places: all, trendScores, hiddenIds } = applyCommunity(
      loadPlaces(tripReq.city),
      await loadCommunitySignals(),
      new Date(),
      closedPolicy(),
    );
    const { req: plannerReq, notices } = dropHiddenLocks(tripReq, hiddenIds, loadPlaces(tripReq.city));
    const plan = generatePlan(plannerReq, all, { seed: (seed as number | undefined) ?? 1, trendScores });
    plan.warnings.push(...notices);
    if (parsed.days !== undefined && parsed.days > API_MAX_DAYS && explicit.days === undefined) {
      plan.warnings.unshift(`Bản thử nghiệm chỉ lập tối đa ${API_MAX_DAYS} ngày, mình đã rút gọn lịch trình.`);
    }

    const byId = placesById(all);
    const usedIds = new Set(plan.days.flatMap((d) => d.items.map((it) => it.placeId)));
    const places: Place[] = all.filter((p) => usedIds.has(p.id));

    // Câu chuyện từng ngày (Gemini nếu có key). Tiết kiệm lượt gọi: ngày client đã có câu chuyện (storySigs) → null;
    // ngày trùng chữ ký trong bộ đệm → dùng lại; còn lại mới gọi LLM (có trần giờ ở gemini.ts).
    const sigs = plan.days.map(daySig);
    const stories: (DayStory | null)[] = await Promise.all(
      plan.days.map(async (day, i): Promise<DayStory | null> => {
        if (knownSigs.has(sigs[i])) return null;
        const cached = getCachedStory(sigs[i]);
        if (cached) return cached;
        try {
          const st = await storyDay(day, byId);
          // Chỉ đệm câu chuyện do LLM viết; bản mẫu (không key / LLM lỗi / chạm trần) rẻ, lần sau còn thử lại LLM.
          if (JSON.stringify(st) !== JSON.stringify(templateStory(day, byId))) setCachedStory(sigs[i], st);
          return st;
        } catch {
          try {
            return templateStory(day, byId);
          } catch {
            return { title: `Ngày ${day.day}`, intro: '', beats: [] };
          }
        }
      }),
    );
    // `descriptions` (văn bản thuần) giữ cho client cũ; client mới dùng `stories`.
    const descriptions = stories.map((st) => (st ? storyToText(st) : ''));

    return Response.json(
      { plan, descriptions, stories, storySigs: sigs, places },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
