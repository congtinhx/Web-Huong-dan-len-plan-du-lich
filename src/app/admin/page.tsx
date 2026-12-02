import type { Metadata } from 'next';
import AdminPanel from '@/components/AdminPanel';

export const metadata: Metadata = {
  title: 'Quản trị · Trip Planner VN',
  robots: { index: false, follow: false },
};

/**
 * /admin — duyệt link TikTok và xử lý báo đóng cửa. Trang tĩnh; mọi dữ liệu lấy qua /api/admin/* bằng
 * ADMIN_TOKEN người quản trị tự nhập (giữ trong sessionStorage của tab, không gửi đi đâu khác).
 */
export default function AdminPage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 pb-12 pt-6">
      <AdminPanel />
    </main>
  );
}
