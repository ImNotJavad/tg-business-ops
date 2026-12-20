// tgcloud/lib/data/rules.js: Cached loaders & CRUD for saved_macros, faq_rules, and keyword_watchlist.
import { db } from 'sdk';
import { eq } from 'sdk/db';
import { savedMacros, faqRules, keywordWatchlist } from '../../schema.js';
import { normalizePersianText, cleanWordArgument } from '../core/persian.js';
import { getSetting, setSetting } from './settings.js';
import { cacheGet, cacheSet, cacheDel } from './cache.js';
import { insertActivityLog } from './activity.js';

const CACHE_TTL_SEC = 300;
const KEY_MACROS = 'rules:macros:enabled';
const KEY_FAQ = 'rules:faq:enabled';
const KEY_WATCHLIST = 'rules:watchlist:all';

export async function invalidateMacrosCache() { await cacheDel(KEY_MACROS); }
export async function invalidateFaqCache() { await cacheDel(KEY_FAQ); }
export async function invalidateWatchlistCache() { await cacheDel(KEY_WATCHLIST); }

export async function getEnabledMacrosCached() {
  const hit = await cacheGet(KEY_MACROS);
  if (Array.isArray(hit)) return hit;
  const rows = await db.select({
    id: savedMacros.id,
    trigger: savedMacros.trigger,
    title: savedMacros.title,
    content: savedMacros.content,
    mediaType: savedMacros.mediaType,
    fileId: savedMacros.fileId,
    isEnabled: savedMacros.isEnabled,
  })
    .from(savedMacros)
    .where(eq(savedMacros.isEnabled, true))
    .orderBy(savedMacros.id)
    .all();
  await cacheSet(KEY_MACROS, rows, CACHE_TTL_SEC);
  return rows;
}

export async function seedDefaultMacros() {
  try {
    const alreadySeeded = await getSetting('default_macros_seeded', '');
    if (alreadySeeded === 'true') return;

    const total = await db.$count(savedMacros);
    if (total === 0) {
      await db.insert(savedMacros).values([
        {
          trigger: '!کارت',
          title: 'شماره کارت بانکی',
          content: '💳 <b>شماره کارت جهت واریز:</b>\n<code>0000-0000-0000-0000</code>\nبه نام صاحب حساب (این متن را در پنل وب ویرایش کنید)',
          isEnabled: true,
        },
        {
          trigger: '!شبا',
          title: 'شماره شبا بانکی',
          content: '🏦 <b>شماره شبا بانکی:</b>\n<code>IR000000000000000000000000</code>',
          isEnabled: true,
        },
        {
          trigger: '!سلام',
          title: 'پیام خوش‌آمدگویی',
          content: 'سلام و درود! روزتون بخیر 🌸\nچطور می‌تونم کمکتون کنم؟',
          isEnabled: true,
        },
        {
          trigger: '!آدرس',
          title: 'آدرس دفتر و موقعیت',
          content: '📍 <b>آدرس دفتر:</b>\nنشانی نمونه: خیابان نمونه، پلاک ۱ (این متن را در پنل وب ویرایش کنید)',
          isEnabled: true,
        },
      ]).onConflictDoNothing().run();
      await invalidateMacrosCache();
    }
    await setSetting('default_macros_seeded', 'true');
  } catch (err) {
    console.warn('seedDefaultMacros notice:', err.message);
  }
}

export async function getEnabledFaqRulesCached() {
  const hit = await cacheGet(KEY_FAQ);
  if (Array.isArray(hit)) return hit;
  const rows = await db.select({
    id: faqRules.id,
    keyword: faqRules.keyword,
    replyText: faqRules.replyText,
    mediaType: faqRules.mediaType,
    fileId: faqRules.fileId,
    mode: faqRules.mode,
    isEnabled: faqRules.isEnabled,
  })
    .from(faqRules)
    .where(eq(faqRules.isEnabled, true))
    .all();
  rows.sort((a, b) => String(b.keyword || '').length - String(a.keyword || '').length);
  await cacheSet(KEY_FAQ, rows, CACHE_TTL_SEC);
  return rows;
}

