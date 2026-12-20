import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  OWNER_ID,
  EndpointError,
  db,
  eq,
  apiCallLog,
  fetchCallLog,
  setApiMock,
  loadEndpoints,
  loadHandlers,
  resetRuntimeState,
} from '../dev/sdk-shim/loader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const tgcloudDir = path.resolve(__dirname, '../tgcloud');

const ownerCtx = { initData: { user: { id: OWNER_ID } } };
const intruderCtx = { initData: { user: { id: 99999999 } } };

async function freshEnv(seedDemo = true) {
  const schema = await resetRuntimeState({ seedDemo });
  const endpoints = await loadEndpoints();
  const handlers = await loadHandlers();
  return { schema, endpoints, handlers };
}

function isEndpointCode(code) {
  return (err) => (err instanceof EndpointError || err?.name === 'EndpointError') && (err.code === code || err.parameters?.code === code);
}

test('owner authorization blocks non-owner callers with FORBIDDEN', async () => {
  const { endpoints } = await freshEnv();
  await assert.rejects(() => endpoints.getDashboard({}, intruderCtx), isEndpointCode('FORBIDDEN'));
  await assert.rejects(() => endpoints.systemOps({ action: 'get' }, intruderCtx), isEndpointCode('FORBIDDEN'));
});

test('secondary admins get scoped RBAC (viewer read-only, operator CRUD, admin no offsite secrets)', async () => {
  const { endpoints } = await freshEnv();

  // Owner stores real offsite credentials first
  await endpoints.systemOps(
    {
      action: 'updateSettings',
      settings: {
        offsiteMirrorEnabled: true,
        offsiteBotToken: '999888:REAL_SECRET_TOKEN',
        offsiteChatId: '-100555444333',
        offsiteWebhookUrl: 'https://secret.example/hook',
      },
    },
    ownerCtx
  );

  const added = await endpoints.systemOps(
    { action: 'addAdmin', userId: 111222333, firstName: 'دستیار', role: 'viewer' },
    ownerCtx
  );
  assert.equal(added.success, true);

  const viewerCtx = { initData: { user: { id: 111222333 } } };
  const who = await endpoints.systemOps({ action: 'whoami' }, viewerCtx);
  assert.equal(who.isOwner, false);
  assert.equal(who.role, 'viewer');

  // Viewer can read, and offsite secrets MUST be masked
  const list = await endpoints.getCustomers({}, viewerCtx);
  assert.ok(Array.isArray(list.items));
  const viewerSys = await endpoints.systemOps({ action: 'get' }, viewerCtx);
  assert.equal(viewerSys.settings.offsiteBotToken, '••••••••');
  assert.equal(viewerSys.settings.offsiteWebhookUrl, '');
  assert.equal(viewerSys.settings.offsiteChatId, '');

  // Viewer cannot mutate CRM or system state
  await assert.rejects(() => endpoints.updateCustomer({ chatId: 710248391, toggleVip: true }, viewerCtx), isEndpointCode('FORBIDDEN'));
  await assert.rejects(() => endpoints.systemOps({ action: 'cleanupNow' }, viewerCtx), isEndpointCode('FORBIDDEN'));
  await assert.rejects(() => endpoints.systemOps({ action: 'reset', scope: 'all' }, viewerCtx), isEndpointCode('FORBIDDEN'));

  // Promote to operator → CRM mutations pass, vacuum still blocked (requires admin)
  const admins = await endpoints.systemOps({ action: 'listAdmins' }, ownerCtx);
  const row = admins.items.find(a => a.userId === 111222333);
  assert.ok(row, 'created secondary admin must be listed');
  await endpoints.systemOps({ action: 'updateAdmin', id: row.id, role: 'operator' }, ownerCtx);
  const toggled = await endpoints.updateCustomer({ chatId: 710248391, toggleVip: true }, viewerCtx);
  assert.equal(toggled.success, true);
  await assert.rejects(() => endpoints.updateCustomer({ action: 'vacuum' }, viewerCtx), isEndpointCode('FORBIDDEN'));

  // Promote to secondary admin → can exportBackup (secrets masked!), CANNOT mutate offsite_* or overwrite secrets via restoreBackup
  await endpoints.systemOps({ action: 'updateAdmin', id: row.id, role: 'admin' }, ownerCtx);
  await assert.rejects(
    () => endpoints.systemOps({ action: 'updateSettings', settings: { offsiteBotToken: 'HIJACKED' } }, viewerCtx),
    isEndpointCode('FORBIDDEN')
  );
  await assert.rejects(
    () => endpoints.systemOps({ action: 'updateSettings', settings: { offsiteWebhookUrl: 'https://evil.test' } }, viewerCtx),
    isEndpointCode('FORBIDDEN')
  );
  const adminBackup = await endpoints.systemOps({ action: 'exportBackup' }, viewerCtx);
  assert.equal(adminBackup.backup.settings.offsite_bot_token, '••••••••');
  assert.equal(adminBackup.backup.settings.offsite_webhook_url, '');

  // Restoring that masked backup as secondary admin (or even as owner with SECRET_MASK) MUST preserve real token!
  await endpoints.systemOps({ action: 'restoreBackup', backup: adminBackup.backup }, viewerCtx);
  const ownerCheck = await endpoints.systemOps({ action: 'get' }, ownerCtx);
  assert.equal(ownerCheck.settings.offsiteBotToken, '999888:REAL_SECRET_TOKEN');
  assert.equal(ownerCheck.settings.offsiteWebhookUrl, 'https://secret.example/hook');

  // Removing access revokes immediately
  await endpoints.systemOps({ action: 'removeAdmin', id: row.id }, ownerCtx);
  await assert.rejects(() => endpoints.getCustomers({}, viewerCtx), isEndpointCode('FORBIDDEN'));
});

test('getDashboard returns owner stats, trends, compactTrends, system flags, and recent logs', async () => {
  const { endpoints } = await freshEnv();
  const data = await endpoints.getDashboard({}, ownerCtx);

  assert.equal(data.ownerId, OWNER_ID);
  assert.ok(data.stats.totalMessages >= 10);
  assert.ok(data.stats.totalCustomers >= 4);
  assert.ok(data.stats.totalFiles >= 5);
  assert.equal(data.system.activeConnections, 1);
  assert.ok(Array.isArray(data.recentLogs) && data.recentLogs.length > 0);
  assert.equal(data.trends.d7.length, 7);
  assert.equal(data.trends.d14.length, 14);
  assert.equal(data.trends.d30.length, 30);

  const compactDash = await endpoints.getDashboard({ compactTrends: true }, ownerCtx);
  assert.equal(compactDash.trends.d30.length, 30);
  assert.equal(compactDash.trends.d7, undefined);
  assert.equal(compactDash.trends.d14, undefined);
});

test('systemOps manages bot toggles, presets, healthCheck, briefing, group actions, backup & reset', async () => {
  const { endpoints } = await freshEnv();

  const initial = await endpoints.systemOps({ action: 'get' }, ownerCtx);
  assert.equal(initial.topics.length, 8);
  assert.equal(initial.settings.panicModeActive, false);

  const updated = await endpoints.systemOps(
    {
      action: 'updateSettings',
      settings: {
        antiWipeEnabled: false,
        antiWipeCount: 10,
        antiWipeWindowSec: 120,
        antiWipeAutoVip: false,
        reactionLoggerEnabled: false,
        autoVaultAllTimed: false,
        threatRadarEnabled: false,
        retentionDays: 14,
        deliveryMode: 'direct_only',
        autoCleanupIntervalHours: 24,
        offsiteBotToken: '123456:TEST_TOKEN',
        offsiteChatId: '-100999888777',
        offsiteWebhookUrl: 'https://mirror.example/hook',
      },
    },
    ownerCtx
  );
  assert.equal(updated.settings.antiWipeEnabled, false);
  assert.equal(updated.settings.antiWipeCount, 10);
  assert.equal(updated.settings.antiWipeWindowSec, 120);
  assert.equal(updated.settings.retentionDays, 14);
  assert.equal(updated.settings.deliveryMode, 'direct_only');
  assert.equal(updated.settings.autoCleanupIntervalHours, 24);
  assert.equal(updated.settings.offsiteBotToken, '123456:TEST_TOKEN');
  assert.equal(updated.settings.offsiteChatId, '-100999888777');

  const travel = await endpoints.systemOps({ action: 'applyPreset', preset: 'travel' }, ownerCtx);
  assert.equal(travel.success, true);
  assert.equal(travel.settings.antiWipeCount, 3);
  assert.equal(travel.settings.secretaryEnabled, true);

  const focus = await endpoints.systemOps({ action: 'applyPreset', preset: 'focus' }, ownerCtx);
  assert.equal(focus.settings.reactionLoggerEnabled, false);

  const health = await endpoints.systemOps({ action: 'healthCheck' }, ownerCtx);
  assert.equal(health.status, 'HEALTHY');
  assert.equal(health.checks.length, 4);

  const briefing = await endpoints.systemOps({ action: 'execBriefing' }, ownerCtx);
  assert.equal(briefing.success, true);
  assert.ok(briefing.summary.totalMessages >= 10);

  const unlinked = await endpoints.systemOps({ action: 'groupAction', subAction: 'unlink' }, ownerCtx);
  assert.equal(unlinked.linkedGroup, null);
  const relinked = await endpoints.systemOps(
    { action: 'groupAction', subAction: 'link', groupId: '-1003334445556', title: 'گروه تست' },
    ownerCtx
  );
  assert.equal(relinked.linkedGroup.title, 'گروه تست');

  const exported = await endpoints.systemOps({ action: 'exportBackup' }, ownerCtx);
  await endpoints.systemOps({ action: 'reset', scope: 'rules' }, ownerCtx);
  const restored = await endpoints.systemOps({ action: 'restoreBackup', backup: exported.backup }, ownerCtx);
  assert.equal(restored.success, true);
  assert.ok(restored.restoredParts >= 3);

  const resetLogs = await endpoints.systemOps({ action: 'reset', scope: 'logs' }, ownerCtx);
  assert.equal(resetLogs.success, true);

  const resetSettings = await endpoints.systemOps({ action: 'reset', scope: 'settings' }, ownerCtx);
  assert.equal(resetSettings.settings.panicModeActive, false);
  assert.equal(resetSettings.settings.antiWipeEnabled, true);
});

