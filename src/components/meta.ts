import type { Category, MealSlot, TripRequest } from '@/lib/types';

/** Màu + nhãn theo danh mục (class Tailwind viết đầy đủ để không bị purge). */
export const CATEGORY: Record<Category, { label: string; emoji: string; card: string; chip: string; dot: string }> = {
  food: { label: 'Ăn uống', emoji: '🍜', card: 'bg-rose-50 border-rose-300', chip: 'bg-rose-200 text-rose-900', dot: '#e11d48' },
  cafe: { label: 'Cà phê', emoji: '☕', card: 'bg-teal-50 border-teal-300', chip: 'bg-teal-200 text-teal-900', dot: '#0d9488' },
  sight: { label: 'Tham quan', emoji: '📍', card: 'bg-sky-50 border-sky-300', chip: 'bg-sky-200 text-sky-900', dot: '#0284c7' },
  nature: { label: 'Thiên nhiên', emoji: '🌲', card: 'bg-lime-50 border-lime-400', chip: 'bg-lime-200 text-lime-900', dot: '#4d7c0f' },
  market: { label: 'Chợ', emoji: '🛍️', card: 'bg-amber-50 border-amber-300', chip: 'bg-amber-200 text-amber-900', dot: '#d97706' },
  nightlife: { label: 'Về đêm', emoji: '🌙', card: 'bg-violet-50 border-violet-300', chip: 'bg-violet-200 text-violet-900', dot: '#7c3aed' },
  shopping: { label: 'Mua sắm', emoji: '🛒', card: 'bg-orange-50 border-orange-300', chip: 'bg-orange-200 text-orange-900', dot: '#ea580c' },
  activity: { label: 'Hoạt động', emoji: '🎢', card: 'bg-fuchsia-50 border-fuchsia-300', chip: 'bg-fuchsia-200 text-fuchsia-900', dot: '#c026d3' },
};

/** Tông pastel cho giao diện workspace (badge + thumbnail). */
export const CATEGORY_TONE: Record<Category, { badge: string; thumb: string }> = {
  food: { badge: 'bg-orange-100 text-orange-700', thumb: 'bg-gradient-to-br from-orange-50 to-orange-100' },
  cafe: { badge: 'bg-amber-100 text-amber-800', thumb: 'bg-gradient-to-br from-amber-50 to-amber-100' },
  sight: { badge: 'bg-emerald-100 text-emerald-700', thumb: 'bg-gradient-to-br from-emerald-50 to-emerald-100' },
  nature: { badge: 'bg-green-100 text-green-700', thumb: 'bg-gradient-to-br from-green-50 to-lime-100' },
  market: { badge: 'bg-yellow-100 text-yellow-800', thumb: 'bg-gradient-to-br from-yellow-50 to-yellow-100' },
  nightlife: { badge: 'bg-violet-100 text-violet-700', thumb: 'bg-gradient-to-br from-violet-50 to-violet-100' },
  shopping: { badge: 'bg-pink-100 text-pink-700', thumb: 'bg-gradient-to-br from-pink-50 to-pink-100' },
  activity: { badge: 'bg-teal-100 text-teal-700', thumb: 'bg-gradient-to-br from-teal-50 to-teal-100' },
};

export const MEAL_LABEL: Record<MealSlot, string> = { breakfast: 'Bữa sáng', lunch: 'Bữa trưa', dinner: 'Bữa tối' };

