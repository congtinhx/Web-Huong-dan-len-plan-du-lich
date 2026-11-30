import { describe, it, expect } from 'vitest'
import {
  convertPeriods, estimateCost, haversineKm, pickMatch, parseDotEnv, parseArgs, selectTargets, MODES,
} from './places-utils.mjs'

const t = (day: number, hour: number, minute = 0) => ({ day, hour, minute })

describe('convertPeriods', () => {
  it('24/7 (open không có close) → mảng rỗng', () => {
    expect(convertPeriods([{ open: t(0, 0) }])).toEqual([])
  })

  it('không có dữ liệu → null', () => {
    expect(convertPeriods(undefined)).toBeNull()
    expect(convertPeriods([])).toBeNull()
  })

  it('giờ thường trong ngày, giữ day 0=CN', () => {
    expect(convertPeriods([
      { open: t(1, 7), close: t(1, 22) },
      { open: t(0, 8, 30), close: t(0, 17, 15) },
    ])).toEqual([
      { day: 0, open: '08:30', close: '17:15' },
      { day: 1, open: '07:00', close: '22:00' },
    ])
  })

  it('2 ca trong ngày', () => {
    expect(convertPeriods([
      { open: t(2, 7, 30), close: t(2, 11, 30) },
      { open: t(2, 13, 30), close: t(2, 16, 30) },
    ])).toEqual([
      { day: 2, open: '07:30', close: '11:30' },
      { day: 2, open: '13:30', close: '16:30' },
    ])
  })

  it('qua đêm → close < open', () => {
    expect(convertPeriods([{ open: t(5, 19), close: t(6, 1) }])).toEqual([{ day: 5, open: '19:00', close: '01:00' }])
  })

  it('đóng đúng nửa đêm → 24:00', () => {
    expect(convertPeriods([{ open: t(3, 18), close: t(4, 0) }])).toEqual([{ day: 3, open: '18:00', close: '24:00' }])
  })

  it('vòng tuần T7 → CN', () => {
    expect(convertPeriods([{ open: t(6, 20), close: t(0, 2) }])).toEqual([{ day: 6, open: '20:00', close: '02:00' }])
  })

  it('khoảng > 24h được tách theo ngày', () => {
    expect(convertPeriods([{ open: t(1, 8), close: t(3, 22) }])).toEqual([
      { day: 1, open: '08:00', close: '24:00' },
      { day: 2, open: '00:00', close: '24:00' },
      { day: 3, open: '00:00', close: '22:00' },
    ])
  })
})

describe('estimateCost', () => {
  it('trong free tier → $0', () => {
    expect(estimateCost(200, 'detailsPro').usd).toBe(0)
    expect(estimateCost(1000, 'detailsEnterprise').usd).toBe(0)
  })
  it('vượt free tier tính đúng giá', () => {
    expect(estimateCost(6000, 'textSearchPro')).toMatchObject({ billable: 1000, usd: 32 })
    expect(estimateCost(7000, 'detailsPro')).toMatchObject({ billable: 2000, usd: 34 })
    expect(estimateCost(1500, 'detailsEnterprise')).toMatchObject({ billable: 500, usd: 10 })
  })
  it('tính cả lượng đã dùng trong tháng', () => {
    expect(estimateCost(100, 'detailsEnterprise', 950)).toMatchObject({ billable: 50, usd: 1 })
  })
  it('SKU lạ → lỗi', () => {
    expect(() => estimateCost(1, 'nope')).toThrow()
  })
})

describe('haversine / pickMatch', () => {
  const p = { lat: 11.9404, lng: 108.4583 }
  it('cùng điểm = 0, 0.01° vĩ ≈ 1.11 km', () => {
    expect(haversineKm(p, p)).toBe(0)
    expect(haversineKm(p, { lat: p.lat + 0.01, lng: p.lng })).toBeCloseTo(1.112, 2)
  })
  it('chọn kết quả gần nhất trong 1.5 km', () => {
    const results = [
      { id: 'far', displayName: { text: 'Xa' }, location: { latitude: p.lat + 0.03, longitude: p.lng } },
      { id: 'mid', displayName: { text: 'Vừa' }, location: { latitude: p.lat + 0.01, longitude: p.lng } },
      { id: 'near', displayName: { text: 'Gần' }, location: { latitude: p.lat + 0.002, longitude: p.lng } },
    ]
    expect(pickMatch(p, results)?.id).toBe('near')
  })
  it('không có kết quả < 1.5 km → null', () => {
    expect(pickMatch(p, [{ id: 'x', location: { latitude: p.lat + 0.014, longitude: p.lng } }])).toBeNull()
    expect(pickMatch(p, [])).toBeNull()
    expect(pickMatch(p, undefined)).toBeNull()
  })
})

describe('parseDotEnv / parseArgs / selectTargets', () => {
  it('parse .env', () => {
    expect(parseDotEnv('# c\nGOOGLE_PLACES_KEY="abc"\nexport X=1 # note\nEMPTY=\n')).toEqual({ GOOGLE_PLACES_KEY: 'abc', X: '1', EMPTY: '' })
  })
  it('args mặc định và tùy chọn', () => {
    expect(parseArgs([])).toMatchObject({ city: 'da-lat', mode: 'status', limit: 200, dryRun: false })
    expect(parseArgs(['--mode', 'hours', '--limit=5', '--dry-run', '--city', 'da-nang']))
      .toMatchObject({ city: 'da-nang', mode: 'hours', limit: 5, dryRun: true })
    expect(() => parseArgs(['--mode', 'rating'])).toThrow()
    expect(() => parseArgs(['--limit', '-1'])).toThrow()
  })
  it('chọn điểm theo mode', () => {
    const ps = [
      { id: 'a' },
      { id: 'b', googlePlaceId: 'g1' },
      { id: 'c', googlePlaceId: 'g2', businessStatus: 'CLOSED_PERMANENTLY' },
    ]
    expect(selectTargets(ps, 'match').map(p => p.id)).toEqual(['a'])
    expect(selectTargets(ps, 'status').map(p => p.id)).toEqual(['b'])
  })
  it('field mask không chứa rating/review', () => {
    for (const m of Object.values(MODES)) expect(m.fieldMask).not.toMatch(/rating|review/i)
  })
})
