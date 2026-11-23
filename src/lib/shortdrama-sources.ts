/**
 * 短剧聚合取数（决策 §29）。
 *
 * 统一 categories / list / recommend / search 四个路由的口径：
 *  - 分类一律来自后台「源分类映射」里判定为 short 的分类，按分类名聚合成规范分类；
 *  - 查询某个规范分类时，只把该分类在**该源自己的** type_id 发给该源，
 *    绝不用别的源的 id（苹果CMS 的 type_id 各源自定，跨源无意义）。
 */

import { kindFromTypeName } from './catalog/kinds';
import { getConfig } from './config';
import {
  buildCanonicalShortDramaCategories,
  type CanonicalShortDramaCategory,
  findCanonicalCategory,
  mapWireItem,
  type ShortDramaWireItem,
} from './shortdrama-categories';
import { DEFAULT_USER_AGENT } from './user-agent';

// 未配置任何 short 分类映射时的兜底资源站
export const DEFAULT_SHORT_DRAMA_API =
  'https://tyyszyapi.com/api.php/provide/vod';

const FETCH_TIMEOUT_MS = 10000;

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, {
    headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
  return response.json();
}

/** 单个源的分类树（ac=list 的 class） */
async function fetchClassList(
  api: string,
): Promise<{ type_id: number; type_name: string }[]> {
  const data = await fetchJson(`${api}?ac=list`);
  return (data.class || [])
    .map((cat: any) => ({
      type_id: Number(cat.type_id ?? cat.id),
      type_name: `${cat.type_name ?? cat.name ?? ''}`,
    }))
    .filter((cat: any) => Number.isFinite(cat.type_id) && cat.type_name);
}

/**
 * 没有配置 short 分类映射时，用某个源的 class 现场推一份（走 kindFromTypeName 关键词兜底）。
 * 这样短剧页仍可用，且不会把综艺/动漫混进来。
 */
async function inferCategoryTree(
  api: string,
): Promise<CanonicalShortDramaCategory[]> {
  const classList = await fetchClassList(api);
  return buildCanonicalShortDramaCategories([
    {
      key: 'default',
      name: '默认短剧源',
      api,
      categories: classList
        .filter((cat) => kindFromTypeName(cat.type_name) === 'short')
        .map((cat) => ({
          id: String(cat.type_id),
          name: cat.type_name,
          kind: 'short',
          enabled: true,
        })),
    },
  ]);
}

/** 读取后台配置，得到规范短剧分类树；配置里没有 short 分类时回退默认源 */
export async function getShortDramaCategoryTree(): Promise<{
  categories: CanonicalShortDramaCategory[];
  source: 'config' | 'fallback';
}> {
  const config = await getConfig();
  const categories = buildCanonicalShortDramaCategories(config.SourceConfig);

  if (categories.length > 0) {
    return { categories, source: 'config' };
  }

  return {
    categories: await inferCategoryTree(DEFAULT_SHORT_DRAMA_API),
    source: 'fallback',
  };
}

/** 每个规范分类在各源的请求结果 */
interface CategoryPageResult {
  key: string;
  name: string;
  items: ShortDramaWireItem[];
  hasMore: boolean;
}

/** 向「某个规范分类在其自身源里的那些 id」取一页 */
async function fetchBindingPage(
  binding: { key: string; name: string; api: string; typeId: number },
  page: number,
): Promise<CategoryPageResult> {
  const data = await fetchJson(
    `${binding.api}?ac=detail&t=${binding.typeId}&pg=${page}`,
  );
  const items = (data.list || []).map((raw: any) =>
    mapWireItem(raw, binding.key),
  );
  return {
    key: binding.key,
    name: binding.name,
    items,
    // 苹果CMS 的 page/pagecount 是各源自己的分页游标
    hasMore: Number(data.page ?? 1) < Number(data.pagecount ?? 1),
  };
}

export interface AggregatedShortDramaPage {
  list: ShortDramaWireItem[];
  hasMore: boolean;
}

