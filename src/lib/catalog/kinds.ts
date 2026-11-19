/**
 * 目录本地品类（kind）注册表与关键词兜底映射。
 * kind 是跨源统一的粗粒度品类，用于：
 *  - 前台按品类浏览（首页导航）
 *  - 判重护栏（kindConflict）与打分（scoreCandidate +0.1）
 * 各视频源自己的分类（苹果CMS 的 type_name / ttype）通过"源分类→kind"映射归一到这里。
 * 映射优先级：某源为该分类显式配置的 kind（见 SourceConfig.categories[].kind）> 关键词兜底。
 */

export type CatalogKind = 'movie' | 'tv' | 'anime' | 'doc' | 'short' | 'adult' | '';

/** 可分配给源分类的本地 kind（不含空串） */
export const ASSIGNABLE_KINDS: Array<{ value: Exclude<CatalogKind, ''>; label: string }> = [
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'anime', label: '动漫' },
  { value: 'doc', label: '综艺/纪实' },
  { value: 'short', label: '短剧' },
  { value: 'adult', label: '成人' },
];

/** 源分类 → 本地 kind 的显式映射（存于 SourceConfig.categories，见 §15） */
export interface SourceCategoryMapping {
  /** 源侧分类 ID（苹果CMS 的 type_id） */
  id: string;
  /** 源侧分类名（仅用于展示与兜底匹配） */
  name: string;
  /** 映射到的本地 kind；空串表示未决定 */
  kind: Exclude<CatalogKind, ''> | '';
  /** 是否入库：false 时该分类的数据不参与同步入库 */
  enabled: boolean;
}

/** 关键词兜底：分类名包含某关键词 → 对应 kind。顺序敏感（先匹配先返回）。 */
const KIND_KEYWORDS: Array<{ kind: Exclude<CatalogKind, ''>; keywords: string[] }> = [
  // 成人优先于"电视/动漫"等，避免"福利短剧""伦理片"被误判
  {
    kind: 'adult',
    keywords: ['福利', '理论', '情色', '伦理', '主播', '无码', '无套', '三级', 's级', '限制级', 'r18', 'adult', '禁播'],
  },
  { kind: 'anime', keywords: ['动漫', '动画', '番剧', '动漫片', '国漫', '日漫'] },
  { kind: 'doc', keywords: ['综艺', '纪录', '纪实', '脱口秀', '真人秀', '音乐', '少儿', '教育'] },
  { kind: 'short', keywords: ['短剧', '短影音', '短视频'] },
  { kind: 'movie', keywords: ['电影', '故事片', '影视'] },
  { kind: 'tv', keywords: ['电视', '剧集', '连续剧', '国产剧', '港剧', '美剧', '韩剧', '日剧', '海外剧'] },
];

/**
 * 把源分类名（type_name）映射为本地 kind。
 * 命中任一关键词即返回对应 kind；都不命中返回 ''（未知）。
 * 这是"无显式配置"时的兜底；若某源为该分类配置了 kind，应优先使用配置值。
 */
export function kindFromTypeName(typeName?: string | null): Exclude<CatalogKind, ''> | '' {
  const t = `${typeName ?? ''}`.toLowerCase();
  if (!t) return '';
  for (const { kind, keywords } of KIND_KEYWORDS) {
    if (keywords.some((k) => t.includes(k))) return kind;
  }
  return '';
}