export async function addFaqRule(keywordInput, replyTextInput, modeInput = 'ask', mediaOptions = {}) {
  const keyword = String(keywordInput || '').trim();
  const mediaType = mediaOptions?.mediaType || 'text';
  const fileId = mediaOptions?.fileId || null;
  const fileUniqueId = mediaOptions?.fileUniqueId || null;
  const replyText = String(replyTextInput || '').trim();
  const mode = String(modeInput || 'ask').toLowerCase() === 'auto' ? 'auto' : 'ask';

  if (!keyword) return { success: false, error: 'INVALID_KEYWORD' };
  if (mediaType === 'text' && !replyText) return { success: false, error: 'INVALID_CONTENT' };
  if (mediaType !== 'text' && !fileId) return { success: false, error: 'INVALID_MEDIA' };

  const existing = await db.select({ id: faqRules.id }).from(faqRules).where(eq(faqRules.keyword, keyword)).get();
  if (existing) {
    const updatedRows = await db.update(faqRules)
      .set({ replyText, mediaType, fileId, fileUniqueId, mode, isEnabled: true })
      .where(eq(faqRules.id, existing.id))
      .returning();
    const [totalCount] = await Promise.all([
      db.$count(faqRules),
      invalidateFaqCache(),
      insertActivityLog('faq_update', `ویرایش قانون منشی FAQ: ${keyword} [${mode}]`),
    ]);
    return { success: true, item: updatedRows?.[0] || null, isUpdate: true, totalCount };
  }

  const createdRows = await db.insert(faqRules).values({
    keyword,
    replyText,
    mediaType,
    fileId,
    fileUniqueId,
    mode,
    isEnabled: true,
  }).returning();

  const [totalCount] = await Promise.all([
    db.$count(faqRules),
    invalidateFaqCache(),
    insertActivityLog('faq_add', `افزودن قانون جدید منشی FAQ: ${keyword} [${mode}]`),
  ]);
  return { success: true, item: createdRows?.[0] || null, isUpdate: false, totalCount };
}

export async function deleteFaqRule(keywordOrId) {
  const raw = String(keywordOrId || '').trim();
  if (!raw) return { success: false, error: 'EMPTY' };

  let item = null;
  const numId = parseInt(raw, 10);
  if (!Number.isNaN(numId) && String(numId) === raw) {
    const deletedRows = await db.delete(faqRules).where(eq(faqRules.id, numId)).returning();
    item = deletedRows?.[0] || null;
  }
  if (!item) {
    const deletedRows = await db.delete(faqRules).where(eq(faqRules.keyword, raw)).returning();
    item = deletedRows?.[0] || null;
  }
  if (!item) return { success: false, error: 'NOT_FOUND' };

  const [totalCount] = await Promise.all([
    db.$count(faqRules),
    invalidateFaqCache(),
    insertActivityLog('faq_delete', `حذف قانون منشی FAQ: ${item.keyword}`),
  ]);
  return { success: true, item, totalCount };
}

export async function toggleFaqRule(id) {
  const item = await db.select().from(faqRules).where(eq(faqRules.id, id)).get();
  if (!item) return { success: false, error: 'NOT_FOUND' };

  const newState = !item.isEnabled;
  await Promise.all([
    db.update(faqRules).set({ isEnabled: newState }).where(eq(faqRules.id, id)).run(),
    invalidateFaqCache(),
  ]);
  return { success: true, item: { ...item, isEnabled: newState } };
}

export async function getWatchedKeywordsCached() {
  const hit = await cacheGet(KEY_WATCHLIST);
  if (Array.isArray(hit)) return hit;
  const rows = await db.select({ keyword: keywordWatchlist.keyword }).from(keywordWatchlist).all();
  const normalized = rows
    .map(w => ({ raw: w.keyword, norm: normalizePersianText(w.keyword).toLowerCase() }))
    .filter(w => Boolean(w.norm));
  await cacheSet(KEY_WATCHLIST, normalized, CACHE_TTL_SEC);
  return normalized;
}