test('Phase 1 E2E: Panic Mode lockdown protects active customers, halts auto-reply & cleanup, and restores cleanly', async () => {
  const { schema, endpoints, handlers } = await freshEnv();
  const { cleanupOldMessages } = await import('../tgcloud/lib/domain/housekeeping.js');

  // Verify Sara (842910442) starts as non-VIP with default (null) retention
  const saraBefore = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(Boolean(saraBefore.isVip), false);
  assert.equal(saraBefore.retentionDays, null);

  // Activate Panic Mode via real systemOps
  const locked = await endpoints.systemOps(
    { action: 'updateSettings', settings: { panicModeActive: true } },
    ownerCtx
  );
  assert.equal(locked.settings.panicModeActive, true);
  assert.equal(locked.settings.secretaryEnabled, false);

  // Active non-VIP customer Sara MUST now be elevated to VIP + retentionDays=0
  const saraDuring = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(Boolean(saraDuring.isVip), true);
  assert.equal(saraDuring.retentionDays, 0);

  // Cleanup MUST skip deletions while panic mode is active
  const cleanRes = await cleanupOldMessages();
  assert.equal(cleanRes.skippedPanic, true);
  assert.equal(cleanRes.deletedMessages, 0);

  // Incoming business message matching auto FAQ ('آدرس') MUST NOT auto-reply during panic mode
  apiCallLog.length = 0;
  await handlers.business_message(
    {
      business_connection_id: 'bc_live_primary_01',
      message_id: 5101,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
      from: { id: 842910442, first_name: 'سارا', last_name: 'محمدی' },
      text: 'آدرس دفتر کجاست؟',
    },
    { update: { update_id: 77001 } }
  );
  const businessReplies = apiCallLog.filter(c => c.method === 'sendMessage' && c.params?.business_connection_id === 'bc_live_primary_01');
  assert.equal(businessReplies.length, 0, 'Panic mode must suppress outbound business auto-replies & auto-FAQ');

  // Resolve Panic Mode → Sara's original VIP=false & retentionDays=null MUST be restored
  const resolved = await endpoints.systemOps(
    { action: 'updateSettings', settings: { panicModeActive: false } },
    ownerCtx
  );
  assert.equal(resolved.settings.panicModeActive, false);
  const saraAfter = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(Boolean(saraAfter.isVip), false);
  assert.equal(saraAfter.retentionDays, null);
});

test('Phase 1 & 2 E2E: Zero-SSRF threat radar, sdk/cache spam flood, lastIdentityCheck fix & update_id idempotency', async () => {
  const { schema, handlers } = await freshEnv();
  const nowSec = Math.floor(Date.now() / 1000);

  // 1. Force customer 842910442's lastIdentityCheck to 45 minutes ago so live profile check MUST fire once
  await db.update(schema.customerProfiles)
    .set({ lastIdentityCheck: nowSec - 2700 })
    .where(eq(schema.customerProfiles.chatId, 842910442))
    .run();

  let getChatCalls = 0;
  let getPhotosCalls = 0;
  setApiMock('getChat', (params) => {
    if (Number(params.chat_id) === 842910442) getChatCalls++;
    return { id: Number(params.chat_id), type: 'private', first_name: 'سارا', last_name: 'محمدی', bio: 'بیو جدید تست' };
  });
  setApiMock('getUserProfilePhotos', (params) => {
    if (Number(params.user_id) === 842910442) getPhotosCalls++;
    return { total_count: 1, photos: [[{ file_id: 'pf_new_1', file_unique_id: 'pfu_new_1' }]] };
  });

  // Send message containing IP logger URL — MUST flag threat with ZERO outbound fetch() calls!
  fetchCallLog.length = 0;
  const threatMsg = {
    business_connection_id: 'bc_live_primary_01',
    message_id: 6001,
    date: nowSec,
    chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
    from: { id: 842910442, first_name: 'سارا', last_name: 'محمدی' },
    text: 'لطفاً این لینک را باز کنید https://iplogger.org/abc123',
  };
  await handlers.business_message(threatMsg, { update: { update_id: 88001 } });

  assert.equal(fetchCallLog.length, 0, 'Threat radar must NEVER issue outbound SSRF fetch() requests');
  assert.equal(getChatCalls, 1, 'Live getChat must fire when lastIdentityCheck is stale (>30m)');
  assert.equal(getPhotosCalls, 1, 'Live getUserProfilePhotos must fire in parallel with getChat');

  const saraAfterThreat = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.ok(Array.isArray(saraAfterThreat.tags) && saraAfterThreat.tags.includes('مشکوک'), 'IP logger URL must tag customer مشکوک');
  assert.equal(saraAfterThreat.bio, 'بیو جدید تست', 'Bio change must be detected and persisted');
  const msgCountAfterFirst = saraAfterThreat.totalMessages;

  // 2. Webhook idempotency: replaying exact same update_id MUST NOT double-count
  await handlers.business_message(threatMsg, { update: { update_id: 88001 } });
  const saraAfterReplay = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(saraAfterReplay.totalMessages, msgCountAfterFirst, 'Duplicate update_id must be ignored idempotently');

  // 3. Spam Flood Radar via sdk/cache: 5 repeated rapid messages within 60s MUST tag customer 'اسپم'
  //    AND subsequent messages within 30m MUST NOT re-invoke getChat (throttle honored)
  for (let i = 0; i < 5; i++) {
    await handlers.business_message(
      {
        business_connection_id: 'bc_live_primary_01',
        message_id: 6010 + i,
        date: nowSec + i + 1,
        chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
        from: { id: 842910442, first_name: 'سارا', last_name: 'محمدی' },
        text: 'پیام تبلیغاتی تکراری جهت تست رادار ضداسپم',
      },
      { update: { update_id: 88010 + i } }
    );
  }
  assert.equal(getChatCalls, 1, 'getChat must remain throttled within 30 minutes');
  const saraAfterFlood = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.ok(saraAfterFlood.tags.includes('اسپم'), '5 rapid repeated messages must trigger sdk/cache spam radar and tag اسپم');

  // 4. deleted_business_messages idempotency
  const delBefore = saraAfterFlood.totalDeleted || 0;
  const delPayload = {
    business_connection_id: 'bc_live_primary_01',
    chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
    message_ids: [6001],
  };
  await handlers.deleted_business_messages(delPayload, { update: { update_id: 88999 } });
  await handlers.deleted_business_messages(delPayload, { update: { update_id: 88999 } }); // duplicate delivery!
  const saraAfterDel = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(saraAfterDel.totalDeleted, delBefore + 1, 'Duplicate deleted_business_messages update_id must not double-increment');
});

test('faqOps supports full CRUD and mode toggling with cache invalidation', async () => {
  const { endpoints } = await freshEnv();

  const list = await endpoints.faqOps({ action: 'list' }, ownerCtx);
  assert.ok(list.total >= 3);

  const created = await endpoints.faqOps(
    { action: 'create', keyword: 'گارانتی', replyText: 'تمامی محصولات دارای ۱۲ ماه گارانتی هستند.', mode: 'auto' },
    ownerCtx
  );
  assert.equal(created.success, true);

  const toggled = await endpoints.faqOps({ action: 'toggle', id: created.item.id }, ownerCtx);
  assert.equal(toggled.isEnabled, false);

  const modeSwitched = await endpoints.faqOps({ action: 'toggleMode', id: created.item.id }, ownerCtx);
  assert.equal(modeSwitched.mode, 'ask');

  const deleted = await endpoints.faqOps({ action: 'delete', id: created.item.id }, ownerCtx);
  assert.equal(deleted.success, true);
});

test('getCustomers & updateCustomer: dossier, VIP/mute/mirror/shield/tags/notes/pipeline, replies, vault, reminders, HTML export & purge', async () => {
  const { schema, endpoints } = await freshEnv();

  const vipOnly = await endpoints.getCustomers({ filter: 'vip' }, ownerCtx);
  assert.ok(vipOnly.items.length >= 2);
  const first = vipOnly.items.find(c => c.chatId === 710248391);
  assert.ok(first);
  assert.ok(Array.isArray(first.tags));
  assert.equal(first.recentMessages, undefined, 'Light list must omit heavy recentMessages');
  assert.equal(first.analytics, undefined, 'Light list must omit heavy analytics');

  const dossier = await endpoints.getCustomers({ action: 'getDetail', chatId: 710248391 }, ownerCtx);
  assert.ok(dossier.customer);
  assert.ok(Array.isArray(dossier.customer.identityHistory) && dossier.customer.identityHistory.length >= 1);
  assert.ok(Array.isArray(dossier.customer.recentMessages) && dossier.customer.recentMessages.length >= 1);
  assert.ok('editCount' in dossier.customer.recentMessages[0]);
  assert.equal(dossier.customer.analytics.dayPct + dossier.customer.analytics.nightPct, 100);

  // Mutations
  const updated = await endpoints.updateCustomer(
    {
      chatId: 710248391,
      toggleVip: true,
      toggleIgnore: true,
      toggleMirror: true,
      toggleAntiWipe: true,
      retentionDays: 30,
      toggleTag: 'تست_جدید',
      notes: 'یادداشت آزمایشی',
      pipelineStage: 'pending_payment',
    },
    ownerCtx
  );
  assert.equal(updated.success, true);
  assert.equal(updated.customer.isIgnored, true);
  assert.equal(updated.customer.retentionDays, 30);
  assert.equal(updated.customer.pipelineStage, 'pending_payment');
  assert.ok(updated.customer.tags.includes('تست_جدید'));

  // Reminders CRUD
  const initialCount = dossier.customer.reminders.length;
  const addedRem = await endpoints.updateCustomer(
    { action: 'addReminder', chatId: 710248391, text: 'تماس تایید ارسال <script>alert(1)</script>', offsetSec: 3600 },
    ownerCtx
  );
  assert.equal(addedRem.success, true);
  assert.equal(addedRem.reminders.length, initialCount + 1);
  const remId = addedRem.reminder.id;

  const snoozed = await endpoints.updateCustomer({ action: 'snoozeReminder', chatId: 710248391, reminderId: remId, offsetSec: 7200 }, ownerCtx);
  assert.equal(snoozed.reminder.status, 'pending');
  assert.ok(snoozed.reminder.remindAt > addedRem.reminder.remindAt);
  const completed = await endpoints.updateCustomer({ action: 'completeReminder', chatId: 710248391, reminderId: remId }, ownerCtx);
  assert.equal(completed.reminder.status, 'dismissed');
  const deletedRem = await endpoints.updateCustomer({ action: 'deleteReminder', chatId: 710248391, reminderId: remId }, ownerCtx);
  assert.equal(deletedRem.reminders.length, initialCount);

  // ensureCustomer + sendDirectReply + selfDestructSec + vaultMessage
  const ensured = await endpoints.updateCustomer({ action: 'ensureCustomer', chatId: 99112233, name: 'مشتری جدید' }, ownerCtx);
  assert.equal(ensured.success, true);
  assert.equal(ensured.created, true);

  const replied = await endpoints.updateCustomer(
    { action: 'sendDirectReply', chatId: 710248391, text: 'تست امن <script>xss()</script>', selfDestructSec: 30 },
    ownerCtx
  );
  assert.equal(replied.success, true);
  assert.equal(replied.selfDestructSec, 30);
  const queuedDel = await db.select().from(schema.scheduledDeletions).where(eq(schema.scheduledDeletions.chatId, 710248391)).all();
  assert.ok(queuedDel.some(d => d.status === 'pending'));

  const targetArch = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 1001)).get();
  const vaultRes = await endpoints.updateCustomer({ action: 'vaultMessage', chatId: 710248391, dbId: targetArch.id }, ownerCtx);
  assert.equal(vaultRes.success, true);
  assert.equal(vaultRes.alreadyVaulted, false);
  const vaultRepeat = await endpoints.updateCustomer({ action: 'vaultMessage', chatId: 710248391, dbId: targetArch.id }, ownerCtx);
  assert.equal(vaultRepeat.alreadyVaulted, true);

  // Safe HTML export (escapes XSS)
  const exp = await endpoints.updateCustomer({ action: 'exportChatHtml', chatId: 710248391, lang: 'fa' }, ownerCtx);
  assert.equal(exp.success, true);
  assert.match(exp.filename, /^chat-710248391-\d{4}-\d{2}-\d{2}\.html$/);
  assert.ok(exp.html.includes('dir="rtl"'));
  assert.ok(!exp.html.includes('<script>xss()</script>'));
  assert.ok(exp.html.includes('&lt;script&gt;xss()&lt;/script&gt;'));

  // Granular management: connection override, message delete, identity entry delete, pv backup, purge
  const connRes = await endpoints.updateCustomer({ action: 'setConnectionId', chatId: 710248391, connectionId: 'bc_override_test' }, ownerCtx);
  assert.equal(connRes.connectionId, 'bc_override_test');

  await endpoints.updateCustomer({ action: 'deleteMessage', chatId: 710248391, messageId: 1002 }, ownerCtx);
  const idEntry = dossier.customer.identityHistory[0];
  await endpoints.updateCustomer({ action: 'deleteIdentityEntry', chatId: 710248391, entryId: idEntry.id }, ownerCtx);
  const pvBackup = await endpoints.updateCustomer({ action: 'runPvBackup', chatId: 710248391 }, ownerCtx);
  assert.equal(pvBackup.success, true);

  const purged = await endpoints.updateCustomer({ chatId: 710248391, action: 'purgeCustomer' }, ownerCtx);
  assert.equal(purged.success, true);
  assert.equal(purged.customer.totalMessages, 0);
});

