// tgcloud/lib/domain/secretary.js: Out-of-office secretary schedule evaluation (Asia/Tehran).
import { getTehranTime } from '../core/time.js';
import { ico } from '../core/icons.js';

export function getSecretaryScheduleMode(settings) {
  if (['night', 'day', 'all', 'custom'].includes(settings.auto_reply_mode)) {
    return settings.auto_reply_mode;
  }
  if (settings.auto_reply_schedule_enabled === 'false') return 'all';
  if (String(settings.auto_reply_start_hour) === '8' && String(settings.auto_reply_end_hour) === '20') return 'day';
  if (String(settings.auto_reply_start_hour) === '22' && String(settings.auto_reply_end_hour) === '8') return 'night';
  return 'custom';
}

export function isSecretaryScheduleActive(settings, now = new Date()) {
  if (settings.auto_reply_enabled !== 'true') return false;
  if (settings.panic_mode_active === 'true') return false;
  const mode = getSecretaryScheduleMode(settings);
  if (mode === 'all' || settings.auto_reply_schedule_enabled === 'false') return true;

  const { hour } = getTehranTime(now);
  const startH = parseInt(settings.auto_reply_start_hour || '22', 10);
  const endH = parseInt(settings.auto_reply_end_hour || '8', 10);
  if (startH === endH) return startH === 0;
  if (startH > endH) return hour >= startH || hour < endH;
  return hour >= startH && hour < endH;
}

export function getSecretaryStatusSummary(settings) {
  const isEnabled = settings.auto_reply_enabled === 'true';
  const mode = getSecretaryScheduleMode(settings);
  const { timeStr } = getTehranTime();
  const isScheduleActive = isSecretaryScheduleActive(settings);

  let modeTitle = '';
  let shiftShort = '';
  if (mode === 'night') {
    modeTitle = '🌙 شیفت شبانه (22:00 الی 08:00 بامداد)';
    shiftShort = '🌙 شیفت: شبانه (22-08)';
  } else if (mode === 'day') {
    modeTitle = '☀️ شیفت روزانه (08:00 الی 20:00 عصر)';
    shiftShort = '☀️ شیفت: روزانه (08-20)';
  } else if (mode === 'all') {
    modeTitle = '⏰ 24 ساعته (تمامی ساعات شبانه‌روز)';
    shiftShort = '⏰ شیفت: 24 ساعته (دائم)';
  } else {
    const sH = String(settings.auto_reply_start_hour || '0').padStart(2, '0');
    const eH = String(settings.auto_reply_end_hour || '24').padStart(2, '0');
    modeTitle = `🎯 شیفت سفارشی (${sH}:00 الی ${eH}:00)`;
    shiftShort = `🎯 شیفت: سفارشی (${sH}-${eH})`;
  }

  let liveStatus = '';
  if (settings.panic_mode_active === 'true') {
    liveStatus = `${ico.alert} متوقف‌شده (حالت اضطراری فعال است)`;
  } else if (!isEnabled) {
    liveStatus = `${ico.cross} غیرفعال و خاموش`;
  } else if (isScheduleActive) {
    liveStatus = `${ico.check} آنلاین و در حال پاسخگویی (ساعت تهران: ${timeStr})`;
  } else {
    liveStatus = `${ico.hourglass} خارج از بازه شیفت / آماده‌باش (ساعت تهران: ${timeStr})`;
  }

  return {
    isEnabled,
    mode,
    modeTitle,
    shiftShort,
    liveStatus,
    isScheduleActive,
    timeStr,
    cooldownMin: parseInt(settings.auto_reply_cooldown_min || '60', 10),
    text: settings.auto_reply_text || 'سلام! پیام شما دریافت شد. در اسرع وقت پاسخگوی شما خواهم بود.',
  };
}
