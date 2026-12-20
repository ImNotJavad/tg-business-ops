// tgcloud/lib/core/endpoint.js: Declarative action router with mandatory RBAC & shared validators.
import { EndpointError } from 'sdk';
import { assertAccess } from './auth.js';

export function parseIntInRange(raw, min, max, label = 'value') {
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new EndpointError(`مقدار نامعتبر برای ${label}`, { code: 'BAD_REQUEST' });
  }
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function parsePositiveInt(raw, errorMsg = 'شناسه نامعتبر است') {
  if (typeof raw === 'boolean' || raw === null || raw === undefined || String(raw).trim() === '') {
    throw new EndpointError(errorMsg, { code: 'BAD_REQUEST' });
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new EndpointError(errorMsg, { code: 'BAD_REQUEST' });
  }
  return n;
}

export function safeNum(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Define a multi-action endpoint with declarative per-action RBAC enforcement.
 * Every action MUST declare its required access level ('read' | 'operate' | 'admin' | 'owner').
 */
export function defineEndpoint({ defaultAction = 'get', baseAccess = 'read', actions = {}, fallbackAction = null }) {
  return async function endpointHandler(input, ctx) {
    const safeInput = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    const action = safeInput.action ? String(safeInput.action).trim() : defaultAction;

    const spec = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : null;
    if (!spec) {
      if (fallbackAction) {
        const role = await assertAccess(ctx, fallbackAction.access || baseAccess);
        return await fallbackAction.run(safeInput, { ...ctx, role, action });
      }
      await assertAccess(ctx, baseAccess);
      throw new EndpointError(`Unsupported action: ${action}`, { code: 'BAD_REQUEST' });
    }

    const requiredAccess = spec.access || baseAccess;
    const role = await assertAccess(ctx, requiredAccess);
    return await spec.run(safeInput, { ...ctx, role, action });
  };
}
