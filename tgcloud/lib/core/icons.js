// tgcloud/lib/core/icons.js: White Premium Custom Emojis (https://t.me/addemoji/White_icons)
import { CUSTOM_BUTTON_ICONS } from './config.js';

export const WHITE_ICONS_PACK = 'White_icons';

let _customIconsSetting = true;

export function setCustomButtonIconsEnabled(enabled) {
  _customIconsSetting = enabled !== false;
}

export function isCustomButtonIconsEnabled() {
  return CUSTOM_BUTTON_ICONS && _customIconsSetting;
}

export const EMOJI_MAP = {
  check: { id: '5012725956876437601', fallback: '✅' },
  cross: { id: '5012550421563050259', fallback: '🚫' },
  del: { id: '5012550421563050259', fallback: '🚫' },
  delete: { id: '5012550421563050259', fallback: '🚫' },
  clean: { id: '5012550421563050259', fallback: '🚫' },
  edit: { id: '5012679042948663441', fallback: '✏️' },
  alert: { id: '5019501744527248292', fallback: '⚠️' },
  warning: { id: '5013041825951255015', fallback: '❗️' },
  timed: { id: '5019797590464530185', fallback: '🔥' },
  flame: { id: '5019797590464530185', fallback: '🔥' },
  shield: { id: '5012970323335710737', fallback: '🛡' },
  guard: { id: '5012970323335710737', fallback: '🛡' },
  vip: { id: '5019280472107124507', fallback: '🌟' },
  star: { id: '5019280472107124507', fallback: '🌟' },
  diamond: { id: '5019677803826645060', fallback: '💎' },
  timer: { id: '5014985818343736980', fallback: '⏰' },
  clock: { id: '5014985818343736980', fallback: '⏰' },
  hourglass: { id: '5019700648757692587', fallback: '⏳' },
  date: { id: '5012766759065750463', fallback: '📅' },
  plus: { id: '5012806715146504730', fallback: '➕' },
  minus: { id: '5012534646148171598', fallback: '➖' },

  user: { id: '5015028832441207378', fallback: '👤' },
  profile: { id: '5012643364655335513', fallback: '🪪' },
  chat: { id: '5015240604393670671', fallback: '💬' },
  mute: { id: '5012550421563050259', fallback: '🚫' },

  voice: { id: '5019810694409751646', fallback: '📞' },
  photo: { id: '5012743497522874178', fallback: '🖼' },
  video: { id: '5014762411324868705', fallback: '⭕️' },
  circle: { id: '5014762411324868705', fallback: '⭕️' },
  video_note: { id: '5014762411324868705', fallback: '⭕️' },
  view_once: { id: '5019428171737468810', fallback: '👁' },

  settings: { id: '5012993494684272945', fallback: '⚙️' },
  gear: { id: '5012993494684272945', fallback: '⚙️' },
  maint: { id: '5012993494684272945', fallback: '⚙️' },
  search: { id: '5012603030617458865', fallback: '🔍' },
  stats: { id: '5012968429255133222', fallback: '📈' },
  folder: { id: '5019768431931557843', fallback: '📑' },
  archive: { id: '5019768431931557843', fallback: '📑' },
  backup: { id: '5019768431931557843', fallback: '📑' },
  doc: { id: '5012583200753453367', fallback: '📃' },
  document: { id: '5012583200753453367', fallback: '📃' },
  file: { id: '5012583200753453367', fallback: '📃' },
  link: { id: '5012531601016358966', fallback: '🔗' },
  clip: { id: '5012953650272667655', fallback: '📎' },
  copy: { id: '5015240870681643147', fallback: '📋' },
  activity: { id: '5015240870681643147', fallback: '📋' },
  logs: { id: '5015240870681643147', fallback: '📋' },
  refresh: { id: '5014912992878266158', fallback: '🔄' },
  sync: { id: '5014912992878266158', fallback: '🔄' },
  pin: { id: '5017083519025809373', fallback: '📍' },
  card: { id: '5012871929929926966', fallback: '💳' },
  tag: { id: '5012871929929926966', fallback: '🏷️' },
  sparkle: { id: '5019677803826645060', fallback: '💎' },
  send: { id: '5017533975195814621', fallback: '📤' },
  inbox: { id: '5019349947498104896', fallback: '📥' },
  notif: { id: '5015094627045214131', fallback: '📲' },
  moon: { id: '5012673996362090796', fallback: '🌙' },
  sun: { id: '5012805388001609724', fallback: '☀️' },
  help: { id: '5014824224494194426', fallback: '❓' },
  bullet: { id: '5013058945690896717', fallback: '◼️' },
  db: { id: '5019712064780765084', fallback: '📄' },
  group: { id: '5015258875184549214', fallback: '🏡' },
  note: { id: '5012724402098280699', fallback: '📝' },
  prev: { id: '5012629530565675554', fallback: '◀️' },
  next: { id: '5015293651534744087', fallback: '▶️' },
  back: { id: '5012604774374181195', fallback: '↩️' },
  boost: { id: '5019677803826645060', fallback: '🚀' },
  rocket: { id: '5019677803826645060', fallback: '🚀' },
  heal: { id: '5012725956876437601', fallback: '🩹' },
  disconnect: { id: '5012550421563050259', fallback: '🔌' },
  menu: { id: '5012871929929926966', fallback: '🎛️' },
  pad: { id: '5012871929929926966', fallback: '🎛️' },
  filter: { id: '5012603030617458865', fallback: '🔍' },
  chart: { id: '5012968429255133222', fallback: '📈' },
};

