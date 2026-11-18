import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';
import { resolveCandidate } from '@/lib/catalog/resolve';
import type { IngestCandidate } from '@/lib/catalog/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/catalog/ingest
 * 目录旁路写入/判重探测（管理员鉴权）。
 * body: { items: IngestCandidate[] } 或 { mode: 'resolve', item: IngestCandidate }
 */
export async function POST(request: NextRequest) {
  const denied = await catalogApiGuard(request);
  if (denied) return denied;

  const store = getCatalogStore()!;
  const startedAt = Date.now();

  let body: {
    mode?: 'resolve' | 'ingest';
    item?: IngestCandidate;
    items?: IngestCandidate[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  if (body.mode === 'resolve') {
    if (!body.item) return NextResponse.json({ error: '缺少 item' }, { status: 400 });
    const decision = await resolveCandidate(body.item);
    return NextResponse.json({ decision, tookMs: Date.now() - startedAt });
  }

  const items = body.items ?? (body.item ? [body.item] : []);
  if (!Array.isArray(items) || items.length === 0) {
    return NextResponse.json({ error: '缺少 items' }, { status: 400 });
  }
  if (items.length > 500) {
    return NextResponse.json({ error: '单次最多 500 条' }, { status: 400 });
  }

  let ingested = 0;
  let created = 0;
  const errors: string[] = [];
  for (const item of items) {
    if (!item?.sourceKey || !item?.vodId || !item?.title) {
      errors.push(`无效条目: ${JSON.stringify(item).slice(0, 120)}`);
      continue;
    }
    try {
      const res = await store.ingest(item);
      ingested++;
      if (res.created) created++;
    } catch (err) {
      errors.push(`${item.sourceKey}+${item.vodId}: ${(err as Error)?.message ?? err}`);
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    total: items.length,
    ingested,
    created,
    errors: errors.slice(0, 20),
    tookMs: Date.now() - startedAt
  });
}
