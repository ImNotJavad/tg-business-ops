// tgcloud/lib/data/activity.js: Pure SQLite activity log insertion (no dependency on forum.js).
import { db } from 'sdk';
import { activityLogs } from '../../schema.js';

export async function insertActivityLog(type, details, meta = {}) {
  try {
    await db.insert(activityLogs).values({
      type: String(type || 'system'),
      details: String(details || ''),
      meta: meta || {},
    }).run();
  } catch (err) {
    console.error('insertActivityLog error:', err.message);
  }
}
