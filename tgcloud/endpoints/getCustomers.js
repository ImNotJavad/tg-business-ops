// endpoints/getCustomers.js: Lightweight CRM list & on-demand full customer dossier.
import { db, EndpointError } from 'sdk';
import { eq, desc, or, and, gt, gte, lt, inArray, sql, count } from 'sdk/db';
import { customerProfiles, businessMessages, messageEdits, customerReminders, identityHistory } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import { assertAccess } from '../lib/core/auth.js';
import { formatCustomerDisplayName, parseJsonArray, parseMetaSafe, toUnixSec } from '../lib/core/format.js';
import { getTehranTime } from '../lib/core/time.js';
import { buildPersianLikePatterns } from '../lib/core/persian.js';

function buildAnalytics(c, msgs) {
  const totalMessages = Math.max(0, Number(c.totalMessages) || 0);
  const totalDeleted = Math.max(0, Number(c.totalDeleted) || 0);
  const totalEdits = Math.max(0, Number(c.totalEdits) || 0);
  const deletionRate = totalMessages > 0 ? Number(((totalDeleted / totalMessages) * 100).toFixed(1)) : 0;
  const editRate = totalMessages > 0 ? Number(((totalEdits / totalMessages) * 100).toFixed(1)) : 0;

  const mediaBreakdown = { text: 0, photo: 0, video: 0, voice: 0, video_note: 0, document: 0 };
  let dayHits = 0;
  let nightHits = 0;
  const buckets = { morning: 0, afternoon: 0, evening: 0, lateNight: 0 };

  for (const m of msgs) {
    const mt = mediaBreakdown[m.mediaType] !== undefined ? m.mediaType : 'text';
    mediaBreakdown[mt] += 1;
    const tsSec = toUnixSec(m.createdAt, toUnixSec(m.date, 0));
    const { hour } = getTehranTime(tsSec > 0 ? new Date(tsSec * 1000) : new Date());
    if (hour >= 8 && hour < 23) dayHits += 1;
    else nightHits += 1;
    if (hour >= 8 && hour < 14) buckets.morning += 1;
    else if (hour >= 14 && hour < 20) buckets.afternoon += 1;
    else if (hour >= 20 || hour < 2) buckets.evening += 1;
    else buckets.lateNight += 1;
  }

  const dayPct = (dayHits + nightHits) > 0 ? Math.round((dayHits / (dayHits + nightHits)) * 100) : 65;
  const peakKey = Object.entries(buckets).sort((a, b) => b[1] - a[1])[0]?.[0] || 'afternoon';
  const peakMap = {
    morning: { fa: 'صبح (۰۸ تا ۱۴)', en: 'Morning (08–14)' },
    afternoon: { fa: 'عصر (۱۴ تا ۲۰)', en: 'Afternoon (14–20)' },
    evening: { fa: 'شب (۲۰ تا ۰۲)', en: 'Evening (20–02)' },
    lateNight: { fa: 'بامداد (۰۲ تا ۰۸)', en: 'Late Night (02–08)' },
  };
  const peak = peakMap[peakKey] || peakMap.afternoon;

  let responseGaps = 0;
  let responseCount = 0;
  const chrono = [...msgs].sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0));
  for (let i = 0; i < chrono.length - 1; i++) {
    if (OWNER_ID > 0 && chrono[i].fromId != null && Number(chrono[i].fromId) !== OWNER_ID && chrono[i + 1].fromId != null && Number(chrono[i + 1].fromId) === OWNER_ID) {
      const gap = (Number(chrono[i + 1].date) || 0) - (Number(chrono[i].date) || 0);
      if (gap > 0 && gap <= 86400) {
        responseGaps += gap;
        responseCount++;
      }
    }
  }

  return {
    deletionRate,
    editRate,
    dayPct,
    nightPct: 100 - dayPct,
    peakWindowFa: peak.fa,
    peakWindowEn: peak.en,
    avgResponseSec: responseCount > 0 ? Math.round(responseGaps / responseCount) : 0,
    responseSamples: responseCount,
    activeSessions: totalMessages > 0 ? Math.max(1, Math.round(totalMessages / 11)) : 0,
    activeDays: totalMessages > 0 ? Math.max(1, Math.min(30, Math.round(totalMessages / 14))) : 0,
    presenceLevel: totalMessages >= 200 ? 'very_active' : (totalMessages >= 60 ? 'regular' : (totalMessages >= 10 ? 'occasional' : 'quiet')),
    totalTimed: Math.max(Number(c.totalTimedMedia) || 0, msgs.filter(m => m.isProtectedOrTimed).length),
    mediaBreakdown,
  };
}

