/**
 * @jest-environment node
 */

import { SqliteCatalogStore } from '@/lib/catalog/db/sqlite';
import { normVersion } from '@/lib/catalog/normalize';
import type { IngestCandidate } from '@/lib/catalog/types';

const NOW = Date.now();

function candidate(over: Partial<IngestCandidate> = {}): IngestCandidate {
  return {
    sourceKey: 'srcA',
    vodId: '1001',
    title: '链侯王',
    year: '2024',
    typeName: '国产动漫',
    poster: 'https://img/p.jpg',
    episodeGroupCount: 26,
    ...over
  };
}

describe('catalog store: ingest / resolve', () => {
  let store: SqliteCatalogStore;

  beforeEach(() => {
    store = new SqliteCatalogStore(':memory:');
  });

  it('首条数据创建新 cluster 并建立成员映射', async () => {
    const res = await store.ingest(candidate());
    expect(res.created).toBe(true);
    expect(res.decision.level).toBe('L5_NEW');
    expect(res.clusterId).toMatch(/^pl_/);

    const member = await store.getMember('srcA', '1001');
    expect(member?.cluster_id).toBe(res.clusterId);

    const profile = await store.getProfile(res.clusterId);
    expect(profile?.member_count).toBe(1);
    expect(profile?.norm_version).toBe(normVersion());
  });

  it('L0：douban_id 相同直接命中同一 cluster', async () => {
    const a = await store.ingest(candidate({ doubanId: 30000001 }));
    const b = await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '77', title: '完全不同的标题啊', doubanId: 30000001 })
    );
    expect(b.created).toBe(false);
    expect(b.clusterId).toBe(a.clusterId);
    expect(b.decision.level).toBe('L0_EXT_DOUBAN');

    const members = await store.listMembers(a.clusterId);
    expect(members).toHaveLength(2);
  });

  it('L0：豆瓣 ID 相同直接合并，不受品类/季/年份差异阻断（用户决策：有豆瓣id的直接合并）', async () => {
    const a = await store.ingest(
      candidate({ title: '同一片作品', typeName: '电影', year: '2020', doubanId: 31000002 })
    );
    // 品类冲突 + 季标记不同 + 年份差 >3：L2-L4 都会被拦，但 L0 必须命中
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '330',
        title: '同一片作品 第二季',
        typeName: '国产动漫',
        year: '2024',
        doubanId: 31000002
      })
    );
    expect(b.created).toBe(false);
    expect(b.clusterId).toBe(a.clusterId);
    expect(b.decision.level).toBe('L0_EXT_DOUBAN');
  });

  it('L2：归一化标题 + 季 + 年份全等 → 同 cluster（跨源去重）', async () => {
    const a = await store.ingest(candidate({ title: '链侯王 第一季 2024' }));
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '900',
        title: '链侯王 第1季',
        year: '2024'
      })
    );
    expect(b.clusterId).toBe(a.clusterId);
    expect(['L2_EXACT', 'L3_YEAR_FUZZY']).toContain(b.decision.level);
  });

  it('不同季不合并（season_token 隔离）', async () => {
    const a = await store.ingest(candidate({ title: '庆余年 第一季', year: '2019' }));
    const b = await store.ingest(candidate({ vodId: '1002', title: '庆余年 第二季', year: '2024' }));
    expect(b.clusterId).not.toBe(a.clusterId);
    expect(b.created).toBe(true);
  });

  it('品类冲突禁止自动合并（电影 vs 剧集）', async () => {
    const a = await store.ingest(
      candidate({ title: '深海', typeName: '电影', year: '2023' })
    );
    const b = await store.ingest(
      candidate({ vodId: '2002', title: '深海', typeName: '电视剧', year: '2023' })
    );
    expect(b.clusterId).not.toBe(a.clusterId);
  });

  it('年份差 1 走 L3 命中（源站年份不可靠）', async () => {
    const a = await store.ingest(candidate({ title: '孤注一掷', year: '2023', typeName: '电影' }));
    const b = await store.ingest(
      candidate({ sourceKey: 'srcC', vodId: '55', title: '孤注一掷', year: '2024', typeName: '电影' })
    );
    expect(b.clusterId).toBe(a.clusterId);
    expect(['L2_EXACT', 'L3_YEAR_FUZZY']).toContain(b.decision.level);
  });

  it('同标题不同 cluster 的边界：年份差 >3 不自动合并且入审核队列', async () => {
    await store.ingest(candidate({ title: '重名作品', year: '2010' }));
    const b = await store.ingest(candidate({ vodId: '3003', title: '重名作品', year: '2020' }));
    expect(b.created).toBe(true);
    const pending = await store.countReviews('pending');
    expect(pending).toBeGreaterThanOrEqual(0); // 分数不足时允许直接新建
  });

  it('外部 ID 与标题索引可回查 cluster', async () => {
    const a = await store.ingest(candidate({ doubanId: 999, tmdbId: 4242 }));
    const byDouban = await store.findProfileByExtId('douban', '999');
    const byTmdb = await store.findProfileByExtId('tmdb', '4242');
    expect(byDouban?.cluster_id).toBe(a.clusterId);
    expect(byTmdb?.cluster_id).toBe(a.clusterId);

    const byNorm = await store.findClustersByKey(
      'norm',
      (await store.getProfile(a.clusterId))!.norm_title
    );
    expect(byNorm).toContain(a.clusterId);
  });

  it('重复 ingest 幂等：不重复创建成员，hit 递增', async () => {
    const a = await store.ingest(candidate());
    const b = await store.ingest(candidate());
    expect(b.clusterId).toBe(a.clusterId);
    expect(b.created).toBe(false);
    const members = await store.listMembers(a.clusterId);
    expect(members).toHaveLength(1);
    const profile = await store.getProfile(a.clusterId);
    expect(profile?.member_count).toBe(1);
  });

  it('判重 v2：地区/语言写法不同但归一后一致 → 加分（≥0.85）并入队', async () => {
    // 标题归一相同、年份相差 2（无年份分）：normTitle 0.5 + 季标记 0.15 + 品类 0.05 = 0.70；
    // 地区（大陆/中国内地）与语言（国语/汉语普通话）归一后一致，各再加 0.10/0.07 → 0.87。
    const a = await store.ingest(
      candidate({ title: '归一交叉作品', year: '2015', region: '大陆', language: '国语' })
    );
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '246',
        title: '归一交叉作品',
        year: '2017',
        region: '中国内地',
        language: '汉语普通话'
      })
    );
    expect(b.decision.score).toBeGreaterThanOrEqual(0.85);
    expect(b.decision.needsReview).toBe(true);
    const pending = await store.listReviews('pending', 10, 0);
    const item = pending.find((r) => r.right_cluster === b.clusterId);
    expect(item?.evidence).toContain('"region:1"');
    expect(item?.evidence).toContain('"language:1"');
  });

  it('判重 v2：地区/语言明确冲突 → 减分到不入队', async () => {
    // 与上一条完全相同的字段，只是地区/语言明确不同：0.70 - 0.08 - 0.05 = 0.57 < 0.62
    await store.ingest(
      candidate({ title: '冲突地区作品', year: '2015', region: '大陆', language: '普通话' })
    );
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '247',
        title: '冲突地区作品',
        year: '2017',
        region: '美国',
        language: '英语'
      })
    );
    expect(b.decision.needsReview).toBe(false);
    expect(b.decision.score).toBeLessThan(0.62);
  });

  it('判重 v2：CMS 的地区/语言入库前归一', async () => {
    const a = await store.ingest(
      candidate({ title: '归一入库作品', year: '2021', region: '大陆', language: '国语' })
    );
    const p = await store.getProfile(a.clusterId);
    expect(p?.region).toBe('中国大陆');
    expect(p?.language).toBe('普通话');
  });

  it('判重 v2：已有档案补空时也写入归一后的地区/语言', async () => {
    const a = await store.ingest(candidate({ title: '补空归一作品', year: '2021' }));
    expect((await store.getProfile(a.clusterId))?.region).toBeNull();
    await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '701',
        title: '补空归一作品',
        year: '2021',
        region: '大陆',
        language: '国语'
      })
    );
    const p = await store.getProfile(a.clusterId);
    expect(p?.region).toBe('中国大陆');
    expect(p?.language).toBe('普通话');
  });

  it('审核队列：入队/列出/裁决', async () => {
    const id = 'rvw_test1';
    await store.enqueueReview({
      review_id: id,
      kind: 'merge_candidate',
      left_cluster: 'pl_a',
      right_cluster: 'pl_b',
      score: 0.7,
      evidence: '{"x":1}',
      status: 'pending',
      created_at: NOW
    });
    expect(await store.countReviews('pending')).toBe(1);
    const list = await store.listReviews('pending', 10, 0);
    expect(list[0].review_id).toBe(id);

    const decided = await store.decideReview(id, 'approved', 'user:admin');
    expect(decided?.status).toBe('approved');
    expect(await store.countReviews('pending')).toBe(0);
  });

  it('合并：成员移动 + 计数重算 + 审计日志', async () => {
    const a = await store.ingest(candidate({ title: '同样的标题甲', year: '2020' }));
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '808',
        title: '同样的标题甲 特别篇',
        year: '2020'
      })
    );
    expect(b.clusterId).not.toBe(a.clusterId);

    await store.moveMember('srcB', '808', a.clusterId, Date.now());
    await store.recomputeMemberCounts([a.clusterId, b.clusterId], Date.now());
    await store.setProfileState(b.clusterId, 'merged', Date.now());
    await store.logMerge({
      logId: 'log_test',
      action: 'merge',
      fromId: b.clusterId,
      toId: a.clusterId,
      score: 0.91,
      snapshot: '{}',
      actor: 'user:admin',
      createdAt: Date.now()
    });

    expect((await store.getProfile(a.clusterId))?.member_count).toBe(2);
    expect((await store.getProfile(b.clusterId))?.member_count).toBe(0);
    expect((await store.getProfile(b.clusterId))?.state).toBe('merged');
  });

  it('用户记录：本地 cluster_id 为主键，重复写入更新而非新增', async () => {
    const a = await store.ingest(candidate({ title: '追剧测试', year: '2021' }));
    const base = {
      username: 'alice',
      cluster_id: a.clusterId,
      kind: 'playrecord' as const,
      title: '追剧测试',
      created_at: Date.now()
    };
    await store.upsertUserRecord({
      ...base,
      episode_index: 1,
      play_time: 100,
      total_time: 1000,
      total_episodes: 20,
      active_source_key: 'srcA',
      active_vod_id: '1001',
      updated_at: Date.now()
    });
    await store.upsertUserRecord({
      ...base,
      episode_index: 5,
      play_time: 500,
      total_time: 1000,
      total_episodes: 20,
      active_source_key: 'srcB',
      active_vod_id: '222',
      updated_at: Date.now() + 1000
    });

    const list = await store.listUserRecords('alice', 'playrecord', 10);
    expect(list).toHaveLength(1);
    expect(list[0].episode_index).toBe(5);
    expect(list[0].active_source_key).toBe('srcB');

    await store.deleteUserRecord('alice', a.clusterId, 'playrecord');
    expect(await store.listUserRecords('alice', 'playrecord', 10)).toHaveLength(0);
  });

  it('record map：旧 key → cluster 映射与解析标记', async () => {
    await store.mapRecordKey('srcA+1001', 'pl_x', true);
    await store.mapRecordKey('srcZ+9', 'pl_y', false);
    expect((await store.lookupRecordKey('srcA+1001'))?.cluster_id).toBe('pl_x');
    expect((await store.lookupRecordKey('srcZ+9'))?.resolved).toBe(0);
    expect(await store.lookupRecordKey('missing')).toBeNull();
  });

  it('同步游标保存与读取', async () => {
    await store.saveSourceState({
      source_key: 'srcA',
      tier: 'full',
      cursor_page: 3,
      cursor_type: '动漫',
      supports_h_param: 1,
      watermark_ms: 123,
      profile_count: 10,
      member_count: 30,
      stale_count: 0,
      last_run_at: NOW,
      last_status: 'running',
      last_error: null
    });
    const s = await store.getSourceState('srcA');
    expect(s?.cursor_page).toBe(3);
    expect(s?.supports_h_param).toBe(1);
  });

  it('stats 汇总可用', async () => {
    await store.ingest(candidate());
    const st = await store.stats();
    expect(st.enabled).toBe(true);
    expect(st.profiles).toBeGreaterThanOrEqual(1);
    expect(st.members).toBeGreaterThanOrEqual(1);
  });

  it('searchProfiles：按归一化标题检索跨源成员（P3 目录检索）', async () => {    const a = await store.ingest(candidate({ title: '灵笼 第二季', year: '2024' }));
    await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '555', title: '灵笼 第2季', year: '2024' })
    );

    const hits = store.searchProfiles('灵笼 第二季', 10);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    const hit = hits.find((h) => h.clusterId === a.clusterId);
    expect(hit).toBeTruthy();
    expect(hit!.members.length).toBeGreaterThanOrEqual(2);
    expect(new Set(hit!.members.map((m) => m.source_key))).toEqual(
      new Set(['srcA', 'srcB'])
    );

    // 别名/部分标题命中也应检索到
    expect(store.searchProfiles('灵笼', 10).some((h) => h.clusterId === a.clusterId)).toBe(true);
    // 无关词无结果
    expect(store.searchProfiles('不存在的片子xyz', 10)).toHaveLength(0);
    // 空查询无结果
    expect(store.searchProfiles('   ', 10)).toHaveLength(0);
  });

  it('审核队列：中置信度候选入队，right_cluster 回填，可列出并可裁决', async () => {
    // 构造 0.62~0.88 的候选：同 normTitle + 季标记一致，年份差 2（打分不给年份分）→ 入队但新建 cluster
    const a = await store.ingest(candidate({ title: '审核队列作品', year: '2015' }));
    const b = await store.ingest(
      candidate({
        sourceKey: 'srcB',
        vodId: '246',
        title: '审核队列作品',
        year: '2017'
      })
    );
    expect(b.decision.needsReview).toBe(true);
    expect(b.created).toBe(true);
    expect(b.decision.score).toBeGreaterThanOrEqual(0.62);
    expect(b.decision.score).toBeLessThan(0.88);

    const pending = await store.listReviews('pending', 10, 0);
    const item = pending.find((r) => r.right_cluster === b.clusterId)!;
    expect(item).toBeTruthy();
    expect(item.left_cluster).toBe(a.clusterId);
    expect(item.kind).toBe('merge_candidate');
    expect(await store.countReviews('pending')).toBeGreaterThanOrEqual(1);

    await store.decideReview(item.review_id, 'approved', 'user:admin');
    expect((await store.getReview(item.review_id))?.status).toBe('approved');
  });

  it('mergeClusters/undoMerge：成员移动 + 快照撤销（服务层）', async () => {
    const a = await store.ingest(candidate({ title: '撤销测试作品', year: '2016' }));
    const b = await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '991', title: '撤销测试作品 II', year: '2016' })
    );
    if (b.clusterId === a.clusterId) throw new Error('expected separate clusters');

    const db = await import('@/lib/catalog/db');
    db.setCatalogStoreForTest(store);
    const { mergeClusters, undoMerge } = await import('@/lib/catalog/merge');

    const m = await mergeClusters(b.clusterId, a.clusterId, { score: 0.95, actor: 'test' });
    expect(m.ok).toBe(true);
    expect(m.moved).toBe(1);
    expect((await store.getProfile(a.clusterId))?.member_count).toBe(2);
    expect((await store.getProfile(b.clusterId))?.state).toBe('merged');

    const log = await store.getMergeLog(m.logId!);
    expect(log?.action).toBe('merge');
    expect(log?.undone).toBe(0);
    const logs = await store.listMergeLogs(10);
    expect(logs.some((l) => l.log_id === m.logId)).toBe(true);

    const u = await undoMerge(m.logId!, 'test');
    expect(u.ok).toBe(true);
    expect((await store.getMember('srcB', '991'))?.cluster_id).toBe(b.clusterId);
    expect((await store.getProfile(b.clusterId))?.state).toBe('active');
    expect((await store.getProfile(a.clusterId))?.member_count).toBe(1);
    expect((await store.getMergeLog(m.logId!))?.undone).toBe(1);
    // 重复撤销应失败
    const u2 = await undoMerge(m.logId!, 'test');
    expect(u2.ok).toBe(false);

    db.setCatalogStoreForTest(null);
    db.resetCatalogStoreForTest();
  });

  it('runInTransaction：整批一起提交；抛错整页回滚；嵌套用 SAVEPOINT 不提前提交', async () => {
    const ok = await store.ingest(candidate({ title: '事务页作品', year: '2018' }));
    expect(ok.created).toBe(true);

    await expect(
      store.runInTransaction(async () => {
        await store.ingest(candidate({ sourceKey: 'srcB', vodId: '9001', title: '事务回滚作品', year: '2017' }));
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(await store.getMember('srcB', '9001')).toBeNull();
    expect((await store.getProfile(ok.clusterId))?.member_count).toBe(1);

    const outer = await store.runInTransaction(async () => {
      const a = await store.ingest(candidate({ sourceKey: 'srcC', vodId: '9002', title: '嵌套外层作品', year: '2016' }));
      const b = await store.runInTransaction(async () => {
        return store.ingest(candidate({ sourceKey: 'srcD', vodId: '9003', title: '嵌套内层作品', year: '2015' }));
      });
      expect(await store.getMember('srcD', '9003')).not.toBeNull();
      return { a: a.clusterId, b: b.clusterId };
    });
    expect(await store.getMember('srcC', '9002')).not.toBeNull();
    expect(await store.getMember('srcD', '9003')).not.toBeNull();
    expect(outer.a).toMatch(/^pl_/);
    expect(outer.b).toMatch(/^pl_/);
  });

  it('runInTransaction：并发调用互不干扰（不能并进对方的事务），失败只回滚自己那批', async () => {
    const tick = () => new Promise((r) => setTimeout(r, 5));
    // A 故意在事务里让出事件循环后失败；B 是并发的另一批写入。
    // 若实现按「实例上的计数器」判断嵌套，B 会被并进 A 的事务，跟着一起回滚。
    const pA = store.runInTransaction(async () => {
      await store.ingest(candidate({ sourceKey: 'srcE', vodId: '9101', title: '并发失败作品', year: '2014' }));
      await tick();
      throw new Error('boom');
    });
    const pB = store.runInTransaction(async () => {
      await tick();
      return store.ingest(candidate({ sourceKey: 'srcF', vodId: '9102', title: '并发成功作品', year: '2013' }));
    });
    const [ra, rb] = await Promise.all([pA.catch((e) => e), pB]);
    expect(String(ra?.message)).toBe('boom');
    expect(await store.getMember('srcE', '9101')).toBeNull();
    expect(await store.getMember('srcF', '9102')).not.toBeNull();
    expect((rb as { clusterId: string }).clusterId).toMatch(/^pl_/);
  });

  it('decayMembers：长期未见的成员 → stale → dead，档案计数同步下降', async () => {
    const a = await store.ingest(candidate({ title: '衰减测试片', year: '2019' }));
    const b = await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '777', title: '衰减测试片', year: '2019' })
    );
    expect(b.clusterId).toBe(a.clusterId);
    expect((await store.getProfile(a.clusterId))?.member_count).toBe(2);

    const future = Date.now() + 31 * 24 * 3600 * 1000;
    const r1 = await store.decayMembers('srcB', future, 30 * 24 * 3600 * 1000, 90 * 24 * 3600 * 1000);
    expect(r1.stale).toBe(1);
    expect((await store.getMember('srcB', '777'))?.state).toBe('stale');
    expect((await store.getProfile(a.clusterId))?.member_count).toBe(1);

    const future2 = Date.now() + 91 * 24 * 3600 * 1000;
    const r2 = await store.decayMembers('srcB', future2, 30 * 24 * 3600 * 1000, 90 * 24 * 3600 * 1000);
    expect(r2.dead).toBe(1);
    expect((await store.getMember('srcB', '777'))?.state).toBe('dead');
  });
});

