/**
 * Đọc biến môi trường an toàn. Mọi biến đều tùy chọn:
 * chuỗi rỗng/khoảng trắng → undefined, app tự chạy chế độ dự phòng.
 * Lưu ý: chỉ NEXT_PUBLIC_* được dùng phía client; các key khác chỉ đọc ở server.
 */
function read(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-lite';

/** Biến public (an toàn dùng ở client). Phải truy cập trực tiếp process.env.NEXT_PUBLIC_* để Next inline. */
export function publicEnv() {
  return {
    googleMapsKey: read(process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY),
  };
}

/** Biến server-only. Không gọi hàm này trong Client Component. */
export function serverEnv() {
  const supabaseUrl = read(process.env.SUPABASE_URL);
  // SUPABASE_SERVICE_KEY theo hợp đồng; chấp nhận thêm tên chuẩn của Supabase SUPABASE_SERVICE_ROLE_KEY.
  const supabaseServiceKey = read(process.env.SUPABASE_SERVICE_KEY) ?? read(process.env.SUPABASE_SERVICE_ROLE_KEY);
  return {
    googlePlacesKey: read(process.env.GOOGLE_PLACES_KEY),
    geminiApiKey: read(process.env.GEMINI_API_KEY),
    geminiModel: read(process.env.GEMINI_MODEL) ?? DEFAULT_GEMINI_MODEL,
    supabase:
      supabaseUrl && supabaseServiceKey ? { url: supabaseUrl, serviceKey: supabaseServiceKey } : undefined,
  };
}

export const features = {
  googleMaps: () => !!publicEnv().googleMapsKey,
  places: () => !!serverEnv().googlePlacesKey,
  llm: () => !!serverEnv().geminiApiKey,
  supabase: () => !!serverEnv().supabase,
};
