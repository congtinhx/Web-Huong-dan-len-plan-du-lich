// Ánh xạ địa điểm → món minh họa (thuần). Dữ liệu viết tay: data/photo-dishes.json.

export const DISH_CATEGORIES = ['food', 'cafe', 'market'];

/** Ảnh món (kind 'dish') CHỈ cho food | cafe | market. */
export function dishAllowed(category) {
  return DISH_CATEGORIES.includes(category);
}

/**
 * Danh sách món (theo thứ tự ưu tiên) cho một địa điểm:
 * byPlace[id] → byTag[tag] (theo thứ tự tag) → byCategory[category]. Bỏ trùng.
 * Điểm không thuộc food/cafe/market → [] (không bao giờ dùng ảnh đồ ăn).
 * Mỗi phần tử: { key, caption, queries: string[], match: string[] }.
 */
export function resolveDishes(place, map) {
  if (!place || !dishAllowed(place.category) || !map?.dishes) return [];
  const keys = [
    ...(map.byPlace?.[place.id] ?? []),
    ...(place.tags ?? []).flatMap(t => map.byTag?.[t] ?? []),
    ...(map.byCategory?.[place.category] ?? []),
  ];
  const out = [];
  const seen = new Set();
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const d = map.dishes[key];
    if (!d || !d.caption) continue;
    const queries = (d.queries?.length ? d.queries : [d.caption]).filter(Boolean);
    const match = (d.match?.length ? d.match : queries).filter(Boolean);
    out.push({ key, caption: d.caption, queries, match });
  }
  return out;
}

/** Kiểm tra bảng ánh xạ: mọi key được tham chiếu phải tồn tại trong dishes. Trả danh sách lỗi. */
export function validateDishMap(map) {
  const errs = [];
  if (!map?.dishes) return ['thiếu "dishes"'];
  for (const [k, d] of Object.entries(map.dishes)) if (!d?.caption) errs.push(`món "${k}" thiếu caption`);
  for (const sec of ['byPlace', 'byTag', 'byCategory']) {
    for (const [k, list] of Object.entries(map[sec] ?? {})) {
      if (!Array.isArray(list)) { errs.push(`${sec}.${k} phải là mảng`); continue; }
      for (const key of list) if (!map.dishes[key]) errs.push(`${sec}.${k} → món không tồn tại "${key}"`);
    }
  }
  return errs;
}
