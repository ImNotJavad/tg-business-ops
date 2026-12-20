// tgcloud/lib/core/config.js: Single source of truth for static constants & defaults.
//
// DEPLOYMENT NOTE:
// - `.env` configures local development and tests (`server.js` / `npm test`) via `dev/sdk-shim/register.js`.
// - `tgcloud` CLI has no environment-variable or secret-management command, and TGCloud V8 isolates
//   upload ONLY the `tgcloud/` directory with NO `.env` file.
// - Before running `tgcloud push` for production, set your real `OWNER_ID` (your Telegram numeric user ID)
//   and `WEB_URL` (and optionally `CUSTOM_BUTTON_ICONS`) directly in this file.
// - Committed defaults stay fail-closed (`OWNER_ID = 0`, placeholder `WEB_URL`) so no personal IDs or URLs leak.

const rawOwnerId = Number(globalThis?.process?.env?.OWNER_ID);
export const OWNER_ID = (Number.isSafeInteger(rawOwnerId) && rawOwnerId > 0) ? rawOwnerId : 0;

const rawWebUrl = String(globalThis?.process?.env?.WEB_URL || '').trim();
export const WEB_URL = rawWebUrl || 'https://your-mini-app.example.com/';

const rawCustomIcons = globalThis?.process?.env?.CUSTOM_BUTTON_ICONS;
export const CUSTOM_BUTTON_ICONS = String(rawCustomIcons ?? 'true').trim().toLowerCase() !== 'false';

export const MAX_FILE_DOWNLOAD_BYTES = 20 * 1024 * 1024; // 20 MB Telegram Bot API limit

export const DEFAULT_SETTINGS = {
  default_retention_days: '3',
  anti_wipe_enabled: 'true',
  anti_wipe_count: '5',
  anti_wipe_window_sec: '60',
  anti_wipe_auto_vip: 'true',
  self_destruct_default_sec: '30',
  self_destruct_indicator: 'true',
  auto_reply_enabled: 'false',
  auto_reply_mode: 'night',
  auto_reply_text: 'سلام! پیام شما دریافت شد. در اسرع وقت پاسخگوی شما خواهم بود.',
  auto_reply_cooldown_min: '60',
  auto_reply_schedule_enabled: 'true',
  auto_reply_start_hour: '22',
  auto_reply_end_hour: '8',
  auto_reply_bypass_vip: 'true',
  auto_cleanup_interval_hours: '12',
  auto_backup_days: '7',
  reaction_logger_enabled: 'true',
  offsite_mirror_enabled: 'false',
  offsite_bot_token: '',
  offsite_chat_id: '',
  offsite_webhook_url: '',
  delivery_mode: 'group_prefer',
  log_group_id: '',
  log_group_title: '',
  cat_topic_deleted: '',
  cat_topic_edited: '',
  cat_topic_backups: '',
  cat_topic_maintenance: '',
  cat_topic_notifications: '',
  cat_topic_activity: '',
  cat_topic_reports: '',
  cat_topic_identity: '',
  auto_vault_all_timed: 'true',
  threat_radar_enabled: 'true',
  panic_mode_active: 'false',
  primary_connection_id: '',
  bot_calendar_jalali: 'true',
  log_show_numeric_id: 'false',
  log_inline_buttons: 'true',
  log_owner_self_edits: 'false',
  custom_button_icons: 'true',
  silent_log_categories: '["activity"]',
};

// Keys that contain credentials or exfiltration sinks: owner-exclusive for reads and mutations.
export const OWNER_SECRET_SETTING_KEYS = new Set([
  'offsite_bot_token',
  'offsite_webhook_url',
  'offsite_chat_id',
  'offsite_mirror_enabled',
]);

export const SECRET_MASK = '••••••••';
