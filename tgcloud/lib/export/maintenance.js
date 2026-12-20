// tgcloud/lib/export/maintenance.js: Integrity checks, vacuum/optimize, scoped resets, and customer purge.
import { db } from 'sdk';
import { eq, like, lt, notInArray, or, sql } from 'sdk/db';
import {
  businessMessages,
  messageEdits,
  customerProfiles,
  identityHistory,
  customerReminders,
  savedMacros,
  faqRules,
  scheduledDeletions,
  keywordWatchlist,
  dailyStats,
  botSettings,
  activityLogs,
  spamRadarState,
} from '../../schema.js';
import { OWNER_ID, DEFAULT_SETTINGS } from '../core/config.js';
import { formatDateOnly, formatTimeOnly } from '../core/time.js';
import { ico } from '../core/icons.js';
import { invalidateSettingsCache, setSetting, setSettings } from '../data/settings.js';
import { invalidateFaqCache, invalidateMacrosCache, invalidateWatchlistCache } from '../data/rules.js';
import { sendToGroupCategory, recordActivity } from '../telegram/forum.js';

export async function checkDatabaseIntegrity() {
  try {
    const [tableList, msgAgg, users, edits, reminders, macros, faq, schedCount, logs] = await Promise.all([
      db.all(sql`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';`),
      db.get(sql`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN is_deleted = 1 THEN 1 ELSE 0 END), 0) AS deleted, COALESCE(SUM(CASE WHEN is_protected_or_timed = 1 THEN 1 ELSE 0 END), 0) AS timed FROM business_messages`),
      db.$count(customerProfiles),
      db.$count(messageEdits),
      db.$count(customerReminders),
      db.$count(savedMacros),
      db.$count(faqRules),
      db.$count(scheduledDeletions),
      db.$count(activityLogs),
    ]);

    const tableNames = tableList.map(t => t.name);
    let quickCheckOk = true;
    try {
      const qc = await db.get(sql`PRAGMA quick_check(1)`);
      const qcVal = qc ? Object.values(qc)[0] : 'ok';
      if (qcVal && String(qcVal).toLowerCase() !== 'ok') quickCheckOk = false;
    } catch {}

    const counts = {
      users,
      messages: Number(msgAgg?.total) || 0,
      edits,
      deleted: Number(msgAgg?.deleted) || 0,
      timed: Number(msgAgg?.timed) || 0,
      reminders,
      macros,
      faq,
      scheduledDeletions: schedCount,
      activityLogs: logs,
    };

    const isOk = tableNames.length > 0 && quickCheckOk;
    return {
      isOk,
      status: isOk ? 'ok (تمام جداول و شاخص‌ها فعال و یکپارچه هستند)' : 'warning',
      counts,
      tables: tableNames,
      timestamp: Math.floor(Date.now() / 1000),
    };
  } catch (err) {
    console.error('checkDatabaseIntegrity error:', err.message);
    return { isOk: false, status: err.message, counts: {}, timestamp: Math.floor(Date.now() / 1000) };
  }
}

export async function vacuumDatabase() {
  try {
    const now = Math.floor(Date.now() / 1000);
    const purge = await db.delete(scheduledDeletions).where(notInArray(scheduledDeletions.status, ['pending'])).run();
    const purged = purge.rowsAffected ?? 0;

    let legacyFloodPurged = 0;
    try {
      const floodDel = await db.delete(botSettings)
        .where(or(like(botSettings.key, 'flood_%'), eq(botSettings.key, 'white_icons_dump')))
        .run();
      legacyFloodPurged = floodDel.rowsAffected ?? 0;
    } catch {}

    try { await db.delete(spamRadarState).where(lt(spamRadarState.updatedAt, now - 3600)).run(); } catch {}
    try { await db.run(sql`PRAGMA optimize`); } catch {}

    invalidateSettingsCache();
    await Promise.all([invalidateMacrosCache(), invalidateFaqCache(), invalidateWatchlistCache()]);

    const extraNote = legacyFloodPurged > 0 ? ` و ${legacyFloodPurged} کلید موقت ضداسپم` : '';
    await recordActivity('maintenance', `بهینه‌سازی پایگاه داده و پاکسازی صف حذف‌های زمان‌بندی‌شده (${purged} رکورد${extraNote})`);
    return { success: true, message: `✅ بهینه‌سازی دیتابیس انجام شد: ${purged} رکورد قدیمی صف${extraNote} پاکسازی و شاخص‌ها بهینه گردیدند.` };
  } catch (err) {
    console.error('vacuumDatabase error:', err.message);
    return { success: false, message: `❌ خطا در بهینه‌سازی: ${err.message}` };
  }
}

