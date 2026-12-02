# Tính năng ảnh địa điểm — Hướng dẫn

## Sản phẩm gồm gì (trong D:\du-an-app\trip-planner)
- `public/places/<id>.webp`: 99 ảnh (tổng 4,1 MB, mỗi ảnh ≤136 KB) lấy từ Wikimedia Commons, giấy phép CC0/PD/CC BY/CC BY-SA.
- `data/place-photos.json`: nguồn, tác giả, giấy phép, loại ảnh (đúng địa điểm hay minh họa) cho từng điểm.
- Giao diện: ảnh nhỏ thay ô emoji trong thẻ lịch trình và popup bản đồ; mở thẻ thì có ảnh lớn, nhãn "Ảnh minh họa món"/"Ảnh minh họa", dòng ghi tác giả + giấy phép. Không có ảnh → giữ ô emoji cũ.
- `npm run photos:fetch`: script tải ảnh (Commons → Pexels → Unsplash), chạy lại không tải trùng.
- `/api/place-photo/[id]`: lấy ảnh Google Places lúc hiển thị (chỉ khi bật), không lưu ảnh Google.
- `/api/photo-download`: báo lượt dùng ảnh cho Unsplash (bắt buộc theo điều khoản Unsplash).

## Kết quả
33 ảnh đúng địa điểm, 52 ảnh món minh họa (chỉ quán ăn/cafe/chợ), 14 ảnh khu vực minh họa, 10 điểm chưa có ảnh.
Kiểm thử toàn bộ đạt 7/7 tiêu chí (kiem_thu/A6_toan_bo.md).

## Bạn tự làm (tùy chọn)
1. **Thêm ảnh cho 10 điểm còn thiếu bằng Pexels (miễn phí):** tạo key tại pexels.com/api → thêm `PEXELS_API_KEY=...` vào `.env.local` → `npm run photos:fetch`.
2. **Unsplash:** tạo app ở unsplash.com/developers → `UNSPLASH_ACCESS_KEY=...` → `npm run photos:fetch -- --source unsplash`. Ảnh Unsplash được nhúng từ link Unsplash, không lưu về máy.
3. **Google Places Photos (ảnh đúng từng quán, tốn phí ~$7/1.000 lượt sau 1.000 lượt miễn phí/tháng):** cần `GOOGLE_PLACES_KEY` + `PLACE_PHOTOS_GOOGLE=1` và mỗi điểm phải có `googlePlaceId` trong `data/places/da-lat.json` (chạy `npm run refresh:status -- --mode match` để khớp). Trần mặc định 200 lượt/ngày (`PLACE_PHOTOS_DAILY_CAP`). Nhớ đặt budget alert trên Google Cloud.
4. **Đổi ảnh không ưng:**
   - Ảnh của bạn: bỏ `data/photo-overrides/<id>.jpg` + `<id>.json` (xem README trong thư mục đó).
   - Ghim ảnh Commons khác hoặc cấm ảnh: sửa `data/photo-pins.json`, rồi `npm run photos:fetch -- --only <id> --force`.
   - Gợi ý nên thay (ảnh ít đặc trưng): cap-treo-robin, ho-tuyen-lam, cafe-ven-ho-tuyen-lam, cho-da-lat, view-dem-deo-prenn, kem-bo-thanh-thao, 2 ảnh lẩu.
5. Đặt `PHOTO_FETCH_CONTACT` (vd link repo) để Wikimedia biết liên hệ ai khi bạn chạy script.
