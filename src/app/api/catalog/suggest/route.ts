/* eslint-disable no-console */
/**
 * GET /api/catalog/suggest?type=actor|director|tag&q=&limit=
 * 人物 / 标签自动补全（用于前台按演员、导演、标签筛选，CATALOG_DECISIONS §15）。
 * 免登录可用（游客也可浏览）。
 */

import { NextRequest, NextResponse } from 'next/server';

import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const store = getCatalogStore();
  if (!store) return NextResponse.json({ results: [], enabled: false });

  const sp = new URL(request.url).searchParams;
  const type = sp.get('type') || 'actor';
  const q = (sp.get('q') || '').trim();
  const limit = Math.min(Math.max(Number(sp.get('limit')) || 10, 1), 30);
  if (!q) return NextResponse.json({ results: [] });

  const results =
    type === 'tag'
      ? store.listTagSuggestions(q, limit)
      : store.listPersonSuggestions(q, limit);
  return NextResponse.json({ results, enabled: true });
}
