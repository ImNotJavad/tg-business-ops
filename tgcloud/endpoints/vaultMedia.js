// endpoints/vaultMedia.js: Ultra-light inline media preview endpoint (safe memory cap).
import { db, api, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { businessMessages } from '../schema.js';
import { assertAccess } from '../lib/core/auth.js';

// Safe inline preview cap to avoid V8 isolate OOM when base64-encoding into JSON.
const PREVIEW_MAX_BYTES = 10 * 1024 * 1024; // 10 MB raw (~13.3 MB base64)

function bytesToBase64(bytes) {
  const chunk = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
  }
  const binary = parts.join('');
  if (typeof btoa === 'function') return btoa(binary);

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  let i = 0;
  while (i < binary.length) {
    const b1 = binary.charCodeAt(i++) & 0xff;
    const b2 = i < binary.length ? binary.charCodeAt(i++) & 0xff : NaN;
    const b3 = i < binary.length ? binary.charCodeAt(i++) & 0xff : NaN;
    const triplet = (b1 << 16) | ((Number.isNaN(b2) ? 0 : b2) << 8) | (Number.isNaN(b3) ? 0 : b3);
    out += chars[(triplet >> 18) & 63] + chars[(triplet >> 12) & 63] +
           (Number.isNaN(b2) ? '=' : chars[(triplet >> 6) & 63]) +
           (Number.isNaN(b3) ? '=' : chars[triplet & 63]);
  }
  return out;
}

export default async function (input, ctx) {
  await assertAccess(ctx, 'read');

  const rowId = Number(input?.id);
  if (!Number.isSafeInteger(rowId) || rowId <= 0) {
    throw new EndpointError('شناسه رسانه نامعتبر است', { code: 'BAD_REQUEST' });
  }

  const row = await db.select({
    id: businessMessages.id,
    messageId: businessMessages.messageId,
    chatId: businessMessages.chatId,
    mediaType: businessMessages.mediaType,
    fileId: businessMessages.fileId,
    backupFileId: businessMessages.backupFileId,
    fileSize: businessMessages.fileSize,
    mimeType: businessMessages.mimeType,
    fileName: businessMessages.fileName,
  }).from(businessMessages).where(eq(businessMessages.id, rowId)).get();

  if (!row || row.mediaType === 'text') {
    throw new EndpointError('رسانه‌ای برای پیش‌نمایش یافت نشد', { code: 'NOT_FOUND' });
  }

  const fileId = row.backupFileId || row.fileId;
  if (!fileId) {
    throw new EndpointError('این رکورد شناسه فایل معتبری ندارد', { code: 'NOT_FOUND' });
  }
  if (row.fileSize && row.fileSize > PREVIEW_MAX_BYTES) {
    throw new EndpointError('حجم فایل برای پیش‌نمایش درون‌صفحه‌ای بیش از حد مجاز است (سقف ۱۰ مگابایت)', { code: 'BAD_REQUEST' });
  }

  let bytes;
  try {
    bytes = await api.getFileContent(fileId);
  } catch (err) {
    throw new EndpointError(`دریافت فایل از تلگرام ناموفق بود: ${err?.description || err?.message || 'unknown'}`, { code: 'BAD_REQUEST' });
  }
  if (!bytes || !bytes.byteLength) {
    throw new EndpointError('محتوای فایل خالی است یا دیگر در دسترس نیست', { code: 'NOT_FOUND' });
  }
  if (bytes.byteLength > PREVIEW_MAX_BYTES) {
    throw new EndpointError('حجم فایل دریافتی برای پیش‌نمایش درون‌صفحه‌ای بیش از ۱۰ مگابایت است', { code: 'BAD_REQUEST' });
  }

  const mimeType = row.mimeType || (row.mediaType === 'photo' ? 'image/jpeg' : 'application/octet-stream');
  return {
    id: row.id,
    messageId: row.messageId,
    chatId: row.chatId,
    mediaType: row.mediaType,
    mimeType,
    fileName: row.fileName || `vault_${row.id}`,
    size: bytes.byteLength,
    dataUrl: `data:${mimeType};base64,${bytesToBase64(bytes)}`,
  };
}
