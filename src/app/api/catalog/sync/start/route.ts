 
import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { isSyncRunning,startFullSync, stopFullSync } from '@/lib/catalog/sync';
import { getAvailableApiSites } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/sync/start  { sources?: string[], pageDelayMs?: number, concurrency?: number }
 * 启动 Tier B/C 全量同步（后台长跑，一次调用持续到全部完成；源之间并发执行）。
 * DELETE /api/catalog/sync/start 请求优雅停止（同一路径，避免额外路由）。
 */
export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const body = await request.json().catch(() => ({}) as Record<string, unknown>);
  const sources = Array.isArray(body.sources)
    ? (body.sources as unknown[]).map((s) => String(s))
    : undefined;
  const pageDelayMs = Number.isFinite(Number(body.pageDelayMs))
    ? Math.max(Number(body.pageDelayMs), 0)
    : undefined;
  const concurrency = Number.isFinite(Number(body.concurrency)) && Number(body.concurrency) > 0
    ? Number(body.concurrency)
    : undefined;

  if (isSyncRunning()) {
    return NextResponse.json(
      { started: false, reason: 'already-running' },
      { status: 409 }
    );
  }

  const sites = await getAvailableApiSites();
  if (sites.length === 0) return NextResponse.json({ error: '无可用源' }, { status: 400 });

  const started = await startFullSync(sites, { sources, pageDelayMs, concurrency });
  return NextResponse.json({
    started,
    sources: sources ?? sites.map((s) => s.key),
    note: '后台长跑：进度见 GET /api/catalog/sync/status；重复调用幂等'
  });
}

export async function DELETE(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  stopFullSync();
  return NextResponse.json({ stopping: true });
}
