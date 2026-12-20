// endpoints/systemOps.js: Declarative system settings, RBAC admins, presets, backups, panic mode & group ops.
import { db, EndpointError } from 'sdk';
import { eq, count, sql } from 'sdk/db';
import {
  businessConnections,
  businessMessages,
  messageEdits,
  customerProfiles,
  savedMacros,
  faqRules,
  keywordWatchlist,
  activityLogs,
  secondaryAdmins,
} from '../schema.js';
import { DEFAULT_SETTINGS, OWNER_ID, OWNER_SECRET_SETTING_KEYS, SECRET_MASK } from '../lib/core/config.js';
import { defineEndpoint, parseIntInRange, safeNum } from '../lib/core/endpoint.js';
import { cleanMacroTrigger, formatBytes, parseJsonArray, toUnixSec } from '../lib/core/format.js';
import { getSettingsMap, setSetting, setSettings } from '../lib/data/settings.js';
import { getFileStats } from '../lib/data/stats.js';
import { invalidateFaqCache, invalidateMacrosCache, invalidateWatchlistCache } from '../lib/data/rules.js';
import {
  CATEGORIES,
  checkGroupHealth,
  ensureCategoryTopics,
  getLinkedGroup,
  recordActivity,
  repinAllWelcomeMessages,
  testAllCategoryTopics,
  unlinkGroup,
} from '../lib/telegram/forum.js';
import { executePanicLockdown, resolvePanicLockdown } from '../lib/domain/panic.js';
import { cleanupOldMessages } from '../lib/domain/housekeeping.js';
import { exportFullDatabase } from '../lib/export/dbDump.js';
import { checkDatabaseIntegrity, resetDatabase, vacuumDatabase } from '../lib/export/maintenance.js';

const TOPIC_META_EN = {
  deleted: { name: 'Deleted Messages', desc: 'Logs and restores all deleted messages and media' },
  edited: { name: 'Edited Messages', desc: 'Before/after diffs for edited texts and captions' },
  backups: { name: 'Backups & Exports', desc: 'SQLite database dumps, chat exports, and backup archives' },
  maintenance: { name: 'Maintenance & Resets', desc: 'Automated cleanup runs, system resets, and updates' },
  notifications: { name: 'System Alerts', desc: 'Anti-wipe bursts, timed media captures, and security warnings' },
  activity: { name: 'Activity Stream', desc: 'General events, message reactions, and connection status' },
  reports: { name: 'Analytics & Reports', desc: 'Periodic summaries, performance insights, and digests' },
  identity: { name: 'Identity Radar', desc: 'Tracks name, username, bio, and profile photo changes' },
};

let _warnedUnconfiguredOwner = false;
function warnIfOwnerUnconfigured() {
  if (OWNER_ID === 0 && !_warnedUnconfiguredOwner) {
    _warnedUnconfiguredOwner = true;
    console.warn('[systemOps] OWNER_ID is 0 (unconfigured). Bot and Mini App auth are running in fail-closed mode.');
  }
}

