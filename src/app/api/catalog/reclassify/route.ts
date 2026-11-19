/* eslint-disable no-console */
/**
 * POST /api/catalog/reclassify  { limit?: number, after?: string }
 * 重跑档案 kind（按当前源分类映射与关键词规则）。分批调用直至 completed=true。
 */

import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { reclassifyProfiles } from '@/lib/catalog/reclassify';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const body = await request.json().catch(() => ({}) as Record<string, unknown>);
  const limit = Number.isFinite(Number(body.limit))
    ? Math.max(1, Math.min(Number(body.limit), 2000))
    : 500;
  const after = typeof body.after === 'string' ? body.after : '';

  const result = await reclassifyProfiles({ limit, after });
  return NextResponse.json(result);
}
