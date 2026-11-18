import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';
import { getSyncProgress, isSyncRunning } from '@/lib/catalog/sync';
import { getAvailableApiSites } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/sync/status
 * 各源游标（catalog_source_state）+ 实时进度（KV cat:sync:progress）+ 运行标记。
 */
export async function GET(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  const store = getCatalogStore()!;

  const sites = await getAvailableApiSites();
  const states = [];
  for (const s of sites) {
    const st = await store.getSourceState(s.key);
    if (st) states.push({ ...st, name: s.name });
  }
  const progress = await getSyncProgress(sites.map((s) => s.key));

  return NextResponse.json({
    running: isSyncRunning(),
    sources: sites.map((s) => ({ key: s.key, name: s.name })),
    states,
    progress
  });
}
