// tgcloud/lib/domain/identity.js: Customer profile tracking & identity change radar.
import { db, api } from 'sdk';
import { eq, sql } from 'sdk/db';
import { customerProfiles, identityHistory } from '../../schema.js';
import { OWNER_ID } from '../core/config.js';
import { escapeHtml, formatPvLink, ltrToken } from '../core/format.js';
import { formatDateTimeCompact } from '../core/time.js';
import { ico } from '../core/icons.js';
import { bumpDailyStats } from '../data/stats.js';
import { getLogRenderPrefs, sendToGroupCategory } from '../telegram/forum.js';

export async function scanCustomerIdentity(customerId, from = null, chat = null, connectionId = null, options = {}) {
  const uid = Number(customerId);
  if (!uid || (OWNER_ID > 0 && uid === OWNER_ID)) return null;

  try {
    const existing = options.existingProfile !== undefined
      ? options.existingProfile
      : await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, uid)).get();

    let curFirst = existing?.firstName || null;
    let curLast = existing?.lastName || null;
    let curUsername = existing?.username || null;
    let curBio = existing?.bio || null;
    let curPhotoFileId = existing?.photoFileId || null;
    let curPhotoUniqueId = existing?.photoUniqueId || null;

    if (from && Number(from.id) === uid) {
      curFirst = from.first_name || null;
      curLast = from.last_name || null;
      curUsername = from.username || null;
    } else if (chat && Number(chat.id) === uid) {
      if (chat.first_name !== undefined) curFirst = chat.first_name || null;
      if (chat.last_name !== undefined) curLast = chat.last_name || null;
      if (chat.username !== undefined) curUsername = chat.username || null;
      if (chat.bio !== undefined) curBio = chat.bio || null;
    }

    const now = Math.floor(Date.now() / 1000);
    const shouldFetchLive = Boolean(
      options.forceLive ||
      !existing ||
      !existing.lastIdentityCheck ||
      (now - (existing.lastIdentityCheck || 0) > 1800)
    );

    let liveFetchSucceeded = false;
    if (shouldFetchLive) {
      // Run getChat and getUserProfilePhotos in parallel instead of sequentially
      const [chatRes, photoRes] = await Promise.allSettled([
        api.getChat({ chat_id: uid }),
        api.getUserProfilePhotos({ user_id: uid, limit: 1 }),
      ]);

      if (chatRes.status === 'fulfilled' && chatRes.value?.type === 'private') {
        const chatInfo = chatRes.value;
        liveFetchSucceeded = true;
        curFirst = chatInfo.first_name || null;
        curLast = chatInfo.last_name || null;
        curUsername = chatInfo.username || null;
        curBio = chatInfo.bio || null;
        if (chatInfo.photo) {
          curPhotoUniqueId = chatInfo.photo.big_file_unique_id || chatInfo.photo.small_file_unique_id || null;
        } else {
          curPhotoFileId = null;
          curPhotoUniqueId = null;
        }
      }

      if (photoRes.status === 'fulfilled' && photoRes.value) {
        const userPhotos = photoRes.value;
        liveFetchSucceeded = true;
        if (userPhotos.total_count > 0 && userPhotos.photos?.[0]?.length) {
          const best = userPhotos.photos[0][userPhotos.photos[0].length - 1];
          curPhotoFileId = best.file_id;
          curPhotoUniqueId = best.file_unique_id;
        } else if (userPhotos.total_count === 0) {
          curPhotoFileId = null;
          curPhotoUniqueId = null;
        }
      }
    }

    if (!existing) {
      const insertedRows = await db.insert(customerProfiles).values({
        ...(options.extraProfileSet || {}),
        chatId: uid,
        connectionId: connectionId || null,
        firstName: curFirst,
        lastName: curLast,
        username: curUsername,
        bio: curBio,
        photoFileId: curPhotoFileId,
        photoUniqueId: curPhotoUniqueId,
        antiWipeShield: true,
        lastIdentityCheck: now,
        isVip: Boolean(options.extraProfileSet?.isVip),
        isIgnored: false,
        mirrorMode: false,
        retentionDays: options.extraProfileSet?.retentionDays ?? null,
        totalMessages: options.stats?.messages || 0,
        totalEdits: options.stats?.edits || 0,
        totalDeleted: options.stats?.deleted || 0,
        totalTimedMedia: options.stats?.timedMedia || 0,
        totalReactions: options.stats?.reactions || 0,
        firstSeenAt: new Date(now * 1000),
        lastSeenAt: new Date(now * 1000),
      }).onConflictDoNothing().returning();
      const inserted = Array.isArray(insertedRows) ? insertedRows[0] : insertedRows;

      if (!inserted) {
        return await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, uid)).get();
      }

      await Promise.allSettled([
        bumpDailyStats({ newCustomers: 1 }),
        db.insert(identityHistory).values({
          chatId: uid,
          field: 'contact',
          changeType: 'new',
          oldValue: null,
          newValue: [curFirst, curLast].filter(Boolean).join(' ') + (curUsername ? ` (@${curUsername})` : ''),
          fileId: curPhotoFileId,
          date: now,
        }).run(),
      ]);

      const prefs = await getLogRenderPrefs();
      const contactLink = formatPvLink(
        { id: uid, firstName: curFirst, lastName: curLast, username: curUsername },
        { showId: prefs.showNumericId }
      );
      const newContactAlert =
        `${ico.profile} <b>مخاطب جدید ثبت شد</b>\n\n` +
        `${ico.user} <b>مخاطب:</b> ${contactLink}\n` +
        (curBio ? `${ico.doc} <b>بیوگرافی:</b> ${escapeHtml(curBio)}\n` : '') +
        `${ico.photo} <b>عکس پروفایل:</b> ${curPhotoUniqueId ? 'دارد' : 'ندارد'}\n` +
        `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(now, { jalali: prefs.jalali })}`;

      if (curPhotoFileId) {
        const sent = await sendToGroupCategory('identity', newContactAlert, {
          photo: curPhotoFileId,
          quickActionsChatId: uid,
        }).catch(() => null);
        if (!sent) await sendToGroupCategory('identity', newContactAlert, { quickActionsChatId: uid }).catch(() => {});
      } else {
        await sendToGroupCategory('identity', newContactAlert, { quickActionsChatId: uid }).catch(() => {});
      }

      return inserted;
    }

    const changes = [];
    const oldFirst = existing.firstName || '';
    const oldLast = existing.lastName || '';
    const oldUser = existing.username || '';
    const oldBio = existing.bio || '';
    const oldPhotoId = existing.photoUniqueId || '';

    const newFirst = curFirst || '';
    const newLast = curLast || '';
    const newUser = curUsername || '';
    const newBio = curBio || '';
    const newPhotoId = curPhotoUniqueId || '';

    const pushDiff = (field, fieldLabel, oldVal, newVal, fmtOld, fmtNew, fileId = null) => {
      if (oldVal === newVal) return;
      const changeType = !oldVal ? 'new' : (!newVal ? 'delete' : 'edit');
      changes.push({ field, fieldLabel, changeType, oldValue: fmtOld, newValue: fmtNew, fileId });
    };

    pushDiff('firstName', 'نام', oldFirst, newFirst, oldFirst || 'خالی', newFirst || 'حذف شد');
    pushDiff('lastName', 'نام خانوادگی', oldLast, newLast, oldLast || 'خالی', newLast || 'حذف شد');
    pushDiff('username', 'نام کاربری', oldUser, newUser, oldUser || 'نداشت', newUser || 'حذف شد');
    if (curBio !== undefined) {
      pushDiff('bio', 'بیوگرافی', oldBio, newBio, oldBio || 'خالی', newBio || 'حذف شد');
    }
    if (curPhotoUniqueId !== undefined) {
      pushDiff('photo', 'عکس پروفایل', oldPhotoId, newPhotoId, oldPhotoId ? 'عکس قبلی' : 'بدون عکس', newPhotoId ? 'عکس جدید' : 'حذف عکس', curPhotoFileId || null);
    }

    if (changes.length > 0) {
      await db.insert(identityHistory).values(changes.map(ch => ({
        chatId: uid,
        field: ch.field,
        changeType: ch.changeType,
        oldValue: ch.oldValue,
        newValue: ch.newValue,
        fileId: ch.fileId,
        date: now,
      }))).run().catch((dbErr) => console.warn('identityHistory insert failed:', dbErr.message));

      const prefs = await getLogRenderPrefs();
      const contactLink = formatPvLink(
        { id: uid, firstName: curFirst, lastName: curLast, username: curUsername },
        { showId: prefs.showNumericId }
      );

      for (const ch of changes) {
        const typeBadge = ch.changeType === 'new' ? 'ثبت جدید' :
                          ch.changeType === 'delete' ? 'حذف شد' : 'تغییر یافت';
        const fmtVal = (v) => ch.field === 'username'
          ? `<code>${ltrToken(escapeHtml(String(v).replace(/^@+/, '')))}</code>`
          : `<code>${escapeHtml(v)}</code>`;
        const alertText =
          `${ico.profile} <b>تغییر ${ch.fieldLabel} مخاطب</b> · ${typeBadge}\n\n` +
          `${ico.user} <b>مخاطب:</b> ${contactLink}\n` +
          `${ico.bullet} <b>مقدار قبلی:</b> ${fmtVal(ch.oldValue)}\n` +
          `${ico.edit} <b>مقدار جدید:</b> ${fmtVal(ch.newValue)}\n` +
          `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(now, { jalali: prefs.jalali })}`;

        if (ch.field === 'photo' && ch.fileId && (ch.changeType === 'new' || ch.changeType === 'edit')) {
          const sent = await sendToGroupCategory('identity', alertText, {
            photo: ch.fileId,
            quickActionsChatId: uid,
          }).catch(() => null);
          if (!sent) await sendToGroupCategory('identity', alertText, { quickActionsChatId: uid }).catch(() => {});
        } else {
          await sendToGroupCategory('identity', alertText, { quickActionsChatId: uid }).catch(() => {});
        }
      }
    }

    // FIX: ONLY update lastIdentityCheck when a live Telegram profile scan actually ran!
    // Otherwise active customers chatting more frequently than every 30 min would NEVER
    // have their bio or profile photo re-scanned.
    const nextIdentityCheck = (shouldFetchLive && liveFetchSucceeded)
      ? now
      : (existing.lastIdentityCheck || now);

    const updates = {
      ...(options.extraProfileSet || {}),
      connectionId: connectionId || existing.connectionId || null,
      firstName: curFirst,
      lastName: curLast,
      username: curUsername,
      bio: curBio !== undefined ? curBio : existing.bio,
      photoFileId: curPhotoFileId !== undefined ? curPhotoFileId : existing.photoFileId,
      photoUniqueId: curPhotoUniqueId !== undefined ? curPhotoUniqueId : existing.photoUniqueId,
      lastIdentityCheck: nextIdentityCheck,
      lastSeenAt: new Date(now * 1000),
      totalMessages: sql`COALESCE(${customerProfiles.totalMessages}, 0) + ${options.stats?.messages || 0}`,
      totalEdits: sql`COALESCE(${customerProfiles.totalEdits}, 0) + ${options.stats?.edits || 0}`,
      totalDeleted: sql`COALESCE(${customerProfiles.totalDeleted}, 0) + ${options.stats?.deleted || 0}`,
      totalTimedMedia: sql`COALESCE(${customerProfiles.totalTimedMedia}, 0) + ${options.stats?.timedMedia || 0}`,
      totalReactions: sql`COALESCE(${customerProfiles.totalReactions}, 0) + ${options.stats?.reactions || 0}`,
    };

    const updatedRows = await db.update(customerProfiles)
      .set(updates)
      .where(eq(customerProfiles.chatId, uid))
      .returning();
    return (Array.isArray(updatedRows) ? updatedRows[0] : updatedRows) || null;
  } catch (err) {
    console.error(`scanCustomerIdentity error for ${customerId}:`, err.message);
    return null;
  }
}

export async function trackCustomerProfile(from, chat, connectionId, stats = {}, existingProfile = undefined, extraOptions = {}) {
  const isFromOwner = Boolean(OWNER_ID > 0 && from && Number(from.id) === OWNER_ID);
  const customerId = (!isFromOwner && from?.id) ? from.id : chat?.id;
  if (!customerId || (OWNER_ID > 0 && Number(customerId) === OWNER_ID)) return null;

  try {
    const existing = existingProfile !== undefined
      ? existingProfile
      : await db.select().from(customerProfiles).where(eq(customerProfiles.chatId, customerId)).get();

    return await scanCustomerIdentity(customerId, from, chat, connectionId, {
      ...(extraOptions || {}),
      existingProfile: existing,
      forceLive: false,
      stats,
    });
  } catch (err) {
    console.error(`trackCustomerProfile error for ${customerId}:`, err.message);
    return null;
  }
}