test('macroOps, getMacros, secretaryOps (with DND & media), and watchlistOps work end-to-end', async () => {
  const { endpoints } = await freshEnv();

  const created = await endpoints.macroOps(
    { action: 'create', trigger: 'تخفیف', title: 'کد تخفیف', content: 'کد شما: SAVE20' },
    ownerCtx
  );
  assert.equal(created.item.trigger, '!تخفیف');

  // Secondary viewer blocked on getMacros toggleId
  await endpoints.systemOps({ action: 'addAdmin', userId: 555666777, firstName: 'مشاهده‌گر', role: 'viewer' }, ownerCtx);
  const viewerCtx = { initData: { user: { id: 555666777 } } };
  const macroList = await endpoints.getMacros({}, viewerCtx);
  assert.ok(macroList.items.length > 0);
  await assert.rejects(() => endpoints.getMacros({ toggleId: macroList.items[0].id }, viewerCtx), isEndpointCode('FORBIDDEN'));

  const sec = await endpoints.secretaryOps(
    { action: 'update', isEnabled: true, mode: 'day', cooldownMin: 45, bypassVip: false, text: 'پاسخ آزمایشی', dndMinutes: 30, mediaType: 'voice', mediaFileId: 'fid_voice_123' },
    ownerCtx
  );
  assert.equal(sec.mode, 'day');
  assert.equal(sec.cooldownMin, 45);
  assert.ok(sec.dndRemainingSec > 1700);
  assert.equal(sec.autoReplyMedia?.mediaType, 'voice');
  assert.equal(sec.autoReplyMedia?.fileId, 'fid_voice_123');

  const secCleared = await endpoints.secretaryOps({ action: 'update', clearMedia: true, dndMinutes: 0 }, ownerCtx);
  assert.equal(secCleared.autoReplyMedia, null);
  assert.equal(secCleared.dndRemainingSec, 0);

  const added = await endpoints.watchlistOps({ action: 'add', keyword: '#فوری_تست' }, ownerCtx);
  assert.equal(added.item.keyword, 'فوری_تست');
  const edited = await endpoints.watchlistOps({ action: 'update', id: added.item.id, keyword: 'خیلی_فوری' }, ownerCtx);
  assert.equal(edited.newKeyword, 'خیلی_فوری');
  await assert.rejects(() => endpoints.watchlistOps({ action: 'add', keyword: 'خیلی_فوری' }, ownerCtx), isEndpointCode('CONFLICT'));
});

test('archiveOps (search, Persian normalization, includeCustomers:false, vault) & vaultMedia preview work end-to-end', async () => {
  const { endpoints } = await freshEnv();

  const allRes = await endpoints.archiveOps({ action: 'search' }, ownerCtx);
  assert.ok(allRes.total >= 10);
  assert.ok(allRes.counts.deleted >= 2);
  assert.ok(allRes.counts.edited >= 2);
  assert.ok(allRes.counts.timed >= 4);
  assert.ok(Array.isArray(allRes.customers) && allRes.customers.length > 0);

  // Pagination optimization: includeCustomers: false omits customer dropdown dump
  const lightPage = await endpoints.archiveOps({ action: 'search', includeCustomers: false, page: 1, limit: 5 }, ownerCtx);
  assert.equal(lightPage.customers, undefined);

  const deletedOnly = await endpoints.archiveOps({ action: 'search', status: 'deleted' }, ownerCtx);
  assert.equal(deletedOnly.total, allRes.counts.deleted);
  assert.ok(deletedOnly.items.every(i => i.isDeleted || i.status === 'deleted'));

  // Persian query normalization
  const searchRes = await endpoints.archiveOps({ action: 'search', query: 'اصفهان' }, ownerCtx);
  assert.ok(searchRes.total >= 2);
  assert.ok(searchRes.items.every(i => i.chatId === 883420119));

  const vaultAll = await endpoints.archiveOps({ action: 'vault' }, ownerCtx);
  assert.ok(vaultAll.stats.total >= 5);
  assert.ok(vaultAll.stats.photo >= 2);
  assert.ok(vaultAll.stats.video >= 1);
  assert.ok(vaultAll.stats.totalBytes > 0);
  assert.ok(vaultAll.items.every(i => i.isProtectedOrTimed));

  const vaultPhotos = await endpoints.archiveOps({ action: 'vault', mediaType: 'photo' }, ownerCtx);
  assert.equal(vaultPhotos.total, vaultAll.stats.photo);
  assert.ok(vaultPhotos.items.every(i => i.mediaType === 'photo'));

  // vaultMedia inline preview returns real base64 PNG dataUrl
  const preview = await endpoints.vaultMedia({ id: vaultPhotos.items[0].id }, ownerCtx);
  assert.equal(preview.mediaType, 'photo');
  assert.ok(preview.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.ok(preview.size > 0);
});

test('ownerOps enforces strict OWNER_ID isolation & manages connections, logs, queues, radar, reminders, raw DB & counter sync', async () => {
  const { schema, endpoints } = await freshEnv();
  const nowSec = Math.floor(Date.now() / 1000);

  // 1. Secondary admin (even role=admin) MUST be blocked from ownerOps
  await endpoints.systemOps({ action: 'addAdmin', userId: 222333444, firstName: 'سوپرادمین دوم', role: 'admin' }, ownerCtx);
  const secondaryAdminCtx = { initData: { user: { id: 222333444 } } };
  for (const deniedCtx of [intruderCtx, secondaryAdminCtx]) {
    for (const action of ['connectionsList', 'activityLogsList', 'settingsList', 'tablesSummary', 'spamRadarList']) {
      await assert.rejects(() => endpoints.ownerOps({ action }, deniedCtx), isEndpointCode('FORBIDDEN'));
    }
  }

  // 2. Seed extra connections, spam radar, scheduled deletions, reminders directly in SQLite
  await db.insert(schema.businessConnections).values([
    { connectionId: 'bc_backup_secondary_2', userId: OWNER_ID, userChatId: OWNER_ID, canReply: true, isEnabled: true, updatedAt: new Date((nowSec - 100) * 1000) },
    { connectionId: 'bc_stale_disabled_3', userId: OWNER_ID, userChatId: OWNER_ID, canReply: false, isEnabled: false, updatedAt: new Date((nowSec - 400) * 1000) },
  ]).run();
  await db.insert(schema.spamRadarState).values({ chatId: 710248391, hits: [nowSec - 10, nowSec - 5, nowSec - 2], lastAlertAt: nowSec - 2, updatedAt: nowSec - 2 }).run();
  await db.insert(schema.scheduledDeletions).values({ chatId: 710248391, connectionId: 'bc_live_primary_01', messageId: 9991, deleteAt: nowSec - 30, status: 'pending', createdAt: new Date((nowSec - 60) * 1000) }).run();
  await db.insert(schema.customerReminders).values({ chatId: 710248391, creatorId: OWNER_ID, remindAt: nowSec + 3600, text: 'پیگیری فاکتور مالک', status: 'pending', createdAt: new Date((nowSec - 10) * 1000) }).run();

  // Connections lifecycle
  const list = await endpoints.ownerOps({ action: 'connectionsList' }, ownerCtx);
  assert.equal(list.totalCount, 3);
  assert.equal(list.activeCount, 2);
  const target = list.items.find(c => c.connectionId === 'bc_backup_secondary_2');
  const promoted = await endpoints.ownerOps({ action: 'connectionUpdate', id: target.id, setPrimary: true }, ownerCtx);
  assert.equal(promoted.primaryConnectionId, 'bc_backup_secondary_2');

  const verified = await endpoints.ownerOps({ action: 'connectionsVerify' }, ownerCtx);
  assert.equal(verified.verifiedCount, 3);
  assert.equal(verified.liveActiveCount, 2);
  assert.equal(verified.liveDisabledCount, 1);

  const pruned = await endpoints.ownerOps({ action: 'connectionsPrune' }, ownerCtx);
  assert.equal(pruned.removedCount, 1);
  assert.equal(pruned.totalCount, 2);

  await endpoints.ownerOps({ action: 'connectionUpdate', id: target.id, isEnabled: false }, ownerCtx);
  const delConn = await endpoints.ownerOps({ action: 'connectionDelete', id: target.id, reassign: true }, ownerCtx);
  assert.equal(delConn.totalCount, 1);

  // Logs, scheduled deletions, spam radar, reminders, raw settings + DND
  const logs = await endpoints.ownerOps({ action: 'activityLogsList', page: 1, pageSize: 10 }, ownerCtx);
  assert.ok(logs.items.length > 0 && Array.isArray(logs.types));
  await endpoints.ownerOps({ action: 'activityLogDelete', id: logs.items[0].id }, ownerCtx);

  const qList = await endpoints.ownerOps({ action: 'scheduledDeletionsList', status: 'pending' }, ownerCtx);
  assert.ok(qList.counts.pending >= 1);
  await endpoints.ownerOps({ action: 'scheduledDeletionsRun' }, ownerCtx);
  const qDone = await endpoints.ownerOps({ action: 'scheduledDeletionsList', status: 'done' }, ownerCtx);
  assert.ok(qDone.items.some(i => i.messageId === 9991));
  const prunedQ = await endpoints.ownerOps({ action: 'scheduledDeletionsPrune' }, ownerCtx);
  assert.ok(prunedQ.removedCount >= 1);

  const radar = await endpoints.ownerOps({ action: 'spamRadarList' }, ownerCtx);
  assert.equal(radar.total, 1);
  assert.equal(radar.items[0].hitsCount, 3);
  await endpoints.ownerOps({ action: 'spamRadarClear', chatId: 710248391 }, ownerCtx);
  assert.equal((await endpoints.ownerOps({ action: 'spamRadarList' }, ownerCtx)).total, 0);

  const rems = await endpoints.ownerOps({ action: 'remindersList', status: 'all' }, ownerCtx);
  const targetRem = rems.items.find(r => r.text === 'پیگیری فاکتور مالک');
  assert.ok(targetRem);
  await endpoints.ownerOps({ action: 'reminderAction', id: targetRem.id, reminderAction: 'snooze', offsetSec: 1800 }, ownerCtx);
  await endpoints.ownerOps({ action: 'reminderAction', id: targetRem.id, reminderAction: 'complete' }, ownerCtx);
  await endpoints.ownerOps({ action: 'reminderAction', id: targetRem.id, reminderAction: 'delete' }, ownerCtx);

  const dndOn = await endpoints.ownerOps({ action: 'setDnd', minutes: 45 }, ownerCtx);
  assert.ok(dndOn.dndRemainingSec > 2000);
  await endpoints.ownerOps({ action: 'settingsSet', key: 'custom_owner_note', value: 'v1' }, ownerCtx);
  const rawSettings = await endpoints.ownerOps({ action: 'settingsList' }, ownerCtx);
  assert.ok(rawSettings.items.some(k => k.key === 'custom_owner_note' && k.value === 'v1'));
  await endpoints.ownerOps({ action: 'settingsDelete', key: 'custom_owner_note' }, ownerCtx);
  await endpoints.ownerOps({ action: 'setDnd', off: true }, ownerCtx);

  // Raw tables (MUST return real non-zero row counts!) + dailyStatsRebuild + syncCustomerCounters
  const tables = await endpoints.ownerOps({ action: 'tablesSummary' }, ownerCtx);
  assert.equal(tables.tables.length, 15);
  const msgTbl = tables.tables.find((t) => t.name === 'business_messages');
  const custTbl = tables.tables.find((t) => t.name === 'customer_profiles');
  assert.ok(msgTbl && msgTbl.rows > 0, 'tablesSummary must report real non-zero business_messages row count');
  assert.ok(custTbl && custTbl.rows > 0, 'tablesSummary must report real non-zero customer_profiles row count');
  const rawRows = await endpoints.ownerOps({ action: 'tableRows', table: 'customer_profiles', limit: 5, offset: 0 }, ownerCtx);
  assert.ok(rawRows.rows.length > 0 && rawRows.total >= rawRows.rows.length);

  // Seed a pre-retention historical daily_stats row (60 days ago) and verify dailyStatsRebuild preserves it!
  await db.insert(schema.dailyStats).values({
    date: '2025-01-15',
    messages: 420,
    edits: 12,
    deleted: 9,
    vaulted: 3,
    newCustomers: 5,
    bytes: 102400,
  }).onConflictDoNothing().run();

  const rebuilt = await endpoints.ownerOps({ action: 'dailyStatsRebuild' }, ownerCtx);
  assert.equal(rebuilt.success, true);
  assert.ok(rebuilt.daysCount >= 2);
  const preservedOld = await db.select().from(schema.dailyStats).where(eq(schema.dailyStats.date, '2025-01-15')).get();
  assert.equal(preservedOld?.messages, 420, 'dailyStatsRebuild must preserve pre-retention historical daily_stats days');

  await db.update(schema.customerProfiles).set({ totalMessages: 99999, totalDeleted: 8888 }).where(eq(schema.customerProfiles.chatId, 710248391)).run();
  const syncRes = await endpoints.ownerOps({ action: 'syncCustomerCounters' }, ownerCtx);
  assert.equal(syncRes.success, true);
  assert.ok(syncRes.updatedCount >= 1);
  const repaired = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 710248391)).get();
  assert.equal(repaired.totalMessages, 4);
  assert.equal(repaired.totalDeleted, 1);
});

