/* eslint-disable no-console */
/**
 * 判重门面（L0-L5 判定逻辑在 Store 内实现，见 db/sqlite.ts resolve()）。
 * 这里只负责"目录是否开启"的判断与安全兜底。
 */

import { getCatalogStore } from './db';
import type { IngestCandidate, ResolveDecision } from './types';

const NO_MATCH: ResolveDecision = {
  level: 'L5_NEW',
  clusterId: '',
  score: 0,
  matchedOn: 'catalog-disabled',
  needsReview: false
};

export async function resolveCandidate(
  c: IngestCandidate
): Promise<ResolveDecision> {
  const store = getCatalogStore();
  if (!store) return NO_MATCH;
  try {
    return await store.resolve(c);
  } catch (err) {
    console.error('[catalog] resolve failed:', (err as Error)?.message ?? err);
    return NO_MATCH;
  }
}
