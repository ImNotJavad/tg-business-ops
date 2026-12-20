// endpoints/ownerOps.js: Owner-exclusive (OWNER_ID only) deep inspector & maintenance suite.
import { db, EndpointError } from 'sdk';
import { eq, ne, and, desc, asc, or, inArray, count, sql } from 'sdk/db';
import {
  businessConnections,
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
  secondaryAdmins,
  spamRadarState,
  botSettings,
  activityLogs,
} from '../schema.js';
import { DEFAULT_SETTINGS, OWNER_ID } from '../lib/core/config.js';
import { defineEndpoint, parsePositiveInt } from '../lib/core/endpoint.js';
import { formatCustomerDisplayName, parseJsonArray, parseMetaSafe, toUnixSec } from '../lib/core/format.js';
import { buildPersianLikePatterns } from '../lib/core/persian.js';
import { deleteSettings, getSettingsMap, setSetting } from '../lib/data/settings.js';
import {
  deleteBusinessConnectionRecord,
  getBusinessConnectionsDetailed,
  pruneDisabledBusinessConnections,
  updateBusinessConnectionState,
  verifyBusinessConnectionsLive,
} from '../lib/data/connections.js';
import { recordActivity } from '../lib/telegram/forum.js';
import { dismissCustomerReminder, snoozeCustomerReminder } from '../lib/domain/reminders.js';
import { processScheduledDeletions } from '../lib/domain/housekeeping.js';

const TABLE_SPECS = [
  ['business_connections', 'اتصالات بیزینس', 'Business Connections', businessConnections, desc(businessConnections.id)],
  ['business_messages', 'پیام‌های بیزینس', 'Business Messages', businessMessages, desc(businessMessages.id)],
  ['message_edits', 'تاریخچه ویرایش‌ها', 'Message Edits', messageEdits, desc(messageEdits.id)],
  ['customer_profiles', 'پروفایل مشتریان CRM', 'CRM Customer Profiles', customerProfiles, desc(customerProfiles.lastSeenAt)],
  ['identity_history', 'تاریخچه هویت', 'Identity History', identityHistory, desc(identityHistory.id)],
  ['customer_reminders', 'یادآورهای پیگیری', 'CRM Reminders', customerReminders, desc(customerReminders.id)],
  ['saved_macros', 'ماکروهای چت', 'Chat Macros', savedMacros, desc(savedMacros.id)],
  ['faq_rules', 'قوانین منشی FAQ', 'FAQ Rules', faqRules, desc(faqRules.id)],
  ['scheduled_deletions', 'صف حذف زماندار', 'Scheduled Deletions', scheduledDeletions, desc(scheduledDeletions.id)],
  ['keyword_watchlist', 'رادار کلمات دیده‌بان', 'Keyword Watchlist', keywordWatchlist, desc(keywordWatchlist.id)],
  ['daily_stats', 'آمار روزانه نمودار', 'Daily Analytics', dailyStats, desc(dailyStats.date)],
  ['secondary_admins', 'دستیارهای دسترسی', 'Secondary Admins', secondaryAdmins, desc(secondaryAdmins.id)],
  ['spam_radar_state', 'وضعیت رادار ضداسپم', 'Spam Radar State', spamRadarState, desc(spamRadarState.updatedAt)],
  ['bot_settings', 'تنظیمات خام سامانه', 'Raw Bot Settings', botSettings, asc(botSettings.key)],
  ['activity_logs', 'لاگ رویدادها', 'Activity Logs', activityLogs, desc(activityLogs.id)],
];
const TABLE_MAP = Object.fromEntries(TABLE_SPECS.map(([name, labelFa, labelEn, tbl, order]) => [name, { name, labelFa, labelEn, tbl, order }]));

async function buildCustomerNameMap(chatIds) {
  const unique = [...new Set(chatIds.filter(Boolean))];
  if (!unique.length) return new Map();
  const profiles = await db.select({
    chatId: customerProfiles.chatId,
    firstName: customerProfiles.firstName,
    lastName: customerProfiles.lastName,
    username: customerProfiles.username,
  }).from(customerProfiles).where(inArray(customerProfiles.chatId, unique)).all();
  return new Map(profiles.map(p => [p.chatId, { name: formatCustomerDisplayName(p, p.chatId), username: p.username || null }]));
}

