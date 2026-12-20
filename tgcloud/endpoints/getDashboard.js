// endpoints/getDashboard.js: Fast aggregated dashboard KPIs, trends (Tehran calendar), and system state.
import { db } from 'sdk';
import { eq, desc, asc, gt, gte, inArray, count, sql } from 'sdk/db';
import {
  businessMessages,
  messageEdits,
  customerProfiles,
  businessConnections,
  activityLogs,
  savedMacros,
  faqRules,
  keywordWatchlist,
  scheduledDeletions,
  customerReminders,
  dailyStats,
} from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import { assertAccess } from '../lib/core/auth.js';
import { formatBytes, formatCustomerDisplayName, parseMetaSafe, toUnixSec } from '../lib/core/format.js';
import { getTehranDateKey, getTehranTime } from '../lib/core/time.js';
import { getSettingsMap } from '../lib/data/settings.js';
import { getFileStats } from '../lib/data/stats.js';
import { getSecretaryScheduleMode, isSecretaryScheduleActive } from '../lib/domain/secretary.js';

export default async function (input, ctx) {
  await assertAccess(ctx, 'read');

  const trendCutoff = getTehranDateKey(new Date(Date.now() - 30 * 86400 * 1000));
  const thirtyDaysAgoSec = Math.floor(Date.now() / 1000) - 30 * 86400;

  const [
    msgAgg,
    custAgg,
    totalEdits,
    totalMacros,
    totalFaqRules,
    totalWatchlist,
    pendingDeletions,
    pendingRemindersCount,
    upcomingRaw,
    activeConns,
    settings,
    fileStats,
    recentLogs,
    dailyStatRows,
    hourlyRows,
    topActiveRows,
    topDeletersRows,
    securityFeedRows,
  ] = await Promise.all([
    db.select({
      totalMessages: count(),
      totalDeleted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
    }).from(businessMessages).get(),
    db.select({
      totalCustomers: count(),
      vipCustomers: sql`COALESCE(SUM(CASE WHEN ${customerProfiles.isVip} = 1 THEN 1 ELSE 0 END), 0)`,
    }).from(customerProfiles).get(),
    db.$count(messageEdits),
    db.$count(savedMacros),
    db.$count(faqRules),
    db.$count(keywordWatchlist),
    db.$count(scheduledDeletions, eq(scheduledDeletions.status, 'pending')),
    db.$count(customerReminders, inArray(customerReminders.status, ['pending', 'snoozed'])),
    db.select()
      .from(customerReminders)
      .where(inArray(customerReminders.status, ['pending', 'snoozed']))
      .orderBy(asc(customerReminders.remindAt))
      .limit(5)
      .all(),
    db.select({ id: businessConnections.id, isEnabled: businessConnections.isEnabled }).from(businessConnections).all(),
    getSettingsMap(),
    getFileStats(),
    db.select({
      id: activityLogs.id,
      type: activityLogs.type,
      details: activityLogs.details,
      createdAt: activityLogs.createdAt,
    }).from(activityLogs).orderBy(desc(activityLogs.id)).limit(8).all(),
    db.select().from(dailyStats).where(gte(dailyStats.date, trendCutoff)).orderBy(asc(dailyStats.date)).all().catch(() => []),
    db.select({ date: businessMessages.date })
      .from(businessMessages)
      .where(gte(businessMessages.date, thirtyDaysAgoSec))
      .orderBy(desc(businessMessages.date))
      .limit(5000)
      .all()
      .catch(() => []),
    db.select({
      chatId: customerProfiles.chatId,
      firstName: customerProfiles.firstName,
      lastName: customerProfiles.lastName,
      username: customerProfiles.username,
      isVip: customerProfiles.isVip,
      totalMessages: customerProfiles.totalMessages,
      totalDeleted: customerProfiles.totalDeleted,
      totalEdits: customerProfiles.totalEdits,
    }).from(customerProfiles).orderBy(desc(customerProfiles.totalMessages)).limit(5).all().catch(() => []),
    db.select({
      chatId: customerProfiles.chatId,
      firstName: customerProfiles.firstName,
      lastName: customerProfiles.lastName,
      username: customerProfiles.username,
      isVip: customerProfiles.isVip,
      totalMessages: customerProfiles.totalMessages,
      totalDeleted: customerProfiles.totalDeleted,
    }).from(customerProfiles).where(gt(customerProfiles.totalDeleted, 0)).orderBy(desc(customerProfiles.totalDeleted)).limit(5).all().catch(() => []),
    db.select({
      id: activityLogs.id,
      type: activityLogs.type,
      details: activityLogs.details,
      meta: activityLogs.meta,
      createdAt: activityLogs.createdAt,
    }).from(activityLogs).where(eq(activityLogs.type, 'security')).orderBy(desc(activityLogs.id)).limit(10).all().catch(() => []),
  ]);

  let upcomingReminders = [];
  if (upcomingRaw.length > 0) {
    const remChatIds = [...new Set(upcomingRaw.map(r => r.chatId).filter(id => id != null))];
    const remProfiles = remChatIds.length > 0
      ? await db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
        }).from(customerProfiles).where(inArray(customerProfiles.chatId, remChatIds)).all()
      : [];
    const remProfileMap = new Map(remProfiles.map(p => [p.chatId, p]));
    upcomingReminders = upcomingRaw.map(r => ({
      ...r,
      createdAt: toUnixSec(r.createdAt, 0),
      customerName: formatCustomerDisplayName(remProfileMap.get(r.chatId), r.chatId),
    }));
  }

  const linkedGid = Number(settings.log_group_id);
  const linkedGroup = (Number.isSafeInteger(linkedGid) && linkedGid !== 0)
    ? { id: linkedGid, title: settings.log_group_title || 'سوپرگروه پایش مرکزی' }
    : null;

  const secMode = getSecretaryScheduleMode(settings);
  const secActive = isSecretaryScheduleActive(settings);

  const buildSeries = (days) => {
    const now = new Date();
    const dayMs = 86400 * 1000;
    const dayKeys = [];
    for (let i = 0; i < days; i++) {
      dayKeys.push(getTehranDateKey(new Date(now.getTime() - (days - 1 - i) * dayMs)));
    }
    const byDate = new Map(dailyStatRows.filter(r => r.date >= dayKeys[0]).map(r => [r.date, r]));
    const safe = (v) => Math.max(0, Number(v) || 0);

    let remainingBytes = fileStats.totalBytes;
    let remainingVaulted = fileStats.totalVaulted;
    const storageByDate = new Map();
    const vaultedByDate = new Map();
    for (let i = dayKeys.length - 1; i >= 0; i--) {
      storageByDate.set(dayKeys[i], remainingBytes);
      vaultedByDate.set(dayKeys[i], remainingVaulted);
      const r = byDate.get(dayKeys[i]);
      if (r) {
        remainingBytes -= safe(r.bytes);
        remainingVaulted -= safe(r.vaulted);
      }
    }

    return dayKeys.map((dateKey, i) => {
      const d = new Date(now.getTime() - (days - 1 - i) * dayMs);
      const r = byDate.get(dateKey) || {};
      const storageMB = Number((Math.max(0, storageByDate.get(dateKey) || 0) / (1024 * 1024)).toFixed(2));
      let labelFa = `${d.getMonth() + 1}/${d.getDate()}`;
      try { labelFa = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', month: 'short', day: 'numeric' }).format(d); } catch {}
      const labelEn = d.toLocaleDateString('en-US', { timeZone: 'Asia/Tehran', month: 'short', day: 'numeric' });
      return {
        date: dateKey,
        labelFa,
        labelEn,
        messages: safe(r.messages),
        edits: safe(r.edits),
        deleted: safe(r.deleted),
        newCustomers: safe(r.newCustomers),
        storageMB,
        vaultedFiles: Math.max(0, vaultedByDate.get(dateKey) || 0),
      };
    });
  };

  const enabledConns = activeConns.filter(c => Boolean(c.isEnabled));
  const nowSec = Math.floor(Date.now() / 1000);
  const dndUntil = Number(settings.dnd_until || 0) || 0;
  const d30 = buildSeries(30);
  const trends = input?.compactTrends ? { d30 } : { d7: d30.slice(-7), d14: d30.slice(-14), d30 };

  const hourlyActivity = Array(24).fill(0);
  for (const r of hourlyRows || []) {
    const ts = Number(r.date);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const { hour } = getTehranTime(ts);
    if (hour >= 0 && hour < 24) hourlyActivity[hour] += 1;
  }

  const topActive = (topActiveRows || []).map((u) => ({
    chatId: u.chatId,
    name: formatCustomerDisplayName(u, u.chatId),
    username: u.username || null,
    isVip: Boolean(u.isVip),
    totalMessages: Number(u.totalMessages) || 0,
    totalDeleted: Number(u.totalDeleted) || 0,
    totalEdits: Number(u.totalEdits) || 0,
  }));

  const topDeleters = (topDeletersRows || []).map((u) => {
    const msgs = Math.max(1, Number(u.totalMessages) || 1);
    const dels = Number(u.totalDeleted) || 0;
    return {
      chatId: u.chatId,
      name: formatCustomerDisplayName(u, u.chatId),
      username: u.username || null,
      isVip: Boolean(u.isVip),
      totalMessages: Number(u.totalMessages) || 0,
      totalDeleted: dels,
      deleteRate: Math.min(100, Math.round((dels / msgs) * 100)),
    };
  });

  const securityFeed = (securityFeedRows || []).map((l) => {
    const meta = parseMetaSafe(l.meta);
    const customerId = meta && typeof meta === 'object' ? (Number(meta.customerId || meta.chatId) || null) : null;
    return {
      id: l.id,
      type: l.type,
      details: String(l.details || '').replace(/<[^>]+>/g, ''),
      customerId,
      createdAt: toUnixSec(l.createdAt, 0),
    };
  });

  return {
    ownerId: OWNER_ID,
    stats: {
      totalMessages: Number(msgAgg?.totalMessages) || 0,
      totalEdits,
      totalDeleted: Number(msgAgg?.totalDeleted) || 0,
      totalCustomers: Number(custAgg?.totalCustomers) || 0,
      vipCustomers: Number(custAgg?.vipCustomers) || 0,
      totalMacros,
      totalFaqRules,
      totalWatchlist,
      pendingDeletions,
      pendingScheduledDeletions: pendingDeletions,
      pendingReminders: pendingRemindersCount,
      totalFiles: fileStats.totalFiles,
      totalBytes: fileStats.totalBytes,
      formattedStorage: formatBytes(fileStats.totalBytes),
      vaultedFiles: fileStats.totalVaulted,
      mediaBreakdown: fileStats.breakdown,
    },
    insights: {
      hourlyActivity,
      topActive,
      topDeleters,
      securityFeed,
    },
    upcomingReminders,
    system: {
      businessActive: enabledConns.length > 0,
      activeConnections: enabledConns.length,
      totalConnections: activeConns.length,
      connectedAccounts: enabledConns.length,
      primaryConnectionId: settings.primary_connection_id || null,
      dndUntil,
      dndActive: dndUntil > nowSec,
      linkedGroup,
      linkedGroupTitle: linkedGroup?.title || null,
      retentionDays: Number(settings.default_retention_days || 0),
      antiWipeShield: settings.anti_wipe_enabled !== 'false',
      antiWipeEnabled: settings.anti_wipe_enabled !== 'false',
      antiWipeCount: settings.anti_wipe_count || '5',
      antiWipeWindowSec: settings.anti_wipe_window_sec || '60',
      antiWipeThreshold: `${settings.anti_wipe_count || '5'} / ${settings.anti_wipe_window_sec || '60'}s`,
      antiWipeAutoVip: settings.anti_wipe_auto_vip === 'true',
      reactionLoggerEnabled: settings.reaction_logger_enabled !== 'false',
      autoVaultAllTimed: settings.auto_vault_all_timed !== 'false',
      threatRadarEnabled: settings.threat_radar_enabled !== 'false',
      panicModeActive: settings.panic_mode_active === 'true',
      secretaryEnabled: settings.auto_reply_enabled === 'true',
      secretaryMode: secMode,
      secretaryActive: secActive,
      secretaryActiveNow: secActive,
    },
    recentLogs: recentLogs.map(l => ({
      ...l,
      details: String(l.details || '').replace(/<[^>]+>/g, ''),
      createdAt: toUnixSec(l.createdAt, 0),
    })),
    trends,
  };
}
