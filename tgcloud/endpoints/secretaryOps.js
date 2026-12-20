// endpoints/secretaryOps.js: Declarative secretary schedule, DND, and reply media endpoint.
import { EndpointError } from 'sdk';
import { defineEndpoint } from '../lib/core/endpoint.js';
import { getTehranTime } from '../lib/core/time.js';
import { getSettingsMap, setSettings } from '../lib/data/settings.js';
import { insertActivityLog } from '../lib/data/activity.js';
import { getSecretaryScheduleMode, getSecretaryStatusSummary, isSecretaryScheduleActive } from '../lib/domain/secretary.js';

async function buildSecretaryState() {
  const settings = await getSettingsMap();
  const summary = getSecretaryStatusSummary(settings);
  const { hour, timeStr } = getTehranTime();
  const isScheduleActive = isSecretaryScheduleActive(settings);
  const nowSec = Math.floor(Date.now() / 1000);
  const dndUntil = Number(settings.dnd_until || 0) || 0;

  return {
    success: true,
    isEnabled: settings.auto_reply_enabled === 'true',
    mode: getSecretaryScheduleMode(settings),
    startHour: parseInt(settings.auto_reply_start_hour || '22', 10),
    endHour: parseInt(settings.auto_reply_end_hour || '8', 10),
    bypassVip: settings.auto_reply_bypass_vip !== 'false',
    text: settings.auto_reply_text || 'سلام! پیام شما دریافت شد. در اسرع وقت پاسخگوی شما خواهم بود.',
    cooldownMin: parseInt(settings.auto_reply_cooldown_min || '60', 10),
    isScheduleActive,
    tehranHour: hour,
    tehranTime: timeStr,
    liveStatus: summary.liveStatus,
    modeTitle: summary.modeTitle,
    dndUntil,
    dndRemainingSec: dndUntil > nowSec ? dndUntil - nowSec : 0,
    autoReplyMedia: settings.auto_reply_file_id
      ? { mediaType: settings.auto_reply_media_type || 'photo', fileId: settings.auto_reply_file_id }
      : null,
  };
}

export default defineEndpoint({
  defaultAction: 'get',
  actions: {
    get: {
      access: 'read',
      run: () => buildSecretaryState(),
    },

    update: {
      access: 'operate',
      async run(input) {
        const batch = {};

        if (input.isEnabled !== undefined) {
          batch.auto_reply_enabled = input.isEnabled === true || input.isEnabled === 'true' ? 'true' : 'false';
        }

        if (input.mode !== undefined) {
          const mode = String(input.mode).trim();
          if (['night', 'day', 'all', 'custom'].includes(mode)) {
            batch.auto_reply_mode = mode;
            if (mode === 'all') {
              batch.auto_reply_schedule_enabled = 'false';
              batch.auto_reply_start_hour = '0';
              batch.auto_reply_end_hour = '24';
            } else if (mode === 'night') {
              batch.auto_reply_schedule_enabled = 'true';
              batch.auto_reply_start_hour = '22';
              batch.auto_reply_end_hour = '8';
            } else if (mode === 'day') {
              batch.auto_reply_schedule_enabled = 'true';
              batch.auto_reply_start_hour = '8';
              batch.auto_reply_end_hour = '20';
            } else {
              batch.auto_reply_schedule_enabled = 'true';
            }
          }
        }

        if (input.startHour !== undefined) {
          const parsed = Number(input.startHour);
          if (input.startHour === null || input.startHour === '' || !Number.isFinite(parsed)) {
            throw new EndpointError('Invalid startHour', { code: 'BAD_REQUEST' });
          }
          batch.auto_reply_start_hour = String(Math.max(0, Math.min(23, Math.trunc(parsed))));
        }

        if (input.endHour !== undefined) {
          const parsed = Number(input.endHour);
          if (input.endHour === null || input.endHour === '' || !Number.isFinite(parsed)) {
            throw new EndpointError('Invalid endHour', { code: 'BAD_REQUEST' });
          }
          batch.auto_reply_end_hour = String(Math.max(0, Math.min(24, Math.trunc(parsed))));
        }

        if (input.startHour !== undefined || input.endHour !== undefined) {
          const curSettings = await getSettingsMap();
          const curStart = parseInt(batch.auto_reply_start_hour ?? curSettings.auto_reply_start_hour ?? '22', 10);
          const curEnd = parseInt(batch.auto_reply_end_hour ?? curSettings.auto_reply_end_hour ?? '8', 10);
          if (curStart === 0 && curEnd === 24) {
            batch.auto_reply_mode = 'all';
            batch.auto_reply_schedule_enabled = 'false';
          } else if (curStart === 22 && curEnd === 8) {
            batch.auto_reply_mode = 'night';
            batch.auto_reply_schedule_enabled = 'true';
          } else if (curStart === 8 && curEnd === 20) {
            batch.auto_reply_mode = 'day';
            batch.auto_reply_schedule_enabled = 'true';
          } else {
            batch.auto_reply_mode = 'custom';
            batch.auto_reply_schedule_enabled = 'true';
          }
        }

        if (input.bypassVip !== undefined) {
          batch.auto_reply_bypass_vip = input.bypassVip === true || input.bypassVip === 'true' ? 'true' : 'false';
        }

        if (typeof input.text === 'string' && input.text.trim()) {
          batch.auto_reply_text = input.text.trim();
        }

        if (input.cooldownMin !== undefined && input.cooldownMin !== null && input.cooldownMin !== '') {
          const parsed = Number(input.cooldownMin);
          if (!Number.isFinite(parsed)) throw new EndpointError('Invalid cooldownMin', { code: 'BAD_REQUEST' });
          batch.auto_reply_cooldown_min = String(Math.max(5, Math.min(1440, Math.trunc(parsed))));
        }

        if (input.dndMinutes !== undefined && input.dndMinutes !== null && input.dndMinutes !== '') {
          const mins = Number(input.dndMinutes);
          if (!Number.isFinite(mins) || mins < 0 || mins > 1440) {
            throw new EndpointError('Invalid dndMinutes (0..1440)', { code: 'BAD_REQUEST' });
          }
          batch.dnd_until = mins === 0 ? '0' : String(Math.floor(Date.now() / 1000) + Math.floor(mins) * 60);
        }

        if (input.clearMedia) {
          batch.auto_reply_media_type = 'text';
          batch.auto_reply_file_id = '';
          batch.auto_reply_file_unique_id = '';
        } else if (typeof input.mediaFileId === 'string') {
          const fid = input.mediaFileId.trim();
          const allowedTypes = ['text', 'photo', 'video', 'voice', 'audio', 'document', 'sticker', 'video_note'];
          const mType = String(input.mediaType || 'photo').trim().toLowerCase();
          if (!fid) {
            batch.auto_reply_media_type = 'text';
            batch.auto_reply_file_id = '';
          } else {
            batch.auto_reply_media_type = allowedTypes.includes(mType) && mType !== 'text' ? mType : 'photo';
            batch.auto_reply_file_id = fid;
          }
        }

        if (Object.keys(batch).length > 0) {
          await setSettings(batch);
          await insertActivityLog('secretary_update', 'تنظیمات منشی خودکار از طریق وب‌اپ به‌روزرسانی شد');
        }

        return buildSecretaryState();
      },
    },
  },
});
