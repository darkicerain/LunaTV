import { NextRequest } from 'next/server';

import { AdminConfig } from '@/lib/admin.types';
import { getAuthInfoFromCookie, verifyLocalPasswordHash } from '@/lib/auth';
import { getConfig } from '@/lib/config';

export type AdminRole = 'owner' | 'admin';

async function resolveRoleFromConfig(
  config: AdminConfig,
  username: string
): Promise<AdminRole | null> {
  if (username === process.env.USERNAME) {
    return 'owner';
  }

  const user = config.UserConfig.Users.find((u) => u.username === username);
  if (!user || user.banned) return null;
  // 站长在用户表里的 role 是 'owner'：只认 'admin' 会让环境变量对不上的部署（如 Windows
  // 自带 USERNAME 遮蔽 .env）整体失去后台权限，这里与其余后台接口保持一致按 owner 处理。
  if (user.role === 'owner') return 'owner';
  if (user.role === 'admin') return 'admin';

  return null;
}

/**
 * 从已解析的 cookie 认证信息判定后台角色。
 * 供 API 路由（getAdminRoleFromRequest）与后台 layout（cookies()）共用。
 */
export async function getAdminRoleFromAuthInfo(
  authInfo: ReturnType<typeof getAuthInfoFromCookie>
): Promise<AdminRole | null> {
  if (!authInfo) {
    return null;
  }

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';

  if (storageType === 'localstorage') {
    if (await verifyLocalPasswordHash(authInfo.password)) {
      return 'owner';
    }
    return null;
  }

  const username = authInfo.username;
  if (!username) {
    return null;
  }

  if (username === process.env.USERNAME) {
    return 'owner';
  }

  const config = await getConfig();
  return resolveRoleFromConfig(config, username);
}

export async function getAdminRoleFromRequest(
  request: NextRequest
): Promise<AdminRole | null> {
  return getAdminRoleFromAuthInfo(getAuthInfoFromCookie(request));
}

export async function ensureAdmin(request: NextRequest): Promise<AdminRole> {
  const role = await getAdminRoleFromRequest(request);
  if (!role) {
    throw new Error('UNAUTHORIZED');
  }
  return role;
}