test('architectural & security invariants: zero cycles in tgcloud DAG, zero slash commands, zero SSRF/setTimeout, sdk/db rules', () => {
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  }
  walk(tgcloudDir);
  assert.ok(files.length >= 45, `expected modular tgcloud files, found ${files.length}`);

  // 1. Build import graph & assert ZERO missing imports and ZERO circular dependencies
  const graph = new Map();
  const importRe = /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const deps = [];
    for (const m of src.matchAll(importRe)) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      assert.ok(spec.endsWith('.js'), `Relative import in ${path.relative(tgcloudDir, file)} must end with .js: ${spec}`);
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(fs.existsSync(target), `Missing import target ${spec} from ${path.relative(tgcloudDir, file)}`);
      deps.push(target);
    }
    graph.set(file, deps);

    // 2. TGCloud SDK DB invariants
    assert.ok(!/\.returning\([^)]*(?:\{[\s\S]*?\})?[^)]*\)\s*\.(?:get|all)\s*\(/m.test(src), `${file} must not chain .get()/.all() after .returning()`);
    for (const selMatch of src.matchAll(/db\.select\(\{([\s\S]*?)\}\)/g)) {
      assert.ok(!/^\s*all\s*:/m.test(selMatch[1]), `${file} must not use SQL reserved keyword 'all' as db.select alias`);
    }
    const rel = path.relative(tgcloudDir, file).replace(/\\/g, '/');
    if (rel !== 'lib/core/time.js' && rel !== 'lib/export/htmlReport.js') {
      assert.ok(!/\bsetTimeout\s*\(/.test(src), `${rel} must not rely on unguarded serverless setTimeout()`);
    }
  }

  // DFS cycle detector
  const state = new Map();
  const cycles = [];
  function dfs(node, stack) {
    state.set(node, 1);
    stack.push(node);
    for (const nxt of graph.get(node) || []) {
      if (state.get(nxt) === 1) {
        cycles.push(stack.slice(stack.indexOf(nxt)).concat(nxt).map(p => path.relative(tgcloudDir, p)).join(' -> '));
      } else if (!state.get(nxt)) {
        dfs(nxt, stack);
      }
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const f of files) {
    if (!state.get(f)) dfs(f, []);
  }
  assert.deepEqual(cycles, [], `Circular dependencies detected in tgcloud/: ${cycles.join('; ')}`);

  // 3. Schema, Bot pure-button hub, and Zero-SSRF threat radar invariants
  const schemaSrc = fs.readFileSync(path.join(tgcloudDir, 'schema.js'), 'utf8');
  assert.ok(!schemaSrc.includes('.references(') && !schemaSrc.includes('foreignKey('), 'schema.js must not use SQLite FKs');

  const threatsSrc = fs.readFileSync(path.join(tgcloudDir, 'lib/domain/threats.js'), 'utf8');
  assert.ok(!/\bfetch\s*\(/.test(threatsSrc), 'threats.js must never call fetch() (SSRF/IP-logger vulnerability)');

  const messageSrc = fs.readFileSync(path.join(tgcloudDir, 'handlers/message.js'), 'utf8');
  const bizMsgSrc = fs.readFileSync(path.join(tgcloudDir, 'handlers/business_message.js'), 'utf8');
  const callbackSrc = fs.readFileSync(path.join(tgcloudDir, 'handlers/callback_query.js'), 'utf8');
  assert.ok(messageSrc.includes('/start') && messageSrc.includes('buildOwnerReplyKeyboard') && messageSrc.includes('renderBotControlHub'));
  for (const removedCmd of ['/help', '/search', '/stats', '/remind', '/vip', '/mute', '/tag', '/purge', '/setreplymedia', '/connections', '/settings', '/backup', '/reset', '/vault', '/macro', '/faqs']) {
    assert.ok(!messageSrc.includes(`cmd === '${removedCmd}'`), `slash command ${removedCmd} must stay removed`);
  }
  for (const removedStealth of ['!del', '!backup', '!save', '!addmacro', '!pad', '!addfaq', '!note']) {
    assert.ok(!bizMsgSrc.includes(removedStealth), `stealth command ${removedStealth} must stay removed`);
  }
  for (const expectedCb of ['faq_send:', 'u_rem_done:', 'u_rem_snooze:', 'bot_panel:', 'bot_toggle:', 'bot_cust:', 'sec_setmedia', 'sec_clearmedia', 'conn_refresh', 'conn_verify', 'conn_prune', 'conn_primary:', 'conn_toggle:', 'conn_del:']) {
    assert.ok(callbackSrc.includes(expectedCb), `callback_query.js must handle ${expectedCb}`);
  }
});

