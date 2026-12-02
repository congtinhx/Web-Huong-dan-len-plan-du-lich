# Trip Planner VN 🎒

Web app lên lịch du lịch theo ngày và theo giờ. MVP hiện có đầy đủ dữ liệu cho **Đà Lạt**. Bạn nhập điểm đến, số ngày, số người, ngân sách, sở thích và khu khách sạn (có thể gõ câu tự do), app trả về lịch trình đi được thật:

- các điểm trong một ngày gần nhau, không có chặng nào quá 45 phút;
- điểm được xếp đúng giờ mở cửa, đủ 3 bữa, mỗi ngày tối đa 7 điểm;
- có nút Khóa, Đổi, Xóa và Xếp lại, sau mỗi thao tác lịch tự xếp lại;
- có nút chỉ đường Google Maps. Nếu bạn chọn khách sạn, lộ trình có thêm chặng quay về khách sạn cuối ngày. Mỗi link chỉ chứa tối đa 3 điểm dừng nên lộ trình dài được tự chia thành nhiều chặng;
- có nút **Lưu & chia sẻ** để tạo link ẩn danh;
- có phần cộng đồng: dán link TikTok để vào hàng chờ duyệt, nút **Báo đóng cửa** và **Tôi đã đến** trên từng điểm, và tín hiệu Khóa/Xóa/Lưu dùng để tính `trend_score` (giảm dần theo half-life 45 ngày). "Lưu & chia sẻ" chỉ tính điểm cho các điểm bạn đã Khóa;
- có ước tính chi phí ăn uống + vé (theo người, cả nhóm, từng ngày). Ngân sách và số người ảnh hưởng tới việc chọn điểm;
- có trang **/admin** để duyệt link TikTok và xử lý báo đóng cửa (cần `ADMIN_TOKEN`).

Mọi tích hợp bên ngoài đều tùy chọn. **Không có key nào thì app vẫn chạy đầy đủ** ở chế độ dự phòng (xem phần "Chế độ không key").

Công nghệ: Next.js 16 (App Router, TypeScript strict), Tailwind 4, Vitest. Các tích hợp tùy chọn: Supabase, Google Maps JS, Places API (New), Gemini.

---

## 1. Chạy local

Cần Node.js ≥ 20.9 (đã thử với Node 26).

```bash
npm i            # cài thư viện
npm run dev      # http://localhost:3000
npm test         # chạy toàn bộ test (vitest run)
```

Các lệnh khác:

| Lệnh | Việc |
|---|---|
| `npm run build` rồi `npm start` | build và chạy bản production local |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | kiểm tra kiểu |
| `npm run validate:data` | kiểm tra file `data/places/da-lat.json` |
| `npm run refresh:status` | cập nhật `businessStatus` từ Places API. Không có key thì chỉ chạy dry-run |

Muốn dùng key thì copy `.env.example` thành `.env.local` rồi điền. Đừng commit `.env.local`.

## 2. Biến môi trường (tất cả đều tùy chọn)

