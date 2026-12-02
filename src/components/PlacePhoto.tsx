'use client';

import Image from 'next/image';
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { parseGooglePhoto, pickPhoto, resolveDisplay, type DisplayPhoto, type GoogleState } from '@/lib/photoDisplay';
import type { Place, PlacePhoto } from '@/lib/types';

/**
 * Ảnh địa điểm trong thẻ lịch trình.
 * Dữ liệu ảnh (loadPhotos()) và cờ Google (googlePhotosEnabled()) lấy ở server, truyền qua PhotoProvider.
 * Không có ảnh / ảnh lỗi → component trả null để nơi gọi giữ nguyên ô emoji cũ.
 */

interface PhotoCtx {
  photos: Record<string, PlacePhoto>;
  googleEnabled: boolean;
}

const Ctx = createContext<PhotoCtx>({ photos: {}, googleEnabled: false });

export function PhotoProvider({
  photos,
  googleEnabled,
  children,
}: {
  photos?: Record<string, PlacePhoto>;
  googleEnabled?: boolean;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ photos: photos ?? {}, googleEnabled: !!googleEnabled }), [photos, googleEnabled]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/*
 * ── Ảnh Google: tốn tiền mỗi lượt gọi (proxy không cache) ──
 * Chỉ gọi khi ô ảnh vào màn hình (IntersectionObserver) và tối đa 1 lần / placeId / lần tải trang
 * (memo googleCache dùng chung giữa thumbnail, ảnh lớn, MapPeek).
 */

const googleCache = new Map<string, GoogleState>();
const listeners = new Set<() => void>();

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function loadGoogle(placeId: string) {
  if (googleCache.has(placeId)) return;
  googleCache.set(placeId, 'loading');
  fetch(`/api/place-photo/${encodeURIComponent(placeId)}`)
    .then(async (r) => (r.ok ? (parseGooglePhoto(await r.json()) ?? 'error') : 'error'))
    .catch((): GoogleState => 'error')
    .then((v) => {
      googleCache.set(placeId, v);
      listeners.forEach((l) => l());
    });
}

function useGooglePhoto(placeId: string | null, visible: boolean): GoogleState {
  const state = useSyncExternalStore(
    subscribe,
    () => (placeId ? (googleCache.get(placeId) ?? 'loading') : 'off'),
    () => (placeId ? 'loading' : 'off'),
  );
  useEffect(() => {
    if (placeId && visible) loadGoogle(placeId);
  }, [placeId, visible]);
  return state;
}

/* ── Unsplash: báo "download" 1 lần / điểm / phiên trang khi ảnh hiển thị ── */

const tracked = new Set<string>();

function trackUnsplash(placeId: string) {
  if (tracked.has(placeId)) return;
  tracked.add(placeId);
  fetch('/api/photo-download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ placeId }),
    keepalive: true,
  }).catch(() => {});
}

/** true khi phần tử đã từng vào (gần) màn hình; enabled=false → không quan sát. */
function useSeen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || seen || !el) return;
    if (typeof IntersectionObserver === 'undefined') {
      const t = setTimeout(() => setSeen(true), 0);
      return () => clearTimeout(t);
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled, seen]);
  return seen;
}

/**
 * `visible`: đã vào màn hình chưa (chỉ quan trọng với Google). Ảnh lớn chỉ hiện khi người dùng mở thẻ → truyền true.
 * Trả `useGoogle` để nơi gọi biết có cần gắn IntersectionObserver.
 */
function usePlacePhoto(
  place: Place,
  visible: boolean,
): { photo: DisplayPhoto | null; useGoogle: boolean; onError: () => void; onLoad: () => void } {
  const { photos, googleEnabled } = useContext(Ctx);
  const choice = useMemo(() => pickPhoto(place, photos, googleEnabled), [place, photos, googleEnabled]);
  const google = useGooglePhoto(choice.useGoogle ? place.id : null, visible);
  const [failed, setFailed] = useState<string[]>([]);
  const photo = resolveDisplay(choice, place, google, failed);
  return {
    photo,
    useGoogle: choice.useGoogle,
    onError: () => {
      if (photo) setFailed((f) => (f.includes(photo.src) ? f : [...f, photo.src]));
    },
    onLoad: () => {
      if (photo?.trackUnsplash) trackUnsplash(place.id);
    },
  };
}

/**
 * Ảnh vuông nhỏ thay ô emoji. `className` = khung (kích thước + bo góc) giống ô emoji cũ.
 * Không có ảnh → render `fallback` (ô emoji nguyên bản).
 */
export function PhotoThumb({ place, size, className, fallback }: { place: Place; size: number; className: string; fallback: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [googleOn, setGoogleOn] = useState(false);
  const seen = useSeen(ref, googleOn);
  const { photo, useGoogle, onError, onLoad } = usePlacePhoto(place, seen);
  if (useGoogle !== googleOn) setGoogleOn(useGoogle); // điều chỉnh state khi render (không dùng effect)
  if (!photo) {
    // Không bật Google → ô emoji nguyên bản, DOM y như cũ. Bật Google → bọc 1 span flex (cùng kích thước) để quan sát.
    if (!useGoogle) return <>{fallback}</>;
    return (
      <span ref={ref} className="flex shrink-0">
        {fallback}
      </span>
    );
  }
  return (
    <span ref={ref} className={`relative block shrink-0 overflow-hidden bg-slate-100 ${className}`} aria-hidden>
      <Image
        key={photo.src}
        src={photo.src}
        alt={photo.alt}
        width={size}
        height={size}
        unoptimized={!photo.local}
        loading="lazy"
        decoding="async"
        onError={onError}
        onLoad={onLoad}
        className="h-full w-full object-cover"
      />
    </span>
  );
}

/** Ảnh lớn 16:9 trong phần chi tiết (thẻ đang mở): nhãn minh họa ở góc + dòng credit. Không có ảnh → null. */
export function PhotoHero({ place, className = '' }: { place: Place; className?: string }) {
  const { photo, onError, onLoad } = usePlacePhoto(place, true);
  if (!photo) return null;
  return (
    <figure className={className}>
      <div className="relative aspect-video overflow-hidden rounded-xl bg-slate-100">
        <Image
          key={photo.src}
          src={photo.src}
          alt={photo.alt}
          width={photo.width}
          height={photo.height}
          sizes="(min-width: 1024px) 560px, 100vw"
          unoptimized={!photo.local}
          loading="lazy"
          decoding="async"
          onError={onError}
          onLoad={onLoad}
          className="h-full w-full object-cover"
        />
        {photo.label && (
          <span className="absolute left-2 top-2 rounded-full bg-slate-900/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
            {photo.label}
          </span>
        )}
      </div>
      <figcaption className="mt-1.5 break-words text-[11px] leading-4 text-slate-400" title={photo.credit}>
        Ảnh:{' '}
        {photo.creditParts.map((p, i) => (
          <span key={i}>
            {i > 0 && ' · '}
            {p.href ? (
              <a href={p.href} target="_blank" rel="noopener noreferrer" className="underline decoration-slate-300 underline-offset-2 hover:text-slate-600">
                {p.text}
              </a>
            ) : (
              p.text
            )}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
