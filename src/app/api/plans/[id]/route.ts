import { errorResponse, jsonError } from '@/lib/api/http';
import { getStore, isValidPlanId } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/plans/<id>
 * 200 → { plan }
 * 404 → { error } (id sai định dạng / không có); khi máy chủ không có store bền: { error, mode: "url" }
 *       (link chia sẻ khi đó là /p/x?d=<code>, giải mã ở client, không gọi API này).
 * 502 → { error } store (Supabase) lỗi/timeout.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await ctx.params;
    if (!isValidPlanId(id)) return jsonError(404, 'Không tìm thấy lịch trình.');
    const store = getStore();
    if (!store) return jsonError(404, 'Không tìm thấy lịch trình (máy chủ chưa bật lưu trữ).', { mode: 'url' });
    let plan;
    try {
      plan = await store.get(id);
    } catch (e) {
      console.error('[api/plans/:id] đọc thất bại:', (e as Error)?.message);
      return jsonError(502, 'Không đọc được lịch trình lúc này, thử lại sau nhé.');
    }
    if (!plan) return jsonError(404, 'Không tìm thấy lịch trình.');
    return Response.json({ plan }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
