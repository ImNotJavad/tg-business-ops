import { table, integer, text, boolean, json, index, uniqueIndex, sql } from 'sdk/db';

// Business account connections
export const businessConnections = table('business_connections', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  connectionId: text('connection_id').notNull().unique(),
  userId:       integer('user_id').notNull(),
  userChatId:   integer('user_chat_id').notNull(),
  canReply:     boolean('can_reply').default(false),
  isEnabled:    boolean('is_enabled').default(true),
  updatedAt:    integer('updated_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  enabledIdx: index('idx_biz_conn_enabled').on(t.isEnabled),
}));

// Stored business messages (retained based on dynamic retentionDays, exempt for VIPs)
export const businessMessages = table('business_messages', {
  id:                 integer('id').primaryKey({ autoIncrement: true }),
  connectionId:       text('connection_id'),
  chatId:             integer('chat_id').notNull(),
  chatType:           text('chat_type').default('private'),
  chatTitle:          text('chat_title').deprecated('unused redundant html chat title; derived from customer_profiles'),
  messageId:          integer('message_id').notNull(),
  fromId:             integer('from_id'),
  fromName:           text('from_name'),
  text:               text('text'),
  caption:            text('caption'),
  mediaType:          text('media_type').default('text'),
  fileId:             text('file_id'),
  fileUniqueId:       text('file_unique_id'),
  backupFileId:       text('backup_file_id'),
  backupMsgId:        integer('backup_msg_id'),
  fileName:           text('file_name'),
  mimeType:           text('mime_type'),
  fileSize:           integer('file_size'),
  isProtectedOrTimed: boolean('is_protected_or_timed').default(false),
  isDeleted:          boolean('is_deleted').default(false),
  deletedAt:          integer('deleted_at', { mode: 'timestamp' }),
  editCount:          integer('edit_count').default(0),
  reactions:          json('reactions'),
  extraMeta:          json('extra_meta'),
  date:               integer('date').notNull(), // Unix timestamp from Telegram
  rawJson:            json('raw_json').deprecated('unused raw telegram json payload causing heavy db bloat'),
  createdAt:          integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  chatMsgIdx:     index('idx_biz_msg_chat_msg').on(t.chatId, t.messageId).deprecated('duplicate of uq_biz_msg_chat_msg'),
  chatMsgUnique:  uniqueIndex('uq_biz_msg_chat_msg').on(t.chatId, t.messageId),
  dateIdx:        index('idx_biz_msg_date').on(t.date).deprecated('replaced by idx_biz_msg_date_id'),
  dateIdIdx:      index('idx_biz_msg_date_id').on(t.date, t.id),
  chatDateIdx:    index('idx_biz_msg_chat_date').on(t.chatId, t.date, t.id),
  fromIdx:        index('idx_biz_msg_from').on(t.fromId).deprecated('unused index; from_id is never filtered in queries'),
  delIdx:         index('idx_biz_msg_deleted').on(t.isDeleted).deprecated('replaced by partial idx_biz_msg_deleted_date'),
  chatDelIdx:     index('idx_biz_msg_chat_del').on(t.chatId, t.isDeleted).deprecated('replaced by idx_biz_msg_chat_date and partial deleted index'),
  deletedDateIdx: index('idx_biz_msg_deleted_date').on(t.date, t.id).where(sql`is_deleted = 1`),
  editedDateIdx:  index('idx_biz_msg_edited_date').on(t.date, t.id).where(sql`edit_count > 0`),
  timedDateIdx:   index('idx_biz_msg_timed_date').on(t.date, t.id).where(sql`is_protected_or_timed = 1`),
  vaultChatIdx:   index('idx_biz_msg_vault_chat').on(t.chatId, t.id).where(sql`is_protected_or_timed = 1 OR backup_file_id IS NOT NULL`),
  mediaStatsIdx:  index('idx_biz_msg_media_stats').on(t.mediaType, t.fileSize, t.backupFileId).where(sql`media_type IS NOT NULL AND media_type != 'text'`),
}));

// History of edits
export const messageEdits = table('message_edits', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  chatId:       integer('chat_id').notNull(),
  messageId:    integer('message_id').notNull(),
  userId:       integer('user_id'),
  oldText:      text('old_text'),
  newText:      text('new_text'),
  oldCaption:   text('old_caption'),
  newCaption:   text('new_caption'),
  oldFileId:    text('old_file_id'),
  newFileId:    text('new_file_id'),
  mediaType:    text('media_type'),
  oldMedia:     json('old_media').deprecated('redundant json snapshot duplicating scalar columns'),
  newMedia:     json('new_media').deprecated('redundant json snapshot duplicating scalar columns'),
  mediaChanged: boolean('media_changed').default(false),
  editDate:     integer('edit_date').notNull(),
  createdAt:    integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  chatMsgIdx:  index('idx_biz_edits_chat_msg').on(t.chatId, t.messageId),
  chatDateIdx: index('idx_biz_edits_chat_date').on(t.chatId, t.editDate),
  dateIdx:     index('idx_biz_edits_date').on(t.editDate),
}));