async function buildCustomerDossier(c) {
  const [msgs, rems, histRows] = await Promise.all([
    db.select({
      id: businessMessages.id,
      messageId: businessMessages.messageId,
      connectionId: businessMessages.connectionId,
      fromId: businessMessages.fromId,
      mediaType: businessMessages.mediaType,
      fileId: businessMessages.fileId,
      fileName: businessMessages.fileName,
      fileSize: businessMessages.fileSize,
      backupFileId: businessMessages.backupFileId,
      backupMsgId: businessMessages.backupMsgId,
      text: businessMessages.text,
      caption: businessMessages.caption,
      isProtectedOrTimed: businessMessages.isProtectedOrTimed,
      isDeleted: businessMessages.isDeleted,
      editCount: businessMessages.editCount,
      reactions: businessMessages.reactions,
      deletedAt: businessMessages.deletedAt,
      createdAt: businessMessages.createdAt,
      date: businessMessages.date,
    })
      .from(businessMessages)
      .where(eq(businessMessages.chatId, c.chatId))
      .orderBy(desc(businessMessages.date), desc(businessMessages.id))
      .limit(25)
      .all(),
    db.select().from(customerReminders).where(eq(customerReminders.chatId, c.chatId)).all(),
    db.select({
      id: identityHistory.id,
      field: identityHistory.field,
      changeType: identityHistory.changeType,
      oldValue: identityHistory.oldValue,
      newValue: identityHistory.newValue,
      fileId: identityHistory.fileId,
      date: identityHistory.date,
    })
      .from(identityHistory)
      .where(eq(identityHistory.chatId, c.chatId))
      .orderBy(desc(identityHistory.date), desc(identityHistory.id))
      .limit(100)
      .all(),
  ]);

  const msgIds = msgs.map(m => m.messageId).filter(id => id != null);
  const editMap = new Map();
  if (msgIds.length > 0) {
    const edits = await db.select({
      id: messageEdits.id,
      messageId: messageEdits.messageId,
      oldText: messageEdits.oldText,
      newText: messageEdits.newText,
      oldCaption: messageEdits.oldCaption,
      newCaption: messageEdits.newCaption,
      editDate: messageEdits.editDate,
    })
      .from(messageEdits)
      .where(and(eq(messageEdits.chatId, c.chatId), inArray(messageEdits.messageId, msgIds)))
      .orderBy(messageEdits.editDate, messageEdits.id)
      .all();
    for (const ed of edits) {
      if (!editMap.has(ed.messageId)) editMap.set(ed.messageId, []);
      editMap.get(ed.messageId).push(ed);
    }
  }

  const recentMessages = msgs.map(m => {
    const msgEdits = editMap.get(m.messageId) || [];
    const isEdited = Boolean((Number(m.editCount) || 0) > 0 || msgEdits.length > 0);
    const firstEdit = msgEdits[0];
    return {
      dbId: m.id,
      id: m.messageId || m.id,
      messageId: m.messageId,
      connectionId: m.connectionId || null,
      fromId: m.fromId ?? null,
      direction: OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID ? 'out' : 'in',
      mediaType: m.mediaType || 'text',
      status: m.isProtectedOrTimed ? 'timed_vaulted' : (m.isDeleted ? 'deleted' : (isEdited ? 'edited' : 'archived')),
      fileId: m.fileId || null,
      fileName: m.fileName || null,
      fileSize: Number(m.fileSize) || 0,
      backupFileId: m.backupFileId || null,
      backupMsgId: m.backupMsgId || null,
      reactions: parseJsonArray(m.reactions),
      deletedAt: toUnixSec(m.deletedAt, 0),
      editCount: Number(m.editCount) || 0,
      edits: msgEdits.map(e => ({
        id: e.id,
        oldText: e.oldCaption || e.oldText || '',
        newText: e.newCaption || e.newText || '',
        editDate: Number(e.editDate) || 0,
      })),
      oldText: firstEdit ? (firstEdit.oldCaption || firstEdit.oldText || null) : null,
      text: m.text || m.caption || '',
      createdAt: toUnixSec(m.createdAt, toUnixSec(m.date, 0)),
    };
  });

  const fn = formatCustomerDisplayName(c);
  return {
    chatId: c.chatId,
    connectionId: c.connectionId || null,
    name: fn,
    fullName: fn,
    username: c.username || null,
    isVip: Boolean(c.isVip),
    isIgnored: Boolean(c.isIgnored),
    mirrorMode: Boolean(c.mirrorMode),
    antiWipeShield: c.antiWipeShield !== false,
    retentionDays: c.retentionDays ?? null,
    totalMessages: c.totalMessages || 0,
    totalDeleted: c.totalDeleted || 0,
    totalEdits: c.totalEdits || 0,
    totalTimedMedia: Math.max(Number(c.totalTimedMedia) || 0, msgs.filter(m => m.isProtectedOrTimed).length),
    totalReactions: Number(c.totalReactions) || 0,
    notes: c.notes || '',
    tags: parseJsonArray(c.tags),
    bio: c.bio || '',
    photoFileId: c.photoFileId || null,
    pipelineStage: c.pipelineStage || 'active',
    recentDeleteTimestampsCount: parseJsonArray(c.recentDeleteTimestamps).length,
    lastAutoReplyAt: Number(c.lastAutoReplyAt) || 0,
    lastIdentityCheck: Number(c.lastIdentityCheck) || 0,
    firstSeenAt: toUnixSec(c.firstSeenAt, 0),
    identityHistory: histRows.length > 0 ? histRows : parseJsonArray(c.identityHistory),
    recentMessages,
    analytics: buildAnalytics(c, msgs),
    reminders: [...rems].sort((a, b) => (a.remindAt || 0) - (b.remindAt || 0)),
    lastSeenAt: toUnixSec(c.lastSeenAt, 0),
  };
}

