import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Plan } from '@/lib/types';
import { nanoid } from './nanoid';
import { isValidPlanId, type PlanStore } from './types';

export const DEFAULT_PLANS_DIR = path.join(process.cwd(), 'data', 'runtime', 'plans');

/** Mã lỗi FS cho biết ổ không ghi được (read-only / không có quyền) → caller nên dùng link mã hoá. */
export const READONLY_FS_CODES = new Set(['EROFS', 'EACCES', 'EPERM', 'ENOSPC']);

export function isReadOnlyFsError(e: unknown): boolean {
  return READONLY_FS_CODES.has((e as NodeJS.ErrnoException)?.code ?? '');
}

/**
 * Lưu plan thành file JSON `<dir>/<id>.json` (chỉ dùng ở dev/local hoặc server có ổ bền).
 * Vercel/serverless: ổ read-only hoặc /tmp tạm thời không chia sẻ giữa instance → KHÔNG dùng (xem getStore).
 */
export class FileStore implements PlanStore {
  private readonly dir: string;

  /** dir mặc định: env PLAN_STORE_DIR hoặc data/runtime/plans. */
  constructor(dir?: string) {
    this.dir = path.resolve(dir ?? (process.env.PLAN_STORE_DIR?.trim() || DEFAULT_PLANS_DIR));
  }

  async save(plan: Plan): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = nanoid();
      const data = JSON.stringify({ ...plan, id });
      try {
        // flag 'wx': lỗi nếu file đã tồn tại → không ghi đè khi trùng id.
        await fs.writeFile(this.file(id), data, { encoding: 'utf8', flag: 'wx' });
        return id;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new Error('Không tạo được id mới cho plan.');
  }

  async get(id: string): Promise<Plan | null> {
    if (!isValidPlanId(id)) return null;
    let raw: string;
    try {
      raw = await fs.readFile(this.file(id), 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null;
      throw e;
    }
    const plan = JSON.parse(raw) as Plan;
    return plan && typeof plan === 'object' && Array.isArray(plan.days) ? plan : null;
  }

  private file(id: string): string {
    if (!isValidPlanId(id)) throw new Error('Id plan không hợp lệ.');
    const f = path.resolve(this.dir, `${id}.json`);
    // Phòng thủ thêm: file phải nằm ngay trong dir.
    if (path.dirname(f) !== this.dir) throw new Error('Id plan không hợp lệ.');
    return f;
  }
}
