import { getCity, travelMinutes, type CityConfig, type LatLng } from '@/lib/geo';
import type { Place, Plan } from '@/lib/types';
import { normalizeKey } from './score';
import {
  DAY_START,
  MAX_ACTIVITIES_PER_DAY,
  MAX_LEG_MIN,
  MEAL_WINDOWS,
  SUNRISE_MAX_LEG_MIN,
  dayFrame,
  fitsBestTime,
  isValidDate,
  isWithinOpening,
  toMin,
  weekdayOf,
} from './time';

const DEFAULT_SPEED = { speedKmh: 22, detourFactor: 1.4 };

/**
 * Chuẩn hoá mã thành phố: nếu không khớp trực tiếp (vd "Đà Lạt", "da lat") thì thử dạng kebab không dấu.
 */
export function resolveCityId(city: string, places: Place[]): string {
  const raw = typeof city === 'string' ? city : '';
  if (getCity(raw) || places.some((p) => p.city === raw)) return raw;
  const k = normalizeKey(raw);
  if (getCity(k) || places.some((p) => p.city === k)) return k;
  return raw;
}

export function cityConfigFor(cityId: string, places: Place[]): CityConfig {
  const c = getCity(cityId);
  if (c) return c;
  const own = places.filter((p) => p.city === cityId);
  const center: LatLng = own.length
    ? {
        lat: own.reduce((a, p) => a + p.lat, 0) / own.length,
        lng: own.reduce((a, p) => a + p.lng, 0) / own.length,
      }
    : { lat: 0, lng: 0 };
  return { id: cityId, name: cityId, center, ...DEFAULT_SPEED };
}

/**
 * Kiểm tra cứng một Plan. Trả danh sách lỗi (rỗng = hợp lệ):
 * chặng ≤45' (kể cả từ khách sạn tới mục đầu và từ mục cuối về khách sạn), ≤7 hoạt động/ngày,
 * đủ đúng các bữa của ngày (mặc định sáng/trưa/tối; ngày đến/về theo arriveTime/departTime chỉ gồm bữa còn
 * trong khung), bữa bắt đầu trong khung giờ, mọi mục nằm trong giờ mở cửa và đúng khung bestTime,
 * không trùng placeId trong chuyến, start<end, các mục theo thứ tự thời gian và đủ thời gian di chuyển,
 * ngày trong 07:00–22:30 (điểm bình minh được từ 04:30; ngày đến từ arriveTime; ngày về phải về khách sạn
 * trước departTime), lockedIds có mặt, excludedIds vắng mặt, không có 2 điểm cùng nhóm sameAs.
 * Ngoại lệ có giới hạn: chặng khách sạn → điểm bình minh là mục ĐẦU ngày được tới SUNRISE_MAX_LEG_MIN (55').
 */
