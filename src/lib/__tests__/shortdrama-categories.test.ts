/**
 * 短剧「规范分类」聚合逻辑（决策 §29）。
 *
 * 关键点：苹果CMS 的 type_id 各源自定，跨源无意义，
 * 所以聚合键必须是分类名，而查询时必须用各源自己的 type_id。
 */

import {
  buildCanonicalShortDramaCategories,
  findCanonicalCategory,
  mapWireItem,
} from '../shortdrama-categories';

const src = (
  key: string,
  api: string,
  categories: Array<{
    id: string;
    name: string;
    kind?: string;
    enabled?: boolean;
  }>,
  disabled = false,
) => ({ key, name: key, api, disabled, categories });

describe('buildCanonicalShortDramaCategories', () => {
  it('按分类名跨源聚合，并保留各源自己的 type_id', () => {
    const categories = buildCanonicalShortDramaCategories([
      src('lz', 'https://lz/api', [{ id: '46', name: '短剧', kind: 'short' }]),
      src('gs', 'https://gs/api', [{ id: '31', name: '短剧', kind: 'short' }]),
    ]);

    expect(categories).toHaveLength(1);
    expect(categories[0].name).toBe('短剧');
    expect(categories[0].bindings.map((b) => [b.key, b.typeId])).toEqual([
      ['lz', 46],
      ['gs', 31],
    ]);
  });

  it('同名不同 id 不会被误当成同一个分类（跨源 id 冲突）', () => {
    const categories = buildCanonicalShortDramaCategories([
      // id=46 在 bf 是「大陆综艺」，不该进入短剧分类
      src('bf', 'https://bf/api', [
        { id: '46', name: '大陆综艺', kind: 'doc' },
      ]),
      src('lz', 'https://lz/api', [{ id: '46', name: '短剧', kind: 'short' }]),
    ]);

    expect(categories.map((c) => c.name)).toEqual(['短剧']);
    expect(categories[0].bindings).toHaveLength(1);
    expect(categories[0].bindings[0].key).toBe('lz');
  });

  it('未配置 kind 时用分类名关键词判定；成人分类优先于短剧', () => {
    const categories = buildCanonicalShortDramaCategories([
      src('x', 'https://x/api', [
        { id: '1', name: '短剧' },
        { id: '2', name: '福利短剧' },
        { id: '3', name: '大陆综艺' },
      ]),
    ]);

    expect(categories.map((c) => c.name)).toEqual(['短剧']);
  });

  it('排除禁用源与停用映射，并按覆盖源数量排序', () => {
    const categories = buildCanonicalShortDramaCategories([
      src(
        'off',
        'https://off/api',
        [{ id: '1', name: '短剧', kind: 'short' }],
        true,
      ),
      src('a', 'https://a/api', [
        { id: '1', name: '短剧', kind: 'short' },
        { id: '2', name: '反转爽剧', kind: 'short', enabled: false },
      ]),
      src('b', 'https://b/api', [{ id: '9', name: '短剧', kind: 'short' }]),
      src('c', 'https://c/api', [{ id: '7', name: '古装仙侠', kind: 'short' }]),
    ]);

    expect(categories.map((c) => [c.name, c.bindings.length])).toEqual([
      ['短剧', 2],
      ['古装仙侠', 1],
    ]);
  });

  it('findCanonicalCategory 对空白/全角括号容错', () => {
    const categories = buildCanonicalShortDramaCategories([
      src('a', 'https://a/api', [
        { id: '1', name: '短剧（热）', kind: 'short' },
      ]),
    ]);

    expect(
      findCanonicalCategory(categories, ' 短剧(热) ')?.bindings[0].typeId,
    ).toBe(1);
    expect(findCanonicalCategory(categories, '不存在')).toBeUndefined();
  });
});

describe('mapWireItem', () => {
  it('把苹果CMS 字段映射为前台条目', () => {
    const item = mapWireItem({
      vod_id: '12',
      vod_name: '测试短剧',
      vod_pic: 'https://img/p.jpg',
      vod_score: '8.5',
      vod_remarks: '已完结/共80集',
      vod_blurb: '简介',
      vod_actor: '张三',
    });

    expect(item.id).toBe(12);
    expect(item.name).toBe('测试短剧');
    expect(item.score).toBe(8.5);
    expect(item.vote_average).toBe(8.5);
    expect(item.episode_count).toBe(80);
    expect(item.description).toBe('简介');
    expect(item.backdrop).toBe('https://img/p.jpg');
  });
});
