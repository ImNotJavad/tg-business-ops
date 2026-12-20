// tgcloud/lib/data/connections.js: Cached business connection verification & lifecycle management.
import { db, api } from 'sdk';
import { and, count, desc, eq, inArray, isNotNull, sql } from 'sdk/db';
import { businessConnections, businessMessages, customerProfiles } from '../../schema.js';
import { isOwner } from '../core/auth.js';
import { toUnixSec } from '../core/format.js';
import { getSetting, setSetting } from './settings.js';
import { cacheGet, cacheSet, cacheDel } from './cache.js';
import { insertActivityLog } from './activity.js';

const CONN_CACHE_TTL_SEC = 180;

function connKey(connectionId) {
  const safe = String(connectionId || '').replace(/[^A-Za-z0-9_.\-:/]/g, '_').slice(0, 100);
  return `conn:owner:${safe}`;
}

export async function invalidateConnectionCache(connectionId = null) {
  if (connectionId) {
    await cacheDel(connKey(connectionId));
  }
}

/**
 * Fast hot-path check: verify connectionId belongs to OWNER_ID (cached in sdk/cache).
 */
export async function isOwnedConnection(connectionId) {
  if (!connectionId) return false;
  const key = connKey(connectionId);
  const cached = await cacheGet(key);
  if (cached !== null) {
    return Boolean(cached.owned);
  }
  const conn = await db.select({ userId: businessConnections.userId })
    .from(businessConnections)
    .where(eq(businessConnections.connectionId, connectionId))
    .get();
  const owned = Boolean(conn && isOwner(conn.userId));
  await cacheSet(key, { owned }, owned ? CONN_CACHE_TTL_SEC : 30);
  return owned;
}

export async function resolveBestConnectionId(customerChatId = null, preferredConnId = null) {
  if (preferredConnId) return preferredConnId;

  if (customerChatId) {
    const prof = await db.select({ connectionId: customerProfiles.connectionId })
      .from(customerProfiles)
      .where(eq(customerProfiles.chatId, Number(customerChatId)))
      .get();
    if (prof?.connectionId) return prof.connectionId;
  }

  const primaryPref = await getSetting('primary_connection_id', '');
  if (primaryPref) {
    const primaryConn = await db.select({ connectionId: businessConnections.connectionId })
      .from(businessConnections)
      .where(and(eq(businessConnections.connectionId, primaryPref), eq(businessConnections.isEnabled, true)))
      .get();
    if (primaryConn?.connectionId) return primaryConn.connectionId;
  }

  const activeConn = await db.select({ connectionId: businessConnections.connectionId })
    .from(businessConnections)
    .where(eq(businessConnections.isEnabled, true))
    .orderBy(desc(businessConnections.updatedAt), desc(businessConnections.id))
    .get();
  return activeConn?.connectionId || null;
}

export async function getBusinessConnectionsDetailed() {
  const [conns, primaryPref, custCounts, msgCounts] = await Promise.all([
    db.select({
      id: businessConnections.id,
      connectionId: businessConnections.connectionId,
      userId: businessConnections.userId,
      userChatId: businessConnections.userChatId,
      canReply: businessConnections.canReply,
      isEnabled: businessConnections.isEnabled,
      updatedAt: businessConnections.updatedAt,
    })
      .from(businessConnections)
      .orderBy(desc(businessConnections.updatedAt), desc(businessConnections.id))
      .all(),
    getSetting('primary_connection_id', ''),
    db.select({
      connectionId: customerProfiles.connectionId,
      cnt: count(),
    })
      .from(customerProfiles)
      .where(isNotNull(customerProfiles.connectionId))
      .groupBy(customerProfiles.connectionId)
      .all(),
    db.select({
      connectionId: businessMessages.connectionId,
      cnt: count(),
    })
      .from(businessMessages)
      .where(isNotNull(businessMessages.connectionId))
      .groupBy(businessMessages.connectionId)
      .all(),
  ]);

  const custByConn = new Map(custCounts.map(r => [r.connectionId, Number(r.cnt) || 0]));
  const msgByConn = new Map(msgCounts.map(r => [r.connectionId, Number(r.cnt) || 0]));
  const activeConns = conns.filter(c => Boolean(c.isEnabled));
  const resolvedPrimary = (primaryPref && activeConns.some(c => c.connectionId === primaryPref))
    ? primaryPref
    : (activeConns[0]?.connectionId || null);

  const items = conns.map(c => ({
    id: c.id,
    connectionId: c.connectionId,
    userId: c.userId,
    userChatId: c.userChatId,
    canReply: Boolean(c.canReply),
    isEnabled: Boolean(c.isEnabled),
    isPrimary: Boolean(resolvedPrimary && c.connectionId === resolvedPrimary),
    customerCount: custByConn.get(c.connectionId) || 0,
    messageCount: msgByConn.get(c.connectionId) || 0,
    createdAt: toUnixSec(c.updatedAt, 0),
    updatedAt: toUnixSec(c.updatedAt, 0),
  }));

  return {
    items,
    primaryConnectionId: resolvedPrimary,
    activeCount: activeConns.length,
    totalCount: items.length,
  };
}

