# Ảnh thay thế thủ công (override)

Đặt ảnh tự chọn cho một địa điểm. Override có **ưu tiên cao nhất**, đè mọi nguồn tự động (Commons, Pexels, Unsplash).

## Cách thêm

1. Đặt file ảnh tên theo id địa điểm: `data/photo-overrides/<placeId>.jpg` (hoặc `.png`, `.webp`).
   Ví dụ: `data/photo-overrides/dl-cafe-tung.jpg`.
2. Tạo file metadata cùng tên: `data/photo-overrides/<placeId>.json`:

```json
{
  "author": "Nguyễn Văn A",
  "authorUrl": "https://example.com/nguyenvana",
  "license": "CC BY 4.0",
  "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
  "sourceUrl": "https://example.com/anh-goc",
  "kind": "place",
  "real": true,
  "caption": "Mặt tiền quán"
}
```

- Bắt buộc: `author`, `license`, `sourceUrl` (https).
- `license` phải thuộc danh sách cho phép: `Public domain`, `CC0`, `CC BY x.y`, `CC BY-SA x.y`, `Pexels License`.
  Ảnh tự chụp: ghi tên mình và `CC BY 4.0` (hoặc `CC0`), `sourceUrl` trỏ tới trang repo/album.
- `kind`: `place` (mặc định) hoặc `dish` (chỉ cho quán ăn/cafe/chợ). `real` mặc định `true` với `place`.
3. Chạy `npm run photos:fetch -- --only <placeId>`.
   Script resize về rộng 640 px, nén webp ≤ 200 KB, ghi `public/places/<placeId>.webp` và bản ghi `source: "override"` vào `data/place-photos.json`.

## Gỡ override

Xóa cả 2 file rồi chạy lại `npm run photos:fetch -- --only <placeId>`; script sẽ tìm lại ảnh tự động.

## Liên quan

- `data/photo-pins.json`: ghim một file Commons cụ thể cho điểm, loại file sai, hoặc `null` để cấm ảnh.
- `data/photo-dishes.json`: ánh xạ quán → món minh họa.
- `data/photo-queries.json`: từ khóa tìm ảnh địa điểm.
