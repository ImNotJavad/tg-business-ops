// tgcloud/lib/domain/housekeeping.js: Scheduled deletions, retention cleanup, watchdog, briefing & distributed sweep locks.
import { db, api } from 'sdk';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, like, lt, lte, ne, notInArray, or, sql } from 'sdk/db';
import {
  activityLogs,
  botSettings,
  businessConnections,
  businessMessages,
  customerProfiles,
  customerReminders,
  dailyStats,
  messageEdits,
  scheduledDeletions,
  spamRadarState,
} from '../../schema.js';
import { OWNER_ID } from '../core/config.js';
import { formatPvLink, formatRtlHtml, ltrToken } from '../core/format.js';
import { formatDateTimeCompact, getTehranDateKey } from '../core/time.js';
import { ico } from '../core/icons.js';
import { cacheAdd } from '../data/cache.js';
import { getSetting, getSettingsMap, setSetting, setSettings } from '../data/settings.js';
import { seedDefaultMacros } from '../data/rules.js';
import { checkPendingReminders } from './reminders.js';
import { exportFullDatabase } from '../export/dbDump.js';

export async function processScheduledDeletions() {
  try {
    const now = Math.floor(Date.now() / 1000);
    const due = await db.select({
      id: scheduledDeletions.id,
      messageId: scheduledDeletions.messageId,
      connectionId: scheduledDeletions.connectionId,
    })
      .from(scheduledDeletions)
      .where(and(eq(scheduledDeletions.status, 'pending'), lte(scheduledDeletions.deleteAt, now)))
      .orderBy(asc(scheduledDeletions.deleteAt))
      .limit(20)
      .all();
    if (!due.length) return;

    const doneIds = [];
    const failedIds = [];
    for (const item of due) {
      if (!item.connectionId) {
        failedIds.push(item.id);
        continue;
      }
      try {
        await api.deleteBusinessMessages({
          business_connection_id: item.connectionId,
          message_ids: [item.messageId],
        });
        doneIds.push(item.id);
      } catch (delErr) {
        console.warn(`Scheduled deletion failed for msg ${item.messageId}:`, delErr.message);
        failedIds.push(item.id);
      }
    }

    const updates = [];
    if (doneIds.length > 0) {
      updates.push(db.update(scheduledDeletions).set({ status: 'done' }).where(inArray(scheduledDeletions.id, doneIds)).run());
    }
    if (failedIds.length > 0) {
      updates.push(db.update(scheduledDeletions).set({ status: 'failed' }).where(inArray(scheduledDeletions.id, failedIds)).run());
    }
    if (updates.length > 0) await Promise.all(updates);
  } catch (err) {
    console.error('processScheduledDeletions error:', err);
  }
}

