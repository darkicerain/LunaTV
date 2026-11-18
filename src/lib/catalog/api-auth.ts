import { NextRequest, NextResponse } from 'next/server';

import { getAdminRoleFromRequest } from '@/lib/admin-auth';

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
        error: '目录元数据库不可用',
        config: {
          dbType: cfg.dbType,
          cacheType: cfg.cacheType,
          reason:
            cfg.dbType === 'sqlite'
              ? 'SQLite 初始化失败'
              : 'CATALOG_DB_URL 未配置或该数据库类型暂无驱动'
        }
      },
      { status: 503 }
    );
  }

  // 决策 9.1：目录是项目组成部分，缓存不可用只降级直链缓存，不阻塞目录 API
  const store = getCatalogStore();
  if (!store) {
    return NextResponse.json({ error: '元数据存储不可用' }, { status: 503 });
  }
  return null;
}