function getIcoTag(name) {
  const item = EMOJI_MAP[name];
  return item ? item.fallback : '◻️';
}

export const ico = new Proxy(getIcoTag, {
  get(target, prop) {
    if (typeof prop !== 'string') return target[prop];
    if (prop in target) return target[prop];
    return getIcoTag(prop);
  },
});

for (const key of Object.keys(EMOJI_MAP)) {
  ico[key] = getIcoTag(key);
}

const BULLET_REGEX = /^[\s\u200c\uFE0F▫▪◽◾◻◼️↩️]+/;

export function safeTruncate(str, maxChars = 14) {
  if (!str) return '';
  const clean = String(str).toWellFormed ? String(str).toWellFormed() : String(str);
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  const sliced = chars.slice(0, maxChars - 1).join('') + '…';
  return sliced.toWellFormed ? sliced.toWellFormed() : sliced;
}

export function cleanButtonText(text) {
  const str = String(text || '').replace(BULLET_REGEX, '').trim();
  return str.toWellFormed ? str.toWellFormed() : str;
}

export function inferIconKey(text) {
  if (!text) return 'bullet';
  const t = cleanButtonText(text);
  if (t.includes('بازگشت') || t.includes('انصراف') || t.includes('منوی اصلی') || t.includes('راهنمای اصلی')) return 'back';
  if (t.includes('بعدی')) return 'next';
  if (t.includes('قبلی')) return 'prev';
  if (t.includes('مخاطب') || t.includes('کاربر') || t.includes('پرونده')) return 'user';
  if (t.includes('هویت')) return 'profile';
  if (t.includes('برچسب') || t.includes('تگ')) return 'tag';
  if (t.includes('رفتار')) return 'stats';
  if (t.includes('ویپ') || t.toLowerCase().includes('vip')) return 'vip';
  if (t.includes('نادیده') || t.includes('سایلنت')) return 'mute';
  if (t.includes('یادداشت')) return 'note';
  if (t.includes('دیتابیس')) return 'db';
  if (t.includes('پشتیبان')) return 'backup';
  if (t.includes('فایل') || t.includes('خروجی')) return 'file';
  if (t.includes('پاکسازی') || t.includes('حذف')) return 'del';
  if (t.includes('گالری')) return 'flame';
  if (t.includes('بوست')) return 'rocket';
  if (t.includes('تست') || t.includes('سلامت') || t.includes('ترمیم') || t.includes('بازسازی')) return 'heal';
  if (t.includes('اسکن')) return 'refresh';
  if (t.includes('ریست') || t.includes('قطع')) return 'disconnect';
  if (t.includes('بروز') || t.includes('تازه') || t.includes('نسخه')) return 'refresh';
  if (t.includes('آمار') || t.includes('وضعیت')) return 'stats';
  if (t.includes('لاگ') || t.includes('گزارش') || t.includes('فعالیت')) return 'activity';
  if (t.includes('نگهداری') || t.includes('تنظیمات')) return 'settings';
  if (t.includes('گروه') || t.includes('تاپیک') || t.includes('دسته')) return 'group';
  if (t.includes('پین')) return 'pin';
  if (t.includes('منشی')) return 'chat';
  if (t.includes('شب')) return 'moon';
  if (t.includes('روز')) return 'sun';
  if (t.includes('شیفت')) return 'sync';
  if (t.includes('ساعت') || t.includes('زمان') || t.includes('ثانیه') || t.includes('دقیقه') || t.includes('دوره') || t.includes('استراحت') || t.includes('پنجره')) return 'clock';
  if (t.includes('فعال') || t.includes('تایید')) return 'check';
  if (t.includes('غیرفعال') || t.includes('خاموش') || t.includes('لغو')) return 'cross';
  if (t.includes('رادار')) return 'view_once';
  if (t.includes('افزودن') || t.startsWith('+')) return 'plus';
  if (t.startsWith('-')) return 'minus';
  if (t.includes('ویرایش')) return 'edit';
  if (t.includes('ماکرو')) return 'card';
  if (t.includes('پد') || t.includes('pad')) return 'pad';
  if (t.includes('دستور')) return 'note';
  if (t.includes('اعلان') || t.includes('ارسال') || t.includes('پاسخ')) return 'send';
  if (t.includes('کارت')) return 'card';
  if (t.includes('کپی')) return 'copy';
  if (t.includes('راهنما')) return 'help';
  if (t.includes('جستجو')) return 'search';
  if (t.includes('سپر') || t.includes('ضدحذف')) return 'shield';
  if (t.includes('زماندار')) return 'flame';
  return 'bullet';
}