export async function cleanupOldMessages() {
  try {
    const settings = await getSettingsMap();
    // Respect Panic Mode lockdown: never prune archived messages while in panic mode!
    if (settings.panic_mode_active === 'true') {
      return { deletedMessages: 0, deletedEdits: 0, skippedPanic: true };
    }

    const defaultDays = parseInt(settings.default_retention_days || '3', 10);
    const now = Math.floor(Date.now() / 1000);

    const specialUsers = await db.select({
      chatId: customerProfiles.chatId,
      isVip: customerProfiles.isVip,
      retentionDays: customerProfiles.retentionDays,
    })
      .from(customerProfiles)
      .where(or(eq(customerProfiles.isVip, true), isNotNull(customerProfiles.retentionDays)))
      .all();

    let totalDeletedMessages = 0;
    let totalDeletedEdits = 0;

    for (const cu of specialUsers) {
      if (cu.isVip || !cu.retentionDays || cu.retentionDays <= 0) continue;
      const userThreshold = now - (cu.retentionDays * 86400);
      const [resM, resE] = await Promise.all([
        db.delete(businessMessages)
          .where(and(
            eq(businessMessages.chatId, cu.chatId),
            lt(businessMessages.date, userThreshold),
            eq(businessMessages.isProtectedOrTimed, false)
          ))
          .run(),
        db.delete(messageEdits)
          .where(and(
            eq(messageEdits.chatId, cu.chatId),
            lt(messageEdits.editDate, userThreshold),
            sql`NOT EXISTS (
              SELECT 1 FROM business_messages bm
              WHERE bm.chat_id = message_edits.chat_id
                AND bm.message_id = message_edits.message_id
                AND bm.is_protected_or_timed = 1
            )`
          ))
          .run(),
      ]);
      totalDeletedMessages += resM.rowsAffected ?? 0;
      totalDeletedEdits += resE.rowsAffected ?? 0;
    }

    if (defaultDays > 0) {
      const defaultThreshold = now - (defaultDays * 86400);
      const [resMsgs, resEdits] = await Promise.all([
        db.delete(businessMessages)
          .where(and(
            lt(businessMessages.date, defaultThreshold),
            eq(businessMessages.isProtectedOrTimed, false),
            sql`NOT EXISTS (
              SELECT 1 FROM customer_profiles cp
              WHERE cp.chat_id = business_messages.chat_id
                AND (cp.is_vip = 1 OR cp.retention_days IS NOT NULL)
            )`
          ))
          .run(),
        db.delete(messageEdits)
          .where(and(
            lt(messageEdits.editDate, defaultThreshold),
            sql`NOT EXISTS (
              SELECT 1 FROM customer_profiles cp
              WHERE cp.chat_id = message_edits.chat_id
                AND (cp.is_vip = 1 OR cp.retention_days IS NOT NULL)
            )`,
            sql`NOT EXISTS (
              SELECT 1 FROM business_messages bm
              WHERE bm.chat_id = message_edits.chat_id
                AND bm.message_id = message_edits.message_id
                AND bm.is_protected_or_timed = 1
            )`
          ))
          .run(),
      ]);
      totalDeletedMessages += resMsgs.rowsAffected ?? 0;
      totalDeletedEdits += resEdits.rowsAffected ?? 0;
    }

    const logCutoff = new Date((now - 90 * 86400) * 1000);
    await Promise.allSettled([
      db.delete(scheduledDeletions)
        .where(and(ne(scheduledDeletions.status, 'pending'), lt(scheduledDeletions.deleteAt, now - 7 * 86400)))
        .run(),
      db.delete(spamRadarState).where(lt(spamRadarState.updatedAt, now - 3600)).run(),
      db.delete(botSettings).where(or(like(botSettings.key, 'flood_%'), eq(botSettings.key, 'white_icons_dump'))).run(),
      db.delete(activityLogs).where(and(lt(activityLogs.createdAt, logCutoff), notInArray(activityLogs.type, ['security']))).run(),
    ]);

    try {
      const backupDays = parseInt(await getSetting('auto_backup_days', '7'), 10);
      const lastBackup = Number(await getSetting('last_full_backup_at', '0')) || 0;
      if (Number.isFinite(backupDays) && backupDays > 0 && now - lastBackup >= backupDays * 86400) {
        await setSetting('last_full_backup_at', String(now));
        await exportFullDatabase().catch((bkErr) => console.warn('Auto backup failed:', bkErr.message));
      }
    } catch {}

    return { deletedMessages: totalDeletedMessages, deletedEdits: totalDeletedEdits };
  } catch (err) {
    console.error('cleanupOldMessages error:', err);
    return { deletedMessages: 0, deletedEdits: 0 };
  }
}

