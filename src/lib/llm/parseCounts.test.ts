import { describe, expect, it } from 'vitest';
import { heuristicParse, MAX_DAYS } from './parseRequest';

/** T10: số người / số ngày trong câu tự do, không để ngày ↔ người lẫn nhau. */
describe('heuristicParse – số người và số ngày (T10)', () => {
  const cases: [string, { days?: number; people?: number }][] = [
    ['Đà Lạt 2 ngày 4 người thích cafe chill', { days: 2, people: 4 }],
    ['Đà Lạt 4 người 2 ngày thích cafe chill', { days: 2, people: 4 }],
    ['Đà Lạt 2 ngày cho 4 người', { days: 2, people: 4 }],
    ['Đà Lạt 2 ngày 4 ng', { days: 2, people: 4 }],
    ['da lat 3 ngay 4ng', { days: 3, people: 4 }],
    ['Đà Lạt 2 ngày 4 ng.', { days: 2, people: 4 }],
    ['nhóm 5 bạn đi Đà Lạt 3 ngày', { days: 3, people: 5 }],
    ['Đà Lạt 3 ngày nhóm 5 bạn', { days: 3, people: 5 }],
    ['nhóm bạn 6 người Đà Lạt 2 ngày', { days: 2, people: 6 }],
    ['2 vợ chồng đi Đà Lạt 3 ngày', { days: 3, people: 2 }],
    ['Đà Lạt 3 ngày hai vợ chồng', { days: 3, people: 2 }],
    ['2 vợ chồng và 1 bé đi Đà Lạt 2 ngày', { days: 2, people: 3 }],
    ['cặp đôi Đà Lạt 2 ngày', { days: 2, people: 2 }],
    ['Đà Lạt 4 ngày cặp đôi', { days: 4, people: 2 }],
    ['đi một mình Đà Lạt 2 ngày', { days: 2, people: 1 }],
    ['Đà Lạt 3 ngày đi 1 mình', { days: 3, people: 1 }],
    ['Đà Lạt 3N2Đ', { days: 3 }],
    ['Đà Lạt 3N2Đ 4 người', { days: 3, people: 4 }],
    ['Đà Lạt 3n2đ nhóm 6', { days: 3, people: 6 }],
    ['da lat 3 n 2 d 2 nguoi', { days: 3, people: 2 }],
    ['Đà Lạt 3 ngày 2 đêm 5 người', { days: 3, people: 5 }],
    ['Đà Lạt 2 đêm 4 người', { days: 3, people: 4 }],
    ['Đà Lạt 2 người lớn 2 trẻ em 3 ngày', { days: 3, people: 4 }],
    ['Đà Lạt ba ngày bốn người', { days: 3, people: 4 }],
  ];

  it.each(cases)('%s', (text, expected) => {
    const got = heuristicParse(text);
    expect(got.days).toBe(expected.days);
    expect(got.people).toBe(expected.people);
  });

  it('chỉ có số ngày → không bịa số người; chỉ có số người → không bịa số ngày', () => {
    expect(heuristicParse('Đà Lạt 4 ngày').people).toBeUndefined();
    expect(heuristicParse('Đà Lạt 3N2Đ').people).toBeUndefined();
    expect(heuristicParse('Đà Lạt 2 đêm').people).toBeUndefined();
    expect(heuristicParse('Đà Lạt 4 người').days).toBeUndefined();
    expect(heuristicParse('nhóm 5 bạn đi Đà Lạt').days).toBeUndefined();
  });

  it('số ngày lớn hơn hợp đồng: parser giữ tối đa MAX_DAYS (7) để route rút về 5 kèm cảnh báo', () => {
    expect(heuristicParse('Đà Lạt 6 ngày 2 người')).toMatchObject({ days: 6, people: 2 });
    expect(heuristicParse('Đà Lạt 10 ngày 3 người')).toMatchObject({ days: MAX_DAYS, people: 3 });
    expect(heuristicParse('Đà Lạt 7N6Đ')).toMatchObject({ days: 7 });
  });

  it('chữ hỏng mã hoá (client gửi không phải UTF-8: "ng??i", "ng\\uFFFDy") vẫn đọc được số', () => {
    // Đúng dạng PowerShell 5.1 Invoke-RestMethod gửi "Đà Lạt 2 ngày 4 người thích cafe chill"
    const lossy = '?� L?t 2 ng�y 4 ng??i th�ch cafe chill';
    expect(heuristicParse(lossy)).toMatchObject({ city: 'da-lat', days: 2, people: 4 });
    expect(heuristicParse('?� L?t 3 ng�y 2 ?�m 5 ng??i')).toMatchObject({ days: 3, people: 5 });
  });
});
