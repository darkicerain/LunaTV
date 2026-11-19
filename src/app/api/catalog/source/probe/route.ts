/* eslint-disable no-console */
/**
 * 源检测：验证 API 有效性并解析分类树（ttype）。
 * 用于后台"添加/编辑视频源"时的有效性检测与分类→kind 映射编辑（CATALOG_DECISIONS §15）。
 * GET /api/catalog/source/probe?api=<url>
 */

import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { API_CONFIG } from '@/lib/config';
import { kindFromTypeName, type SourceCategoryMapping } from '@/lib/catalog/kinds';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const deny = await catalogApiGuard(request);
  if (deny) return deny;

  const api = new URL(request.url).searchParams.get('api')?.trim();
  if (!api || !/^https?:\/\//i.test(api)) {
    return NextResponse.json({ ok: false, error: 'api 参数无效' });
  }

  const fetchTtl = async (url: string, ms: number) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const res = await fetch(url, {
        headers: API_CONFIG.search.headers,
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const data = await fetchTtl(`${api}${api.includes('?') ? '&' : '?'}ac=videolist`, 15000);
    const total = Number(data?.total ?? 0);
    const list = Array.isArray(data?.list) ? data.list : Array.isArray(data?.data) ? data.data : [];
    const rawTypes = Array.isArray(data?.ttype) ? data.ttype : [];
    const categories: SourceCategoryMapping[] = rawTypes.map((t: any) => {
      const name = String(t?.type_name ?? t?.name ?? '');
      return {
        id: String(t?.type_id ?? t?.id ?? ''),
        name,
        kind: kindFromTypeName(name),
        enabled: true
      };
    });
    return NextResponse.json({
      ok: true,
      reachable: true,
      total,
      sample: list.length > 0,
      categories,
      supportsTtype: categories.length > 0
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      reachable: false,
      error: (err as Error)?.message ?? String(err)
    });
  }
}
