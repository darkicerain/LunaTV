import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';
import { undoMerge } from '@/lib/catalog/merge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/merge/undo?limit=50 — 审计列表（最近合并/撤销记录）
 * POST /api/catalog/merge/undo { logId } — 按快照撤销一次合并（管理员）
 */
export async function GET(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  const store = getCatalogStore()!;
  const { searchParams } = new URL(request.url);
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 50, 1), 200);
  const logs = await store.listMergeLogs(limit);
  return NextResponse.json({ logs });
}

export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const body = await request.json().catch(() => null as null | { logId?: string });
  if (!body?.logId) return NextResponse.json({ error: '缺少 logId' }, { status: 400 });

  const authInfo = getAuthInfoFromCookie(request);
  const actor = authInfo?.username ? `user:${authInfo.username}` : 'admin';
  const res = await undoMerge(body.logId, actor);
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