test('local HTTP server serves real tgcloud endpoints, enforces 403 for intruders, and returns 404 for missing static assets', async () => {
  const { createApp } = await import('../server.js');
  const app = await createApp({ seedDemo: true });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    // 1. Unauthenticated browser request (NO Authorization: tma) MUST be rejected with 403!
    const noTmaRes = await fetch(`${base}/api/systemOps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'whoami' }),
    });
    assert.equal(noTmaRes.status, 403, 'External browser requests without Telegram initData must get 403');

    // 2. Valid Owner Telegram Mini App initData succeeds with 200
    const ownerInit = new URLSearchParams({ user: JSON.stringify({ id: OWNER_ID, first_name: 'Owner' }) }).toString();
    const whoRes = await fetch(`${base}/api/systemOps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `tma ${ownerInit}` },
      body: JSON.stringify({ action: 'whoami' }),
    });
    assert.equal(whoRes.status, 200);
    const whoJson = await whoRes.json();
    assert.equal(whoJson.result.isOwner, true);
    assert.equal(whoJson.result.userId, OWNER_ID);

    // 3. Intruder tma initData rejected with 403
    const badInit = new URLSearchParams({ user: JSON.stringify({ id: 99999999 }) }).toString();
    const denyRes = await fetch(`${base}/api/getDashboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `tma ${badInit}` },
      body: JSON.stringify({}),
    });
    assert.equal(denyRes.status, 403);

    // 4. Index page hides #app-root by default, leaks zero OWNER_ID, and has zero inline handlers
    const idxRes = await fetch(`${base}/`);
    assert.equal(idxRes.status, 200);
    assert.match(idxRes.headers.get('content-type') || '', /html/);
    assert.match(idxRes.headers.get('cache-control') || '', /no-cache/);
    const idxHtml = await idxRes.text();
    assert.ok(!/\bon(click|change|input|keydown)=/i.test(idxHtml), 'dist/index.html must contain ZERO inline event handlers');
    assert.ok(/id="app-root"[^>]*style="display:\s*none;?"/i.test(idxHtml), '#app-root must be hidden by default before TMA auth');
    assert.ok(!idxHtml.includes(String(OWNER_ID)), 'Static index.html must not leak OWNER_ID to external browsers');
    const jsMatch = idxHtml.match(/src="(\/assets\/main-[A-Z0-9]+\.js)"/);
    const cssMatch = idxHtml.match(/href="(\/assets\/style-[A-Z0-9]+\.css)"/);
    assert.ok(jsMatch && cssMatch, 'dist/index.html must reference content-hashed main JS and style CSS');

    const jsRes = await fetch(`${base}${jsMatch[1]}`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);
    assert.match(jsRes.headers.get('cache-control') || '', /immutable/);
    assert.ok((await jsRes.text()).length > 2000);

    const cssRes = await fetch(`${base}${cssMatch[1]}`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /css/);
    assert.match(cssRes.headers.get('cache-control') || '', /immutable/);
    assert.ok((await cssRes.text()).length > 5000);

    const missingRes = await fetch(`${base}/nonexistent-script.js`);
    assert.equal(missingRes.status, 404);
    const missingBody = await missingRes.text();
    assert.ok(!missingBody.trimStart().startsWith('<'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('RTL formatting, Jalali calendar, clean PV links (zero @username tags & zero owner self-tagging)', async () => {
  const fmt = await import('../tgcloud/lib/core/format.js');
  const time = await import('../tgcloud/lib/core/time.js');

  // 1. RTL mark injection on every non-empty line & inside blockquote, idempotent
  const sample = '🗑 <b>حذف</b>\nNeil sent #123\n<blockquote expandable>Hello world</blockquote>';
  const rtl = fmt.formatRtlHtml(sample);
  const lines = rtl.split('\n');
  assert.ok(lines[0].startsWith(fmt.RLM), 'Line 1 starts with RLM');
  assert.ok(lines[1].startsWith(fmt.RLM), 'Latin line starts with RLM');
  assert.ok(lines[2].startsWith('<blockquote expandable>' + fmt.RLM), 'Blockquote content starts with RLM');
  assert.equal(fmt.formatRtlHtml(rtl), rtl, 'formatRtlHtml must be idempotent');

  // 2. Jalali calendar accuracy
  assert.deepEqual(time.gregorianToJalali(2026, 3, 21), { jy: 1405, jm: 1, jd: 1 });
  assert.deepEqual(time.gregorianToJalali(2026, 12, 17), { jy: 1405, jm: 9, jd: 26 });
  assert.deepEqual(time.gregorianToJalali(2025, 3, 20), { jy: 1403, jm: 12, jd: 30 });
  time.setCalendarJalaliMode(true);
  const jalStr = time.formatDateOnly(Math.floor(Date.UTC(2026, 11, 17, 10, 0, 0) / 1000), { raw: true });
  assert.equal(jalStr, '1405/09/26');

  // 3. Clean PV links: t.me/username (zero @mention!), tg://user?id fallback, plain "شما" for OWNER_ID
  const linkWithUser = fmt.formatPvLink({ id: 777111, first_name: 'Ali', username: 'ali_dev' });
  assert.equal(linkWithUser, '<a href="https://t.me/ali_dev">Ali</a>');
  assert.ok(!linkWithUser.includes('@'), 'Must NEVER emit @username tag');
  assert.ok(!linkWithUser.includes('777111'), 'Must hide numeric ID by default');

  const linkNoUser = fmt.formatPvLink({ id: 777222, first_name: 'Sara' });
  assert.equal(linkNoUser, '<a href="tg://user?id=777222">Sara</a>');
  assert.ok(!linkNoUser.includes('@'));

  const ownerLink = fmt.formatPvLink({ id: OWNER_ID, first_name: 'Owner', username: 'owner_tag' });
  assert.equal(ownerLink, '<b>شما</b>', 'Must NEVER tag or mention OWNER_ID');

  // 4. Zero-duplication participant header & legacy HTML stripping
  const custLine = fmt.formatLogParticipant({ id: 777111, first_name: 'Ali', username: 'ali_dev' }, { id: 777111, first_name: 'Ali', username: 'ali_dev' });
  assert.equal((custLine.match(/Ali/g) || []).length, 1, 'Customer name must appear ONCE (no sender · chat duplication)');
  const ownerOutLine = fmt.formatLogParticipant({ id: OWNER_ID, first_name: 'Owner' }, { id: 777111, first_name: 'Ali', username: 'ali_dev' });
  assert.ok(ownerOutLine.includes('<b>شما</b>') && ownerOutLine.includes('https://t.me/ali_dev'));

  const stripped = fmt.stripLegacyFromName('<a href="tg://user?id=123">Neil</a> (@neil_x) [<code>123</code>]\n📥 دریافتی');
  assert.equal(stripped, 'Neil');
});

test('Handlers & panels emit RTL, zero @username group mentions, zero supergroup web_app buttons, and clean activity_logs', async () => {
  const { schema, handlers } = await freshEnv();
  const { renderUserPanel, renderBotControlHub, renderQuickModulesPanel } = await import('../tgcloud/lib/telegram/panels.js');
  const { scanCustomerIdentity } = await import('../tgcloud/lib/domain/identity.js');

  const logStart = apiCallLog.length;

  // Trigger identity change + message edit + message delete for a customer with @username
  await scanCustomerIdentity(991001, { id: 991001, first_name: 'Nima', username: 'nima_test' }, { id: 991001, first_name: 'Nima', username: 'nima_test' }, 'bc_live_primary_01', { forceLive: false });
  await handlers.business_message({
    business_connection_id: 'bc_live_primary_01',
    message_id: 5001,
    date: Math.floor(Date.now() / 1000),
    chat: { id: 991001, type: 'private', first_name: 'Nima', username: 'nima_test' },
    from: { id: 991001, first_name: 'Nima', username: 'nima_test' },
    text: 'متن اولیه تست',
  }, { update: { update_id: 90101 } });

  await handlers.edited_business_message({
    business_connection_id: 'bc_live_primary_01',
    message_id: 5001,
    date: Math.floor(Date.now() / 1000),
    edit_date: Math.floor(Date.now() / 1000) + 5,
    chat: { id: 991001, type: 'private', first_name: 'Nima', username: 'nima_test' },
    from: { id: 991001, first_name: 'Nima', username: 'nima_test' },
    text: 'متن ویرایش‌شده تست',
  }, { update: { update_id: 90102 } });

  await handlers.deleted_business_messages({
    business_connection_id: 'bc_live_primary_01',
    chat: { id: 991001, type: 'private', first_name: 'Nima', username: 'nima_test' },
    message_ids: [5001],
  }, { update: { update_id: 90103 } });

  const newCalls = apiCallLog.slice(logStart);
  const groupMsgs = newCalls.filter((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) < 0);
  assert.ok(groupMsgs.length >= 3, `Expected >= 3 group messages, got ${groupMsgs.length}`);
  for (const call of groupMsgs) {
    const gm = call.params || {};
    assert.ok(!/@nima_test\b/.test(gm.text || ''), `Group log must NEVER tag @nima_test: ${gm.text}`);
    assert.ok((gm.text || '').includes('\u200F'), 'Group log must include RTL mark');
    assert.equal(gm.link_preview_options?.is_disabled, true, 'Group logs must disable link previews');
    const kbStr = JSON.stringify(gm.reply_markup || {});
    assert.ok(!kbStr.includes('"web_app"'), 'Supergroup inline buttons must NEVER use web_app (BUTTON_TYPE_INVALID)');
  }

  // Verify stored fromName & activity_logs contain ZERO raw HTML tags
  const storedMsg = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 5001)).get();
  assert.equal(storedMsg.fromName, 'Nima');
  const logs = await db.select().from(schema.activityLogs).all();
  for (const l of logs) {
    assert.ok(!/<a\s+href=/i.test(l.details || ''), `activity_logs.details leaked raw HTML: ${l.details}`);
  }

  // Verify DM panels include RLM, clean PV link (zero @nima_test), and new media gallery/backup/quick buttons
  const userPanel = await renderUserPanel(991001);
  assert.ok(userPanel.textHtml.includes('\u200F'));
  assert.ok(!userPanel.textHtml.includes('@nima_test'));
  const userKbJson = JSON.stringify(userPanel.keyboard);
  assert.ok(userKbJson.includes('media_page:991001:1'), 'User panel must expose Media Gallery button');
  assert.ok(userKbJson.includes('bot_cust:backup:991001'), 'User panel must expose Chat Backup button');

  const hub = await renderBotControlHub();
  assert.ok(JSON.stringify(hub.keyboard).includes('bot_panel:quick'));
  assert.ok(JSON.stringify(hub.keyboard).includes('bot_panel:health'));
  const quick = await renderQuickModulesPanel();
  assert.ok(quick.textHtml.includes('\u200F') && JSON.stringify(quick.keyboard).includes('bot_quick:jalali'));
});

test('All 7 Web Feature Packs backend E2E: Inbox, Log Customizer, CRM Bulk/Segments, Broadcast & 24h Analytics', async () => {
  const { endpoints } = await freshEnv();

  // Pack A: Inbox threads + paginated thread messages
  const inbox = await endpoints.getCustomers({ action: 'getInboxThreads', filter: 'all' }, ownerCtx);
  assert.ok(Array.isArray(inbox.threads) && inbox.threads.length >= 3);
  assert.ok(inbox.threads.some((t) => t.lastMessage && t.lastMessage.text));

  const threadMsgs = await endpoints.getCustomers({ action: 'getThreadMessages', chatId: 710248391, limit: 10 }, ownerCtx);
  assert.equal(threadMsgs.customer.chatId, 710248391);
  assert.ok(threadMsgs.messages.length >= 3);

  // Pack B: Log Formatter settings + Silent Categories
  const updatedSys = await endpoints.systemOps({
    action: 'updateSettings',
    settings: {
      botCalendarJalali: false,
      logShowNumericId: true,
      logInlineButtons: false,
      silentLogCategories: ['activity', 'edited'],
    },
  }, ownerCtx);
  assert.equal(updatedSys.settings.botCalendarJalali, false);
  assert.equal(updatedSys.settings.logShowNumericId, true);
  assert.equal(updatedSys.settings.logInlineButtons, false);
  assert.deepEqual(updatedSys.settings.silentLogCategories.sort(), ['activity', 'edited']);

  // Pack C: Smart CRM segments & bulkUpdate
  const bulkRes = await endpoints.updateCustomer({
    action: 'bulkUpdate',
    chatIds: [710248391, 883420119],
    op: 'addTag',
    value: 'کمپین_بهار',
  }, ownerCtx);
  assert.equal(bulkRes.affected, 2);

  const byTag = await endpoints.getCustomers({ filter: 'tag:کمپین_بهار' }, ownerCtx);
  assert.equal(byTag.total, 2);

  await endpoints.updateCustomer({ action: 'bulkUpdate', chatIds: [710248391], op: 'setStage', value: 'pending_payment' }, ownerCtx);
  const byStage = await endpoints.getCustomers({ filter: 'stage:pending_payment' }, ownerCtx);
  assert.ok(byStage.items.some((c) => c.chatId === 710248391));

  // Pack D: Targeted Broadcast preview & rate-limited send with {نام} + TTL
  const bcPrev = await endpoints.updateCustomer({
    action: 'broadcastPreview',
    segment: 'tag',
    tag: 'کمپین_بهار',
    text: 'سلام {نام} عزیز، پیشنهاد ویژه آماده است!',
  }, ownerCtx);
  assert.equal(bcPrev.count, 2);
  assert.ok(!bcPrev.renderedSample.includes('{نام}'));

  const bcSend = await endpoints.updateCustomer({
    action: 'broadcastSend',
    segment: 'selected',
    chatIds: [710248391],
    text: 'سلام {نام} تست ارسال گروهی',
    selfDestructSec: 30,
  }, ownerCtx);
  assert.equal(bcSend.sent, 1);
  assert.equal(bcSend.failed, 0);

  // Pack F: Dashboard 24h Tehran Activity Heatmap + Leaderboards + Security Feed
  const dash = await endpoints.getDashboard({ compactTrends: true }, ownerCtx);
  assert.ok(Array.isArray(dash.insights?.hourlyActivity) && dash.insights.hourlyActivity.length === 24);
  assert.ok(dash.insights.hourlyActivity.reduce((a, b) => a + b, 0) > 0, '24h activity heatmap must aggregate real message timestamps');
  assert.ok(Array.isArray(dash.insights?.topActive) && dash.insights.topActive.length > 0);
  assert.ok(Array.isArray(dash.insights?.topDeleters));
  assert.ok(Array.isArray(dash.insights?.securityFeed));
});

test('Web i18n integrity: 100% FA/EN parity, zero Persian leaks in EN/HTML/Owner, and backend EN labels', async () => {
  const { endpoints } = await freshEnv();
  const webRoot = path.resolve(__dirname, '../src/web');
  const FA_RE = /[\u0600-\u06FF]/;

  const faDict = (await import(pathToFileURL(path.join(webRoot, 'i18n/fa.js')).href)).default;
  const enDict = (await import(pathToFileURL(path.join(webRoot, 'i18n/en.js')).href)).default;

  const faKeys = Object.keys(faDict);
  const enKeys = Object.keys(enDict);
  assert.deepEqual(faKeys.filter((k) => !(k in enDict)), [], 'Every fa.js key must exist in en.js');
  assert.deepEqual(enKeys.filter((k) => !(k in faDict)), [], 'Every en.js key must exist in fa.js');
  assert.deepEqual(enKeys.filter((k) => FA_RE.test(String(enDict[k] ?? ''))), [], 'en.js must contain zero Persian characters');

  const htmlSrc = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
  const ownerSrc = fs.readFileSync(path.join(webRoot, 'views/owner.js'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(webRoot, 'core/i18n.js'), 'utf8');
  const ownerTpl = ownerSrc.match(/const OWNER_TEMPLATE = `([\s\S]*?)`;/)?.[1] || '';
  assert.ok(ownerTpl.length > 500, 'OWNER_TEMPLATE must be present in owner.js');

  const extractObj = (name) => {
    const start = i18nSrc.indexOf(`const ${name} = {`);
    assert.ok(start >= 0, `${name} must exist in core/i18n.js`);
    let depth = 0;
    let i = i18nSrc.indexOf('{', start);
    let end = i;
    for (; i < i18nSrc.length; i++) {
      if (i18nSrc[i] === '{') depth++;
      else if (i18nSrc[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    return new Function(`return (${i18nSrc.slice(i18nSrc.indexOf('{', start), end + 1)})`)();
  };

  const SEG_LABELS = extractObj('SEG_LABELS');
  const SELECT_OPTIONS = extractObj('SELECT_OPTIONS');
  const FIRST_OPTION_LABELS = extractObj('FIRST_OPTION_LABELS');
  const combined = `${htmlSrc}\n${ownerTpl}`;

  // 1. Every data-i18n* key must exist in both dictionaries
  for (const m of combined.matchAll(/data-i18n(?:-(?:ph|html|title))?="([^"]+)"/g)) {
    const k = m[1];
    assert.ok(k in faDict && k in enDict, `Missing i18n key "${k}" in fa.js/en.js`);
  }

  // 2. Zero Persian placeholders or tooltips without data-i18n-ph / data-i18n-title
  const bodyOnly = combined.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<head[\s\S]*?<\/head>/gi, '');
  for (const m of bodyOnly.matchAll(/<[^>]+placeholder="([^"]*)"[^>]*>/g)) {
    assert.ok(!FA_RE.test(m[1]) || m[0].includes('data-i18n-ph='), `Persian placeholder missing data-i18n-ph: ${m[0].slice(0, 120)}`);
  }
  for (const m of bodyOnly.matchAll(/<[^>]+title="([^"]*)"[^>]*>/g)) {
    assert.ok(!FA_RE.test(m[1]) || m[0].includes('data-i18n-title='), `Persian title tooltip missing data-i18n-title: ${m[0].slice(0, 120)}`);
  }

  // 3. Every <select> and .segmented-bar matches SEG_LABELS / SELECT_OPTIONS with zero Persian in EN maps
  for (const m of bodyOnly.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const id = m[1].match(/\bid="([^"]+)"/)?.[1] || '';
    const opts = [...m[2].matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/gi)].map((o) => o[1].trim());
    if (SELECT_OPTIONS[id]) {
      assert.equal(opts.length, SELECT_OPTIONS[id].en.length, `SELECT_OPTIONS.${id}.en length mismatch`);
      assert.ok(SELECT_OPTIONS[id].en.every((v) => !FA_RE.test(v)), `Persian leak in SELECT_OPTIONS.${id}.en`);
    } else if (FIRST_OPTION_LABELS[id]) {
      assert.ok(!FA_RE.test(FIRST_OPTION_LABELS[id].en), `Persian leak in FIRST_OPTION_LABELS.${id}.en`);
    } else {
      assert.ok(opts.every((o) => !FA_RE.test(o)), `Uncovered <select id="${id}"> has Persian options`);
    }
  }
  for (const [id, map] of Object.entries(SEG_LABELS)) {
    assert.ok(Object.values(map.en).every((v) => !FA_RE.test(v)), `Persian leak in SEG_LABELS.${id}.en`);
  }

  // 4. Zero data-i18n elements clobbering nested HTML tags
  for (const m of bodyOnly.matchAll(/<([a-z0-9]+)\b([^>]*\bdata-i18n="([^"]+)"[^>]*)>([\s\S]*?)<\/\1>/gi)) {
    assert.ok(!/<[a-z]/i.test(m[4]), `data-i18n="${m[3]}" wraps child HTML tags; use data-i18n-html instead`);
  }

  // 5. Backend English topic names/descriptions & SQLite table English labels
  const sys = await endpoints.systemOps({ action: 'get' }, ownerCtx);
  assert.ok(Array.isArray(sys.topics) && sys.topics.length === 8);
  for (const tp of sys.topics) {
    assert.ok(tp.nameEn && !FA_RE.test(tp.nameEn), `systemOps topic ${tp.key} nameEn must be pure English`);
    assert.ok(tp.descEn && !FA_RE.test(tp.descEn), `systemOps topic ${tp.key} descEn must be pure English`);
  }
  const tbls = await endpoints.ownerOps({ action: 'tablesSummary' }, ownerCtx);
  assert.ok(Array.isArray(tbls.tables) && tbls.tables.length === 15);
  for (const tb of tbls.tables) {
    assert.ok(tb.labelEn && !FA_RE.test(tb.labelEn), `ownerOps table ${tb.name} labelEn must be pure English`);
  }
});

test('Delivery modes (direct_only/both), unlinked-group reminders, cleanupNow retention, 15-table SQL dump & Live Chat 2.0 incremental sync', async () => {
  const { schema, endpoints, handlers } = await freshEnv();
  const nowSec = Math.floor(Date.now() / 1000);

  // 1. Bot quick delivery button cycles to 'direct_only' (never 'dm_only') & routes deleted logs directly to OWNER_ID DM
  await handlers.callback_query({
    id: 'cq_deliv_1',
    from: { id: OWNER_ID },
    data: 'bot_quick:delivery',
    message: { message_id: 700, chat: { id: OWNER_ID, type: 'private' } },
  }, {});
  const snapDirect = await endpoints.systemOps({ action: 'get' }, ownerCtx);
  assert.equal(snapDirect.settings.deliveryMode, 'direct_only');

  apiCallLog.length = 0;
  await handlers.deleted_business_messages({
    business_connection_id: 'bc_live_primary_01',
    chat: { id: 883420119, type: 'private', first_name: 'سارا' },
    message_ids: [8801],
  }, { update: { update_id: 901001 } });
  const dmDelSend = apiCallLog.find((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) === OWNER_ID && !c.params?.message_thread_id);
  assert.ok(dmDelSend, 'direct_only delivery_mode must send deleted message alerts directly to OWNER_ID DM');

  // 2. Unlink supergroup -> due CRM reminders MUST still fire to OWNER_ID DM & fullDbBackup MUST fallback to DM with all 15 tables!
  await endpoints.systemOps({ action: 'groupAction', subAction: 'unlink' }, ownerCtx);
  await endpoints.systemOps({ action: 'updateSettings', settings: { deliveryMode: 'group_prefer' } }, ownerCtx);
  await db.insert(schema.customerReminders).values({
    chatId: 883420119,
    creatorId: OWNER_ID,
    remindAt: nowSec - 10,
    text: 'یادآور بدون سوپرگروه',
    status: 'pending',
  }).run();

  const { checkPendingReminders } = await import(pathToFileURL(path.join(tgcloudDir, 'lib/domain/reminders.js')).href);
  apiCallLog.length = 0;
  await checkPendingReminders();
  const dmRem = apiCallLog.find((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) === OWNER_ID && String(c.params?.text || '').includes('یادآور بدون سوپرگروه'));
  assert.ok(dmRem, 'Due CRM reminders must fire to OWNER_ID DM even when archive supergroup is unlinked');

  apiCallLog.length = 0;
  const fullBk = await endpoints.systemOps({ action: 'fullDbBackup' }, ownerCtx);
  assert.equal(fullBk.success, true);
  assert.match(fullBk.message, /15 جدول/);
  const dmSqlDoc = apiCallLog.find((c) => c.method === 'sendDocument' && Number(c.params?.chat_id) === OWNER_ID);
  assert.ok(dmSqlDoc, 'fullDbBackup must fallback to sending 15-table SQL dump directly to OWNER_ID DM when unlinked');

  // 3. cleanupNow prunes expired non-VIP messages past retentionDays while protecting VIP messages
  await endpoints.systemOps({ action: 'updateSettings', settings: { retentionDays: 3 } }, ownerCtx);
  await db.insert(schema.businessMessages).values([
    {
      connectionId: 'bc_live_primary_01',
      chatId: 842910442, // non-VIP customer (retentionDays: null)
      chatType: 'private',
      messageId: 771122,
      fromId: 842910442,
      fromName: 'سارا محمدی',
      text: 'پیام قدیمی منقضی‌شده',
      mediaType: 'text',
      isProtectedOrTimed: false,
      date: nowSec - 10 * 86400,
    },
    {
      connectionId: 'bc_live_primary_01',
      chatId: 883420119, // VIP customer (must stay protected!)
      chatType: 'private',
      messageId: 771123,
      fromId: 883420119,
      fromName: 'مهسا نوری',
      text: 'پیام قدیمی مشتری ویژه',
      mediaType: 'text',
      isProtectedOrTimed: false,
      date: nowSec - 10 * 86400,
    },
  ]).run();
  const cleanOut = await endpoints.systemOps({ action: 'cleanupNow' }, ownerCtx);
  assert.equal(cleanOut.success, true);
  assert.ok(cleanOut.deletedMessages >= 1, 'cleanupNow must prune expired messages past retentionDays');
  const vipStillExists = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 771123)).get();
  assert.ok(vipStillExists, 'VIP customer messages must never be pruned by cleanupNow');

  // 4. Live Chat 2.0: incremental afterId sync + media macro sendDirectReply
  const initThread = await endpoints.getCustomers({ action: 'getThreadMessages', chatId: 710248391, limit: 20 }, ownerCtx);
  assert.ok(initThread.newestDbId > 0);

  const createdMediaMacro = await endpoints.macroOps({
    action: 'create',
    trigger: '!کاتالوگ',
    title: 'کاتالوگ تصویری',
    content: 'سلام {نام} عزیز، کاتالوگ خدمت شما',
    mediaType: 'photo',
    fileId: 'AgACAgQAAxkBAAIC_demo_catalog_photo',
  }, ownerCtx);
  const catMacro = createdMediaMacro.item;
  assert.ok(catMacro && catMacro.id);

  apiCallLog.length = 0;
  const sentMacroReply = await endpoints.updateCustomer({
    action: 'sendDirectReply',
    chatId: 710248391,
    macroId: catMacro.id,
  }, ownerCtx);
  assert.equal(sentMacroReply.success, true);
  const photoCall = apiCallLog.find((c) => c.method === 'sendPhoto' && Number(c.params?.chat_id) === 710248391);
  assert.ok(photoCall, 'sendDirectReply with macroId must preserve and send macro photo attachment');
  assert.ok(!String(photoCall.params?.caption || '').includes('{نام}'), 'Macro dynamic variables must expand');

  const incSync = await endpoints.getCustomers({
    action: 'getThreadMessages',
    chatId: 710248391,
    afterId: initThread.newestDbId,
  }, ownerCtx);
  assert.equal(incSync.incremental, true);
  assert.equal(incSync.messages.length, 1, 'Incremental Live Chat sync must return only newly arrived/sent messages');
  assert.equal(incSync.messages[0].mediaType, 'photo');
  assert.ok(Array.isArray(incSync.recentUpdates) && incSync.recentUpdates.length > 0);
});

test('Owner self-edit regression: silent sync by default, full logging on opt-in, customer edits always logged', async () => {
  const { schema, endpoints, handlers } = await freshEnv();
  const nowSec = Math.floor(Date.now() / 1000);
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date());

  // Clean edit counters for a crisp zero-baseline assertion on customer 842910442 (totalEdits: 0)
  await db.delete(schema.messageEdits).run();
  await db.update(schema.dailyStats).set({ edits: 0 }).where(eq(schema.dailyStats.date, todayKey)).run();
  await db.insert(schema.businessMessages).values({
    connectionId: 'bc_live_primary_01',
    chatId: 842910442,
    chatType: 'private',
    messageId: 2099,
    fromId: OWNER_ID,
    fromName: 'Owner',
    text: 'متن اولیه مالک',
    mediaType: 'text',
    isProtectedOrTimed: false,
    isDeleted: false,
    editCount: 0,
    date: nowSec - 60,
    createdAt: new Date((nowSec - 60) * 1000),
  }).run();

  const initialSnap = await endpoints.systemOps({ action: 'get' }, ownerCtx);
  assert.equal(initialSnap.settings.logOwnerSelfEdits, false);

  // 1. Default (log_owner_self_edits: 'false'): silently syncs content/media with ZERO noise or counters
  apiCallLog.length = 0;
  await handlers.edited_business_message({
    business_connection_id: 'bc_live_primary_01',
    message_id: 2099,
    date: nowSec - 60,
    edit_date: nowSec - 20,
    chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
    from: { id: OWNER_ID, first_name: 'Owner' },
    photo: [{ file_id: 'AgAC_owner_edit_photo', file_unique_id: 'AQAD_owner_edit_photo', file_size: 4096 }],
    caption: 'کپشن ویرایش‌شده فوری مالک',
  }, { update: { update_id: 95001 } });

  const syncedRow = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 2099)).get();
  assert.equal(syncedRow.text, 'کپشن ویرایش‌شده فوری مالک');
  assert.equal(syncedRow.caption, 'کپشن ویرایش‌شده فوری مالک');
  assert.equal(syncedRow.mediaType, 'photo');
  assert.equal(syncedRow.editCount, 0, 'Silent owner edit must not increment editCount');

  const saraAfterSilent = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(saraAfterSilent.totalEdits, 0, 'Silent owner edit must not increment customerProfiles.totalEdits');

  const statsAfterSilent = await db.select().from(schema.dailyStats).where(eq(schema.dailyStats.date, todayKey)).get();
  assert.equal(statsAfterSilent.edits, 0, 'Silent owner edit must not increment dailyStats.edits');

  const editsAfterSilent = await db.select().from(schema.messageEdits).all();
  assert.equal(editsAfterSilent.length, 0, 'Silent owner edit must not insert messageEdits');

  const sendCallsAfterSilent = apiCallLog.filter((c) => c.method === 'sendMessage' || c.method === 'sendPhoto');
  assert.equal(sendCallsAfterSilent.length, 0, 'Silent owner edit must send zero edit/watchlist Telegram alerts');

  // 2. Opt-in (logOwnerSelfEdits: true): owner edit logs messageEdits, counters, and Telegram alert card
  const enabledRes = await endpoints.systemOps({ action: 'updateSettings', settings: { logOwnerSelfEdits: true } }, ownerCtx);
  assert.equal(enabledRes.settings.logOwnerSelfEdits, true);

  apiCallLog.length = 0;
  await handlers.edited_business_message({
    business_connection_id: 'bc_live_primary_01',
    message_id: 2099,
    date: nowSec - 60,
    edit_date: nowSec - 10,
    chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
    from: { id: OWNER_ID, first_name: 'Owner' },
    text: 'متن جدید مالک با ثبت کامل',
  }, { update: { update_id: 95002 } });

  const loggedRow = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 2099)).get();
  assert.equal(loggedRow.text, 'متن جدید مالک با ثبت کامل');
  assert.equal(loggedRow.editCount, 1);

  const saraAfterOptIn = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(saraAfterOptIn.totalEdits, 1);

  const statsAfterOptIn = await db.select().from(schema.dailyStats).where(eq(schema.dailyStats.date, todayKey)).get();
  assert.equal(statsAfterOptIn.edits, 1);

  const editsAfterOptIn = await db.select().from(schema.messageEdits).all();
  assert.equal(editsAfterOptIn.length, 1);
  assert.ok(apiCallLog.some((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) < 0), 'Opt-in owner edit must send edit log card');

  // 3. Customer edits MUST always be logged even when log_owner_self_edits is turned back to false
  await endpoints.systemOps({ action: 'updateSettings', settings: { logOwnerSelfEdits: false } }, ownerCtx);
  apiCallLog.length = 0;
  await handlers.edited_business_message({
    business_connection_id: 'bc_live_primary_01',
    message_id: 2001,
    date: nowSec - 2100,
    edit_date: nowSec,
    chat: { id: 842910442, type: 'private', first_name: 'سارا', last_name: 'محمدی' },
    from: { id: 842910442, first_name: 'سارا', last_name: 'محمدی' },
    text: 'متن ویرایش‌شده مشتری',
  }, { update: { update_id: 95003 } });

  const custMsg = await db.select().from(schema.businessMessages).where(eq(schema.businessMessages.messageId, 2001)).get();
  assert.equal(custMsg.editCount, 1);
  const saraAfterCust = await db.select().from(schema.customerProfiles).where(eq(schema.customerProfiles.chatId, 842910442)).get();
  assert.equal(saraAfterCust.totalEdits, 2);
  const statsAfterCust = await db.select().from(schema.dailyStats).where(eq(schema.dailyStats.date, todayKey)).get();
  assert.equal(statsAfterCust.edits, 2);
  const editsAfterCust = await db.select().from(schema.messageEdits).all();
  assert.equal(editsAfterCust.length, 2);
  assert.ok(apiCallLog.some((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) < 0), 'Customer edit must always emit edit log card');
});

test('Fail-closed OWNER_ID subprocess check: register.js never injects 100000001 and auth rejects ID 0', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const script = `
    import assert from 'node:assert/strict';
    import './dev/sdk-shim/register.js';
    const cfg = await import('./tgcloud/lib/core/config.js');
    const auth = await import('./tgcloud/lib/core/auth.js');
    assert.equal(cfg.OWNER_ID, 0);
    assert.equal(cfg.WEB_URL, 'https://your-mini-app.example.com/');
    assert.equal(cfg.CUSTOM_BUTTON_ICONS, true);
    assert.equal(cfg.DEFAULT_SETTINGS.log_owner_self_edits, 'false');
    assert.equal(cfg.DEFAULT_SETTINGS.custom_button_icons, 'true');
    assert.equal(auth.isOwner(0), false);
    assert.throws(
      () => auth.assertOwner({ initData: { user: { id: 0 } } }),
      (err) => err?.code === 'FORBIDDEN' || err?.parameters?.code === 'FORBIDDEN'
    );
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repoRoot,
    env: { ...process.env, OWNER_ID: '', WEB_URL: '', CUSTOM_BUTTON_ICONS: '' },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `Fail-closed subprocess failed:\n${res.stderr || res.stdout}`);
});

