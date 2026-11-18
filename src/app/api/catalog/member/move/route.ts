 
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/member/move
 * { sourceKey, vodId, toClusterId }
 * 手动把成员移动到另一个 cluster（档案检索页的修正操作），写审计日志。
 */
export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  const store = getCatalogStore()!;

  const body = await request.json().catch(() => null as null | {
    sourceKey?: string; vodId?: string; toClusterId?: string;
  });
  const { sourceKey, vodId, toClusterId } = body ?? {};
  if (!sourceKey || !vodId || !toClusterId) {
    return NextResponse.json({ error: '缺少 sourceKey/vodId/toClusterId' }, { status: 400 });
  }

  const member = await store.getMember(sourceKey, vodId);
  if (!member) return NextResponse.json({ error: '成员不存在' }, { status: 404 });
  const target = await store.getProfile(toClusterId);
  if (!target) return NextResponse.json({ error: '目标 cluster 不存在' }, { status: 404 });
  if (member.cluster_id === toClusterId) {
    return NextResponse.json({ ok: true, moved: 0, note: '已在目标 cluster' });
  }

  const authInfo = getAuthInfoFromCookie(request);
  const actor = authInfo?.username ? `user:${authInfo.username}` : 'admin';
  const now = Date.now();
  await store.moveMember(sourceKey, vodId, toClusterId, now);
  await store.recomputeMemberCounts([member.cluster_id, toClusterId], now);
  await store.logMerge({
    logId: `ml_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    action: 'move-member',
    fromId: member.cluster_id,
    toId: toClusterId,
    score: null,
    snapshot: JSON.stringify({ sourceKey, vodId, from: member.cluster_id }),
    actor,
    createdAt: now
  });
  return NextResponse.json({ ok: true, moved: 1 });
}
