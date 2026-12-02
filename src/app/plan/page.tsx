import type { Metadata } from 'next';
import { PhotoProvider } from '@/components/PlacePhoto';
import PlanView from '@/components/PlanView';
import { loadPlaces } from '@/lib/data';
import { googlePhotosEnabled, loadPhotos } from '@/lib/photos';
import { referencedPlaces } from '@/lib/planView';
import { decodePlan } from '@/lib/store/urlCodec';

export const metadata: Metadata = { title: 'Lịch trình của bạn · Trip Planner VN' };

/**
 * /plan            → lịch vừa tạo (client đọc sessionStorage).
 * /plan?c=<code>   → link chia sẻ chế độ url: client tự giải mã code; server chỉ xem city trong code
 *                    để gửi kèm dữ liệu địa điểm cần hiển thị (id không còn tồn tại → client bỏ qua + cảnh báo).
 */
export default async function PlanPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const c = typeof sp.c === 'string' ? sp.c : undefined;
  return (
    <main className="flex w-full flex-1 flex-col">
      {/* Ảnh địa điểm + cờ Google đọc ở server, client chỉ nhận dữ liệu đã lọc (không kéo JSON địa điểm vào bundle). */}
      <PhotoProvider photos={loadPhotos()} googleEnabled={googlePhotosEnabled()}>
        {c ? <CodePlan code={c} /> : <PlanView source="session" />}
      </PhotoProvider>
    </main>
  );
}

function CodePlan({ code }: { code: string }) {
  const peek = decodePlan(code);
  const places = peek ? referencedPlaces(peek, loadPlaces(peek.request.city)) : [];
  return <PlanView source="code" code={code} places={places} />;
}
