// endpoints/updateCustomer.js: Declarative CRM customer mutations, direct replies, reminders, vaulting & purge.
import { db, EndpointError } from 'sdk';
import { eq, and, desc, inArray, sql } from 'sdk/db';
import { customerProfiles, businessMessages, customerReminders, savedMacros, messageEdits, identityHistory, scheduledDeletions } from '../schema.js';
import { OWNER_ID } from '../lib/core/config.js';
import { defineEndpoint, parsePositiveInt } from '../lib/core/endpoint.js';
import { escapeHtml, formatBytes, formatCustomerDisplayName, formatPvLink, ltrToken, parseJsonArray, toUnixSec } from '../lib/core/format.js';
import { formatDateOnly, formatTimeOnly, sleep } from '../lib/core/time.js';
import { ico } from '../lib/core/icons.js';
import { getSettingsMap } from '../lib/data/settings.js';
import { bumpDailyStats } from '../lib/data/stats.js';
import { sendDirectBusinessReply, sendStoredMediaToTarget } from '../lib/telegram/sender.js';
import { getCategoryTopicId, getLinkedGroup, getLogRenderPrefs, recordActivity, sendToGroupCategory } from '../lib/telegram/forum.js';
import { addCustomerReminder, dismissCustomerReminder, snoozeCustomerReminder } from '../lib/domain/reminders.js';
import { createPvBackupPackage } from '../lib/export/htmlReport.js';
import { purgeCustomerData, vacuumDatabase } from '../lib/export/maintenance.js';

function formatCustomerOutput(c) {
  return {
    chatId: c.chatId,
    name: formatCustomerDisplayName(c),
    isVip: Boolean(c.isVip),
    isIgnored: Boolean(c.isIgnored),
    mirrorMode: Boolean(c.mirrorMode),
    antiWipeShield: c.antiWipeShield !== false,
    retentionDays: c.retentionDays ?? null,
    totalMessages: c.totalMessages || 0,
    totalDeleted: c.totalDeleted || 0,
    totalEdits: c.totalEdits || 0,
    totalTimedMedia: c.totalTimedMedia || 0,
    notes: c.notes || '',
    tags: parseJsonArray(c.tags),
    pipelineStage: c.pipelineStage || 'active',
  };
}

function requireChatId(input) {
  const chatId = Number(input?.chatId);
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    throw new EndpointError('Missing or invalid chatId parameter', { code: 'BAD_REQUEST' });
  }
  return chatId;
}

async function requireCustomer(input) {
  const chatId = requireChatId(input);
  const prof = await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, chatId)).get();
  if (!prof) throw new EndpointError('Customer not found', { code: 'NOT_FOUND' });
  return { chatId, prof };
}

