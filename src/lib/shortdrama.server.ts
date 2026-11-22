import { getShortDramaPage, getShortDramaPicks } from './shortdrama-sources';
import { ShortDramaItem } from './types';

/**
 * 服务端直接调用的短剧推荐（决策 §29）。
 *
 * 分类判定统一走后台的源分类映射，每个源只贡献它自己的一条短剧分类，
 * 不再各处硬编码关键词表，也不会把别的源的综艺/动漫混进来。
 */
export async function getRecommendedShortDramas(
  category?: string,
  size = 10,
): Promise<ShortDramaItem[]> {
  const list = category
    ? (await getShortDramaPage(category, 1, size)).list
    : await getShortDramaPicks(size);

  return list as unknown as ShortDramaItem[];
}
