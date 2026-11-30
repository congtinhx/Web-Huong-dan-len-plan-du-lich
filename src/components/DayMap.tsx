'use client';

import { useEffect, useRef, useState } from 'react';

/** Bản đồ Google Maps JS cho một ngày — chỉ dùng khi có NEXT_PUBLIC_GOOGLE_MAPS_KEY. */

export interface MapStop {
  lat: number;
  lng: number;
  name: string;
  color: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type GMaps = any;
let loader: Promise<GMaps> | null = null;

function loadMaps(key: string): Promise<GMaps> {
  const w = window as any;
  if (w.google?.maps?.Map) return Promise.resolve(w.google.maps);
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const cb = '__tripPlannerMapsReady';
    w[cb] = () => resolve(w.google.maps);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=${cb}&loading=async&language=vi&region=VN`;
    s.async = true;
    s.onerror = () => {
      loader = null;
      reject(new Error('Không tải được Google Maps.'));
    };
    document.head.appendChild(s);
  });
  return loader;
}

export default function DayMap({ apiKey, stops, hotel }: { apiKey: string; stops: MapStop[]; hotel?: { lat: number; lng: number; name: string } }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const sig = JSON.stringify([stops, hotel]);

  useEffect(() => {
    let cancelled = false;
    loadMaps(apiKey)
      .then((maps) => {
        if (cancelled || !ref.current || stops.length === 0) return;
        const map = new maps.Map(ref.current, {
          center: { lat: stops[0].lat, lng: stops[0].lng },
          zoom: 13,
          disableDefaultUI: true,
          zoomControl: true,
          gestureHandling: 'cooperative',
        });
        const bounds = new maps.LatLngBounds();
        const path: { lat: number; lng: number }[] = [];
        if (hotel) {
          new maps.Marker({ map, position: hotel, title: hotel.name, label: { text: '🏨', fontSize: '16px' } });
          bounds.extend(hotel);
          path.push(hotel);
        }
        stops.forEach((s, i) => {
          const pos = { lat: s.lat, lng: s.lng };
          new maps.Marker({
            map,
            position: pos,
            title: s.name,
            label: { text: String(i + 1), color: '#ffffff', fontWeight: '700' },
            icon: { path: maps.SymbolPath.CIRCLE, scale: 13, fillColor: s.color, fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 2 },
          });
          bounds.extend(pos);
          path.push(pos);
        });
        new maps.Polyline({ map, path, strokeColor: '#7c3aed', strokeOpacity: 0.7, strokeWeight: 4 });
        if (path.length > 1) map.fitBounds(bounds, 40);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, sig]);

  if (failed) {
    return <p className="rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">Không tải được bản đồ, dùng nút chỉ đường bên dưới nhé.</p>;
  }
  return <div ref={ref} className="h-64 w-full overflow-hidden rounded-2xl bg-sky-100" role="img" aria-label="Bản đồ các điểm trong ngày" />;
}