// Customer profiles (canonical CRM state; identity history lives in identity_history table)
export const customerProfiles = table('customer_profiles', {
  chatId:                 integer('chat_id').primaryKey(),
  connectionId:           text('connection_id'),
  firstName:              text('first_name'),
  lastName:               text('last_name'),
  username:               text('username'),
  topicThreadId:          integer('topic_thread_id').deprecated('legacy per-user topic removed'),
  pinnedCardMessageId:    integer('pinned_card_message_id').deprecated('legacy pinned card removed'),
  isVip:                  boolean('is_vip').default(false),
  isIgnored:              boolean('is_ignored').default(false),
  mirrorMode:             boolean('mirror_mode').default(false),
  retentionDays:          integer('retention_days'), // null = default, 0 = keep forever, >0 = specific days
  notes:                  text('notes'),
  tags:                   json('tags'),
  pipelineStage:          text('pipeline_stage'), // 'new' | 'active' | 'pending_payment' | 'followup' | 'closed'
  aiSummary:              text('ai_summary').deprecated('unused column'),
  totalMessages:          integer('total_messages').default(0),
  totalEdits:             integer('total_edits').default(0),
  totalDeleted:           integer('total_deleted').default(0),
  totalTimedMedia:        integer('total_timed_media').default(0),
  totalReactions:         integer('total_reactions').default(0),
  recentDeleteTimestamps: json('recent_delete_timestamps'), // array of unix timestamps for sliding window anti-wipe
  lastAutoReplyAt:        integer('last_auto_reply_at'),
  nameHistory:            json('name_history').deprecated('replaced by identity_history table'),
  bio:                    text('bio'),
  photoFileId:            text('photo_file_id'),
  photoUniqueId:          text('photo_unique_id'),
  antiWipeShield:         boolean('anti_wipe_shield').default(true),
  identityHistory:        json('identity_history'), // legacy fallback only; new writes go to identity_history table
  lastIdentityCheck:      integer('last_identity_check'),
  firstSeenAt:            integer('first_seen_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
  lastSeenAt:             integer('last_seen_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  topicIdx:     index('idx_cust_topic').on(t.topicThreadId).deprecated('legacy per-user topic index removed'),
  vipIdx:       index('idx_cust_vip').on(t.isVip),
  ignoredIdx:   index('idx_cust_ignored').on(t.isIgnored),
  stageIdx:     index('idx_cust_stage').on(t.pipelineStage),
  msgsIdx:      index('idx_cust_msgs').on(t.totalMessages),
  delIdx:       index('idx_cust_del').on(t.totalDeleted),
  firstSeenIdx: index('idx_cust_first_seen').on(t.firstSeenAt),
  seenIdx:      index('idx_cust_seen').on(t.lastSeenAt),
}));

// Profile & Identity History Radar (Track changes to name, username, bio, avatars)
export const identityHistory = table('identity_history', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  chatId:       integer('chat_id').notNull(),
  field:        text('field').notNull(), // 'name' | 'username' | 'bio' | 'photo'
  changeType:   text('change_type').notNull(), // 'new' | 'edit' | 'delete'
  oldValue:     text('old_value'),
  newValue:     text('new_value'),
  fileId:       text('file_id'),
  date:         integer('date').notNull(),
  createdAt:    integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  chatFieldIdx: index('idx_ident_chat_field').on(t.chatId, t.field),
  chatDateIdx:  index('idx_ident_chat_date').on(t.chatId, t.date, t.id),
  dateIdx:      index('idx_ident_date').on(t.date),
}));

// Saved text expansion macros (e.g. '!کارت', '!شبا', '!آدرس')
export const savedMacros = table('saved_macros', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  trigger:      text('trigger').notNull().unique(),
  title:        text('title').notNull(),
  content:      text('content').notNull(),
  mediaType:    text('media_type').default('text'),
  fileId:       text('file_id'),
  fileUniqueId: text('file_unique_id'),
  isEnabled:    boolean('is_enabled').default(true),
  usageCount:   integer('usage_count').default(0), // times actually sent/expanded
  createdAt:    integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  enabledIdx: index('idx_macros_enabled').on(t.isEnabled),
}));

