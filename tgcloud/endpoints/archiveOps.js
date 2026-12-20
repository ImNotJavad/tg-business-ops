// endpoints/archiveOps.js: Optimized SQL-paginated archive search & timed media vault.
import { db, EndpointError } from 'sdk';
import { desc, eq, and, gt, gte, lte, inArray, or, sql, count, sum } from 'sdk/db';
import { businessMessages, messageEdits, customerProfiles } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import { assertAccess } from '../lib/core/auth.js';
import { formatBytes, formatCustomerDisplayName, parseJsonArray, toUnixSec } from '../lib/core/format.js';
import { tehranDayStart, tehranDayEnd } from '../lib/core/time.js';
import { buildPersianLikePatterns, normalizePersianText } from '../lib/core/persian.js';

export default async function (input, ctx) {
  await assertAccess(ctx, 'read');

  const action = String(input?.action || 'search').toLowerCase();
  const isVault = action === 'vault';
  const rawPage = Number(input?.page);
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
  const rawPageSize = Number(input?.limit || input?.pageSize);
  const pageSize = Number.isFinite(rawPageSize) ? Math.min(50, Math.max(5, Math.floor(rawPageSize))) : 20;
  const includeCustomers = input?.includeCustomers !== false;

  let filterChatId = null;
  if (input?.chatId !== undefined && input?.chatId !== null && String(input.chatId).trim() !== '') {
    const parsedChat = Number(input.chatId);
    if (!Number.isSafeInteger(parsedChat) || parsedChat === 0) {
      throw new EndpointError('Invalid chatId parameter', { code: 'BAD_REQUEST' });
    }
    filterChatId = parsedChat;
  }

  const query = String(input?.query || '').trim();
  const normQuery = normalizePersianText(query).toLowerCase();
  const queryPatterns = normQuery ? buildPersianLikePatterns(query) : [];

  // Bounded customer name/username match (capped at 400 to never exceed SQLite variable limit)
  let matchedCustomerChatIds = null;
  if (queryPatterns.length > 0) {
    const profileConds = queryPatterns.flatMap(term => [
      sql`${customerProfiles.firstName} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.lastName} LIKE ${term} ESCAPE '\\'`,
      sql`${customerProfiles.username} LIKE ${term} ESCAPE '\\'`,
    ]);
    try {
      const matchedProfiles = await db.select({ chatId: customerProfiles.chatId })
        .from(customerProfiles)
        .where(or(...profileConds))
        .limit(400)
        .all();
      matchedCustomerChatIds = matchedProfiles.map(p => p.chatId);
    } catch {
      matchedCustomerChatIds = null;
    }
  }

  function buildQueryCondition() {
    if (!queryPatterns.length) return null;
    const escaped = query.replace(/[\\%_]/g, '\\$&');
    const term = `%${escaped}%`;
    const msgConds = queryPatterns.flatMap(pat => [
      sql`${businessMessages.text} LIKE ${pat} ESCAPE '\\'`,
      sql`${businessMessages.caption} LIKE ${pat} ESCAPE '\\'`,
      sql`${businessMessages.fileName} LIKE ${pat} ESCAPE '\\'`,
    ]);
    msgConds.push(
      sql`CAST(${businessMessages.chatId} AS TEXT) LIKE ${term}`,
      sql`CAST(${businessMessages.messageId} AS TEXT) LIKE ${term}`
    );
    const messageMatch = or(...msgConds);
    if (matchedCustomerChatIds && matchedCustomerChatIds.length > 0) {
      return or(messageMatch, inArray(businessMessages.chatId, matchedCustomerChatIds));
    }
    return messageMatch;
  }

  const baseWhere = filterChatId ? eq(businessMessages.chatId, filterChatId) : undefined;
  const statusFilter = String(input?.status || 'all').toLowerCase();
  const mediaType = String(input?.mediaType || 'all').toLowerCase();

  const sqlConds = [];
  if (baseWhere) sqlConds.push(baseWhere);
  if (isVault) {
    sqlConds.push(eq(businessMessages.isProtectedOrTimed, true));
  } else {
    if (statusFilter === 'deleted') sqlConds.push(eq(businessMessages.isDeleted, true));
    else if (statusFilter === 'edited') sqlConds.push(gt(businessMessages.editCount, 0));
    else if (statusFilter === 'timed') sqlConds.push(eq(businessMessages.isProtectedOrTimed, true));
  }
  if (mediaType !== 'all') sqlConds.push(eq(businessMessages.mediaType, mediaType));

  let hasDateFilter = false;
  if (input?.from !== undefined && input?.from !== null && String(input.from).trim() !== '') {
    const fromSec = tehranDayStart(String(input.from).trim());
    if (fromSec > 0) { sqlConds.push(gte(businessMessages.date, fromSec)); hasDateFilter = true; }
  }
  if (input?.to !== undefined && input?.to !== null && String(input.to).trim() !== '') {
    const toSec = tehranDayEnd(String(input.to).trim());
    if (toSec > 0) { sqlConds.push(lte(businessMessages.date, toSec)); hasDateFilter = true; }
  }
  const queryCond = buildQueryCondition();
  if (queryCond) sqlConds.push(queryCond);

  const whereClause = sqlConds.length > 1 ? and(...sqlConds) : (sqlConds.length === 1 ? sqlConds[0] : undefined);
  const hasExtraFilters = Boolean(
    isVault || statusFilter === 'deleted' || statusFilter === 'edited' || statusFilter === 'timed' ||
    mediaType !== 'all' || hasDateFilter || queryCond
  );

  let rowsQuery = db.select({
    id: businessMessages.id,
    messageId: businessMessages.messageId,
    chatId: businessMessages.chatId,
    connectionId: businessMessages.connectionId,
    fromId: businessMessages.fromId,
    mediaType: businessMessages.mediaType,
    isDeleted: businessMessages.isDeleted,
    isProtectedOrTimed: businessMessages.isProtectedOrTimed,
    editCount: businessMessages.editCount,
    fileId: businessMessages.fileId,
    fileName: businessMessages.fileName,
    fileSize: businessMessages.fileSize,
    backupFileId: businessMessages.backupFileId,
    backupMsgId: businessMessages.backupMsgId,
    reactions: businessMessages.reactions,
    deletedAt: businessMessages.deletedAt,
    text: businessMessages.text,
    caption: businessMessages.caption,
    createdAt: businessMessages.createdAt,
    date: businessMessages.date,
  }).from(businessMessages);
  if (whereClause) rowsQuery = rowsQuery.where(whereClause);

  // Only execute the aggregate query relevant to this action (never waste countsQuery on vault!)
  let countsOrVaultPromise;
  if (isVault) {
    const vaultWhere = baseWhere
      ? and(baseWhere, eq(businessMessages.isProtectedOrTimed, true))
      : eq(businessMessages.isProtectedOrTimed, true);
    countsOrVaultPromise = db.select({
      mediaType: businessMessages.mediaType,
      n: count(),
      bytes: sum(businessMessages.fileSize),
    })
      .from(businessMessages)
      .where(vaultWhere)
      .groupBy(businessMessages.mediaType)
      .all();
  } else {
    let cq = db.select({
      totalCount: count(),
      deleted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isDeleted} = 1 THEN 1 ELSE 0 END), 0)`,
      edited: sql`COALESCE(SUM(CASE WHEN ${businessMessages.editCount} > 0 THEN 1 ELSE 0 END), 0)`,
      timed: sql`COALESCE(SUM(CASE WHEN ${businessMessages.isProtectedOrTimed} = 1 THEN 1 ELSE 0 END), 0)`,
    }).from(businessMessages);
    if (baseWhere) cq = cq.where(baseWhere);
    countsOrVaultPromise = cq.get();
  }

  const [rows, aggRes, filteredTotal, dropdownProfiles] = await Promise.all([
    rowsQuery.orderBy(desc(businessMessages.date), desc(businessMessages.id)).limit(pageSize).offset((page - 1) * pageSize).all(),
    countsOrVaultPromise,
    hasExtraFilters ? db.$count(businessMessages, whereClause) : Promise.resolve(null),
    includeCustomers
      ? db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
          isVip: customerProfiles.isVip,
        }).from(customerProfiles).orderBy(desc(customerProfiles.lastSeenAt)).limit(500).all()
      : Promise.resolve(null),
  ]);

  // Fetch profiles ONLY for the page's chatIds when dropdown wasn't requested (or if any page chat wasn't in top 500)
  const pageChatIds = [...new Set(rows.map(r => r.chatId))];
  const profileById = new Map((dropdownProfiles || []).map(p => [p.chatId, p]));
  const missingChatIds = pageChatIds.filter(cid => !profileById.has(cid));

  const pageMsgIds = [...new Set(rows.map(r => r.messageId).filter(id => id != null))];
  const relevantPairs = new Set(rows.map(r => `${r.chatId}:${r.messageId}`));

  const [extraProfiles, editsPage] = await Promise.all([
    missingChatIds.length > 0
      ? db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
          isVip: customerProfiles.isVip,
        }).from(customerProfiles).where(inArray(customerProfiles.chatId, missingChatIds)).all()
      : Promise.resolve([]),
    pageChatIds.length > 0 && pageMsgIds.length > 0
      ? db.select({
          chatId: messageEdits.chatId,
          messageId: messageEdits.messageId,
          oldText: messageEdits.oldText,
          newText: messageEdits.newText,
          oldCaption: messageEdits.oldCaption,
          newCaption: messageEdits.newCaption,
          editDate: messageEdits.editDate,
        })
          .from(messageEdits)
          .where(and(inArray(messageEdits.chatId, pageChatIds), inArray(messageEdits.messageId, pageMsgIds)))
          .orderBy(messageEdits.editDate, messageEdits.id)
          .all()
      : Promise.resolve([]),
  ]);

  for (const p of extraProfiles) profileById.set(p.chatId, p);

  const editMap = new Map();
  for (const ed of editsPage) {
    const key = `${ed.chatId}:${ed.messageId}`;
    if (!relevantPairs.has(key)) continue;
    if (!editMap.has(key)) editMap.set(key, []);
    editMap.get(key).push(ed);
  }

  const enriched = rows.map(m => {
    const prof = profileById.get(m.chatId);
    const editsForMsg = editMap.get(`${m.chatId}:${m.messageId}`) || [];
    const isEdited = Boolean((Number(m.editCount) || 0) > 0 || editsForMsg.length > 0);
    const status = m.isProtectedOrTimed ? 'timed_vaulted' : (m.isDeleted ? 'deleted' : (isEdited ? 'edited' : 'archived'));
    const firstEdit = editsForMsg[0];

    return {
      id: m.id,
      messageId: m.messageId,
      chatId: m.chatId,
      connectionId: m.connectionId || null,
      fromId: m.fromId ?? null,
      direction: OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID ? 'out' : 'in',
      mediaType: m.mediaType || 'text',
      status,
      isDeleted: Boolean(m.isDeleted),
      isEdited,
      isProtectedOrTimed: Boolean(m.isProtectedOrTimed),
      fileId: m.fileId || null,
      fileName: m.fileName || null,
      fileSize: Number(m.fileSize) || 0,
      formattedSize: formatBytes(m.fileSize || 0),
      backupFileId: m.backupFileId || null,
      backupMsgId: m.backupMsgId || null,
      reactions: parseJsonArray(m.reactions),
      deletedAt: toUnixSec(m.deletedAt, 0),
      editCount: Number(m.editCount) || 0,
      edits: editsForMsg.map(e => ({
        oldText: e.oldCaption || e.oldText || '',
        newText: e.newCaption || e.newText || '',
        editDate: Number(e.editDate) || 0,
      })),
      text: m.text || m.caption || '',
      oldText: firstEdit ? (firstEdit.oldCaption || firstEdit.oldText || null) : null,
      createdAt: toUnixSec(m.createdAt, toUnixSec(m.date, 0)),
      customerName: formatCustomerDisplayName(prof, m.chatId),
      customerUsername: prof?.username || null,
      customerVip: Boolean(prof?.isVip),
    };
  });

  const customers = dropdownProfiles
    ? dropdownProfiles.map(c => ({ chatId: c.chatId, name: formatCustomerDisplayName(c, c.chatId) }))
    : undefined;

  if (isVault) {
    const stats = { total: 0, photo: 0, video: 0, voice: 0, video_note: 0, totalBytes: 0 };
    for (const r of (aggRes || [])) {
      const n = Number(r.n) || 0;
      const bytes = Number(r.bytes) || 0;
      stats.total += n;
      stats.totalBytes += bytes;
      if (stats[r.mediaType] !== undefined) stats[r.mediaType] += n;
    }
    stats.formattedSize = formatBytes(stats.totalBytes);
    const total = Number(filteredTotal) || 0;

    return {
      items: enriched,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize) || 1,
      stats,
      ...(customers ? { customers } : {}),
    };
  }

  const allCount = Number(aggRes?.totalCount) || 0;
  const total = hasExtraFilters ? (Number(filteredTotal) || 0) : allCount;

  return {
    items: enriched,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize) || 1,
    counts: {
      all: allCount,
      deleted: Number(aggRes?.deleted) || 0,
      edited: Number(aggRes?.edited) || 0,
      timed: Number(aggRes?.timed) || 0,
    },
    ...(customers ? { customers } : {}),
  };
}
