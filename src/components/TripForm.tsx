'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { buildPlanBody } from '@/lib/planBody';
import type { TripRequest } from '@/lib/types';
import { requestPlan, storeLastPlan } from './clientApi';
import { BUDGETS, HOTEL_AREAS, INTERESTS, PACES } from './meta';
import { API_MAX_DAYS, DEFAULT_DAYS, DEFAULT_PEOPLE, MAX_PEOPLE, MIN_DAYS, MIN_PEOPLE } from '@/lib/tripLimits';

const DAY_OPTIONS = Array.from({ length: API_MAX_DAYS - MIN_DAYS + 1 }, (_, i) => MIN_DAYS + i);

type Field = 'days' | 'people' | 'pace' | 'budget' | 'interests' | 'arriveTime' | 'departTime' | 'hotel' | 'startDate';

const EXAMPLES = [
  'Đà Lạt 3 ngày 2 người, thích sống ảo và cà phê chill',
  'Đi Đà Lạt 2 ngày với gia đình 4 người, có trẻ em',
  'Cặp đôi đi Đà Lạt 3N2Đ, muốn săn mây và ăn đặc sản',
];

export default function TripForm() {
  const router = useRouter();
  const [text, setText] = useState('');
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [people, setPeople] = useState(DEFAULT_PEOPLE);
  const [pace, setPace] = useState<NonNullable<TripRequest['pace']>>('normal');
  const [budget, setBudget] = useState<TripRequest['budget']>('mid');
  const [interests, setInterests] = useState<string[]>([]);
  const [arriveTime, setArrive] = useState('');
  const [departTime, setDepart] = useState('');
  const [startDate, setStartDate] = useState('');
  const [hotelArea, setHotelArea] = useState('');
  const [touched, setTouched] = useState<Set<Field>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const touch = (f: Field) => setTouched((s) => (s.has(f) ? s : new Set(s).add(f)));
  const hasText = text.trim().length > 0;
  // Đi trong ngày mà giờ về không sau giờ đến → báo ngay ở form (server cũng chặn, trả 400).
  // Có câu tự do mà chưa chỉnh ô số ngày thì số ngày lấy từ câu → để server kiểm.
  const timeError =
    days === 1 && (!hasText || touched.has('days')) && arriveTime && departTime && departTime <= arriveTime
      ? 'Đi trong ngày thì giờ về phải sau giờ đến.'
      : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (timeError) {
      setError(timeError);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const hotel = HOTEL_AREAS.find((a) => a.id === hotelArea);
      const body = buildPlanBody(
        text,
        {
          city: 'da-lat',
          days,
          people,
          pace,
          budget,
          interests,
          arriveTime,
          departTime,
          startDate,
          hotel: hotel ? { lat: hotel.lat, lng: hotel.lng, name: `Khách sạn khu ${hotel.label}` } : undefined,
        },
        touched,
      );
      const bundle = await requestPlan(body);
      storeLastPlan(bundle);
      router.push('/plan');
    } catch (err) {
      setError((err as Error).message);
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" aria-busy={loading}>
      {/* Câu tự do */}
      <section className="rounded-3xl bg-white p-5 shadow-md ring-2 ring-pink-200">
        <label htmlFor="trip-text" className="font-display text-xl font-extrabold text-ink">
          💬 Kể mình nghe chuyến đi của bạn
        </label>
        <textarea
          id="trip-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          rows={3}
          placeholder="VD: Đà Lạt 3 ngày 4 người, thích sống ảo, cà phê chill, ngân sách vừa phải"
          className="mt-3 w-full resize-y rounded-2xl border-2 border-pink-200 bg-pink-50/50 p-3 text-base outline-none focus:border-pink-500"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => setText(ex)}
              className="rounded-full bg-gradient-to-r from-pink-100 to-violet-100 px-3 py-1 text-left text-xs font-medium text-violet-900 hover:from-pink-200 hover:to-violet-200"
            >
              ✨ {ex}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink/70">
          {hasText
            ? 'Mình sẽ đọc câu của bạn; chỉ những ô bên dưới bạn đã chỉnh mới được ưu tiên hơn câu.'
            : 'Không muốn gõ? Điền các ô bên dưới cũng được.'}
        </p>
      </section>

      {/* Các trường */}
      <section className="grid gap-4 rounded-3xl bg-white p-5 shadow-md ring-2 ring-violet-200">
        <h2 className="font-display text-xl font-extrabold">🎛️ Tùy chỉnh nhanh</h2>

        <Group label="📍 Điểm đến" color="text-sky-700">
          <select disabled className="w-full rounded-2xl border-2 border-sky-200 bg-sky-50 p-3 font-medium">
            <option>Đà Lạt</option>
          </select>
          <p className="mt-1 text-xs text-ink/60">Đà Nẵng, Phú Quốc sắp có.</p>
        </Group>

        <Group label="📅 Số ngày" color="text-pink-700" touched={touched.has('days')}>
          <div className="flex gap-2" role="radiogroup" aria-label="Số ngày">
            {DAY_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={days === n}
                onClick={() => {
                  setDays(n);
                  touch('days');
                }}
                className={`h-12 flex-1 rounded-2xl text-lg font-bold transition ${
                  days === n ? 'bg-pink-500 text-white shadow-lg shadow-pink-200' : 'bg-pink-50 text-pink-800 hover:bg-pink-100'
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </Group>

        <Group label="👯 Số người" color="text-orange-700" touched={touched.has('people')}>
          <div className="flex items-center gap-3">
            <Stepper
              label="Bớt một người"
              onClick={() => {
                setPeople((p) => Math.max(MIN_PEOPLE, p - 1));
                touch('people');
              }}
            >
              −
            </Stepper>
            <span className="min-w-12 text-center text-2xl font-extrabold text-orange-600" aria-live="polite">
              {people}
            </span>
            <Stepper
              label="Thêm một người"
              onClick={() => {
                setPeople((p) => Math.min(MAX_PEOPLE, p + 1));
                touch('people');
              }}
            >
              +
            </Stepper>
          </div>
        </Group>

        <Group label="⚡ Nhịp độ" color="text-violet-700" touched={touched.has('pace')}>
          <ChoiceRow
            options={PACES}
            value={pace}
            active="bg-violet-600 text-white shadow-lg shadow-violet-200"
            idle="bg-violet-50 text-violet-900 hover:bg-violet-100"
            onChange={(v) => {
              setPace(v);
              touch('pace');
            }}
          />
        </Group>

        <Group label="💰 Ngân sách" color="text-amber-700" touched={touched.has('budget')}>
          <ChoiceRow
            options={BUDGETS}
            value={budget}
            active="bg-amber-400 text-ink shadow-lg shadow-amber-200"
            idle="bg-amber-50 text-amber-900 hover:bg-amber-100"
            onChange={(v) => {
              setBudget(v);
              touch('budget');
            }}
          />
        </Group>

        <Group label="💖 Sở thích" color="text-rose-700" touched={touched.has('interests')}>
          <div className="flex flex-wrap gap-2">
            {INTERESTS.map((it) => (
              <label key={it.id} className="cursor-pointer">
                <input
                  type="checkbox"
                  className="peer sr-only"
                  checked={interests.includes(it.id)}
                  onChange={(e) => {
                    setInterests((cur) => (e.target.checked ? [...cur, it.id] : cur.filter((x) => x !== it.id)));
                    touch('interests');
                  }}
                />
                <span
                  className={`inline-block rounded-full border-2 border-ink/10 bg-white px-3 py-1.5 text-sm font-medium transition peer-checked:border-transparent peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-ink ${it.color}`}
                >
                  {it.emoji} {it.label}
                </span>
              </label>
            ))}
          </div>
        </Group>

        <div className="grid grid-cols-2 gap-3">
          <Group label="🛬 Giờ đến (ngày đầu)" color="text-teal-700" touched={touched.has('arriveTime')}>
            <input
              type="time"
              value={arriveTime}
              onChange={(e) => {
                setArrive(e.target.value);
                touch('arriveTime');
              }}
              className="w-full rounded-2xl border-2 border-teal-200 bg-teal-50 p-3"
            />
          </Group>
          <Group label="🛫 Giờ về (ngày cuối)" color="text-teal-700" touched={touched.has('departTime')}>
            <input
              type="time"
              value={departTime}
              onChange={(e) => {
                setDepart(e.target.value);
                touch('departTime');
              }}
              className="w-full rounded-2xl border-2 border-teal-200 bg-teal-50 p-3"
            />
          </Group>
        </div>
        {timeError && (
          <p role="alert" className="-mt-2 text-xs font-medium text-red-700">
            ⏰ {timeError}
          </p>
        )}

        <Group label="🏨 Khu khách sạn" color="text-indigo-700" touched={touched.has('hotel')}>
          <select
            value={hotelArea}
            onChange={(e) => {
              setHotelArea(e.target.value);
              touch('hotel');
            }}
            className="w-full rounded-2xl border-2 border-indigo-200 bg-indigo-50 p-3"
          >
            <option value="">Chưa đặt / để app chọn trung tâm</option>
            {HOTEL_AREAS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </Group>

        <Group label="🗓️ Ngày khởi hành (tùy chọn)" color="text-sky-700" touched={touched.has('startDate')}>
          <input
            type="date"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              touch('startDate');
            }}
            className="w-full rounded-2xl border-2 border-sky-200 bg-sky-50 p-3"
          />
          <p className="mt-1 text-xs text-ink/60">Để kiểm giờ mở cửa theo thứ trong tuần.</p>
        </Group>
      </section>

      {error && (
        <p role="alert" className="rounded-2xl border-2 border-red-300 bg-red-50 p-4 font-medium text-red-800">
          😵 {error}
        </p>
      )}

      <button
        type="submit"
        disabled={loading}
        className="sticky bottom-4 z-10 w-full rounded-3xl bg-gradient-to-r from-rose-600 via-fuchsia-600 to-violet-600 px-5 py-4 font-display text-xl font-extrabold text-white shadow-xl shadow-fuchsia-300 transition active:scale-[0.98] disabled:opacity-70"
      >
        {loading ? (
          <span className="inline-flex items-center gap-2">
            <span className="h-5 w-5 animate-spin rounded-full border-4 border-white/40 border-t-white" aria-hidden />
            Đang xếp lịch…
          </span>
        ) : (
          'Lên lịch trình ngay 🚀'
        )}
      </button>
    </form>
  );
}

function Group({ label, color, touched, children }: { label: string; color: string; touched?: boolean; children: ReactNode }) {
  return (
    <div>
      <div className={`mb-2 flex items-center gap-2 text-sm font-bold ${color}`}>
        {label}
        {touched && <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[10px] font-medium text-ink/60">đã chỉnh</span>}
      </div>
      {children}
    </div>
  );
}

function Stepper({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="h-12 w-12 rounded-2xl bg-orange-100 text-2xl font-bold text-orange-800 hover:bg-orange-200"
    >
      {children}
    </button>
  );
}

function ChoiceRow<T extends string>({
  options,
  value,
  onChange,
  active,
  idle,
}: {
  options: { id: T; label: string; hint: string; emoji: string }[];
  value: T;
  onChange: (v: T) => void;
  active: string;
  idle: string;
}) {
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`rounded-2xl px-2 py-2.5 text-center transition ${value === o.id ? active : idle}`}
        >
          <span className="block text-lg" aria-hidden>
            {o.emoji}
          </span>
          <span className="block text-sm font-bold">{o.label}</span>
          <span className="block text-[11px] opacity-80">{o.hint}</span>
        </button>
      ))}
    </div>
  );
}
