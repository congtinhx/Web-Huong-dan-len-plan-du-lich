-- Trip Planner VN – schema khởi tạo.
-- Mọi bảng bật RLS và KHÔNG có policy cho anon/authenticated:
-- chỉ server dùng SUPABASE_SERVICE_KEY (service_role bỏ qua RLS) mới đọc/ghi được.

create table if not exists public.plans (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.events (
  id bigserial primary key,
  place_id text not null,
  type text not null,
  created_at timestamptz not null default now()
);
create index if not exists events_place_created_idx on public.events (place_id, created_at desc);

create table if not exists public.user_links (
  id bigserial primary key,
  url text not null,
  title text,
  author text,
  city text,
  matched_place_id text,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);
create index if not exists user_links_status_idx on public.user_links (status, created_at desc);

create table if not exists public.reports (
  id bigserial primary key,
  place_id text not null,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists reports_place_idx on public.reports (place_id, created_at desc);

alter table public.plans enable row level security;
alter table public.events enable row level security;
alter table public.user_links enable row level security;
alter table public.reports enable row level security;

-- Thu hồi quyền mặc định của các role public (phòng hờ; RLS không policy đã chặn).
revoke all on public.plans, public.events, public.user_links, public.reports from anon, authenticated;
