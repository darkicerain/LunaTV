/**
 * @jest-environment node
 */

import { scoreDoubanCandidate } from '@/lib/catalog/douban-match';
import type { CatalogProfile } from '@/lib/catalog/types';

function profile(over: Partial<CatalogProfile> = {}): CatalogProfile {
  const base: CatalogProfile = {
    cluster_id: 'pl_test1',
    canonical_title: '链侯王',
    norm_title: '链侯王',
    season_token: '',
    year: 2024,
    kind: 'anime',
    episode_count_max: 0,
    member_count: 0,
    hit_count: 0,
    norm_version: 1,
    state: 'active',
    created_at: 0,
    updated_at: 0,
    last_confirmed_at: 0,
    ...over
  };
  return base;
}

describe('douban-match: scoreDoubanCandidate', () => {
  it('标题归一全等 + 年份一致 → 达标', () => {
    const s = scoreDoubanCandidate(profile(), { id: '1', title: '链侯王', year: 2024 });
    expect(s).toBeGreaterThanOrEqual(0.85);
  });

  it('标题不同 → 0 分', () => {
    const s = scoreDoubanCandidate(profile(), { id: '1', title: '另一个名字', year: 2024 });
    expect(s).toBe(0);
  });

  it('季标记冲突 → 0 分', () => {
    const s = scoreDoubanCandidate(
      profile({ canonical_title: '庆余年 第二季', season_token: 's2', norm_title: '庆余年' }),
      { id: '1', title: '庆余年 第三季', year: 2024 }
    );
    expect(s).toBe(0);
  });

  it('双方年份相差超过 1 年 → 0 分', () => {
    const s = scoreDoubanCandidate(profile(), { id: '1', title: '链侯王', year: 2019 });
    expect(s).toBe(0);
  });

  it('候选缺年份时只给少量分，仍可能达标（标题+季标记一致）', () => {
    const s = scoreDoubanCandidate(profile(), { id: '1', title: '链侯王', year: 0 });
    expect(s).toBeGreaterThanOrEqual(0.8);
    expect(s).toBeLessThan(1);
  });

  it('标题变体（带季标记/空格差异）归一后仍可全等命中', () => {
    const p = profile({
      canonical_title: '庆余年 第二季',
      norm_title: '庆余年',
      season_token: 's2'
    });
    const s = scoreDoubanCandidate(p, { id: '1', title: '庆余年第二季', year: 2024 });
    expect(s).toBeGreaterThanOrEqual(0.85);
  });

  it('档案无季标记但候选带季标记 → 不达匹配阈值', () => {
    const p = profile({ canonical_title: '庆余年', season_token: '', year: 2019 });
    const s = scoreDoubanCandidate(p, { id: '1', title: '庆余年 第一季', year: 2019 });
    expect(s).toBeLessThan(0.85);
  });
});
