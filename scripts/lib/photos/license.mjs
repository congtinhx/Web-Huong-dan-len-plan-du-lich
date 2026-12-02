// Lọc giấy phép (thuần). Whitelist: PD, CC0, CC BY x.y, CC BY-SA x.y (+ hậu tố khu vực), Pexels/Unsplash License.
// Loại: NC, ND, GFDL (kể cả GFDL đơn lẻ), Fair use, mọi thứ không nhận ra.

/**
 * Chuẩn hóa LicenseShortName của Commons về dạng hợp đồng dữ liệu:
 * "CC-BY-SA-4.0" → "CC BY-SA 4.0", "cc by 2.0" → "CC BY 2.0", "Public Domain" → "Public domain", "CC0 1.0" giữ.
 * Trả null nếu không nhận ra.
 */
export function normalizeLicense(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (/^(public domain|pd)$/i.test(s)) return 'Public domain';
  if (/^PD-[\w-]+$/i.test(s)) return s.replace(/^pd/i, 'PD');
  if (/^cc[- ]?0( 1\.0)?$/i.test(s) || /^cc[- ]zero$/i.test(s)) return s.includes('1.0') ? 'CC0 1.0' : 'CC0';
  const m = s.match(/^cc[- ]by(?:[- ](sa|nc|nd|nc[- ]sa|nc[- ]nd))?[- ](\d\.\d)(?:[- ]([a-z]{2,5}))?$/i);
  if (m) {
    const variant = m[1] ? `-${m[1].toUpperCase().replace(' ', '-')}` : '';
    const port = m[3] ? ` ${m[3]}` : '';
    return `CC BY${variant} ${m[2]}${port}`;
  }
  if (/^(pexels|unsplash) license$/i.test(s)) return s[0].toUpperCase() + s.slice(1).toLowerCase().replace(/ license$/, ' License');
  return s;
}

/** Giấy phép (đã chuẩn hóa hoặc thô) có cho dùng thương mại + chỉnh sửa không. */
export function isAllowedLicense(license) {
  const l = normalizeLicense(license);
  if (!l) return false;
  if (/\b(NC|ND)\b/i.test(l) || /non-?commercial|no-?deriv|gfdl|fair use/i.test(l)) return false;
  return (
    /^PD(-[\w-]+)?$/i.test(l) ||
    /^Public domain$/.test(l) ||
    /^CC0( 1\.0)?$/.test(l) ||
    /^CC BY(-SA)? \d\.\d( [A-Za-z]{2,5})?$/.test(l) ||
    /^(Pexels|Unsplash) License$/.test(l)
  );
}

/** Link giấy phép mặc định khi Commons không trả LicenseUrl (PD thường thiếu). */
export function defaultLicenseUrl(license) {
  const l = normalizeLicense(license) || '';
  const m = l.match(/^CC BY(-SA)? (\d\.\d)$/);
  if (m) return `https://creativecommons.org/licenses/by${m[1] ? '-sa' : ''}/${m[2]}/`;
  if (/^CC0/.test(l)) return 'https://creativecommons.org/publicdomain/zero/1.0/';
  if (l === 'Pexels License') return 'https://www.pexels.com/license/';
  if (l === 'Unsplash License') return 'https://unsplash.com/license';
  return undefined;
}
