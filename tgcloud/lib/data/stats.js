// tgcloud/lib/data/stats.js: Atomic daily rollups and SQL-aggregated media storage stats.
import { db } from 'sdk';
import { and, count, isNotNull, ne, sql } from 'sdk/db';
import { businessMessages, dailyStats } from '../../schema.js';
import { getTehranDateKey } from '../core/time.js';

export async function bumpDailyStats(delta = {}) {
  try {
    const inc = {
      messages: Math.max(0, Math.trunc(delta.messages) || 0),
      edits: Math.max(0, Math.trunc(delta.edits) || 0),
      deleted: Math.max(0, Math.trunc(delta.deleted) || 0),
      vaulted: Math.max(0, Math.trunc(delta.vaulted) || 0),
      newCustomers: Math.max(0, Math.trunc(delta.newCustomers) || 0),
      bytes: Math.max(0, Math.trunc(delta.bytes) || 0),
    };
    if (!inc.messages && !inc.edits && !inc.deleted && !inc.vaulted && !inc.newCustomers && !inc.bytes) return;
    const dateKey = getTehranDateKey();
    await db.insert(dailyStats)
      .values({ date: dateKey, ...inc })
      .onConflictDoUpdate({
        target: dailyStats.date,
        set: {
          messages: sql`${dailyStats.messages} + ${inc.messages}`,
          edits: sql`${dailyStats.edits} + ${inc.edits}`,
          deleted: sql`${dailyStats.deleted} + ${inc.deleted}`,
          vaulted: sql`${dailyStats.vaulted} + ${inc.vaulted}`,
          newCustomers: sql`${dailyStats.newCustomers} + ${inc.newCustomers}`,
          bytes: sql`${dailyStats.bytes} + ${inc.bytes}`,
          updatedAt: sql`(unixepoch())`,
        },
      })
      .run();
  } catch (err) {
    console.warn('bumpDailyStats failed:', err.message);
  }
}

export async function getFileStats() {
  const rows = await db.select({
    mediaType: businessMessages.mediaType,
    cnt: count(),
    bytes: sql`COALESCE(SUM(${businessMessages.fileSize}), 0)`,
    vaulted: sql`COALESCE(SUM(CASE WHEN ${businessMessages.backupFileId} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
  })
    .from(businessMessages)
    .where(and(
      isNotNull(businessMessages.mediaType),
      ne(businessMessages.mediaType, 'text')
    ))
    .groupBy(businessMessages.mediaType)
    .all();

  const breakdown = {
    photo: { count: 0, bytes: 0 },
    video: { count: 0, bytes: 0 },
    voice: { count: 0, bytes: 0 },
    video_note: { count: 0, bytes: 0 },
    document: { count: 0, bytes: 0 },
    sticker: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };

  let totalFiles = 0;
  let totalBytes = 0;
  let totalVaulted = 0;

  for (const r of rows) {
    const cnt = Number(r.cnt) || 0;
    const sz = Number(r.bytes) || 0;
    const vaulted = Number(r.vaulted) || 0;
    totalFiles += cnt;
    totalBytes += sz;
    totalVaulted += vaulted;

    const key = breakdown[r.mediaType] ? r.mediaType : 'other';
    breakdown[key].count += cnt;
    breakdown[key].bytes += sz;
  }

  return { totalFiles, totalBytes, totalVaulted, breakdown };
}
