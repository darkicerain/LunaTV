/**
 * 短剧「规范分类」解析（决策 §29）。
 *
 * 苹果CMS 的 type_id 是**各源自定**的：同一个数字在不同源代表完全不同的分类
 * （实测 id=46 在 lz 是「短剧」、在 bf 是「大陆综艺」、在 gs 是「穿越年代」；
 * id=31 在 gs 是「短剧」、在其余 8 个源都是「欧美动漫」）。
 * 因此绝不能把多个源的 type_id 混在一起当同一个分类查询——那会把综艺、
 * 动漫、伦理片混进短剧页，也会按名字重复列出同一个分类。
 *
 * 这里按「分类名」聚合成规范分类，每个规范分类记录它**在每个源里对应的
 * 确切 (源, type_id)**，查询时只把某个 id 发给它自己的源。
 * 分类的取值来源统一为后台的源分类映射（SourceConfig.categories[].kind），
 * 与 sourceHasKind/kindFromTypeName 一致，不再各路由自己写关键词表。
 */

import type { AdminConfig } from './admin.types';
import { kindFromTypeName } from './catalog/kinds';

type SourceConfigEntry = AdminConfig['SourceConfig'][number];

export interface ShortDramaCategoryBinding {
  /** 源 key（SourceConfig.key） */
  key: string;
  /** 源显示名 */
  name: string;
  /** 源 API 基址 */
  api: string;
  /** 该分类在**这个源**里的 type_id */
  typeId: number;
}

export interface CanonicalShortDramaCategory {
  /** 规范分类名（按分类名跨源聚合的键） */
  name: string;
  /** 各源里该分类的确切绑定 */
  bindings: ShortDramaCategoryBinding[];
}

/** 兼容旧数据：categories 可能缺 id/enabled 字段 */
interface SourceLike {
  key?: string;
  name?: string;
  api?: string;
  disabled?: boolean;
  categories?: Array<{
    id?: string;
    name?: string;
    kind?: string;
    enabled?: boolean;
  }>;
}

/** 归一化分类名：去空白 + 全角括号转半角，避免"短剧（热）"和"短剧(热)"分成两个 */
function normalizeTypeName(raw?: string | null): string {
  return `${raw ?? ''}`
    .replace(/[（）]/g, (c) => (c === '（' ? '(' : ')'))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 该源某个分类映射是否被判定为 short（与 sourceHasKind 判定顺序一致） */
function isShortCategory(cat: { name?: string; kind?: string }): boolean {
  if (cat.kind === 'short') return true;
  return !cat.kind && kindFromTypeName(cat.name) === 'short';
}

/**
 * 从后台源配置构建规范短剧分类。
 * 只取未禁用、且分类映射启用（enabled !== false）并判定为 short 的分类。
 */
export function buildCanonicalShortDramaCategories(
  sources: SourceLike[] | SourceConfigEntry[] | undefined,
): CanonicalShortDramaCategory[] {
  const grouped = new Map<string, CanonicalShortDramaCategory>();

  for (const source of sources ?? []) {
    if (source.disabled) continue;
    const api = source.api;
    if (!api) continue;

    for (const cat of source.categories ?? []) {
      if (cat.enabled === false) continue;
      if (!isShortCategory(cat)) continue;

      const typeId = Number(cat.id);
      if (!Number.isFinite(typeId)) continue;

      const name = normalizeTypeName(cat.name);
      if (!name) continue;

      const existing = grouped.get(name);
      const binding: ShortDramaCategoryBinding = {
        key: source.key ?? api,
        name: source.name ?? source.key ?? api,
        api,
        typeId,
      };
      if (existing) {
        // 同一源不会重复出现同一 id；保险起见去重
        if (
          !existing.bindings.some(
            (b) => b.key === binding.key && b.typeId === binding.typeId,
          )
        ) {
          existing.bindings.push(binding);
        }
      } else {
        grouped.set(name, { name, bindings: [binding] });
      }
    }
  }

  // 覆盖源多的分类排前面，同数量按名称稳定排序
  return Array.from(grouped.values()).sort(
    (a, b) =>
      b.bindings.length - a.bindings.length ||
      a.name.localeCompare(b.name, 'zh'),
  );
}

/** 按规范分类名查回其绑定（大小写/空白容错） */
export function findCanonicalCategory(
  categories: CanonicalShortDramaCategory[],
  name: string,
): CanonicalShortDramaCategory | undefined {
  const wanted = normalizeTypeName(name);
  return categories.find((c) => c.name === wanted);
}

/** 苹果CMS 列表条目 → 前台短剧条目 */
export interface ShortDramaWireItem {
  id: number;
  name: string;
  cover: string;
  update_time: string;
  score: number;
  episode_count: number;
  description: string;
  author: string;
  backdrop: string;
  vote_average: number;
  /** 提供该条目的视频源 key（卡片据此走 /api/detail、真实源收藏，播放记录才能关联本地目录 ID） */
  source_key?: string;
}

export function mapWireItem(
  item: {
    vod_id?: unknown;
    vod_name?: unknown;
    vod_pic?: unknown;
    vod_time?: unknown;
    vod_score?: unknown;
    vod_remarks?: unknown;
    vod_content?: unknown;
    vod_blurb?: unknown;
    vod_actor?: unknown;
    vod_pic_slide?: unknown;
  },
  sourceKey?: string
): ShortDramaWireItem {
  const remarks = `${item.vod_remarks ?? ''}`.replace(/[^\d]/g, '');
  return {
    id: Number(item.vod_id) || 0,
    name: `${item.vod_name ?? ''}`,
    cover: `${item.vod_pic ?? ''}`,
    update_time: `${item.vod_time ?? new Date().toISOString()}`,
    score: parseFloat(`${item.vod_score ?? 0}`) || 0,
    episode_count: parseInt(remarks || '1', 10) || 1,
    description: `${item.vod_content ?? item.vod_blurb ?? ''}`,
    author: `${item.vod_actor ?? ''}`,
    backdrop: `${item.vod_pic_slide ?? item.vod_pic ?? ''}`,
    vote_average: parseFloat(`${item.vod_score ?? 0}`) || 0,
    source_key: sourceKey,
  };
}