export async function verifyBusinessConnectionsLive(targetRowId = null) {
  const rows = targetRowId
    ? await db.select().from(businessConnections).where(eq(businessConnections.id, Number(targetRowId))).all()
    : await db.select().from(businessConnections).orderBy(desc(businessConnections.updatedAt), desc(businessConnections.id)).all();

  if (!rows.length) {
    return { results: [], verifiedCount: 0, activeCount: 0, disabledCount: 0 };
  }

  const results = await Promise.all(rows.map(async (row) => {
    try {
      const info = await api.getBusinessConnection({ business_connection_id: row.connectionId });
      const liveEnabled = info?.is_enabled !== false;
      const liveCanReply = Boolean(info?.rights?.can_reply ?? info?.can_reply ?? row.canReply);
      const liveUserId = info?.user?.id || row.userId;
      const liveChatId = info?.user_chat_id || row.userChatId;

      await db.update(businessConnections)
        .set({
          userId: liveUserId,
          userChatId: liveChatId,
          canReply: liveCanReply,
          isEnabled: liveEnabled,
          updatedAt: sql`(unixepoch())`,
        })
        .where(eq(businessConnections.id, row.id))
        .run();
      await invalidateConnectionCache(row.connectionId);

      return {
        id: row.id,
        connectionId: row.connectionId,
        liveOk: liveEnabled,
        isEnabled: liveEnabled,
        canReply: liveCanReply,
        tgUser: info?.user ? {
          id: info.user.id,
          firstName: info.user.first_name || '',
          lastName: info.user.last_name || '',
          username: info.user.username || '',
        } : null,
        connectedDate: Number(info?.date) || 0,
        statusLabel: liveEnabled ? 'active' : 'disabled_in_tg',
      };
    } catch (err) {
      const msg = String(err?.description || err?.message || 'Error');
      const isRevoked = err?.code === 400 || /BUSINESS_CONNECTION_INVALID|not found|invalid/i.test(msg);
      if (isRevoked && row.isEnabled) {
        await db.update(businessConnections)
          .set({ isEnabled: false, updatedAt: sql`(unixepoch())` })
          .where(eq(businessConnections.id, row.id))
          .run();
        await invalidateConnectionCache(row.connectionId);
      }
      return {
        id: row.id,
        connectionId: row.connectionId,
        liveOk: false,
        isEnabled: isRevoked ? false : Boolean(row.isEnabled),
        canReply: Boolean(row.canReply),
        statusLabel: isRevoked ? 'revoked' : 'error',
        error: msg,
      };
    }
  }));

  const activeCount = results.filter(r => r.liveOk).length;
  const disabledCount = results.length - activeCount;
  await insertActivityLog('system', `همگام‌سازی زنده اتصالات بیزینس با تلگرام: ${activeCount} فعال، ${disabledCount} غیرفعال/منقضی`);

  return { results, verifiedCount: results.length, activeCount, disabledCount };
}

