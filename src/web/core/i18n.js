// src/web/core/i18n.js: Declarative data-i18n engine with lazy-loaded English locale.
import faDict from '../i18n/fa.js';
import { state } from './state.js';

const dicts = { fa: faDict };

export async function ensureLocaleLoaded(lang) {
  if (lang === 'en' && !dicts.en) {
    const mod = await import('../i18n/en.js');
    dicts.en = mod.default;
  }
}

export function t(key) {
  return dicts[state.currentLanguage]?.[key] || dicts.fa[key] || key;
}

export function getViewTitle(tabId) {
  const map = {
    'tab-ops': t('navOps'),
    'tab-inbox': t('navInbox'),
    'tab-archive': t('navArchive'),
    'tab-controls': t('navControls'),
    'tab-secretary': t('navSecretary'),
    'tab-ledger': t('navLedger'),
    'tab-macros': t('navMacros'),
    'tab-system': t('navSystem'),
    'tab-owner': t('navOwner'),
  };
  return map[tabId] || t('navOps');
}

const SEG_LABELS = {
  'seg-anti-count': {
    fa: { '3': '3 پیام', '5': '5 پیام', '10': '10 پیام', '20': '20 پیام' },
    en: { '3': '3 msgs', '5': '5 msgs', '10': '10 msgs', '20': '20 msgs' },
  },
  'seg-anti-win': {
    fa: { '30': '30 ثانیه', '60': '60 ثانیه', '120': '120 ثانیه', '300': '300 ثانیه' },
    en: { '30': '30s', '60': '60s', '120': '120s', '300': '300s' },
  },
  'seg-retention': {
    fa: { '0': 'دائمی', '1': '1 روز', '3': '3 روز', '7': '7 روز', '14': '14 روز', '30': '30 روز' },
    en: { '0': 'Forever', '1': '1d', '3': '3d', '7': '7d', '14': '14d', '30': '30d' },
  },
  'seg-cleanup-interval': {
    fa: { '6': 'هر 6 ساعت', '12': 'هر 12 ساعت', '24': 'هر 24 ساعت', '48': 'هر 48 ساعت' },
    en: { '6': 'Every 6h', '12': 'Every 12h', '24': 'Every 24h', '48': 'Every 48h' },
  },
  'seg-sd-sec': {
    fa: { '10': '10 ثانیه', '30': '30 ثانیه', '60': '60 ثانیه', '120': '120 ثانیه' },
    en: { '10': '10s', '30': '30s', '60': '60s', '120': '120s' },
  },
  'seg-delivery': {
    fa: { group_prefer: 'اولویت سوپرگروه آرشیو', direct_only: 'ارسال مستقیم به پیوی مالک', both: 'همزمان گروه و پی‌وی' },
    en: { group_prefer: 'Prefer Archive Supergroup', direct_only: 'Direct to Owner DM', both: 'Both Group & DM' },
  },
  'drawer-seg-retention': {
    fa: { null: 'پیش‌فرض', '0': 'دائمی', '7': '7 روز', '30': '30 روز' },
    en: { null: 'Default', '0': 'Forever', '7': '7d', '30': '30d' },
  },
  'seg-archive-mode': {
    fa: { search: 'جستجوی آرشیو', vault: 'گاوصندوق زمان‌دار' },
    en: { search: 'Archive Search', vault: 'Timed Media Vault' },
  },
  'seg-archive-status': {
    fa: { all: 'همه', deleted: 'حذف‌شده', edited: 'ویرایش‌شده', timed: 'زمان‌دار' },
    en: { all: 'All', deleted: 'Deleted', edited: 'Edited', timed: 'Timed' },
  },
  'seg-vault-media': {
    fa: { all: 'همه', photo: 'تصویر', video: 'ویدیو', voice: 'ویس', video_note: 'ویدیو نوت' },
    en: { all: 'All', photo: 'Photos', video: 'Videos', voice: 'Voice', video_note: 'Video Notes' },
  },
  'seg-rem-preset': {
    fa: { '3600': '+۱ ساعت', '10800': '+۳ ساعت', tomorrow: 'فردا ۹ صبح', '259200': '+۳ روز' },
    en: { '3600': '+1h', '10800': '+3h', tomorrow: 'Tomorrow 9am', '259200': '+3d' },
  },
  'seg-ops-lb': {
    fa: { active: 'فعال‌ترین‌ها', deleters: 'بیشترین حذف' },
    en: { active: 'Most Active', deleters: 'Top Deleters' },
  },
  'seg-macros-mode': {
    fa: { deck: '⚡️ ماکروها', broadcast: '📢 ارسال گروهی (Broadcast)' },
    en: { deck: '⚡️ Macros', broadcast: '📢 Broadcast Studio' },
  },
  'seg-sec-dnd': {
    fa: { '0': 'خاموش', '30': '۳۰ دقیقه', '60': '۱ ساعت', '120': '۲ ساعت', '480': '۸ ساعت' },
    en: { '0': 'Off', '30': '30m', '60': '1h', '120': '2h', '480': '8h' },
  },
  'seg-inbox-msg-filter': {
    fa: { all: 'همه پیام‌ها', deleted: '🗑 حذف‌شده', edited: '✏️ ویرایش‌شده', media: '📎 رسانه‌ها' },
    en: { all: 'All', deleted: '🗑 Deleted', edited: '✏️ Edited', media: '📎 Media' },
  },
  'seg-owner-section': {
    fa: {
      connections: '🔌 اتصالات بیزینس',
      logs: '📊 لاگ‌ها و Meta',
      queues: '⏳ صف‌ها، رادار و یادآور',
      settings: '⚙️ DND و تنظیمات خام',
      tables: '🗄 جداول دیتابیس',
    },
    en: {
      connections: '🔌 Connections',
      logs: '📊 Logs & Meta',
      queues: '⏳ Queues & Radar',
      settings: '⚙️ DND & Raw KV',
      tables: '🗄 DB Tables',
    },
  },
};

