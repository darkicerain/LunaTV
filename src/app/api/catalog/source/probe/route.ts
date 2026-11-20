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
    let categories: SourceCategoryMapping[] = rawTypes.map((t: any) => {
      const name = String(t?.type_name ?? t?.name ?? '');
      return {
        id: String(t?.type_id ?? t?.id ?? ''),
        name,
        kind: kindFromTypeName(name),
        enabled: true
      };
    });
    // 无 ttype 分类树的源：从前几页条目的 type_id/type_name 聚合分类树（决策 §16 D1）
    let aggregatedFromItems = false;
    if (categories.length === 0) {
      const seen = new Map<string, string>();
      const collect = (payload: any) => {
        const arr = Array.isArray(payload?.list) ? payload.list : Array.isArray(payload?.data) ? payload.data : [];
        for (const r of arr) {
          const id = String(r?.type_id ?? '');
          const name = String(r?.type_name ?? '').trim();
          if (name) seen.set(id || name, name);
        }
      };
      collect(data);
      for (let pg = 2; pg <= 3; pg++) {
        try {
          collect(await fetchTtl(`${api}${api.includes('?') ? '&' : '?'}ac=videolist&pg=${pg}`, 15000));
        } catch {
          break;
        }
      }
      categories = [...seen.entries()].map(([id, name]) => ({
        id,
        name,
        kind: kindFromTypeName(name),
        enabled: true
      }));
      aggregatedFromItems = categories.length > 0;
    }
    return NextResponse.json({
      ok: true,
      reachable: true,
      total,
      sample: list.length > 0,
      categories,
      supportsTtype: rawTypes.length > 0,
      aggregatedFromItems
    });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      reachable: false,
      error: (err as Error)?.message ?? String(err)
    });
  }
}
