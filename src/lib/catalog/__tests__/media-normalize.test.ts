/**
 * @jest-environment node
 */

import {
  mediaMetaOverlap,
  normalizeMediaMeta,
  splitMediaMeta
} from '@/lib/catalog/media-normalize';

describe('语言 / 地区归一化（§21）', () => {
  it('语言别名合并到规范值', () => {
    expect(normalizeMediaMeta('国语', 'language')).toBe('普通话');
    expect(normalizeMediaMeta('汉语普通话', 'language')).toBe('普通话');
    expect(normalizeMediaMeta('中文', 'language')).toBe('普通话');
    expect(normalizeMediaMeta('Mandarin', 'language')).toBe('普通话');
    expect(normalizeMediaMeta('粤语', 'language')).toBe('粤语');
    expect(normalizeMediaMeta('英语', 'language')).toBe('英语');
  });

  it('地区别名合并到规范值', () => {
    expect(normalizeMediaMeta('大陆', 'region')).toBe('中国大陆');
    expect(normalizeMediaMeta('中国大陆', 'region')).toBe('中国大陆');
    expect(normalizeMediaMeta('中国', 'region')).toBe('中国大陆');
    expect(normalizeMediaMeta('China', 'region')).toBe('中国大陆');
    expect(normalizeMediaMeta('香港', 'region')).toBe('中国香港');
    expect(normalizeMediaMeta('美剧', 'region')).toBe('美国');
  });

  it('多值串拆分归一并去重，保持首次出现顺序', () => {
    expect(normalizeMediaMeta('普通话/国语', 'language')).toBe('普通话');
    expect(normalizeMediaMeta('汉语普通话、闽南语', 'language')).toBe('普通话/闽南语');
    expect(normalizeMediaMeta('大陆,中国', 'region')).toBe('中国大陆');
    expect(normalizeMediaMeta('中国|美国', 'region')).toBe('中国大陆/美国');
  });

  it('空值返回 null，未知值保留原样', () => {
    expect(normalizeMediaMeta('', 'language')).toBeNull();
    expect(normalizeMediaMeta(null, 'region')).toBeNull();
    expect(normalizeMediaMeta(undefined, 'region')).toBeNull();
    expect(normalizeMediaMeta('某种小众语', 'language')).toBe('某种小众语');
  });

  it('splitMediaMeta 支持常见分隔符', () => {
    expect(splitMediaMeta('闽南语、台语')).toEqual(['闽南语', '台语']);
    expect(splitMediaMeta('en;fr')).toEqual(['en', 'fr']);
  });

  it('overlap：归一后等价视为一致，明确不同视为冲突', () => {
    expect(mediaMetaOverlap('国语', '汉语普通话', 'language')).toEqual({ overlap: 1, bothKnown: true });
    expect(mediaMetaOverlap('大陆', '中国内地', 'region')).toEqual({ overlap: 1, bothKnown: true });
    expect(mediaMetaOverlap('英语', '日语', 'language')).toEqual({ overlap: 0, bothKnown: true });
    // 一方缺失 → 不参与判分
    expect(mediaMetaOverlap('', '普通话', 'language')).toEqual({ overlap: 0, bothKnown: false });
    // 多值有任一交集即算一致
    expect(mediaMetaOverlap('普通话/粤语', '粤语', 'language').overlap).toBe(1);
  });
});
