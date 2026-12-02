'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';

/**
 * Bản đồ lộ trình một ngày cho workspace /plan.
 * - Có NEXT_PUBLIC_GOOGLE_MAPS_KEY → Google Maps JS (style sáng, tối giản).
 * - Không có key → Leaflet tải từ CDN + nền OpenStreetMap làm dịu màu (không cần key, không thêm package).
 * Ghim cam đánh số theo thứ tự, đường nối cam nhạt, highlight đồng bộ với card bên trái.
 */

export interface MapStop {
  id: string;
  lat: number;
  lng: number;
  name: string;
  n: number;
}
type LatLng = { lat: number; lng: number };
type Callbacks = { onSelect: (id: string) => void; onHover: (id: string | null) => void };

interface Engine {
  render(stops: MapStop[], hotel: (LatLng & { name: string }) | undefined, cb: Callbacks): void;
  highlight(id: string | null): void;
  fit(): void;
  panTo(p: LatLng): void;
  zoom(delta: number): void;
  showUser(p: LatLng): void;
  resize(): void;
  destroy(): void;
}

const ORANGE = '#F97316';
const ORANGE_DARK = '#C2410C';
const ROUTE = '#FDBA74';

function pinSvg(n: number, active = false): string {
  const fill = active ? ORANGE_DARK : ORANGE;
  const w = active ? 40 : 32;
  const h = active ? 50 : 40;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 32 40"><path class="tp-pin-body" d="M16 38.5S29 26.6 29 16A13 13 0 0 0 3 16c0 10.6 13 22.5 13 22.5z" fill="${fill}" stroke="#fff" stroke-width="2.5"/><circle cx="16" cy="16" r="8.5" fill="#fff"/><text class="tp-pin-num" x="16" y="20.2" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="11.5" font-weight="700" fill="${fill}">${n}</text></svg>`;
}
const HOTEL_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="13" fill="#10B981" stroke="#fff" stroke-width="2.5"/><path d="M9.5 20v-6.5L15 9.5l5.5 4V20h-3.5v-3.5h-4V20z" fill="#fff"/></svg>`;
const USER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22"><circle cx="11" cy="11" r="10" fill="#3B82F6" fill-opacity=".2"/><circle cx="11" cy="11" r="6" fill="#3B82F6" stroke="#fff" stroke-width="2.5"/></svg>`;
const svgUrl = (svg: string) => `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Signal = { cancelled: boolean };
const aborted = () => new Error('cancelled');

// ---------- Google Maps ----------
let gLoader: Promise<any> | null = null;
function loadGoogle(key: string): Promise<any> {
  const w = window as any;
  if (w.google?.maps?.Map) return Promise.resolve(w.google.maps);
  if (gLoader) return gLoader;
  gLoader = new Promise((resolve, reject) => {
    const cb = '__tripPlannerMapsReady';
    w[cb] = () => resolve(w.google.maps);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=${cb}&loading=async&language=vi&region=VN`;
    s.async = true;
    s.onerror = () => {
      gLoader = null;
      reject(new Error('Không tải được Google Maps.'));
    };
    document.head.appendChild(s);
  });
  return gLoader;
}

const LIGHT_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#f5f7f8' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#64748b' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#ffffff' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'on' }, { color: '#e4f2e7' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#eceff3' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#d3e9f2' }] },
];

