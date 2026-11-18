import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { clusterIdForMember, listClusterSources } from '@/lib/catalog/cluster';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/cluster/:clusterId?source=&id=
 * 档案详情 + 全部可用源。
 * 播放页不知道 clusterId，可用 ?source=&id= 由当前播放项反查 cluster（换源面板主路径）。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ clusterId: string }> }
) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ enabled: false });

  const { searchParams } = new URL(request.url);
  const { clusterId: pathId } = await params;
  const source = searchParams.get('source');
  const id = searchParams.get('id');

  let clusterId = pathId;
  if ((!clusterId || clusterId === 'lookup') && source && id) {
    clusterId = (await clusterIdForMember(source, id)) ?? '';
  }
  if (!clusterId) {
    return NextResponse.json({ enabled: true, found: false, cluster: null, sources: [] });
  }

  const cluster = await store.getProfile(clusterId);
  if (!cluster) {
    return NextResponse.json({ enabled: true, found: false, cluster: null, sources: [] });
  }
  const sources = await listClusterSources(clusterId, {
    links: searchParams.get('links') === '1'
  });

  return NextResponse.json({
    enabled: true,
    found: true,
    cluster,
    sources,
    count: sources.length
  });
}