export default defineEndpoint({
  defaultAction: 'update',
  baseAccess: 'operate',
  actions: {
    vacuum: {
      access: 'admin',
      run: () => vacuumDatabase(),
    },

    ensureCustomer: {
      access: 'operate',
      async run(input) {
        const chatId = requireChatId(input);
        let existing = await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, chatId)).get();
        let created = false;
        if (!existing) {
          const nowDate = new Date();
          const insRows = await db.insert(customerProfiles)
            .values({
              chatId,
              firstName: String(input?.name || '').trim() || `مخاطب #${chatId}`,
              antiWipeShield: true,
              firstSeenAt: nowDate,
              lastSeenAt: nowDate,
            })
            .onConflictDoNothing()
            .returning();
          const ins = Array.isArray(insRows) ? insRows[0] : insRows;
          existing = ins || await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, chatId)).get();
          created = Boolean(ins);
        }
        if (!existing) throw new EndpointError('Failed to ensure customer profile', { code: 'BAD_REQUEST' });
        return {
          success: true,
          created,
          customer: {
            ...formatCustomerOutput(existing),
            username: existing.username || null,
            bio: existing.bio || '',
            identityHistory: parseJsonArray(existing.identityHistory),
            recentMessages: [],
            reminders: [],
            lastSeenAt: toUnixSec(existing.lastSeenAt, 0),
          },
        };
      },
    },

    addReminder: {
      access: 'operate',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const text = String(input?.text || '').trim();
        if (!text) throw new EndpointError('متن یادآور نمی‌تواند خالی باشد', { code: 'BAD_REQUEST' });

        const nowSec = Math.floor(Date.now() / 1000);
        let remindAt = 0;
        if (input?.remindAt !== undefined && input?.remindAt !== null && input?.remindAt !== '') {
          const parsedRemind = Number(input.remindAt);
          if (!Number.isInteger(parsedRemind) || parsedRemind <= 0) {
            throw new EndpointError('زمان یادآور نامعتبر است', { code: 'BAD_REQUEST' });
          }
          remindAt = parsedRemind;
        } else if (input?.preset === 'tomorrow') {
          const d = new Date((nowSec + 86400) * 1000);
          d.setUTCHours(5, 30, 0, 0);
          remindAt = Math.floor(d.getTime() / 1000);
          if (remindAt <= nowSec) remindAt += 86400;
        } else {
          const offset = Number(input?.offsetSec);
          remindAt = nowSec + Math.max(60, Number.isFinite(offset) ? Math.floor(offset) : 3600);
        }
        await addCustomerReminder(chatId, OWNER_ID, remindAt, text);
        const reminders = await db.select().from(customerReminders).where(eq(customerReminders.chatId, chatId)).orderBy(desc(customerReminders.id)).all();
        return { success: true, reminder: reminders[0] || null, reminders };
      },
    },

    completeReminder: {
      access: 'operate',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const rid = parsePositiveInt(input?.reminderId ?? input?.id, 'شناسه یادآور نامعتبر است');
        const updatedRem = await dismissCustomerReminder(rid, chatId);
        if (!updatedRem) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
        const reminders = await db.select().from(customerReminders).where(eq(customerReminders.chatId, chatId)).all();
        return { success: true, reminder: updatedRem, reminders };
      },
    },

    snoozeReminder: {
      access: 'operate',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const rid = parsePositiveInt(input?.reminderId ?? input?.id, 'شناسه یادآور نامعتبر است');
        const rawOffset = Number(input?.offsetSec);
        const offsetSec = Math.max(300, Number.isFinite(rawOffset) ? Math.floor(rawOffset) : 3600);
        const updatedRem = await snoozeCustomerReminder(rid, offsetSec, chatId);
        if (!updatedRem) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
        const reminders = await db.select().from(customerReminders).where(eq(customerReminders.chatId, chatId)).all();
        return { success: true, reminder: updatedRem, reminders };
      },
    },

    deleteReminder: {
      access: 'operate',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const rid = parsePositiveInt(input?.reminderId ?? input?.id, 'شناسه یادآور نامعتبر است');
        const deletedRows = await db.delete(customerReminders)
          .where(and(eq(customerReminders.id, rid), eq(customerReminders.chatId, chatId)))
          .returning({ id: customerReminders.id });
        if (!deletedRows?.length) throw new EndpointError('یادآور یافت نشد', { code: 'NOT_FOUND' });
        const reminders = await db.select().from(customerReminders).where(eq(customerReminders.chatId, chatId)).all();
        return { success: true, reminders };
      },
    },

    exportChatHtml: {
      access: 'operate',
      async run(input) {
        const { chatId, prof } = await requireCustomer(input);
        const isFa = input?.lang !== 'en';
        const name = formatCustomerDisplayName(prof, `User ${chatId}`);
        const msgs = await db.select({
          fromId: businessMessages.fromId,
          text: businessMessages.text,
          caption: businessMessages.caption,
          mediaType: businessMessages.mediaType,
          fileSize: businessMessages.fileSize,
          createdAt: businessMessages.createdAt,
          date: businessMessages.date,
        })
          .from(businessMessages)
          .where(eq(businessMessages.chatId, chatId))
          .orderBy(desc(businessMessages.date), desc(businessMessages.id))
          .limit(500)
          .all();
        const sorted = [...msgs].reverse();
        const rowsHtml = sorted.map(m => {
          const tsSec = toUnixSec(m.createdAt, toUnixSec(m.date, 0));
          const dt = new Date(tsSec * 1000).toLocaleString(isFa ? 'fa-IR' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
          const isOut = OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID;
          const sender = isOut ? (isFa ? 'مالک بیزینس' : 'Owner') : name;
          const body = escapeHtml(m.text || m.caption || `[${m.mediaType || 'media'}]`);
          const extra = m.fileSize ? ` · ${formatBytes(m.fileSize)}` : '';
          return `<article class="msg ${isOut ? 'out' : 'in'}"><header><strong>${escapeHtml(sender)}</strong><span>${escapeHtml(dt)}${extra}</span></header><div>${body}</div></article>`;
        }).join('\n');

        const html = `<!DOCTYPE html><html lang="${isFa ? 'fa' : 'en'}" dir="${isFa ? 'rtl' : 'ltr'}"><head><meta charset="UTF-8"><title>${escapeHtml(name)}</title><style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;padding:24px}main{max-width:800px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:20px}.msg{border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;margin-bottom:10px}.msg.out{background:#eff6ff}header{display:flex;justify-content:space-between;font-size:12px;color:#475569;margin-bottom:4px}</style></head><body><main><h1>${escapeHtml(name)} (${chatId})</h1>${rowsHtml}</main></body></html>`;
        return { success: true, filename: `chat-${chatId}-${new Date().toISOString().slice(0, 10)}.html`, html, messageCount: sorted.length };
      },
    },

    sendDirectReply: {
      access: 'operate',
      async run(input) {
        const { chatId, prof } = await requireCustomer(input);
        const macroId = input?.macroId ? Number(input.macroId) : 0;
        let resolvedMacro = null;
        if (macroId > 0) {
          resolvedMacro = await db.select().from(savedMacros).where(eq(savedMacros.id, macroId)).get();
          if (!resolvedMacro) throw new EndpointError('ماکروی انتخاب‌شده یافت نشد', { code: 'NOT_FOUND' });
        }

        const baseTemplate = String(input?.text ?? resolvedMacro?.content ?? '').trim();
        const mediaType = String(resolvedMacro?.mediaType || input?.mediaType || 'text').toLowerCase();
        const fileId = resolvedMacro?.fileId || input?.fileId || null;
        if (!baseTemplate && !fileId) {
          throw new EndpointError('متن پیام نمی‌تواند خالی باشد', { code: 'BAD_REQUEST' });
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const firstName = prof.firstName || 'دوست گرامی';
        const fullName = formatCustomerDisplayName(prof, chatId);
        const dateStr = formatDateOnly(nowSec, { raw: true });
        const timeStr = formatTimeOnly(nowSec, { raw: true });
        const rawText = baseTemplate
          .replace(/\{نام_کامل\}|\{fullname\}/gi, fullName)
          .replace(/\{نام\}|\{name\}/gi, firstName)
          .replace(/\{تاریخ\}|\{date\}/gi, dateStr)
          .replace(/\{ساعت\}|\{time\}/gi, timeStr);

        const rawTtl = input?.selfDestructSec !== undefined && input?.selfDestructSec !== null && input?.selfDestructSec !== ''
          ? Number(input.selfDestructSec) : 0;
        const ttl = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.max(5, Math.min(3600, Math.floor(rawTtl))) : 0;

        let outboundText = rawText;
        if (ttl > 0 && outboundText) {
          const settings = await getSettingsMap();
          if (settings.self_destruct_indicator !== 'false') {
            outboundText = `${rawText}\n\n⏳ [حذف خودکار پس از ${ttl} ثانیه]`;
          }
        }

        let sentMsg;
        try {
          sentMsg = await sendDirectBusinessReply(prof.connectionId || null, chatId, {
            text: outboundText,
            caption: outboundText,
            mediaType,
            fileId,
          });
        } catch (err) {
          throw new EndpointError(err?.message || 'خطا در ارسال پیام مستقیم', { code: 'BAD_REQUEST' });
        }

        const updatedRows = await db.update(customerProfiles)
          .set({
            totalMessages: sql`COALESCE(${customerProfiles.totalMessages}, 0) + 1`,
            totalTimedMedia: ttl > 0 ? sql`COALESCE(${customerProfiles.totalTimedMedia}, 0) + 1` : customerProfiles.totalTimedMedia,
            lastSeenAt: new Date(nowSec * 1000),
          })
          .where(eq(customerProfiles.chatId, chatId))
          .returning({ totalMessages: customerProfiles.totalMessages });
        const nextMsgCount = Number(updatedRows?.[0]?.totalMessages ?? ((prof.totalMessages || 0) + 1));

        const postWrites = [bumpDailyStats({ messages: 1, ...(ttl > 0 ? { vaulted: 1 } : {}) })];
        if (resolvedMacro?.id) {
          postWrites.push(
            db.update(savedMacros)
              .set({ usageCount: sql`COALESCE(${savedMacros.usageCount}, 0) + 1` })
              .where(eq(savedMacros.id, resolvedMacro.id))
              .run()
          );
        }
        if (sentMsg?.message_id) {
          postWrites.push(
            db.insert(businessMessages).values({
              connectionId: prof.connectionId || null,
              chatId,
              chatType: 'private',
              messageId: sentMsg.message_id,
              fromId: OWNER_ID > 0 ? OWNER_ID : null,
              fromName: 'مالک بیزینس',
              text: mediaType === 'text' ? outboundText : null,
              caption: mediaType !== 'text' ? outboundText : null,
              mediaType,
              fileId,
              isProtectedOrTimed: ttl > 0,
              date: nowSec,
            }).onConflictDoNothing().run()
          );
          if (ttl > 0) {
            postWrites.push(
              db.insert(scheduledDeletions).values({
                connectionId: sentMsg.business_connection_id || prof.connectionId || '',
                chatId,
                messageId: sentMsg.message_id,
                deleteAt: nowSec + ttl,
                status: 'pending',
              }).run()
            );
            postWrites.push(recordActivity('user_action', `ارسال پیام خودتخریب (${ttl} ثانیه) به مخاطب ${chatId}`));
          }
        }
        await Promise.allSettled(postWrites);

        const msgs = await db.select({
          id: businessMessages.id,
          messageId: businessMessages.messageId,
          fromId: businessMessages.fromId,
          mediaType: businessMessages.mediaType,
          isProtectedOrTimed: businessMessages.isProtectedOrTimed,
          isDeleted: businessMessages.isDeleted,
          editCount: businessMessages.editCount,
          text: businessMessages.text,
          caption: businessMessages.caption,
          createdAt: businessMessages.createdAt,
          date: businessMessages.date,
        }).from(businessMessages).where(eq(businessMessages.chatId, chatId)).orderBy(desc(businessMessages.date), desc(businessMessages.id)).limit(20).all();

        return {
          success: true,
          selfDestructSec: ttl,
          message: ttl > 0 ? `پیام با تایمر حذف خودکار (${ttl} ثانیه) ارسال و زمان‌بندی شد.` : 'پیام مستقیم ارسال شد.',
          customer: {
            chatId,
            totalMessages: nextMsgCount,
            recentMessages: msgs.map(m => ({
              dbId: m.id,
              id: m.messageId || m.id,
              messageId: m.messageId || m.id,
              direction: OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID ? 'out' : 'in',
              mediaType: m.mediaType || 'text',
              status: m.isProtectedOrTimed ? 'timed_vaulted' : (m.isDeleted ? 'deleted' : ((m.editCount || 0) > 0 ? 'edited' : 'archived')),
              text: m.text || m.caption || '',
              createdAt: toUnixSec(m.createdAt, toUnixSec(m.date, 0)),
            })),
          },
        };
      },
    },

    vaultMessage: {
      access: 'operate',
      async run(input) {
        const { chatId, prof } = await requireCustomer(input);
        const dbId = Number(input?.dbId);
        const msgId = Number(input?.messageId);
        let cond = null;
        if (Number.isInteger(dbId) && dbId > 0) cond = and(eq(businessMessages.chatId, chatId), eq(businessMessages.id, dbId));
        else if (Number.isInteger(msgId) && msgId > 0) cond = and(eq(businessMessages.chatId, chatId), eq(businessMessages.messageId, msgId));
        else throw new EndpointError('شناسه پیام نامعتبر است', { code: 'BAD_REQUEST' });

        const msgRow = await db.select().from(businessMessages).where(cond).get();
        if (!msgRow) throw new EndpointError('پیام یافت نشد', { code: 'NOT_FOUND' });

        const alreadyVaulted = Boolean(msgRow.isProtectedOrTimed);
        if (!alreadyVaulted) {
          await Promise.all([
            db.update(businessMessages).set({ isProtectedOrTimed: true }).where(eq(businessMessages.id, msgRow.id)).run(),
            db.update(customerProfiles).set({ totalTimedMedia: sql`COALESCE(${customerProfiles.totalTimedMedia}, 0) + 1` }).where(eq(customerProfiles.chatId, chatId)).run(),
            bumpDailyStats({ vaulted: 1 }),
          ]);
        }

        const prefs = await getLogRenderPrefs();
        const contactLink = formatPvLink(prof, { showId: prefs.showNumericId, fallbackId: chatId });
        const headerHtml =
          `${ico.pin} <b>ذخیره دائمی در گاوصندوق (از پنل وب)</b>\n\n` +
          `${ico.user} <b>مخاطب:</b> ${contactLink} · <code>${ltrToken(`#${msgRow.messageId || msgRow.id}`)}</code>\n\n` +
          (msgRow.text || msgRow.caption ? `<blockquote expandable>${escapeHtml(msgRow.text || msgRow.caption)}</blockquote>` : '');

        try {
          const [group, backupsThreadId] = await Promise.all([getLinkedGroup(), getCategoryTopicId('backups')]);
          const vaultTarget = group ? group.groupId : OWNER_ID;
          if (msgRow.fileId || msgRow.backupFileId) {
            if (vaultTarget) {
              await sendStoredMediaToTarget({
                chatId: vaultTarget,
                topicThreadId: backupsThreadId,
                mediaType: msgRow.mediaType || 'document',
                fileId: msgRow.fileId,
                backupFileId: msgRow.backupFileId,
                backupMsgId: msgRow.backupMsgId,
                fileName: msgRow.fileName,
                mimeType: msgRow.mimeType,
                fileSize: msgRow.fileSize,
                headerHtml,
              });
            }
          } else {
            await sendToGroupCategory('backups', headerHtml, { quickActionsChatId: chatId });
          }
        } catch {}

        await recordActivity('backup', `ذخیره پیام #${msgRow.messageId || msgRow.id} مخاطب ${formatCustomerDisplayName(prof, chatId)} در گاوصندوق`);
        return {
          success: true,
          alreadyVaulted,
          message: alreadyVaulted ? 'این پیام قبلاً در گاوصندوق ثبت شده بود (نسخه پشتیبان ارسال شد).' : 'پیام در گاوصندوق دائمی قفل و بایگانی شد.',
        };
      },
    },

    // Pack C: Bulk CRM Actions across selected customers
    bulkUpdate: {
      access: 'admin',
      async run(input) {
        const rawIds = Array.isArray(input?.chatIds) ? input.chatIds : [];
        const chatIds = [...new Set(rawIds.map(Number).filter((n) => Number.isSafeInteger(n) && n !== 0 && (OWNER_ID <= 0 || n !== OWNER_ID)))].slice(0, 200);
        if (!chatIds.length) {
          throw new EndpointError('حداقل یک مخاطب باید انتخاب شود', { code: 'BAD_REQUEST' });
        }

        const op = String(input?.op || '').trim();
        const val = String(input?.value || '').trim();

        if (op === 'setVip' || op === 'unsetVip') {
          await db.update(customerProfiles).set({ isVip: op === 'setVip' }).where(inArray(customerProfiles.chatId, chatIds)).run();
        } else if (op === 'mute' || op === 'unmute') {
          await db.update(customerProfiles).set({ isIgnored: op === 'mute' }).where(inArray(customerProfiles.chatId, chatIds)).run();
        } else if (op === 'mirrorOn' || op === 'mirrorOff') {
          await db.update(customerProfiles).set({ mirrorMode: op === 'mirrorOn' }).where(inArray(customerProfiles.chatId, chatIds)).run();
        } else if (op === 'setStage') {
          if (!['new', 'active', 'pending_payment', 'followup', 'closed'].includes(val)) {
            throw new EndpointError('مرحله انتخاب‌شده نامعتبر است', { code: 'BAD_REQUEST' });
          }
          await db.update(customerProfiles).set({ pipelineStage: val }).where(inArray(customerProfiles.chatId, chatIds)).run();
        } else if (op === 'addTag' || op === 'removeTag') {
          if (!val) throw new EndpointError('نام برچسب نمی‌تواند خالی باشد', { code: 'BAD_REQUEST' });
          const rows = await db.select({ chatId: customerProfiles.chatId, tags: customerProfiles.tags })
            .from(customerProfiles)
            .where(inArray(customerProfiles.chatId, chatIds))
            .all();
          for (const r of rows) {
            const cur = parseJsonArray(r.tags);
            if (op === 'addTag' && !cur.includes(val)) {
              cur.push(val);
              await db.update(customerProfiles).set({ tags: cur }).where(eq(customerProfiles.chatId, r.chatId)).run();
            } else if (op === 'removeTag' && cur.includes(val)) {
              const next = cur.filter((t) => t !== val);
              await db.update(customerProfiles).set({ tags: next }).where(eq(customerProfiles.chatId, r.chatId)).run();
            }
          }
        } else {
          throw new EndpointError('عملیات گروهی نامعتبر است', { code: 'BAD_REQUEST' });
        }

        await recordActivity('user_action', `عملیات گروهی CRM (${op}${val ? `: ${val}` : ''}) روی ${chatIds.length} مخاطب اجرا شد`);
        return {
          success: true,
          affected: chatIds.length,
          message: `عملیات گروهی روی ${chatIds.length} مخاطب با موفقیت انجام شد.`,
        };
      },
    },

    // Pack D: Targeted Broadcast Preview (Dry-Run)
    broadcastPreview: {
      access: 'operate',
      async run(input) {
        const segment = String(input?.segment || 'vip').toLowerCase();
        const stage = String(input?.stage || '').trim();
        const tag = String(input?.tag || '').trim();
        const rawSelected = Array.isArray(input?.chatIds) ? input.chatIds.map(Number).filter((n) => Number.isSafeInteger(n) && n !== 0) : [];
        const template = String(input?.text || '').trim();

        const conds = [];
        if (segment !== 'selected') conds.push(eq(customerProfiles.isIgnored, false));
        if (segment === 'vip') conds.push(eq(customerProfiles.isVip, true));
        else if (segment === 'stage') {
          if (!['new', 'active', 'pending_payment', 'followup', 'closed'].includes(stage)) {
            throw new EndpointError('مرحله CRM نامعتبر است', { code: 'BAD_REQUEST' });
          }
          conds.push(eq(customerProfiles.pipelineStage, stage));
        } else if (segment === 'tag') {
          if (!tag) throw new EndpointError('لطفاً نام برچسب را وارد کنید', { code: 'BAD_REQUEST' });
          const pat = `%${tag.replace(/[\\%_]/g, '\\$&')}%`;
          conds.push(sql`${customerProfiles.tags} LIKE ${pat} ESCAPE '\\'`);
        } else if (segment === 'selected') {
          if (!rawSelected.length) throw new EndpointError('هیچ مخاطبی انتخاب نشده است', { code: 'BAD_REQUEST' });
          conds.push(inArray(customerProfiles.chatId, rawSelected.slice(0, 50)));
        }

        const whereClause = conds.length > 1 ? and(...conds) : (conds.length === 1 ? conds[0] : undefined);
        let q = db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
          connectionId: customerProfiles.connectionId,
        }).from(customerProfiles);
        if (whereClause) q = q.where(whereClause);
        const rows = await q.orderBy(desc(customerProfiles.lastSeenAt)).limit(50).all();

        const first = rows[0];
        const firstNameSample = first?.firstName || 'دوست گرامی';
        const fullNameSample = first ? formatCustomerDisplayName(first, first.chatId) : 'دوست گرامی';
        const renderedSample = template
          .replace(/\{نام_کامل\}|\{fullname\}/gi, fullNameSample)
          .replace(/\{نام\}|\{name\}/gi, firstNameSample);

        return {
          success: true,
          count: rows.length,
          cappedAt50: rows.length >= 50,
          renderedSample,
          recipients: rows.map((r) => ({
            chatId: r.chatId,
            name: formatCustomerDisplayName(r, r.chatId),
            username: r.username || null,
          })),
        };
      },
    },

    // Pack D: Targeted Rate-Limited Broadcast Send
    broadcastSend: {
      access: 'admin',
      async run(input) {
        const template = String(input?.text || '').trim();
        if (!template) throw new EndpointError('متن پیام گروهی نمی‌تواند خالی باشد', { code: 'BAD_REQUEST' });

        const segment = String(input?.segment || 'vip').toLowerCase();
        const stage = String(input?.stage || '').trim();
        const tag = String(input?.tag || '').trim();
        const rawSelected = Array.isArray(input?.chatIds) ? input.chatIds.map(Number).filter((n) => Number.isSafeInteger(n) && n !== 0) : [];
        const rawTtl = Number(input?.selfDestructSec || 0);
        const ttl = Number.isFinite(rawTtl) && rawTtl > 0 ? Math.max(5, Math.min(3600, Math.floor(rawTtl))) : 0;

        const conds = [];
        if (segment !== 'selected') conds.push(eq(customerProfiles.isIgnored, false));
        if (segment === 'vip') conds.push(eq(customerProfiles.isVip, true));
        else if (segment === 'stage') {
          if (!['new', 'active', 'pending_payment', 'followup', 'closed'].includes(stage)) {
            throw new EndpointError('مرحله CRM نامعتبر است', { code: 'BAD_REQUEST' });
          }
          conds.push(eq(customerProfiles.pipelineStage, stage));
        } else if (segment === 'tag') {
          if (!tag) throw new EndpointError('نام برچسب را وارد کنید', { code: 'BAD_REQUEST' });
          const pat = `%${tag.replace(/[\\%_]/g, '\\$&')}%`;
          conds.push(sql`${customerProfiles.tags} LIKE ${pat} ESCAPE '\\'`);
        } else if (segment === 'selected') {
          if (!rawSelected.length) throw new EndpointError('هیچ مخاطبی انتخاب نشده است', { code: 'BAD_REQUEST' });
          conds.push(inArray(customerProfiles.chatId, rawSelected.slice(0, 50)));
        }

        const whereClause = conds.length > 1 ? and(...conds) : (conds.length === 1 ? conds[0] : undefined);
        let q = db.select({
          chatId: customerProfiles.chatId,
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
          connectionId: customerProfiles.connectionId,
        }).from(customerProfiles);
        if (whereClause) q = q.where(whereClause);
        const targets = await q.orderBy(desc(customerProfiles.lastSeenAt)).limit(50).all();

        if (!targets.length) {
          throw new EndpointError('هیچ مخاطبی در این بخش یافت نشد', { code: 'NOT_FOUND' });
        }

        const settings = await getSettingsMap();
        const showSdIndicator = settings.self_destruct_indicator !== 'false';
        let sentCount = 0;
        const errors = [];
        const nowSec = Math.floor(Date.now() / 1000);

        for (const r of targets) {
          const firstName = r.firstName || 'دوست گرامی';
          const fullName = formatCustomerDisplayName(r, r.chatId);
          let body = template
            .replace(/\{نام_کامل\}|\{fullname\}/gi, fullName)
            .replace(/\{نام\}|\{name\}/gi, firstName);
          if (ttl > 0 && showSdIndicator) {
            body = `${body}\n\n⏳ [حذف خودکار پس از ${ttl} ثانیه]`;
          }

          try {
            const sentMsg = await sendDirectBusinessReply(r.connectionId || null, r.chatId, { text: body, mediaType: 'text' });
            sentCount++;
            if (sentMsg?.message_id) {
              await db.insert(businessMessages).values({
                connectionId: r.connectionId || null,
                chatId: r.chatId,
                chatType: 'private',
                messageId: sentMsg.message_id,
                fromId: OWNER_ID > 0 ? OWNER_ID : null,
                fromName: 'مالک بیزینس',
                text: body,
                mediaType: 'text',
                isProtectedOrTimed: ttl > 0,
                date: nowSec,
              }).onConflictDoNothing().run();

              if (ttl > 0) {
                await db.insert(scheduledDeletions).values({
                  connectionId: sentMsg.business_connection_id || r.connectionId || '',
                  chatId: r.chatId,
                  messageId: sentMsg.message_id,
                  deleteAt: nowSec + ttl,
                  status: 'pending',
                }).run();
              }
            }
          } catch (err) {
            errors.push({ chatId: r.chatId, name: fullName, error: err?.message || 'خطای ارسال' });
          }

          if (targets.length > 1) await sleep(120);
        }

        if (sentCount > 0) {
          await bumpDailyStats({ messages: sentCount }).catch(() => {});
        }
        await recordActivity('user_action', `کمپین ارسال گروهی (${segment}): ${sentCount} از ${targets.length} ارسال موفق`);
        return {
          success: true,
          total: targets.length,
          sent: sentCount,
          failed: errors.length,
          errors: errors.slice(0, 10),
          message: `ارسال گروهی انجام شد: ${sentCount} موفق از ${targets.length} مخاطب.`,
        };
      },
    },

    purgeCustomer: {
      access: 'admin',
      async run(input) {
        const { chatId, prof } = await requireCustomer(input);
        const clearedMsgs = prof.totalMessages || 0;
        await purgeCustomerData(chatId, { keepNotesAndTags: true, silent: true });
        await recordActivity('reset', `پاکسازی تاریخچه پیام‌های مخاطب ${prof.firstName || chatId} (${clearedMsgs} پیام)`);
        return {
          success: true,
          message: `تاریخچه پیام‌های مخاطب پاکسازی شد (${clearedMsgs} پیام).`,
          customer: { chatId, totalMessages: 0, totalEdits: 0, totalDeleted: 0, totalTimedMedia: 0, recentMessages: [], reminders: [] },
        };
      },
    },

    setConnectionId: {
      access: 'admin',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const connId = input?.connectionId ? String(input.connectionId).trim() : null;
        await db.update(customerProfiles).set({ connectionId: connId || null }).where(eq(customerProfiles.chatId, chatId)).run();
        await recordActivity('user_update', `تغییر مسیر اتصال بیزینس مخاطب ${chatId} به ${connId || 'پیش‌فرض خودکار'}`);
        return { success: true, chatId, connectionId: connId || null, message: 'مسیر اتصال مخاطب به‌روزرسانی شد.' };
      },
    },

    deleteMessage: {
      access: 'admin',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const dbId = Number(input?.dbId);
        const msgId = Number(input?.messageId);
        let cond = null;
        if (Number.isInteger(dbId) && dbId > 0) cond = and(eq(businessMessages.chatId, chatId), eq(businessMessages.id, dbId));
        else if (Number.isInteger(msgId) && msgId > 0) cond = and(eq(businessMessages.chatId, chatId), eq(businessMessages.messageId, msgId));
        else throw new EndpointError('شناسه پیام نامعتبر است', { code: 'BAD_REQUEST' });

        const deletedRows = await db.delete(businessMessages).where(cond).returning({
          id: businessMessages.id,
          messageId: businessMessages.messageId,
          isDeleted: businessMessages.isDeleted,
          isProtectedOrTimed: businessMessages.isProtectedOrTimed,
          editCount: businessMessages.editCount,
        });
        const removed = deletedRows?.[0];
        if (!removed) throw new EndpointError('پیام یافت نشد', { code: 'NOT_FOUND' });

        const ops = [
          db.update(customerProfiles).set({
            totalMessages: sql`MAX(0, COALESCE(${customerProfiles.totalMessages}, 0) - 1)`,
            totalDeleted: removed.isDeleted ? sql`MAX(0, COALESCE(${customerProfiles.totalDeleted}, 0) - 1)` : customerProfiles.totalDeleted,
            totalTimedMedia: removed.isProtectedOrTimed ? sql`MAX(0, COALESCE(${customerProfiles.totalTimedMedia}, 0) - 1)` : customerProfiles.totalTimedMedia,
            totalEdits: Number(removed.editCount) > 0 ? sql`MAX(0, COALESCE(${customerProfiles.totalEdits}, 0) - ${Number(removed.editCount)})` : customerProfiles.totalEdits,
          }).where(eq(customerProfiles.chatId, chatId)).run(),
          recordActivity('cleanup', `حذف پیام #${removed.messageId || removed.id} از آرشیو مخاطب ${chatId}`),
        ];
        if (removed.messageId) {
          ops.push(db.delete(messageEdits).where(and(eq(messageEdits.chatId, chatId), eq(messageEdits.messageId, removed.messageId))).run());
        }
        await Promise.all(ops);
        return { success: true, deletedId: removed.id, messageId: removed.messageId, message: 'پیام از آرشیو حذف شد.' };
      },
    },

    deleteIdentityEntry: {
      access: 'admin',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const entryId = parsePositiveInt(input?.entryId, 'شناسه سابقه هویتی نامعتبر است');
        const deletedRows = await db.delete(identityHistory)
          .where(and(eq(identityHistory.id, entryId), eq(identityHistory.chatId, chatId)))
          .returning({ id: identityHistory.id });
        if (!deletedRows?.length) throw new EndpointError('سابقه هویتی یافت نشد', { code: 'NOT_FOUND' });
        return { success: true, deletedId: entryId, message: 'سابقه هویتی حذف شد.' };
      },
    },

    runPvBackup: {
      access: 'admin',
      async run(input) {
        const { chatId } = await requireCustomer(input);
        const days = Math.max(0, Math.min(365, Math.floor(Number(input?.days) || 0)));
        const res = await createPvBackupPackage(chatId, days);
        return { success: true, ...res, message: `بسته پشتیبان (${res.total || 0} پیام) به تاپیک پشتیبان‌ها ارسال شد.` };
      },
    },

    update: {
      access: 'operate',
      async run(input) {
        const { chatId, prof } = await requireCustomer(input);

        if (input?.sendMacroId !== undefined) {
          const macroId = parsePositiveInt(input.sendMacroId, 'شناسه ماکرو نامعتبر است');
          const macro = await db.select({
            id: savedMacros.id,
            trigger: savedMacros.trigger,
            content: savedMacros.content,
            mediaType: savedMacros.mediaType,
            fileId: savedMacros.fileId,
          }).from(savedMacros).where(eq(savedMacros.id, macroId)).get();
          if (!macro) throw new EndpointError('Macro not found', { code: 'NOT_FOUND' });
          try {
            await sendDirectBusinessReply(prof.connectionId || null, chatId, {
              text: macro.content,
              caption: macro.content,
              mediaType: macro.mediaType || 'text',
              fileId: macro.fileId || null,
            });
          } catch (err) {
            throw new EndpointError(err?.message || 'خطا در ارسال ماکرو', { code: 'BAD_REQUEST' });
          }
          await db.update(savedMacros).set({ usageCount: sql`COALESCE(${savedMacros.usageCount}, 0) + 1` }).where(eq(savedMacros.id, macroId)).run().catch(() => {});
          return { success: true, message: `ماکروی ${macro.trigger} با موفقیت ارسال شد.` };
        }

        const updates = {};
        if (typeof input.notes === 'string') updates.notes = input.notes.trim();
        if (input.toggleVip) updates.isVip = !prof.isVip;
        if (input.toggleIgnore) updates.isIgnored = !prof.isIgnored;
        if (input.toggleMirror) updates.mirrorMode = !prof.mirrorMode;
        if (input.toggleAntiWipe) updates.antiWipeShield = prof.antiWipeShield === false;
        if (input.retentionDays !== undefined) {
          if (input.retentionDays === null || input.retentionDays === '') {
            updates.retentionDays = null;
          } else {
            const days = Number(input.retentionDays);
            if (!Number.isInteger(days) || days < 0) throw new EndpointError('Invalid retentionDays value', { code: 'BAD_REQUEST' });
            updates.retentionDays = days;
          }
        }
        if (input.toggleTag !== undefined && input.toggleTag !== null) {
          const tag = typeof input.toggleTag === 'string' ? input.toggleTag.trim() : '';
          if (tag) {
            const currentTags = parseJsonArray(prof.tags);
            const idx = currentTags.indexOf(tag);
            if (idx >= 0) currentTags.splice(idx, 1);
            else currentTags.push(tag);
            updates.tags = currentTags;
          }
        }
        if (input.pipelineStage !== undefined) {
          const stage = String(input.pipelineStage).trim();
          if (!['new', 'active', 'pending_payment', 'followup', 'closed'].includes(stage)) {
            throw new EndpointError('مرحله پرونده نامعتبر است', { code: 'BAD_REQUEST' });
          }
          updates.pipelineStage = stage;
        }

        let updated = prof;
        if (Object.keys(updates).length > 0) {
          const updatedRows = await db.update(customerProfiles).set(updates).where(eq(customerProfiles.chatId, chatId)).returning();
          updated = (Array.isArray(updatedRows) ? updatedRows[0] : updatedRows) || null;
        }
        if (!updated) throw new EndpointError('Customer not found', { code: 'NOT_FOUND' });
        return { success: true, customer: formatCustomerOutput(updated) };
      },
    },
  },
});