| Biến | Dùng cho | Để trống thì |
|---|---|---|
| `GEMINI_API_KEY` (và `GEMINI_MODEL`, mặc định `gemini-2.5-flash-lite`) | Đọc câu nhập tự do và viết mô tả cho từng ngày. Chỉ dùng phía server | Dùng bộ đọc câu theo luật và mô tả mẫu |
| `NEXT_PUBLIC_GOOGLE_MAPS_KEY` | Hiện bản đồ Google Maps JS trên trang lịch. Đây là key public, **phải giới hạn HTTP referrer** về domain của bạn | Hiện danh sách kèm nút "Mở Google Maps" / "Chỉ đường" (deep link, không cần key) |
| `GOOGLE_PLACES_KEY` | Script và cron refresh `businessStatus`/giờ mở cửa (Places API New). Chỉ dùng phía server | Script tự bỏ qua bằng dry-run |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (hoặc `SUPABASE_SERVICE_ROLE_KEY`) | Lưu plan chia sẻ, events, link TikTok, báo đóng cửa vào Postgres | Xem `PLAN_STORE` |
| `PLAN_STORE` (`file` \| `url`), `PLAN_STORE_DIR` | Ép cách lưu khi không có Supabase. `file` ghi vào `data/runtime/plans`. `url` mã hoá plan vào chính link | Local mặc định là `file`. Trên Vercel/Netlify/Cloudflare/Lambda mặc định là `url` |
| `ADMIN_TOKEN` (≥ 16 ký tự) | Bật trang `/admin` và các API `/api/admin/trend` (duyệt link TikTok), `/api/admin/places` (xử lý báo đóng cửa). Header `Authorization: Bearer <token>` | Trang và API quản trị bị tắt (trả 404) |
| `CLOSED_REPORT_THRESHOLD` | Số người khác nhau báo đóng cửa trong 90 ngày để một điểm bị ẩn (2–50) | `3` |
| `CLOSED_REPORT_REVIEW` | `1` = điểm đủ báo cáo chỉ vào hàng chờ, quản trị viên quyết định ẩn ở `/admin`; `0` = tự ẩn khi đủ ngưỡng | Bật khi có `ADMIN_TOKEN`, tắt khi không có |
| `GEMINI_HOURLY_CAP` | Số lần gọi Gemini tối đa mỗi giờ trên mỗi instance (`0` = tắt LLM). Vượt trần thì dùng câu chuyện/bộ đọc dự phòng | `300` |
| `COMMUNITY_HASH_SALT` | Salt để băm IP thành mã client ẩn danh. **Nên đặt ở production** | Dùng salt mặc định |
| `COMMUNITY_STORE_DIR` | Thư mục lưu dữ liệu cộng đồng ở chế độ file | `data/runtime/community` |
| `TRUST_PROXY` | Số proxy tin cậy đứng trước app, dùng khi self-host sau nginx/caddy (thường đặt `1`). Khi đó app đọc IP từ `X-Forwarded-For` để rate limit và phân biệt người báo. **Không cần đặt** trên Vercel, Netlify, Fly.io, Cloudflare Pages vì app tự đọc header IP của nền tảng | Không tin `X-Forwarded-For` (vì client tự giả được). Khi self-host: mọi người dùng chung một bộ đếm, báo đóng cửa và tín hiệu trend **không được ghi**, server in cảnh báo vào log và trang `/admin` hiện cảnh báo |

## 3. Chế độ không key

Khi không đặt biến nào:

- **Lên lịch:** form chạy bình thường. Câu tự do được đọc bằng luật, mô tả ngày lấy từ mẫu.
- **Bản đồ:** hiện danh sách theo giờ. Mỗi điểm có nút "🗺️ Mở Maps", mỗi ngày có nút "🧭 Chỉ đường", dài thì chia thành Chặng 1/2/3, có chặng về khách sạn.
- **Chia sẻ:**
  - local lưu file `data/runtime/plans/<id>.json`, link có dạng `/p/<id>`;
  - trên Vercel (ổ đĩa không bền) plan được nén vào link `/plan?c=<mã>`, nên link vẫn mở được mà không cần database. Đây là dạng link duy nhất của chế độ này; link cũ `/p/x?d=<mã>` tự chuyển sang `/plan?c=`.
  - Lịch chia sẻ được lọc trước khi hiển thị: chỉ giữ các câu cảnh báo/ghi chú do app tự sinh, nên không ai chèn được nội dung lừa đảo (số tài khoản, link lạ…) vào link mang domain của bạn.
- **Cộng đồng:**
  - local lưu vào `data/runtime/community/*.json`;
  - trên Vercel không có Supabase thì các API trả `202 {stored:false}` và giao diện báo "Máy chủ đang chạy chế độ không lưu trữ". App không lỗi, chỉ là không ghi nhận.

Muốn có trend và báo đóng cửa thật trên production thì cần cấu hình Supabase.

## 4. Deploy lên Vercel (bạn tự làm từng bước)

> App không tự tạo tài khoản hay tự deploy. Bạn làm các bước sau bằng tài khoản của mình.

