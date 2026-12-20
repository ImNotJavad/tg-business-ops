// tgcloud/lib/telegram/forum.js: Supergroup 8-category forum topic routing, auto-healing & activity dispatch.
import { api } from 'sdk';
import { CUSTOM_BUTTON_ICONS, OWNER_ID } from '../core/config.js';
import {
  buildDmQuickKeyboard,
  buildGroupQuickKeyboard,
  escapeHtml,
  formatRtlHtml,
  ltrToken,
  parseJsonArray,
  truncateHtmlSafe,
} from '../core/format.js';
import { formatDateOnly, formatDateTimeCompact, formatTimeOnly, setCalendarJalaliMode, sleep } from '../core/time.js';
import { ico, setCustomButtonIconsEnabled } from '../core/icons.js';
import { getSettingsMap, setSetting, deleteSettings } from '../data/settings.js';
import { insertActivityLog } from '../data/activity.js';
import { sendSmartMessage, sendStoredMediaToTarget } from './sender.js';

export const CATEGORIES = {
  deleted: {
    key: 'deleted',
    settingKey: 'cat_topic_deleted',
    name: 'پیام‌های حذف‌شده',
    customEmojiId: '5012550421563050259',
    desc: 'لاگ و بازیابی تمام پیام‌ها و رسانه‌های حذف‌شده',
    iconColor: 0xFD5B5B,
  },
  edited: {
    key: 'edited',
    settingKey: 'cat_topic_edited',
    name: 'پیام‌های ویرایش‌شده',
    customEmojiId: '5012679042948663441',
    desc: 'تاریخچه تغییرات متن، کپشن و تفاوت قبل/بعد',
    iconColor: 0xFFB443,
  },
  backups: {
    key: 'backups',
    settingKey: 'cat_topic_backups',
    name: 'نسخه‌های پشتیبان',
    customEmojiId: '5019712064780765084',
    desc: 'فایل‌های دیتابیس SQLite، خروجی‌های چت و سوابق بکآپ',
    iconColor: 0x73DA7F,
  },
  maintenance: {
    key: 'maintenance',
    settingKey: 'cat_topic_maintenance',
    name: 'نگهداری و ریست',
    customEmojiId: '5012993494684272945',
    desc: 'لاگ پاکسازی‌های خودکار، ریست سامانه و به‌روزرسانی',
    iconColor: 0x7D6CFF,
  },
  notifications: {
    key: 'notifications',
    settingKey: 'cat_topic_notifications',
    name: 'اعلان‌های سیستمی',
    customEmojiId: '5019501744527248292',
    desc: 'هشدارهای امنیتی آنتی‌وایپ، شکار رسانه و تغییرات هویتی',
    iconColor: 0x54C5FF,
  },
  activity: {
    key: 'activity',
    settingKey: 'cat_topic_activity',
    name: 'گزارش فعالیت سامانه',
    customEmojiId: '5015240870681643147',
    desc: 'رویدادهای عمومی، ثبت ری‌اکشن‌ها و وضعیت اتصال',
    iconColor: 0xBEBEBE,
  },
  reports: {
    key: 'reports',
    settingKey: 'cat_topic_reports',
    name: 'آمار و تحلیل دوره‌ای',
    customEmojiId: '5012968429255133222',
    desc: 'گزارش‌های دوره‌ای، خلاصه عملکرد و داشبوردها',
    iconColor: 0xFF9E00,
  },
  identity: {
    key: 'identity',
    settingKey: 'cat_topic_identity',
    name: 'رادار تاریخچه هویت',
    customEmojiId: '5012643364655335513',
    desc: 'پایش و ثبت تغییرات نام، نام خانوادگی، بیو، آیدی و عکس‌های پروفایل مخاطبین',
    iconColor: 0x6B7CFF,
  },
};

export function isTopicDeletedError(err) {
  if (!err) return false;
  const msg = (err.description || err.message || '').toLowerCase();
  return (
    msg.includes('message thread not found') ||
    msg.includes('topic_deleted') ||
    msg.includes('topic deleted') ||
    msg.includes('thread not found') ||
    msg.includes('thread_id_invalid') ||
    msg.includes('topic_not_found') ||
    msg.includes('topic not found') ||
    msg.includes('message to thread not found') ||
    msg.includes('thread not exists')
  );
}

