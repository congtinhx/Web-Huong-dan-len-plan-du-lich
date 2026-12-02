import { clientKey, createRateLimiter, errorResponse, jsonError, readJson } from '@/lib/api/http';
import { checkPlanForSave } from '@/lib/api/planShape';
import { encodePlan, getStore, isReadOnlyFsError, storeMode } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = createRateLimiter(10, 60_000);
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/plans — lưu plan ẩn danh, trả link chia sẻ.
 * Content-Type: application/json, body ≤64 KB: { plan: Plan } (hoặc chính Plan).
 * 200, có store bền (Supabase / file):  { mode: "supabase"|"file", id, url: "/p/<id>" }
 * 200, không có store (Vercel không Supabase) hoặc store lỗi:
 *      { mode: "url", code, url: "/plan?c=<code>", fallback?: true }
 *      — một dạng link duy nhất /plan?c=<code> (server giải mã + lọc nội dung, xem sharedPlan.ts).
 *      Link cũ /p/x?d=<code> vẫn mở được (chuyển hướng sang /plan?c=).
 * Plan được làm sạch trước khi lưu: chỉ giữ câu cảnh báo/ghi chú khớp mẫu của planner (sanitizeSharedPlan).
 * Lỗi → { error } 400 / 413 / 415 / 429 / 500.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!limiter(clientKey(req))) return jsonError(429, 'Bạn lưu quá nhiều lần, thử lại sau 1 phút nhé.');
    const body = await readJson(req, 64 * 1024);
    const raw = body && typeof body === 'object' && 'plan' in body ? (body as { plan: unknown }).plan : body;
    const plan = checkPlanForSave(raw);

    const mode = storeMode();
    const store = getStore();
    let fallback = false;
    if (store) {
      try {
        const id = await store.save(plan);
        return Response.json({ mode, id, url: `/p/${id}` }, { headers: NO_STORE });
      } catch (e) {
        // Ổ read-only (serverless chưa nhận diện được) hoặc Supabase lỗi/timeout → vẫn trả link mã hoá
        // để người dùng không mất plan. Không log nội dung plan / key.
        const why = isReadOnlyFsError(e) ? 'ổ đĩa không ghi được' : (e as Error)?.message;
        console.error(`[api/plans] lưu (${mode}) thất bại, dùng link mã hoá: ${why}`);
        fallback = true;
      }
    }
    const code = encodePlan(plan);
    return Response.json(
      { mode: 'url', code, url: `/plan?c=${code}`, ...(fallback ? { fallback: true } : {}) },
      { headers: NO_STORE },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
