import { serverEnv } from '@/lib/env';

/**
 * Gọi Gemini generateContent bằng fetch (không SDK). Chỉ dùng ở server.
 * Mọi lỗi (không key, timeout, HTTP lỗi, JSON hỏng) → trả null để caller dùng fallback.
 */

export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
export const GEMINI_TIMEOUT_MS = 8000;

export interface GeminiJsonOptions {
  /** Chỉ dẫn hệ thống (systemInstruction). */
  system?: string;
  /** Nội dung người dùng. */
  prompt: string;
  /** JSON Schema chuẩn cho responseJsonSchema. */
  schema: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  /** Mặc định 8000ms. */
  timeoutMs?: number;
}

interface GenerateContentResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
}

// ------------------------------------------------------------ trần gọi LLM theo giờ

const DEFAULT_HOURLY_CAP = 300;
const llmCalls: number[] = [];

/** Số lần gọi Gemini tối đa mỗi giờ / instance (env GEMINI_HOURLY_CAP, mặc định 300; 0 = tắt hẳn LLM). */
export function hourlyCap(): number {
  const n = Number(process.env.GEMINI_HOURLY_CAP?.trim());
  return process.env.GEMINI_HOURLY_CAP?.trim() && Number.isInteger(n) && n >= 0 ? n : DEFAULT_HOURLY_CAP;
}

/** Xin 1 lượt gọi LLM; false = đã chạm trần trong 60 phút gần nhất. */
export function takeLlmBudget(now = Date.now()): boolean {
  while (llmCalls.length && now - llmCalls[0] >= 3600_000) llmCalls.shift();
  if (llmCalls.length >= hourlyCap()) return false;
  llmCalls.push(now);
  return true;
}

/** Cho test. */
export function resetLlmBudget(): void {
  llmCalls.length = 0;
}

/**
 * Gọi Gemini với responseMimeType=application/json + responseJsonSchema.
 * Trả về object đã JSON.parse (chưa validate — caller phải tự validate), hoặc null.
 */
export async function callGeminiJson(opts: GeminiJsonOptions): Promise<unknown | null> {
  const { geminiApiKey, geminiModel } = serverEnv();
  if (!geminiApiKey) return null;
  if (!takeLlmBudget()) return null; // chạm trần giờ này → caller dùng bản dự phòng (luật / câu chuyện mẫu)

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? GEMINI_TIMEOUT_MS);
  try {
    const body: Record<string, unknown> = {
      contents: [{ role: 'user', parts: [{ text: opts.prompt }] }],
      generationConfig: {
        temperature: opts.temperature ?? 0.2,
        maxOutputTokens: opts.maxOutputTokens ?? 512,
        responseMimeType: 'application/json',
        responseJsonSchema: opts.schema,
      },
    };
    if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };

    const res = await fetch(`${GEMINI_ENDPOINT}/${encodeURIComponent(geminiModel)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiApiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GenerateContentResponse;
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p?.text ?? '').join('') ?? '';
    if (!text.trim()) return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