/**
 * 按规范分类名聚合各源的一页数据。
 * 注意 size 是「每个源取多少条」，聚合去重后再截到 size。
 */
export async function getShortDramaPage(
  categoryName: string,
  page = 1,
  size = 20,
): Promise<AggregatedShortDramaPage> {
  const { categories } = await getShortDramaCategoryTree();
  const category = findCanonicalCategory(categories, categoryName);

  if (!category) {
    return { list: [], hasMore: false };
  }

  const results = await Promise.allSettled(
    category.bindings.map((b) => fetchBindingPage(b, page)),
  );

  const allItems: ShortDramaWireItem[] = [];
  let hasMore = false;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      allItems.push(...r.value.items);
      hasMore = hasMore || r.value.hasMore;
    }
  }

  // 同名条目只保留更新时间最新的一条
  const byName = new Map<string, ShortDramaWireItem>();
  for (const item of allItems) {
    if (!item.name) continue;
    const prev = byName.get(item.name);
    if (
      !prev ||
      new Date(item.update_time).getTime() >
        new Date(prev.update_time).getTime()
    ) {
      byName.set(item.name, item);
    }
  }

  const list = Array.from(byName.values()).sort(
    (a, b) =>
      new Date(b.update_time).getTime() - new Date(a.update_time).getTime(),
  );

  return { list: list.slice(0, size), hasMore };
}

/**
 * 推荐用：每个有 short 能力的源取它自己的一个短剧分类首页。
 * 优先名为「短剧」的父分类，其次覆盖源最多的分类，避免抓到某个源的杂类。
 */
export async function getShortDramaPicks(
  size = 10,
): Promise<ShortDramaWireItem[]> {
  const { categories } = await getShortDramaCategoryTree();

  // 每个源只选一条绑定，避免同一个源占满推荐位
  const perSource = new Map<
    string,
    { key: string; name: string; api: string; typeId: number }
  >();
  const ranked = [...categories].sort((a, b) => {
    const aParent = a.name === '短剧' ? 0 : 1;
    const bParent = b.name === '短剧' ? 0 : 1;
    return (
      aParent - bParent ||
      b.bindings.length - a.bindings.length ||
      a.name.localeCompare(b.name, 'zh')
    );
  });
  for (const category of ranked) {
    for (const binding of category.bindings) {
      if (!perSource.has(binding.key)) perSource.set(binding.key, binding);
    }
  }

  const results = await Promise.allSettled(
    Array.from(perSource.values()).map((b) => fetchBindingPage(b, 1)),
  );

  const allItems: ShortDramaWireItem[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') allItems.push(...r.value.items);
  }

  const byName = new Map<string, ShortDramaWireItem>();
  for (const item of allItems) {
    if (!item.name) continue;
    const prev = byName.get(item.name);
    if (
      !prev ||
      new Date(item.update_time).getTime() >
        new Date(prev.update_time).getTime()
    ) {
      byName.set(item.name, item);
    }
  }

  return Array.from(byName.values())
    .sort(
      (a, b) =>
        new Date(b.update_time).getTime() - new Date(a.update_time).getTime(),
    )
    .slice(0, size);
}

/**
 * 搜索用：按源分组返回它自己的全部 short 分类绑定。
 * 搜索结果仍要用**该源自己的** type_id 集合过滤，不能用别的源的。
 */
export async function getShortBindingsBySource(): Promise<
  Array<{ key: string; name: string; api: string; typeIds: Set<number> }>
> {
  const { categories } = await getShortDramaCategoryTree();

  const bySource = new Map<
    string,
    { key: string; name: string; api: string; typeIds: Set<number> }
  >();
  for (const category of categories) {
    for (const binding of category.bindings) {
      const entry = bySource.get(binding.api) ?? {
        key: binding.key,
        name: binding.name,
        api: binding.api,
        typeIds: new Set<number>(),
      };
      entry.typeIds.add(binding.typeId);
      bySource.set(binding.api, entry);
    }
  }

  return Array.from(bySource.values());
}