export async function resetDatabase(scope = 'messages') {
  if (scope === 'messages') {
    const [msgCount, editCount, schedCount] = await Promise.all([
      db.$count(businessMessages),
      db.$count(messageEdits),
      db.$count(scheduledDeletions),
    ]);
    await Promise.all([
      db.delete(businessMessages).run(),
      db.delete(messageEdits).run(),
      db.delete(scheduledDeletions).run(),
      db.update(customerProfiles).set({
        totalMessages: 0,
        totalEdits: 0,
        totalDeleted: 0,
        totalTimedMedia: 0,
        totalReactions: 0,
        recentDeleteTimestamps: [],
      }).run(),
      db.update(dailyStats).set({
        messages: 0,
        edits: 0,
        deleted: 0,
        vaulted: 0,
        bytes: 0,
      }).run().catch(() => {}),
    ]);
    const summary =
      `${ico.check} <b>پاکسازی پیام‌ها و فایل‌ها با موفقیت انجام شد:</b>\n` +
      `${ico.bullet} پیام‌های بایگانی حذف‌شده: <b>${msgCount}</b> · ادیت‌ها: <b>${editCount}</b> · صف زماندار: <b>${schedCount}</b>`;
    await recordActivity('reset', `پاکسازی پیام‌ها و رسانه‌ها (${msgCount} پیام، ${editCount} ادیت)`);
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد ریست پیام‌ها</b>\n\n${summary}`);
    return summary;
  }

  if (scope === 'crm') {
    const [crmCount, identCount, remCount] = await Promise.all([
      db.$count(customerProfiles),
      db.$count(identityHistory),
      db.$count(customerReminders),
    ]);
    await Promise.all([
      db.delete(customerProfiles).run(),
      db.delete(identityHistory).run(),
      db.delete(customerReminders).run(),
      db.delete(spamRadarState).run().catch(() => {}),
    ]);
    const summary =
      `${ico.check} <b>پاکسازی پرونده مخاطبان با موفقیت انجام شد:</b>\n` +
      `${ico.bullet} پرونده‌ها: <b>${crmCount}</b> · هویت: <b>${identCount}</b> · یادآورها: <b>${remCount}</b>`;
    await recordActivity('reset', `پاکسازی کلیه پرونده‌های مشتریان (${crmCount} پرونده)`);
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد ریست مخاطبان</b>\n\n${summary}`);
    return summary;
  }

  if (scope === 'rules') {
    const [kwCount, macroCount, faqCount] = await Promise.all([
      db.$count(keywordWatchlist),
      db.$count(savedMacros),
      db.$count(faqRules),
    ]);
    await Promise.all([
      db.delete(keywordWatchlist).run(),
      db.delete(savedMacros).run(),
      db.delete(faqRules).run(),
      setSetting('default_macros_seeded', 'true'),
      invalidateMacrosCache(),
      invalidateFaqCache(),
      invalidateWatchlistCache(),
    ]);
    const summary =
      `${ico.check} <b>پاکسازی رادار، ماکروها و قوانین منشی با موفقیت انجام شد:</b>\n` +
      `${ico.bullet} دیده‌بان: <b>${kwCount}</b> · ماکروها: <b>${macroCount}</b> · قوانین منشی: <b>${faqCount}</b>`;
    await recordActivity('reset', `پاکسازی قوانین و رادار (${kwCount} واژه، ${macroCount} ماکرو، ${faqCount} قانون)`);
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد ریست قوانین و رادار</b>\n\n${summary}`);
    return summary;
  }

  if (scope === 'logs') {
    const logCount = await db.$count(activityLogs);
    await db.delete(activityLogs).run();
    const summary = `${ico.check} <b>پاکسازی لاگ‌های فعالیت با موفقیت انجام شد:</b> <b>${logCount}</b> رویداد`;
    await recordActivity('reset', `پاکسازی کلیه لاگ‌های فعالیت سامانه (${logCount} رویداد)`);
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد ریست لاگ‌ها</b>\n\n${summary}`);
    return summary;
  }

  if (scope === 'settings') {
    const resetEntries = Object.entries(DEFAULT_SETTINGS)
      .filter(([key]) => key !== 'log_group_id' && key !== 'log_group_title' && !key.startsWith('cat_topic_'));
    await setSettings(resetEntries);
    const summary = `${ico.check} <b>تنظیمات عمومی سامانه با موفقیت به مقادیر اولیه بازنشانی شدند.</b>`;
    await recordActivity('reset', 'بازنشانی تمامی تنظیمات عمومی سامانه به حالت اولیه');
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد بازنشانی تنظیمات</b>\n\n${summary}`);
    return summary;
  }

  if (scope === 'all' || scope === 'full') {
    const [msgCount, editCount, schedCount, crmCount, kwCount, macroCount, faqCount, logCount] = await Promise.all([
      db.$count(businessMessages),
      db.$count(messageEdits),
      db.$count(scheduledDeletions),
      db.$count(customerProfiles),
      db.$count(keywordWatchlist),
      db.$count(savedMacros),
      db.$count(faqRules),
      db.$count(activityLogs),
    ]);
    await Promise.all([
      db.delete(businessMessages).run(),
      db.delete(messageEdits).run(),
      db.delete(scheduledDeletions).run(),
      db.delete(customerProfiles).run(),
      db.delete(identityHistory).run(),
      db.delete(customerReminders).run(),
      db.delete(keywordWatchlist).run(),
      db.delete(savedMacros).run(),
      db.delete(faqRules).run(),
      db.delete(dailyStats).run().catch(() => {}),
      db.delete(spamRadarState).run().catch(() => {}),
      db.delete(activityLogs).run(),
    ]);
    const resetEntries = Object.entries(DEFAULT_SETTINGS)
      .filter(([key]) => key !== 'log_group_id' && key !== 'log_group_title' && !key.startsWith('cat_topic_'));
    resetEntries.push(['default_macros_seeded', 'true']);
    await setSettings(resetEntries);
    await vacuumDatabase();

    const summary =
      `${ico.check} <b>ریست فکتوری کامل سامانه با موفقیت انجام شد:</b>\n` +
      `${ico.bullet} پیام‌ها: <b>${msgCount}</b> · ویرایش‌ها: <b>${editCount}</b> · صف: <b>${schedCount}</b> · پرونده‌ها: <b>${crmCount}</b> · قوانین: <b>${kwCount + macroCount + faqCount}</b> · لاگ: <b>${logCount}</b>\n` +
      `<i>شناسه ادمین (${OWNER_ID}) و پیوند سوپرگروه حفظ گردید.</i>`;
    await recordActivity('reset', `ریست فکتوری کامل سامانه (${msgCount} پیام، ${crmCount} پرونده)`);
    await sendToGroupCategory('maintenance', `${ico.alert} <b>رویداد ریست فکتوری کامل سامانه</b>\n\n${summary}`);
    return summary;
  }

  throw new Error('محدوده ریست مشخص نشده است.');
}

export async function purgeCustomerData(chatId, options = {}) {
  const uid = Number(chatId);
  const profile = await db.select({ chatId: customerProfiles.chatId }).from(customerProfiles).where(eq(customerProfiles.chatId, uid)).get();
  if (!profile) return { success: false, error: 'NOT_FOUND' };

  const [deletedMsgs, deletedEdits, deletedSched, deletedIdent, deletedRems] = await Promise.all([
    db.$count(businessMessages, eq(businessMessages.chatId, uid)),
    db.$count(messageEdits, eq(messageEdits.chatId, uid)),
    db.$count(scheduledDeletions, eq(scheduledDeletions.chatId, uid)),
    db.$count(identityHistory, eq(identityHistory.chatId, uid)),
    db.$count(customerReminders, eq(customerReminders.chatId, uid)),
  ]);

  const profileReset = {
    totalMessages: 0,
    totalEdits: 0,
    totalDeleted: 0,
    totalTimedMedia: 0,
    totalReactions: 0,
    recentDeleteTimestamps: [],
    identityHistory: [],
  };
  if (!options.keepNotesAndTags) {
    profileReset.notes = null;
    profileReset.tags = [];
  }

  await Promise.all([
    db.delete(businessMessages).where(eq(businessMessages.chatId, uid)).run(),
    db.delete(messageEdits).where(eq(messageEdits.chatId, uid)).run(),
    db.delete(scheduledDeletions).where(eq(scheduledDeletions.chatId, uid)).run(),
    db.delete(identityHistory).where(eq(identityHistory.chatId, uid)).run(),
    db.delete(customerReminders).where(eq(customerReminders.chatId, uid)).run(),
    db.delete(spamRadarState).where(eq(spamRadarState.chatId, uid)).run().catch(() => {}),
    db.update(customerProfiles).set(profileReset).where(eq(customerProfiles.chatId, uid)).run(),
  ]);

  if (!options.silent) {
    const nowSec = Math.floor(Date.now() / 1000);
    await recordActivity('cleanup', `پاکسازی گزینشی سوابق مخاطب ${uid}: ${deletedMsgs} پیام، ${deletedEdits} ویرایش، ${deletedSched} زمان‌بندی، ${deletedIdent} هویت و ${deletedRems} یادآور.`);
    await sendToGroupCategory(
      'maintenance',
      `${ico.clean} <b>پاکسازی گزینشی سوابق مخاطب</b> <code>${uid}</code>\n` +
      `${ico.bullet} پیام‌ها: <code>${deletedMsgs}</code> · ویرایش‌ها: <code>${deletedEdits}</code> · هویت: <code>${deletedIdent}</code>\n` +
      `${ico.clock} ${formatTimeOnly(nowSec)} · ${formatDateOnly(nowSec)}`
    ).catch(() => {});
  }

  return { success: true, deletedMsgs, deletedEdits, deletedIdent, deletedRems };
}
