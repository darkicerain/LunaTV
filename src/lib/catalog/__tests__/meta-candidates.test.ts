/**
 * @jest-environment node
 */

import { SqliteCatalogStore } from '@/lib/catalog/db/sqlite';
import type { IngestCandidate } from '@/lib/catalog/types';

let seq = 0;

function candidate(over: Partial<IngestCandidate> = {}): IngestCandidate {
  seq += 1;
  return {
    sourceKey: 'srcA',
    vodId: `v${seq}`,
    title: '测试影片',
    year: '2024',
    typeName: '电影',
    poster: 'https://img/p.jpg',
    episodeGroupCount: 1,
    ...over
  };
}

describe('catalog store: 元数据候选查询（CATALOG_DECISIONS §23）', () => {
  let store: SqliteCatalogStore;

  beforeEach(() => {
    seq = 0;
    store = new SqliteCatalogStore(':memory:');
  });

  it('listProfilesWithoutExtId 按 kinds 过滤，配额不被其它品类挤占', async () => {
    const short = await store.ingest(
      candidate({ title: '短剧作品甲', typeName: '短剧', kind: 'short' })
    );
    const movie = await store.ingest(
      candidate({ title: '院线作品乙', typeName: '电影', kind: 'movie' })
    );

    const all = await store.listProfilesWithoutExtId('douban', 10);
    expect(all.map((p) => p.cluster_id).sort()).toEqual(
      [short.clusterId, movie.clusterId].sort()
    );

    const onlyMovie = await store.listProfilesWithoutExtId('douban', 10, ['movie']);
    expect(onlyMovie.map((p) => p.cluster_id)).toEqual([movie.clusterId]);
    expect(onlyMovie.every((p) => p.kind === 'movie')).toBe(true);
  });

  it('markAttempt 后跳过冷却期内的档案，不跳过时仍可查询', async () => {
    const movie = await store.ingest(
      candidate({ title: '待匹配影片', typeName: '电影', kind: 'movie' })
    );
    expect(await store.listProfilesWithoutExtId('douban', 10, ['movie'], true)).toHaveLength(1);

    await store.markAttempt([movie.clusterId], 'match', Date.now());
    expect(await store.listProfilesWithoutExtId('douban', 10, ['movie'], true)).toHaveLength(0);

    // 未传 skipTried 的查询语义不变
    expect(await store.listProfilesWithoutExtId('douban', 10, ['movie'])).toHaveLength(1);
  });

  it('listProfilesNeedingMeta 按 kinds 过滤并跳过冷却期内的档案', async () => {
    const short = await store.ingest(
      candidate({ title: '无海报短剧', typeName: '短剧', kind: 'short', poster: '' })
    );
    const movie = await store.ingest(
      candidate({ title: '无海报电影', typeName: '电影', kind: 'movie', poster: '' })
    );

    const onlyMovie = await store.listProfilesNeedingMeta(10, true, ['movie']);
    expect(onlyMovie.map((p) => p.cluster_id)).toEqual([movie.clusterId]);

    const needing = await store.listProfilesNeedingMeta(10, false);
    expect(needing.map((p) => p.cluster_id).sort()).toEqual(
      [short.clusterId, movie.clusterId].sort()
    );
    await store.markAttempt([short.clusterId, movie.clusterId], 'meta', Date.now());
    expect(await store.listProfilesNeedingMeta(10, false)).toHaveLength(0);
  });

  it('CMS 自带豆瓣评分随外部 ID 一起入库（新档案不再丢评分）', async () => {
    const res = await store.ingest(
      candidate({
        title: '带评分的剧集',
        typeName: '国产剧',
        kind: 'tv',
        doubanId: 36000001,
        doubanScore: 8.4
      })
    );
    const ext = await store.getExtId('douban', '36000001');
    expect(ext?.cluster_id).toBe(res.clusterId);
    expect(ext?.rating).toBe(8.4);
  });

  it('已有评分不会被缺少评分的其它源覆盖', async () => {
    await store.ingest(
      candidate({
        title: '已有高分剧集',
        typeName: '国产剧',
        kind: 'tv',
        doubanId: 36000002,
        doubanScore: 9.1
      })
    );
    await store.ingest(
      candidate({
        sourceKey: 'srcB',
        title: '另一个源的同名条目',
        typeName: '国产剧',
        kind: 'tv',
        doubanId: 36000002
      })
    );
    const ext = await store.getExtId('douban', '36000002');
    expect(ext?.rating).toBe(9.1);
  });
});
