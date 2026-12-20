import './register.js';
import { db, applySchema, resetSqlite } from './db.js';
import { resetKvStores } from './kv.js';
import { resetApiMocks } from './api.js';
import { resetFetchMock } from './fetch.js';

if (process.env.OWNER_ID === undefined || process.env.OWNER_ID === '') {
  process.env.OWNER_ID = '100000001';
}

export const OWNER_ID = process.env.OWNER_ID === '0'
  ? 0
  : (Number.isSafeInteger(Number(process.env.OWNER_ID)) && Number(process.env.OWNER_ID) > 0
    ? Number(process.env.OWNER_ID)
    : 100000001);

export async function initTestDatabase({ seedDemo = false, filename = ':memory:' } = {}) {
  resetSqlite(filename);
  resetKvStores();
  resetApiMocks();
  resetFetchMock();

  const schema = await import('../../tgcloud/schema.js');
  applySchema(schema);

  if (seedDemo) {
    await seedDemoData(schema);
  }
  return schema;
}

export async function seedDemoData(schema) {
  const nowSec = Math.floor(Date.now() / 1000);
  const nowDate = new Date(nowSec * 1000);

  // 1. Settings
  const baseSettings = [
    ['default_retention_days', '3'],
    ['anti_wipe_enabled', 'true'],
    ['anti_wipe_count', '5'],
    ['anti_wipe_window_sec', '60'],
    ['anti_wipe_auto_vip', 'true'],
    ['self_destruct_default_sec', '30'],
    ['self_destruct_indicator', 'true'],
    ['auto_reply_enabled', 'true'],
    ['auto_reply_mode', 'night'],
    ['auto_reply_text', 'سلام! پیام شما دریافت شد. در اسرع وقت پاسخگوی شما خواهم بود.'],
    ['auto_reply_cooldown_min', '60'],
    ['auto_reply_schedule_enabled', 'true'],
    ['auto_reply_start_hour', '22'],
    ['auto_reply_end_hour', '8'],
    ['auto_reply_bypass_vip', 'true'],
    ['auto_cleanup_interval_hours', '12'],
    ['auto_backup_days', '7'],
    ['reaction_logger_enabled', 'true'],
    ['auto_vault_all_timed', 'true'],
    ['threat_radar_enabled', 'true'],
    ['panic_mode_active', 'false'],
    ['delivery_mode', 'group_prefer'],
    ['log_group_id', '-1002948571029'],
    ['log_group_title', 'سوپرگروه پایش بیزینس'],
    ['cat_topic_deleted', '101'],
    ['cat_topic_edited', '102'],
    ['cat_topic_backups', '103'],
    ['cat_topic_maintenance', '104'],
    ['cat_topic_notifications', '105'],
    ['cat_topic_activity', '106'],
    ['cat_topic_reports', '107'],
    ['cat_topic_identity', '108'],
    ['primary_connection_id', 'bc_live_primary_01'],
    ['admin_chat_id', String(OWNER_ID)],
    ['default_macros_seeded', 'true'],
  ];
  await db.insert(schema.botSettings).values(
    baseSettings.map(([key, value]) => ({ key, value, updatedAt: nowSec }))
  ).onConflictDoNothing().run();

  // 2. Business connections
  await db.insert(schema.businessConnections).values([
    {
      connectionId: 'bc_live_primary_01',
      userId: OWNER_ID,
      userChatId: OWNER_ID,
      canReply: true,
      isEnabled: true,
      updatedAt: nowDate,
    },
  ]).onConflictDoNothing().run();

  // 3. Customer profiles
  await db.insert(schema.customerProfiles).values([
    {
      chatId: 710248391,
      connectionId: 'bc_live_primary_01',
      firstName: 'آرش',
      lastName: 'رضایی',
      username: 'arash_rezaei',
      isVip: true,
      isIgnored: false,
      mirrorMode: true,
      antiWipeShield: true,
      retentionDays: 0,
      notes: 'مشتری کلیدی سازمانی — ارسال فاکتور ماهانه',
      tags: ['VIP', 'خریدار'],
      pipelineStage: 'active',
      bio: 'مدیر خرید فناوری اطلاعات',
      totalMessages: 4,
      totalEdits: 1,
      totalDeleted: 1,
      totalTimedMedia: 1,
      totalReactions: 2,
      lastIdentityCheck: nowSec - 600,
      firstSeenAt: new Date((nowSec - 14 * 86400) * 1000),
      lastSeenAt: new Date((nowSec - 300) * 1000),
    },
    {
      chatId: 842910442,
      connectionId: 'bc_live_primary_01',
      firstName: 'سارا',
      lastName: 'محمدی',
      username: 'sara_mhd',
      isVip: false,
      isIgnored: false,
      mirrorMode: false,
      antiWipeShield: true,
      retentionDays: null,
      notes: 'پیگیری پیش‌فاکتور سرویس جدید',
      tags: ['پیگیری'],
      pipelineStage: 'pending_payment',
      bio: 'طراح محصول',
      totalMessages: 2,
      totalEdits: 0,
      totalDeleted: 0,
      totalTimedMedia: 1,
      totalReactions: 0,
      lastIdentityCheck: nowSec - 1200,
      firstSeenAt: new Date((nowSec - 5 * 86400) * 1000),
      lastSeenAt: new Date((nowSec - 1800) * 1000),
    },
    {
      chatId: 912004511,
      connectionId: 'bc_live_primary_01',
      firstName: 'نیما',
      lastName: 'کریمی',
      username: 'nima_k',
      isVip: false,
      isIgnored: true,
      mirrorMode: false,
      antiWipeShield: true,
      retentionDays: 7,
      notes: '',
      tags: ['اسپم'],
      pipelineStage: 'closed',
      bio: '',
      totalMessages: 1,
      totalEdits: 0,
      totalDeleted: 0,
      totalTimedMedia: 0,
      totalReactions: 0,
      lastIdentityCheck: nowSec - 3600,
      firstSeenAt: new Date((nowSec - 20 * 86400) * 1000),
      lastSeenAt: new Date((nowSec - 7200) * 1000),
    },
    {
      chatId: 883420119,
      connectionId: 'bc_live_primary_01',
      firstName: 'مهسا',
      lastName: 'نوری',
      username: 'mahsa_isf',
      isVip: true,
      isIgnored: false,
      mirrorMode: false,
      antiWipeShield: true,
      retentionDays: 0,
      notes: 'نماینده فروش اصفهان',
      tags: ['VIP', 'اصفهان'],
      pipelineStage: 'active',
      bio: 'نمایندگی اصفهان',
      totalMessages: 5,
      totalEdits: 1,
      totalDeleted: 1,
      totalTimedMedia: 3,
      totalReactions: 1,
      lastIdentityCheck: nowSec - 900,
      firstSeenAt: new Date((nowSec - 10 * 86400) * 1000),
      lastSeenAt: new Date((nowSec - 600) * 1000),
    },
  ]).onConflictDoNothing().run();

  // 4. Business messages
  await db.insert(schema.businessMessages).values([
    {
      connectionId: 'bc_live_primary_01',
      chatId: 710248391,
      chatType: 'private',
      messageId: 1001,
      fromId: 710248391,
      fromName: 'آرش رضایی',
      text: 'سلام، لطفاً شماره کارت و فاکتور پروژه را ارسال کنید.',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 3600,
      createdAt: new Date((nowSec - 3600) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 710248391,
      chatType: 'private',
      messageId: 1002,
      fromId: OWNER_ID,
      fromName: 'مالک بیزینس',
      text: 'سلام آرش جان، همین الان فاکتور را ارسال می‌کنم.',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: false,
      editCount: 1,
      date: nowSec - 3200,
      createdAt: new Date((nowSec - 3200) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 710248391,
      chatType: 'private',
      messageId: 1003,
      fromId: 710248391,
      fromName: 'آرش رضایی',
      text: 'این پیام محرمانه بعداً حذف شد.',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: true,
      deletedAt: new Date((nowSec - 1800) * 1000),
      editCount: 0,
      date: nowSec - 2400,
      createdAt: new Date((nowSec - 2400) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 710248391,
      chatType: 'private',
      messageId: 1004,
      fromId: 710248391,
      fromName: 'آرش رضایی',
      caption: 'رسید واریزی زماندار',
      mediaType: 'photo',
      fileId: 'AgACAgQAAxkBAAIB_photo_1004',
      fileUniqueId: 'AQAD_photo_1004',
      backupFileId: 'AgACAgQAAxkBAAIB_backup_1004',
      backupMsgId: 501,
      fileName: 'receipt_1004.jpg',
      mimeType: 'image/jpeg',
      fileSize: 184320,
      isProtectedOrTimed: true,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 900,
      createdAt: new Date((nowSec - 900) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 842910442,
      chatType: 'private',
      messageId: 2001,
      fromId: 842910442,
      fromName: 'سارا محمدی',
      text: 'قیمت پلن سازمانی و زمان تحویل چقدر است؟',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 2100,
      createdAt: new Date((nowSec - 2100) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 842910442,
      chatType: 'private',
      messageId: 2002,
      fromId: 842910442,
      fromName: 'سارا محمدی',
      caption: 'ویس زماندار توضیحات طراحی',
      mediaType: 'voice',
      fileId: 'AwACAgQAAxkBAAIB_voice_2002',
      fileUniqueId: 'AQAD_voice_2002',
      backupFileId: 'AwACAgQAAxkBAAIB_backup_2002',
      backupMsgId: 502,
      fileName: 'brief_2002.ogg',
      mimeType: 'audio/ogg',
      fileSize: 92160,
      isProtectedOrTimed: true,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 1500,
      createdAt: new Date((nowSec - 1500) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 912004511,
      chatType: 'private',
      messageId: 3001,
      fromId: 912004511,
      fromName: 'نیما کریمی',
      text: 'پیشنهاد تبلیغاتی تکراری',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 7200,
      createdAt: new Date((nowSec - 7200) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119,
      chatType: 'private',
      messageId: 4001,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      text: 'سفارش شعبه اصفهان آماده ارسال است.',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: false,
      editCount: 1,
      date: nowSec - 1700,
      createdAt: new Date((nowSec - 1700) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119,
      chatType: 'private',
      messageId: 4002,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      text: 'آدرس تحویل اصفهان حذف شد.',
      mediaType: 'text',
      isProtectedOrTimed: false,
      isDeleted: true,
      deletedAt: new Date((nowSec - 1300) * 1000),
      editCount: 0,
      date: nowSec - 1600,
      createdAt: new Date((nowSec - 1600) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119,
      chatType: 'private',
      messageId: 4003,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      caption: 'تصویر قرارداد شعبه اصفهان',
      mediaType: 'photo',
      fileId: 'AgACAgQAAxkBAAIB_photo_4003',
      fileUniqueId: 'AQAD_photo_4003',
      backupFileId: 'AgACAgQAAxkBAAIB_backup_4003',
      backupMsgId: 503,
      fileName: 'contract_isf.jpg',
      mimeType: 'image/jpeg',
      fileSize: 215040,
      isProtectedOrTimed: true,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 1200,
      createdAt: new Date((nowSec - 1200) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119,
      chatType: 'private',
      messageId: 4004,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      caption: 'ویدیوی زماندار تاییدیه انبار',
      mediaType: 'video',
      fileId: 'BAACAgQAAxkBAAIB_video_4004',
      fileUniqueId: 'AQAD_video_4004',
      backupFileId: 'BAACAgQAAxkBAAIB_backup_4004',
      backupMsgId: 504,
      fileName: 'warehouse_4004.mp4',
      mimeType: 'video/mp4',
      fileSize: 1048576,
      isProtectedOrTimed: true,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 800,
      createdAt: new Date((nowSec - 800) * 1000),
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119,
      chatType: 'private',
      messageId: 4005,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      caption: 'فایل پی‌دی‌اف محرمانه انبار',
      mediaType: 'document',
      fileId: 'BQACAgQAAxkBAAIB_doc_4005',
      fileUniqueId: 'AQAD_doc_4005',
      backupFileId: 'BQACAgQAAxkBAAIB_backup_4005',
      backupMsgId: 505,
      fileName: 'spec_4005.pdf',
      mimeType: 'application/pdf',
      fileSize: 327680,
      isProtectedOrTimed: true,
      isDeleted: false,
      editCount: 0,
      date: nowSec - 700,
      createdAt: new Date((nowSec - 700) * 1000),
    },
  ]).onConflictDoNothing().run();

  // 5. Message edits
  await db.insert(schema.messageEdits).values([
    {
      chatId: 710248391,
      messageId: 1002,
      userId: OWNER_ID,
      oldText: 'سلام آرش، فاکتور تا فردا ارسال می‌شود.',
      newText: 'سلام آرش جان، همین الان فاکتور را ارسال می‌کنم.',
      mediaType: 'text',
      mediaChanged: false,
      editDate: nowSec - 3100,
      createdAt: new Date((nowSec - 3100) * 1000),
    },
    {
      chatId: 883420119,
      messageId: 4001,
      userId: 883420119,
      oldText: 'سفارش اصفهان فردا آماده است.',
      newText: 'سفارش شعبه اصفهان آماده ارسال است.',
      mediaType: 'text',
      mediaChanged: false,
      editDate: nowSec - 1650,
      createdAt: new Date((nowSec - 1650) * 1000),
    },
  ]).run();

  // 6. Identity history
  await db.insert(schema.identityHistory).values([
    {
      chatId: 710248391,
      field: 'username',
      changeType: 'edit',
      oldValue: '@arash_old',
      newValue: '@arash_rezaei',
      date: nowSec - 86400 * 2,
      createdAt: new Date((nowSec - 86400 * 2) * 1000),
    },
    {
      chatId: 842910442,
      field: 'contact',
      changeType: 'new',
      oldValue: null,
      newValue: 'سارا محمدی (@sara_mhd)',
      date: nowSec - 86400 * 5,
      createdAt: new Date((nowSec - 86400 * 5) * 1000),
    },
  ]).run();

  // 7. Macros
  await db.insert(schema.savedMacros).values([
    { trigger: '!کارت', title: 'شماره کارت بانکی', content: 'شماره کارت جهت واریز: 0000-0000-0000-0000', mediaType: 'text', isEnabled: true, usageCount: 14 },
    { trigger: '!سلام', title: 'احوال‌پرسی رسمی', content: 'سلام وقت شما بخیر! چطور می‌تونم کمکتون کنم؟', mediaType: 'text', isEnabled: true, usageCount: 31 },
    { trigger: '!شبا', title: 'شماره شبا', content: 'IR000000000000000000000000', mediaType: 'text', isEnabled: false, usageCount: 5 },
  ]).onConflictDoNothing().run();

  // 8. FAQ rules
  await db.insert(schema.faqRules).values([
    { keyword: 'قیمت', replyText: 'تعرفه سرویس‌ها بسته به نیاز شما از ۵ میلیون تومان شروع می‌شود.', mode: 'ask', isEnabled: true, usageCount: 9 },
    { keyword: 'آدرس', replyText: 'نشانی نمونه: خیابان نمونه، پلاک ۱ — این پاسخ را از پنل وب ویرایش کنید.', mode: 'auto', isEnabled: true, usageCount: 4 },
    { keyword: 'پشتیبانی', replyText: 'پشتیبانی فنی همه‌روزه از ساعت ۹ تا ۲۱ در دسترس است.', mode: 'ask', isEnabled: true, usageCount: 6 },
  ]).onConflictDoNothing().run();

  // 9. Watchlist
  await db.insert(schema.keywordWatchlist).values([
    { keyword: 'واریز' },
    { keyword: 'فوری' },
    { keyword: 'شکایت' },
  ]).onConflictDoNothing().run();

  // 10. Reminders
  await db.insert(schema.customerReminders).values([
    {
      chatId: 710248391,
      creatorId: OWNER_ID,
      remindAt: nowSec + 7200,
      text: 'ارسال قرارداد نهایی به آرش',
      status: 'pending',
      createdAt: nowDate,
    },
  ]).run();

  // 11. Daily stats (last 7 Tehran days)
  const dayMs = 86400 * 1000;
  const statsRows = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * dayMs);
    const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(d);
    statsRows.push({
      date: key,
      messages: 10 + (6 - i) * 3,
      edits: 1 + (i % 3),
      deleted: i % 2,
      vaulted: i === 0 ? 2 : 1,
      newCustomers: i % 3 === 0 ? 1 : 0,
      bytes: 45000 * (i + 1),
      updatedAt: nowDate,
    });
  }
  await db.insert(schema.dailyStats).values(statsRows).onConflictDoNothing().run();

  // 12. Activity logs
  await db.insert(schema.activityLogs).values([
    { type: 'system', details: 'راه‌اندازی اولیه سامانه پایش بیزینس (SQLite محلی)', meta: { env: 'local' }, createdAt: nowDate },
    { type: 'security', details: 'سپر ضدحذف رگباری آماده پایش است', meta: { count: 5, windowSec: 60 }, createdAt: nowDate },
  ]).run();
}