export function btn(text, callback_data, iconKey, extra = {}) {
  const clean = cleanButtonText(text);
  const key = iconKey || inferIconKey(clean);
  const button = { text: clean, callback_data, ...extra };
  const icon = key ? EMOJI_MAP[key] : null;
  if (isCustomButtonIconsEnabled() && icon?.id) {
    button.icon_custom_emoji_id = icon.id;
  } else {
    delete button.icon_custom_emoji_id;
  }
  return button;
}

export function btnUrl(text, url, iconKey, extra = {}) {
  const clean = cleanButtonText(text);
  const key = iconKey || inferIconKey(clean);
  const button = { text: clean, url, ...extra };
  const icon = key ? EMOJI_MAP[key] : null;
  if (isCustomButtonIconsEnabled() && icon?.id) {
    button.icon_custom_emoji_id = icon.id;
  } else {
    delete button.icon_custom_emoji_id;
  }
  return button;
}

export function cleanInlineKeyboard(keyboard, options = {}) {
  if (!keyboard) return keyboard;
  const rows = keyboard.inline_keyboard ? keyboard.inline_keyboard : keyboard;
  if (!Array.isArray(rows)) return keyboard;
  const useCustom = options.customIcons !== undefined
    ? Boolean(options.customIcons)
    : isCustomButtonIconsEnabled();

  const processed = rows.map(row => {
    if (!Array.isArray(row)) return row;
    return row.map(b => {
      if (!b || typeof b !== 'object') return b;
      const clean = cleanButtonText(b.text);
      const res = { ...b, text: clean };
      if (res.url && typeof res.url === 'string' && res.url.startsWith('tg://user?id=')) {
        const uid = res.url.replace('tg://user?id=', '');
        delete res.url;
        if (!res.callback_data) res.callback_data = `u_reply:${uid}`;
      }
      if (useCustom) {
        if (!res.icon_custom_emoji_id) {
          const key = b.icon || inferIconKey(clean);
          const icon = key ? EMOJI_MAP[key] : null;
          if (icon?.id) res.icon_custom_emoji_id = icon.id;
        }
      } else {
        delete res.icon_custom_emoji_id;
      }
      delete res.icon;
      return res;
    });
  });

  return { inline_keyboard: processed };
}

export const inlineKeyboard = cleanInlineKeyboard;
