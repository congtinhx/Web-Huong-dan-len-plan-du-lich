// HTTP "lịch sự": tuần tự, giãn cách tối thiểu giữa các request, backoff khi 429/503/maxlag.
// fetch/sleep/now được tiêm vào để test không gọi mạng.

export const USER_AGENT = `TripPlannerVN-photos-bot/1.0 (${process.env.PHOTO_FETCH_CONTACT || 'noncommercial project; contact via repo'})`;

/**
 * @param {object} o
 * @param {typeof fetch} [o.fetchImpl]
 * @param {number} [o.minIntervalMs] 500 → ≤ 2 req/s
 * @param {number} [o.maxRetries]
 * @param {(ms:number)=>Promise<void>} [o.sleep]
 * @param {()=>number} [o.now]
 * @param {(msg:string)=>void} [o.log]
 */
export function createClient({
  fetchImpl = globalThis.fetch,
  minIntervalMs = 500,
  maxRetries = 5,
  timeoutMs = 30000,
  userAgent = USER_AGENT,
  sleep = ms => new Promise(r => setTimeout(r, ms)),
  now = () => Date.now(),
  log = () => {},
} = {}) {
  let last = -Infinity;
  let count = 0;
  let chain = Promise.resolve();

  async function throttle() {
    const wait = last + minIntervalMs - now();
    if (wait > 0) await sleep(wait);
    last = now();
  }

  async function once(url, headers, as) {
    for (let attempt = 0; ; attempt++) {
      await throttle();
      count++;
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': userAgent, 'Api-User-Agent': userAgent, ...headers },
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      let retryable = res.status === 429 || res.status === 503 || res.status === 502 || res.status === 504;
      let body;
      if (!retryable && res.ok) {
        body = as === 'buffer' ? Buffer.from(await res.arrayBuffer()) : await res.json();
        // MediaWiki maxlag / ratelimited trả HTTP 200 kèm error.code
        if (as === 'json' && ['maxlag', 'ratelimited', 'cirrussearch-too-busy-error'].includes(body?.error?.code)) retryable = true;
      }
      if (retryable) {
        if (attempt >= maxRetries) throw Object.assign(new Error(`HTTP ${res.status} sau ${attempt + 1} lần: ${url}`), { status: res.status });
        const ra = Number(res.headers?.get?.('retry-after'));
        const ms = Math.min(60000, Math.max(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0, 2000 * 2 ** attempt));
        log(`  … ${res.status}${body?.error?.code ? ` ${body.error.code}` : ''}, chờ ${Math.round(ms / 1000)}s rồi thử lại`);
        await sleep(ms);
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}: ${url}`), { status: res.status });
      return body;
    }
  }

  /** Mọi request đi qua 1 hàng đợi → không bao giờ song song. */
  function request(url, { headers = {}, as = 'json' } = {}) {
    const p = chain.then(() => once(url, headers, as));
    chain = p.catch(() => {});
    return p;
  }

  return {
    json: (url, headers) => request(url, { headers, as: 'json' }),
    buffer: (url, headers) => request(url, { headers, as: 'buffer' }),
    get count() { return count; },
  };
}
