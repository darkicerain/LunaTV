/**
 * @jest-environment node
 */

import { scoreTmdbCandidate } from '@/lib/catalog/tmdb-match';
import type { CatalogProfile } from '@/lib/catalog/types';

function profile(over: Partial<CatalogProfile> = {}): CatalogProfile {
  return {
    cluster_id: 'pl_t',
    canonical_title: '庆余年',
    norm_title: '庆余年',
    season_token: '',
    year: 2019,
    kind: 'tv',
    type_name: '国产剧',
    poster: null,
    primary_ext_type: null,
    primary_ext_id: null,
    region: null,
    language: null,
    summary: null,
    remarks: null,
    episode_count_max: 0,
    meta_source: 'cms',
    meta_rank: 1,
    member_count: 1,
    hit_count: 0,
    state: 'active',
    norm_version: 1,
    created_at: 0,
    updated_at: 0,
    last_confirmed_at: 0,
    ...over
  };
}

describe('scoreTmdbCandidate（与判重同一权重体系，阈值 0.85）', () => {
  it('标题/季/年份/品类一致 → 0.90', () => {
    expect(
      scoreTmdbCandidate(profile(), { id: '95842', title: '庆余年', year: 2019, type: 'tv' })
    ).toBeCloseTo(0.9, 5);
  });

  it('原标题（original_name）也能命中归一标题', () => {
    const p = profile({ norm_title: 'qingyunian', canonical_title: 'Joy of Life' });
    expect(
      scoreTmdbCandidate(p, {
        id: '1',
        title: 'Joy of Life',
        originalTitle: 'qingyunian',
        year: 2019,
        type: 'tv'
      })
    ).toBeGreaterThanOrEqual(0.85);
  });

  it('标题归一不一致直接 0 分', () => {
    expect(
      scoreTmdbCandidate(profile(), { id: '1', title: '完全不同的作品', year: 2019, type: 'tv' })
    ).toBe(0);
  });

  it('季标记冲突直接 0 分', () => {
    expect(
      scoreTmdbCandidate(profile({ season_token: 's1' }), {
        id: '1',
        title: '庆余年 第二季',
        year: 2024,
        type: 'tv'
      })
    ).toBe(0);
  });

  it('年份相差 >1 直接 0 分', () => {
    expect(
      scoreTmdbCandidate(profile({ year: 2019 }), { id: '1', title: '庆余年', year: 2025, type: 'tv' })
    ).toBe(0);
  });

  it('年份相差 1：0.80；品类不一致再减 0.05', () => {
    expect(
      scoreTmdbCandidate(profile(), { id: '1', title: '庆余年', year: 2020, type: 'tv' })
    ).toBeCloseTo(0.8, 5);
    expect(
      scoreTmdbCandidate(profile(), { id: '1', title: '庆余年', year: 2019, type: 'movie' })
    ).toBeCloseTo(0.8, 5);
  });
});