async function createGoogle(el: HTMLElement, key: string, center: LatLng, sig: Signal): Promise<Engine> {
  const maps = await loadGoogle(key);
  if (sig.cancelled) throw aborted();
  const map = new maps.Map(el, {
    center,
    zoom: 13,
    disableDefaultUI: true,
    clickableIcons: false,
    gestureHandling: 'greedy',
    styles: LIGHT_STYLE,
  });
  let overlays: any[] = [];
  const markers = new Map<string, { m: any; n: number }>();
  let bounds: any = null;
  let points = 0;
  let current: string | null = null;
  let user: any = null;
  const icon = (n: number, active: boolean) => ({
    url: svgUrl(pinSvg(n, active)),
    scaledSize: active ? new maps.Size(40, 50) : new maps.Size(32, 40),
    anchor: active ? new maps.Point(20, 49) : new maps.Point(16, 39),
  });
  const setActive = (id: string | null, on: boolean) => {
    const v = id ? markers.get(id) : undefined;
    if (!v) return;
    v.m.setIcon(icon(v.n, on));
    v.m.setZIndex(on ? 1000 : v.n);
  };

  return {
    render(stops, hotel, cb) {
      overlays.forEach((o) => o.setMap(null));
      overlays = [];
      markers.clear();
      current = null;
      bounds = new maps.LatLngBounds();
      const path: LatLng[] = [];
      if (hotel) {
        overlays.push(
          new maps.Marker({
            map,
            position: hotel,
            title: hotel.name,
            icon: { url: svgUrl(HOTEL_SVG), scaledSize: new maps.Size(30, 30), anchor: new maps.Point(15, 15) },
            zIndex: 0,
          }),
        );
        path.push(hotel);
        bounds.extend(hotel);
      }
      stops.forEach((s) => {
        const m = new maps.Marker({ map, position: { lat: s.lat, lng: s.lng }, title: s.name, icon: icon(s.n, false), zIndex: s.n });
        m.addListener('click', () => cb.onSelect(s.id));
        m.addListener('mouseover', () => cb.onHover(s.id));
        m.addListener('mouseout', () => cb.onHover(null));
        markers.set(s.id, { m, n: s.n });
        overlays.push(m);
        path.push({ lat: s.lat, lng: s.lng });
        bounds.extend({ lat: s.lat, lng: s.lng });
      });
      if (path.length > 1) {
        overlays.push(new maps.Polyline({ map, path, strokeColor: ROUTE, strokeOpacity: 0.95, strokeWeight: 4, zIndex: -1 }));
      }
      points = path.length;
    },
    highlight(id) {
      if (id === current) return;
      setActive(current, false);
      setActive(id, true);
      current = id;
    },
    fit() {
      if (!points || !bounds) return;
      if (points === 1) {
        map.setCenter(bounds.getCenter());
        map.setZoom(15);
      } else map.fitBounds(bounds, 72);
    },
    panTo(p) {
      map.panTo(p);
    },
    zoom(d) {
      map.setZoom((map.getZoom() ?? 13) + d);
    },
    showUser(p) {
      if (!user) {
        user = new maps.Marker({
          map,
          position: p,
          title: 'Vị trí của bạn',
          icon: { url: svgUrl(USER_SVG), scaledSize: new maps.Size(22, 22), anchor: new maps.Point(11, 11) },
          zIndex: 2000,
        });
      } else user.setPosition(p);
      map.panTo(p);
    },
    resize() {
      /* Google Maps tự theo dõi kích thước khung. */
    },
    destroy() {
      overlays.forEach((o) => o.setMap(null));
      user?.setMap(null);
      overlays = [];
    },
  };
}

// ---------- Leaflet (dự phòng, không cần key) ----------
const LEAFLET_VER = '1.9.4';
/**
 * Nền bản đồ khi không có key Google: OpenStreetMap chuẩn (miễn phí, không cần key), làm dịu màu bằng CSS
 * (.tp-tiles-soft) để hợp tông sáng tối giản. Muốn dùng nguồn tile khác: đặt NEXT_PUBLIC_MAP_TILE_URL
 * (vd https://tile.openstreetmap.org/{z}/{x}/{y}.png) và NEXT_PUBLIC_MAP_TILE_ATTRIBUTION.
 */
const CUSTOM_TILES = process.env.NEXT_PUBLIC_MAP_TILE_URL?.trim() || '';
const TILE_URL = CUSTOM_TILES || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION =
  process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION?.trim() || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
let lLoader: Promise<any> | null = null;
function loadLeaflet(): Promise<any> {
  const w = window as any;
  if (w.L?.map) return Promise.resolve(w.L);
  if (lLoader) return lLoader;
  lLoader = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = `https://unpkg.com/leaflet@${LEAFLET_VER}/dist/leaflet.css`;
      css.crossOrigin = '';
      css.dataset.leaflet = '1';
      document.head.appendChild(css);
    }
    const s = document.createElement('script');
    s.src = `https://unpkg.com/leaflet@${LEAFLET_VER}/dist/leaflet.js`;
    s.async = true;
    s.crossOrigin = '';
    s.onload = () => (w.L ? resolve(w.L) : reject(new Error('Leaflet lỗi')));
    s.onerror = () => {
      lLoader = null;
      reject(new Error('Không tải được bản đồ.'));
    };
    document.head.appendChild(s);
  });
  return lLoader;
}

