import type { Metadata } from 'next';
import { PhotoProvider } from '@/components/PlacePhoto';
import PlanView, { EmptyCard } from '@/components/PlanView';
import { loadPlaces } from '@/lib/data';
import { googlePhotosEnabled, loadPhotos } from '@/lib/photos';
import { referencedPlaces } from '@/lib/planView';
import { sanitizeSharedPlan } from '@/lib/sharedPlan';
import { decodePlan } from '@/lib/store/urlCodec';

export const metadata: Metadata = { title: 'Lịch trình của bạn · Trip Planner VN' };

/**
 * /plan            → lịch vừa tạo (client đọc sessionStorage, tab mới thì localStorage).
 * /plan?c=<code>   → link chia sẻ khi không có lưu trữ bền (dạng link DUY NHẤT của chế độ url).
 *                    Server giải mã + làm sạch (sanitizeSharedPlan: chỉ giữ câu do planner sinh) rồi mới hiển thị.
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

/** /plan?c=<code> (link cũ /p/x?d= được chuyển hướng về đây). */
function CodePlan({ code }: { code: string }) {
  const decoded = decodePlan(code);
  const all = decoded ? loadPlaces(decoded.request.city) : [];
  const plan = decoded ? sanitizeSharedPlan(decoded, all) : null;
  if (!plan) {
    return (
      <EmptyCard
        emoji="🔗"
        title="Link lịch trình bị hỏng"
        text="Mã trong link không đọc được (có thể bị cắt khi sao chép). Nhờ người gửi copy lại link đầy đủ nhé."
      />
    );
  }
  return (
    <PlanView
      source="saved"
      bundle={{ plan, places: referencedPlaces(plan, all), seed: 1 }}
      sharePath={`/plan?c=${code}`}
    />
  );
}
