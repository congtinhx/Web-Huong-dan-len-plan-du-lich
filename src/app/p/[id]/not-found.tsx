import { EmptyCard } from '@/components/PlanView';

export default function PlanNotFound() {
  return (
    <main className="flex w-full flex-1 flex-col">
      <EmptyCard emoji="🔍" title="Không tìm thấy lịch trình" text="Link có thể sai hoặc lịch đã bị xoá." />
    </main>
  );
}
