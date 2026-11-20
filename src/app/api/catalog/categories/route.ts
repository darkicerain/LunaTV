/**
 * GET /api/catalog/categories?kind=adult
 * 某个 kind 下各源侧分类（type_name）的档案计数，用于频道页分类标签行
 * （CATALOG_DECISIONS §16 C3）。免登录可用。
 */

import { NextRequest, NextResponse } from 'next/server';

import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ categories: [], enabled: false });

  const sp = new URL(request.url).searchParams;
  const kind = sp.get('kind') || '';
  if (!kind) return NextResponse.json({ error: '缺少 kind' }, { status: 400 });

  const categories = store.listKindTypeNames(kind);
  return NextResponse.json({ categories, enabled: true });
}
