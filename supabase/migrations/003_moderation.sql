-- Kiểm duyệt báo đóng cửa + cho phép báo lại sau khi báo cáo cũ hết hiệu lực.
-- Chạy SAU 001_init.sql và 002_community.sql. RLS bật, không có policy public (chỉ service key ở server).

-- 1) Bỏ ràng buộc "mỗi client chỉ báo 1 lần vĩnh viễn": báo cáo chỉ có hiệu lực 90 ngày nên client phải báo lại
--    được khi quán mở rồi lại đóng. App tự kiểm trùng trong cửa sổ 90 ngày (và sau quyết định "còn mở").
drop index if exists public.reports_place_client_uidx;
create index if not exists reports_place_client_created_idx on public.reports (place_id, client_hash, created_at desc);
create index if not exists reports_created_idx on public.reports (created_at desc);

-- 2) Quyết định của quản trị viên cho từng điểm:
--    hidden  = xác nhận đã đóng (ẩn khỏi lịch mới);
--    visible = xác nhận còn mở (không tự ẩn nữa; báo cáo mới chỉ vào hàng chờ).
create table if not exists public.place_moderation (
  place_id text primary key,
  status text not null check (status in ('hidden', 'visible')),
  note text,
  updated_at timestamptz not null default now()
);

alter table public.place_moderation enable row level security;
revoke all on public.place_moderation from anon, authenticated;