test('Fail-closed OWNER_ID=0 subprocess check: assertAccess blocks enabled secondaryAdmins and checkPendingReminders skips chat_id 0', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const script = `
    import assert from 'node:assert/strict';
    import { initTestDatabase } from './dev/sdk-shim/seed.js';
    import { db, eq } from './dev/sdk-shim/db.js';
    import { apiCallLog } from './dev/sdk-shim/api.js';

    const cfg = await import('./tgcloud/lib/core/config.js');
    const auth = await import('./tgcloud/lib/core/auth.js');
    const { checkPendingReminders } = await import('./tgcloud/lib/domain/reminders.js');

    assert.equal(cfg.OWNER_ID, 0);
    const schema = await initTestDatabase({ seedDemo: false });

    // 1. Even with an enabled secondaryAdmins row, assertAccess must reject when OWNER_ID === 0
    await db.insert(schema.secondaryAdmins).values({
      userId: 777001,
      firstName: 'AdminTest',
      role: 'admin',
      isEnabled: true,
    }).run();

    await assert.rejects(
      () => auth.assertAccess({ initData: { user: { id: 777001 } } }, 'read'),
      (err) => err?.code === 'FORBIDDEN' || err?.parameters?.code === 'FORBIDDEN'
    );

    // 2. Due pending reminder with admin_chat_id='0' and no linked group must NOT call sendMessage(chat_id: 0)
    const nowSec = Math.floor(Date.now() / 1000);
    await db.insert(schema.botSettings).values({ key: 'admin_chat_id', value: '0', updatedAt: nowSec }).run();
    await db.insert(schema.customerReminders).values({
      chatId: 888001,
      creatorId: 0,
      remindAt: nowSec - 60,
      text: 'Due reminder with unconfigured owner',
      status: 'pending',
    }).run();

    apiCallLog.length = 0;
    await checkPendingReminders();

    assert.equal(
      apiCallLog.some((c) => c.method === 'sendMessage' && Number(c.params?.chat_id) === 0),
      false,
      'checkPendingReminders must NOT call api.sendMessage with chat_id: 0'
    );
    assert.equal(apiCallLog.filter((c) => c.method === 'sendMessage').length, 0);
    const remRow = await db.select().from(schema.customerReminders).where(eq(schema.customerReminders.chatId, 888001)).get();
    assert.equal(remRow.status, 'pending');
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: repoRoot,
    env: { ...process.env, OWNER_ID: '0', WEB_URL: '', CUSTOM_BUTTON_ICONS: '' },
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `Fail-closed OWNER_ID=0 DB subprocess failed:\n${res.stderr || res.stdout}`);
});

test('Custom button icons toggle omits icon_custom_emoji_id across helpers and DM panels while preserving Unicode labels', async () => {
  const { endpoints } = await freshEnv();
  const icons = await import('../tgcloud/lib/core/icons.js');
  const { renderBotControlHub, renderUserPanel } = await import('../tgcloud/lib/telegram/panels.js');

  // 1. Direct helper behavior when disabled
  icons.setCustomButtonIconsEnabled(false);
  const b1 = icons.btn('⚙️ تنظیمات سریع', 'bot_panel:quick', 'settings');
  const b2 = icons.btnUrl('💬 پی‌وی مخاطب', 'https://t.me/sample_user', 'chat');
  const kb = icons.cleanInlineKeyboard([[{ text: '⭐ VIP: فعال', callback_data: 'bot_cust:vip:1' }]]);
  assert.equal('icon_custom_emoji_id' in b1, false);
  assert.equal('icon_custom_emoji_id' in b2, false);
  assert.equal('icon_custom_emoji_id' in kb.inline_keyboard[0][0], false);
  assert.equal(b1.text, '⚙️ تنظیمات سریع');
  assert.equal(b2.text, '💬 پی‌وی مخاطب');
  assert.equal(kb.inline_keyboard[0][0].text, '⭐ VIP: فعال');
  icons.setCustomButtonIconsEnabled(true);

  // 2. End-to-end systemOps updateSettings + DM panels
  const disabled = await endpoints.systemOps({ action: 'updateSettings', settings: { customButtonIcons: false } }, ownerCtx);
  assert.equal(disabled.settings.customButtonIcons, false);

  const hubOff = await renderBotControlHub();
  const userOff = await renderUserPanel(710248391);
  const allOffButtons = [
    ...hubOff.keyboard.inline_keyboard.flat(),
    ...userOff.keyboard.inline_keyboard.flat(),
  ];
  assert.ok(allOffButtons.length >= 10);
  for (const button of allOffButtons) {
    assert.equal('icon_custom_emoji_id' in button, false, `Button "${button.text}" must omit icon_custom_emoji_id when disabled`);
    assert.ok(button.text && button.text.length > 0);
  }
  assert.ok(allOffButtons.some((b) => b.text.includes('⚙️')));
  assert.ok(allOffButtons.some((b) => b.text.includes('⭐')));

  // 3. Re-enabling restores custom emoji IDs
  const restored = await endpoints.systemOps({ action: 'updateSettings', settings: { customButtonIcons: true } }, ownerCtx);
  assert.equal(restored.settings.customButtonIcons, true);

  const hubOn = await renderBotControlHub();
  const userOn = await renderUserPanel(710248391);
  const allOnButtons = [
    ...hubOn.keyboard.inline_keyboard.flat(),
    ...userOn.keyboard.inline_keyboard.flat(),
  ];
  assert.ok(allOnButtons.some((b) => typeof b.icon_custom_emoji_id === 'string' && b.icon_custom_emoji_id.length > 0));

  // 4. Cold-isolate callback_query check: custom_button_icons = 'false' persisted, L1 & L2 cleared
  const { invalidateSettingsCache } = await import('../tgcloud/lib/data/settings.js');
  const { resetKvStores } = await import('../dev/sdk-shim/kv.js');
  const { handlers } = await freshEnv();

  await endpoints.systemOps({ action: 'updateSettings', settings: { customButtonIcons: false } }, ownerCtx);
  invalidateSettingsCache();
  resetKvStores();
  apiCallLog.length = 0;

  await handlers.callback_query({
    id: 'cq_cold_stats',
    from: { id: OWNER_ID },
    data: 'bot_panel:stats',
    message: { message_id: 901, chat: { id: OWNER_ID, type: 'private' } },
  }, {});

  invalidateSettingsCache();
  resetKvStores();

  await handlers.callback_query({
    id: 'cq_cold_clearmedia',
    from: { id: OWNER_ID },
    data: 'sec_clearmedia',
    message: { message_id: 902, chat: { id: OWNER_ID, type: 'private' } },
  }, {});

  const editCalls = apiCallLog.filter((c) => c.method === 'editMessageText');
  assert.equal(editCalls.length, 2, 'Both cold-isolate callback actions must emit editMessageText');
  for (const call of editCalls) {
    const btns = (call.params?.reply_markup?.inline_keyboard || []).flat();
    assert.ok(btns.length >= 1);
    for (const b of btns) {
      assert.equal('icon_custom_emoji_id' in b, false, `Cold-isolate button "${b.text}" must omit icon_custom_emoji_id`);
    }
  }

  await endpoints.systemOps({ action: 'updateSettings', settings: { customButtonIcons: true } }, ownerCtx);
});

test('Open-source hygiene & de-branding: zero personal leaks and required OSS files present', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const forbidden = [
    'Javad' + 'LogerBot',
    '58035' + '10018',
    '86445' + '76914',
    'app86445' + '76914.tgcloud.ai',
    '6037-' + '9975-' + '0000-0000',
    'محمد ' + 'جواد',
    'javad_' + 'ops_theme',
  ];

  const scanTargets = ['tgcloud', 'src', 'dev', 'server.js', 'package.json', 'package-lock.json'];
  const filesToScan = [];
  function collect(targetPath) {
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
        collect(path.join(targetPath, entry.name));
      }
    } else {
      filesToScan.push(targetPath);
    }
  }
  for (const rel of scanTargets) {
    collect(path.join(repoRoot, rel));
  }

  for (const file of filesToScan) {
    const content = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) {
      assert.equal(
        content.includes(needle),
        false,
        `Forbidden branding/personal string found in ${path.relative(repoRoot, file)}`
      );
    }
  }

  for (const requiredFile of [
    'LICENSE',
    'README.md',
    'README.fa.md',
    'SECURITY.md',
    'CONTRIBUTING.md',
    '.github/workflows/ci.yml',
    '.env.example',
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, requiredFile)), true, `Missing required OSS file: ${requiredFile}`);
  }

  for (const removedPath of [
    'tests/cloud_run.js',
    'tests/test_endpoints.js',
    'tests/test_pad.js',
    'tests/verify_commands.js',
    'tests',
    'bun.lock',
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, removedPath)), false, `Obsolete path must not exist: ${removedPath}`);
  }
});
