import { describe, it, expect, vi } from 'vitest'
import sharp from 'sharp'
import { stripHtml, firstHref, normalize, normalizeForMatch, containsPhrase } from './text.mjs'
import { isAllowedLicense, normalizeLicense, defaultLicenseUrl } from './license.mjs'
import {
  parsePage, parseResponse, rejectReason, scorePlaceCandidate, scoreDishCandidate, pickBest,
  placePhrases, placeQueries, buildSearchUrl, buildGeoUrl, dedupeCandidates,
} from './commons.mjs'
import { resolveDishes, dishAllowed, validateDishMap } from './dishes.mjs'
import { parseArgs, parsePin, decide, makeRecord, buildPhotoFile, summarize, recordValid, excludedFiles } from './plan.mjs'
import { createClient } from './http.mjs'
import { pickPexels, pickUnsplash, pexelsRequest, unsplashRequest } from './stock.mjs'
import { encodeWebp } from './image.mjs'

// ---------- dữ liệu giả ----------
const place = (o: Record<string, unknown> = {}) => ({
  id: 'dl-ho-xuan-huong', name: 'Hồ Xuân Hương', category: 'nature', tags: ['ho'], lat: 11.941, lng: 108.445, ...o,
})

type PageOpts = {
  title?: string; width?: number; height?: number; mime?: string; license?: string; artist?: string
  description?: string; coords?: { lat: number; lon: number }[]; index?: number; via?: string
}
function page(o: PageOpts = {}) {
  const { title = 'File:Hồ Xuân Hương, Đà Lạt.jpg', width = 4000, height = 3000, mime = 'image/jpeg',
    license = 'CC BY-SA 4.0', artist = '<a href="//commons.wikimedia.org/wiki/User:Abc">Abc &amp; Co</a>',
    description = '', coords, index = 1 } = o
  return {
    title, index,
    coordinates: coords,
    imageinfo: [{
      thumburl: 'https://upload.wikimedia.org/thumb/960px-x.jpg', thumbwidth: 960, thumbheight: 720,
      url: 'https://upload.wikimedia.org/x.jpg', descriptionurl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(title).replace(/ /g, '_'))}`,
      width, height, mime,
      extmetadata: {
        Artist: { value: artist },
        LicenseShortName: { value: license },
        LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
        ImageDescription: { value: description },
      },
    }],
  }
}
const cand = (o: PageOpts = {}) => parsePage(page(o), o.via ?? 'search')!

const dishMap = {
  dishes: {
    'banh-can': { caption: 'Bánh căn', queries: ['Bánh căn'], match: ['banh can'] },
    'ca-phe': { caption: 'Cà phê Việt', queries: ['Vietnamese coffee'], match: ['vietnamese coffee', 'ca phe'] },
    'lau': { caption: 'Lẩu', queries: ['hot pot Vietnam'], match: ['hot pot'] },
    'cho': { caption: 'Chợ', queries: ['market'], match: ['market'] },
  },
  byPlace: { 'dl-lau-x': ['lau'] },
  byTag: { 'banh-can': ['banh-can'], lau: ['lau'] },
  byCategory: { cafe: ['ca-phe'], market: ['cho'], food: [] },
}

// ---------- text ----------
describe('stripHtml / firstHref', () => {
  it('bỏ thẻ HTML, giải mã entity, gộp khoảng trắng', () => {
    expect(stripHtml('<a href="//x">Nguyễn&nbsp;Văn&amp;A</a>\n<span>(talk)</span>')).toBe('Nguyễn Văn&A (talk)')
    expect(stripHtml('<script>alert(1)</script>Tên &#39;X&#39; &#x26;')).toBe("Tên 'X' &")
    expect(stripHtml(undefined)).toBe('')
  })
  it('lấy href đầu tiên, chuẩn hóa https', () => {
    expect(firstHref('<a href="//commons.wikimedia.org/wiki/User:A">A</a>')).toBe('https://commons.wikimedia.org/wiki/User:A')
    expect(firstHref('<a href="http://flickr.com/p/1">A</a>')).toBe('https://flickr.com/p/1')
    expect(firstHref('<a href="/wiki/User:B">B</a>')).toBe('https://commons.wikimedia.org/wiki/User:B')
    expect(firstHref('không link')).toBeUndefined()
  })
  it('normalize bỏ dấu, đ → d; khớp cụm liền nhau theo nguyên từ', () => {
    expect(normalize('Đà Lạt – Hồ Xuân Hương!')).toBe('da lat ho xuan huong')
    const t = normalizeForMatch('Phan Dinh Phung Street, Đà Lạt 1')
    expect(t).toContain(' dalat ')
    expect(containsPhrase(t, 'dinh 1')).toBe(false) // không khớp rời rạc
    expect(containsPhrase(t, 'phan dinh')).toBe(true)
    expect(containsPhrase(normalizeForMatch('Banhcanh'), 'banh')).toBe(false) // nguyên từ
  })
})

// ---------- license ----------
describe('lọc giấy phép', () => {
  it.each([
    ['CC BY-SA 4.0', true], ['CC BY 2.0', true], ['CC-BY-SA-3.0', true], ['CC BY-SA 3.0 vn', true],
    ['Public domain', true], ['PD', true], ['CC0', true], ['CC0 1.0', true], ['Pexels License', true], ['Unsplash License', true],
    ['CC BY-NC 2.0', false], ['CC BY-NC-SA 4.0', false], ['CC BY-ND 4.0', false], ['GFDL', false], ['GFDL 1.2', false],
    ['Fair use', false], ['All rights reserved', false], ['', false], [undefined, false],
  ])('%s → %s', (l, ok) => expect(isAllowedLicense(l)).toBe(ok))
  it('chuẩn hóa tên và link mặc định', () => {
    expect(normalizeLicense('cc-by-sa-4.0')).toBe('CC BY-SA 4.0')
    expect(normalizeLicense('Public Domain')).toBe('Public domain')
    expect(defaultLicenseUrl('CC BY 2.0')).toBe('https://creativecommons.org/licenses/by/2.0/')
  })
})

// ---------- Commons ----------
describe('Commons: parse + loại cứng', () => {
  it('parsePage bỏ HTML khỏi Artist, lấy authorUrl, chuẩn hóa license', () => {
    const c = cand({ license: 'CC-BY-SA-4.0', coords: [{ lat: 11.9411, lon: 108.4451 }] })
    expect(c.author).toBe('Abc & Co')
    expect(c.authorUrl).toBe('https://commons.wikimedia.org/wiki/User:Abc')
    expect(c.license).toBe('CC BY-SA 4.0')
    expect(c.lat).toBeCloseTo(11.9411)
  })
  it('bỏ hậu tố "(talk)" / "(thảo luận)" khỏi tên tác giả', () => {
    expect(cand({ artist: '<a href="//x/User:A">Diane Selwyn</a> (<a href="//x/User_talk:A">talk</a>)' }).author).toBe('Diane Selwyn')
    expect(cand({ artist: 'Phương Huy (thảo luận)' }).author).toBe('Phương Huy')
  })
  it('Artist "Unknown author" → dùng Credit', () => {
    const p = page({ artist: 'Unknown author' })
    ;(p.imageinfo[0].extmetadata as Record<string, { value: string }>).Credit = { value: '<span>Bảo tàng X</span>' }
    expect(parsePage(p)!.author).toBe('Bảo tàng X')
  })
  it('parseResponse giữ thứ tự index', () => {
    const json = { query: { pages: [page({ title: 'File:B.jpg', index: 2 }), page({ title: 'File:A.jpg', index: 1 })] } }
    expect(parseResponse(json).map(c => c.title)).toEqual(['File:A.jpg', 'File:B.jpg'])
    expect(parseResponse({})).toEqual([])
  })
  it('loại svg, ảnh nhỏ, NC/ND/GFDL, tên chứa map/logo/bản đồ', () => {
    expect(rejectReason(cand({ mime: 'image/svg+xml' }))).toMatch(/mime/)
    expect(rejectReason(cand({ width: 640 }))).toMatch(/nhỏ/)
    expect(rejectReason(cand({ license: 'CC BY-NC-SA 2.0' }))).toMatch(/license/)
    expect(rejectReason(cand({ license: 'GFDL' }))).toMatch(/license/)
    expect(rejectReason(cand({ title: 'File:Da Lat map.png' }))).toMatch(/map/)
    expect(rejectReason(cand({ title: 'File:Bản đồ Đà Lạt.jpg' }))).toMatch(/ban do/)
    expect(rejectReason(cand({ title: 'File:Dalat logo.jpg' }))).toMatch(/logo/)
    expect(rejectReason(cand())).toBeNull()
  })
  it('URL có maxlag=5, thumbnail 960, chỉ bitmap', () => {
    const u = new URL(buildSearchUrl('Ga Đà Lạt'))
    expect(u.searchParams.get('maxlag')).toBe('5')
    expect(u.searchParams.get('iiurlwidth')).toBe('960')
    expect(u.searchParams.get('gsrsearch')).toBe('Ga Đà Lạt filetype:bitmap')
    expect(new URL(buildGeoUrl(11.9, 108.4)).searchParams.get('ggsradius')).toBe('300')
  })
  it('placeQueries: có dấu + Đà Lạt, không dấu + Da Lat, alias trước', () => {
    expect(placeQueries(place(), { queries: ['Xuan Huong Lake'] })).toEqual(['Xuan Huong Lake', 'Hồ Xuân Hương Đà Lạt', 'Ho Xuan Huong Da Lat'])
    expect(placeQueries(place({ name: 'Ga Đà Lạt' }))).toEqual(['Ga Đà Lạt', 'Ga Da Lat'])
  })
  it('placePhrases: tên + ngoặc, bỏ cụm 1 từ ngắn', () => {
    expect(placePhrases(place({ name: 'Biệt thự Hằng Nga (Crazy House)' }))).toEqual(['biet thu hang nga', 'crazy house'])
    expect(placePhrases(place({ name: 'Ga' }))).toEqual([])
    expect(placePhrases(place(), { match: ['xuan huong'] })).toEqual(['xuan huong'])
  })
  it('dedupe giữ bản có tọa độ', () => {
    const a = cand(), b = cand({ coords: [{ lat: 1, lon: 2 }], via: 'geo' })
    expect(dedupeCandidates([a, b])).toEqual([b])
  })
})

describe('chấm điểm ảnh địa điểm', () => {
  const ctx = (o: Record<string, unknown> = {}) => ({ place: place(), phrases: ['xuan huong'], area: false, usedFiles: new Set<string>(), ...o })
  it('khớp tên file + Đà Lạt → real', () => {
    const r = scorePlaceCandidate(cand(), ctx())
    expect(r).toMatchObject({ ok: true, real: true })
  })
  it('không khớp tên → loại (kể cả ảnh geosearch gần)', () => {
    const r = scorePlaceCandidate(cand({ title: 'File:Random street.jpg', coords: [{ lat: 11.941, lon: 108.445 }], via: 'geo' }), ctx())
    expect(r.ok).toBe(false)
  })
  it('không có ngữ cảnh Đà Lạt và không tọa độ → loại; có tọa độ gần → nhận', () => {
    expect(scorePlaceCandidate(cand({ title: 'File:Xuan Huong temple.jpg' }), ctx()).ok).toBe(false)
    expect(scorePlaceCandidate(cand({ title: 'File:Xuan Huong temple.jpg', coords: [{ lat: 11.942, lon: 108.445 }] }), ctx()).ok).toBe(true)
  })
  it('xa > 20 km → loại', () => {
    expect(scorePlaceCandidate(cand({ coords: [{ lat: 10.8, lon: 106.7 }] }), ctx()).ok).toBe(false)
  })
  it('khoảng cách gần, ảnh ngang được cộng điểm; ảnh dọc, ảnh đã dùng bị trừ', () => {
    const near = scorePlaceCandidate(cand({ coords: [{ lat: 11.9411, lon: 108.4451 }] }), ctx()).score
    const base = scorePlaceCandidate(cand(), ctx()).score
    const portrait = scorePlaceCandidate(cand({ width: 2000, height: 3000 }), ctx()).score
    const used = scorePlaceCandidate(cand(), ctx({ usedFiles: new Set(['File:Hồ Xuân Hương, Đà Lạt.jpg']) })).score
    expect(near).toBeGreaterThan(base)
    expect(portrait).toBeLessThan(base)
    expect(used).toBeLessThan(base)
  })
  it('chỉ khớp mô tả: không tọa độ → loại; cách 1 km → nhận nhưng real:false; ≤ 500 m → real; khu vực → real:false', () => {
    const desc = { title: 'File:IMG_0001.jpg', description: 'Hồ Xuân Hương, Đà Lạt' }
    expect(scorePlaceCandidate(cand(desc), ctx()).ok).toBe(false)
    expect(scorePlaceCandidate(cand({ ...desc, coords: [{ lat: 11.95, lon: 108.445 }] }), ctx())).toMatchObject({ ok: true, real: false })
    expect(scorePlaceCandidate(cand({ ...desc, coords: [{ lat: 11.942, lon: 108.445 }] }), ctx())).toMatchObject({ ok: true, real: true })
    expect(scorePlaceCandidate(cand(), ctx({ area: true }))).toMatchObject({ ok: true, real: false })
  })
  it('pickBest chọn điểm cao nhất', () => {
    const list = [cand({ title: 'File:Xuan Huong Da Lat portrait.jpg', width: 2000, height: 3000 }), cand()]
    expect(pickBest(list, c => scorePlaceCandidate(c, ctx()))!.cand.title).toBe('File:Hồ Xuân Hương, Đà Lạt.jpg')
    expect(pickBest([], () => ({ ok: true, score: 1 }))).toBeNull()
  })
})

describe('chấm điểm ảnh món', () => {
  const dish = { key: 'banh-can', caption: 'Bánh căn', queries: ['Bánh căn'], match: ['banh can'] }
  it('khớp món trong tên file', () => {
    expect(scoreDishCandidate(cand({ title: 'File:Bánh căn 1.jpg' }), { dish }).ok).toBe(true)
    expect(scoreDishCandidate(cand({ title: 'File:Bánh pía.jpg' }), { dish }).ok).toBe(false)
    // chỉ mô tả nhắc tên món → không nhận (nhãn món dễ sai)
    expect(scoreDishCandidate(cand({ title: 'File:IMG_1.jpg', description: 'Bánh căn' }), { dish }).ok).toBe(false)
  })
  it('ảnh mặt tiền quán bị trừ điểm', () => {
    const food = scoreDishCandidate(cand({ title: 'File:Bánh căn 1.jpg' }), { dish }).score
    const shop = scoreDishCandidate(cand({ title: 'File:Bánh căn restaurant.jpg' }), { dish }).score
    expect(shop).toBeLessThan(food)
  })
  it('ảnh đã dùng cho điểm khác bị trừ mạnh', () => {
    const c = cand({ title: 'File:Bánh căn 1.jpg' })
    expect(scoreDishCandidate(c, { dish, usedFiles: new Set([c.title]) }).score)
      .toBeLessThan(scoreDishCandidate(c, { dish }).score)
  })
})

// ---------- món ----------
describe('ánh xạ món', () => {
  it('chỉ food/cafe/market được ảnh món', () => {
    expect(dishAllowed('food')).toBe(true)
    expect(dishAllowed('cafe')).toBe(true)
    expect(dishAllowed('market')).toBe(true)
    expect(dishAllowed('sight')).toBe(false)
    expect(resolveDishes({ id: 'x', category: 'sight', tags: ['banh-can'] }, dishMap)).toEqual([])
    expect(resolveDishes({ id: 'x', category: 'nightlife', tags: ['lau'] }, dishMap)).toEqual([])
  })
  it('thứ tự byPlace → byTag → byCategory, bỏ trùng', () => {
    const r = resolveDishes({ id: 'dl-lau-x', category: 'food', tags: ['lau', 'banh-can'] }, dishMap)
    expect(r.map(d => d.key)).toEqual(['lau', 'banh-can'])
    expect(resolveDishes({ id: 'c', category: 'cafe', tags: [] }, dishMap)[0]).toMatchObject({ key: 'ca-phe', caption: 'Cà phê Việt' })
  })
  it('bảng ánh xạ thật của dự án hợp lệ', async () => {
    const { readFileSync } = await import('node:fs')
    const real = JSON.parse(readFileSync(new URL('../../../data/photo-dishes.json', import.meta.url), 'utf8'))
    expect(validateDishMap(real)).toEqual([])
    expect(resolveDishes({ id: 'dl-banh-can-le', category: 'food', tags: ['banh-can'] }, real)[0].caption).toBe('Bánh căn')
    expect(resolveDishes({ id: 'x', category: 'food', tags: ['xiu-mai'] }, real)[0].match).toContain('xiu mai')
  })
  it('validateDishMap báo key không tồn tại', () => {
    expect(validateDishMap({ dishes: {}, byTag: { a: ['nope'] } })).toEqual(['byTag.a → món không tồn tại "nope"'])
  })
})

// ---------- điều phối / idempotent ----------
const rec = (o: Record<string, unknown> = {}) => makeRecord({
  placeId: 'dl-ho-xuan-huong', kind: 'place', real: true, src: '/places/dl-ho-xuan-huong.webp', width: 640, height: 480,
  source: 'commons', author: 'Abc', license: 'CC BY-SA 4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:A_b.jpg',
  modified: true, fetchedAt: '2026-12-02T00:00:00.000Z', ...o,
})

describe('idempotent + ghim', () => {
  it('đã có ảnh hợp lệ → skip; --force → fetch', () => {
    expect(decide(place(), rec(), { fileExists: true })).toBe('skip')
    expect(decide(place(), rec(), { fileExists: true, force: true })).toBe('fetch')
  })
  it('thiếu bản ghi / thiếu file / license sai → fetch', () => {
    expect(decide(place(), undefined, { fileExists: false })).toBe('fetch')
    expect(decide(place(), rec(), { fileExists: false })).toBe('fetch')
    expect(decide(place(), { ...rec(), license: 'CC BY-NC 2.0' }, { fileExists: true })).toBe('fetch')
  })
  it('dish trên điểm tham quan → không hợp lệ', () => {
    expect(recordValid(rec({ kind: 'dish' }), place(), true)).toBe(false)
    expect(recordValid(rec({ kind: 'dish' }), place({ category: 'food' }), true)).toBe(true)
  })
  it('Unsplash không cần file trên đĩa', () => {
    expect(recordValid(rec({ source: 'unsplash', license: 'Unsplash License' }), place(), false)).toBe(true)
  })
  it('ghim null → remove; ghim file khác → fetch; ghim đúng file → skip; exclude file đang dùng → fetch', () => {
    const pins = { 'dl-ho-xuan-huong': null, a: 'X.jpg', b: { exclude: ['File:A b.jpg'] }, _exclude: ['Z.jpg'] }
    expect(decide(place(), rec(), { fileExists: true, pin: parsePin(pins, 'dl-ho-xuan-huong') })).toBe('remove')
    expect(decide(place(), undefined, { pin: parsePin(pins, 'dl-ho-xuan-huong') })).toBe('skip')
    expect(decide(place(), rec(), { fileExists: true, pin: parsePin(pins, 'a') })).toBe('fetch')
    expect(decide(place(), rec(), { fileExists: true, pin: { mode: 'file', file: 'File:A b.jpg' } })).toBe('skip')
    expect(decide(place(), rec(), { fileExists: true, pin: parsePin(pins, 'b') })).toBe('fetch')
    expect(decide(place(), rec(), { fileExists: true, excluded: excludedFiles(pins, undefined) })).toBe('skip')
    expect(decide(place(), rec(), { fileExists: true, excluded: new Set(['File:A b.jpg']) })).toBe('fetch')
    expect(parsePin(pins, 'a')).toEqual({ mode: 'file', file: 'File:X.jpg' })
    expect(parsePin(pins, 'nope')).toBeUndefined()
    expect([...excludedFiles(pins, parsePin(pins, 'b'))]).toEqual(['File:Z.jpg', 'File:A b.jpg'])
  })
  it('override luôn thắng: chưa phải override → fetch, đã là override + có file → skip', () => {
    expect(decide(place(), rec(), { fileExists: true, hasOverride: true })).toBe('fetch')
    expect(decide(place(), rec({ source: 'override' }), { fileExists: true, hasOverride: true })).toBe('skip')
    expect(decide(place(), rec({ source: 'override' }), { fileExists: true })).toBe('fetch')
  })
  it('makeRecord: dish luôn real:false, bỏ trường rỗng; file sắp theo id', () => {
    const r = rec({ kind: 'dish', real: true, caption: 'Bánh căn', authorUrl: undefined })
    expect(r.real).toBe(false)
    expect('authorUrl' in r).toBe(false)
    expect(Object.keys(buildPhotoFile({ b: 1, a: 2 }).photos)).toEqual(['a', 'b'])
    expect(buildPhotoFile({}).version).toBe(1)
  })
  it('summarize đếm real/minh họa/không có + dung lượng', () => {
    const ps = [place(), place({ id: 'b' }), place({ id: 'c' })]
    const s = summarize(ps, { 'dl-ho-xuan-huong': rec(), b: rec({ placeId: 'b', kind: 'dish' }) }, { 'dl-ho-xuan-huong': 100, b: 50 })
    expect(s).toMatchObject({ total: 3, withPhoto: 2, real: 1, illustrative: 1, dish: 1, none: 1, bytes: 150, maxBytes: 100 })
  })
  it('parseArgs', () => {
    expect(parseArgs(['--only', 'a,b', '--force', '--dry-run', '--limit', '3', '--source', 'commons']))
      .toMatchObject({ only: ['a', 'b'], force: true, dryRun: true, limit: 3, source: 'commons' })
    expect(parseArgs(['--limit=2']).limit).toBe(2)
    expect(() => parseArgs(['--source', 'flickr'])).toThrow()
    expect(() => parseArgs(['--limit', '0'])).toThrow()
    expect(() => parseArgs(['--bogus'])).toThrow()
  })
})

// ---------- HTTP (mock fetch) ----------
describe('HTTP client', () => {
  const resp = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(4),
  })
  it('gửi User-Agent chuẩn, không chứa email; tuần tự + giãn cách ≥ 500 ms', async () => {
    let t = 0
    const sleeps: number[] = []
    const calls: { url: string; ua: string; at: number }[] = []
    const fetchImpl = vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, ua: init.headers['User-Agent'], at: t })
      return resp(200, { ok: 1 })
    })
    const c = createClient({ fetchImpl: fetchImpl as never, sleep: async ms => { sleeps.push(ms); t += ms }, now: () => t })
    await Promise.all([c.json('u1'), c.json('u2'), c.json('u3')])
    expect(calls.map(x => x.url)).toEqual(['u1', 'u2', 'u3'])
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(500)
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(500)
    expect(calls[0].ua).toMatch(/^TripPlannerVN-photos-bot\/1\.0 \(/)
    expect(calls[0].ua).not.toMatch(/@/)
  })
  it('backoff khi 429/503 và khi maxlag, rồi thành công', async () => {
    const seq = [resp(429, {}, { 'retry-after': '3' }), resp(503), resp(200, { error: { code: 'maxlag' } }), resp(200, { ok: 1 })]
    const sleeps: number[] = []
    const c = createClient({ fetchImpl: (async () => seq.shift()) as never, sleep: async ms => { sleeps.push(ms) }, now: () => 1e9 })
    await expect(c.json('u')).resolves.toEqual({ ok: 1 })
    expect(sleeps.filter(ms => ms !== 500)).toEqual([3000, 4000, 8000]) // 500 = giãn cách thường
    expect(c.count).toBe(4)
  })
  it('hết lượt thử → lỗi; 404 → lỗi ngay', async () => {
    const c = createClient({ fetchImpl: (async () => resp(429)) as never, sleep: async () => {}, maxRetries: 2 })
    await expect(c.json('u')).rejects.toThrow(/429/)
    const c2 = createClient({ fetchImpl: (async () => resp(404)) as never, sleep: async () => {} })
    await expect(c2.json('u')).rejects.toThrow(/404/)
  })
})

// ---------- Pexels / Unsplash ----------
describe('Pexels / Unsplash', () => {
  it('Pexels: header Authorization không tiền tố, chọn ảnh ngang chưa dùng', () => {
    expect(pexelsRequest('banh mi', 'K').headers).toEqual({ Authorization: 'K' })
    const json = { photos: [
      { id: 1, width: 100, height: 200, src: { large: 'p1' } },
      { id: 2, width: 300, height: 200, src: { large: 'p2' }, photographer: 'An', url: 'https://www.pexels.com/photo/2' },
    ] }
    expect(pickPexels(json)).toMatchObject({ id: 'pexels:2', download: 'p2', license: 'Pexels License', author: 'An' })
    expect(pickPexels(json, new Set(['pexels:2']))).toBeNull()
  })
  it('Unsplash: hotlink images.unsplash.com, có downloadLocation + utm', () => {
    expect(unsplashRequest('q', 'K').headers.Authorization).toBe('Client-ID K')
    const r = pickUnsplash({ results: [{
      id: 'x', width: 4000, height: 3000, urls: { raw: 'https://images.unsplash.com/photo-1?ixid=a' },
      user: { name: 'Bình', links: { html: 'https://unsplash.com/@binh' } },
      links: { html: 'https://unsplash.com/photos/x', download_location: 'https://api.unsplash.com/photos/x/download' },
    }] })!
    expect(r.src).toMatch(/^https:\/\/images\.unsplash\.com\/.*w=640/)
    expect(r.downloadLocation).toBe('https://api.unsplash.com/photos/x/download')
    expect(r.authorUrl).toContain('utm_source=trip_planner_vn&utm_medium=referral')
    expect(r.height).toBe(480)
  })
})

// ---------- nén ảnh ----------
describe('encodeWebp', () => {
  it('rộng 640, webp, ≤ 200 KB (giảm quality khi cần)', async () => {
    const noise = Buffer.alloc(960 * 720 * 3)
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24
    const input = await sharp(noise, { raw: { width: 960, height: 720, channels: 3 } }).jpeg({ quality: 95 }).toBuffer()
    const out = await encodeWebp(input, { maxBytes: 90 * 1024 })
    expect(out.width).toBe(640)
    expect(out.height).toBe(480)
    expect(out.data.length).toBeLessThanOrEqual(90 * 1024)
    expect(out.quality).toBeLessThan(70)
    expect((await sharp(out.data).metadata()).format).toBe('webp')
  })
})

describe('cleanAuthor (A6 fix)', () => {
  it('bỏ tiền tố xx:User: và (talk)', async () => {
    const { cleanAuthor } = await import('./commons.mjs');
    expect(cleanAuthor('vi:User:tilamdong')).toBe('tilamdong');
    expect(cleanAuthor('User:Abc')).toBe('Abc');
    expect(cleanAuthor('Diane Selwyn ( talk )')).toBe('Diane Selwyn');
    expect(cleanAuthor('Nguyễn Văn A')).toBe('Nguyễn Văn A');
  });
});
