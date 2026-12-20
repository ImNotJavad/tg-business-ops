// tgcloud/lib/core/persian.js: Persian/Arabic normalization & safe SQL LIKE pattern builder.

export function normalizePersianText(str) {
  if (!str) return '';
  return String(str)
    .replace(/\u064A/g, '\u06CC') // Arabic Yeh -> Persian Yeh
    .replace(/\u0643/g, '\u06A9') // Arabic Kaf -> Persian Kaf
    .replace(/\u0626/g, '\u06CC') // Yeh with Hamza -> Yeh
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // Zero-width chars
    .replace(/[\u064B-\u0652]/g, '') // Diacritics
    .trim();
}

export function cleanWordArgument(str) {
  if (!str) return '';
  return String(str).trim().replace(/^["'«#＃\s]+|["'»\s]+$/g, '').trim();
}

export function escapeLikeTerm(query) {
  return String(query).replace(/[\\%_]/g, '\\$&');
}

export function buildPersianLikePatterns(query) {
  const raw = String(query || '').trim();
  if (!raw) return [];
  const norm = normalizePersianText(raw);
  const arabicVariant = norm.replace(/\u06CC/g, '\u064A').replace(/\u06A9/g, '\u0643');
  const set = new Set([raw, norm, arabicVariant].filter(Boolean));
  return Array.from(set).map(v => `%${escapeLikeTerm(v)}%`);
}