export async function updateBusinessConnectionState(id, { isEnabled, setPrimary } = {}) {
  const rowId = Number(id);
  const existing = await db.select().from(businessConnections).where(eq(businessConnections.id, rowId)).get();
  if (!existing) return null;

  const updates = {};
  if (setPrimary) {
    updates.isEnabled = true;
    await setSetting('primary_connection_id', existing.connectionId);
  } else if (isEnabled !== undefined) {
    updates.isEnabled = Boolean(isEnabled);
    if (!updates.isEnabled) {
      const currentPrimary = await getSetting('primary_connection_id', '');
      if (currentPrimary === existing.connectionId) {
        await setSetting('primary_connection_id', '');
      }
    }
  }

  if (Object.keys(updates).length > 0) {
    updates.updatedAt = sql`(unixepoch())`;
    await db.update(businessConnections)
      .set(updates)
      .where(eq(businessConnections.id, rowId))
      .run();
  }
  await invalidateConnectionCache(existing.connectionId);
  await insertActivityLog('system', `تغییر وضعیت اتصال بیزینس #${rowId} (${existing.connectionId.slice(0, 12)}…)`);
  return existing;
}

export async function deleteBusinessConnectionRecord(id, reassign = true) {
  const rowId = Number(id);
  const deletedRows = await db.delete(businessConnections)
    .where(eq(businessConnections.id, rowId))
    .returning();
  const removed = deletedRows?.[0];
  if (!removed) return null;

  const currentPrimary = await getSetting('primary_connection_id', '');
  let fallbackConnId = null;
  if (reassign) {
    const nextActive = await db.select({ connectionId: businessConnections.connectionId })
      .from(businessConnections)
      .where(eq(businessConnections.isEnabled, true))
      .orderBy(desc(businessConnections.updatedAt), desc(businessConnections.id))
      .get();
    fallbackConnId = nextActive?.connectionId || null;
  }

  const cleanups = [
    db.update(customerProfiles)
      .set({ connectionId: fallbackConnId })
      .where(eq(customerProfiles.connectionId, removed.connectionId))
      .run(),
    invalidateConnectionCache(removed.connectionId),
  ];
  if (currentPrimary === removed.connectionId) {
    cleanups.push(setSetting('primary_connection_id', fallbackConnId || ''));
  }
  cleanups.push(insertActivityLog('system', `حذف اتصال بیزینس ${removed.connectionId.slice(0, 14)}…`));
  await Promise.all(cleanups);

  return removed;
}

export async function pruneDisabledBusinessConnections() {
  const deletedRows = await db.delete(businessConnections)
    .where(eq(businessConnections.isEnabled, false))
    .returning({ id: businessConnections.id, connectionId: businessConnections.connectionId });
  const removed = Array.isArray(deletedRows) ? deletedRows : [];
  if (removed.length > 0) {
    const currentPrimary = await getSetting('primary_connection_id', '');
    const removedIds = removed.map(r => r.connectionId);
    const removedSet = new Set(removedIds);
    const fallbackConn = await db.select({ connectionId: businessConnections.connectionId })
      .from(businessConnections)
      .where(eq(businessConnections.isEnabled, true))
      .orderBy(desc(businessConnections.updatedAt), desc(businessConnections.id))
      .get();
    const fallbackId = fallbackConn?.connectionId || null;

    await Promise.all([
      db.update(customerProfiles)
        .set({ connectionId: fallbackId })
        .where(inArray(customerProfiles.connectionId, removedIds))
        .run(),
      ...removedIds.map(cid => invalidateConnectionCache(cid)),
      currentPrimary && removedSet.has(currentPrimary)
        ? setSetting('primary_connection_id', fallbackId || '')
        : Promise.resolve(),
      insertActivityLog('cleanup', `پاکسازی ${removed.length} اتصال بیزینس غیرفعال/منقضی`),
    ]);
  }
  return removed.length;
}
