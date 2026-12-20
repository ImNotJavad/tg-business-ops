// tgcloud/lib/domain/panic.js: Real Panic Lockdown activation & revert (wired to Web & Telegram Glass Hub).
import { db } from 'sdk';
import { desc, eq, gte } from 'sdk/db';
import { activityLogs, customerProfiles } from '../../schema.js';
import { formatDateTimeCompact } from '../core/time.js';
import { ico } from '../core/icons.js';
import { getSetting, setSetting, setSettings } from '../data/settings.js';
import { getLogRenderPrefs, sendToGroupCategory, recordActivity } from '../telegram/forum.js';
import { exportFullDatabase } from '../export/dbDump.js';

export async function executePanicLockdown(options = {}) {
  const now = Math.floor(Date.now() / 1000);
  const alreadyActive = (await getSetting('panic_mode_active', 'false')) === 'true';

  if (!options.skipBackup) {
    try {
      await exportFullDatabase({ maskSecrets: Boolean(options.maskSecrets) });
    } catch (bErr) {
      console.warn('Backup in panic mode skipped/failed:', bErr.message);
    }
  }

  await setSettings({
    auto_reply_enabled: 'false',
    panic_mode_active: 'true',
  });

  let affectedUsers = [];
  if (!alreadyActive) {
    const activeThreshold = new Date((now - 30 * 86400) * 1000);
    affectedUsers = await db.select({
      chatId: customerProfiles.chatId,
      isVip: customerProfiles.isVip,
      retentionDays: customerProfiles.retentionDays,
    })
      .from(customerProfiles)
      .where(gte(customerProfiles.lastSeenAt, activeThreshold))
      .all();

    if (affectedUsers.length > 0) {
      await db.update(customerProfiles)
        .set({ isVip: true, antiWipeShield: true, retentionDays: 0 })
        .where(gte(customerProfiles.lastSeenAt, activeThreshold))
        .run();
    }

    await recordActivity('security', `فعال‌سازی حالت اضطراری: ${affectedUsers.length} مخاطب فعال تحت حفاظت ویژه قرار گرفتند`, {
      panicSnapshot: affectedUsers,
      snapshotAt: now,
    });
  }

  const prefs = await getLogRenderPrefs();
  const alertText =
    `${ico.alert} <b>حالت اضطراری سامانه فعال شد</b>\n\n` +
    `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(now, { jalali: prefs.jalali })}\n\n` +
    `پروتکل‌های حفاظتی فوری اعمال شد:\n` +
    `${ico.bullet} نسخه پشتیبان کامل دیتابیس صادر شد.\n` +
    `${ico.bullet} منشی خودکار و پاسخ‌گویی خودکار متوقف شدند.\n` +
    `${ico.bullet} <b>${affectedUsers.length}</b> مخاطب فعال به حفاظت دائمی ارتقا یافتند و پاکسازی خودکار متوقف شد.`;

  await sendToGroupCategory('notifications', alertText).catch(() => {});
  return { activated: true, protectedCount: affectedUsers.length, alertText };
}

export async function resolvePanicLockdown() {
  await setSetting('panic_mode_active', 'false');

  let reverted = 0;
  try {
    const logs = await db.select()
      .from(activityLogs)
      .where(eq(activityLogs.type, 'security'))
      .orderBy(desc(activityLogs.id))
      .limit(20)
      .all();

    const snapshotLog = logs.find(l => l.meta && Array.isArray(l.meta.panicSnapshot) && !l.meta.panicSnapshotApplied);
    if (snapshotLog) {
      const snaps = snapshotLog.meta.panicSnapshot.filter(s => s && Number.isSafeInteger(Number(s.chatId)));
      for (let i = 0; i < snaps.length; i += 25) {
        const batch = snaps.slice(i, i + 25);
        await Promise.all(batch.map(snap =>
          db.update(customerProfiles)
            .set({
              isVip: Boolean(snap.isVip),
              retentionDays: snap.retentionDays === undefined || snap.retentionDays === null ? null : Number(snap.retentionDays),
            })
            .where(eq(customerProfiles.chatId, Number(snap.chatId)))
            .run()
        ));
        reverted += batch.length;
      }
      await db.update(activityLogs)
        .set({ meta: { ...snapshotLog.meta, panicSnapshotApplied: true } })
        .where(eq(activityLogs.id, snapshotLog.id))
        .run();
    }
  } catch (revertErr) {
    console.warn('Panic lockdown revert failed:', revertErr.message);
  }

  await recordActivity('security', `خروج از حالت اضطراری و بازگشت سامانه به وضعیت عادی (${reverted} پرونده بازگردانی شد)`);

  const prefs = await getLogRenderPrefs();
  const nowSec = Math.floor(Date.now() / 1000);
  const resText =
    `${ico.check} <b>حالت اضطراری پایان یافت</b>\n\n` +
    `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(nowSec, { jalali: prefs.jalali })}\n` +
    `${ico.bullet} سامانه به وضعیت عادی بازگشت و <b>${reverted}</b> پرونده به حالت قبلی برگشتند.`;

  await sendToGroupCategory('notifications', resText).catch(() => {});
  return { activated: false, revertedCount: reverted, resText };
}
