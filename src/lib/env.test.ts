import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GEMINI_MODEL, features, serverEnv } from '@/lib/env';

afterEach(() => vi.unstubAllEnvs());

describe('env', () => {
  it('thiếu key → undefined, model mặc định', () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GEMINI_MODEL', '   ');
    vi.stubEnv('SUPABASE_URL', 'https://x.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_KEY', '');
    const e = serverEnv();
    expect(e.geminiApiKey).toBeUndefined();
    expect(e.geminiModel).toBe(DEFAULT_GEMINI_MODEL);
    expect(e.supabase).toBeUndefined();
    expect(features.llm()).toBe(false);
  });

  it('có key → bật tính năng', () => {
    vi.stubEnv('GEMINI_API_KEY', ' abc ');
    expect(serverEnv().geminiApiKey).toBe('abc');
    expect(features.llm()).toBe(true);
  });
});
