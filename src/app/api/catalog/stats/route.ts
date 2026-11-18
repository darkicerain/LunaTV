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
  const cache = getCatalogCache();
  const cfg = getCatalogConfig();

  const stats = await store.stats();
  stats.cacheType = cfg.cacheType;

  let linksCache: Record<string, unknown> = {
    available: false,
    reason: cache ? 'unreachable' : 'not_configured'
  };
  if (cache) {
    // 直链缓存观测（无总量/单值上限，只做统计，决策 1.6 / §7）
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
    linksCache = {
      available: true,
      keys: playKeys.length,
      truncated: playKeys.length >= 20000,
      avgValueBytes: avgBytes,
      estimatedBytes: avgBytes * playKeys.length,
      ttlSeconds: cfg.ttlSeconds,
      cacheReachable: await cache.ping()
    };
  }

  return NextResponse.json({
    ...stats,
    storage: {
      dbType: cfg.dbType,
      dbPath: cfg.dbType === 'sqlite' ? cfg.dbPath : undefined,
      cacheType: cfg.cacheType
    },
    linksCache,
    flags: {
      userRecordsLocalId: cfg.userRecordsLocalId,
      syncNoLimit: cfg.syncNoLimit
    }
  });
}
