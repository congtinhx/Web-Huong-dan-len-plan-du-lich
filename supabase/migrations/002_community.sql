-- T7 – Trend & cộng đồng: bổ sung cột/ràng buộc cho events, user_links, reports (bảng đã tạo ở 001).
-- Không lưu IP thô: client_hash = HMAC-SHA256(COMMUNITY_HASH_SALT, IP) cắt 32 hex (tính ở server).
-- RLS vẫn bật, không có policy public (chỉ service key ở server đọc/ghi).

-- events: tương tác keep/remove/visited/save
alter table public.events add column if not exists client_hash text;
do $$ begin
  alter table public.events add constraint events_type_chk check (type in ('keep','remove','visited','save'));
exception when duplicate_object then null; end $$;
create index if not exists events_created_idx on public.events (created_at desc);

-- user_links: hàng chờ duyệt link TikTok (pending → approved | rejected)
alter table public.user_links add column if not exists video_id text;
alter table public.user_links add column if not exists author_name text;
alter table public.user_links add column if not exists hint text;            -- tên điểm người gửi tự nhập
alter table public.user_links add column if not exists meta_ok boolean not null default false;
alter table public.user_links add column if not exists place_id text;        -- placeId người duyệt xác nhận
alter table public.user_links add column if not exists reviewed_at timestamptz;
alter table public.user_links add column if not exists client_hash text;
do $$ begin
  alter table public.user_links add constraint user_links_status_chk check (status in ('pending','approved','rejected'));
exception when duplicate_object then null; end $$;
create unique index if not exists user_links_url_uidx on public.user_links (url);
create unique index if not exists user_links_video_uidx on public.user_links (video_id) where video_id is not null;

-- reports: báo đóng cửa, mỗi client 1 lần / điểm (API dùng on_conflict=place_id,client_hash)
alter table public.reports add column if not exists client_hash text;
create unique index if not exists reports_place_client_uidx on public.reports (place_id, client_hash);

alter table public.events enable row level security;
alter table public.user_links enable row level security;
alter table public.reports enable row level security;
revoke all on public.events, public.user_links, public.reports from anon, authenticated;
