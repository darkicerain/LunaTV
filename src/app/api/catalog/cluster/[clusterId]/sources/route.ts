import { NextRequest, NextResponse } from 'next/server';

import { listClusterSources } from '@/lib/catalog/cluster';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/cluster/:id/sources?check=1
 * 换源专用：返回各成员的可播放状态（直链缓存命中即视为可播）。
 * check=1 时额外对未命中的成员做轻量 HEAD 探测（可选，成本高）。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ clusterId: string }> }
) {
  // 免登录观看：目录查询对游客开放
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ enabled: false });

  const { clusterId } = await params;
  const { searchParams } = new URL(request.url);
  const wantLinks = searchParams.get('links') === '1';

  const sources = await listClusterSources(clusterId, { links: wantLinks });
  return NextResponse.json({
    enabled: true,
    clusterId,
    sources: sources.map((s) => ({
      sourceKey: s.sourceKey,
      vodId: s.vodId,
      // 成员级原始元数据（各源自己的标题/年份/备注），供后台人工审核对比
      rawTitle: s.title,
      rawYear: s.year,
      remarks: s.remarks,
      episodeCount: s.episodeCount,
      playable: s.cached,
      state: s.state,
      lastSeenAt: s.lastSeenAt,
      links: s.links,
      episodeTitles: s.episodeTitles
    })),
    count: sources.length
  });
}