export async function runWatchdog(hasVerifiedConn = false) {
  try {
    if (!hasVerifiedConn) {
      const activeConn = await db.select({ id: businessConnections.id })
        .from(businessConnections)
        .where(eq(businessConnections.isEnabled, true))
        .limit(1)
        .get();
      if (!activeConn) return;
    }

    const nowS = Math.floor(Date.now() / 1000);
    const settings = await getSettingsMap();
    const adminChatId = Number(settings.admin_chat_id) || OWNER_ID;
    const lastAct = Number(settings.watchdog_last_activity || '0') || 0;
    const alertSent = settings.watchdog_alert_sent === 'true';

    if (lastAct > 0 && nowS - lastAct > 6 * 3600 && !alertSent) {
      await setSetting('watchdog_alert_sent', 'true');
      const hours = Math.floor((nowS - lastAct) / 3600);
      if (OWNER_ID > 0 && adminChatId > 0) {
        await api.sendMessage({
          chat_id: adminChatId,
          text: formatRtlHtml(
            `${ico.warning} <b>هشدار پایشگر سکوت طولانی</b>\n\n` +
            `${ico.bullet} اتصال بیزینس فعال است اما طی <b>${hours} ساعت</b> اخیر هیچ پیامی دریافت نشده است.`
          ),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }).catch(() => {});
      }
    }

    if (nowS - lastAct > 300) {
      if (alertSent) {
        await setSettings({ watchdog_last_activity: String(nowS), watchdog_alert_sent: 'false' });
        if (OWNER_ID > 0 && adminChatId > 0) {
          await api.sendMessage({
            chat_id: adminChatId,
            text: formatRtlHtml(`${ico.check} <b>پایشگر سامانه:</b> جریان پیام‌ها دوباره برقرار شد.`),
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          }).catch(() => {});
        }
      } else {
        await setSetting('watchdog_last_activity', String(nowS));
      }
    }
  } catch (err) {
    console.warn('watchdog failed:', err.message);
  }
}

/**
 * Distributed cross-isolate sweep coordinator using sdk/cache atomic `add`.
 * Prevents cold-start storms where every newly spawned isolate re-runs cleanup/watchdog.
 */
