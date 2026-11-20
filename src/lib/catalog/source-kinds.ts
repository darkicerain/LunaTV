/**
 * 源级品类能力判定（决策 §16 D2）。
 * 视频源不再以 is_adult / type(vod|shortdrama) 字段作为权威来源——源的"成人""短剧"等属性
 * 统一由其分类映射（SourceConfig.categories[].kind）表达：
 * 某源只要有某个 kind 的启用分类，就具备该 kind 的能力。
 * 为兼容尚未配置分类映射的旧配置，读取路径保留旧字段兜底（只读，不再写入）。
 */

import { kindFromTypeName, type SourceCategoryMapping } from './kinds';

type CategorizedSource = {
  categories?: { id?: string; name: string; kind?: string; enabled?: boolean }[];
  name?: string;
  api?: string;
};

/** 旧配置形态（is_adult / type 字段可能仍存在于存量配置中） */
type LegacyClassifiedSource = CategorizedSource & {
  is_adult?: boolean;
  type?: string;
};

/** 源是否具备某个本地 kind（存在启用且映射到该 kind 的分类；旧字段兜底） */
export function sourceHasKind(
  source: LegacyClassifiedSource,
  kind: Exclude<SourceCategoryMapping['kind'], ''>
): boolean {
  const cats = Array.isArray(source.categories) ? source.categories : [];
  if (
    cats.some(
      (c) =>
        c.enabled !== false &&
        (c.kind === kind || (!c.kind && kindFromTypeName(c.name) === kind))
    )
  ) {
    return true;
  }
  // 旧字段只读兼容：未配置分类映射的存量源仍按旧标记判定
  if (kind === 'adult' && source.is_adult === true) return true;
  if (kind === 'short' && source.type === 'shortdrama') return true;
  return false;
}
