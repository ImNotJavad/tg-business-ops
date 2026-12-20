// tgcloud/lib/domain/threats.js: Zero-SSRF threat radar & sdk/cache-backed spam flood detector.
import { db } from 'sdk';
import { spamRadarState } from '../../schema.js';
import { escapeHtml } from '../core/format.js';
import { normalizePersianText } from '../core/persian.js';
import { cacheIncr, cacheAdd } from '../data/cache.js';

const DANGEROUS_EXT_RE = /\.(exe|apk|scr|bat|cmd|vbs|js|msi|ps1|sh|jar|iso|hta|pif|reg|dll|wsf)$/i;
const DOUBLE_EXT_RE = /\.[a-z0-9]{2,4}\.(exe|apk|scr|bat|cmd|vbs|js|msi|ps1|hta)$/i;
const URL_RE = /(https?:\/\/[^\s]+)/gi;

const IP_LOGGER_DOMAINS = [
  'iplogger.org', 'iplogger.com', 'iplogger.ru', 'grabify.link', '2no.co',
  'yip.su', '02ip.ru', 'ezstat.ru', 'blasze.tk', 'ps3cfw.com', 'lovebird.guru',
];

const SHORTENER_DOMAINS = [
  'bit.ly', 'tinyurl.com', 't.co', 'cutt.ly', 'goo.su', 'is.gd',
  'rb.gy', 'shorte.st', 'bl.ink', 'v.gd', 'ow.ly', 'b2n.ir', 'yun.ir',
];

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * Pure zero-network link & attachment threat analysis.
 * NEVER sends outbound HTTP requests to untrusted links (eliminates SSRF,
 * avoids triggering attacker IP-logger/canary URLs, and keeps webhook latency zero).
 */
export function analyzeMessageThreats(message, mediaInfo) {
  const threats = [];
  const text = `${message?.text || ''} ${message?.caption || ''}`;

  const fileName = mediaInfo?.fileName || message?.document?.file_name || '';
  if (fileName) {
    if (DOUBLE_EXT_RE.test(fileName)) {
      threats.push({
        type: 'attachment',
        severity: 'CRITICAL',
        title: 'فایل با پسوند دوگانه مشکوک (بدافزار احتمالی)',
        details: `نام فایل: <code>${escapeHtml(fileName)}</code> (استفاده از پسوند فریبنده برای استتار بدافزار)`,
      });
    } else if (DANGEROUS_EXT_RE.test(fileName)) {
      threats.push({
        type: 'attachment',
        severity: 'HIGH',
        title: 'پیوست اجرایی و پرخطر',
        details: `نام فایل: <code>${escapeHtml(fileName)}</code> (فرمت فایل اجرایی یا اسکریپت)`,
      });
    }
  }

  const matchedUrls = text.match(URL_RE) || [];
  const seenHosts = new Set();

  for (const rawUrl of matchedUrls.slice(0, 5)) {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      if (seenHosts.has(host)) continue;

      const isIpLogger = IP_LOGGER_DOMAINS.some(d => host === d || host.endsWith(`.${d}`));
      if (isIpLogger) {
        seenHosts.add(host);
        threats.push({
          type: 'ip_logger',
          severity: 'CRITICAL',
          title: 'لینک تله و ثبت آی‌پی (IP Logger)',
          details: `لینک تله شناسایی شد (بدون باز کردن لینک): <code>${escapeHtml(rawUrl)}</code>`,
        });
        continue;
      }

      const isShortener = SHORTENER_DOMAINS.some(d => host === d || host.endsWith(`.${d}`));
      if (isShortener) {
        seenHosts.add(host);
        threats.push({
          type: 'shortener',
          severity: 'MEDIUM',
          title: 'لینک کوتاه ناشناس',
          details: `لینک کوتاه مشکوک: <code>${escapeHtml(rawUrl)}</code> (دامنه: <code>${escapeHtml(host)}</code>)`,
        });
      }
    } catch {}
  }

  return { isThreat: threats.length > 0, threats };
}

/**
 * Distributed cache-backed incoming spam flood radar.
 * Uses sdk/cache atomic incr (TTL=60s) so normal customer messages incur ZERO SQLite reads/writes.
 * Only writes an incident snapshot to spam_radar_state when the flood threshold (>= 5 in 60s) trips.
 */
export async function checkSpamFlood(chatId, rawText) {
  const sample = String(rawText || '').trim();
  if (sample.length < 5) return { triggered: false, count: 0 };

  const normSample = normalizePersianText(sample).toLowerCase().slice(0, 64);
  const hash = fnv1aHex(normSample);
  const hitKey = `spam:hit:${chatId}:${hash}`;
  const count = await cacheIncr(hitKey, 1, 60);

  if (count >= 5) {
    const alertLockKey = `spam:alert:${chatId}`;
    const shouldAlert = await cacheAdd(alertLockKey, 1, 60);
    if (shouldAlert) {
      const nowMs = Date.now();
      const nowSec = Math.floor(nowMs / 1000);
      const hitsSnapshot = Array.from({ length: Math.min(count, 20) }, () => ({ ts: nowMs, h: normSample }));
      await db.insert(spamRadarState)
        .values({
          chatId: Number(chatId),
          hits: hitsSnapshot,
          lastAlertAt: nowSec,
          updatedAt: nowSec,
        })
        .onConflictDoUpdate({
          target: spamRadarState.chatId,
          set: {
            hits: hitsSnapshot,
            lastAlertAt: nowSec,
            updatedAt: nowSec,
          },
        })
        .run()
        .catch(() => {});
      return { triggered: true, count };
    }
  }

  return { triggered: false, count };
}
