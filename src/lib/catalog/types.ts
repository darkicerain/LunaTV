/**
 * Catalog 目录去重体系的共享类型（CATALOG_DESIGN.md §3.4 / §4）
 */

export type ClusterState = 'active' | 'merged' | 'split' | 'dead';
export type MemberState = 'active' | 'stale' | 'dead';
export type ExtIdType = 'douban' | 'tmdb' | 'imdb' | 'bangumi';
export type AliasType = 't2s' | 's2t' | 'digit' | 'strip';
export type TitleIndexKeyType = 'norm' | 'alias' | 'prefix3';
export type ReviewKind = 'merge_candidate' | 'split_suspect' | 'ext_id_conflict';
export type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'auto_merged';
export type RecordKind = 'playrecord' | 'favorite' | 'reminder';
/** 档案展示元数据（标题/海报/类型/年份）的取信来源，优先级 douban > tmdb > cms */
export type MetaSource = 'douban' | 'tmdb' | 'cms';

/** 元数据取信优先级：数值越大越可信（CATALOG_DESIGN.md §4.6） */
export const META_SOURCE_RANK: Record<MetaSource, number> = {
  cms: 1,
  tmdb: 2,
  douban: 3
};

export function metaRank(v?: string | null): number {
  return v === 'douban' || v === 'tmdb' || v === 'cms' ? META_SOURCE_RANK[v] : 0;
}

export interface CatalogProfile {
  cluster_id: string;
  canonical_title: string;
  norm_title: string;
  season_token: string;
  year: number;
  kind: string;
  type_name?: string | null;
  poster?: string | null;
  episode_count_max: number;
  primary_ext_type?: ExtIdType | null;
  primary_ext_id?: string | null;
  /** 地区/语言（豆瓣 countries/languages > TMDB origin_country/original_language > CMS vod_area/vod_lang） */
  region?: string | null;
  language?: string | null;
  /** 简介（豆瓣 summary > TMDB overview > CMS vod_content） */
  summary?: string | null;
  /** 更新状态备注（如"更新至20集"/"已完结"），取信优先级同展示字段 */
  remarks?: string | null;
  /** 豆瓣评分与评价人数（豆瓣 rating.value / rating.count） */
  douban_score?: number | null;
  douban_votes?: number | null;
  /** TMDB 评分与评价数（vote_average / vote_count） */
  tmdb_score?: number | null;
  tmdb_votes?: number | null;
  /** 展示元数据来源与其优先级（见 META_SOURCE_RANK） */
  meta_source?: MetaSource | string;
  meta_rank?: number;
  member_count: number;
  hit_count: number;
  norm_version: number;
  state: ClusterState;
  created_at: number;
  updated_at: number;
  last_confirmed_at: number;
}

export interface CatalogMember {
  source_key: string;
  vod_id: string;
  cluster_id: string;
  raw_title: string;
  raw_year: number;
  remarks?: string | null;
  /** CMS 侧的地区/语言/简介（vod_area / vod_lang / vod_content） */
  region?: string | null;
  language?: string | null;
  summary?: string | null;
  episode_group_cnt: number;
  has_ext_id: number;
  first_seen_at: number;
  last_seen_at: number;
  hit_count: number;
  miss_streak: number;
  state: MemberState;
}

export interface CatalogExternalId {
  id_type: ExtIdType;
  id_value: string;
  cluster_id: string;
  source_key?: string | null;
  /** 该外部站点自身的评分（豆瓣 rating.value / TMDB vote_average），同步时写入 */
  rating?: number | null;
  vote_count?: number | null;
  created_at: number;
}

export interface CatalogSourceState {
  source_key: string;
  tier: 'hot' | 'full';
  cursor_page: number;
  cursor_type?: string | null;
  supports_h_param?: number | null;
  watermark_ms: number;
  profile_count: number;
  member_count: number;
  stale_count: number;
  last_run_at: number;
  last_status?: string | null;
  last_error?: string | null;
}

export interface CatalogReviewItem {
  review_id: string;
  kind: ReviewKind;
  left_cluster: string;
  right_cluster?: string | null;
  score: number;
  evidence: string;
  status: ReviewStatus;
  decided_by?: string | null;
  decided_at?: number | null;
  created_at: number;
}

export interface UserMediaRecord {
  username: string;
  cluster_id: string;
  kind: RecordKind;
  active_source_key?: string | null;
  active_vod_id?: string | null;
  episode_index: number;
  play_time: number;
  total_time: number;
  title: string;
  cover?: string | null;
  year?: string | null;
  total_episodes: number;
  remarks?: string | null;
  douban_id?: string | null;
  type?: string | null;
  origin?: string | null;
  search_title?: string | null;
  created_at: number;
  updated_at: number;
}

