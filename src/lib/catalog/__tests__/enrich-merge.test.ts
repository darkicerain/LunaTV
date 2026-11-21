/**
 * @jest-environment node
 */

import { mergeEnrichMeta, type EnrichMeta } from '@/lib/catalog/enrich';

describe('mergeEnrichMeta：豆瓣为准、TMDB 补空（§21）', () => {
  const douban: EnrichMeta = {
    canonicalTitle: '豆瓣标题',
    poster: 'douban.jpg',
    year: 2024,
    region: '中国大陆',
    language: '普通话',
    summary: '豆瓣简介',
    actors: ['演员甲'],
    directors: ['导演乙'],
    genres: ['剧情']
  };
  const tmdb: EnrichMeta = {
    canonicalTitle: 'TMDB标题',
    poster: 'tmdb.jpg',
    year: 2023,
    typeName: '剧情/喜剧',
    region: '美国',
    language: '英语',
    summary: 'TMDB 简介',
    actors: ['演员甲', '演员丙'],
    genres: ['喜剧'],
    extraExtIds: [{ type: 'imdb', value: 'tt1' }]
  };

  it('已有字段保持豆瓣值，缺失字段由 TMDB 补上', () => {
    const m = mergeEnrichMeta(douban, tmdb);
    expect(m.canonicalTitle).toBe('豆瓣标题');
    expect(m.poster).toBe('douban.jpg');
    expect(m.year).toBe(2024);
    expect(m.region).toBe('中国大陆');
    expect(m.summary).toBe('豆瓣简介');
    // 豆瓣没有的 typeName 用 TMDB 的
    expect(m.typeName).toBe('剧情/喜剧');
  });

  it('空字段不阻塞补全：空字符串视为缺失', () => {
    const m = mergeEnrichMeta({ ...douban, summary: '', poster: '' }, tmdb);
    expect(m.summary).toBe('TMDB 简介');
    expect(m.poster).toBe('tmdb.jpg');
  });

  it('演职人员取并集且按名去重，外部 ID 合并', () => {
    const m = mergeEnrichMeta(douban, tmdb);
    expect(m.actors).toEqual(['演员甲', '演员丙']);
    expect(m.directors).toEqual(['导演乙']);
    expect(m.genres).toEqual(['剧情', '喜剧']);
    expect(m.extraExtIds).toEqual([{ type: 'imdb', value: 'tt1' }]);
  });

  it('无第二来源时原样返回', () => {
    expect(mergeEnrichMeta(douban)).toBe(douban);
  });
});
