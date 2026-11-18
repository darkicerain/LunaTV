 
/**
 * 合并/拆分流程与撤销（CATALOG_DESIGN.md §4.5 / §6.2，P4）
 * - mergeClusters(fromId → toId)：移动全部成员、重算计数、from 标记 merged、写 merge_log（含快照）
 * - undoMerge(logId)：按快照把成员移回 from、恢复状态
 * - 审核队列的 approve/reject/keep-apart 走 reviewAction()
 */

import { getCatalogStore } from './db';
import type { CatalogReviewItem } from './types';

export interface MergeResult {
  ok: boolean;
  logId?: string;
  moved?: number;
  error?: string;
}

/** 合并两个 cluster：from 的全部成员移到 to */
export async function mergeClusters(
  fromId: string,
  toId: string,
  opts: { score?: number; actor: string }
): Promise<MergeResult> {
  const store = getCatalogStore();
  if (!store) return { ok: false, error: 'catalog disabled' };
  if (!fromId || !toId || fromId === toId) {
    return { ok: false, error: 'clusterId 无效' };
  }
  const from = await store.getProfile(fromId);
  const to = await store.getProfile(toId);
  if (!from || !to) return { ok: false, error: 'cluster 不存在' };

  const members = await store.listMembers(fromId);
  const snapshot = JSON.stringify({
    from: { id: fromId, profile: from },
    to: { id: toId, profile: to },
    members: members.map((m) => ({ source_key: m.source_key, vod_id: m.vod_id }))
  });

  const now = Date.now();
  let moved = 0;
  for (const m of members) {
    await store.moveMember(m.source_key, m.vod_id, toId, now);
    moved++;
  }
  await store.recomputeMemberCounts([fromId, toId], now);
  await store.setProfileState(fromId, 'merged', now);

  const logId = `ml_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await store.logMerge({
    logId,
    action: 'merge',
    fromId,
    toId,
    score: opts.score ?? null,
    snapshot,
    actor: opts.actor,
    createdAt: now
  });
  return { ok: true, logId, moved };
}

/** 按 merge_log 快照撤销一次合并 */
export async function undoMerge(logId: string, actor: string): Promise<MergeResult> {
  const store = getCatalogStore();
  if (!store) return { ok: false, error: 'catalog disabled' };
  const log = await store.getMergeLog(logId);
  if (!log) return { ok: false, error: 'merge log 不存在' };
  if (log.action !== 'merge') return { ok: false, error: '仅支持撤销 merge' };
  if (log.undone) return { ok: false, error: '已撤销过' };

  let snap: {
    from: { id: string; profile: unknown };
    to: { id: string };
    members: Array<{ source_key: string; vod_id: string }>;
  };
  try {
    snap = JSON.parse(log.snapshot);
  } catch {
    return { ok: false, error: '快照损坏' };
  }

  const now = Date.now();
  let moved = 0;
  for (const m of snap.members) {
    await store.moveMember(m.source_key, m.vod_id, snap.from.id, now);
    moved++;
  }
  await store.recomputeMemberCounts([snap.from.id, snap.to.id], now);
  await store.setProfileState(snap.from.id, 'active', now);
  await store.markMergeLogUndone(logId, actor, now);
  return { ok: true, logId, moved };
}

/**
 * 审核队列裁决：
 * - approve（merge_candidate）：把 right 合并进 left，并标记审核通过
 * - reject：仅标记拒绝（保持两个独立 cluster）
 * - keep_apart（split_suspect/ext_id_conflict）：标记拒绝 + 双方保留
 */
export async function reviewAction(
  reviewId: string,
  decision: 'approve' | 'reject' | 'keep_apart',
  actor: string
): Promise<{ ok: boolean; merge?: MergeResult; error?: string }> {
  const store = getCatalogStore();
  if (!store) return { ok: false, error: 'catalog disabled' };
  const item: CatalogReviewItem | null = await store.getReview(reviewId);
  if (!item) return { ok: false, error: 'review 不存在' };
  if (item.status !== 'pending') return { ok: false, error: '已处理过' };

  let merge: MergeResult | undefined;
  if (decision === 'approve') {
    if (!item.right_cluster) return { ok: false, error: '缺少 right_cluster' };
    merge = await mergeClusters(item.right_cluster, item.left_cluster, {
      score: item.score,
      actor
    });
    if (!merge.ok) return { ok: false, merge, error: merge.error };
  }

  await store.decideReview(reviewId, decision === 'approve' ? 'approved' : 'rejected', actor);
  return { ok: true, merge };
}
