// tgcloud/lib/core/time.js: Asia/Tehran date/time formatting (Jalali & Gregorian) and day boundaries.
import { toUnixSec, ltrToken, toPersianDigits } from './format.js';
import { ico } from './icons.js';

let _defaultJalali = true;

export function setCalendarJalaliMode(isJalali) {
  _defaultJalali = isJalali !== false && String(isJalali) !== 'false';
}

export function isCalendarJalaliMode() {
  return _defaultJalali;
}

function toValidDate(timestamp) {
  if (!timestamp) return null;
  let d;
  if (timestamp instanceof Date) {
    d = timestamp;
  } else if (typeof timestamp === 'number') {
    d = new Date(timestamp > 1e11 ? timestamp : timestamp * 1000);
  } else {
    d = new Date(timestamp);
  }
  return Number.isNaN(d.getTime()) ? null : d;
}

export function gregorianToJalali(gy, gm, gd) {
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) +
    gd +
    gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return { jy, jm, jd };
}

function getTehranGregorianParts(d) {
  try {
    const iso = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Tehran' });
    const [y, m, day] = iso.split('-').map(Number);
    if (y && m && day) return { y, m, day };
  } catch {}
  const td = new Date(d.getTime() + 3.5 * 3600 * 1000);
  return { y: td.getUTCFullYear(), m: td.getUTCMonth() + 1, day: td.getUTCDate() };
}

export function formatDateOnly(timestamp, options = {}) {
  const d = toValidDate(timestamp);
  if (!d) return 'نامشخص';
  const useJalali = options.jalali !== undefined ? Boolean(options.jalali) : _defaultJalali;
  const { y, m, day } = getTehranGregorianParts(d);
  if (useJalali) {
    const { jy, jm, jd } = gregorianToJalali(y, m, day);
    const formatted = `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
    return options.raw ? formatted : ltrToken(toPersianDigits(formatted));
  }
  const formatted = `${y}/${String(m).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
  return options.raw ? formatted : ltrToken(formatted);
}

export function formatTimeOnly(timestamp, options = {}) {
  const d = toValidDate(timestamp);
  if (!d) return 'نامشخص';
  const useJalali = options.jalali !== undefined ? Boolean(options.jalali) : _defaultJalali;
  let timeStr = '';
  try {
    timeStr = d.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Tehran',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      ...(options.seconds ? { second: '2-digit' } : {}),
    });
  } catch {
    const td = new Date(d.getTime() + 3.5 * 3600 * 1000);
    timeStr = `${String(td.getUTCHours()).padStart(2, '0')}:${String(td.getUTCMinutes()).padStart(2, '0')}`;
  }
  if (options.raw) return timeStr;
  return ltrToken(useJalali ? toPersianDigits(timeStr) : timeStr);
}

export function formatDateTimeCompact(timestamp, options = {}) {
  if (!timestamp) return 'نامشخص';
  const t = formatTimeOnly(timestamp, options);
  const d = formatDateOnly(timestamp, options);
  if (t === 'نامشخص' || d === 'نامشخص') return 'نامشخص';
  return `${t} · ${d}`;
}

export function formatDateTimeLines(timestamp, options = {}) {
  return `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(timestamp, options)}`;
}

export function formatDate(timestamp, options = {}) {
  return formatDateTimeCompact(timestamp, options);
}

export function getTehranTime(dateInput = new Date()) {
  let target = dateInput instanceof Date
    ? dateInput
    : new Date(toUnixSec(dateInput, Math.floor(Date.now() / 1000)) * 1000);
  if (Number.isNaN(target.getTime())) target = new Date();

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Tehran',
      hourCycle: 'h23',
      hour: 'numeric',
      minute: 'numeric',
    }).formatToParts(target);
    const h = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    const m = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
    return {
      hour: h,
      minute: m,
      timeStr: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    };
  } catch {
    const td = new Date(target.getTime() + 3.5 * 3600 * 1000);
    const h = td.getUTCHours();
    const m = td.getUTCMinutes();
    return {
      hour: h,
      minute: m,
      timeStr: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    };
  }
}

export function getTehranDateKey(dateInput = new Date()) {
  try {
    const target = dateInput instanceof Date
      ? dateInput
      : new Date(toUnixSec(dateInput, Math.floor(Date.now() / 1000)) * 1000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(target);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function tehranDayStart(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return 0;
  return Math.floor(new Date(`${dateStr}T00:00:00+03:30`).getTime() / 1000);
}

export function tehranDayEnd(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return 0;
  return Math.floor(new Date(`${dateStr}T23:59:59+03:30`).getTime() / 1000);
}

export function sleep(ms) {
  if (typeof setTimeout === 'function') {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  return Promise.resolve();
}