async function createLeaflet(el: HTMLElement, center: LatLng, sig: Signal): Promise<Engine> {
  const L = await loadLeaflet();
  if (sig.cancelled) throw aborted();
  const map = L.map(el, { zoomControl: false, center: [center.lat, center.lng], zoom: 13 });
  map.attributionControl.setPrefix(false);
  L.tileLayer(TILE_URL, {
    attribution: TILE_ATTRIBUTION,
    maxZoom: 19,
    className: CUSTOM_TILES ? '' : 'tp-tiles-soft',
  }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const markers = new Map<string, any>();
  let bounds: any = null;
  let points = 0;
  let current: string | null = null;
  let user: any = null;
  const setActive = (id: string | null, on: boolean) => {
    const m = id ? markers.get(id) : undefined;
    if (!m) return;
    m.getElement()?.classList.toggle('is-active', on);
    m.setZIndexOffset(on ? 1000 : 0);
  };

  return {
    render(stops, hotel, cb) {
      layer.clearLayers();
      markers.clear();
      current = null;
      const path: [number, number][] = [];
      if (hotel) path.push([hotel.lat, hotel.lng]);
      stops.forEach((s) => path.push([s.lat, s.lng]));
      if (path.length > 1) {
        L.polyline(path, { color: ROUTE, weight: 4, opacity: 0.95, dashArray: '1 9', lineCap: 'round' }).addTo(layer);
      }
      if (hotel) {
        L.marker([hotel.lat, hotel.lng], {
          icon: L.divIcon({ className: 'tp-pin tp-hotel', html: HOTEL_SVG, iconSize: [30, 30], iconAnchor: [15, 15] }),
          title: hotel.name,
          keyboard: false,
        }).addTo(layer);
      }
      stops.forEach((s) => {
        const m = L.marker([s.lat, s.lng], {
          icon: L.divIcon({ className: 'tp-pin', html: pinSvg(s.n), iconSize: [32, 40], iconAnchor: [16, 39] }),
          title: s.name,
          zIndexOffset: 0,
        }).addTo(layer);
        m.on('click', () => cb.onSelect(s.id));
        m.on('mouseover', () => cb.onHover(s.id));
        m.on('mouseout', () => cb.onHover(null));
        markers.set(s.id, m);
      });
      points = path.length;
      bounds = points ? L.latLngBounds(path) : null;
    },
    highlight(id) {
      if (id === current) return;
      setActive(current, false);
      setActive(id, true);
      current = id;
    },
    fit() {
      if (!bounds) return;
      if (points === 1) map.setView(bounds.getCenter(), 15);
      else map.fitBounds(bounds, { padding: [72, 72], maxZoom: 16 });
    },
    panTo(p) {
      map.panTo([p.lat, p.lng], { animate: true });
    },
    zoom(d) {
      if (d > 0) map.zoomIn(d);
      else map.zoomOut(-d);
    },
    showUser(p) {
      if (!user) {
        user = L.marker([p.lat, p.lng], {
          icon: L.divIcon({ className: 'tp-pin', html: USER_SVG, iconSize: [22, 22], iconAnchor: [11, 11] }),
          title: 'Vị trí của bạn',
          zIndexOffset: 2000,
        }).addTo(map);
      } else user.setLatLng([p.lat, p.lng]);
      map.setView([p.lat, p.lng], Math.max(map.getZoom(), 14), { animate: true });
    },
    resize() {
      map.invalidateSize();
    },
    destroy() {
      map.remove();
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const ctrlBtn =
  'flex h-10 w-10 items-center justify-center text-slate-600 transition-all duration-200 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50';

export default function TripMap({
  apiKey,
  center,
  stops,
  hotel,
  activeId,
  selectedId,
  onSelect,
  onHover,
  children,
}: {
  apiKey?: string;
  center: LatLng;
  stops: MapStop[];
  hotel?: LatLng & { name: string };
  activeId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  children?: ReactNode;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const cbRef = useRef<Callbacks>({ onSelect, onHover });
  const centerRef = useRef(center);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locError, setLocError] = useState<string | null>(null);
  const sig = JSON.stringify([stops, hotel]);

  useEffect(() => {
    cbRef.current = { onSelect, onHover };
    centerRef.current = center;
  });

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const signal: Signal = { cancelled: false };
    const make = apiKey ? createGoogle(el, apiKey, centerRef.current, signal) : createLeaflet(el, centerRef.current, signal);
    make
      .then((eng) => {
        engineRef.current = eng;
        setReady(true);
      })
      .catch(() => {
        if (!signal.cancelled) setFailed(true);
      });
    return () => {
      signal.cancelled = true;
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, [apiKey]);

  useEffect(() => {
    const eng = engineRef.current;
    if (!ready || !eng) return;
    eng.render(stops, hotel, {
      onSelect: (id) => cbRef.current.onSelect(id),
      onHover: (id) => cbRef.current.onHover(id),
    });
    eng.fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sig]);

  useEffect(() => {
    if (ready) engineRef.current?.highlight(activeId);
  }, [ready, sig, activeId]);

  useEffect(() => {
    if (!ready || !selectedId) return;
    const s = stops.find((x) => x.id === selectedId);
    if (s) engineRef.current?.panTo(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, selectedId]);

  // Khung bản đồ đổi kích thước (đổi tab Danh sách/Bản đồ trên mobile, resize cửa sổ) → vẽ lại, căn lại khi vừa hiện ra.
  useEffect(() => {
    const el = elRef.current;
    if (!ready || !el || typeof ResizeObserver === 'undefined') return;
    let prevW = el.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      engineRef.current?.resize();
      if (prevW === 0 && w > 0) engineRef.current?.fit();
      prevW = w;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  function locate() {
    if (!navigator.geolocation) {
      setLocError('Trình duyệt không hỗ trợ định vị.');
      return;
    }
    setLocating(true);
    setLocError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        engineRef.current?.showUser({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        setLocating(false);
        setLocError('Chưa lấy được vị trí — kiểm tra quyền định vị nhé.');
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-100">
      <div ref={elRef} className="absolute inset-0" role="region" aria-label="Bản đồ lộ trình trong ngày" />
      {!ready && !failed && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100">
          <span className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm text-slate-500 shadow-sm">
            <span className="h-2 w-2 animate-ping rounded-full bg-emerald-500" /> Đang tải bản đồ…
          </span>
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100 p-6">
          <p className="max-w-xs rounded-2xl bg-white p-4 text-center text-sm text-slate-600 shadow-sm">
            Không tải được bản đồ. Bạn vẫn có thể dùng nút <b>Chỉ đường</b> trong danh sách để mở Google Maps.
          </p>
        </div>
      )}

      {children}

      <div className="absolute right-4 top-1/2 z-[1000] flex -translate-y-1/2 flex-col items-end gap-2 lg:bottom-6 lg:top-auto lg:translate-y-0">
        {locError && (
          <p role="status" className="max-w-56 rounded-xl bg-white px-3 py-2 text-xs text-slate-600 shadow-md">
            {locError}
          </p>
        )}
        <button
          type="button"
          onClick={locate}
          disabled={!ready || locating}
          aria-label="Vị trí hiện tại"
          title="Vị trí hiện tại"
          className={`${ctrlBtn} rounded-full bg-white shadow-md ring-1 ring-slate-900/5`}
        >
          <Icon name="locate" className={`h-5 w-5 ${locating ? 'animate-pulse text-emerald-600' : ''}`} />
        </button>
        <div className="flex flex-col overflow-hidden rounded-full bg-white shadow-md ring-1 ring-slate-900/5">
          <button type="button" onClick={() => engineRef.current?.zoom(1)} disabled={!ready} aria-label="Phóng to" className={ctrlBtn}>
            <Icon name="plus" className="h-5 w-5" />
          </button>
          <span className="mx-2.5 h-px bg-slate-100" />
          <button type="button" onClick={() => engineRef.current?.zoom(-1)} disabled={!ready} aria-label="Thu nhỏ" className={ctrlBtn}>
            <Icon name="minus" className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
