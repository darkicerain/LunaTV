/**
 * @jest-environment node
 */

import { SqliteCatalogStore } from '@/lib/catalog/db/sqlite';
import {
  normPersonName,
  normTagName,
  splitPersonList,
} from '@/lib/catalog/people';
import type { IngestCandidate } from '@/lib/catalog/types';

const NOW = Date.now();

function candidate(over: Partial<IngestCandidate> = {}): IngestCandidate {
  return {
    sourceKey: 'srcA',
    vodId: '1001',
    title: '测试影片',
    year: '2024',
    typeName: '电影',
    ...over,
  };
}

describe('people 归一化', () => {
  it('splitPersonList 支持 / 与 , 分隔并过滤无效值', () => {
    expect(splitPersonList('张三/李四 , 王五')).toEqual([
      '张三',
      '李四',
      '王五',
    ]);
    expect(splitPersonList('未知')).toEqual([]);
    expect(splitPersonList('')).toEqual([]);
  });

  it('normPersonName 合并多余空白与全角字符，大小写不敏感', () => {
    expect(normPersonName(' Tom  Cruise ')).toBe('tom cruise');
    expect(normPersonName('ＴＯＭ')).toBe('tom');
  });

  it('normTagName 去空白与括号后缀', () => {
    expect(normTagName('科幻 (电影)')).toBe('科幻');
  });
});