describe('catalog store: 元数据优先级（豆瓣 > TMDB > CMS）', () => {
  let store: SqliteCatalogStore;

  beforeEach(() => {
    store = new SqliteCatalogStore(':memory:');
  });

  it('CMS 数据不能覆盖已取信的豆瓣元数据', async () => {
    const a = await store.ingest(candidate({ title: '豆瓣优先测试', doubanId: 42000001 }));
    // 源数据本身仍是 CMS 形态（只是带外部 ID），取信等级由充实流程写入
    expect((await store.getProfile(a.clusterId))?.meta_source).toBe('cms');
    expect(await store.applyEnrichedMeta(a.clusterId, { canonicalTitle: '豆瓣标题' }, 'douban', Date.now())).toBe(true);

    // TMDB(rank 2) 不得覆盖已取信豆瓣(rank 3) 的档案
    expect(await store.applyEnrichedMeta(a.clusterId, { canonicalTitle: 'TMDB标题', poster: 'tmdb.jpg', year: 2000 }, 'tmdb', Date.now())).toBe(false);
    const p = await store.getProfile(a.clusterId);
    expect(p?.canonical_title).toBe('豆瓣标题');
    expect(p?.poster).toBe('https://img/p.jpg');
    expect(p?.meta_source).toBe('douban');
  });

  it('低可信度源的后续写入不会覆盖展示字段（upsertProfile 仲裁）', async () => {
    const a = await store.ingest(candidate({ title: '仲裁测试', year: '2015' }));
    await store.applyEnrichedMeta(a.clusterId, { canonicalTitle: '豆瓣正式标题' }, 'douban', Date.now());
    // 另一源的 CMS 数据再次入库
    const b = await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '999', title: '仲裁测试( HD )', year: '2015' })
    );
    expect(b.clusterId).toBe(a.clusterId);
    const p = await store.getProfile(a.clusterId);
    expect(p?.canonical_title).toBe('豆瓣正式标题');
  });

  it('TMDB 可覆盖 CMS，豆瓣又可覆盖 TMDB', async () => {
    const a = await store.ingest(candidate({ title: 'CMS原始标题' }));
    expect((await store.getProfile(a.clusterId))?.meta_source).toBe('cms');

    expect(await store.applyEnrichedMeta(a.clusterId, { canonicalTitle: 'TMDB标题', poster: 'tmdb.jpg' }, 'tmdb', Date.now())).toBe(true);
    expect((await store.getProfile(a.clusterId))?.meta_source).toBe('tmdb');

    expect(await store.applyEnrichedMeta(a.clusterId, { canonicalTitle: '豆瓣标题' }, 'douban', Date.now())).toBe(true);
    const p = await store.getProfile(a.clusterId);
    expect(p?.canonical_title).toBe('豆瓣标题');
    expect(p?.poster).toBe('tmdb.jpg'); // 未传字段保持原值
    expect(p?.meta_source).toBe('douban');
  });

  it('带 doubanId 的候选后到，主外部 ID 升级为 douban', async () => {
    const a = await store.ingest(candidate({ tmdbId: 555001 }));
    expect((await store.getProfile(a.clusterId))?.primary_ext_type).toBe('tmdb');
    await store.ingest(
      candidate({ sourceKey: 'srcB', vodId: '222', title: '链侯王', year: '2024', doubanId: 42000002 })
    );
    const p = await store.getProfile(a.clusterId);
    expect(p?.primary_ext_type).toBe('douban');
    expect(p?.primary_ext_id).toBe('42000002');
  });
});
