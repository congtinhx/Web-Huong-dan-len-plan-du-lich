# HƯỚNG DẪN – Trip Planner VN (MVP Đà Lạt)

## 1. Sản phẩm gồm gì
Mã nguồn nằm ở **`D:\du-an-app\trip-planner`**. Thư mục `san_pham/` này chỉ chứa hướng dẫn, không chép lại code.

| Phần | Nằm ở | Ghi chú |
|---|---|---|
| Web app Next.js 16 + Tailwind 4 | `src/app`, `src/components` | Có trang chủ (form và ô dán TikTok), `/plan` và `/p/<id>` |
| Engine xếp lịch | `src/lib/planner`, `src/lib/geo.ts` | Chặng ≤45' (riêng chặng đi săn bình minh được ≤55' kèm cảnh báo), ≤7 điểm/ngày, 3 bữa, đúng giờ mở cửa, khung giờ đẹp, có buổi tối và mục "Nghỉ/tự do", giờ đến/về, 1–5 ngày |
| Dữ liệu Đà Lạt | `data/places/da-lat.json` | 109 điểm biên tập tay, có cờ `needsVerification` |
| Lưu và chia sẻ | `src/lib/store` | Có 3 cách: Supabase, file khi chạy local, hoặc nén vào link (pako + base64url, link 5 ngày ≤1300 ký tự) |
| LLM tùy chọn | `src/lib/llm` | Dùng Gemini nếu có key, không có key thì đọc câu theo luật |
| Cộng đồng/trend | `src/lib/trend`, `src/app/api/*` | TikTok oEmbed vào hàng chờ duyệt, events, `trend_score` half-life 45 ngày, báo đóng cửa (≥3 người báo; có ADMIN_TOKEN thì quản trị viên duyệt ở `/admin` trước khi ẩn) |
| Cron refresh | `scripts/refresh-places.mjs`, `.github/workflows/refresh-places.yml` | Không có key thì chạy dry-run |
| Tài liệu kỹ thuật | `README.md` | Biến môi trường, cấu trúc thư mục, deploy Vercel chi tiết |

## 2. Chạy trên máy
```bash
cd D:\du-an-app\trip-planner
npm i
npm run dev        # mở http://localhost:3000
npm test           # chạy toàn bộ test
npm run build      # build bản production
```
Không cần key nào. Muốn bật thêm tính năng thì copy `.env.example` thành `.env.local` rồi điền key (xem mục 3).

## 3. Tạo key (tất cả đều tùy chọn, bạn tự làm)
| Key | Cách tạo | Lưu ý chi phí |
|---|---|---|
| `GEMINI_API_KEY` | https://aistudio.google.com → Get API key | Có hạn mức miễn phí, model mặc định `gemini-2.5-flash-lite` |
| `NEXT_PUBLIC_GOOGLE_MAPS_KEY` | Google Cloud Console → bật **Maps JavaScript API** → Credentials → API key → **giới hạn HTTP referrer** về domain của bạn | Phải gắn thẻ thanh toán. Nên đặt budget alert (ví dụ $10) trong Billing → Budgets & alerts |
| `GOOGLE_PLACES_KEY` | Google Cloud Console → bật **Places API (New)**, giới hạn key chỉ dùng API này | Script mặc định chỉ xử lý 200 điểm mỗi lần |
| `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` | https://supabase.com → New project (region Singapore) → SQL Editor chạy `supabase/migrations/001_init.sql`, `002_community.sql` rồi `003_moderation.sql` → Settings → API | Gói free sẽ tự tạm dừng nếu không có hoạt động. Workflow cron có bước ping để giữ project chạy |
| `ADMIN_TOKEN` | Tự đặt chuỗi ngẫu nhiên ≥16 ký tự | Dùng để vào trang `/admin`: duyệt link TikTok và xử lý báo đóng cửa |
| `COMMUNITY_HASH_SALT` | Tự đặt chuỗi ngẫu nhiên dài | Nên đặt khi lên production |

**Không bao giờ** đặt service key Supabase vào biến bắt đầu bằng `NEXT_PUBLIC_`.

## 4. Deploy
### Vercel (khuyến nghị, đã cấu hình sẵn)
Xem chi tiết ở `README.md` mục 4. Tóm tắt:
1. Push code lên GitHub.
2. Import repo vào Vercel. Region `sin1` đã đặt trong `vercel.json`.
3. Đặt biến môi trường (ít nhất `COMMUNITY_HASH_SALT`).
4. Bấm Deploy.

