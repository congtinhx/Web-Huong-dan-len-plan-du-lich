'use client';

import { useState } from 'react';
import { submitTikTok, tiktokFeedback, type Feedback } from '@/lib/communityClient';

const TONE: Record<Feedback['tone'], string> = {
  success: 'bg-lime-50 text-lime-950 ring-lime-300',
  info: 'bg-sky-50 text-sky-950 ring-sky-300',
  warn: 'bg-amber-50 text-amber-950 ring-amber-300',
  error: 'bg-red-50 text-red-900 ring-red-300',
};

/** Form nhỏ: dán link TikTok + tên quán/điểm (hint) → POST /api/trend/tiktok (vào hàng chờ duyệt). */
export default function TikTokSubmit({ city = 'da-lat' }: { city?: string }) {
  const [url, setUrl] = useState('');
  const [hint, setHint] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Feedback | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) {
      setResult({ tone: 'error', text: 'Dán link TikTok vào ô trên trước đã nhé.' });
      return;
    }
    setSending(true);
    setResult(null);
    const r = await submitTikTok(url, hint, city);
    const fb = tiktokFeedback(r);
    setResult(fb);
    if (fb.tone === 'success' || fb.tone === 'info') {
      setUrl('');
      setHint('');
    }
    setSending(false);
  }

  return (
    <section
      aria-labelledby="tiktok-title"
      className="rounded-3xl bg-white p-5 shadow-md ring-2 ring-fuchsia-200"
    >
      <h2 id="tiktok-title" className="font-display text-xl font-extrabold">
        🎵 Thấy quán hot trên TikTok?
      </h2>
      <p className="mt-1 text-sm text-ink/70">
        Dán link video để gợi ý cho cộng đồng. Link được người duyệt xem trước, duyệt xong mới tính vào “điểm hot”.
      </p>
      <form onSubmit={submit} className="mt-3 flex flex-col gap-2" noValidate>
        <label className="flex flex-col gap-1 text-sm font-bold">
          Link TikTok
          <input
            type="url"
            inputMode="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.tiktok.com/@ten/video/123…"
            maxLength={500}
            autoComplete="off"
            className="rounded-2xl border-2 border-fuchsia-200 bg-fuchsia-50/50 px-3 py-2 font-normal focus:border-fuchsia-500 focus:outline-none"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-bold">
          Tên quán/điểm <span className="font-normal text-ink/60">(không bắt buộc, giúp duyệt nhanh hơn)</span>
          <input
            type="text"
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            placeholder="Vd: Thác Datanla"
            maxLength={120}
            autoComplete="off"
            className="rounded-2xl border-2 border-fuchsia-200 bg-fuchsia-50/50 px-3 py-2 font-normal focus:border-fuchsia-500 focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={sending}
          className="mt-1 rounded-2xl bg-gradient-to-r from-fuchsia-500 to-pink-500 px-4 py-2.5 font-bold text-white shadow-md disabled:opacity-60"
        >
          {sending ? '⏳ Đang gửi…' : '📨 Gửi link'}
        </button>
      </form>
      {result && (
        <p role={result.tone === 'error' ? 'alert' : 'status'} className={`mt-3 rounded-2xl p-3 text-sm font-medium ring-2 ${TONE[result.tone]}`}>
          {result.text}
        </p>
      )}
    </section>
  );
}