export async function matchKeywords(text) {
  if (!text) return [];
  const words = await getWatchedKeywordsCached();
  if (!words.length) return [];

  const normText = normalizePersianText(text).toLowerCase();
  const matched = [];
  for (const w of words) {
    if (w.norm && normText.includes(w.norm)) {
      matched.push(w.raw);
    }
  }
  return matched;
}

export async function addWatchedKeyword(keyword) {
  const clean = cleanWordArgument(keyword);
  if (!clean) return { success: false, error: 'EMPTY' };
  const normClean = normalizePersianText(clean).toLowerCase();
  const all = await db.select().from(keywordWatchlist).all();
  const existing = all.find(w => normalizePersianText(w.keyword).toLowerCase() === normClean);
  if (existing) {
    return { success: false, error: 'EXISTS', keyword: existing.keyword, id: existing.id };
  }
  const insertedRows = await db.insert(keywordWatchlist).values({ keyword: clean }).onConflictDoNothing().returning();
  const item = insertedRows?.[0] || await db.select().from(keywordWatchlist).where(eq(keywordWatchlist.keyword, clean)).get();
  await invalidateWatchlistCache();
  return { success: true, item, totalCount: all.length + 1, keyword: clean };
}

export async function removeWatchedKeyword(keywordOrId) {
  const arg = cleanWordArgument(keywordOrId);
  if (!arg) return { success: false, error: 'EMPTY' };
  if (/^\d+$/.test(arg)) {
    const deletedRows = await db.delete(keywordWatchlist).where(eq(keywordWatchlist.id, Number(arg))).returning();
    const row = deletedRows?.[0] || null;
    if (row) {
      const [totalCount] = await Promise.all([db.$count(keywordWatchlist), invalidateWatchlistCache()]);
      return { success: true, item: row, totalCount, keyword: row.keyword };
    }
  }
  const normArg = normalizePersianText(arg).toLowerCase();
  const all = await db.select().from(keywordWatchlist).all();
  const row = all.find(w => normalizePersianText(w.keyword).toLowerCase() === normArg);
  if (!row) return { success: false, error: 'NOT_FOUND', input: arg };
  await Promise.all([
    db.delete(keywordWatchlist).where(eq(keywordWatchlist.id, row.id)).run(),
    invalidateWatchlistCache(),
  ]);
  return { success: true, item: row, totalCount: Math.max(0, all.length - 1), keyword: row.keyword };
}

export async function updateWatchedKeyword(oldKeywordOrId, newKeyword) {
  const oldArg = cleanWordArgument(oldKeywordOrId);
  const newClean = cleanWordArgument(newKeyword);
  if (!oldArg || !newClean) return { success: false, error: 'EMPTY' };

  const all = await db.select().from(keywordWatchlist).all();
  let row = null;
  if (/^\d+$/.test(oldArg)) {
    const targetId = Number(oldArg);
    row = all.find(w => w.id === targetId) || null;
  }
  if (!row) {
    const normOld = normalizePersianText(oldArg).toLowerCase();
    row = all.find(w => normalizePersianText(w.keyword).toLowerCase() === normOld) || null;
  }
  if (!row) return { success: false, error: 'NOT_FOUND', input: oldArg };

  const normNew = normalizePersianText(newClean).toLowerCase();
  const conflict = all.find(w => w.id !== row.id && normalizePersianText(w.keyword).toLowerCase() === normNew);
  if (conflict) return { success: false, error: 'CONFLICT', keyword: conflict.keyword, id: conflict.id };

  await Promise.all([
    db.update(keywordWatchlist).set({ keyword: newClean }).where(eq(keywordWatchlist.id, row.id)).run(),
    invalidateWatchlistCache(),
  ]);
  return { success: true, oldKeyword: row.keyword, newKeyword: newClean, id: row.id };
}