Không có Supabase thì link chia sẻ vẫn chạy vì plan được nén vào link, nhưng tính năng cộng đồng sẽ không lưu gì.

### Cloudflare Pages/Workers (chưa thử)
Next.js 16 chạy trên Cloudflare phải qua adapter **OpenNext** (`@opennextjs/cloudflare`), dự án **chưa cài và chưa thử** adapter này. Nếu vẫn muốn dùng Cloudflare:
1. `npm i -D @opennextjs/cloudflare wrangler`, rồi làm theo hướng dẫn tại https://opennext.js.org/cloudflare.
2. Bắt buộc dùng Supabase, hoặc `PLAN_STORE=url`, vì Workers không có ổ đĩa để ghi.
3. Các module dùng `node:fs`/`node:crypto` cần bật `nodejs_compat`. Phải kiểm lại kỹ trước khi công khai.

## 5. Việc bạn còn phải tự làm
1. **Duyệt các quyết định giám đốc tự đưa ra trong đêm** (xem `nhat_ky.md`):
   - T3 hết 2 lần thử, tôi cho ĐẠT phần lõi và chuyển các lỗi còn lại sang T11 (T11 đã ĐẠT);
   - chọn `pako` thay `lz-string` vì link ngắn hơn;
   - tách T9 thành T9a và T9b;
   - cho phép chặng đi săn bình minh tới 55'. **Điều này nới tiêu chí cứng "không chặng nào >45'"** để khách ở trung tâm vẫn săn mây Cầu Đất được. Ngoại lệ chỉ áp dụng cho chặng khách sạn → điểm bình minh đầu ngày, có kèm cảnh báo. Nếu không đồng ý, có thể đặt lại giới hạn 45' trong `src/lib/planner`.
   - Cộng đồng (TikTok, báo đóng cửa, trend) **chỉ ghi nhận thật khi có Supabase**. Deploy Vercel mà không có Supabase thì các tính năng này trả về `stored:false`. Nên coi Supabase free là bắt buộc nếu muốn có tiêu chí 7 thật, hoặc ẩn form TikTok đi.
   - Phải đặt `COMMUNITY_HASH_SALT` riêng, vì salt mặc định nằm sẵn trong code.
2. **Kiểm chứng dữ liệu:** toàn bộ điểm đang mang cờ `needsVerification`. Ưu tiên kiểm 3 quán ăn tối phía Bắc dạng "khu vực", 4 nhóm `sameAs`, giờ mở cửa và khung `bestTime`. Cân nhắc gom chợ Đà Lạt và chợ đêm (cách nhau 86 m) thành một nhóm.
3. **Tài khoản và deploy:** tự tạo GitHub, Vercel, các key và Supabase nếu cần. Tôi không deploy hay đăng công khai gì.
4. **Thử trên điện thoại thật:** copy link, hộp xác nhận báo đóng cửa, link chỉ đường Google Maps.
5. **Trước khi quảng bá công khai:**
   - Vercel Hobby không cho dùng thương mại. Nếu định gắn affiliate hay quảng cáo thì phải chuyển sang gói Pro hoặc nền tảng khác.
   - Cần thêm trang chính sách quyền riêng tư (app băm IP, nhận link do người dùng gửi) và một kênh để yêu cầu gỡ nội dung.
6. **Self-host (không dùng Vercel):** phải đặt `TRUST_PROXY=1` sau reverse proxy. Nếu không, mọi người dùng chung một bộ đếm, báo đóng cửa và tín hiệu trend sẽ không được ghi (server in cảnh báo vào log, trang `/admin` hiện cảnh báo). Netlify, Fly.io, Cloudflare Pages không cần đặt.

## 6. Hạn chế đã biết
- Thời gian di chuyển là ước lượng theo bậc tốc độ, chưa đo bằng Google Directions.
- TikTok oEmbed hiện không trả tiêu đề video, nên người gửi tự gõ tên điểm (hint) và người duyệt xác nhận `placeId`. API oEmbed có thể bị TikTok ngừng.
- Khoảng 3% plan có cảnh báo "ít hoạt động" thật do dữ liệu còn mỏng ở một số khu.
- Mới có 1 thành phố đầy đủ (Đà Lạt).

## 7. Kết quả kiểm thử cuối
Xem `kiem_thu/TOAN_BO.md` và các file `kiem_thu/HOI_DONG_*.md`.
