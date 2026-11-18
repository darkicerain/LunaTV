import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getCatalogCache } from '@/lib/catalog/cache';
import { getCatalogConfig } from '@/lib/catalog/config';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KINDS = ['playrecord', 'favorite', 'reminder'] as const;

/**
 * GET /api/catalog/records?kind=playrecord|favorite|reminder&limit=50
 * P6 灰度读 API：按本地 cluster_id 聚合读取用户记录（CATALOG_DESIGN.md §4.2）。
 * - 未开启 CATALOG_USER_RECORDS_LOCAL_ID 时返回 503，前端继续走旧接口
 * - 响应保持与旧接口兼容的 key 语义（<source>+<vodId>），并附带 cluster_id / active_* 字段
 */
export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  const cfg = getCatalogConfig();
  if (!cfg.enabled || !cfg.userRecordsLocalId) {
    return NextResponse.json({ error: '本地 ID 记录未启用' }, { status: 503 });
  }
  const store = getCatalogStore();
  if (!store || !getCatalogCache()) {
    return NextResponse.json({ error: '目录存储不可用' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const kindRaw = searchParams.get('kind') || 'playrecord';
  if (!(KINDS as readonly string[]).includes(kindRaw)) {
    return NextResponse.json({ error: 'kind 非法' }, { status: 400 });
  }
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 50, 1), 200);

  const rows = await store.listUserRecords(authInfo.username, kindRaw, limit);
  const records: Record<string, unknown> = {};
  for (const r of rows) {
    // 与旧接口 key 语义对齐：<source>+<vodId>；无活动源时以 cluster 作 key
    const key =
      r.active_source_key && r.active_vod_id
        ? `${r.active_source_key}+${r.active_vod_id}`
        : `cluster+${r.cluster_id}`;
    records[key] = {
      ...r,
      key,
      source_name: r.active_source_key ?? '',
      index: r.episode_index
    };
  }

  return NextResponse.json({
    kind: kindRaw,
    localId: true,
    count: rows.length,
    records
  });
}
