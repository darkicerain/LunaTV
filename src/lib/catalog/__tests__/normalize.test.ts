/**
 * @jest-environment node
 */

import { extractSeasonToken, extractYear, normalizeTitle } from '@/lib/catalog/normalize';

describe('catalog normalize', () => {
  it('基础归一化：小写、去空白、去标点', () => {
    const r = normalizeTitle('  Test Movie!! ');
    expect(r.ok).toBe(true);
    expect(r.normTitle).toBe('testmovie');
    expect(r.prefix3).toBe('tes');
  });

  it('去 HTML 标签与噪声词、集数标记', () => {
    const r = normalizeTitle('<em>凡人修仙传</em> 独家完整版 4K');
    expect(r.normTitle).toBe('凡人修仙传');
  });

  it('繁简转换得到相同 normTitle', () => {
    const a = normalizeTitle('鏈侯王');
    const b = normalizeTitle('链侯王');
    expect(a.normTitle).toBe(b.normTitle);
  });

  it('抽取 season_token', () => {
    expect(extractSeasonToken('庆余年 第三季')).toBe('s3');
    expect(extractSeasonToken('庆余年 第三部')).toBe('s3');
    expect(extractSeasonToken('Stranger Things S2')).toBe('s2');
    expect(extractSeasonToken('庆余年')).toBe('');
    expect(extractSeasonToken('权力的游戏 第十季')).toBe('s10');
  });

  it('季标记不进入 normTitle，但作为独立字段区分季', () => {
    const s1 = normalizeTitle('庆余年 第一季');
    const s2 = normalizeTitle('庆余年 第二季');
    expect(s1.seasonToken).toBe('s1');
    expect(s2.seasonToken).toBe('s2');
    expect(s1.normTitle).toBe(s2.normTitle);
  });

  it('中文数字标题产生阿拉伯数字别名', () => {
    const r = normalizeTitle('十二月');
    expect(r.normTitle).toBe('十二月');
    expect(r.aliases).toContain('12月');
  });

  it('年份抽取：外部年份优先于标题内年份', () => {
    expect(extractYear('流浪地球 2019')).toBe(2019);
    expect(normalizeTitle('某某某 2024', '2025').year).toBe(2025);
    expect(normalizeTitle('某某某 2024').year).toBe(2024);
  });

  it('标题中的年份数字不参与 normTitle', () => {
    expect(normalizeTitle('流浪地球 2019').normTitle).toBe(
      normalizeTitle('流浪地球').normTitle
    );
  });

  it('空标题/纯噪声返回 ok=false', () => {
    expect(normalizeTitle('').ok).toBe(false);
    expect(normalizeTitle('   ').ok).toBe(false);
    expect(normalizeTitle('高清 1080P').ok).toBe(false);
  });
});