const SELECT_OPTIONS = {
  'archive-media-select': {
    fa: ['همه نوع پیام', 'متن', 'تصویر', 'ویدیو', 'ویس', 'ویدیو نوت', 'سند و فایل'],
    en: ['All Media Types', 'Text', 'Photo', 'Video', 'Voice', 'Video Note', 'Document'],
  },
  'faq-mode-select': {
    fa: ['ارسال خودکار', 'تایید یک‌کلیکی'],
    en: ['Auto Send', 'One-Click Confirm'],
  },
  'studio-mediatype': {
    fa: ['متن ساده', 'تصویر', 'سند یا فایل'],
    en: ['Plain Text', 'Photo', 'Document / File'],
  },
  'drawer-pipeline-select': {
    fa: ['مخاطب جدید', 'در حال مذاکره / فعال', 'در انتظار پرداخت', 'نیازمند پیگیری', 'تکمیل / بسته‌شده'],
    en: ['New Lead', 'Active', 'Pending Payment', 'Follow-up', 'Closed'],
  },
  'inbox-stage-select': {
    fa: ['مخاطب جدید', 'در حال مذاکره', 'در انتظار پرداخت', 'نیازمند پیگیری', 'بسته‌شده'],
    en: ['New Lead', 'Active', 'Pending Payment', 'Follow-up', 'Closed'],
  },
  'ledger-bulk-stage': {
    fa: ['مخاطب جدید', 'در حال مذاکره', 'در انتظار پرداخت', 'نیازمند پیگیری', 'بسته‌شده'],
    en: ['New Lead', 'Active', 'Pending Payment', 'Follow-up', 'Closed'],
  },
  'bc-stage': {
    fa: ['مخاطب جدید', 'در حال مذاکره', 'در انتظار پرداخت', 'نیازمند پیگیری', 'بسته‌شده'],
    en: ['New Lead', 'Active', 'Pending Payment', 'Follow-up', 'Closed'],
  },
  'bc-segment': {
    fa: ['⭐ مشتریان ویژه (VIP)', '📇 بر اساس مرحله Pipeline', '🏷 بر اساس برچسب (Tag)', '☑️ انتخاب‌شده از لیست CRM', '👥 همه مخاطبان فعال (تا ۵۰ نفر اخیر)'],
    en: ['⭐ VIP Customers', '📇 By Pipeline Stage', '🏷 By Tag', '☑️ Selected from CRM', '👥 All Active Contacts (up to 50)'],
  },
  'inbox-ttl-select': {
    fa: ['ارسال عادی', '⏳ ۱۰ ثانیه', '⏳ ۳۰ ثانیه', '⏳ ۱ دقیقه', '⏳ ۵ دقیقه'],
    en: ['Normal Send', '⏳ 10s TTL', '⏳ 30s TTL', '⏳ 1m TTL', '⏳ 5m TTL'],
  },
  'drawer-reply-ttl': {
    fa: ['ارسال عادی', '⏳ ۱۰ ثانیه', '⏳ ۳۰ ثانیه', '⏳ ۱ دقیقه', '⏳ ۵ دقیقه'],
    en: ['Normal Send', '⏳ 10s TTL', '⏳ 30s TTL', '⏳ 1m TTL', '⏳ 5m TTL'],
  },
  'bc-ttl': {
    fa: ['ارسال عادی (دائمی)', '⏳ ۳۰ ثانیه', '⏳ ۱ دقیقه', '⏳ ۵ دقیقه', '⏳ ۱ ساعت'],
    en: ['Normal (Permanent)', '⏳ 30s TTL', '⏳ 1m TTL', '⏳ 5m TTL', '⏳ 1h TTL'],
  },
  'sec-media-type': {
    fa: ['🖼️ تصویر', '🎙️ ویس', '🎬 ویدیو', '🎵 صوت', '📄 فایل', '✨ استیکر', '⭕️ ویدیو نوت'],
    en: ['🖼️ Photo', '🎙️ Voice', '🎬 Video', '🎵 Audio', '📄 Document', '✨ Sticker', '⭕️ Video Note'],
  },
  'sec-admin-role': {
    fa: ['فقط‌مشاهده', 'عملیاتی', 'مدیر'],
    en: ['Viewer', 'Operator', 'Admin'],
  },
  'owner-sched-status': {
    fa: ['همه وضعیت‌ها', 'در انتظار (Pending)', 'انجام‌شده (Done)', 'ناموفق (Failed)'],
    en: ['All Statuses', 'Pending', 'Done', 'Failed'],
  },
  'owner-rem-status': {
    fa: ['همه یادآورها', 'در انتظار (Pending)', 'تکمیل‌شده (Dismissed)'],
    en: ['All Reminders', 'Pending', 'Dismissed'],
  },
};

