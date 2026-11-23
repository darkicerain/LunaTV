/**
 * @jest-environment node
 */

import {
  parseEpisodeCountFromRemarks,
  pickEpisodeCount,
} from '@/lib/catalog/episode-count';

describe('parseEpisodeCountFromRemarks', () => {
  it('解析明确总集数', () => {
    expect(parseEpisodeCountFromRemarks('已完结 共80集')).toBe(80);
    expect(parseEpisodeCountFromRemarks('全12集')).toBe(12);
    expect(parseEpisodeCountFromRemarks('30集全')).toBe(30);
  });

  it('总集数优先于连载进度', () => {
    expect(parseEpisodeCountFromRemarks('更新至20集 共40集')).toBe(40);
  });

  it('解析连载进度', () => {
    expect(parseEpisodeCountFromRemarks('更新至20集')).toBe(20);
    expect(parseEpisodeCountFromRemarks('更新到第7集')).toBe(7);
    expect(parseEpisodeCountFromRemarks('更新18话')).toBe(18);
  });

  it('裸数字加单位作为兜底', () => {
    expect(parseEpisodeCountFromRemarks('20 eps')).toBe(20);
  });

  it('电影/无集数备注返回 0', () => {
    expect(parseEpisodeCountFromRemarks('HD')).toBe(0);
    expect(parseEpisodeCountFromRemarks('已完结')).toBe(0);
    expect(parseEpisodeCountFromRemarks('正片')).toBe(0);
    expect(parseEpisodeCountFromRemarks('')).toBe(0);
    expect(parseEpisodeCountFromRemarks(null)).toBe(0);
    expect(parseEpisodeCountFromRemarks(undefined)).toBe(0);
  });

  it('超出上限的脏数据返回 0', () => {
    expect(parseEpisodeCountFromRemarks('共9999集')).toBe(0);
  });
});

describe('pickEpisodeCount', () => {
  it('取候选值里的最大值', () => {
    expect(pickEpisodeCount([0, 18, 7, null, undefined])).toBe(18);
  });

  it('全部未知返回 0', () => {
    expect(pickEpisodeCount([0, null, undefined])).toBe(0);
  });

  it('忽略超出上限的值', () => {
    expect(pickEpisodeCount([5000, 12])).toBe(12);
  });
});
