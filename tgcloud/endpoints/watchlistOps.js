// endpoints/watchlistOps.js: Declarative keyword watchlist CRUD with cache invalidation.
import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { keywordWatchlist } from '../schema.js';
import { defineEndpoint, parsePositiveInt } from '../lib/core/endpoint.js';
import { toUnixSec } from '../lib/core/format.js';
import { addWatchedKeyword, invalidateWatchlistCache, removeWatchedKeyword, updateWatchedKeyword } from '../lib/data/rules.js';
import { insertActivityLog } from '../lib/data/activity.js';

export default defineEndpoint({
  defaultAction: 'list',
  actions: {
    list: {
      access: 'read',
      async run() {
        const items = await db.select().from(keywordWatchlist).orderBy(keywordWatchlist.id).all();
        return {
          items: items.map(w => ({ id: w.id, keyword: w.keyword, createdAt: toUnixSec(w.createdAt, 0) })),
          total: items.length,
        };
      },
    },

    add: {
      access: 'operate',
      async run(input) {
        const raw = String(input?.keyword || '').trim().replace(/^[#＃\s]+/, '').trim();
        if (!raw) throw new EndpointError('Keyword cannot be empty', { code: 'BAD_REQUEST' });
        const res = await addWatchedKeyword(raw);
        if (!res.success) {
          if (res.error === 'EXISTS') {
            throw new EndpointError(`کلمه کلیدی «${res.keyword}» قبلاً در رادار ثبت شده است`, { code: 'CONFLICT' });
          }
          throw new EndpointError('خطا در افزودن کلمه کلیدی', { code: 'BAD_REQUEST' });
        }
        await insertActivityLog('watchlist_add', `افزودن کلمه دیده‌بان به رادار: ${res.keyword}`);
        return { success: true, item: res.item, totalCount: res.totalCount };
      },
    },

    remove: {
      access: 'operate',
      async run(input) {
        const hasId = input?.id !== undefined && input?.id !== null && String(input.id).trim() !== '';
        let res;
        if (hasId) {
          const id = parsePositiveInt(input.id, 'شناسه کلمه کلیدی نامعتبر است');
          const deletedRows = await db.delete(keywordWatchlist).where(eq(keywordWatchlist.id, id)).returning();
          const existing = deletedRows?.[0];
          if (!existing) throw new EndpointError('کلمه کلیدی یافت نشد', { code: 'NOT_FOUND' });
          const [totalCount] = await Promise.all([db.$count(keywordWatchlist), invalidateWatchlistCache()]);
          res = { success: true, item: existing, keyword: existing.keyword, totalCount };
        } else {
          const kw = String(input?.keyword ?? '').trim();
          if (!kw) throw new EndpointError('Keyword or ID is required', { code: 'BAD_REQUEST' });
          res = await removeWatchedKeyword(kw);
          if (!res.success) {
            if (res.error === 'EMPTY') throw new EndpointError('Keyword or ID is required', { code: 'BAD_REQUEST' });
            throw new EndpointError('کلمه کلیدی یافت نشد', { code: 'NOT_FOUND' });
          }
        }
        await insertActivityLog('watchlist_remove', `حذف کلمه دیده‌بان از رادار: ${res.keyword}`);
        return { success: true, item: res.item, totalCount: res.totalCount };
      },
    },

    update: {
      access: 'operate',
      async run(input) {
        const id = parsePositiveInt(input?.id, 'ID and new keyword are required');
        const newWord = String(input?.keyword ?? '').trim();
        if (!newWord) throw new EndpointError('ID and new keyword are required', { code: 'BAD_REQUEST' });

        const res = await updateWatchedKeyword(id, newWord);
        if (!res.success) {
          if (res.error === 'CONFLICT') throw new EndpointError(`کلمه کلیدی «${newWord}» قبلاً ثبت شده است`, { code: 'CONFLICT' });
          if (res.error === 'NOT_FOUND') throw new EndpointError('کلمه کلیدی یافت نشد', { code: 'NOT_FOUND' });
          throw new EndpointError('خطا در ویرایش کلمه کلیدی', { code: 'BAD_REQUEST' });
        }
        await insertActivityLog('watchlist_update', `ویرایش کلمه دیده‌بان: ${res.oldKeyword} -> ${res.newKeyword}`);
        return { success: true, oldKeyword: res.oldKeyword, newKeyword: res.newKeyword };
      },
    },
  },
});