async function buildSnapshot(callerRole = 'owner') {
  warnIfOwnerUnconfigured();
  const [s, allConns] = await Promise.all([
    getSettingsMap(true),
    db.select({
      id: businessConnections.id,
      connectionId: businessConnections.connectionId,
      isEnabled: businessConnections.isEnabled,
    }).from(businessConnections).all(),
  ]);
  const activeConns = allConns.filter(c => Boolean(c.isEnabled));
  const linkedGid = Number(s.log_group_id);
  const linkedGroup = (Number.isSafeInteger(linkedGid) && linkedGid !== 0)
    ? { groupId: linkedGid, title: s.log_group_title || 'سوپرگروه پایش مرکزی' }
    : null;

  const topics = Object.values(CATEGORIES).map(cat => {
    const rawTid = s[cat.settingKey] ? Number(s[cat.settingKey]) : null;
    const threadId = rawTid && Number.isInteger(rawTid) && rawTid > 0 ? rawTid : null;
    const enMeta = TOPIC_META_EN[cat.key] || { name: cat.key, desc: '' };
    return {
      key: cat.key,
      nameFa: cat.name,
      nameEn: enMeta.name,
      descFa: cat.desc,
      descEn: enMeta.desc,
      threadId,
      active: Boolean(linkedGroup && threadId),
    };
  });

  const isOwnerCaller = callerRole === 'owner';
  return {
    ownerId: OWNER_ID,
    activeConnections: activeConns.length,
    totalConnections: allConns.length,
    primaryConnectionId: s.primary_connection_id || '',
    linkedGroup: linkedGroup ? { id: linkedGroup.groupId, title: linkedGroup.title } : null,
    topics,
    settings: {
      panicModeActive: s.panic_mode_active === 'true',
      antiWipeEnabled: s.anti_wipe_enabled !== 'false',
      antiWipeCount: safeNum(s.anti_wipe_count, 5),
      antiWipeWindowSec: safeNum(s.anti_wipe_window_sec, 60),
      antiWipeAutoVip: s.anti_wipe_auto_vip === 'true',
      reactionLoggerEnabled: s.reaction_logger_enabled !== 'false',
      autoVaultAllTimed: s.auto_vault_all_timed !== 'false',
      threatRadarEnabled: s.threat_radar_enabled !== 'false',
      selfDestructIndicator: s.self_destruct_indicator !== 'false',
      selfDestructDefaultSec: safeNum(s.self_destruct_default_sec, 30),
      retentionDays: safeNum(s.default_retention_days, 0),
      autoCleanupIntervalHours: safeNum(s.auto_cleanup_interval_hours, 12),
      deliveryMode: s.delivery_mode || 'group_prefer',
      offsiteMirrorEnabled: s.offsite_mirror_enabled === 'true',
      offsiteWebhookUrl: isOwnerCaller ? (s.offsite_webhook_url || '') : '',
      offsiteChatId: isOwnerCaller ? (s.offsite_chat_id || '') : '',
      offsiteBotToken: isOwnerCaller ? (s.offsite_bot_token || '') : SECRET_MASK,
      secretaryEnabled: s.auto_reply_enabled === 'true',
      autoBackupDays: safeNum(s.auto_backup_days, 7),
      lastFullBackupAt: Number(s.last_full_backup_at || 0),
      botCalendarJalali: s.bot_calendar_jalali !== 'false',
      logShowNumericId: s.log_show_numeric_id === 'true',
      logInlineButtons: s.log_inline_buttons !== 'false',
      logOwnerSelfEdits: s.log_owner_self_edits === 'true',
      customButtonIcons: s.custom_button_icons !== 'false',
      silentLogCategories: parseJsonArray(s.silent_log_categories),
    },
  };
}

