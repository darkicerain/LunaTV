import { NextRequest, NextResponse } from 'next/server';

import { getAdminRoleFromRequest } from '@/lib/admin-auth';

import { getCatalogCache } from './cache';
import { getCatalogConfig } from './config';
import { getCatalogStore } from './db';

/** 目录 API 的统一前置：管理员鉴权 + 能力探测。返回 null 表示通过。 */
export async function catalogApiGuard(
  request: NextRequest
): Promise<NextResponse | null> {
  const role = await getAdminRoleFromRequest(request);
  if (!role) return NextResponse.json({ error: '未授权' }, { status: 401 });

  const cfg = getCatalogConfig();
  if (!cfg.enabled) {
    return NextResponse.json(
      {
        error: '目录功能未启用',
        config: {
          dbType: cfg.dbType,
          cacheType: cfg.cacheType,
          reason:
            cfg.dbType === 'none'
              ? 'CATALOG_DB_TYPE 未配置或为 none'
              : 'CATALOG_CACHE_TYPE/URL 未配置'
        }
      },
      { status: 503 }
    );
  }

  const store = getCatalogStore();
  if (!store) {
    return NextResponse.json({ error: '元数据存储不可用' }, { status: 503 });
  }
  if (!getCatalogCache()) {
    return NextResponse.json({ error: '缓存存储不可用' }, { status: 503 });
  }
  return null;
}
