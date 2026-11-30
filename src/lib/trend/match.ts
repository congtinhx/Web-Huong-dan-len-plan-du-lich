/**
 * Đoán placeId từ caption TikTok bằng khớp tên (không dấu, nguyên từ hoặc hashtag liền).
 * Chỉ là GỢI Ý cho người duyệt; không bao giờ tự công bố.
 */
import type { Place } from '@/lib/types';

/** "Hồ Xuân Hương!" → "ho xuan huong" */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Cụm mở đầu chung chung, bỏ đi để tạo alias phụ ("Khu du lịch Langbiang" → "langbiang"). */
const GENERIC_PREFIXES = ['khu du lich', 'quan an khu', 'quan an', 'nha hang', 'ca phe', 'tiem banh', 'tiem', 'khu'];

interface Alias {
  placeId: string;
  key: string; // dạng có dấu cách
  compact: string; // bỏ dấu cách (khớp hashtag)
  prio: number; // 2 = tên chính, 1 = alias phụ
}

function usable(key: string): boolean {
  const words = key.split(' ').filter(Boolean);
  if (words.length >= 2) return key.length >= 6;
  return key.length >= 7; // 1 từ: chỉ nhận tên riêng đủ dài (datanla, langbiang, lululola)
}

export function placeAliases(p: Place): Alias[] {
  const out = new Map<string, Alias>();
  const push = (raw: string, prio: number) => {
    const key = normalizeText(raw);
    if (!usable(key)) return;
    const prev = out.get(key);
    if (!prev || prev.prio < prio) out.set(key, { placeId: p.id, key, compact: key.replace(/ /g, ''), prio });
  };
  const base = p.name.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  push(p.name, 2);
  push(base, 2);
  for (const m of p.name.matchAll(/\(([^)]*)\)/g)) push(m[1], 1);
  const parts = base.split(/\s[–—-]\s/);
  if (parts.length > 1) for (const part of parts) push(part, 1);
  for (const cand of [base, ...parts]) {
    const n = normalizeText(cand);
    for (const g of GENERIC_PREFIXES) {
      if (n.startsWith(g + ' ')) {
        push(n.slice(g.length + 1), 1);
        break;
      }
    }
  }
  return [...out.values()];
}

/**
 * Trả placeId khớp tốt nhất (alias dài nhất, ưu tiên tên chính) hoặc undefined nếu không khớp / mơ hồ.
 */
export function guessPlaceId(title: string | undefined, places: readonly Place[]): string | undefined {
  if (!title) return undefined;
  const text = ` ${normalizeText(title)} `;
  const hashtags = new Set(
    [...title.matchAll(/#([^\s#]+)/g)].map((m) => normalizeText(m[1]).replace(/ /g, '')).filter(Boolean),
  );
  let best: { placeId: string; len: number; prio: number } | undefined;
  let tie = false;
  for (const p of places) {
    for (const a of placeAliases(p)) {
      const hit = text.includes(` ${a.key} `) || hashtags.has(a.compact);
      if (!hit) continue;
      const len = a.compact.length;
      if (!best || len > best.len || (len === best.len && a.prio > best.prio)) {
        best = { placeId: a.placeId, len, prio: a.prio };
        tie = false;
      } else if (len === best.len && a.prio === best.prio && a.placeId !== best.placeId) {
        tie = true;
      }
    }
  }
  return best && !tie ? best.placeId : undefined;
}
