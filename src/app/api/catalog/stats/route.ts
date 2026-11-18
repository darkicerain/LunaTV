import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogCache } from '@/lib/catalog/cache';
import { getCatalogConfig } from '@/lib/catalog/config';
import { getCatalogStore } from '@/lib/catalog/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/catalog/stats — 目录概览（管理员鉴权）
 */
export async function GET(request: NextRequest) {
  const denied = await catalogApiGuard(request);
  if (denied) return denied;

  const store = getCatalogStore()!;
  const cache = getCatalogCache()!;
  const cfg = getCatalogConfig();

  const stats = await store.stats();
  stats.cacheType = cfg.cacheType;

  // 直链缓存观测（无总量上限，只做统计与告警提示，§7）
  const playKeys = await cache.scan('cat:play:', 20000);
  let sampleBytes = 0;
  let sampled = 0;
  const sampleKeys = playKeys.slice(0, 20);
  for (const k of sampleKeys) {
    const raw = await cache.get<{ bytes?: number }>(k);
    if (raw?.bytes) {
      sampleBytes += raw.bytes;
      sampled++;
    }
  }
  const avgBytes = sampled > 0 ? Math.round(sampleBytes / sampled) : 0;

  return NextResponse.json({
    ...stats,
    linksCache: {
      keys: playKeys.length,
      truncated: playKeys.length >= 20000,
      avgValueBytes: avgBytes,
      estimatedBytes: avgBytes * playKeys.length,
      ttlSeconds: cfg.ttlSeconds,
      maxValueBytes: cfg.maxValueBytes,
      cacheReachable: await cache.ping()
    },
    flags: {
      userRecordsLocalId: cfg.userRecordsLocalId,
      syncNoLimit: cfg.syncNoLimit
    }
  });
}
