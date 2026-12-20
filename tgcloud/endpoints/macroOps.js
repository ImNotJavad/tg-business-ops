// endpoints/macroOps.js: Declarative CRUD for saved macros with cache invalidation.
import { db, EndpointError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { savedMacros } from '../schema.js';
import { defineEndpoint, parsePositiveInt } from '../lib/core/endpoint.js';
import { cleanMacroTrigger } from '../lib/core/format.js';
import { invalidateMacrosCache } from '../lib/data/rules.js';
import { insertActivityLog } from '../lib/data/activity.js';

export default defineEndpoint({
  defaultAction: 'list',
  actions: {
    list: {
      access: 'read',
      async run() {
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
      },
    },

    create: {
      access: 'operate',
      async run(input) {
        const rawTrigger = String(input?.trigger || '').trim();
        const content = String(input?.content ?? '').trim();
        const mediaType = String(input?.mediaType || 'text').trim().toLowerCase() || 'text';
        const fileId = input?.fileId ? String(input.fileId).trim() : null;
        const fileUniqueId = input?.fileUniqueId ? String(input.fileUniqueId).trim() : null;

        if (!rawTrigger) throw new EndpointError('Macro trigger cannot be empty', { code: 'BAD_REQUEST' });
        if (!content && !fileId) throw new EndpointError('Macro content cannot be empty', { code: 'BAD_REQUEST' });
        if (!content && mediaType === 'text') throw new EndpointError('Macro content cannot be empty', { code: 'BAD_REQUEST' });

        const trigger = cleanMacroTrigger(rawTrigger);
        if (!trigger || trigger === '!') {
          throw new EndpointError('Macro trigger cannot be empty or just exclamation mark', { code: 'BAD_REQUEST' });
        }
        const title = String(input?.title || '').trim() || trigger;

        const existing = await db.select({
          id: savedMacros.id,
          fileId: savedMacros.fileId,
          fileUniqueId: savedMacros.fileUniqueId,
        }).from(savedMacros).where(eq(savedMacros.trigger, trigger)).get();

        if (existing) {
          const updatedRows = await db.update(savedMacros)
            .set({
              title,
              content,
              mediaType,
              fileId: mediaType === 'text' ? null : (fileId ?? existing.fileId),
              fileUniqueId: mediaType === 'text' ? null : (fileUniqueId ?? existing.fileUniqueId),
              isEnabled: true,
            })
            .where(eq(savedMacros.id, existing.id))
            .returning();
          const [totalCount] = await Promise.all([
            db.$count(savedMacros),
            invalidateMacrosCache(),
            insertActivityLog('macro_update', `ویرایش ماکروی چت از طریق استودیو: ${trigger}`),
          ]);
          return { success: true, item: updatedRows?.[0] || null, isUpdate: true, totalCount };
        }

        const createdRows = await db.insert(savedMacros).values({
          trigger,
          title,
          content,
          mediaType,
          fileId: mediaType === 'text' ? null : fileId,
          fileUniqueId: mediaType === 'text' ? null : fileUniqueId,
          isEnabled: true,
        }).returning();

        const [totalCount] = await Promise.all([
          db.$count(savedMacros),
          invalidateMacrosCache(),
          insertActivityLog('macro_add', `افزودن ماکروی چت از طریق استودیو: ${trigger}`),
        ]);
        return { success: true, item: createdRows?.[0] || null, totalCount };
      },
    },

    update: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'Valid Macro ID is required');
        const existing = await db.select().from(savedMacros).where(eq(savedMacros.id, id)).get();
        if (!existing) throw new EndpointError('Macro not found', { code: 'NOT_FOUND' });

        let trigger = existing.trigger;
        if (input?.trigger !== undefined && input?.trigger !== null) {
          const rawTrigger = String(input.trigger).trim();
          if (!rawTrigger) throw new EndpointError('Macro trigger cannot be empty', { code: 'BAD_REQUEST' });
          trigger = cleanMacroTrigger(rawTrigger);
          if (!trigger || trigger === '!') {
            throw new EndpointError('Macro trigger cannot be empty or just exclamation mark', { code: 'BAD_REQUEST' });
          }
        }
        if (trigger !== existing.trigger) {
          const conflict = await db.select({ id: savedMacros.id }).from(savedMacros).where(eq(savedMacros.trigger, trigger)).get();
          if (conflict && conflict.id !== id) {
            throw new EndpointError(`کلمه تریگر «${trigger}» قبلاً برای ماکروی دیگری ثبت شده است`, { code: 'CONFLICT' });
          }
        }

        const title = (input?.title !== undefined && input?.title !== null) ? String(input.title).trim() : existing.title;
        const content = (input?.content !== undefined && input?.content !== null) ? String(input.content).trim() : existing.content;
        const mediaType = (input?.mediaType !== undefined && input?.mediaType !== null)
          ? (String(input.mediaType).trim().toLowerCase() || 'text')
          : (existing.mediaType || 'text');
        const nextFileId = mediaType === 'text' ? null : (input?.fileId !== undefined ? (input.fileId || null) : existing.fileId);
        const nextFileUniqueId = mediaType === 'text' ? null : (input?.fileUniqueId !== undefined ? (input.fileUniqueId || null) : existing.fileUniqueId);

        if ((mediaType === 'text' && !content) || (!content && !nextFileId)) {
          throw new EndpointError('Macro content cannot be empty', { code: 'BAD_REQUEST' });
        }

        const updatedRows = await db.update(savedMacros)
          .set({ trigger, title: title || trigger, content, mediaType, fileId: nextFileId, fileUniqueId: nextFileUniqueId })
          .where(eq(savedMacros.id, id))
          .returning();

        await Promise.all([
          invalidateMacrosCache(),
          insertActivityLog('macro_update', `ویرایش ماکروی #${id} (${trigger})`),
        ]);
        return { success: true, item: updatedRows?.[0] || null };
      },
    },

    delete: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'Macro ID is required');
        const deletedRows = await db.delete(savedMacros)
          .where(eq(savedMacros.id, id))
          .returning({ id: savedMacros.id, trigger: savedMacros.trigger });
        const existing = deletedRows?.[0];
        if (!existing) throw new EndpointError('Macro not found', { code: 'NOT_FOUND' });

        const [totalCount] = await Promise.all([
          db.$count(savedMacros),
          invalidateMacrosCache(),
          insertActivityLog('macro_delete', `حذف ماکروی چت: ${existing.trigger}`),
        ]);
        return { success: true, id, totalCount };
      },
    },

    toggle: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'Macro ID is required');
        const toggledRows = await db.update(savedMacros)
          .set({ isEnabled: sql`CASE WHEN COALESCE(${savedMacros.isEnabled}, 0) = 1 THEN 0 ELSE 1 END` })
          .where(eq(savedMacros.id, id))
          .returning({ id: savedMacros.id, isEnabled: savedMacros.isEnabled });
        const toggled = toggledRows?.[0];
        if (!toggled) throw new EndpointError('Macro not found', { code: 'NOT_FOUND' });
        await invalidateMacrosCache();
        return { success: true, id, isEnabled: Boolean(toggled.isEnabled) };
      },
    },
  },
});
