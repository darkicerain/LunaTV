/* eslint-disable no-console */
/**
 * 重跑分类（kind）后台任务（CATALOG_DECISIONS §15）
 * 当"源分类→kind"映射或关键词兜底规则调整后，用当前配置重新计算所有档案的 kind。
 * - 按 cluster 分批处理（游标为上一个 cluster_id），可中断
 * - 取信优先级不变：douban/tmdb 来源的档案 kind 由外部元数据决定，不覆盖（meta_rank >= 2）
 */

import { getConfig } from '@/lib/config';

import { getCatalogStore } from './db';
import { kindFromTypeName } from './kinds';

export interface ReclassifyResult {
  scanned: number;
  changed: number;
  skipped: number;
  completed: boolean;
  /** 本批最后一个 cluster_id；completed=false 时作为下一批的 after 游标 */
  lastClusterId?: string;
}

export async function reclassifyProfiles(
  opts: { limit?: number; after?: string } = {}
): Promise<ReclassifyResult> {
  const store = getCatalogStore();
  if (!store) return { scanned: 0, changed: 0, skipped: 0, completed: true };
  const config = await getConfig();
  const sources = new Map(
    (config.SourceConfig || []).map((s) => [
      s.key,
      Array.isArray(s.categories) ? s.categories : []
    ])
  );

  const cap = Math.max(1, Math.min(opts.limit ?? 500, 2000));
  const rows = store.listProfilesForReclassify(opts.after ?? '', cap);
  const out: ReclassifyResult = {
    scanned: rows.length,
    changed: 0,
    skipped: 0,
    completed: rows.length < cap
  };

  for (const r of rows) {
    // 外部元数据取信的档案不覆盖（其 kind 来自豆瓣/TMDB 的判定）
    if ((r.meta_rank ?? 0) >= 2) {
      out.skipped++;
      continue;
    }
    const mapping = sources.get(r.source_key) ?? [];
    const m = mapping.find(
      (c) => c.id === r.type_id || (c.name && c.name === r.type_name)
    );
    const kind = m?.kind || kindFromTypeName(r.type_name);
    if (kind && kind !== r.kind) {
      await store.setProfileKind(r.cluster_id, kind, Date.now());
      out.changed++;
    } else {
      out.skipped++;
    }
  }
  if (rows.length > 0) out.lastClusterId = rows[rows.length - 1].cluster_id;
  return out;
}
