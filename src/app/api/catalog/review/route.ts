 
import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';
import { reviewAction } from '@/lib/catalog/merge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/review?status=pending&limit=20&offset=0
 * 读取人工审核队列（管理员）。
 */
export async function GET(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;
  const store = getCatalogStore()!;

  const { searchParams } = new URL(request.url);
  const status = ['pending', 'approved', 'rejected', 'auto_merged'].includes(
    searchParams.get('status') || 'pending'
  )
    ? (searchParams.get('status') as string)
    : 'pending';
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 20, 1), 100);
  const offset = Math.max(Number(searchParams.get('offset')) || 0, 0);

  const items = await store.listReviews(status, limit, offset);
  const total = await store.countReviews(status);
  const profiles = new Map<string, unknown>();
  for (const it of items) {
    for (const id of [it.left_cluster, it.right_cluster]) {
      if (id && !profiles.has(id)) {
        profiles.set(id, await store.getProfile(id));
      }
    }
  }

  return NextResponse.json({
    total,
    items: items.map((it) => ({
      ...it,
      left: profiles.get(it.left_cluster) ?? null,
      right: it.right_cluster ? (profiles.get(it.right_cluster) ?? null) : null
    }))
  });
}

/**
 * POST /api/catalog/review  { reviewId, decision: approve|reject|keep_apart }
 */
export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const body = await request.json().catch(() => null as null | { reviewId?: string; decision?: string });
  const decision = body?.decision;
  if (!body?.reviewId || !['approve', 'reject', 'keep_apart'].includes(decision || '')) {
    return NextResponse.json({ error: '缺少 reviewId 或 decision' }, { status: 400 });
  }

  const authInfo = getAuthInfoFromCookie(request);
  const actor = authInfo?.username ? `user:${authInfo.username}` : 'admin';
  const res = await reviewAction(body.reviewId, decision as 'approve' | 'reject' | 'keep_apart', actor);
  return NextResponse.json(res, { status: res.ok ? 200 : 400 });
}
