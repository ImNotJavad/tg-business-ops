// endpoints/faqOps.js: Declarative CRUD for FAQ assistant rules with cache invalidation.
import { db, EndpointError } from 'sdk';
import { eq, sql } from 'sdk/db';
import { faqRules } from '../schema.js';
import { defineEndpoint, parsePositiveInt } from '../lib/core/endpoint.js';
import { addFaqRule, deleteFaqRule, toggleFaqRule, invalidateFaqCache } from '../lib/data/rules.js';

export default defineEndpoint({
  defaultAction: 'list',
  actions: {
    list: {
      access: 'read',
      async run() {
        const items = await db.select({
          id: faqRules.id,
          keyword: faqRules.keyword,
          replyText: faqRules.replyText,
          mode: faqRules.mode,
          isEnabled: faqRules.isEnabled,
          usageCount: faqRules.usageCount,
        }).from(faqRules).orderBy(faqRules.id).all();
        return {
          items: items.map(r => ({
            id: r.id,
            keyword: r.keyword,
            replyText: r.replyText,
            mode: r.mode || 'ask',
            isEnabled: Boolean(r.isEnabled),
            usageCount: Number(r.usageCount) || 0,
          })),
          total: items.length,
        };
      },
    },

    create: {
      access: 'operate',
      async run(input) {
        const res = await addFaqRule(input?.keyword, input?.replyText, input?.mode || 'ask');
        if (!res.success) throw new EndpointError('خطا در ثبت قانون FAQ', { code: 'BAD_REQUEST' });
        return res;
      },
    },

    toggle: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه قانون FAQ نامعتبر است');
        const res = await toggleFaqRule(id);
        if (!res.success) throw new EndpointError('قانون FAQ یافت نشد', { code: 'NOT_FOUND' });
        return { success: true, id, isEnabled: res.item.isEnabled };
      },
    },

    toggleMode: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'شناسه قانون FAQ نامعتبر است');
        const updatedRows = await db.update(faqRules)
          .set({ mode: sql`CASE WHEN ${faqRules.mode} = 'auto' THEN 'ask' ELSE 'auto' END` })
          .where(eq(faqRules.id, id))
          .returning({ id: faqRules.id, mode: faqRules.mode });
        const updated = updatedRows?.[0];
        if (!updated) throw new EndpointError('قانون FAQ یافت نشد', { code: 'NOT_FOUND' });
        await invalidateFaqCache();
        return { success: true, id, mode: updated.mode || 'ask' };
      },
    },

    delete: {
      access: 'operate',
      async run(input) {
        const rawTarget = input?.id !== undefined && input?.id !== null && String(input.id).trim() !== ''
          ? String(input.id).trim()
          : String(input?.keyword ?? '').trim();
        if (!rawTarget) throw new EndpointError('شناسه یا کلمه کلیدی قانون FAQ الزامی است', { code: 'BAD_REQUEST' });
        const res = await deleteFaqRule(rawTarget);
        if (!res.success) throw new EndpointError('قانون FAQ یافت نشد', { code: 'NOT_FOUND' });
        return res;
      },
    },
  },
});