export default defineEndpoint({
  defaultAction: 'get',
  actions: {
    whoami: {
      access: 'read',
      async run(_input, ctx) {
        warnIfOwnerUnconfigured();
        return {
          success: true,
          userId: Number(ctx?.initData?.user?.id) || 0,
          isOwner: ctx.role === 'owner',
          role: ctx.role,
        };
      },
    },

    get: {
      access: 'read',
      async run(_input, ctx) {
        return { success: true, ...(await buildSnapshot(ctx.role)) };
      },
    },

    listAdmins: {
      access: 'owner',
      async run() {
        const items = await db.select().from(secondaryAdmins).orderBy(secondaryAdmins.id).all();
        return {
          success: true,
          items: items.map(a => ({
            id: a.id,
            userId: a.userId,
            firstName: a.firstName || null,
            username: a.username || null,
            role: a.role || 'viewer',
            isEnabled: Boolean(a.isEnabled),
            createdAt: toUnixSec(a.createdAt, Math.floor(Date.now() / 1000)),
          })),
          total: items.length,
        };
      },
    },

    addAdmin: {
      access: 'owner',
      async run(input, ctx) {
        const userId = Number(input?.userId);
        if (!Number.isSafeInteger(userId) || userId <= 0) {
          throw new EndpointError('شناسه عددی دستیار نامعتبر است', { code: 'BAD_REQUEST' });
        }
        if (OWNER_ID > 0 && userId === OWNER_ID) {
          throw new EndpointError('مالک از قبل دسترسی کامل دارد', { code: 'CONFLICT' });
        }
        const role = ['viewer', 'operator', 'admin'].includes(String(input?.role)) ? String(input.role) : 'viewer';
        const existing = await db.select({ id: secondaryAdmins.id }).from(secondaryAdmins).where(eq(secondaryAdmins.userId, userId)).get();
        if (existing) throw new EndpointError('این شناسه قبلاً به‌عنوان دستیار ثبت شده است', { code: 'CONFLICT' });

        await db.insert(secondaryAdmins).values({
          userId,
          firstName: String(input?.firstName || '').trim() || null,
          username: String(input?.username || '').replace(/^@+/, '').trim() || null,
          role,
          isEnabled: true,
        }).run();
        await recordActivity('security', `دستیار جدید با دسترسی «${role}» افزوده شد: ${userId}`);
        return { success: true, message: `دستیار ${userId} با دسترسی «${role}» ثبت شد.`, ...(await buildSnapshot(ctx.role)) };
      },
    },

    updateAdmin: {
      access: 'owner',
      async run(input, ctx) {
        const id = Number(input?.id);
        const row = await db.select({ id: secondaryAdmins.id, userId: secondaryAdmins.userId }).from(secondaryAdmins).where(eq(secondaryAdmins.id, id)).get();
        if (!row) throw new EndpointError('دستیار یافت نشد', { code: 'NOT_FOUND' });

        const updates = {};
        if (input?.role !== undefined) {
          if (!['viewer', 'operator', 'admin'].includes(String(input.role))) {
            throw new EndpointError('نقش نامعتبر است', { code: 'BAD_REQUEST' });
          }
          updates.role = String(input.role);
        }
        if (input?.isEnabled !== undefined) updates.isEnabled = Boolean(input.isEnabled);
        if (Object.keys(updates).length > 0) {
          await db.update(secondaryAdmins).set(updates).where(eq(secondaryAdmins.id, id)).run();
          await recordActivity('security', `دسترسی دستیار ${row.userId} به‌روزرسانی شد: ${JSON.stringify(updates)}`);
        }
        return { success: true, message: 'دسترسی دستیار به‌روزرسانی شد.', ...(await buildSnapshot(ctx.role)) };
      },
    },

    removeAdmin: {
      access: 'owner',
      async run(input, ctx) {
        const id = Number(input?.id);
        const deletedRows = await db.delete(secondaryAdmins)
          .where(eq(secondaryAdmins.id, id))
          .returning({ id: secondaryAdmins.id, userId: secondaryAdmins.userId });
        const row = deletedRows?.[0];
        if (!row) throw new EndpointError('دستیار یافت نشد', { code: 'NOT_FOUND' });
        await recordActivity('security', `دسترسی دستیار ${row.userId} حذف شد`);
        return { success: true, message: `دسترسی دستیار ${row.userId} حذف شد.`, ...(await buildSnapshot(ctx.role)) };
      },
    },

    updateSettings: {
      access: 'admin',
      async run(input, ctx) {
        const s = input?.settings || {};
        const isOwnerCaller = ctx.role === 'owner';
        const curSettings = await getSettingsMap();
        const curPanic = curSettings.panic_mode_active === 'true';

        // Security: non-owner admins cannot modify offsite exfiltration sinks / credentials
        const touchedOffsite = s.offsiteBotToken !== undefined || s.offsiteWebhookUrl !== undefined || s.offsiteChatId !== undefined || s.offsiteMirrorEnabled !== undefined;
        if (!isOwnerCaller && touchedOffsite) {
          throw new EndpointError('تغییر تنظیمات آینه‌سازی خارج از سرور (Offsite) فقط برای مالک مجاز است', { code: 'FORBIDDEN' });
        }

        const boolPairs = [
          ['antiWipeEnabled', 'anti_wipe_enabled'],
          ['antiWipeAutoVip', 'anti_wipe_auto_vip'],
          ['reactionLoggerEnabled', 'reaction_logger_enabled'],
          ['autoVaultAllTimed', 'auto_vault_all_timed'],
          ['threatRadarEnabled', 'threat_radar_enabled'],
          ['selfDestructIndicator', 'self_destruct_indicator'],
          ['secretaryEnabled', 'auto_reply_enabled'],
          ['botCalendarJalali', 'bot_calendar_jalali'],
          ['logShowNumericId', 'log_show_numeric_id'],
          ['logInlineButtons', 'log_inline_buttons'],
          ['logOwnerSelfEdits', 'log_owner_self_edits'],
          ['customButtonIcons', 'custom_button_icons'],
        ];
        if (isOwnerCaller) boolPairs.push(['offsiteMirrorEnabled', 'offsite_mirror_enabled']);

        const settingBatch = {};
        for (const [prop, key] of boolPairs) {
          if (s[prop] !== undefined) {
            settingBatch[key] = s[prop] === true || s[prop] === 'true' ? 'true' : 'false';
          }
        }
        if (s.antiWipeCount !== undefined) settingBatch.anti_wipe_count = String(parseIntInRange(s.antiWipeCount, 1, 100, 'antiWipeCount'));
        if (s.antiWipeWindowSec !== undefined) settingBatch.anti_wipe_window_sec = String(parseIntInRange(s.antiWipeWindowSec, 10, 3600, 'antiWipeWindowSec'));
        if (s.retentionDays !== undefined) settingBatch.default_retention_days = String(parseIntInRange(s.retentionDays, 0, 365, 'retentionDays'));
        if (s.selfDestructDefaultSec !== undefined) settingBatch.self_destruct_default_sec = String(parseIntInRange(s.selfDestructDefaultSec, 5, 3600, 'selfDestructDefaultSec'));
        if (s.autoCleanupIntervalHours !== undefined) settingBatch.auto_cleanup_interval_hours = String(parseIntInRange(s.autoCleanupIntervalHours, 1, 168, 'autoCleanupIntervalHours'));
        if (s.autoBackupDays !== undefined) settingBatch.auto_backup_days = String(parseIntInRange(s.autoBackupDays, 0, 365, 'autoBackupDays'));

        if (s.deliveryMode !== undefined) {
          const dm = String(s.deliveryMode).trim();
          if (!['group_prefer', 'direct_only', 'dm_only', 'both'].includes(dm)) {
            throw new EndpointError('مسیر تحویل گزارش نامعتبر است', { code: 'BAD_REQUEST' });
          }
          settingBatch.delivery_mode = dm;
        }

        if (s.silentLogCategories !== undefined) {
          const allowedCats = new Set(Object.keys(CATEGORIES));
          const list = Array.isArray(s.silentLogCategories) ? s.silentLogCategories : parseJsonArray(s.silentLogCategories);
          const filtered = [...new Set(list.map((k) => String(k).trim().toLowerCase()).filter((k) => allowedCats.has(k)))];
          settingBatch.silent_log_categories = JSON.stringify(filtered);
        }

        if (isOwnerCaller) {
          if (s.offsiteWebhookUrl !== undefined) {
            const urlStr = String(s.offsiteWebhookUrl ?? '').trim();
            if (urlStr) {
              let parsed;
              try { parsed = new URL(urlStr); } catch { throw new EndpointError('آدرس وب‌هوک نامعتبر است', { code: 'BAD_REQUEST' }); }
              if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                throw new EndpointError('پروتکل وب‌هوک باید http یا https باشد', { code: 'BAD_REQUEST' });
              }
            }
            settingBatch.offsite_webhook_url = urlStr;
          }
          if (s.offsiteChatId !== undefined) settingBatch.offsite_chat_id = String(s.offsiteChatId ?? '').trim();
          // Never overwrite the real token with the UI mask placeholder!
          if (s.offsiteBotToken !== undefined) {
            const tok = String(s.offsiteBotToken ?? '').trim();
            if (tok !== SECRET_MASK) settingBatch.offsite_bot_token = tok;
          }
        }

        if (Object.keys(settingBatch).length > 0) {
          await setSettings(settingBatch);
        }

        // REAL Panic Mode wiring: activating or resolving Panic Mode triggers full lockdown / revert
        if (s.panicModeActive !== undefined) {
          const wantPanic = s.panicModeActive === true || s.panicModeActive === 'true';
          if (wantPanic && !curPanic) {
            await executePanicLockdown({ maskSecrets: !isOwnerCaller });
          } else if (!wantPanic && curPanic) {
            await resolvePanicLockdown();
          } else {
            await setSetting('panic_mode_active', wantPanic ? 'true' : 'false');
          }
        }

        await recordActivity('update', 'تنظیمات سامانه از طریق پنل وب به‌روزرسانی شد');
        return { success: true, ...(await buildSnapshot(ctx.role)) };
      },
    },

    applyPreset: {
      access: 'admin',
      async run(input, ctx) {
        const preset = String(input?.preset || '').trim().toLowerCase();
        const presets = {
          normal: {
            panic_mode_active: 'false', anti_wipe_enabled: 'true', anti_wipe_count: '5', anti_wipe_window_sec: '60',
            auto_vault_all_timed: 'true', reaction_logger_enabled: 'true', threat_radar_enabled: 'true',
            auto_reply_enabled: 'true', auto_reply_mode: 'night', auto_reply_schedule_enabled: 'true',
            auto_reply_start_hour: '22', auto_reply_end_hour: '8', auto_reply_cooldown_min: '60',
            msg: 'پروفایل «حالت کاری عادی» با موفقیت فعال شد.', log: 'اعمال پروفایل سریع: حالت کاری عادی',
          },
          travel: {
            panic_mode_active: 'false', anti_wipe_enabled: 'true', anti_wipe_count: '3', anti_wipe_window_sec: '60',
            anti_wipe_auto_vip: 'true', auto_vault_all_timed: 'true', threat_radar_enabled: 'true',
            auto_reply_enabled: 'true', auto_reply_mode: 'all', auto_reply_schedule_enabled: 'false',
            auto_reply_start_hour: '0', auto_reply_end_hour: '24', auto_reply_cooldown_min: '30',
            msg: 'پروفایل «حالت سفر» فعال شد (منشی ۲۴ ساعته + سپر حساس ضدحذف).', log: 'اعمال پروفایل سریع: حالت سفر و حداکثر حفاظت',
          },
          focus: {
            panic_mode_active: 'false', anti_wipe_enabled: 'true', anti_wipe_count: '5', reaction_logger_enabled: 'false',
            auto_vault_all_timed: 'true', auto_reply_enabled: 'true', auto_reply_mode: 'all', auto_reply_schedule_enabled: 'false',
            auto_reply_start_hour: '0', auto_reply_end_hour: '24', auto_reply_cooldown_min: '120',
            msg: 'پروفایل «حالت سکوت و تمرکز» فعال شد (ثبت ری‌اکشن خاموش + منشی ۱۲۰ دقیقه‌ای).', log: 'اعمال پروفایل سریع: حالت سکوت و تمرکز',
          },
        };
        const cfg = presets[preset];
        if (!cfg) throw new EndpointError('پروفایل انتخاب‌شده معتبر نیست', { code: 'BAD_REQUEST' });

        const curPanic = (await getSettingsMap()).panic_mode_active === 'true';
        if (curPanic) await resolvePanicLockdown();

        const presetPairs = Object.entries(cfg).filter(([k]) => k !== 'msg' && k !== 'log');
        await setSettings(presetPairs);
        await recordActivity('update', cfg.log);
        return { success: true, preset, message: cfg.msg, ...(await buildSnapshot(ctx.role)) };
      },
    },

    cleanupNow: {
      access: 'admin',
      async run() {
        const [cleanRes, vacRes] = await Promise.all([
          cleanupOldMessages(),
          vacuumDatabase(),
        ]);
        const delMsgs = Number(cleanRes?.deletedMessages || 0);
        const delEdits = Number(cleanRes?.deletedEdits || 0);
        const note = cleanRes?.skippedPanic
          ? 'حالت اضطراری فعال است (پاکسازی پیام‌ها متوقف و فقط صف‌ها بهینه شدند).'
          : `پاکسازی فوری انجام شد: ${delMsgs} پیام منقضی و ${delEdits} سابقه ویرایش حذف شد و شاخص‌های دیتابیس بهینه گردیدند.`;
        return {
          success: Boolean(vacRes?.success !== false),
          deletedMessages: delMsgs,
          deletedEdits: delEdits,
          message: `✅ ${note}`,
        };
      },
    },

    fullDbBackup: {
      access: 'admin',
      async run(_input, ctx) {
        const res = await exportFullDatabase({ maskSecrets: ctx.role !== 'owner' });
        await setSetting('last_full_backup_at', String(Math.floor(Date.now() / 1000)));
        await recordActivity('backup', `بک‌آپ کامل دیتابیس (${res.sizeFormatted}) از پنل وب صادر شد`);
        return {
          success: true,
          message: `بک‌آپ کامل دیتابیس (${res.sizeFormatted}، ${res.tablesCount} جدول، ${res.totalRows} رکورد) به تاپیک پشتیبان‌ها ارسال شد.`,
          ...(await buildSnapshot(ctx.role)),
        };
      },
    },

    healthCheck: {
      access: 'read',
      async run(_input, ctx) {
        const [snap, totalCust, totalMacros] = await Promise.all([
          buildSnapshot(ctx.role),
          db.$count(customerProfiles),
          db.$count(savedMacros),
        ]);
        const activeTopics = snap.topics.filter(t => t.active).length;
        const totalTopics = snap.topics.length;
        const groupHealth = snap.linkedGroup ? await checkGroupHealth() : { ok: false };
        return {
          success: true,
          status: snap.activeConnections > 0 && groupHealth.ok ? 'HEALTHY' : 'DEGRADED',
          checks: [
            { key: 'runtime', ok: true, labelFa: 'موتور اجرایی وب و API', labelEn: 'Web & API Runtime', detail: 'Online' },
            { key: 'database', ok: true, labelFa: 'یکپارچگی جداول داده', labelEn: 'Database Tables', detail: `${totalCust} CRM · ${totalMacros} Macros` },
            { key: 'business', ok: snap.activeConnections > 0, labelFa: 'اتصال تلگرام بیزینس', labelEn: 'Business Connection', detail: `${snap.activeConnections} Active` },
            { key: 'forum', ok: Boolean(snap.linkedGroup && groupHealth.ok && activeTopics === totalTopics), labelFa: 'تاپیک‌های سوپرگروه آرشیو', labelEn: 'Archive Forum Topics', detail: `${activeTopics} / ${totalTopics} Ready` },
          ],
        };
      },
    },

    dbIntegrity: {
      access: 'read',
      async run() {
        const integrity = await checkDatabaseIntegrity();
        const c = integrity.counts || {};
        return {
          success: integrity.isOk,
          ok: integrity.isOk,
          counts: c,
          message: integrity.isOk
            ? `یکپارچگی پایگاه داده تایید شد: ${c.messages || 0} پیام، ${c.users || 0} مخاطب، ${c.macros || 0} ماکرو و ${c.faq || 0} قانون FAQ سالم هستند.`
            : `هشدار یکپارچگی دیتابیس: ${integrity.status}`,
        };
      },
    },

    reset: {
      access: 'owner',
      async run(input, ctx) {
        const scope = input?.scope === undefined ? 'logs' : String(input.scope).trim();
        if (!['messages', 'crm', 'rules', 'logs', 'settings', 'all', 'full'].includes(scope)) {
          throw new EndpointError('محدوده ریست نامعتبر است', { code: 'BAD_REQUEST' });
        }
        const summary = await resetDatabase(scope);
        return { success: true, message: summary.replace(/<[^>]+>/g, ''), ...(await buildSnapshot(ctx.role)) };
      },
    },

    groupAction: {
      access: 'admin',
      async run(input, ctx) {
        const sub = String(input?.subAction || '').trim();
        if (sub === 'unlink') {
          await unlinkGroup();
          return { success: true, message: 'اتصال سوپرگروه قطع شد.', ...(await buildSnapshot(ctx.role)) };
        }
        if (sub === 'link') {
          const groupId = String(input?.groupId || '').trim();
          if (!/^-?\d{5,20}$/.test(groupId) || !Number.isSafeInteger(Number(groupId)) || Number(groupId) === 0) {
            throw new EndpointError('شناسه سوپرگروه نامعتبر است', { code: 'BAD_REQUEST' });
          }
          const title = String(input?.title || '').trim() || 'سوپرگروه پایش مرکزی';
          await setSettings({ log_group_id: groupId, log_group_title: title });
          await recordActivity('system', `اتصال سوپرگروه «${title}» (${groupId}) برقرار شد`);
          return { success: true, message: `سوپرگروه «${title}» متصل شد.`, ...(await buildSnapshot(ctx.role)) };
        }

        const linked = await getLinkedGroup();
        if (!linked || !linked.groupId) throw new EndpointError('ابتدا یک سوپرگروه آرشیو متصل کنید', { code: 'BAD_REQUEST' });

        if (sub === 'setup_all' || sub === 'heal_all') {
          const res = await ensureCategoryTopics({ forceHeal: sub === 'heal_all', verifyExisting: true });
          const configured = Object.values(res).filter(r => r.isConfigured).length;
          const healed = Object.values(res).filter(r => r.healed).length;
          const msg = sub === 'heal_all'
            ? `ترمیم تاپیک‌ها انجام شد (${healed} تاپیک بازسازی و ${configured}/${Object.keys(CATEGORIES).length} آماده).`
            : `تنظیم تاپیک‌های دسته‌بندی تکمیل شد (${configured}/${Object.keys(CATEGORIES).length} تاپیک آماده).`;
          return { success: true, message: msg, ...(await buildSnapshot(ctx.role)) };
        }
        if (sub === 'ping_all') {
          const res = await testAllCategoryTopics({ deleteProbe: true });
          const okCount = Object.values(res.results || {}).filter(r => r.ok).length;
          return { success: res.ok, message: `پینگ تاپیک‌های سوپرگروه انجام شد (${okCount}/${Object.keys(CATEGORIES).length} موفق).`, ...(await buildSnapshot(ctx.role)) };
        }
        if (sub === 'repin_all') {
          const res = await repinAllWelcomeMessages(linked.groupId);
          const okCount = Object.values(res || {}).filter(r => r.ok).length;
          return { success: true, message: `کارت‌های راهنما در ${okCount} تاپیک مجدداً ارسال/سنجاق شدند.`, ...(await buildSnapshot(ctx.role)) };
        }
        if (sub === 'boost') {
          const vac = await vacuumDatabase();
          return { success: vac.success, message: vac.message, ...(await buildSnapshot(ctx.role)) };
        }
        throw new EndpointError('عملیات گروه نامعتبر است', { code: 'BAD_REQUEST' });
      },
    },

    clearLogs: {
      access: 'admin',
      async run() {
        await db.delete(activityLogs).run();
        return { success: true, message: 'لاگ‌های فعالیت پاکسازی شدند.' };
      },
    },

    clearWatchlist: {
      access: 'admin',
      async run() {
        await Promise.all([db.delete(keywordWatchlist).run(), invalidateWatchlistCache()]);
        return { success: true, message: 'رادار کلمات پاکسازی شد.' };
      },
    },

    exportBackup: {
      access: 'admin',
      async run(_input, ctx) {
        const [settingsRaw, customers, macros, faqs, watchlist, msgAgg, totalEdits] = await Promise.all([
          getSettingsMap(true),
          db.select().from(customerProfiles).all(),
          db.select().from(savedMacros).all(),
          db.select().from(faqRules).all(),
          db.select().from(keywordWatchlist).all(),
          db.select({
            totalMessages: count(),
            totalDeleted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
          }).from(businessMessages).get(),
          db.$count(messageEdits),
        ]);
        const isOwnerCaller = ctx.role === 'owner';
        const settings = isOwnerCaller
          ? settingsRaw
          : {
              ...settingsRaw,
              offsite_bot_token: SECRET_MASK,
              offsite_webhook_url: '',
              offsite_chat_id: '',
            };
        await recordActivity('backup', 'نسخه پشتیبان کامل JSON از طریق پنل وب صادر شد');
        return {
          success: true,
          exportedAt: new Date().toISOString(),
          backup: {
            ownerId: OWNER_ID,
            settings,
            customers,
            macros,
            faqRules: faqs,
            watchlist,
            stats: {
              totalArchivedMessages: Number(msgAgg?.totalMessages) || 0,
              totalEditsCount: totalEdits,
              totalDeletedCount: Number(msgAgg?.totalDeleted) || 0,
            },
          },
        };
      },
    },

    restoreBackup: {
      access: 'admin',
      async run(input, ctx) {
        const bk = input?.backup;
        if (!bk || typeof bk !== 'object' || Array.isArray(bk)) {
          throw new EndpointError('فایل پشتیبان نامعتبر است', { code: 'BAD_REQUEST' });
        }
        const isOwnerCaller = ctx.role === 'owner';
        let restoredParts = 0;

        if (bk.settings && typeof bk.settings === 'object' && !Array.isArray(bk.settings)) {
          const settingPairs = Object.entries(bk.settings)
            .filter(([k, v]) => {
              if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) return false;
              if (!isOwnerCaller && OWNER_SECRET_SETTING_KEYS.has(k)) return false;
              if (k === 'offsite_bot_token' && String(v ?? '').trim() === SECRET_MASK) return false;
              return true;
            })
            .map(([k, v]) => [k, String(v ?? '')]);
          if (settingPairs.length > 0) await setSettings(settingPairs);
          restoredParts++;
        }

        if (Array.isArray(bk.macros)) {
          const macroByTrigger = new Map();
          for (const m of bk.macros) {
            if (!m || typeof m !== 'object') continue;
            const trigger = cleanMacroTrigger(String(m.trigger || ''));
            if (!trigger || trigger === '!') continue;
            const content = String(m.content ?? '').trim();
            const mediaType = String(m.mediaType || 'text').trim().toLowerCase() || 'text';
            if (mediaType === 'text' && !content) continue;
            macroByTrigger.set(trigger, {
              trigger,
              title: String(m.title || trigger).trim() || trigger,
              content,
              mediaType,
              fileId: m.fileId || null,
              fileUniqueId: m.fileUniqueId || null,
              isEnabled: m.isEnabled !== false,
            });
          }
          const macroItems = Array.from(macroByTrigger.values());
          for (let i = 0; i < macroItems.length; i += 20) {
            await Promise.all(macroItems.slice(i, i + 20).map(item =>
              db.insert(savedMacros).values(item).onConflictDoUpdate({
                target: savedMacros.trigger,
                set: { title: item.title, content: item.content, mediaType: item.mediaType, isEnabled: item.isEnabled },
              }).run()
            ));
          }
          await invalidateMacrosCache();
          restoredParts++;
        }

        if (Array.isArray(bk.faqRules)) {
          const faqByKeyword = new Map();
          for (const f of bk.faqRules) {
            if (!f || typeof f !== 'object') continue;
            const keyword = String(f.keyword || '').trim();
            const replyText = String(f.replyText ?? '').trim();
            if (!keyword || !replyText) continue;
            faqByKeyword.set(keyword, { keyword, replyText, mode: f.mode === 'auto' ? 'auto' : 'ask', isEnabled: f.isEnabled !== false });
          }
          const faqItems = Array.from(faqByKeyword.values());
          for (let i = 0; i < faqItems.length; i += 20) {
            await Promise.all(faqItems.slice(i, i + 20).map(item =>
              db.insert(faqRules).values(item).onConflictDoUpdate({
                target: faqRules.keyword,
                set: { replyText: item.replyText, mode: item.mode, isEnabled: item.isEnabled },
              }).run()
            ));
          }
          await invalidateFaqCache();
          restoredParts++;
        }

        if (Array.isArray(bk.watchlist)) {
          const watchRows = bk.watchlist
            .filter(w => w && typeof w === 'object' && String(w.keyword || '').trim())
            .map(w => ({ keyword: String(w.keyword).trim() }));
          for (let i = 0; i < watchRows.length; i += 50) {
            await db.insert(keywordWatchlist).values(watchRows.slice(i, i + 50)).onConflictDoNothing().run();
          }
          await invalidateWatchlistCache();
          restoredParts++;
        }

        await recordActivity('backup', `بازیابی نسخه پشتیبان JSON با موفقیت انجام شد (${restoredParts} بخش)`);
        return {
          success: true,
          restoredParts,
          message: `بازیابی نسخه پشتیبان با موفقیت انجام شد (${restoredParts} بخش همگام‌سازی گردید).`,
          ...(await buildSnapshot(ctx.role)),
        };
      },
    },

    execBriefing: {
      access: 'read',
      async run() {
        const [fileStats, msgAgg, custAgg, totalEdits, activeMacros, activeFaqs, watchedKeywords] = await Promise.all([
          getFileStats(),
          db.select({
            totalMessages: count(),
            totalDeleted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
          }).from(businessMessages).get(),
          db.select({
            totalCustomers: count(),
            vipCustomers: sql`COALESCE(SUM(CASE WHEN ${customerProfiles.isVip} = 1 THEN 1 ELSE 0 END), 0)`,
            mutedCustomers: sql`COALESCE(SUM(CASE WHEN ${customerProfiles.isIgnored} = 1 THEN 1 ELSE 0 END), 0)`,
          }).from(customerProfiles).get(),
          db.$count(messageEdits),
          db.$count(savedMacros, eq(savedMacros.isEnabled, true)),
          db.$count(faqRules, eq(faqRules.isEnabled, true)),
          db.$count(keywordWatchlist),
        ]);
        return {
          success: true,
          generatedAt: Math.floor(Date.now() / 1000),
          summary: {
            totalMessages: Number(msgAgg?.totalMessages) || 0,
            totalEdits,
            totalDeleted: Number(msgAgg?.totalDeleted) || 0,
            totalCustomers: Number(custAgg?.totalCustomers) || 0,
            vipCustomers: Number(custAgg?.vipCustomers) || 0,
            mutedCustomers: Number(custAgg?.mutedCustomers) || 0,
            activeMacros,
            activeFaqs,
            watchedKeywords,
            vaultedFiles: fileStats.totalVaulted,
            formattedStorage: formatBytes(fileStats.totalBytes),
          },
        };
      },
    },
  },
});