export async function getLinkedGroup(forceFresh = false) {
  try {
    const settings = await getSettingsMap(forceFresh);
    const gid = Number(settings.log_group_id);
    if (!Number.isSafeInteger(gid) || gid === 0) return null;
    return { groupId: gid, title: settings.log_group_title || 'سوپرگروه پایش مرکزی' };
  } catch (err) {
    console.error('getLinkedGroup error:', err.message);
    return null;
  }
}

export async function getCategoryTopicId(categoryKey, forceFresh = false) {
  const cat = CATEGORIES[categoryKey];
  if (!cat) return null;
  const settings = await getSettingsMap(forceFresh);
  const val = settings[cat.settingKey];
  return val ? Number(val) : null;
}

export async function unlinkGroup() {
  const group = await getLinkedGroup();
  await deleteSettings([
    'log_group_id',
    'log_group_title',
    ...Object.values(CATEGORIES).map(cat => cat.settingKey),
  ]);
  await recordActivity('system', `اتصال سوپرگروه «${group?.title || ''}» قطع و کلیه تنظیمات تاپیک‌های 8 گانه ریست شدند.`);
}

export async function checkGroupHealth() {
  const group = await getLinkedGroup();
  if (!group || !group.groupId) {
    return { ok: false, error: 'سوپرگروه متصل نشده است.' };
  }
  try {
    const chatInfo = await api.getChat({ chat_id: group.groupId });
    let botMember = null;
    try {
      const me = await api.getMe();
      botMember = await api.getChatMember({ chat_id: group.groupId, user_id: me.id });
    } catch (mErr) {
      console.warn('Could not retrieve bot member details:', mErr.message);
    }

    return {
      ok: true,
      group,
      chatInfo,
      botMember,
      isForum: Boolean(chatInfo.is_forum),
      isAdmin: botMember ? (botMember.status === 'administrator' || botMember.status === 'creator') : false,
      canManageTopics: botMember ? Boolean(botMember.can_manage_topics) : false,
      canPinMessages: botMember ? Boolean(botMember.can_pin_messages) : false,
      canDeleteMessages: botMember ? Boolean(botMember.can_delete_messages) : false,
      canSendMessages: botMember ? (botMember.can_send_messages !== false && botMember.status !== 'restricted') : true,
    };
  } catch (err) {
    return { ok: false, group, error: err.message };
  }
}

export async function createTopicAndPinWelcome(categoryKey, groupId) {
  const cat = CATEGORIES[categoryKey];
  if (!cat) throw new Error(`دسته‌بندی نامعتبر: ${categoryKey}`);

  const settings = await getSettingsMap();
  const useCustomIcons = CUSTOM_BUTTON_ICONS && settings.custom_button_icons !== 'false';
  setCustomButtonIconsEnabled(settings.custom_button_icons !== 'false');

  const topicParams = {
    chat_id: groupId,
    name: cat.name,
    icon_color: cat.iconColor,
    ...(useCustomIcons && cat.customEmojiId ? { icon_custom_emoji_id: cat.customEmojiId } : {}),
  };

  let created = null;
  let attempts = 0;
  while (attempts < 3 && !created) {
    attempts++;
    try {
      created = await api.createForumTopic(topicParams);
    } catch (e) {
      if (e.parameters?.retry_after) await sleep(Math.min(e.parameters.retry_after * 1000, 6000));
      try {
        created = await api.createForumTopic({ chat_id: groupId, name: cat.name, icon_color: cat.iconColor });
      } catch (e2) {
        if (e2.parameters?.retry_after && attempts < 3) await sleep(Math.min(e2.parameters.retry_after * 1000, 6000));
        else if (attempts >= 3) throw e2;
      }
    }
  }

  if (!created || !created.message_thread_id) {
    throw new Error(`شکست در ساخت تاپیک تلگرام برای دسته‌بندی ${cat.name}`);
  }

  const threadId = created.message_thread_id;
  await setSetting(cat.settingKey, String(threadId));

  setCalendarJalaliMode(settings.bot_calendar_jalali !== 'false');
  const nowSec = Math.floor(Date.now() / 1000);
  const welcomeHtml = formatRtlHtml(
    `${ico.pin} <b>تاپیک دسته‌بندی: ${cat.name}</b>\n` +
    `${ico.gear} <i>${cat.desc}</i>\n\n` +
    `${ico.bullet} <b>شناسه تاپیک:</b> <code>${ltrToken(threadId)}</code>\n` +
    `${ico.clock} <b>زمان راه‌اندازی:</b> ${formatDateTimeCompact(nowSec)}\n\n` +
    `${ico.shield} <i>این تاپیک برای پایش و آرشیو منظم ساخته و پین شد.</i>`
  );

  const welcomeMsg = await api.sendMessage({
    chat_id: groupId,
    message_thread_id: threadId,
    text: welcomeHtml,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });

  let pinSuccess = false;
  try {
    await api.pinChatMessage({ chat_id: groupId, message_id: welcomeMsg.message_id, disable_notification: true });
    pinSuccess = true;
  } catch {}

  return { threadId, pinnedMsgId: welcomeMsg.message_id, pinSuccess };
}