/** Tag sở thích (khớp INTEREST_RULES của parser và tag dữ liệu). */
export const INTERESTS: { id: string; label: string; emoji: string; color: string }[] = [
  { id: 'song-ao', label: 'Sống ảo', emoji: '📸', color: 'peer-checked:bg-pink-500' },
  { id: 'check-in', label: 'Check-in hot', emoji: '🔥', color: 'peer-checked:bg-orange-500' },
  { id: 'chill', label: 'Cà phê chill', emoji: '☕', color: 'peer-checked:bg-teal-500' },
  { id: 'thien-nhien', label: 'Thiên nhiên', emoji: '🌲', color: 'peer-checked:bg-lime-600' },
  { id: 'san-may', label: 'Săn mây', emoji: '☁️', color: 'peer-checked:bg-sky-500' },
  { id: 'an-vat', label: 'Ăn vặt', emoji: '🍢', color: 'peer-checked:bg-rose-500' },
  { id: 'dac-san', label: 'Đặc sản', emoji: '🍲', color: 'peer-checked:bg-red-500' },
  { id: 'dem', label: 'Về đêm', emoji: '🌙', color: 'peer-checked:bg-violet-600' },
  { id: 'lang-man', label: 'Lãng mạn', emoji: '💕', color: 'peer-checked:bg-fuchsia-500' },
  { id: 'gia-dinh', label: 'Gia đình', emoji: '👨‍👩‍👧', color: 'peer-checked:bg-amber-500' },
  { id: 'hoa', label: 'Hoa', emoji: '🌸', color: 'peer-checked:bg-pink-400' },
  { id: 'mao-hiem', label: 'Mạo hiểm', emoji: '🧗', color: 'peer-checked:bg-emerald-600' },
  { id: 'lich-su', label: 'Lịch sử', emoji: '🏛️', color: 'peer-checked:bg-stone-500' },
  { id: 'kien-truc', label: 'Kiến trúc', emoji: '🏰', color: 'peer-checked:bg-indigo-500' },
  { id: 'tam-linh', label: 'Tâm linh', emoji: '🛕', color: 'peer-checked:bg-yellow-600' },
  { id: 'chay', label: 'Ăn chay', emoji: '🥗', color: 'peer-checked:bg-green-600' },
];

export const PACES: { id: NonNullable<TripRequest['pace']>; label: string; hint: string; emoji: string }[] = [
  { id: 'relaxed', label: 'Thong thả', hint: 'ít điểm, ngủ nướng', emoji: '🐢' },
  { id: 'normal', label: 'Vừa vừa', hint: 'cân bằng', emoji: '🚶' },
  { id: 'packed', label: 'Max ga', hint: 'đi nhiều nhất', emoji: '🚀' },
];

export const BUDGETS: { id: TripRequest['budget']; label: string; hint: string; emoji: string }[] = [
  { id: 'low', label: 'Tiết kiệm', hint: '<50k/món', emoji: '🪙' },
  { id: 'mid', label: 'Vừa túi', hint: '50–150k', emoji: '💵' },
  { id: 'high', label: 'Thoải mái', hint: '>150k', emoji: '💎' },
];

/** Khu khách sạn ở Đà Lạt → toạ độ trung bình các điểm trong khu (tính từ data/places/da-lat.json). */
export const HOTEL_AREAS: { id: string; label: string; lat: number; lng: number }[] = [
  { id: 'trung-tam', label: 'Trung tâm (chợ Đà Lạt, hồ Xuân Hương)', lat: 11.9419, lng: 108.4387 },
  { id: 'phia-bac', label: 'Phía Bắc (ĐH Đà Lạt, Mai Anh Đào)', lat: 11.9645, lng: 108.4556 },
  { id: 'trai-mat', label: 'Trại Mát (phía Đông)', lat: 11.9437, lng: 108.5012 },
  { id: 'tuyen-lam', label: 'Hồ Tuyền Lâm', lat: 11.9006, lng: 108.4439 },
  { id: 'phia-tay', label: 'Phía Tây', lat: 11.9369, lng: 108.4075 },
  { id: 'langbiang', label: 'Lạc Dương – Langbiang', lat: 12.0249, lng: 108.4148 },
];

export const AREA_LABEL: Record<string, string> = {
  'trung-tam': 'Trung tâm',
  'trai-mat': 'Trại Mát',
  'phia-bac': 'Phía Bắc',
  'tuyen-lam': 'Tuyền Lâm',
  langbiang: 'Langbiang',
  'phia-tay': 'Phía Tây',
  'cau-dat': 'Cầu Đất',
};

export const CITY_LABEL: Record<string, string> = { 'da-lat': 'Đà Lạt', 'da-nang': 'Đà Nẵng', 'phu-quoc': 'Phú Quốc' };

/** Chia ngày theo màu header để nhìn "nhiều màu". */
export const DAY_GRADIENTS = [
  'from-pink-500 to-orange-400',
  'from-violet-600 to-sky-500',
  'from-teal-500 to-lime-500',
  'from-amber-500 to-rose-500',
  'from-sky-500 to-fuchsia-500',
];

export const PRICE_LABEL = ['Miễn phí', '< 50k', '50–150k', '> 150k'];
