// tgcloud/lib/export/htmlReport.js: Customer HTML Archive & PV Backup Package generator.
import { db, InputFile } from 'sdk';
import { and, asc, eq, gt } from 'sdk/db';
import { businessMessages, customerProfiles, messageEdits } from '../../schema.js';
import { OWNER_ID } from '../core/config.js';
import { escapeHtml, formatPvLink } from '../core/format.js';
import { formatDate, formatDateTimeCompact } from '../core/time.js';
import { ico } from '../core/icons.js';
import { getLogRenderPrefs, sendToGroupCategory } from '../telegram/forum.js';

export async function generateCustomerHtmlExport(chatId, days = 0, preloaded = null) {
  const uid = Number(chatId);
  const threshold = days > 0 ? Math.floor(Date.now() / 1000) - (days * 86400) : 0;

  const msgCols = {
    id: businessMessages.id,
    messageId: businessMessages.messageId,
    fromId: businessMessages.fromId,
    text: businessMessages.text,
    caption: businessMessages.caption,
    mediaType: businessMessages.mediaType,
    isDeleted: businessMessages.isDeleted,
    editCount: businessMessages.editCount,
    isProtectedOrTimed: businessMessages.isProtectedOrTimed,
    reactions: businessMessages.reactions,
    date: businessMessages.date,
  };
  const editCols = {
    messageId: messageEdits.messageId,
    oldText: messageEdits.oldText,
    newText: messageEdits.newText,
    editDate: messageEdits.editDate,
  };

  const msgWhere = threshold > 0
    ? and(eq(businessMessages.chatId, uid), gt(businessMessages.date, threshold))
    : eq(businessMessages.chatId, uid);
  const editWhere = threshold > 0
    ? and(eq(messageEdits.chatId, uid), gt(messageEdits.editDate, threshold))
    : eq(messageEdits.chatId, uid);

  const [profile, messages, edits] = await Promise.all([
    preloaded?.profile
      ? Promise.resolve(preloaded.profile)
      : db.select({
          firstName: customerProfiles.firstName,
          lastName: customerProfiles.lastName,
          username: customerProfiles.username,
          isVip: customerProfiles.isVip,
        }).from(customerProfiles).where(eq(customerProfiles.chatId, uid)).get(),
    preloaded?.messages
      ? Promise.resolve(preloaded.messages)
      : db.select(msgCols).from(businessMessages).where(msgWhere).orderBy(asc(businessMessages.date), asc(businessMessages.id)).all(),
    db.select(editCols).from(messageEdits).where(editWhere).orderBy(asc(messageEdits.editDate), asc(messageEdits.id)).all(),
  ]);

  const editMap = new Map();
  for (const e of edits) {
    if (!editMap.has(e.messageId)) editMap.set(e.messageId, []);
    editMap.get(e.messageId).push(e);
  }

  const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || `مشتری (${uid})`;
  const username = profile?.username ? `@${profile.username}` : 'ندارد';

  let messagesHtml = '';
  for (const msg of messages) {
    const isOwnerMsg = OWNER_ID > 0 && msg.fromId != null && Number(msg.fromId) === OWNER_ID;
    const bubbleClass = isOwnerMsg ? 'msg-out' : 'msg-in';
    const senderTitle = isOwnerMsg ? 'شما (اکانت بیزینس)' : name;
    const dateStr = formatDate(msg.date);
    const rawText = msg.caption || msg.text || '';
    const content = escapeHtml(rawText || `[${msg.mediaType}]`);
    const isDel = Boolean(msg.isDeleted);
    const hasEdits = Boolean(msg.editCount > 0 || editMap.has(msg.messageId));
    const isTimed = Boolean(msg.isProtectedOrTimed);
    const isMedia = msg.mediaType !== 'text';

    let badges = '';
    if (isDel) badges += '<span class="badge badge-del">🗑 حذف شده</span>';
    if (hasEdits) badges += '<span class="badge badge-edit">✏️ ویرایش شده</span>';
    if (isTimed) badges += '<span class="badge badge-timed">⚡️ زماندار / محافظت‌شده</span>';
    if (isMedia) badges += `<span class="badge badge-media">📦 ${escapeHtml(msg.mediaType)}</span>`;

    let reactionsHtml = '';
    if (Array.isArray(msg.reactions) && msg.reactions.length) {
      reactionsHtml = `<div class="reactions-box">${msg.reactions.map(r => `<span class="reaction-item">${escapeHtml(r.emoji || '👍')}</span>`).join(' ')}</div>`;
    }

    let editHistoryHtml = '';
    const msgEdits = editMap.get(msg.messageId);
    if (msgEdits && msgEdits.length) {
      editHistoryHtml = '<div class="edit-box"><div class="edit-title">📜 تاریخچه ویرایش‌ها:</div>';
      for (const ed of msgEdits) {
        editHistoryHtml +=
          `<div class="edit-item">` +
          `<div class="diff-line old">✖️ <b>قبل:</b> <del>${escapeHtml(ed.oldText || '(بدون متن)')}</del></div>` +
          `<div class="diff-line new">✔️ <b>بعد:</b> <span>${escapeHtml(ed.newText || '(بدون متن)')}</span></div>` +
          `<div class="edit-time">${formatDate(ed.editDate)}</div></div>`;
      }
      editHistoryHtml += '</div>';
    }

    messagesHtml +=
      `<div class="message ${bubbleClass}" data-deleted="${isDel}" data-edited="${hasEdits}" data-timed="${isTimed}" data-media="${isMedia}" data-content="${escapeHtml((rawText + ' ' + senderTitle).toLowerCase())}" data-copy="${escapeHtml(rawText)}">` +
      `<div class="msg-header"><span class="msg-sender">${escapeHtml(senderTitle)}</span><div class="msg-header-right"><span class="msg-date">${dateStr}</span><button class="btn-copy" onclick="copyText(this)">📋 کپی</button></div></div>` +
      `<div class="msg-body">${content}</div>${reactionsHtml}<div class="msg-badges">${badges}</div>${editHistoryHtml}</div>`;
  }

  const periodLabel = days > 0 ? `${days} روز اخیر` : 'کل تاریخچه موجود';
  const html = `<!DOCTYPE html><html lang="fa" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>آرشیو چت - ${escapeHtml(name)}</title><style>:root{--bg-dark:#07090e;--glass-card:rgba(20,24,34,.75);--glass-border:rgba(255,255,255,.08);--glass-in:rgba(26,32,44,.75);--glass-out:rgba(30,41,59,.9);--text:#f8fafc;--text-dim:#94a3b8}*{box-sizing:border-box;margin:0;padding:0;font-family:system-ui,-apple-system,Tahoma,sans-serif}body{background:radial-gradient(circle at top,#111827 0%,var(--bg-dark) 100%);color:var(--text);padding:24px 16px;line-height:1.6;min-height:100vh}.container{max-width:860px;margin:0 auto}.header,.filter-bar{background:var(--glass-card);border:1px solid var(--glass-border);border-radius:16px;padding:18px;margin-bottom:16px}.header-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px}.header h1{font-size:19px}.badge-vip{background:rgba(245,158,11,.2);color:#fbbf24;padding:4px 12px;border-radius:20px;font-size:11px}.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;font-size:13px;color:var(--text-dim)}.meta-item{background:rgba(255,255,255,.03);padding:8px 12px;border-radius:10px}.meta-item strong{color:#fff}.search-box{width:100%;background:rgba(10,14,22,.8);border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:9px 12px;color:#fff;font-size:13px;margin-bottom:10px}.pills{display:flex;gap:8px;flex-wrap:wrap}.pill{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:var(--text-dim);font-size:12px;padding:5px 12px;border-radius:18px;cursor:pointer}.pill.active{background:rgba(255,255,255,.16);color:#fff}.chat-flow{display:flex;flex-direction:column;gap:12px}.message{max-width:84%;padding:12px 16px;border-radius:14px;font-size:14px;word-break:break-word;border:1px solid var(--glass-border)}.msg-in{align-self:flex-start;background:var(--glass-in)}.msg-out{align-self:flex-end;background:var(--glass-out)}.msg-header{display:flex;justify-content:space-between;align-items:center;gap:12px;font-size:11px;color:var(--text-dim);margin-bottom:6px;border-bottom:1px solid rgba(255,255,255,.05);padding-bottom:4px}.msg-sender{font-weight:600;color:#e2e8f0}.btn-copy{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.1);color:var(--text-dim);font-size:10px;padding:2px 8px;border-radius:6px;cursor:pointer}.msg-body{white-space:pre-wrap}.msg-badges{margin-top:8px;display:flex;flex-wrap:wrap;gap:6px}.badge{font-size:10px;padding:2px 8px;border-radius:8px}.badge-del{background:rgba(239,68,68,.2);color:#f87171}.badge-edit{background:rgba(245,158,11,.2);color:#fbbf24}.badge-timed{background:rgba(56,189,248,.2);color:#38bdf8}.badge-media{background:rgba(255,255,255,.06);color:#cbd5e1}.edit-box{background:rgba(0,0,0,.35);border:1px solid rgba(245,158,11,.25);border-radius:10px;padding:8px 12px;margin-top:8px;font-size:12px}.diff-line.old del{color:#f87171}.diff-line.new span{color:#4ade80}.empty-state{text-align:center;color:var(--text-dim);padding:50px 20px}</style></head><body><div class="container"><div class="header"><div class="header-top"><h1>🪪 آرشیو گفتگوی ${escapeHtml(name)}</h1><div class="badge-vip">${profile?.isVip ? '⭐️ مخاطب VIP' : 'کاربر عادی'}</div></div><div class="meta-grid"><div class="meta-item">شناسه کاربر: <strong>${uid}</strong></div><div class="meta-item">یوزرنیم: <strong>${escapeHtml(username)}</strong></div><div class="meta-item">بازه زمانی: <strong>${periodLabel}</strong></div><div class="meta-item">کل پیام‌ها: <strong>${messages.length}</strong></div><div class="meta-item">ویرایش‌ها: <strong>${edits.length}</strong></div><div class="meta-item">تاریخ گزارش: <strong>${formatDate(Math.floor(Date.now() / 1000))}</strong></div></div></div><div class="filter-bar"><input type="text" id="searchInput" class="search-box" placeholder="🔎 جستجوی زنده در پیام‌ها..." oninput="applyFilters()"><div class="pills"><button class="pill active" onclick="setFilter('all',this)">همه پیام‌ها</button><button class="pill" onclick="setFilter('deleted',this)">🗑 حذف‌شده‌ها</button><button class="pill" onclick="setFilter('edited',this)">✏️ ویرایش‌شده‌ها</button><button class="pill" onclick="setFilter('timed',this)">⚡️ زمان‌دار و رسانه</button></div></div><div class="chat-flow" id="chatFlow">${messagesHtml || '<div class="empty-state">پیامی در این بازه زمانی ثبت نشده است.</div>'}</div></div><script>let activeFilter='all';function setFilter(t,el){activeFilter=t;document.querySelectorAll('.pill').forEach(p=>p.classList.remove('active'));el.classList.add('active');applyFilters()}function applyFilters(){const q=(document.getElementById('searchInput').value||'').trim().toLowerCase();document.querySelectorAll('.message').forEach(m=>{const d=m.dataset;let ok=true;if(activeFilter==='deleted')ok=d.deleted==='true';else if(activeFilter==='edited')ok=d.edited==='true';else if(activeFilter==='timed')ok=(d.timed==='true'||d.media==='true');m.style.display=(ok&&(!q||(d.content||'').includes(q)))?'block':'none'})}function copyText(b){const t=b.closest('.message')?.dataset.copy||'';if(!t)return;navigator.clipboard.writeText(t).then(()=>{const o=b.innerText;b.innerText='✔️ کپی شد';setTimeout(()=>b.innerText=o,1400)})}</script></body></html>`;

  return new TextEncoder().encode(html);
}