const FIRST_OPTION_LABELS = {
  'archive-customer-select': { fa: 'همه مخاطبان', en: 'All Contacts' },
  'vault-customer-select': { fa: 'همه مخاطبان', en: 'All Contacts' },
  'inbox-macro-picker': { fa: '⚡️ درج سریع ماکرو...', en: '⚡️ Quick Insert Macro...' },
  'bc-macro-load': { fa: 'انتخاب ماکرو (اختیاری)...', en: 'Load from macro (optional)...' },
  'owner-logs-type': { fa: 'همه دسته‌ها', en: 'All Types' },
};

export function applyDeclarativeI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.innerText = t(key);
  });
  root.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    const key = el.getAttribute('data-i18n-ph');
    if (key) el.placeholder = t(key);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    const key = el.getAttribute('data-i18n-html');
    if (key) el.innerHTML = t(key);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.title = t(key);
  });

  const langKey = state.currentLanguage === 'en' ? 'en' : 'fa';
  for (const [containerId, map] of Object.entries(SEG_LABELS)) {
    const wrap = document.getElementById(containerId);
    if (!wrap) continue;
    const labels = map[langKey];
    wrap.querySelectorAll('.seg-btn').forEach((b) => {
      const val = b.getAttribute('data-val') ?? b.getAttribute('data-minutes');
      if (val !== null && labels[val] !== undefined) b.innerText = labels[val];
    });
  }
  for (const [selectId, map] of Object.entries(SELECT_OPTIONS)) {
    const sel = document.getElementById(selectId);
    if (!sel) continue;
    const labels = map[langKey];
    if (sel.options.length >= labels.length) {
      labels.forEach((lbl, idx) => { sel.options[idx].text = lbl; });
    }
  }
  for (const [selectId, map] of Object.entries(FIRST_OPTION_LABELS)) {
    const sel = document.getElementById(selectId);
    if (sel && sel.options.length > 0) {
      sel.options[0].text = map[langKey];
    }
  }
}

export async function applyLanguage(lang, hooks = {}) {
  const next = lang === 'en' ? 'en' : 'fa';
  await ensureLocaleLoaded(next);
  state.currentLanguage = next;
  try { localStorage.setItem('term_lang', next); } catch {}

  document.documentElement.lang = next;
  document.documentElement.dir = next === 'fa' ? 'rtl' : 'ltr';
  document.title = next === 'fa'
    ? 'مرکز عملیات بیزینس | پنل مدیریت یکپارچه ربات'
    : 'Business Ops Console | Unified Bot Control Panel';

  const langBtn = document.getElementById('btn-lang-toggle');
  if (langBtn) langBtn.innerText = next === 'fa' ? 'English' : 'فارسی';

  const ownerEl = document.getElementById('owner-name');
  if (ownerEl && state.myRole === 'owner') {
    const uid = state.currentUserId || '';
    ownerEl.innerHTML = next === 'fa'
      ? `مالک · <span class="mono" dir="ltr">${uid}</span>`
      : `Owner · <span class="mono" dir="ltr">${uid}</span>`;
  }

  applyDeclarativeI18n(document);

  const heading = document.getElementById('header-main-title');
  if (heading) heading.innerText = getViewTitle(state.currentActiveView);

  if (typeof hooks.onAfterLanguage === 'function') {
    await hooks.onAfterLanguage(next);
  }
}
