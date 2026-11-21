import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import {
  getMetaTaskStatus,
  isMetaTaskRunning,
  startMetaTask,
  stopMetaTask
} from '@/lib/catalog/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/meta  { limit? }（limit=0 表示不限，直到候选耗尽）
 * 启动后台元数据任务：豆瓣 ID 匹配 → TMDB ID 匹配 → 按 豆瓣 > TMDB 优先级充实（含评分）。
 * 任务可反复启动、断点续跑（未命中的档案进入冷却期），候选耗尽后自动结束。见 CATALOG_DECISIONS §23。
 * GET /api/catalog/meta  查询任务状态与上次统计。
 * DELETE /api/catalog/meta  请求停止当前任务。
 */
export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const body = await request.json().catch(() => ({}) as Record<string, unknown>);
  const limit = Number.isFinite(Number(body.limit)) ? Math.max(0, Number(body.limit)) : 0;

  if (isMetaTaskRunning()) {
    return NextResponse.json(
      { started: false, reason: 'already-running' },
      { status: 409 }
    );
  }

  const started = startMetaTask({ limit });
  return NextResponse.json({
    started,
    limit,
    note: '后台长跑：进度见 GET /api/catalog/meta；重复调用幂等'
  });
}

export async function GET(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  return NextResponse.json(getMetaTaskStatus());
}

export async function DELETE(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  stopMetaTask();
  return NextResponse.json({ stopping: true });
}
