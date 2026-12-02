import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PhotoProvider } from '@/components/PlacePhoto';
import PlanView, { EmptyCard } from '@/components/PlanView';
import { loadPlaces } from '@/lib/data';
import { googlePhotosEnabled, loadPhotos } from '@/lib/photos';
import { referencedPlaces } from '@/lib/planView';
import { getStore, isValidPlanId } from '@/lib/store';
import { decodePlan } from '@/lib/store/urlCodec';
import type { Plan } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Lịch trình được chia sẻ · Trip Planner VN' };

/**
 * /p/<id>         → plan đã lưu (file / Supabase), đọc ở server.
 * /p/x?d=<code>   → dạng link mà POST /api/plans trả ở chế độ url (giống /plan?c=<code>).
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
  if (id === 'x' && typeof d === 'string') {
    const peek = decodePlan(d);
    const places = peek ? referencedPlaces(peek, loadPlaces(peek.request.city)) : [];
    return <PlanView source="code" code={d} places={places} />;
  }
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
  const places = referencedPlaces(plan, loadPlaces(plan.request.city));
  return <PlanView source="saved" bundle={{ plan, places, seed: 1 }} sharePath={`/p/${id}`} />;
}