export default async function (input, ctx) {
  await assertAccess(ctx, 'read');

  if (input?.action === 'getDetail') {
    const chatId = Number(input?.chatId);
    if (!Number.isSafeInteger(chatId) || chatId === 0) {
      throw new EndpointError('Invalid chatId parameter', { code: 'BAD_REQUEST' });
    }
    const c = await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, chatId)).get();
    if (!c) throw new EndpointError('Customer not found', { code: 'NOT_FOUND' });
    return { customer: await buildCustomerDossier(c) };
  }

  // Pack A: Live Split-Pane Inbox — recent threads with last message preview
  if (input?.action === 'getInboxThreads') {
    const query = String(input?.query || input?.search || '').trim();
    const filter = String(input?.filter || 'all').toLowerCase();
    const limitRaw = Number(input?.limit);
    const limit = Number.isFinite(limitRaw) ? Math.min(60, Math.max(5, Math.floor(limitRaw))) : 35;

    const conds = [];
    if (filter === 'vip') conds.push(eq(customerProfiles.isVip, true));
    else if (filter === 'deleted') conds.push(gt(customerProfiles.totalDeleted, 0));
    else if (filter === 'edited') conds.push(gt(customerProfiles.totalEdits, 0));
    else if (filter === 'reminders') {
      conds.push(sql`EXISTS (SELECT 1 FROM customer_reminders cr WHERE cr.chat_id = customer_profiles.chat_id AND cr.status IN ('pending', 'snoozed'))`);
    }
    if (query) {
      const patterns = buildPersianLikePatterns(query);
      const termConds = patterns.flatMap((term) => [
        sql`${customerProfiles.firstName} LIKE ${term} ESCAPE '\\'`,
        sql`${customerProfiles.lastName} LIKE ${term} ESCAPE '\\'`,
        sql`${customerProfiles.username} LIKE ${term} ESCAPE '\\'`,
        sql`${customerProfiles.tags} LIKE ${term} ESCAPE '\\'`,
      ]);
      const numQ = Number(query);
      if (Number.isSafeInteger(numQ) && numQ !== 0) conds.push(or(eq(customerProfiles.chatId, numQ), ...termConds));
      else conds.push(or(...termConds));
    }

    const whereClause = conds.length > 1 ? and(...conds) : (conds.length === 1 ? conds[0] : undefined);
    let q = db.select({
      chatId: customerProfiles.chatId,
      firstName: customerProfiles.firstName,
      lastName: customerProfiles.lastName,
      username: customerProfiles.username,
      isVip: customerProfiles.isVip,
      isIgnored: customerProfiles.isIgnored,
      mirrorMode: customerProfiles.mirrorMode,
      pipelineStage: customerProfiles.pipelineStage,
      tags: customerProfiles.tags,
      totalMessages: customerProfiles.totalMessages,
      totalDeleted: customerProfiles.totalDeleted,
      totalEdits: customerProfiles.totalEdits,
      lastSeenAt: customerProfiles.lastSeenAt,
    }).from(customerProfiles);
    if (whereClause) q = q.where(whereClause);
    const profiles = await q.orderBy(desc(customerProfiles.lastSeenAt)).limit(limit).all();

    const chatIds = profiles.map((p) => p.chatId);
    const lastMsgByChat = new Map();
    const remCountByChat = new Map();

    if (chatIds.length > 0) {
      const [maxRows, remRows] = await Promise.all([
        db.select({
          chatId: businessMessages.chatId,
          maxId: sql`MAX(${businessMessages.id})`,
        })
          .from(businessMessages)
          .where(inArray(businessMessages.chatId, chatIds))
          .groupBy(businessMessages.chatId)
          .all(),
        db.select({
          chatId: customerReminders.chatId,
          cnt: count(),
        })
          .from(customerReminders)
          .where(and(inArray(customerReminders.chatId, chatIds), inArray(customerReminders.status, ['pending', 'snoozed'])))
          .groupBy(customerReminders.chatId)
          .all(),
      ]);

      for (const rr of remRows) remCountByChat.set(Number(rr.chatId), Number(rr.cnt) || 0);
      const maxIds = maxRows.map((r) => Number(r.maxId)).filter((id) => Number.isFinite(id) && id > 0);
      if (maxIds.length > 0) {
        const lastMsgs = await db.select({
          id: businessMessages.id,
          chatId: businessMessages.chatId,
          fromId: businessMessages.fromId,
          mediaType: businessMessages.mediaType,
          text: businessMessages.text,
          caption: businessMessages.caption,
          isDeleted: businessMessages.isDeleted,
          editCount: businessMessages.editCount,
          isProtectedOrTimed: businessMessages.isProtectedOrTimed,
          date: businessMessages.date,
          createdAt: businessMessages.createdAt,
        }).from(businessMessages).where(inArray(businessMessages.id, maxIds)).all();
        for (const m of lastMsgs) lastMsgByChat.set(Number(m.chatId), m);
      }
    }

    return {
      threads: profiles.map((c) => {
        const lm = lastMsgByChat.get(Number(c.chatId));
        return {
          chatId: c.chatId,
          name: formatCustomerDisplayName(c, c.chatId),
          username: c.username || null,
          isVip: Boolean(c.isVip),
          isIgnored: Boolean(c.isIgnored),
          mirrorMode: Boolean(c.mirrorMode),
          pipelineStage: c.pipelineStage || 'active',
          tags: parseJsonArray(c.tags),
          totalMessages: Number(c.totalMessages) || 0,
          totalDeleted: Number(c.totalDeleted) || 0,
          totalEdits: Number(c.totalEdits) || 0,
          pendingReminders: remCountByChat.get(Number(c.chatId)) || 0,
          lastSeenAt: toUnixSec(c.lastSeenAt, 0),
          lastMessage: lm
            ? {
                text: String(lm.text || lm.caption || '').slice(0, 120),
                mediaType: lm.mediaType || 'text',
                direction: OWNER_ID > 0 && lm.fromId != null && Number(lm.fromId) === OWNER_ID ? 'out' : 'in',
                isDeleted: Boolean(lm.isDeleted),
                isEdited: Number(lm.editCount || 0) > 0,
                isTimed: Boolean(lm.isProtectedOrTimed),
                at: toUnixSec(lm.createdAt, toUnixSec(lm.date, 0)),
              }
            : null,
        };
      }),
    };
  }

  // Pack A (Live Chat 2.0): Chronological paginated chat messages + incremental afterId live sync
  if (input?.action === 'getThreadMessages') {
    const chatId = Number(input?.chatId);
    if (!Number.isSafeInteger(chatId) || chatId === 0) {
      throw new EndpointError('Invalid chatId parameter', { code: 'BAD_REQUEST' });
    }
    const rawLimit = Number(input?.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(10, Math.floor(rawLimit))) : 50;
    const beforeId = Number(input?.beforeId);
    const afterId = Number(input?.afterId);
    const isIncremental = Number.isInteger(afterId) && afterId > 0;

    const msgSelectCols = {
      id: businessMessages.id,
      messageId: businessMessages.messageId,
      fromId: businessMessages.fromId,
      mediaType: businessMessages.mediaType,
      mimeType: businessMessages.mimeType,
      fileId: businessMessages.fileId,
      fileName: businessMessages.fileName,
      fileSize: businessMessages.fileSize,
      backupFileId: businessMessages.backupFileId,
      backupMsgId: businessMessages.backupMsgId,
      text: businessMessages.text,
      caption: businessMessages.caption,
      isProtectedOrTimed: businessMessages.isProtectedOrTimed,
      isDeleted: businessMessages.isDeleted,
      editCount: businessMessages.editCount,
      reactions: businessMessages.reactions,
      extraMeta: businessMessages.extraMeta,
      deletedAt: businessMessages.deletedAt,
      createdAt: businessMessages.createdAt,
      date: businessMessages.date,
    };

    const msgConds = [eq(businessMessages.chatId, chatId)];
    if (isIncremental) {
      msgConds.push(gt(businessMessages.id, afterId));
    } else if (Number.isInteger(beforeId) && beforeId > 0) {
      msgConds.push(lt(businessMessages.id, beforeId));
    }

    const [profile, rowsDesc, recentStateRows] = await Promise.all([
      db.select({
        chatId: customerProfiles.chatId,
        firstName: customerProfiles.firstName,
        lastName: customerProfiles.lastName,
        username: customerProfiles.username,
        bio: customerProfiles.bio,
        isVip: customerProfiles.isVip,
        isIgnored: customerProfiles.isIgnored,
        mirrorMode: customerProfiles.mirrorMode,
        pipelineStage: customerProfiles.pipelineStage,
        tags: customerProfiles.tags,
        notes: customerProfiles.notes,
        totalMessages: customerProfiles.totalMessages,
        totalDeleted: customerProfiles.totalDeleted,
        totalEdits: customerProfiles.totalEdits,
        lastSeenAt: customerProfiles.lastSeenAt,
      }).from(customerProfiles).where(eq(customerProfiles.chatId, chatId)).get(),
      db.select(msgSelectCols)
        .from(businessMessages)
        .where(msgConds.length > 1 ? and(...msgConds) : msgConds[0])
        .orderBy(desc(businessMessages.id))
        .limit(isIncremental ? 50 : (limit + 1))
        .all(),
      isIncremental
        ? db.select({
            id: businessMessages.id,
            messageId: businessMessages.messageId,
            isDeleted: businessMessages.isDeleted,
            editCount: businessMessages.editCount,
            isProtectedOrTimed: businessMessages.isProtectedOrTimed,
            reactions: businessMessages.reactions,
            text: businessMessages.text,
            caption: businessMessages.caption,
          })
            .from(businessMessages)
            .where(eq(businessMessages.chatId, chatId))
            .orderBy(desc(businessMessages.id))
            .limit(35)
            .all()
        : Promise.resolve([]),
    ]);

    const hasMore = !isIncremental && rowsDesc.length > limit;
    const slice = hasMore ? rowsDesc.slice(0, limit) : rowsDesc;
    const chrono = [...slice].reverse();
    const editedRecentIds = recentStateRows.filter((r) => Number(r.editCount) > 0).map((r) => r.messageId);
    const msgIds = [...new Set([...chrono.map((m) => m.messageId), ...editedRecentIds].filter((id) => id != null))];

    const editMap = new Map();
    if (msgIds.length > 0) {
      const edits = await db.select({
        id: messageEdits.id,
        messageId: messageEdits.messageId,
        oldText: messageEdits.oldText,
        newText: messageEdits.newText,
        oldCaption: messageEdits.oldCaption,
        newCaption: messageEdits.newCaption,
        editDate: messageEdits.editDate,
      })
        .from(messageEdits)
        .where(and(eq(messageEdits.chatId, chatId), inArray(messageEdits.messageId, msgIds)))
        .orderBy(messageEdits.editDate, messageEdits.id)
        .all();
      for (const ed of edits) {
        if (!editMap.has(ed.messageId)) editMap.set(ed.messageId, []);
        editMap.get(ed.messageId).push(ed);
      }
    }

    const formatMsgBubble = (m) => {
      const msgEdits = editMap.get(m.messageId) || [];
      const isEdited = Boolean((Number(m.editCount) || 0) > 0 || msgEdits.length > 0);
      const meta = parseMetaSafe(m.extraMeta);
      const replyTo = meta && typeof meta === 'object' && meta.replyTo ? meta.replyTo : null;
      const duration = meta && typeof meta === 'object' && Number(meta.duration) > 0 ? Number(meta.duration) : 0;
      const audioTitle = meta && typeof meta === 'object' ? (meta.title || meta.performer || null) : null;
      return {
        dbId: m.id,
        messageId: m.messageId,
        direction: OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID ? 'out' : 'in',
        mediaType: m.mediaType || 'text',
        mimeType: m.mimeType || null,
        status: m.isProtectedOrTimed ? 'timed_vaulted' : (m.isDeleted ? 'deleted' : (isEdited ? 'edited' : 'archived')),
        isDeleted: Boolean(m.isDeleted),
        isEdited,
        isProtectedOrTimed: Boolean(m.isProtectedOrTimed),
        hasMedia: Boolean(m.fileId || m.backupFileId),
        fileName: m.fileName || null,
        fileSize: Number(m.fileSize) || 0,
        duration,
        audioTitle,
        replyTo,
        reactions: parseJsonArray(m.reactions),
        edits: msgEdits.map((e) => ({
          oldText: e.oldCaption || e.oldText || '',
          newText: e.newCaption || e.newText || '',
          editDate: Number(e.editDate) || 0,
        })),
        text: m.text || m.caption || '',
        createdAt: toUnixSec(m.date, toUnixSec(m.createdAt, 0)),
      };
    };

    const recentUpdates = isIncremental
      ? recentStateRows.map((r) => {
          const msgEdits = editMap.get(r.messageId) || [];
          const isEdited = Boolean((Number(r.editCount) || 0) > 0 || msgEdits.length > 0);
          return {
            dbId: r.id,
            isDeleted: Boolean(r.isDeleted),
            isEdited,
            isProtectedOrTimed: Boolean(r.isProtectedOrTimed),
            reactions: parseJsonArray(r.reactions),
            text: r.text || r.caption || '',
            edits: msgEdits.map((e) => ({
              oldText: e.oldCaption || e.oldText || '',
              newText: e.newCaption || e.newText || '',
              editDate: Number(e.editDate) || 0,
            })),
          };
        })
      : undefined;

    return {
      customer: profile
        ? {
            chatId: profile.chatId,
            name: formatCustomerDisplayName(profile, profile.chatId),
            username: profile.username || null,
            bio: profile.bio || '',
            isVip: Boolean(profile.isVip),
            isIgnored: Boolean(profile.isIgnored),
            mirrorMode: Boolean(profile.mirrorMode),
            pipelineStage: profile.pipelineStage || 'active',
            tags: parseJsonArray(profile.tags),
            notes: profile.notes || '',
            totalMessages: Number(profile.totalMessages) || 0,
            totalDeleted: Number(profile.totalDeleted) || 0,
            totalEdits: Number(profile.totalEdits) || 0,
            lastSeenAt: toUnixSec(profile.lastSeenAt, 0),
          }
        : null,
      incremental: isIncremental,
      hasMore,
      oldestDbId: chrono.length > 0 ? chrono[0].id : null,
      newestDbId: chrono.length > 0 ? chrono[chrono.length - 1].id : (afterId || null),
      messages: chrono.map(formatMsgBubble),
      ...(recentUpdates ? { recentUpdates } : {}),
    };
  }

  const query = String(input?.query || input?.search || '').trim();
  const rawPage = Number(input?.page);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const rawPageSize = Number(input?.pageSize || input?.limit);
  const pageSize = Number.isFinite(rawPageSize) ? Math.min(50, Math.max(5, Math.floor(rawPageSize))) : 15;
  const filterType = String(input?.filter || 'all').toLowerCase();

  const conditions = [];
  let orderClause = desc(customerProfiles.lastSeenAt);

  if (filterType === 'vip') conditions.push(eq(customerProfiles.isVip, true));
  else if (filterType === 'ignored') conditions.push(eq(customerProfiles.isIgnored, true));
  else if (filterType === 'mirror') conditions.push(eq(customerProfiles.mirrorMode, true));
  else if (filterType === 'high_deleters') {
    conditions.push(gte(customerProfiles.totalDeleted, 3));
    orderClause = desc(customerProfiles.totalDeleted);
  } else if (filterType === 'has_reminders') {
    conditions.push(sql`EXISTS (SELECT 1 FROM customer_reminders cr WHERE cr.chat_id = customer_profiles.chat_id AND cr.status IN ('pending', 'snoozed'))`);
  } else if (filterType === 'inactive_30d') {
    const cutoffDate = new Date((Math.floor(Date.now() / 1000) - 30 * 86400) * 1000);
    conditions.push(lt(customerProfiles.lastSeenAt, cutoffDate));
  } else if (filterType.startsWith('stage:')) {
    const stageVal = filterType.slice(6).trim();
    if (stageVal) conditions.push(eq(customerProfiles.pipelineStage, stageVal));
  } else if (filterType.startsWith('tag:')) {
    const tagVal = filterType.slice(4).trim();
    if (tagVal) {
      const pat = `%${tagVal.replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(sql`${customerProfiles.tags} LIKE ${pat} ESCAPE '\\'`);
    }
  }

  if (query) {
    const patterns = buildPersianLikePatterns(query);
    const termConds = patterns.flatMap(term => [
      sql`${customerProfiles.firstName} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.lastName} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.username} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.notes} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.tags} LIKE ${term} ESCAPE '\\'`,
    ]);
    const numQuery = Number(query);
    if (Number.isSafeInteger(numQuery) && numQuery !== 0) {
      conditions.push(or(eq(customerProfiles.chatId, numQuery), ...termConds));
    } else {
      conditions.push(or(...termConds));
    }
  }

  const whereClause = conditions.length > 1 ? and(...conditions) : (conditions.length === 1 ? conditions[0] : undefined);

  let queryBuilder = db.select({
    chatId: customerProfiles.chatId,
    connectionId: customerProfiles.connectionId,
    firstName: customerProfiles.firstName,
    lastName: customerProfiles.lastName,
    username: customerProfiles.username,
    isVip: customerProfiles.isVip,
    isIgnored: customerProfiles.isIgnored,
    mirrorMode: customerProfiles.mirrorMode,
    antiWipeShield: customerProfiles.antiWipeShield,
    retentionDays: customerProfiles.retentionDays,
    totalMessages: customerProfiles.totalMessages,
    totalDeleted: customerProfiles.totalDeleted,
    totalEdits: customerProfiles.totalEdits,
    totalTimedMedia: customerProfiles.totalTimedMedia,
    notes: customerProfiles.notes,
    tags: customerProfiles.tags,
    bio: customerProfiles.bio,
    pipelineStage: customerProfiles.pipelineStage,
    lastSeenAt: customerProfiles.lastSeenAt,
  }).from(customerProfiles);
  if (whereClause) queryBuilder = queryBuilder.where(whereClause);

  const [total, items] = await Promise.all([
    db.$count(customerProfiles, whereClause),
    queryBuilder.orderBy(orderClause).limit(pageSize).offset((page - 1) * pageSize).all(),
  ]);

  return {
    items: items.map(c => {
      const fn = formatCustomerDisplayName(c);
      return {
        chatId: c.chatId,
        connectionId: c.connectionId || null,
        name: fn,
        fullName: fn,
        username: c.username || null,
        isVip: Boolean(c.isVip),
        isIgnored: Boolean(c.isIgnored),
        mirrorMode: Boolean(c.mirrorMode),
        antiWipeShield: c.antiWipeShield !== false,
        retentionDays: c.retentionDays ?? null,
        totalMessages: c.totalMessages || 0,
        totalDeleted: c.totalDeleted || 0,
        totalEdits: c.totalEdits || 0,
        totalTimedMedia: Number(c.totalTimedMedia) || 0,
        notes: c.notes || '',
        tags: parseJsonArray(c.tags),
        bio: c.bio || '',
        pipelineStage: c.pipelineStage || 'active',
        lastSeenAt: toUnixSec(c.lastSeenAt, 0),
      };
    }),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize) || 1,
  };
}