describe('catalog store: people / tags / 筛选', () => {
  let store: SqliteCatalogStore;

  beforeEach(() => {
    store = new SqliteCatalogStore(':memory:');
  });

  it('ingest 写入演员/导演并按 norm 去重', async () => {
    const a = await store.ingest(
      candidate({ actors: ['张三', ' 李四 '], directors: ['王导'] }),
    );
    // 同演员不同写法不产生重复人物记录
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '2002',
        title: '另一部片子完全不同',
        actors: ['李四', '张三'],
      }),
    );
    expect(b.created).toBe(true);

    const peopleA = await store.listClusterPeople(a.clusterId);
    expect(
      peopleA
        .filter((p) => p.role === 'actor')
        .map((p) => p.name)
        .sort(),
    ).toEqual(['张三', '李四']);
    expect(peopleA.find((p) => p.name === '王导')?.role).toBe('director');

    // person 全局去重：norm 相同只有一条
    const idA = await store.findPersonId(normPersonName('张三'));
    const idB = await store.findPersonId('张三');
    expect(idA).toBeTruthy();
    expect(idA).toBe(idB);
  });

  it('applyEnrichedMeta 写入 genres 作为标签（douban 优先覆盖标记）', async () => {
    const a = await store.ingest(candidate({ actors: ['张三'] }));
    await store.applyEnrichedMeta(
      a.clusterId,
      { genres: ['科幻', '动作'] },
      'douban',
      NOW,
    );
    const tags = await store.listClusterTags(a.clusterId);
    expect(tags.sort()).toEqual(['动作', '科幻']);
  });

  it('searchProfilesFiltered 支持 kind/year/actor/tag 组合筛选', async () => {
    const m1 = await store.ingest(
      candidate({ vodId: '1', title: '甲片', actors: ['张三'], year: '2020' }),
    );
    await store.applyEnrichedMeta(
      m1.clusterId,
      { genres: ['喜剧'] },
      'douban',
      NOW,
    );
    await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '2',
        title: '乙片完全不同',
        actors: ['李四'],
        year: '2021',
      }),
    );

    // kind 由 typeName '电影' 关键词兜底 → 两条都是 movie
    const byKind = store.searchProfilesFiltered({ kind: 'movie' });
    expect(byKind).toHaveLength(2);

    // 按演员筛选只命中含该演员的档案
    const byActor = store.searchProfilesFiltered({ actor: '张三' });
    expect(byActor).toHaveLength(1);
    expect(byActor[0].clusterId).toBe(m1.clusterId);

    // 按标签筛选
    const byTag = store.searchProfilesFiltered({ tag: '喜剧' });
    expect(byTag).toHaveLength(1);

    // 关键词 + 演员组合（参数顺序回归）
    const byBoth = store.searchProfilesFiltered({
      query: '甲片',
      actor: '张三',
    });
    expect(byBoth).toHaveLength(1);
    expect(byBoth[0].clusterId).toBe(m1.clusterId);
    const byBothEmpty = store.searchProfilesFiltered({
      query: '甲片',
      actor: '李四',
    });
    expect(byBothEmpty).toHaveLength(0);

    // 按年份范围
    const byYear = store.searchProfilesFiltered({
      yearFrom: 2021,
      yearTo: 2022,
    });
    expect(byYear).toHaveLength(1);

    // 空条件为 browse 模式：按热度返回全库分页
    const browse = store.searchProfilesFiltered({});
    expect(browse).toHaveLength(2);
  });

  it('listProfileFacets 按关键词过滤（含演员名命中），无命中时返回空（§30）', async () => {
    const a = await store.ingest(
      candidate({
        vodId: '1',
        title: '完美世界',
        typeName: '动漫',
        actors: ['张三'],
        region: '中国大陆',
        year: '2021',
      }),
    );
    await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '2',
        title: '庆余年',
        typeName: '剧集',
        actors: ['李四'],
        year: '2019',
      }),
    );
    await store.applyEnrichedMeta(
      a.clusterId,
      { region: '中国大陆' },
      'douban',
      NOW,
    );

    const all = store.listProfileFacets('');
    expect(all.typeNames.map((t) => t.name).sort()).toEqual(['剧集', '动漫']);

    // 关键词只命中标题：facet 统计收窄到该档案
    const byTitle = store.listProfileFacets('', '完美世界');
    expect(byTitle.typeNames.map((t) => t.name)).toEqual(['动漫']);
    expect(byTitle.years.map((y) => y.name)).toEqual(['2021']);
    expect(byTitle.regions.map((r) => r.name)).toEqual(['中国大陆']);

    // 关键词命中演员名：与检索共用同一套候选解析
    const byActor = store.listProfileFacets('', '张三');
    expect(byActor.typeNames.map((t) => t.name)).toEqual(['动漫']);

    const none = store.listProfileFacets('', '不存在的关键词');
    expect(none).toEqual({
      typeNames: [],
      years: [],
      regions: [],
      languages: [],
    });
  });

  it('searchProfiles 支持演员名与标题中缀匹配，searchProfilesFiltered 走同一候选集', async () => {
    const a = await store.ingest(
      candidate({ vodId: '1', title: '完美世界 第一季', actors: ['周星驰'] }),
    );
    await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '2', title: '毫不相干的其他片子' }),
    );

    const byPerson = store.searchProfiles('周星驰');
    expect(byPerson.map((h) => h.clusterId)).toEqual([a.clusterId]);

    const byInfix = store.searchProfiles('美世界');
    expect(byInfix.map((h) => h.clusterId)).toEqual([a.clusterId]);

    const filtered = store.searchProfilesFiltered({
      query: '美世界',
      kind: 'movie',
    });
    expect(filtered.map((h) => h.clusterId)).toEqual([a.clusterId]);
    expect(store.searchProfiles('毫不相关')).toHaveLength(0);
  });

  it('listPersonSuggestions / listTagSuggestions 前缀补全并按热度排序', async () => {
    await store.ingest(
      candidate({ vodId: '1', title: '片A', actors: ['张一山'] }),
    );
    await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '2',
        title: '完全不同的片B',
        actors: ['张一山'],
      }),
    );
    await store.applyEnrichedMeta(
      (await store.getProfile(
        (await store.getMember('srcA', '1'))!.cluster_id,
      ))!.cluster_id,
      { genres: ['科幻'] },
      'douban',
      NOW,
    );

    const persons = store.listPersonSuggestions('张');
    expect(persons[0]).toMatchObject({ name: '张一山', count: 2 });
    const tags = store.listTagSuggestions('科');
    expect(tags[0]).toMatchObject({ name: '科幻', count: 1 });
  });

  it('kind 由源分类映射注入（c.kind 优先于关键词兜底）', async () => {
    const res = await store.ingest(
      candidate({ typeName: '福利专区', kind: 'doc' }),
    );
    const p = await store.getProfile(res.clusterId);
    expect(p?.kind).toBe('doc');
    const res2 = await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '9', typeName: '福利专区' }),
    );
    const p2 = await store.getProfile(res2.clusterId);
    expect(p2?.kind).toBe('adult');
  });
});
