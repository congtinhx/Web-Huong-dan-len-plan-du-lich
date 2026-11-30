import { EmptyCard } from '@/components/PlanView';

export default function PlanNotFound() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-12 pt-5">
      <EmptyCard emoji="🔍" title="Không tìm thấy lịch trình" text="Link có thể sai hoặc lịch đã bị xoá." />
    </main>
  );
}
