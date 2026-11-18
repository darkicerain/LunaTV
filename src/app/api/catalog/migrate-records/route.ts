import { NextRequest, NextResponse } from 'next/server';

import { catalogApiGuard } from '@/lib/catalog/api-auth';
import { getCatalogStore } from '@/lib/catalog/db';
import type { RecordKind } from '@/lib/catalog/types';
import { db } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 旧 storage key（<sourceKey>+<vodId>）解析。按最后一个 '+' 分割，兼容 ID 含 '+'。 */
function splitStorageKey(key: string): { sourceKey: string; vodId: string } | null {
  const i = key.lastIndexOf('+');
  if (i <= 0 || i === key.length - 1) return null;
  return { sourceKey: key.slice(0, i), vodId: key.slice(i + 1) };
}

interface UserMigrateStat {
  username: string;
  scanned: number;
  linked: number;
  created: number;
  unresolved: number;
}

interface MigrateReport {
  users: number;
  scanned: number;
  linked: number;
  created: number;
  unresolved: number;
  written: number;
  perUser: UserMigrateStat[];
  startedAt: number;
  tookMs: number;
}

/**
 * POST /api/catalog/migrate-records
 * §4.2 一次性回填：把旧 play_records / favorites / reminders 关联到 cluster，
 * 写 catalog_record_map 与 user_media_records（旧表保留，可回滚）。幂等可重跑。
 */
export async function POST(request: NextRequest) {
  const denied = await catalogApiGuard(request);
  if (denied) return denied;

  const store = getCatalogStore()!;
  const storage = db;
  const startedAt = Date.now();
  const now = startedAt;

  const users = await storage.getAllUsers();
  const report: MigrateReport = {
    users: users.length,
    scanned: 0,
    linked: 0,
    created: 0,
    unresolved: 0,
    written: 0,
    perUser: [],
    startedAt,
    tookMs: 0
  };

  const kinds: Array<{
    kind: RecordKind;
    load: (username: string) => Promise<Record<string, any>>;
  }> = [
    { kind: 'playrecord', load: (u) => storage.getAllPlayRecords(u) },
    { kind: 'favorite', load: (u) => storage.getAllFavorites(u) },
    { kind: 'reminder', load: (u) => storage.getAllReminders(u) }
  ];

  for (const username of users) {
    const stat: UserMigrateStat = {
      username,
      scanned: 0,
      linked: 0,
      created: 0,
      unresolved: 0
    };

    for (const { kind, load } of kinds) {
      let all: Record<string, any> = {};
      try {
        all = await load(username);
      } catch {
        continue;
      }

      for (const [storageKey, rec] of Object.entries(all || {})) {
        stat.scanned++;
        if (!rec?.title || !rec?.source_name) {
          stat.unresolved++;
          continue;
        }
        const parsed = splitStorageKey(storageKey);
        if (!parsed) {
          stat.unresolved++;
          await store.mapRecordKey(storageKey, '', false);
          continue;
        }

        const existing = await store.lookupRecordKey(storageKey);
        let clusterId = existing?.resolved === 1 ? existing.cluster_id : '';

        if (!clusterId) {
          const member = await store.getMember(parsed.sourceKey, parsed.vodId);
          if (member) {
            clusterId = member.cluster_id;
            stat.linked++;
          } else {
            try {
              const res = await store.ingest({
                sourceKey: parsed.sourceKey,
                vodId: parsed.vodId,
                title: rec.title,
                year: rec.year,
                poster: rec.cover,
                remarks: rec.remarks,
                doubanId: rec.douban_id,
                typeName: rec.type
              });
              clusterId = res.clusterId;
              if (res.created) stat.created++;
              else stat.linked++;
            } catch {
              clusterId = '';
            }
          }
        } else {
          stat.linked++;
        }

        if (!clusterId) {
          stat.unresolved++;
          await store.mapRecordKey(storageKey, '', false);
          continue;
        }

        await store.mapRecordKey(storageKey, clusterId, true);
        await store.upsertUserRecord({
          username,
          cluster_id: clusterId,
          kind,
          active_source_key: parsed.sourceKey,
          active_vod_id: parsed.vodId,
          episode_index: rec.index ?? 0,
          play_time: rec.play_time ?? 0,
          total_time: rec.total_time ?? 0,
          title: rec.title,
          cover: rec.cover,
          year: rec.year,
          total_episodes: rec.total_episodes ?? 0,
          remarks: rec.remarks,
          douban_id: rec.douban_id ? String(rec.douban_id) : null,
          type: rec.type,
          origin: rec.origin,
          search_title: rec.search_title,
          created_at: rec.save_time || now,
          updated_at: rec.save_time || now
        });
        report.written++;
      }
    }

    report.scanned += stat.scanned;
    report.linked += stat.linked;
    report.created += stat.created;
    report.unresolved += stat.unresolved;
    report.perUser.push(stat);
  }

  report.tookMs = Date.now() - startedAt;
  await store.setMeta('records_migrated_at', String(Date.now()));
  await store.setMeta('records_migrate_report', JSON.stringify(report));

  return NextResponse.json(report);
}

/** GET /api/catalog/migrate-records — 迁移状态（只读） */
export async function GET(request: NextRequest) {
  const denied = await catalogApiGuard(request);
  if (denied) return denied;

  const store = getCatalogStore()!;
  const at = await store.getMeta('records_migrated_at');
  const reportJson = await store.getMeta('records_migrate_report');
  if (reportJson) {
    try {
      return NextResponse.json(JSON.parse(reportJson));
    } catch {
      /* 报告损坏则回退旧形态 */
    }
  }
  const mapped = await store.stats();
  return NextResponse.json({
    lastRunAt: at ? Number.parseInt(at, 10) : null,
    migrated: !!at,
    records: mapped.members
  });
}
