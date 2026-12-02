import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { PhotoProvider } from '@/components/PlacePhoto';
import PlanView, { EmptyCard } from '@/components/PlanView';
import { loadPlaces } from '@/lib/data';
import { googlePhotosEnabled, loadPhotos } from '@/lib/photos';
import { referencedPlaces } from '@/lib/planView';
import { getStore, isValidPlanId } from '@/lib/store';
import { sanitizeSharedPlan } from '@/lib/sharedPlan';
import type { Plan } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Lịch trình được chia sẻ · Trip Planner VN' };

/**
 * /p/<id>         → plan đã lưu (file / Supabase), đọc ở server.
 * /p/x?d=<code>   → link cũ của chế độ url → chuyển hướng sang dạng duy nhất /plan?c=<code>.
 * Plan được làm sạch (sanitizeSharedPlan) trước khi hiển thị — kể cả dữ liệu lưu từ trước khi có bộ lọc.
 */
export default async function SharedPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  return (
    <main className="flex w-full flex-1 flex-col">
      <PhotoProvider photos={loadPhotos()} googleEnabled={googlePhotosEnabled()}>
        {await content(id, sp.d)}
      </PhotoProvider>
    </main>
  );
}

async function content(id: string, d: string | string[] | undefined) {
  if (id === 'x' && typeof d === 'string') redirect(`/plan?c=${encodeURIComponent(d)}`);
  if (!isValidPlanId(id)) notFound();
  const store = getStore();
  if (!store) {
    return (
      <EmptyCard
        emoji="📦"
        title="Máy chủ chưa bật lưu trữ"
        text="Link dạng /p/<id> chỉ dùng được khi có lưu trữ. Hãy nhờ người gửi chia sẻ lại link mới nhé."
      />
    );
  }
  let plan: Plan | null = null;
  try {
    plan = await store.get(id);
  } catch {
    return <EmptyCard emoji="🛠️" title="Chưa đọc được lịch trình" text="Máy chủ lưu trữ đang trục trặc, thử lại sau ít phút nhé." />;
  }
  if (!plan) notFound();
  const all = loadPlaces(plan.request.city);
  const clean = sanitizeSharedPlan(plan, all);
  if (!clean) notFound();
  return <PlanView source="saved" bundle={{ plan: clean, places: referencedPlaces(clean, all), seed: 1 }} sharePath={`/p/${id}`} />;
}