export function validatePlan(plan: Plan, places: Place[]): string[] {
  const errors: string[] = [];
  const byId = new Map(places.map((p) => [p.id, p]));
  // nhóm "cùng địa điểm" (sameAs): 2 id cùng nhóm cũng tính là trùng
  const group = sameAsGroups(places);
  const seenGroup = new Map<string, { id: string; day: number }>();
  const req = plan.request;
  const cityId = resolveCityId(req.city, places);
  const city = cityConfigFor(cityId, places);
  const hotel: LatLng = req.hotel ?? city.center;
  const seen = new Map<string, number>();

  if (plan.days.length !== req.days) {
    errors.push(`Số ngày ${plan.days.length} khác yêu cầu ${req.days}`);
  }

  for (const day of plan.days) {
    const tag = `Ngày ${day.day}`;
    const weekday = isValidDate(day.date) ? weekdayOf(day.date) : null;
    if (weekday === null) errors.push(`${tag}: thiếu/sai date, không kiểm được giờ mở cửa`);

    const frame = dayFrame(req, day.day - 1, plan.days.length);
    const first = day.items[0] ? byId.get(day.items[0].placeId) : undefined;
    // giờ sớm nhất được bắt đầu: điểm bình minh từ 04:30; ngày đến (arriveTime) từ giờ đến; còn lại 07:00
    const arrivalDay = day.day === 1 && frame.earlyStart === null;
    let prevEnd =
      first?.bestTime === 'sunrise' && frame.earlyStart !== null
        ? frame.earlyStart
        : arrivalDay
          ? frame.start
          : Math.min(frame.start, DAY_START);
    let prevPt: LatLng = hotel;
    let acts = 0;
    const meals: string[] = [];
    let travelSum = 0;

    day.items.forEach((it, i) => {
      const where = `${tag} mục ${i + 1} (${it.placeId})`;
      const p = byId.get(it.placeId);
      const s = toMin(it.start);
      const e = toMin(it.end);
      if (Number.isNaN(s) || Number.isNaN(e)) {
        errors.push(`${where}: giờ sai định dạng`);
        return;
      }
      if (!(s < e)) errors.push(`${where}: start ${it.start} không nhỏ hơn end ${it.end}`);
      if (s < prevEnd) errors.push(`${where}: bắt đầu ${it.start} trước khi mục trước kết thúc / trước giờ bắt đầu ngày`);
      if (e > frame.end) errors.push(`${where}: kết thúc ${it.end} sau giới hạn ngày`);
      const legLimit = i === 0 && !it.meal && p?.bestTime === 'sunrise' ? SUNRISE_MAX_LEG_MIN : MAX_LEG_MIN;
      if (it.travelMinFromPrev > legLimit) errors.push(`${where}: chặng ${it.travelMinFromPrev}' > ${legLimit}'`);
      travelSum += it.travelMinFromPrev;

      const prev = seen.get(it.placeId);
      if (prev !== undefined) errors.push(`${where}: trùng địa điểm (đã có ở ngày ${prev})`);
      else {
        seen.set(it.placeId, day.day);
        const g = group.get(it.placeId) ?? it.placeId;
        const mate = seenGroup.get(g);
        if (mate && mate.id !== it.placeId) {
          errors.push(`${where}: trùng địa điểm thực tế với ${mate.id} (sameAs, ngày ${mate.day})`);
        } else seenGroup.set(g, { id: it.placeId, day: day.day });
      }

      if (!p) {
        errors.push(`${where}: placeId không tồn tại`);
        return;
      }
      if (p.city !== cityId) errors.push(`${where}: sai thành phố`);
      if (p.businessStatus === 'CLOSED_PERMANENTLY' || p.businessStatus === 'CLOSED_TEMPORARILY') {
        errors.push(`${where}: địa điểm đang đóng cửa`);
      }
      const realTravel = travelMinutes(prevPt, p, city);
      if (realTravel > legLimit) errors.push(`${where}: chặng thực tế ${realTravel}' > ${legLimit}'`);
      if (it.travelMinFromPrev < realTravel) {
        errors.push(`${where}: travelMinFromPrev ${it.travelMinFromPrev}' < ước tính ${realTravel}'`);
      }
      if (s < prevEnd + realTravel) errors.push(`${where}: không đủ thời gian di chuyển từ mục trước`);
      if (weekday !== null && !isWithinOpening(p, weekday, s, e)) {
        errors.push(`${where}: ${it.start}–${it.end} ngoài giờ mở cửa`);
      }
      if (!it.meal && !fitsBestTime(p, s, e)) errors.push(`${where}: ${it.start} ngoài khung giờ đẹp (${p.bestTime})`);

      if (it.meal) {
        meals.push(it.meal);
        const [ws, we] = MEAL_WINDOWS[it.meal];
        if (s < ws || s > we) errors.push(`${where}: bữa ${it.meal} lúc ${it.start} ngoài khung giờ`);
        if (p.meals && !p.meals.includes(it.meal)) errors.push(`${where}: quán không phục vụ bữa ${it.meal}`);
      } else {
        acts++;
      }
      prevEnd = Math.max(prevEnd, e);
      prevPt = p;
    });

    if (acts > MAX_ACTIVITIES_PER_DAY) errors.push(`${tag}: ${acts} hoạt động > ${MAX_ACTIVITIES_PER_DAY}`);
    if (meals.join(',') !== frame.meals.join(',')) {
      errors.push(`${tag}: bữa ăn phải đúng [${frame.meals.join(', ')}] theo thứ tự, đang có [${meals.join(', ')}]`);
    }
    if (day.items.length > 0) {
      const back = travelMinutes(prevPt, hotel, city);
      if (back > MAX_LEG_MIN) errors.push(`${tag}: chặng về khách sạn ${back}' > ${MAX_LEG_MIN}'`);
      if (frame.returnBy !== undefined && prevEnd + back > frame.returnBy) {
        errors.push(`${tag}: không kịp về khách sạn trước giờ về ${req.departTime}`);
      }
      if (day.totalTravelMin < travelSum) errors.push(`${tag}: totalTravelMin nhỏ hơn tổng các chặng`);
    }
  }

  for (const id of req.excludedIds ?? []) {
    if (seen.has(id)) errors.push(`Điểm bị loại ${id} vẫn xuất hiện`);
  }
  const excluded = new Set(req.excludedIds ?? []);
  for (const id of req.lockedIds ?? []) {
    const p = byId.get(id);
    // chỉ bắt buộc với điểm ghim hợp lệ (tồn tại, đúng thành phố, đang hoạt động, không bị loại)
    if (!p || p.city !== cityId || excluded.has(id)) continue;
    if (p.businessStatus === 'CLOSED_PERMANENTLY' || p.businessStatus === 'CLOSED_TEMPORARILY') continue;
    if (seen.has(id)) continue;
    // điểm ghim trùng nhóm sameAs với điểm ghim khác đã có trong plan → chấp nhận (planner chỉ xếp 1)
    const mate = seenGroup.get(group.get(id) ?? id);
    if (mate && (req.lockedIds ?? []).includes(mate.id)) continue;
    errors.push(`Điểm đã ghim ${id} không có trong plan`);
  }
  return errors;
}

/** Nhóm sameAs (đối xứng, bắc cầu): id → id đại diện nhỏ nhất theo thứ tự chuỗi. */
export function sameAsGroups(places: Pick<Place, 'id' | 'sameAs'>[]): Map<string, string> {
  const parent = new Map<string, string>();
  for (const p of places) parent.set(p.id, p.id);
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const p of places)
    for (const q of p.sameAs ?? []) {
      if (!parent.has(q)) continue;
      const a = find(p.id);
      const b = find(q);
      if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
    }
  const out = new Map<string, string>();
  for (const p of places) out.set(p.id, find(p.id));
  return out;
}
