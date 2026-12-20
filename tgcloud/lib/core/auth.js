// tgcloud/lib/core/auth.js: RBAC authorization helpers for handlers and endpoints.
import { db, EndpointError } from 'sdk';
import { eq } from 'sdk/db';
import { secondaryAdmins } from '../../schema.js';
import { OWNER_ID } from './config.js';

const ACCESS_RANK = { viewer: 1, operator: 2, admin: 3 };
const ACCESS_NEED = { read: 1, operate: 2, admin: 3 };

export function isOwner(userId) {
  return OWNER_ID > 0 && Number(userId) === OWNER_ID;
}

export function assertOwner(ctx) {
  const callerId = Number(ctx?.initData?.user?.id);
  if (!OWNER_ID || !callerId || callerId !== OWNER_ID) {
    throw new EndpointError('Access Denied: Owner Only', { code: 'FORBIDDEN' });
  }
  return 'owner';
}

/**
 * Resolve caller access level for web endpoints.
 * required: 'read' | 'operate' | 'admin' | 'owner'
 */
export async function assertAccess(ctx, required = 'read') {
  const callerId = Number(ctx?.initData?.user?.id);
  if (!callerId) {
    throw new EndpointError('Access Denied', { code: 'FORBIDDEN' });
  }
  if (OWNER_ID <= 0) {
    throw new EndpointError('Access Denied: Owner not configured', { code: 'FORBIDDEN' });
  }
  if (callerId === OWNER_ID) return 'owner';
  if (required === 'owner') {
    throw new EndpointError('Access Denied: Owner Only', { code: 'FORBIDDEN' });
  }

  const admin = await db.select({
    role: secondaryAdmins.role,
    isEnabled: secondaryAdmins.isEnabled,
  })
    .from(secondaryAdmins)
    .where(eq(secondaryAdmins.userId, callerId))
    .get();

  if (!admin || !admin.isEnabled) {
    throw new EndpointError('Access Denied: Owner Only', { code: 'FORBIDDEN' });
  }

  const have = ACCESS_RANK[admin.role] || 1;
  const need = ACCESS_NEED[required] ?? 1;
  if (have < need) {
    throw new EndpointError('Access Denied: insufficient permissions for this action', { code: 'FORBIDDEN' });
  }
  return admin.role || 'viewer';
}
