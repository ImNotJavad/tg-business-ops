// tgcloud/lib/export/dbDump.js: Full SQLite SQL dump generator with secret masking support.
import { db, api, InputFile } from 'sdk';
import { asc, gt } from 'sdk/db';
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
} from '../../schema.js';
import { OWNER_ID, OWNER_SECRET_SETTING_KEYS, SECRET_MASK } from '../core/config.js';
import { escapeHtml, formatBytes, formatRtlHtml, ltrToken } from '../core/format.js';
import { formatDate, formatDateTimeCompact } from '../core/time.js';
import { ico } from '../core/icons.js';
import { getSettingsMap } from '../data/settings.js';
import { getLinkedGroup, sendToGroupCategory, recordActivity } from '../telegram/forum.js';

export async function exportFullDatabase(options = {}) {
  const startTime = Date.now();
  const maskSecrets = Boolean(options?.maskSecrets);

  const tableSpecs = [
    ['businessConnections', 'business_connections', businessConnections, true],
    ['businessMessages', 'business_messages', businessMessages, true],
    ['messageEdits', 'message_edits', messageEdits, true],
    ['customerProfiles', 'customer_profiles', customerProfiles, false],
    ['identityHistory', 'identity_history', identityHistory, true],
    ['customerReminders', 'customer_reminders', customerReminders, true],
    ['savedMacros', 'saved_macros', savedMacros, true],
    ['faqRules', 'faq_rules', faqRules, true],
    ['scheduledDeletions', 'scheduled_deletions', scheduledDeletions, true],
    ['keywordWatchlist', 'keyword_watchlist', keywordWatchlist, true],
    ['dailyStats', 'daily_stats', dailyStats, false],
    ['secondaryAdmins', 'secondary_admins', secondaryAdmins, true],
    ['spamRadarState', 'spam_radar_state', spamRadarState, false],
    ['botSettings', 'bot_settings', botSettings, false],
    ['activityLogs', 'activity_logs', activityLogs, true],
  ];

  const fetchTableRows = async (key, tbl, hasId) => {
    if (!hasId) {
      const rows = await db.select().from(tbl).all();
      if (key === 'botSettings') {
        return rows
          .filter(r => r.key && !String(r.key).startsWith('flood_') && r.key !== 'white_icons_dump')
          .map(r => (maskSecrets && OWNER_SECRET_SETTING_KEYS.has(r.key) ? { ...r, value: SECRET_MASK } : r));
      }
      return rows;
    }
    const collected = [];
    let lastId = 0;
    const BATCH = 1000;
    while (true) {
      const chunk = await db.select().from(tbl).where(gt(tbl.id, lastId)).orderBy(asc(tbl.id)).limit(BATCH).all();
      if (!chunk.length) break;
      collected.push(...chunk);
      if (chunk.length < BATCH) break;
      lastId = Number(chunk[chunk.length - 1].id) || 0;
      if (!lastId) break;
    }
    return collected;
  };

  const [tableEntries, group] = await Promise.all([
    Promise.all(tableSpecs.map(async ([key, , tbl, hasId]) => [key, await fetchTableRows(key, tbl, hasId)])),
    getLinkedGroup(),
  ]);
  const tables = Object.fromEntries(tableEntries);

  const dumpChunks = [
    `-- ========================================================\n`,
    `-- Telegram Business Logger SQLite Database Backup\n`,
    `-- Exported At: ${new Date().toISOString()} (${formatDate(Math.floor(startTime / 1000))})\n`,
    `-- Total Tables: ${tableSpecs.length}\n`,
    `-- ========================================================\n\n`,
    `PRAGMA foreign_keys = OFF;\n`,
    `BEGIN TRANSACTION;\n\n`,
  ];

  const camelToSnake = (s) => s.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
  const escapeSqlVal = (v) => {
    if (v === null || v === undefined) return 'NULL';
    if (v instanceof Date) {
      const ms = v.getTime();
      return Number.isFinite(ms) ? String(Math.floor(ms / 1000)) : 'NULL';
    }
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
    return `'${String(v).replace(/'/g, "''")}'`;
  };

  for (const [key, sqlTableName, tbl] of tableSpecs) {
    const rows = tables[key];
    dumpChunks.push(`-- Table: ${sqlTableName} (${rows.length} rows)\n`);
    if (rows.length > 0) {
      const jsCols = Object.keys(rows[0]).filter(c => c !== 'rawJson');
      const sqlCols = jsCols.map(c => tbl?.[c]?._colName || tbl?.[c]?.name || camelToSnake(c));
      const colPrefix = `INSERT INTO "${sqlTableName}" ("${sqlCols.join('", "')}") VALUES (`;
      for (const row of rows) {
        const vals = jsCols.map(c => escapeSqlVal(row[c])).join(', ');
        dumpChunks.push(colPrefix, vals, `);\n`);
      }
    }
    dumpChunks.push(`\n`);
  }

  dumpChunks.push(`COMMIT;\n`);
  const bytes = new TextEncoder().encode(dumpChunks.join(''));
  const fileName = `TGBusinessOps_Backup_${Date.now()}.sql`;
  const inputFile = new InputFile(bytes, fileName, { type: 'application/sql' });

  const totalRows = Object.values(tables).reduce((sum, rows) => sum + rows.length, 0);
  const tablesCount = Object.keys(tables).length;
  const sizeFormatted = formatBytes(bytes.byteLength);
  const settings = await getSettingsMap();
  const deliveryMode = settings.delivery_mode || 'group_prefer';
  const adminChat = Number(settings.admin_chat_id) || OWNER_ID;
  const nowSec = Math.floor(startTime / 1000);
  const groupTitle = group?.title || 'پی‌وی مالک';

  const caption =
    `${ico.db} <b>پشتیبان کامل پایگاه داده SQLite</b>\n\n` +
    `${ico.folder} <b>نام فایل:</b> <code>${ltrToken(fileName)}</code>\n` +
    `${ico.stats} <b>حجم:</b> <code>${ltrToken(sizeFormatted)}</code>\n` +
    `${ico.clock} <b>زمان صدور:</b> ${formatDateTimeCompact(nowSec)}\n` +
    `${ico.bullet} کل رکوردها: <b>${totalRows}</b> در <b>${tablesCount}</b> جدول\n` +
    `${ico.bullet} پیام‌ها: <b>${tables.businessMessages.length}</b> · ویرایش‌ها: <b>${tables.messageEdits.length}</b> · پرونده‌ها: <b>${tables.customerProfiles.length}</b>`;

  let sent = null;
  if (group?.groupId && deliveryMode !== 'direct_only' && deliveryMode !== 'dm_only') {
    sent = await sendToGroupCategory('backups', caption, { document: inputFile });
  }
  if ((!sent || deliveryMode === 'both') && adminChat > 0) {
    const dmFile = new InputFile(bytes, fileName, { type: 'application/sql' });
    const dmSent = await api.sendDocument({
      chat_id: adminChat,
      document: dmFile,
      caption: formatRtlHtml(caption),
      parse_mode: 'HTML',
    }).catch(() => null);
    sent = sent || dmSent;
  }
  if (!sent) {
    throw new Error(`ارسال فایل پشتیبان به «${escapeHtml(groupTitle)}» انجام نشد!`);
  }

  await recordActivity('backup', `تهیه نسخه پشتیبان کامل دیتابیس (${sizeFormatted}، ${tables.businessMessages.length} پیام، ${tablesCount} جدول)`, {
    fileName,
    size: bytes.byteLength,
    tablesCount,
    totalRows,
  });

  return { success: true, fileName, size: bytes.byteLength, sizeFormatted, totalRows, tablesCount, groupTitle };
}