// FAQ Rules for auto-replies or 1-click approvals
export const faqRules = table('faq_rules', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  keyword:      text('keyword').notNull().unique(),
  replyText:    text('reply_text').notNull(),
  mediaType:    text('media_type').default('text'),
  fileId:       text('file_id'),
  fileUniqueId: text('file_unique_id'),
  mode:         text('mode').default('ask'), // 'ask' or 'auto'
  isEnabled:    boolean('is_enabled').default(true),
  usageCount:   integer('usage_count').default(0), // times actually sent
  createdAt:    integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  enabledIdx: index('idx_faq_enabled').on(t.isEnabled),
}));

// Scheduled deletions for self-destructing messages longer than immediate timeout
export const scheduledDeletions = table('scheduled_deletions', {
  id:           integer('id').primaryKey({ autoIncrement: true }),
  connectionId: text('connection_id'),
  chatId:       integer('chat_id').notNull(),
  messageId:    integer('message_id').notNull(),
  deleteAt:     integer('delete_at').notNull(), // unix timestamp in seconds
  status:       text('status').default('pending'), // 'pending' | 'done' | 'failed'
  createdAt:    integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  dueIdx:  index('idx_sched_del_due').on(t.status, t.deleteAt),
  chatIdx: index('idx_sched_del_chat').on(t.chatId),
}));

// Daily activity rollup for real dashboard trends (Tehran calendar days).
export const dailyStats = table('daily_stats', {
  date:        text('date').primaryKey(),   // 'YYYY-MM-DD' in Asia/Tehran
  messages:    integer('messages').default(0),
  edits:       integer('edits').default(0),
  deleted:     integer('deleted').default(0),
  vaulted:     integer('vaulted').default(0),
  newCustomers: integer('new_customers').default(0), // first-contact day count
  bytes:       integer('bytes').default(0), // bytes of media stored that day
  updatedAt:   integer('updated_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

// Keyword Watchlist Radar
export const keywordWatchlist = table('keyword_watchlist', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  keyword:   text('keyword').notNull().unique(),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

// Secondary owners (assistant accounts) with scoped access to the web console.
// role: 'viewer' (read-only) | 'operator' (CRM edits + sends) | 'admin' (everything except destructive resets & admin management)
export const secondaryAdmins = table('secondary_admins', {
  id:         integer('id').primaryKey({ autoIncrement: true }),
  userId:     integer('user_id').notNull().unique(),
  firstName:  text('first_name'),
  username:   text('username'),
  role:       text('role').default('viewer'),
  isEnabled:  boolean('is_enabled').default(true),
  createdAt:  integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

// Key-value settings with dynamic thresholds, timers, and toggles
export const botSettings = table('bot_settings', {
  key:       text('key').primaryKey(),
  value:     text('value').notNull(),
  updatedAt: integer('updated_at'),
});

// System Activity & Operation Logs
export const activityLogs = table('activity_logs', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  type:      text('type').notNull(), // 'backup' | 'cleanup' | 'reset' | 'update' | 'user_action' | 'security' | 'system'
  details:   text('details').notNull(),
  meta:      json('meta'),
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  typeIdx:   index('idx_act_type').on(t.type),
  typeIdIdx: index('idx_act_type_id').on(t.type, t.id),
  timeIdx:   index('idx_act_time').on(t.createdAt),
}));

// CRM Follow-up Reminders & Snooze
export const customerReminders = table('customer_reminders', {
  id:        integer('id').primaryKey({ autoIncrement: true }),
  chatId:    integer('chat_id').notNull(),
  creatorId: integer('creator_id').notNull(),
  remindAt:  integer('remind_at').notNull(), // unix timestamp in seconds
  text:      text('text').notNull(),
  status:    text('status').default('pending'), // 'pending' | 'fired' | 'dismissed' | 'snoozed'
  createdAt: integer('created_at', { mode: 'timestamp' }).default(sql`(unixepoch())`),
}, (t) => ({
  dueIdx:        index('idx_remind_due').on(t.status, t.remindAt),
  chatIdx:       index('idx_remind_chat').on(t.chatId).deprecated('replaced by idx_remind_chat_remind'),
  chatRemindIdx: index('idx_remind_chat_remind').on(t.chatId, t.remindAt),
}));

// Transient anti-spam sliding window state (kept separate from bot_settings & customer_profiles)
export const spamRadarState = table('spam_radar_state', {
  chatId:      integer('chat_id').primaryKey(),
  hits:        json('hits'),
  lastAlertAt: integer('last_alert_at').default(0),
  updatedAt:   integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  updatedIdx: index('idx_spam_radar_updated').on(t.updatedAt),
}));
