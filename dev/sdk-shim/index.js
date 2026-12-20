import { db } from './db.js';
import { api, BotApiError, InputFile, FormData } from './api.js';
import { fetch } from './fetch.js';
import { cache, kv, CacheError, KvError } from './kv.js';

export class EndpointError extends Error {
  constructor(description, parameters = {}) {
    if (typeof description !== 'string') {
      throw new TypeError('EndpointError description must be a string');
    }
    if (parameters !== undefined && (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters))) {
      throw new TypeError('EndpointError parameters must be a plain object');
    }
    super(description);
    this.name = 'EndpointError';
    this.description = description;
    this.parameters = parameters || {};
    this.code = parameters?.code || 'BAD_REQUEST';
  }
}

export { db, api, fetch, cache, kv, InputFile, FormData, BotApiError, CacheError, KvError };
export default { db, api, fetch, cache, kv, InputFile, FormData, BotApiError, EndpointError, CacheError, KvError };