export default defineEndpoint({
  defaultAction: 'connectionsList',
  baseAccess: 'owner',
  actions: {
    connectionsList: {
      access: 'owner',
      async run() {
        return { success: true, ...(await getBusinessConnectionsDetailed()) };
      },
    },

    connectionsVerify: {
      access: 'owner',
      async run(input) {
        const targetRowId = input?.id !== undefined && input?.id !== null && input?.id !== ''
          ? parsePositiveInt(input.id, 'شناسه اتصال نامعتبر است')
          : null;
        const verifyRes = await verifyBusinessConnectionsLive(targetRowId);
        const data = await getBusinessConnectionsDetailed();
        return {
          success: true,
          ...data,
          verifyResults: verifyRes.results,
          verifiedCount: verifyRes.verifiedCount,
          liveActiveCount: verifyRes.activeCount,
          liveDisabledCount: verifyRes.disabledCount,
          message: `بررسی زنده با تلگرام انجام شد: ${verifyRes.activeCount} اتصال فعال و ${verifyRes.disabledCount} اتصال غیرفعال/منقضی.`,
        };
      },
    },

    connectionUpdate: {
      access: 'owner',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه اتصال نامعتبر است');
        const updated = await updateBusinessConnectionState(id, {
          isEnabled: input?.isEnabled,
          setPrimary: Boolean(input?.setPrimary),
        });
        if (!updated) throw new EndpointError('اتصال یافت نشد', { code: 'NOT_FOUND' });
        return {
          success: true,
          message: input?.setPrimary ? 'اتصال به‌عنوان مسیر پیش‌فرض سامانه تنظیم شد.' : 'وضعیت اتصال بیزینس به‌روزرسانی شد.',
          ...(await getBusinessConnectionsDetailed()),
        };
      },
    },

    connectionDelete: {
      access: 'owner',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه اتصال نامعتبر است');
        const removed = await deleteBusinessConnectionRecord(id, input?.reassign !== false);
        if (!removed) throw new EndpointError('اتصال یافت نشد', { code: 'NOT_FOUND' });
        return {
          success: true,
          message: `اتصال #${id} حذف و مخاطبان مرتبط به‌روزرسانی شدند.`,
          ...(await getBusinessConnectionsDetailed()),
        };
      },
    },

    connectionsPrune: {
      access: 'owner',
      async run() {
        const removedCount = await pruneDisabledBusinessConnections();
        return {
          success: true,
          removedCount,
          message: removedCount > 0 ? `${removedCount} اتصال غیرفعال/منقضی پاکسازی شد.` : 'اتصال غیرفعالی برای پاکسازی وجود نداشت.',
          ...(await getBusinessConnectionsDetailed()),
        };
      },
    },

    activityLogsList: {
      access: 'owner',
      async run(input) {
        const typeFilter = String(input?.type || 'all').trim();
        const query = String(input?.query || '').trim();
        const page = Number.isFinite(Number(input?.page)) ? Math.max(1, Math.floor(Number(input.page))) : 1;
        const pageSize = Number.isFinite(Number(input?.pageSize)) ? Math.min(100, Math.max(10, Math.floor(Number(input.pageSize)))) : 30;

        const conds = [];
        if (typeFilter && typeFilter !== 'all') conds.push(eq(activityLogs.type, typeFilter));
        if (query) {
          const patterns = buildPersianLikePatterns(query);
          const qConds = patterns.flatMap(term => [
            sql`${activityLogs.details} LIKE ${term} ESCAPE '\\'`,
            sql`${activityLogs.type} LIKE ${term} ESCAPE '\\'`,
          ]);
          if (qConds.length > 0) conds.push(or(...qConds));
        }
        const whereClause = conds.length > 1 ? and(...conds) : (conds.length === 1 ? conds[0] : undefined);

        let listQuery = db.select({
          id: activityLogs.id,
          type: activityLogs.type,
          details: activityLogs.details,
          meta: activityLogs.meta,
          createdAt: activityLogs.createdAt,
        }).from(activityLogs);
        if (whereClause) listQuery = listQuery.where(whereClause);

        const [total, items, typeRows] = await Promise.all([
          db.$count(activityLogs, whereClause),
          listQuery.orderBy(desc(activityLogs.id)).limit(pageSize).offset((page - 1) * pageSize).all(),
          db.select({ type: activityLogs.type, cnt: count() }).from(activityLogs).groupBy(activityLogs.type).all(),
        ]);

        return {
          success: true,
          items: items.map(l => ({ id: l.id, type: l.type, details: l.details, meta: parseMetaSafe(l.meta), createdAt: toUnixSec(l.createdAt, 0) })),
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize) || 1,
          types: typeRows.map(t => ({ type: t.type, count: Number(t.cnt) || 0 })).sort((a, b) => b.count - a.count),
        };
      },
    },

    activityLogDelete: {
      access: 'owner',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه لاگ نامعتبر است');
        const deletedRows = await db.delete(activityLogs).where(eq(activityLogs.id, id)).returning({ id: activityLogs.id });
        if (!deletedRows?.length) throw new EndpointError('لاگ یافت نشد', { code: 'NOT_FOUND' });
        return { success: true, id, message: `لاگ #${id} حذف شد.` };
      },
    },

    scheduledDeletionsList: {
      access: 'owner',
      async run(input) {
        const status = String(input?.status || 'all').toLowerCase();
        const page = Number.isFinite(Number(input?.page)) ? Math.max(1, Math.floor(Number(input.page))) : 1;
        const pageSize = Number.isFinite(Number(input?.pageSize)) ? Math.min(100, Math.max(10, Math.floor(Number(input.pageSize)))) : 30;
        const whereClause = ['pending', 'done', 'failed'].includes(status) ? eq(scheduledDeletions.status, status) : undefined;

        let q = db.select({
          id: scheduledDeletions.id,
          chatId: scheduledDeletions.chatId,
          connectionId: scheduledDeletions.connectionId,
          messageId: scheduledDeletions.messageId,
          deleteAt: scheduledDeletions.deleteAt,
          status: scheduledDeletions.status,
          createdAt: scheduledDeletions.createdAt,
        }).from(scheduledDeletions);
        if (whereClause) q = q.where(whereClause);

        const [rows, statusRows, total] = await Promise.all([
          q.orderBy(desc(scheduledDeletions.deleteAt), desc(scheduledDeletions.id)).limit(pageSize).offset((page - 1) * pageSize).all(),
          db.select({ status: scheduledDeletions.status, cnt: count() }).from(scheduledDeletions).groupBy(scheduledDeletions.status).all(),
          db.$count(scheduledDeletions, whereClause),
        ]);

        const nameMap = await buildCustomerNameMap(rows.map(r => r.chatId));
        const counts = { pending: 0, done: 0, failed: 0, totalCount: 0 };
        for (const s of statusRows) {
          const cnt = Number(s.cnt) || 0;
          counts.totalCount += cnt;
          if (counts[s.status] !== undefined) counts[s.status] = cnt;
        }

        return {
          success: true,
          items: rows.map(r => ({ ...r, customerName: nameMap.get(r.chatId)?.name || `#${r.chatId}`, createdAt: toUnixSec(r.createdAt, 0) })),
          counts,
          total,
          page,
          pageSize,
          totalPages: Math.ceil(total / pageSize) || 1,
        };
      },
    },

    scheduledDeletionsRun: {
      access: 'owner',
      async run() {
        await processScheduledDeletions();
        await recordActivity('maintenance', 'اجرای دستی صف حذف‌های خودتخریب توسط مالک');
        return { success: true, message: 'صف حذف‌های سررسیدشده اجرا شد.' };
      },
    },

    scheduledDeletionDelete: {
      access: 'owner',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه ردیف نامعتبر است');
        const deletedRows = await db.delete(scheduledDeletions).where(eq(scheduledDeletions.id, id)).returning({ id: scheduledDeletions.id });
        if (!deletedRows?.length) throw new EndpointError('آیتم صف یافت نشد', { code: 'NOT_FOUND' });
        return { success: true, id, message: `آیتم صف #${id} حذف شد.` };
      },
    },

    scheduledDeletionsPrune: {
      access: 'owner',
      async run() {
        const res = await db.delete(scheduledDeletions).where(ne(scheduledDeletions.status, 'pending')).run();
        const removed = res.rowsAffected ?? 0;
        await recordActivity('cleanup', `پاکسازی ${removed} رکورد انجام‌شده/ناموفق از صف حذف زماندار`);
        return { success: true, removedCount: removed, message: `${removed} رکورد تکمیل‌شده/ناموفق از صف پاکسازی شد.` };
      },
    },

    spamRadarList: {
      access: 'owner',
      async run() {
        const rows = await db.select().from(spamRadarState).orderBy(desc(spamRadarState.updatedAt)).all().catch(() => []);
        const nameMap = await buildCustomerNameMap(rows.map(r => r.chatId));
        return {
          success: true,
          items: rows.map(r => {
            const hits = parseJsonArray(r.hits);
            return {
              chatId: r.chatId,
              customerName: nameMap.get(r.chatId)?.name || `#${r.chatId}`,
              hitsCount: hits.length,
              hits,
              lastAlertAt: toUnixSec(r.lastAlertAt, 0),
              updatedAt: toUnixSec(r.updatedAt, 0),
            };
          }),
          total: rows.length,
        };
      },
    },

    spamRadarClear: {
      access: 'owner',
      async run(input) {
        if (input?.chatId !== undefined && input?.chatId !== null && String(input.chatId).trim() !== '') {
          const targetChatId = Number(input.chatId);
          await db.delete(spamRadarState).where(eq(spamRadarState.chatId, targetChatId)).run().catch(() => {});
          return { success: true, message: `وضعیت رادار ضداسپم مخاطب ${targetChatId} ریست شد.` };
        }
        await Promise.allSettled([
          db.delete(spamRadarState).run(),
          db.delete(botSettings).where(sql`${botSettings.key} LIKE 'flood_%'`).run(),
        ]);
        await recordActivity('cleanup', 'پاکسازی کامل جدول وضعیت رادار ضداسپم');
        return { success: true, message: 'تمام وضعیت‌های فعال رادار ضداسپم پاکسازی شدند.' };
      },
    },

    remindersList: {
      access: 'owner',
      async run(input) {
        const status = String(input?.status || 'all').toLowerCase();
        const whereClause = ['pending', 'dismissed'].includes(status) ? eq(customerReminders.status, status) : undefined;
        let q = db.select({
          id: customerReminders.id,
          chatId: customerReminders.chatId,
          creatorId: customerReminders.creatorId,
          remindAt: customerReminders.remindAt,
          text: customerReminders.text,
          status: customerReminders.status,
          createdAt: customerReminders.createdAt,
        }).from(customerReminders);
        if (whereClause) q = q.where(whereClause);

        const [rows, statusRows] = await Promise.all([
          q.orderBy(asc(customerReminders.remindAt), desc(customerReminders.id)).limit(100).all(),
          db.select({ status: customerReminders.status, cnt: count() }).from(customerReminders).groupBy(customerReminders.status).all(),
        ]);

        const nameMap = await buildCustomerNameMap(rows.map(r => r.chatId));
        const counts = { pending: 0, dismissed: 0, totalCount: 0 };
        for (const s of statusRows) {
          const cnt = Number(s.cnt) || 0;
          counts.totalCount += cnt;
          if (counts[s.status] !== undefined) counts[s.status] = cnt;
        }

        return {
          success: true,
          items: rows.map(r => ({
            ...r,
            customerName: nameMap.get(r.chatId)?.name || `#${r.chatId}`,
            customerUsername: nameMap.get(r.chatId)?.username || null,
            createdAt: toUnixSec(r.createdAt, 0),
          })),
          counts,
        };
      },
    },

    reminderAction: {
      access: 'owner',
      async run(input) {
        const rid = parsePositiveInt(input?.id, 'شناسه یادآور نامعتبر است');
        const op = String(input?.reminderAction || 'complete').trim();
        if (op === 'complete') {
          const updated = await dismissCustomerReminder(rid);
          if (!updated) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
          return { success: true, message: `یادآور #${rid} تکمیل شد.` };
        }
        if (op === 'snooze') {
          const sec = Math.max(300, Math.min(86400 * 30, Math.floor(Number(input?.offsetSec) || 3600)));
          const updated = await snoozeCustomerReminder(rid, sec);
          if (!updated) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
          return { success: true, message: `یادآور #${rid} به تعویق افتاد.` };
        }
        if (op === 'delete') {
          const deletedRows = await db.delete(customerReminders).where(eq(customerReminders.id, rid)).returning({ id: customerReminders.id });
          if (!deletedRows?.length) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
          return { success: true, message: `یادآور #${rid} حذف شد.` };
        }
        throw new EndpointError('عملیات یادآور نامعتبر است', { code: 'BAD_REQUEST' });
      },
    },

    settingsList: {
      access: 'owner',
      async run() {
        const [rows, s] = await Promise.all([
          db.select({ key: botSettings.key, value: botSettings.value, updatedAt: botSettings.updatedAt }).from(botSettings).orderBy(asc(botSettings.key)).all(),
          getSettingsMap(true),
        ]);
        const nowSec = Math.floor(Date.now() / 1000);
        const dndUntil = Number(s.dnd_until || 0) || 0;
        return {
          success: true,
          dndUntil,
          dndRemainingSec: dndUntil > nowSec ? dndUntil - nowSec : 0,
          adminChatId: s.admin_chat_id || String(OWNER_ID),
          autoBackupDays: Number(s.auto_backup_days ?? 7),
          primaryConnectionId: s.primary_connection_id || '',
          autoReplyMediaType: s.auto_reply_media_type || 'text',
          autoReplyFileId: s.auto_reply_file_id || '',
          items: rows.map(r => ({
            key: r.key,
            value: r.value,
            isKnown: Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, r.key),
            updatedAt: toUnixSec(r.updatedAt, 0),
          })),
        };
      },
    },

    settingsSet: {
      access: 'owner',
      async run(input) {
        const key = String(input?.key || '').trim();
        const value = String(input?.value ?? '');
        if (!key || !/^[a-zA-Z0-9_.:-]{1,120}$/.test(key)) {
          throw new EndpointError('کلید تنظیمات نامعتبر است', { code: 'BAD_REQUEST' });
        }
        await setSetting(key, value);
        const safeDesc = key === 'offsite_bot_token' ? '[SECRET]' : value.slice(0, 60);
        await recordActivity('update', `ویرایش مستقیم تنظیم «${key}» توسط مالک = ${safeDesc}`);
        return { success: true, key, value, message: `تنظیم «${key}» ذخیره شد.` };
      },
    },

    settingsDelete: {
      access: 'owner',
      async run(input) {
        const key = String(input?.key || '').trim();
        if (!key) throw new EndpointError('کلید نامعتبر است', { code: 'BAD_REQUEST' });
        await deleteSettings([key]);
        await recordActivity('update', `حذف کلید تنظیمات «${key}» توسط مالک`);
        return { success: true, key, message: `کلید «${key}» حذف شد.` };
      },
    },

    setDnd: {
      access: 'owner',
      async run(input) {
        if (Boolean(input?.off) || Number(input?.minutes) === 0) {
          await setSetting('dnd_until', '0');
          await recordActivity('update', 'حالت مزاحم نشو (DND) از پنل مالک خاموش شد');
          return { success: true, dndUntil: 0, dndRemainingSec: 0, message: 'حالت مزاحم نشو خاموش شد.' };
        }
        const minutes = Math.max(1, Math.min(1440, Math.floor(Number(input?.minutes) || 60)));
        const until = Math.floor(Date.now() / 1000) + minutes * 60;
        await setSetting('dnd_until', String(until));
        await recordActivity('update', `حالت مزاحم نشو (DND) برای ${minutes} دقیقه از پنل مالک فعال شد`);
        return { success: true, dndUntil: until, dndRemainingSec: minutes * 60, message: `حالت مزاحم نشو برای ${minutes} دقیقه فعال شد.` };
      },
    },

    tablesSummary: {
      access: 'owner',
      async run() {
        const counts = await Promise.all(TABLE_SPECS.map(([, , , tbl]) => db.$count(tbl).catch(() => 0)));
        return {
          success: true,
          tables: TABLE_SPECS.map(([name, labelFa, labelEn], idx) => ({ name, labelFa, labelEn, rows: Number(counts[idx]) || 0 })),
        };
      },
    },

    tableRows: {
      access: 'owner',
      async run(input) {
        const tableName = String(input?.table || '').trim();
        const spec = TABLE_MAP[tableName];
        if (!spec) throw new EndpointError('نام جدول معتبر نیست', { code: 'BAD_REQUEST' });
        const limit = Math.min(50, Math.max(5, Math.floor(Number(input?.limit) || 20)));
        const offset = Math.max(0, Math.floor(Number(input?.offset) || 0));
        const [total, rows] = await Promise.all([
          db.$count(spec.tbl).catch(() => 0),
          db.select().from(spec.tbl).orderBy(spec.order).limit(limit).offset(offset).all(),
        ]);
        return { success: true, table: tableName, total, limit, offset, rows };
      },
    },

    dailyStatsRebuild: {
      access: 'owner',
      async run(input) {
        const forceWipeHistory = Boolean(input?.wipeHistory);
        const [msgDays, editDays, custDays, existingRows] = await Promise.all([
          db.all(sql`
            SELECT
              date((CASE WHEN date > 100000000000 THEN date / 1000 ELSE date END) + 12600, 'unixepoch') AS day,
              COUNT(*) AS messages,
              COALESCE(SUM(CASE WHEN is_deleted = 1 THEN 1 ELSE 0 END), 0) AS deleted,
              COALESCE(SUM(CASE WHEN is_protected_or_timed = 1 OR backup_file_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS vaulted,
              COALESCE(SUM(COALESCE(file_size, 0)), 0) AS bytes
            FROM business_messages
            WHERE date IS NOT NULL AND date > 0
            GROUP BY 1
          `),
          db.all(sql`
            SELECT
              date((CASE WHEN edit_date > 100000000000 THEN edit_date / 1000 ELSE edit_date END) + 12600, 'unixepoch') AS day,
              COUNT(*) AS edits
            FROM message_edits
            WHERE edit_date IS NOT NULL AND edit_date > 0
            GROUP BY 1
          `),
          db.all(sql`
            SELECT
              date((CASE WHEN first_seen_at > 100000000000 THEN first_seen_at / 1000 ELSE first_seen_at END) + 12600, 'unixepoch') AS day,
              COUNT(*) AS new_customers
            FROM customer_profiles
            WHERE first_seen_at IS NOT NULL AND first_seen_at > 0
            GROUP BY 1
          `),
          db.select().from(dailyStats).all().catch(() => []),
        ]);

        const validDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
        const byDay = new Map();
        const ensureDay = (d) => {
          if (!validDay(d)) return null;
          if (!byDay.has(d)) {
            byDay.set(d, { date: d, messages: 0, edits: 0, deleted: 0, vaulted: 0, newCustomers: 0, bytes: 0 });
          }
          return byDay.get(d);
        };

        let earliestSurvivingMsgDay = null;
        for (const r of msgDays || []) {
          const item = ensureDay(r.day);
          if (!item) continue;
          if (!earliestSurvivingMsgDay || r.day < earliestSurvivingMsgDay) earliestSurvivingMsgDay = r.day;
          item.messages = Number(r.messages) || 0;
          item.deleted = Number(r.deleted) || 0;
          item.vaulted = Number(r.vaulted) || 0;
          item.bytes = Number(r.bytes) || 0;
        }
        for (const r of editDays || []) {
          const item = ensureDay(r.day);
          if (item) item.edits = Number(r.edits) || 0;
        }
        for (const r of custDays || []) {
          const item = ensureDay(r.day);
          if (item) item.newCustomers = Number(r.new_customers ?? r.newCustomers) || 0;
        }

        // Preserve pre-retention historical rollups so 3-day message retention never erases 30-day trend charts!
        if (!forceWipeHistory && Array.isArray(existingRows)) {
          for (const old of existingRows) {
            if (!validDay(old.date)) continue;
            const isBeforeSurvivingWindow = !earliestSurvivingMsgDay || old.date < earliestSurvivingMsgDay;
            const isBoundaryDay = earliestSurvivingMsgDay && old.date === earliestSurvivingMsgDay;
            const item = ensureDay(old.date);
            if (!item) continue;
            if (isBeforeSurvivingWindow) {
              item.messages = Math.max(item.messages, Number(old.messages) || 0);
              item.edits = Math.max(item.edits, Number(old.edits) || 0);
              item.deleted = Math.max(item.deleted, Number(old.deleted) || 0);
              item.vaulted = Math.max(item.vaulted, Number(old.vaulted) || 0);
              item.bytes = Math.max(item.bytes, Number(old.bytes) || 0);
              if (!custDays?.length) item.newCustomers = Math.max(item.newCustomers, Number(old.newCustomers) || 0);
            } else if (isBoundaryDay) {
              item.messages = Math.max(item.messages, Number(old.messages) || 0);
              item.edits = Math.max(item.edits, Number(old.edits) || 0);
              item.deleted = Math.max(item.deleted, Number(old.deleted) || 0);
              item.vaulted = Math.max(item.vaulted, Number(old.vaulted) || 0);
              item.bytes = Math.max(item.bytes, Number(old.bytes) || 0);
            }
          }
        }

        const rebuiltRows = Array.from(byDay.values()).sort((a, b) => a.date.localeCompare(b.date));
        if (forceWipeHistory) {
          await db.delete(dailyStats).run();
        }
        for (let i = 0; i < rebuiltRows.length; i += 25) {
          await Promise.all(
            rebuiltRows.slice(i, i + 25).map((row) =>
              db.insert(dailyStats)
                .values(row)
                .onConflictDoUpdate({
                  target: dailyStats.date,
                  set: {
                    messages: row.messages,
                    edits: row.edits,
                    deleted: row.deleted,
                    vaulted: row.vaulted,
                    newCustomers: row.newCustomers,
                    bytes: row.bytes,
                    updatedAt: sql`(unixepoch())`,
                  },
                })
                .run()
            )
          );
        }

        await recordActivity('maintenance', `بازسازی آمار روزانه نمودار برای ${rebuiltRows.length} روز از داده‌های واقعی`);
        return {
          success: true,
          daysCount: rebuiltRows.length,
          liveMessageDays: (msgDays || []).length,
          message: `آمار روزانه برای ${rebuiltRows.length} روز از داده‌های واقعی بازسازی و همگام شد.`,
        };
      },
    },

    syncCustomerCounters: {
      access: 'owner',
      async run() {
        const [msgStats, editStats, profiles] = await Promise.all([
          db.select({
            chatId: businessMessages.chatId,
            totalMessages: count(),
            totalDeleted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
            totalTimedMedia: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isProtectedOrTimed} = 1 THEN 1 ELSE 0 END), 0)`,
          }).from(businessMessages).groupBy(businessMessages.chatId).all(),
          db.select({ chatId: messageEdits.chatId, totalEdits: count() }).from(messageEdits).groupBy(messageEdits.chatId).all(),
          db.select({
            chatId: customerProfiles.chatId,
            totalMessages: customerProfiles.totalMessages,
            totalDeleted: customerProfiles.totalDeleted,
            totalTimedMedia: customerProfiles.totalTimedMedia,
            totalEdits: customerProfiles.totalEdits,
          }).from(customerProfiles).all(),
        ]);

        const msgByChat = new Map(msgStats.map(r => [r.chatId, {
          totalMessages: Number(r.totalMessages) || 0,
          totalDeleted: Number(r.totalDeleted) || 0,
          totalTimedMedia: Number(r.totalTimedMedia) || 0,
        }]));
        const editByChat = new Map(editStats.map(r => [r.chatId, Number(r.totalEdits) || 0]));

        // FIX: Store plain update specs and execute lazily in true 25-item chunks!
        const driftedSpecs = [];
        for (const p of profiles) {
          const m = msgByChat.get(p.chatId) || { totalMessages: 0, totalDeleted: 0, totalTimedMedia: 0 };
          const eCount = editByChat.get(p.chatId) || 0;
          if (
            (Number(p.totalMessages) || 0) !== m.totalMessages ||
            (Number(p.totalDeleted) || 0) !== m.totalDeleted ||
            (Number(p.totalTimedMedia) || 0) !== m.totalTimedMedia ||
            (Number(p.totalEdits) || 0) !== eCount
          ) {
            driftedSpecs.push({ chatId: p.chatId, ...m, totalEdits: eCount });
          }
        }

        for (let i = 0; i < driftedSpecs.length; i += 25) {
          await Promise.all(driftedSpecs.slice(i, i + 25).map(spec =>
            db.update(customerProfiles)
              .set({
                totalMessages: spec.totalMessages,
                totalDeleted: spec.totalDeleted,
                totalTimedMedia: spec.totalTimedMedia,
                totalEdits: spec.totalEdits,
              })
              .where(eq(customerProfiles.chatId, spec.chatId))
              .run()
          ));
        }

        const updatedCount = driftedSpecs.length;
        await recordActivity('maintenance', `همگام‌سازی شمارنده‌های ${updatedCount} پرونده مشتری از ${profiles.length} پرونده کل`);
        return {
          success: true,
          checkedCount: profiles.length,
          updatedCount,
          message: updatedCount > 0
            ? `شمارنده‌های ${updatedCount} پرونده از ${profiles.length} مخاطب با داده‌های واقعی همگام‌سازی شدند.`
            : `تمام ${profiles.length} پرونده از قبل دقیق و همگام بودند.`,
        };
      },
    },
  },
});
