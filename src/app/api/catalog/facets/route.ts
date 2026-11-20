/**
 * GET /api/catalog/facets?kind=&q=
 * 当前品类/关键词上下文下的可点选筛选项：分类(type_name)/年份/地区/语言。
 * 供 /browse 影视资源 Tab 的点击筛选行使用（CATALOG_DECISIONS §19）。
 */

import { NextRequest, NextResponse } from 'next/server';

import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ facets: null, enabled: false });

  const { searchParams } = new URL(request.url);
  const kind = searchParams.get('kind') || '';
  const q = searchParams.get('q') || '';

  try {
    const facets = store.listProfileFacets(kind, q);
    return NextResponse.json({ facets, enabled: true });
  } catch {
    return NextResponse.json({ facets: null, enabled: false });
  }
}