1. **Đưa code lên GitHub:** tạo repo (private cũng được) rồi push thư mục này lên. Kiểm tra `.env.local` không bị commit (`.gitignore` đã chặn sẵn).
2. **Tạo project trên Vercel:** vào https://vercel.com, đăng nhập bằng GitHub, chọn **Add New → Project** rồi import repo vừa tạo. Vercel tự nhận Next.js, bạn giữ nguyên Build Command (`next build`) và Output.
3. **Region:** file `vercel.json` đã đặt `"regions": ["sin1"]` (Singapore, gần Việt Nam). Nếu Supabase của bạn ở region khác, nên chọn region gần Supabase rồi sửa file này.
4. **Environment Variables** (Settings → Environment Variables). Không đặt gì thì app chạy chế độ không key. Nên đặt:
   - `COMMUNITY_HASH_SALT`: một chuỗi ngẫu nhiên dài;
   - các key tùy chọn ở mục 2. Riêng `NEXT_PUBLIC_GOOGLE_MAPS_KEY` phải được giới hạn referrer về `https://<tên-app>.vercel.app/*`.
5. **(Tùy chọn) Supabase:**
   - tạo project ở https://supabase.com (nên chọn region Singapore);
   - mở SQL Editor, chạy lần lượt `supabase/migrations/001_init.sql`, `002_community.sql` rồi `003_moderation.sql`. Nếu đã chạy 001–002 từ trước, chỉ cần chạy thêm `003_moderation.sql`;
   - lấy `Project URL` và `service_role` key (Settings → API), đặt vào `SUPABASE_URL` và `SUPABASE_SERVICE_KEY` trên Vercel. **Service key chỉ dùng phía server, tuyệt đối không đặt tên bắt đầu bằng `NEXT_PUBLIC_`.**
6. **Deploy:** bấm Deploy. Từ lần sau, mỗi lần push lên nhánh chính Vercel sẽ tự deploy lại. Biến môi trường mới chỉ có hiệu lực sau khi bạn bấm **Redeploy**.
7. **Kiểm tra:** mở trang chủ, tạo lịch Đà Lạt 3 ngày, bấm Lưu & chia sẻ rồi mở link trong tab ẩn danh. Nếu có `ADMIN_TOKEN`, mở `https://<tên-app>.vercel.app/admin` và dán token, hoặc gọi API:
   ```bash
   curl -H "Authorization: Bearer <ADMIN_TOKEN>" https://<tên-app>.vercel.app/api/admin/trend?status=pending
   ```

## 5. Cron refresh (GitHub Actions)

Workflow nằm ở `.github/workflows/refresh-places.yml`:

- **Ngày 1 hằng tháng, 02:00 UTC:** chạy `scripts/refresh-places.mjs --mode status` để cập nhật `businessStatus` từ Places API (New), validate dữ liệu, rồi commit thay đổi trong `data/places` (cần quyền `contents: write`, đã khai báo trong workflow).
- **Hằng ngày, 03:30 UTC:** ping Supabase để project free tier không bị tự tạm dừng. Nếu chưa có secret thì bước này bỏ qua.
- **Chạy tay:** vào tab Actions, chọn **Refresh places → Run workflow**. Ở đây bạn chọn được mode `status|hours|match`, `limit` và `dry_run`.

Để cron chạy thật, vào repo GitHub → Settings → Secrets and variables → Actions và thêm:

- `GOOGLE_PLACES_KEY`: thiếu secret này thì script **tự chạy dry-run**, chỉ in kế hoạch và ước tính chi phí rồi thoát với mã 0;
- `SUPABASE_URL` và `SUPABASE_SERVICE_KEY`: dùng cho bước ping, không bắt buộc.

Script mặc định giới hạn 200 điểm mỗi lần chạy để tránh hoá đơn bất ngờ. Script chỉ ghi `googlePlaceId`, `businessStatus`, giờ mở cửa và `verifiedAt`, không lưu rating hay review của Google. Sau khi workflow commit dữ liệu mới, Vercel sẽ tự deploy lại.

