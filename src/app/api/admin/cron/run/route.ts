import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getCronSchedulerStatus, runCronNow } from '@/lib/cron-scheduler';

export const runtime = 'nodejs';

/**
 * POST /api/admin/cron/run —— 立即执行一次定时任务（后台"立即执行一次"按钮）。
 * GET  —— 读取内置调度器状态（当前表达式、上次触发时间、上次结果）。
 */
export async function POST(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const result = await runCronNow();
  const body = result.ok ? { ok: true, ...result } : { ok: false, ...result };
  return NextResponse.json({ ...body, status: getCronSchedulerStatus() });
}

export async function GET(request: NextRequest) {
  const auth = getAuthInfoFromCookie(request);
  if (!auth?.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return NextResponse.json({ status: getCronSchedulerStatus() });
}