export async function healCategoryTopic(categoryKey, groupId) {
  if (!groupId) {
    const group = await getLinkedGroup();
    if (!group || !group.groupId) throw new Error('سوپرگروه پایش متصل نیست.');
    groupId = group.groupId;
  }
  const cat = CATEGORIES[categoryKey];
  if (!cat) throw new Error(`دسته‌بندی نامعتبر: ${categoryKey}`);
  await setSetting(cat.settingKey, '');
  const res = await createTopicAndPinWelcome(categoryKey, groupId);
  await insertActivityLog('system', `تاپیک دسته‌بندی «${cat.name}» بازسازی و پین شد. شناسه جدید: ${res.threadId}`);
  return res.threadId;
}

export async function repinWelcomeMessage(categoryKey, groupId) {
  if (!groupId) {
    const group = await getLinkedGroup();
    if (!group || !group.groupId) throw new Error('سوپرگروه پایش متصل نیست.');
    groupId = group.groupId;
  }
  const cat = CATEGORIES[categoryKey];
  if (!cat) throw new Error(`دسته‌بندی نامعتبر: ${categoryKey}`);

  const threadId = await getCategoryTopicId(categoryKey);
  if (!threadId) {
    const res = await createTopicAndPinWelcome(categoryKey, groupId);
    return { ...res, healed: true };
  }

  const settings = await getSettingsMap();
  setCalendarJalaliMode(settings.bot_calendar_jalali !== 'false');
  const nowSec = Math.floor(Date.now() / 1000);
  const welcomeHtml = formatRtlHtml(
    `${ico.pin} <b>تاپیک دسته‌بندی: ${cat.name}</b>\n` +
    `${ico.gear} <i>${cat.desc}</i>\n\n` +
    `${ico.bullet} <b>شناسه تاپیک:</b> <code>${ltrToken(threadId)}</code>\n` +
    `${ico.clock} <b>زمان پین مجدد:</b> ${formatDateTimeCompact(nowSec)}`
  );

  try {
    const welcomeMsg = await api.sendMessage({
      chat_id: groupId,
      message_thread_id: threadId,
      text: welcomeHtml,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
    let pinSuccess = false;
    try {
      await api.pinChatMessage({ chat_id: groupId, message_id: welcomeMsg.message_id, disable_notification: true });
      pinSuccess = true;
    } catch {}
    return { threadId, pinnedMsgId: welcomeMsg.message_id, pinSuccess, healed: false };
  } catch (err) {
    if (isTopicDeletedError(err)) {
      const res = await createTopicAndPinWelcome(categoryKey, groupId);
      return { ...res, healed: true, oldThreadId: threadId };
    }
    throw err;
  }
}

export async function repinAllWelcomeMessages(groupId) {
  if (!groupId) {
    const group = await getLinkedGroup();
    if (!group || !group.groupId) throw new Error('سوپرگروه پایش متصل نیست.');
    groupId = group.groupId;
  }
  const results = {};
  for (const key of Object.keys(CATEGORIES)) {
    try {
      results[key] = { ok: true, ...(await repinWelcomeMessage(key, groupId)) };
    } catch (err) {
      results[key] = { ok: false, error: err.message };
    }
    await sleep(200);
  }
  return results;
}

function buildProbeMessageText(cat, threadId) {
  const now = Math.floor(Date.now() / 1000);
  return formatRtlHtml(
    `${ico.refresh} <b>پایش سلامت تاپیک: ${cat.name}</b>\n` +
    `${ico.check} این تاپیک با موفقیت بررسی و تأیید شد.\n` +
    `${ico.bullet} <b>شناسه تاپیک:</b> <code>${ltrToken(threadId)}</code>\n` +
    `${ico.clock} <b>زمان پایش:</b> ${formatDateTimeCompact(now)}`
  );
}

export async function pingCategoryTopic(categoryKey, options = {}) {
  const group = await getLinkedGroup();
  if (!group || !group.groupId) return { ok: false, error: 'سوپرگروه متصل نشده است.' };
  const cat = CATEGORIES[categoryKey];
  if (!cat) return { ok: false, error: `دسته‌بندی نامعتبر: ${categoryKey}` };

  let threadId = await getCategoryTopicId(categoryKey);
  const startTime = Date.now();
  let healed = false;
  let oldThreadId = null;

  if (!threadId) {
    if (options.autoHeal !== false) {
      try {
        threadId = await healCategoryTopic(categoryKey, group.groupId);
        healed = true;
      } catch (err) {
        return { ok: false, error: `خطا در ساخت تاپیک: ${err.message}`, name: cat.name };
      }
    } else {
      return { ok: false, error: 'تاپیک در دیتابیس ثبت نشده است.', name: cat.name };
    }
  }

  try {
    const sent = await api.sendMessage({
      chat_id: group.groupId,
      message_thread_id: threadId,
      text: buildProbeMessageText(cat, threadId),
      parse_mode: 'HTML',
    });
    if (options.deleteProbe && sent?.message_id) {
      await api.deleteMessage({ chat_id: group.groupId, message_id: sent.message_id }).catch(() => {});
    }
    return { ok: true, healed, oldThreadId, threadId, messageId: sent.message_id, latencyMs: Date.now() - startTime, name: cat.name };
  } catch (err) {
    if (isTopicDeletedError(err) && options.autoHeal !== false) {
      try {
        oldThreadId = threadId;
        const newThreadId = await healCategoryTopic(categoryKey, group.groupId);
        const retrySent = await api.sendMessage({
          chat_id: group.groupId,
          message_thread_id: newThreadId,
          text: buildProbeMessageText(cat, newThreadId),
          parse_mode: 'HTML',
        });
        if (options.deleteProbe && retrySent?.message_id) {
          await api.deleteMessage({ chat_id: group.groupId, message_id: retrySent.message_id }).catch(() => {});
        }
        return { ok: true, healed: true, oldThreadId, threadId: newThreadId, messageId: retrySent.message_id, latencyMs: Date.now() - startTime, name: cat.name };
      } catch (healErr) {
        return { ok: false, error: `خطا در بازسازی خودکار تاپیک: ${healErr.message}`, name: cat.name };
      }
    }
    return { ok: false, error: err.message, threadId, latencyMs: Date.now() - startTime, name: cat.name };
  }
}

export async function testAllCategoryTopics(options = {}) {
  const group = await getLinkedGroup();
  if (!group || !group.groupId) return { ok: false, error: 'سوپرگروه متصل نشده است.', results: {} };

  const results = {};
  let allPassed = true;
  let healedCount = 0;
  let failedCount = 0;

  for (const key of Object.keys(CATEGORIES)) {
    const res = await pingCategoryTopic(key, options);
    results[key] = res;
    if (!res.ok) { allPassed = false; failedCount++; }
    if (res.healed) healedCount++;
    await sleep(200);
  }
  return { ok: allPassed, group, results, allPassed, healedCount, failedCount };
}

export async function ensureCategoryTopics(options = {}) {
  const group = await getLinkedGroup();
  if (!group || !group.groupId) throw new Error('سوپرگروه مدیریتی هنوز تنظیم نشده است.');

  const results = {};
  for (const [key, cat] of Object.entries(CATEGORIES)) {
    let threadId = await getCategoryTopicId(key);
    let healed = false;
    let oldThreadId = null;

    if (threadId && (options.forceHeal || options.verifyExisting)) {
      try {
        await api.editForumTopic({
          chat_id: group.groupId,
          message_thread_id: threadId,
          name: cat.name,
        }).catch(async (e) => {
          if (isTopicDeletedError(e)) throw e;
        });
      } catch (err) {
        if (isTopicDeletedError(err)) {
          oldThreadId = threadId;
          threadId = null;
        }
      }
    }

    if (!threadId) {
      try {
        const created = await createTopicAndPinWelcome(key, group.groupId);
        threadId = created.threadId;
        healed = true;
      } catch (topicErr) {
        console.warn(`Failed to create topic for ${key}:`, topicErr.message);
      }
    }

    results[key] = { name: cat.name, threadId: threadId || null, isConfigured: Boolean(threadId), healed, oldThreadId };
    await sleep(200);
  }
  return results;
}

const ACTIVITY_TYPE_FA = {
  backup: 'پشتیبان‌گیری',
  cleanup: 'پاکسازی',
  reset: 'بازنشانی',
  update: 'تنظیمات',
  security: 'امنیت',
  system_error: 'خطای سامانه',
  system: 'سیستم',
};

function normalizeDeliveryMode(raw) {
  const m = String(raw || 'group_prefer').trim().toLowerCase();
  if (m === 'direct_only' || m === 'dm_only') return 'direct_only';
  if (m === 'both') return 'both';
  return 'group_prefer';
}

export async function getLogRenderPrefs() {
  const settings = await getSettingsMap();
  const jalali = settings.bot_calendar_jalali !== 'false';
  setCalendarJalaliMode(jalali);
  setCustomButtonIconsEnabled(settings.custom_button_icons !== 'false');
  const silentCats = new Set(parseJsonArray(settings.silent_log_categories).map((x) => String(x).toLowerCase()));
  return {
    settings,
    jalali,
    customButtonIcons: CUSTOM_BUTTON_ICONS && settings.custom_button_icons !== 'false',
    showNumericId: settings.log_show_numeric_id === 'true',
    inlineButtons: settings.log_inline_buttons !== 'false',
    silentCats,
    deliveryMode: normalizeDeliveryMode(settings.delivery_mode),
    adminChatId: Number(settings.admin_chat_id) || OWNER_ID,
  };
}

const CRITICAL_FALLBACK_CATEGORIES = new Set(['deleted', 'edited', 'notifications', 'backups', 'identity']);

export async function sendToGroupCategory(categoryKey, textHtml, options = {}) {
  const prefs = await getLogRenderPrefs();
  const group = await getLinkedGroup();
  const rtlHtml = textHtml ? formatRtlHtml(textHtml) : '';
  const safeCaption = rtlHtml ? truncateHtmlSafe(rtlHtml, 1024) : undefined;
  const disableNotif = (options.silent === true || prefs.silentCats.has(String(categoryKey).toLowerCase()))
    ? true
    : undefined;

  const sendToTargetChat = async (targetChatId, tid, replyMarkup) => {
    if (options.document) {
      return api.sendDocument({
        chat_id: targetChatId,
        message_thread_id: tid || undefined,
        document: options.document,
        caption: safeCaption,
        parse_mode: 'HTML',
        disable_notification: disableNotif,
        reply_markup: replyMarkup,
      });
    }
    if (options.photo) {
      try {
        return await api.sendPhoto({
          chat_id: targetChatId,
          message_thread_id: tid || undefined,
          photo: options.photo,
          caption: safeCaption,
          parse_mode: 'HTML',
          disable_notification: disableNotif,
          reply_markup: replyMarkup,
        });
      } catch {
        return api.sendMessage({
          chat_id: targetChatId,
          message_thread_id: tid || undefined,
          text: truncateHtmlSafe(rtlHtml, 4096),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          disable_notification: disableNotif,
          reply_markup: replyMarkup,
        });
      }
    }
    if (options.video) {
      return api.sendVideo({
        chat_id: targetChatId,
        message_thread_id: tid || undefined,
        video: options.video,
        caption: safeCaption,
        parse_mode: 'HTML',
        disable_notification: disableNotif,
        reply_markup: replyMarkup,
      });
    }
    if (options.voice) {
      return api.sendVoice({
        chat_id: targetChatId,
        message_thread_id: tid || undefined,
        voice: options.voice,
        caption: safeCaption,
        parse_mode: 'HTML',
        disable_notification: disableNotif,
        reply_markup: replyMarkup,
      });
    }
    if (options.video_note) {
      const vnote = await api.sendVideoNote({
        chat_id: targetChatId,
        message_thread_id: tid || undefined,
        video_note: options.video_note,
        disable_notification: disableNotif,
      });
      if (rtlHtml) {
        await sendSmartMessage(targetChatId, rtlHtml, vnote.message_id, tid, {
          disableNotification: Boolean(disableNotif),
          replyMarkup,
        }).catch(() => {});
      }
      return vnote;
    }
    return api.sendMessage({
      chat_id: targetChatId,
      message_thread_id: tid || undefined,
      text: truncateHtmlSafe(rtlHtml, 4096),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      disable_notification: disableNotif,
      reply_markup: replyMarkup,
    });
  };

  const dmReplyMarkup = options.reply_markup
    || (options.quickActionsChatId && prefs.inlineButtons ? buildDmQuickKeyboard(options.quickActionsChatId) : undefined);

  // 1. Direct-to-Owner-DM mode
  if (prefs.deliveryMode === 'direct_only') {
    if (prefs.adminChatId <= 0) return null;
    return await sendToTargetChat(prefs.adminChatId, undefined, dmReplyMarkup).catch(() => null);
  }

  // 2. No supergroup linked: fallback critical logs & documents to Owner DM so nothing is lost
  if (!group || !group.groupId) {
    if (CRITICAL_FALLBACK_CATEGORIES.has(String(categoryKey)) || options.document || options.photo || options.video || options.voice) {
      if (prefs.adminChatId <= 0) return null;
      return await sendToTargetChat(prefs.adminChatId, undefined, dmReplyMarkup).catch(() => null);
    }
    await insertActivityLog('group_skipped', `ارسال به گروه انجام نشد: سوپرگروه متصل نیست (دسته‌بندی: ${categoryKey})`, {
      categoryKey,
      textSnippet: textHtml ? String(textHtml).replace(/<[^>]+>/g, '').slice(0, 100) : '',
    });
    return null;
  }

  let threadId = (await getCategoryTopicId(categoryKey)) || options.threadId;
  if (!threadId) {
    try {
      threadId = await healCategoryTopic(categoryKey, group.groupId);
    } catch {}
  }

  const effectiveReplyMarkup = options.reply_markup
    || (options.quickActionsChatId && prefs.inlineButtons ? buildGroupQuickKeyboard(options.quickActionsChatId) : undefined);
  const doSend = (tid) => sendToTargetChat(group.groupId, tid, effectiveReplyMarkup);

  let groupSent = null;
  try {
    groupSent = await doSend(threadId);
  } catch (err) {
    if (isTopicDeletedError(err)) {
      try {
        const newThreadId = await healCategoryTopic(categoryKey, group.groupId);
        if (newThreadId) groupSent = await doSend(newThreadId);
      } catch {}
    } else if (err.parameters?.retry_after) {
      await sleep(Math.min(err.parameters.retry_after, 5) * 1000);
      groupSent = await doSend(threadId).catch(() => null);
    }

    if (!groupSent) {
      await insertActivityLog('group_delivery_failed', `شکست ارسال به گروه در دسته‌بندی ${categoryKey}: ${err.message}`, {
        groupId: group.groupId,
        threadId,
        error: err.message,
      });
      const catName = CATEGORIES[categoryKey]?.name || categoryKey;
      const nowSec = Math.floor(Date.now() / 1000);
      if (OWNER_ID > 0) {
        await api.sendMessage({
          chat_id: OWNER_ID,
          text: formatRtlHtml(
            `${ico.alert} <b>هشدار خطای ارسال به سوپرگروه</b>\n\n` +
            `${ico.cross} <b>دسته‌بندی:</b> ${escapeHtml(catName)}\n` +
            `${ico.warning} <b>شرح خطا:</b> ${escapeHtml(err.message)}\n` +
            `${ico.group} <b>شناسه گروه:</b> <code>${ltrToken(group.groupId)}</code> · تاپیک: <code>${ltrToken(threadId || 'نامشخص')}</code>\n` +
            `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(nowSec)}`
          ),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        }).catch(() => {});
      }
      return null;
    }
  }

  // 3. 'both' mode: mirror text & fileId-based cards to Owner DM as well
  if (prefs.deliveryMode === 'both' && !options.document && prefs.adminChatId > 0) {
    await sendToTargetChat(prefs.adminChatId, undefined, dmReplyMarkup).catch(() => {});
  }

  return groupSent;
}

export async function sendMediaToGroupCategory(categoryKey, mediaParams) {
  const prefs = await getLogRenderPrefs();
  const group = await getLinkedGroup();
  const disableNotification = Boolean(mediaParams?.silent) || prefs.silentCats.has(String(categoryKey).toLowerCase());
  const dmMarkup = mediaParams?.replyMarkup
    || (mediaParams?.quickActionsChatId && prefs.inlineButtons
      ? buildDmQuickKeyboard(mediaParams.quickActionsChatId)
      : undefined);

  if (prefs.deliveryMode === 'direct_only' || !group || !group.groupId) {
    if (prefs.adminChatId <= 0) return null;
    return await sendStoredMediaToTarget({
      ...mediaParams,
      chatId: prefs.adminChatId,
      topicThreadId: null,
      disableNotification,
      replyMarkup: dmMarkup,
    }).catch(() => null);
  }

  let threadId = await getCategoryTopicId(categoryKey);
  if (!threadId) {
    try { threadId = await healCategoryTopic(categoryKey, group.groupId); } catch {}
  }

  const replyMarkup = mediaParams?.replyMarkup
    || (mediaParams?.quickActionsChatId && prefs.inlineButtons
      ? buildGroupQuickKeyboard(mediaParams.quickActionsChatId)
      : undefined);

  const payload = {
    ...mediaParams,
    chatId: group.groupId,
    topicThreadId: threadId,
    disableNotification,
    replyMarkup,
  };

  let sent = null;
  try {
    sent = await sendStoredMediaToTarget(payload);
  } catch (err) {
    if (isTopicDeletedError(err)) {
      try {
        const newThreadId = await healCategoryTopic(categoryKey, group.groupId);
        if (newThreadId) {
          sent = await sendStoredMediaToTarget({ ...payload, topicThreadId: newThreadId });
        }
      } catch {}
    }
  }

  if (prefs.deliveryMode === 'both' && prefs.adminChatId > 0) {
    await sendStoredMediaToTarget({
      ...mediaParams,
      chatId: prefs.adminChatId,
      topicThreadId: null,
      disableNotification,
      replyMarkup: dmMarkup,
    }).catch(() => {});
  }

  return sent;
}

export async function recordActivity(type, details, meta = {}) {
  const cleanDetails = String(details || '').replace(/<[^>]+>/g, '');
  await insertActivityLog(type, cleanDetails, meta);
  if (['backup', 'cleanup', 'reset', 'update', 'security', 'system_error'].includes(type)) {
    const prefs = await getLogRenderPrefs();
    const nowSec = Math.floor(Date.now() / 1000);
    const badge = ACTIVITY_TYPE_FA[type] || 'رویداد';
    const logHtml = formatRtlHtml(
      `${ico.activity} <b>رویداد سامانه · ${badge}</b>\n` +
      `${ico.clock} <b>زمان:</b> ${formatDateTimeCompact(nowSec, { jalali: prefs.jalali })}\n\n` +
      `<blockquote expandable>${escapeHtml(cleanDetails)}</blockquote>`
    );

    const category = (type === 'cleanup' || type === 'reset' || type === 'update')
      ? 'maintenance'
      : (type === 'security' || type === 'system_error')
        ? 'notifications'
        : 'activity';

    await sendToGroupCategory(category, logHtml).catch(() => {});
  }
}