export async function runThrottledSweeps(hasVerifiedConn = false) {
  const tasks = [];
  const [dueDelLock, houseLock, cleanLock] = await Promise.all([
    cacheAdd('sweep:sched_del', 1, 15),
    cacheAdd('sweep:housekeeping', 1, 60),
    cacheAdd('sweep:cleanup', 1, 600),
  ]);

  if (dueDelLock) tasks.push(processScheduledDeletions());
  if (houseLock) {
    tasks.push(seedDefaultMacros());
    tasks.push(runWatchdog(hasVerifiedConn));
    tasks.push(checkPendingReminders());
  }
  if (cleanLock) tasks.push(cleanupOldMessages());

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export async function generateExecutiveBriefing() {
  const now = Math.floor(Date.now() / 1000);
  const thisWeekStart = getTehranDateKey(new Date((now - 6 * 86400) * 1000));
  const prevStart = getTehranDateKey(new Date((now - 13 * 86400) * 1000));
  const weekAgoDate = new Date((now - 7 * 86400) * 1000);

  const [userAgg, msgAgg, totalEdits, totalThreats, pendingReminders, topUsers, topDelUsers, dailyRows, newCustomers] = await Promise.all([
    db.select({
      totalUsers: count(),
      totalVips: sql`COALESCE(SUM(CASE WHEN ${customerProfiles.isVip} = 1 THEN 1 ELSE 0 END), 0)`,
    }).from(customerProfiles).get(),
    db.select({
      totalMsgs: count(),
      totalDel: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
      totalTimed: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isProtectedOrTimed} = 1 THEN 1 ELSE 0 END), 0)`,
    }).from(businessMessages).get(),
    db.$count(messageEdits),
    db.$count(activityLogs, eq(activityLogs.type, 'security')),
    db.$count(customerReminders, eq(customerReminders.status, 'pending')),
    db.select({
      chatId: customerProfiles.chatId,
      firstName: customerProfiles.firstName,
      lastName: customerProfiles.lastName,
      username: customerProfiles.username,
      totalMessages: customerProfiles.totalMessages,
    }).from(customerProfiles).orderBy(desc(customerProfiles.totalMessages)).limit(3).all(),
    db.select({
      chatId: customerProfiles.chatId,
      firstName: customerProfiles.firstName,
      lastName: customerProfiles.lastName,
      username: customerProfiles.username,
      totalMessages: customerProfiles.totalMessages,
      totalDeleted: customerProfiles.totalDeleted,
    }).from(customerProfiles).orderBy(desc(customerProfiles.totalDeleted)).limit(3).all(),
    db.select({ date: dailyStats.date, messages: dailyStats.messages, deleted: dailyStats.deleted })
      .from(dailyStats).where(gte(dailyStats.date, prevStart)).all().catch(() => []),
    db.$count(customerProfiles, gte(customerProfiles.firstSeenAt, weekAgoDate)).catch(() => 0),
  ]);

  const activeList = topUsers.length
    ? topUsers.map((u, i) => `${ico.bullet} <b>${i + 1}.</b> ${formatPvLink(u)} — <b>${u.totalMessages || 0}</b> پیام`).join('\n')
    : `${ico.bullet} <i>داده‌ای ثبت نشده است</i>`;

  const delList = topDelUsers.length
    ? topDelUsers.map((u, i) => {
        const rate = Math.round(((u.totalDeleted || 0) / Math.max(1, u.totalMessages || 1)) * 100);
        return `${ico.bullet} <b>${i + 1}.</b> ${formatPvLink(u)} — <b>${u.totalDeleted || 0}</b> حذف (${ltrToken(`${rate}%`)})`;
      }).join('\n')
    : `${ico.bullet} <i>داده‌ای ثبت نشده است</i>`;

  const sumKey = (list, k) => list.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const thisWeek = dailyRows.filter(r => r.date >= thisWeekStart);
  const prevWeek = dailyRows.filter(r => r.date < thisWeekStart);
  const mNow = sumKey(thisWeek, 'messages');
  const mPrev = sumKey(prevWeek, 'messages');
  const dNow = sumKey(thisWeek, 'deleted');
  const dPrev = sumKey(prevWeek, 'deleted');
  const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 100) : (a > 0 ? 100 : 0));
  const fmtDelta = (a, b) => {
    const v = pct(a, b);
    return ltrToken(`${v >= 0 ? '+' : ''}${v}%`);
  };

  return formatRtlHtml(
    `${ico.chart} <b>گزارش جامع تحلیلی سامانه</b>\n\n` +
    `${ico.clock} <b>زمان صدور:</b> ${formatDateTimeCompact(now)}\n\n` +
    `<b>شاخص‌های کلیدی عملکرد:</b>\n` +
    `${ico.user} کل پرونده‌ها: <b>${Number(userAgg?.totalUsers) || 0}</b> · ویژه VIP: <b>${Number(userAgg?.totalVips) || 0}</b>\n` +
    `${ico.bullet} کل پیام‌ها: <b>${Number(msgAgg?.totalMsgs) || 0}</b> · حذف‌شده: <b>${Number(msgAgg?.totalDel) || 0}</b> · ویرایش: <b>${totalEdits}</b> · زمان‌دار: <b>${Number(msgAgg?.totalTimed) || 0}</b>\n` +
    `${ico.shield} هشدارهای امنیتی: <b>${totalThreats}</b> · یادآورهای فعال: <b>${pendingReminders}</b>\n\n` +
    `<b>مقایسه ۷ روز اخیر نسبت به هفته قبل:</b>\n` +
    `${ico.bullet} پیام‌ها: <b>${mNow}</b> (${fmtDelta(mNow, mPrev)}) · حذف‌شده‌ها: <b>${dNow}</b> (${fmtDelta(dNow, dPrev)}) · مخاطبان جدید: <b>${newCustomers}</b>\n\n` +
    `<b>فعال‌ترین مخاطبان:</b>\n${activeList}\n\n` +
    `<b>بیشترین حذف پیام:</b>\n${delList}`
  );
}
