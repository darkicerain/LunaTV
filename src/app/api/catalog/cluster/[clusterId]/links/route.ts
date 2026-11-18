 
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { fetchAndCacheMemberDetail,listClusterSources } from '@/lib/catalog/cluster';
import { getCatalogStore } from '@/lib/catalog/db';
import { getAvailableApiSites } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/cluster/:id/links
 * 主动填充/刷新某 cluster 全部成员的直链缓存（换源前预热）。
 * 仅对目录中存在且当前用户可用的 API 源回源；并发受控（≤3）。
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ clusterId: string }> }
) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ enabled: false });

  const { clusterId } = await params;
  if (!clusterId) return NextResponse.json({ error: '缺少 clusterId' }, { status: 400 });

  const body = await request.json().catch(() => ({}) as Record<string, unknown>);
  const onlyMissing = body.onlyMissing !== false;
  const maxConcurrency = Math.min(Math.max(Number(body.concurrency) || 3, 1), 5);

  const members = await listClusterSources(clusterId, { links: false });
  if (members.length === 0) {
    return NextResponse.json({ enabled: true, clusterId, filled: 0, skipped: 0, failed: 0 });
  }

  const apiSites = await getAvailableApiSites(authInfo.username);
  const siteByKey = new Map(apiSites.map((s) => [s.key, s]));

  const targets = members.filter((m) => {
    if (onlyMissing && m.cached) return false;
    return siteByKey.has(m.sourceKey);
  });

  const results = { filled: 0, skipped: 0, failed: 0 };
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const idx = cursor++;
      const m = targets[idx];
      const site = siteByKey.get(m.sourceKey);
      if (!site) {
        results.skipped++;
        continue;
      }
      const detail = await fetchAndCacheMemberDetail(clusterId, site, m.vodId);
      if (detail?.episodes?.length) results.filled++;
      else results.failed++;
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(maxConcurrency, targets.length) }, () => worker())
  );

  return NextResponse.json({ enabled: true, clusterId, ...results });
}
