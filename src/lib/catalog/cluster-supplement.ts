/**
 * 播放页换源补充：从去重目录（cluster lookup）挑选需要补取详情的成员。
 *
 * 目录快速路径（/api/search）返回的成员 episodes 为空，不能视为“已存在”，
 * 否则换源面板会因过滤空集数而只剩当前源。
 */

export interface ClusterMemberLike {
  sourceKey: string;
  vodId: string;
  state?: string;
  episodeCount?: number;
}

export interface ExistingEpisodeLike {
  source: string;
  id: string;
  episodes?: unknown[];
}

/** 只有带集数的结果才算已取到，可跳过补取详情 */
export function existingKeysWithEpisodes(existing: ExistingEpisodeLike[]): Set<string> {
  return new Set(
    existing
      .filter((s) => Array.isArray(s.episodes) && s.episodes.length > 0)
      .map((s) => `${s.source}|${s.id}`)
  );
}

/** 过滤 active 成员、排除已有结果，并按集数降序截取上限 */
export function selectClusterMembers<T extends ClusterMemberLike>(
  members: T[],
  have: Set<string>,
  limit = 10
): T[] {
  return members
    .filter((m) => !m.state || m.state === "active")
    .filter((m) => !have.has(`${m.sourceKey}|${m.vodId}`))
    .sort((a, b) => (b.episodeCount || 0) - (a.episodeCount || 0))
    .slice(0, limit);
}
