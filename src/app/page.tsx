import TikTokSubmit from '@/components/TikTokSubmit';
import TripForm from '@/components/TripForm';

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 px-4 pb-10 pt-6">
      <header className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-pink-500 via-fuchsia-500 to-violet-600 p-6 text-white shadow-xl">
        <span aria-hidden className="absolute -right-6 -top-6 h-28 w-28 rounded-full bg-amber-300/60 blur-xl" />
        <span aria-hidden className="absolute -bottom-10 left-10 h-24 w-24 rounded-full bg-teal-300/50 blur-xl" />
        <p className="relative text-sm font-bold uppercase tracking-wider text-white/90">Trip Planner VN ✈️</p>
        <h1 className="relative mt-1 font-display text-4xl font-extrabold leading-tight">
          Đi Đà Lạt mà không lo lịch trình
        </h1>
        <p className="relative mt-2 text-white/90">
          Lịch theo ngày, theo giờ: tuyến gần nhau, đúng giờ mở cửa, đủ 3 bữa. Có nút chỉ đường Google Maps.
        </p>
        <div className="relative mt-4 flex flex-wrap gap-2 text-sm font-bold">
          <span className="rounded-full bg-amber-300 px-3 py-1 text-ink">🔥 Điểm hot</span>
          <span className="rounded-full bg-teal-300 px-3 py-1 text-ink">☕ Cà phê</span>
          <span className="rounded-full bg-sky-300 px-3 py-1 text-ink">🗺️ Chỉ đường</span>
        </div>
      </header>
      <TripForm />
      <TikTokSubmit />
      <footer className="text-center text-xs text-ink/60">
        Dữ liệu địa điểm biên tập tay, một số điểm còn “cần kiểm chứng” — hãy xem lại giờ mở cửa trước khi đi.
      </footer>
    </main>
  );
}
