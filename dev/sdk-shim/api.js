export class BotApiError extends Error {
  constructor(code, description, method = '', parameters = {}) {
    super(description || `Telegram Bot API error ${code}`);
    this.name = 'BotApiError';
    this.code = code;
    this.description = description || '';
    this.method = method;
    this.parameters = parameters;
  }
}

export class InputFile {
  constructor(bytes, filename = 'file.bin', opts = {}) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.filename = filename;
    this.type = opts?.type || 'application/octet-stream';
  }
}

export const FormData = globalThis.FormData;

let nextMsgId = 9000;
let nextTopicId = 500;
const customHandlers = new Map();
export const apiCallLog = [];

// 1x1 transparent PNG bytes for realistic vaultMedia preview tests
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export function setApiMock(method, fn) {
  customHandlers.set(method, fn);
}

export function resetApiMocks() {
  customHandlers.clear();
  apiCallLog.length = 0;
  nextMsgId = 9000;
  nextTopicId = 500;
}

function getDevOwnerId() {
  const raw = process.env.OWNER_ID;
  if (raw === undefined || raw === '') return 100000001;
  if (raw === '0') return 0;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : 100000001;
}

function defaultDispatch(method, params = {}) {
  const ownerId = getDevOwnerId();
  if (method === 'getMe') {
    return { id: 100000000, is_bot: true, first_name: 'TG Business Ops', username: 'tg_business_ops_bot' };
  }
  if (method === 'getChat') {
    const cid = Number(params.chat_id);
    if (cid < 0) {
      return { id: cid, type: 'supergroup', title: 'سوپرگروه پایش بیزینس', is_forum: true };
    }
    return { id: cid, type: 'private', first_name: `User ${cid}`, bio: '' };
  }
  if (method === 'getChatMember') {
    return { status: 'administrator', can_manage_topics: true, can_pin_messages: true, can_delete_messages: true };
  }
  if (method === 'getUserProfilePhotos') {
    return { total_count: 0, photos: [] };
  }
  if (method === 'getBusinessConnection') {
    const id = String(params.business_connection_id || '');
    const isRevoked = id.includes('stale') || id.includes('revoked') || id.includes('old');
    return {
      id,
      user: { id: ownerId, first_name: 'Owner' },
      user_chat_id: ownerId,
      is_enabled: !isRevoked,
      rights: { can_reply: !isRevoked },
    };
  }
  if (method === 'createForumTopic') {
    return { message_thread_id: nextTopicId++, name: params.name || 'Topic' };
  }
  if (method === 'getFileContent') {
    return new Uint8Array(TINY_PNG);
  }
  if (method === 'getFileStream') {
    return {
      file: { file_id: typeof params === 'string' ? params : params.file_id, file_unique_id: 'uniq_mock', file_size: TINY_PNG.byteLength },
      bodyUsed: false,
      async bytes() { return new Uint8Array(TINY_PNG); },
      body: (async function* () { yield new Uint8Array(TINY_PNG); })(),
    };
  }
  if (method.startsWith('send')) {
    const mid = nextMsgId++;
    const base = {
      message_id: mid,
      chat: { id: params.chat_id || ownerId, type: Number(params.chat_id) < 0 ? 'supergroup' : 'private' },
      date: Math.floor(Date.now() / 1000),
      business_connection_id: params.business_connection_id || undefined,
    };
    if (method === 'sendPhoto') base.photo = [{ file_id: `backup_photo_${mid}`, file_unique_id: `u_p_${mid}`, file_size: 1024 }];
    if (method === 'sendVideo') base.video = { file_id: `backup_video_${mid}`, file_unique_id: `u_v_${mid}`, file_size: 2048 };
    if (method === 'sendVoice') base.voice = { file_id: `backup_voice_${mid}`, file_unique_id: `u_vo_${mid}`, file_size: 512 };
    if (method === 'sendVideoNote') base.video_note = { file_id: `backup_vnote_${mid}`, file_unique_id: `u_vn_${mid}`, file_size: 1024 };
    if (method === 'sendDocument') base.document = { file_id: `backup_doc_${mid}`, file_unique_id: `u_d_${mid}`, file_size: 1024 };
    if (method === 'sendAudio') base.audio = { file_id: `backup_audio_${mid}`, file_unique_id: `u_a_${mid}`, file_size: 1024 };
    if (method === 'sendSticker') base.sticker = { file_id: `backup_stk_${mid}`, file_unique_id: `u_s_${mid}`, file_size: 256 };
    return base;
  }
  return true;
}

export const api = new Proxy({}, {
  get(_target, prop) {
    if (typeof prop !== 'string') return undefined;
    return async (params) => {
      apiCallLog.push({ method: prop, params, ts: Date.now() });
      if (customHandlers.has(prop)) {
        return await customHandlers.get(prop)(params);
      }
      return defaultDispatch(prop, params);
    };
  },
});

export default api;
