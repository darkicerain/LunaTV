/**
 * 判重规则（CATALOG_DECISIONS §21）
 * 权重与阈值的唯一定义处：db/sqlite.ts 的 scoreCandidate 使用这些常量，
 * 后台"视频目录"页面通过 /api/catalog/rules 展示同一份规则。
 */

export const DEDUP_RULES_VERSION = 2;

/** 置信度阈值：>= AUTO_MERGE 直接并入；>= REVIEW_FLOOR 入待确认队列 */
export const AUTO_MERGE_SCORE = 0.88;
export const REVIEW_SCORE_FLOOR = 0.62;

export const DEDUP_WEIGHTS = {
  /** 归一化标题全等（前提条件，不一致直接 0 分） */
  normTitle: 0.5,
  /** 季标记一致 */
  seasonToken: 0.15,
  /** 年份完全一致 */
  yearExact: 0.2,
  /** 年份相差 1 年 */
  yearOffByOne: 0.1,
  /** 一方缺少年份（中性） */
  yearMissing: 0.1,
  /** 品类一致 */
  kind: 0.05,
  /** 每个同名演员/导演，封顶 peopleMax */
  perPerson: 0.07,
  peopleMax: 0.21,
  /** 归一后地区有交集 / 明确无交集（减分） */
  regionMatch: 0.1,
  regionConflict: -0.08,
  /** 归一后语言有交集 / 明确无交集（减分） */
  languageMatch: 0.07,
  languageConflict: -0.05
} as const;

export interface DedupRuleDoc {
  version: number;
  autoMergeScore: number;
  reviewScoreFloor: number;
  rules: Array<{ signal: string; weight: number; note: string }>;
  excluded: Array<{ signal: string; note: string }>;
}

/** 后台展示用的规则说明 */
export function describeDedupRules(): DedupRuleDoc {
  const w = DEDUP_WEIGHTS;
  return {
    version: DEDUP_RULES_VERSION,
    autoMergeScore: AUTO_MERGE_SCORE,
    reviewScoreFloor: REVIEW_SCORE_FLOOR,
    rules: [
      { signal: 'normTitle', weight: w.normTitle, note: '归一化标题全等（不满足直接判 0 分）' },
      { signal: 'seasonToken', weight: w.seasonToken, note: '季标记一致；双方都有且不同直接 0 分' },
      { signal: 'year', weight: w.yearExact, note: '年份完全一致' },
      { signal: 'year±1', weight: w.yearOffByOne, note: '年份相差 1 年' },
      { signal: 'year-missing', weight: w.yearMissing, note: '一方缺少年份（中性加分）' },
      { signal: 'kind', weight: w.kind, note: '品类一致（电影/剧集/综艺…）' },
      { signal: 'people:n', weight: w.perPerson, note: `每个同名演员/导演 +${w.perPerson}，最多 ${w.peopleMax}` },
      { signal: 'region:n', weight: w.regionMatch, note: '归一后地区有交集' },
      { signal: 'region-conflict', weight: w.regionConflict, note: '双方都有地区且明确不一致（减分）' },
      { signal: 'language:n', weight: w.languageMatch, note: '归一后语言有交集' },
      { signal: 'language-conflict', weight: w.languageConflict, note: '双方都有语言且明确不一致（减分）' }
    ],
    excluded: [
      {
        signal: '豆瓣评分',
        note: 'v2 起不再参与判重：评分是元数据而非身份特征，同分不同片/同片不同分都很常见'
      },
      {
        signal: '简介 / 海报',
        note: '各源文案差异大，不作为判重信号'
      }
    ]
  };
}
