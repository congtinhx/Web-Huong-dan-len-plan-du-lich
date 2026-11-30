/** Tiện ích xử lý chuỗi tiếng Việt dùng chung cho parser và hậu kiểm. */

/** Chữ thường, NFC, gộp khoảng trắng. Giữ dấu. */
export function lowerVi(s: string): string {
  return s.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Bỏ dấu tiếng Việt (đ → d), chữ thường. */
export function plainVi(s: string): string {
  return lowerVi(s)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .normalize('NFC');
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tìm cụm từ như một "từ" độc lập (không dính chữ/số hai bên), hỗ trợ ký tự có dấu.
 * Dùng RegExp động để không phụ thuộc target ES của TS.
 */
export function hasPhrase(text: string, phrase: string): boolean {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(phrase)}(?![\\p{L}\\p{N}])`, 'u');
  return re.test(text);
}
