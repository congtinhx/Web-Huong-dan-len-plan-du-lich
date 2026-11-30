const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';

/** Id ngẫu nhiên url-safe (64 ký tự → 6 bit/ký tự; 10 ký tự ≈ 60 bit). Dùng Web Crypto. */
export function nanoid(size = 10): string {
  const bytes = new Uint8Array(size);
  globalThis.crypto.getRandomValues(bytes);
  let id = '';
  for (let i = 0; i < size; i++) id += ALPHABET[bytes[i] & 63];
  return id;
}