## 6. Cấu trúc thư mục

```
data/
  cities.json                 thông số thành phố (tâm, tốc độ, hệ số đường vòng)
  places/da-lat.json          dữ liệu điểm Đà Lạt (biên tập tay, cờ needsVerification)
  runtime/                    dữ liệu sinh ra khi chạy local (plans/, community/), không commit
scripts/
  refresh-places.mjs          refresh businessStatus/giờ mở cửa từ Places API (dry-run nếu không có key)
  validate-data.mjs           kiểm tra dữ liệu seed
  lib/                        hàm tiện ích cho script, kèm test
supabase/migrations/          SQL (001_init, 002_community, 003_moderation), RLS bật, không có policy công khai
.github/workflows/            cron refresh và ping Supabase
src/
  app/
    page.tsx                  trang chủ: form lên lịch + form dán link TikTok
    plan/page.tsx             /plan (lịch vừa tạo, hoặc /plan?c=<mã> ở url-mode)
    admin/page.tsx            /admin: duyệt link TikTok, xử lý báo đóng cửa (cần ADMIN_TOKEN)
    p/[id]/page.tsx           /p/<id>: lịch đã lưu
    api/
      plan/                   POST /api/plan: sinh lịch
      plans/                  POST /api/plans: lưu; GET /api/plans/<id>
      events/                 POST /api/events: keep/remove/save/visited
      trend/tiktok/           POST /api/trend/tiktok: link TikTok vào hàng chờ duyệt
      reports/closed/         POST /api/reports/closed: báo đóng cửa
      admin/trend/            GET/POST: duyệt link (cần ADMIN_TOKEN)
      admin/places/           GET/POST: xem báo đóng cửa; ẩn / bỏ ẩn / đặt lại (cần ADMIN_TOKEN)
  components/                 UI client: TripForm, PlanView, DayMap, TikTokSubmit, meta (màu/nhãn)
  lib/
    planner/                  engine xếp lịch (thuần, đồng bộ, có test)
    geo.ts                    ước tính thời gian di chuyển
    mapsLinks.ts              link Google Maps (chia chặng ≤3 waypoints, chặng về khách sạn)
    communityClient.ts        gọi API cộng đồng từ trình duyệt (gom events, câu thông báo)
    store/                    lưu plan: file / Supabase / mã hoá vào URL
    trend/                    trend_score, TikTok oEmbed, store cộng đồng
    llm/                      Gemini (tùy chọn) và bản dự phòng theo luật
    api/                      helper HTTP (đọc JSON, rate limit, clientKey), chuẩn hoá request
```

## 7. Ghi chú

- Dữ liệu địa điểm được biên tập tay từ nguồn công khai/OSM. Điểm nào có nhãn "⚠️ Cần kiểm chứng" thì bạn nên xem lại giờ mở cửa trước khi đi.
- App không cào dữ liệu TikTok, Facebook hay Google Maps. Link TikTok chỉ lấy metadata qua oEmbed, và phải được người duyệt chấp thuận mới được tính vào điểm hot.
- Báo đóng cửa: mỗi người tính 1 lần cho mỗi điểm trong 90 ngày (hết 90 ngày thì báo lại được).
  - Có `ADMIN_TOKEN` (mặc định): khi đủ 3 người báo, điểm vào hàng chờ ở `/admin`. Quản trị viên chọn **Xác nhận đã đóng** (ẩn), **Còn mở** (bỏ ẩn, không tự ẩn nữa) hoặc **Đặt lại**.
  - Không có `ADMIN_TOKEN`: điểm tự ẩn khi có ≥ 3 người khác nhau báo trong 90 ngày.
- Câu chuyện từng ngày (Gemini) chỉ được viết lại cho ngày có thay đổi, được lưu đệm theo nội dung ngày, và giới hạn bằng `GEMINI_HOURLY_CAP`.
- Ước tính chi phí chỉ gồm ăn uống và vé tham quan theo giá trung bình, chưa gồm khách sạn và di chuyển.
