// Xử lý chuỗi thuần cho script ảnh: bỏ dấu, tách từ, bỏ thẻ HTML (không I/O).

/** Bỏ dấu tiếng Việt, chữ thường, mọi ký tự không phải chữ/số → khoảng trắng. "Đà Lạt" → "da lat". */
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Chuẩn hóa + gộp "da lat" → "dalat", "lang biang" → "langbiang" để so khớp ổn định. */
export function normalizeForMatch(s) {
  return ` ${normalize(s)} `
    .replace(/ da lat /g, ' dalat ')
    .replace(/ lang biang /g, ' langbiang ')
    .replace(/ +/g, ' ');
}

/** Bỏ dấu nhưng giữ hoa/thường và dấu câu cơ bản (dùng cho truy vấn không dấu). */
export function asciiFold(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith('#')) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return ENTITIES[k] ?? m;
  });
}

/** Bỏ thẻ HTML (kể cả <script>/<style>), giải mã entity, gộp khoảng trắng. */
export function stripHtml(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** href đầu tiên trong chuỗi HTML, chuẩn hóa về https (bỏ link nội bộ tương đối không có host). */
export function firstHref(html) {
  const m = String(html ?? '').match(/href\s*=\s*["']([^"']+)["']/i);
  if (!m) return undefined;
  let u = decodeEntities(m[1]).trim();
  if (u.startsWith('//')) u = `https:${u}`;
  else if (u.startsWith('/wiki/')) u = `https://commons.wikimedia.org${u}`;
  else if (u.startsWith('http://')) u = `https://${u.slice(7)}`;
  return /^https:\/\/[^\s]+$/.test(u) ? u : undefined;
}

/** Cụm từ có xuất hiện (các từ liền nhau, nguyên từ, không phân biệt dấu) trong văn bản đã normalizeForMatch? */
export function containsPhrase(normText, phrase) {
  const p = normalizeForMatch(phrase).trim();
  if (!p) return false;
  return normText.includes(` ${p} `);
}

/** Tên file Commons không có tiền tố "File:" và đuôi. */
export function fileBaseName(title) {
  return String(title ?? '').replace(/^File:/i, '').replace(/\.[a-z0-9]{2,5}$/i, '');
}
