/**
 * 源级品类能力判定（决策 §16 D2）。
 * 视频源不以 is_adult / type(vod|shortdrama) 字段表达（已完全删除）——源的"成人""短剧"等属性
 * 统一由其分类映射（SourceConfig.categories[].kind）表达：
 * 某源只要有某个 kind 的启用分类，就具备该 kind 的能力。
 */

import { kindFromTypeName, type SourceCategoryMapping } from './kinds';

type CategorizedSource = {
  categories?: { id?: string; name: string; kind?: string; enabled?: boolean }[];
  name?: string;
  api?: string;
};

/** 源是否具备某个本地 kind（存在启用且映射到该 kind 的分类） */
export function sourceHasKind(
  source: CategorizedSource,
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
  return false;
}
