// endpoints/getMacros.js: Ultra-light macro list & toggle endpoint with cache invalidation.
import { db, EndpointError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { savedMacros } from '../schema.js';
import { assertAccess } from '../lib/core/auth.js';
import { invalidateMacrosCache } from '../lib/data/rules.js';

export default async function (input, ctx) {
  await assertAccess(ctx, 'read');

  if (input?.toggleId) {
    await assertAccess(ctx, 'operate');
    const macroId = Number(input.toggleId);
    const updatedRows = Number.isInteger(macroId) && macroId > 0
      ? await db.update(savedMacros)
          .set({ isEnabled: sql`CASE WHEN COALESCE(${savedMacros.isEnabled}, 0) = 1 THEN 0 ELSE 1 END` })
          .where(eq(savedMacros.id, macroId))
          .returning({ id: savedMacros.id })
      : [];
    if (!updatedRows?.length) {
      throw new EndpointError('Macro not found', { code: 'NOT_FOUND' });
    }
    await invalidateMacrosCache();
  }

  const items = await db.select({
    id: savedMacros.id,
    trigger: savedMacros.trigger,
    title: savedMacros.title,
    content: savedMacros.content,
    mediaType: savedMacros.mediaType,
    isEnabled: savedMacros.isEnabled,
    usageCount: savedMacros.usageCount,
  }).from(savedMacros).orderBy(savedMacros.id).all();

  return {
    items: items.map(m => ({
      id: m.id,
      trigger: m.trigger,
      title: m.title || m.trigger,
      content: m.content,
      mediaType: m.mediaType || 'text',
      isEnabled: Boolean(m.isEnabled),
      usageCount: Number(m.usageCount) || 0,
    })),
    total: items.length,
  };
}