/** 归一化管道的产物（§3.3，8 步） */
export interface NormalizedTitle {
  /** 最终归一标题，判重主键的一部分 */
  normTitle: string;
  /** 3 字符前缀桶，用于粗筛 */
  prefix3: string;
  /** 季/部标记，如 s1 / p2 / '' */
  seasonToken: string;
  /** 抽取到的年份，0 表示无 */
  year: number;
  /** 别名（繁简/数字互转/去标记变体） */
  aliases: string[];
  /** 归一化算法版本，用于后续批量重建 */
  normVersion: number;
  /** 从原始标题中剔除噪声后是否仍有有效字符 */
  ok: boolean;
  /** 由调用方注入的品类提示（type_name 推断），参与打分 */
  kindHint?: string;
}

/** 进入判重流程的一条源内视频数据（来自 SearchResult 或 detail） */
export interface IngestCandidate {
  sourceKey: string;
  vodId: string;
  title: string;
  year?: string | number;
  typeName?: string;
  remarks?: string;
  poster?: string;
  doubanId?: string | number;
  tmdbId?: string | number;
  episodeGroupCount?: number;
  /** 由源分类→本地 kind 映射得到的品类（配置优先）。空则由 kindHint 关键词兜底推断 */
  kind?: string;
  /** 演职人员（来自源数据或详情），用于演员/导演入库与判重打分 */
  actors?: string[];
  directors?: string[];
  /** CMS 侧地区/语言/简介（vod_area / vod_lang / vod_content） */
  region?: string;
  language?: string;
  summary?: string;
  /** CMS 自带的豆瓣评分（vod_douban_score），用于判重评分接近度信号 */
  doubanScore?: number;
}

/** 判重决策结果（§4：L0-L5） */
export type ResolveLevel =
  | 'L0_EXT_DOUBAN'
  | 'L1_EXT_OTHER'
  | 'L2_EXACT'
  | 'L3_YEAR_FUZZY'
  | 'L4_SCORED'
  | 'L5_NEW';

export interface ResolveDecision {
  level: ResolveLevel;
  clusterId: string;
  /** L4 自动合并的置信分；其他层级为 1 / 0 */
  score: number;
  matchedOn: string;
  needsReview: boolean;
  reviewId?: string;
}

export interface IngestResult {
  clusterId: string;
  decision: ResolveDecision;
  created: boolean;
}

/** 播放直链缓存条目（§3.5，KV 层） */
export interface CachedPlayLinks {
  clusterId: string;
  sourceKey: string;
  vodId: string;
  episodeTitles?: string[];
  links: string[];
  /** 完整详情对象（/api/detail 返回体），用于直读跳过上游详情请求 */
  detail?: unknown;
  cachedAt: number;
  ttlSeconds: number;
  /** 序列化字节数，用于 256KB 上限保护 */
  bytes: number;
}

/** 目录内检索命中（/api/catalog/search 用） */
export interface CatalogSearchHit {
  clusterId: string;
  title: string;
  seasonToken: string;
  year: number;
  kind: string;
  typeName?: string | null;
  poster?: string | null;
  primaryExtType?: string | null;
  primaryExtId?: string | null;
  /** 档案级地区/语言/简介/评分（列表展示用） */
  region?: string | null;
  language?: string | null;
  summary?: string | null;
  remarks?: string | null;
  doubanScore?: number | null;
  doubanVotes?: number | null;
  tmdbScore?: number | null;
  tmdbVotes?: number | null;
  /** 档案内容最近更新时间（毫秒），列表展示"更新日期"用 */
  updatedAt?: number | null;
  /** 展示元数据的取信来源（douban/tmdb/cms） */
  metaSource?: string | null;
  metaRank?: number;
  memberCount: number;
  hitCount: number;
  state: string;
  members: Array<{
    source_key: string;
    vod_id: string;
    raw_title: string;
    remarks?: string | null;
  }>;
}

/** 档案筛选检索（演员/导演/标签/年份/品类）见 CATALOG_DECISIONS §15 */
export interface ProfileFilterQuery {
  /** 关键词（标题/别名），可空 */
  query?: string;
  /** 品类过滤（movie/tv/anime/doc/short/adult），可空 */
  kind?: string;
  /** 源侧分类名（type_name）精确过滤（CATALOG_DECISIONS §16 C3：成人页分类标签行） */
  typeName?: string;
  /** 演员名（精确 norm 匹配优先，其次 LIKE） */
  actor?: string;
  /** 导演名 */
  director?: string;
  /** 标签名 */
  tag?: string;
  /** 年份（精确） */
  year?: number;
  /** 年份下限 */
  yearFrom?: number;
  /** 年份上限 */
  yearTo?: number;
  limit?: number;
  offset?: number;
}

/** 目录统计（管理页/健康检查用） */
export interface CatalogStats {
  enabled: boolean;
  dbType: string;
  cacheType: string;
  profiles: number;
  members: number;
  externalIds: number;
  aliases: number;
  pendingReviews: number;
  sources: CatalogSourceState[];
  normVersion: number;
  builtAt?: number;
  people?: number;
  tags?: number;
}
