/**
 * Giới hạn và giá trị mặc định của yêu cầu lên lịch — DÙNG CHUNG cho form (client),
 * bộ đọc câu tự do và API (server), để hai phía không lệch nhau.
 * File thuần, không import gì: an toàn khi đưa vào bundle client.
 */
export const MIN_PEOPLE = 1;
export const MAX_PEOPLE = 30;
export const DEFAULT_PEOPLE = 2;

/** Số ngày API nhận (hợp đồng MVP 1–5). Bộ đọc câu tự do có thể đọc tới PARSE_MAX_DAYS rồi API rút gọn kèm cảnh báo. */
export const MIN_DAYS = 1;
export const API_MAX_DAYS = 5;
export const PARSE_MAX_DAYS = 7;
export const DEFAULT_DAYS = 2;
