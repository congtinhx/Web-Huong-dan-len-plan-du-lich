// Nén ảnh: resize rộng 640, webp q≈70, giảm quality đến khi ≤ maxBytes.
import sharp from 'sharp';

export const OUT_WIDTH = 640;
export const MAX_BYTES = 200 * 1024;

export async function encodeWebp(input, { width = OUT_WIDTH, quality = 70, minQuality = 30, maxBytes = MAX_BYTES } = {}) {
  for (let q = quality; ; q -= 10) {
    const { data, info } = await sharp(input, { failOn: 'none' })
      .rotate() // theo EXIF
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: Math.max(q, minQuality), effort: 5 })
      .toBuffer({ resolveWithObject: true });
    if (data.length <= maxBytes || q <= minQuality) {
      if (data.length > maxBytes) throw new Error(`Không nén được xuống ${maxBytes} byte (còn ${data.length})`);
      return { data, width: info.width, height: info.height, quality: Math.max(q, minQuality) };
    }
  }
}