export async function createPvBackupPackage(chatId, days = 0) {
  const uid = Number(chatId);
  const threshold = days > 0 ? Math.floor(Date.now() / 1000) - (days * 86400) : 0;
  const msgWhere = threshold > 0
    ? and(eq(businessMessages.chatId, uid), gt(businessMessages.date, threshold))
    : eq(businessMessages.chatId, uid);

  const [profile, messages] = await Promise.all([
    db.select().from(customerProfiles).where(eq(customerProfiles.chatId, uid)).get(),
    db.select({
      id: businessMessages.id,
      connectionId: businessMessages.connectionId,
      chatId: businessMessages.chatId,
      chatType: businessMessages.chatType,
      messageId: businessMessages.messageId,
      fromId: businessMessages.fromId,
      fromName: businessMessages.fromName,
      text: businessMessages.text,
      caption: businessMessages.caption,
      mediaType: businessMessages.mediaType,
      fileId: businessMessages.fileId,
      fileName: businessMessages.fileName,
      fileSize: businessMessages.fileSize,
      backupFileId: businessMessages.backupFileId,
      backupMsgId: businessMessages.backupMsgId,
      isProtectedOrTimed: businessMessages.isProtectedOrTimed,
      isDeleted: businessMessages.isDeleted,
      editCount: businessMessages.editCount,
      reactions: businessMessages.reactions,
      date: businessMessages.date,
    }).from(businessMessages).where(msgWhere).orderBy(asc(businessMessages.date), asc(businessMessages.id)).all(),
  ]);

  const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || `مشتری (${uid})`;
  let inCount = 0; let outCount = 0; let delCount = 0; let editCount = 0; let mediaCount = 0;
  for (const m of messages) {
    if (OWNER_ID > 0 && m.fromId != null && Number(m.fromId) === OWNER_ID) outCount++;
    else inCount++;
    if (m.isDeleted) delCount++;
    if (m.editCount > 0) editCount++;
    if (m.mediaType !== 'text') mediaCount++;
  }
  const total = messages.length;
  const prefs = await getLogRenderPrefs();
  const contactLink = formatPvLink(profile || { chatId: uid }, { showId: prefs.showNumericId, fallbackId: uid });
  const nowSec = Math.floor(Date.now() / 1000);
  const periodLabel = days > 0 ? `${ico.clock} <b>بازه:</b> ${days} روز اخیر` : `${ico.clock} <b>بازه:</b> کل تاریخچه موجود`;

  const summaryCard =
    `${ico.folder} <b>بسته پشتیبان‌گیری چت مخاطب</b>\n\n` +
    `${ico.user} <b>مخاطب:</b> ${contactLink}\n` +
    `${periodLabel}\n` +
    `${ico.clock} <b>زمان صدور:</b> ${formatDateTimeCompact(nowSec, { jalali: prefs.jalali })}\n\n` +
    `${ico.stats} <b>آمار پرونده:</b> <b>${total}</b> پیام (${inCount} دریافتی · ${outCount} ارسالی) · ${delCount} حذف · ${editCount} ویرایش · ${mediaCount} رسانه`;

  await sendToGroupCategory('backups', summaryCard, { quickActionsChatId: uid });

  const htmlBytes = await generateCustomerHtmlExport(uid, days, { profile, messages });
  const periodStr = days > 0 ? `${days}d` : 'full';
  const htmlInput = new InputFile(htmlBytes, `ChatExport_${uid}_${periodStr}_${Date.now()}.html`, { type: 'text/html;charset=utf-8' });
  await sendToGroupCategory('backups', `${ico.doc} <b>خروجی خوانای تاریخچه چت</b>\n${ico.user} <b>مخاطب:</b> ${contactLink}`, { document: htmlInput });

  const jsonBytes = new TextEncoder().encode(JSON.stringify({ customer: profile, periodDays: days, messages }, null, 2));
  const jsonInput = new InputFile(jsonBytes, `ChatDump_${uid}_${periodStr}.json`, { type: 'application/json' });
  await sendToGroupCategory('backups', `${ico.db} <b>فایل متاداده دیتابیس (JSON)</b>\n${ico.user} <b>مخاطب:</b> ${contactLink}`, { document: jsonInput });

  return { total, inCount, outCount, delCount, editCount, mediaCount };
}
