import type { Metadata } from 'next';
import PlanView from '@/components/PlanView';
import { loadPlaces } from '@/lib/data';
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
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-12 pt-5">
      {c ? <CodePlan code={c} /> : <PlanView source="session" />}
    </main>
  );
}

function CodePlan({ code }: { code: string }) {
  const peek = decodePlan(code);
  const places = peek ? referencedPlaces(peek, loadPlaces(peek.request.city)) : [];
  return <PlanView source="code" code={code} places={places} />;
}
