/**
 * 标题归一化管道（CATALOG_DESIGN.md §3.3，8 步）
 * 1) NFKC 归一 + 去除全角/零宽字符
 * 2) 繁体 → 简体
 * 3) 小写化、去 HTML 标签
 * 4) 去噪声词（资源站水印、"完整版/高清/独家"等）
 * 5) 标点/空白折叠
 * 6) 抽取 season_token（第N季/第N部/SS/N季）
 * 7) 中文数字 ↔ 阿拉伯数字互转（产出别名）
 * 8) 产出 normTitle / prefix3 / aliases
 */

// 轻量繁简转换（与 downstream.ts 保持一致的库选择）
import stcasc, { ChineseType } from 'switch-chinese';

import { cleanHtmlTags } from '@/lib/utils';

import { NORM_VERSION } from './config';
import type { NormalizedTitle } from './types';

const converter = stcasc();

/** 噪声词：资源站常见后缀/水印/修饰。按长度降序匹配，避免短词抢先。 */
const NOISE_WORDS = [
  '独家完整版',
  '完整版',
  '完结版',
  '正片',
  '预告片',
  '剧场版',
  '高清',
  '超清',
  '清晰',
  '蓝光',
  '4k',
  '1080p',
  '720p',
  '480p',
  'hd',
  'sd',
  '1080',
  '2160',
  '杜比',
  'atmos',
  'hdr',
  '60帧',
  '帧享',
  '会员版',
  '抢先版',
  '无删减',
  '未删减',
  '加长版',
  '导演剪辑',
  '幕后花絮',
  '花絮',
  '特辑',
  '番外',
  'OST',
  'MV',
  '官方',
  '免费观看',
  '在线观看',
  '全集',
  '在线',
  '免费',
  '番剧',
  '动漫',
  '动画',
  '电视剧',
  '电影',
  '综艺',
  '纪录片',
  '短剧'
].sort((a, b) => b.length - a.length);

/** 从标题中抽取季/部标记 */
const SEASON_PATTERNS: Array<{ re: RegExp; group: number }> = [
  { re: /第\s*([0-9０-９一二三四五六七八九十百两]{1,4})\s*季/, group: 1 },
  { re: /\bS(?:eason)?[\s._-]?([0-9]{1,2})\b/i, group: 1 },
  { re: /\b([\d]{1,2})\s*season\b/i, group: 1 },
  { re: /第\s*([0-9０-９一二三四五六七八九十百两]{1,4})\s*部/, group: 1 },
  { re: /[\s._-]([\d]{1,2})\s*季$/, group: 1 }
];

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

function cnNumberToArabic(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^[0-9０-９]+$/.test(s)) {
    return s.replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xfee0));
  }
  // 简单 1-99：十 / N十 / N十M
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) {
    const tens = m[1] ? CN_DIGITS[m[1]] : 1;
    const ones = m[2] ? CN_DIGITS[m[2]] : 0;
    return String(tens * 10 + ones);
  }
  if (s.length === 1 && s in CN_DIGITS) return String(CN_DIGITS[s]);
  return null;
}

/** 第 N 季 → s<N>；无标记返回 '' */
export function extractSeasonToken(title: string): string {
  for (const { re, group } of SEASON_PATTERNS) {
    const m = re.exec(title);
    if (!m) continue;
    const n = cnNumberToArabic(m[group]);
    if (n === null) continue;
    const num = Number.parseInt(n, 10);
    if (!Number.isFinite(num) || num <= 0 || num > 99) continue;
    return `s${num}`;
  }
  return '';
}

/** 抽取年份（1900-2099） */
export function extractYear(text: string): number {
  const m = /(19[0-9]{2}|20[0-9]{2})/.exec(text);
  return m ? Number.parseInt(m[1], 10) : 0;
}

function toSimplified(s: string): string {
  try {
    const detected = converter.detect(s);
    if (detected !== ChineseType.SIMPLIFIED) {
      const out = converter.simplized(s);
      return out || s;
    }
  } catch {
    /* 检测失败时保持原样 */
  }
  return s;
}

function stripNoise(s: string): string {
  let out = s;
  for (const w of NOISE_WORDS) {
    // 中文噪声词直接全局删除；英文/数字类要求词边界，避免误伤标题中的正常内容
    const isAscii = /^[\x20-\x7e]+$/.test(w);
    const re = isAscii
      ? new RegExp(`(?<![a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'gi')
      : new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[（）()]/g, '\\$&'), 'gi');
    out = out.replace(re, ' ');
  }
  return out;
}

/** 中文数字 → 阿拉伯数字（用于别名，扩展召回） */
function cnDigitsToArabic(s: string): string {
  return s
    .replace(/([一二两三四五六七八九]?十[一二三四五六七八九]?)/g, (m) => cnNumberToArabic(m) ?? m)
    .replace(/[一二三四五六七八九零]/g, (c) => String(CN_DIGITS[c] ?? c));
}

/**
 * 归一化入口。
 * @param rawTitle 原始标题（可能含 HTML）
 * @param rawYear 源提供的年份（优先于标题内抽取）
 */
export function normalizeTitle(rawTitle: string, rawYear?: string | number): NormalizedTitle {
  const empty: NormalizedTitle = {
    normTitle: '',
    prefix3: '',
    seasonToken: '',
    year: 0,
    aliases: [],
    normVersion: NORM_VERSION,
    ok: false
  };
  if (!rawTitle) return empty;

  // 1) NFKC + 去 HTML + 去零宽
  let s = String(rawTitle)
    .normalize('NFKC')
    .replace(/[\u200b-\u200d\ufeff\u00ad]/g, '');
  s = cleanHtmlTags(s);

  // 2) 繁 → 简
  s = toSimplified(s);

  // 6) 先抽季标记（在去噪之前，避免"第四季"被拆坏）
  const seasonToken = extractSeasonToken(s);

  // 5-前置) 年份
  const yearFromEnv = Number.parseInt(String(rawYear ?? ''), 10);
  const year =
    Number.isFinite(yearFromEnv) && yearFromEnv >= 1900 && yearFromEnv <= 2099
      ? yearFromEnv
      : extractYear(s);

  // 3) 小写
  s = s.toLowerCase();

  // 4) 去噪声词
  s = stripNoise(s);

  // 去季标记本身（季信息进 season_token）
  for (const { re } of SEASON_PATTERNS) {
    s = s.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), ' ');
  }

  // 5) 标点/空白折叠：只保留字母数字与 CJK
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  s = s.replace(/\s+/g, ' ');

  // 标题中的年份数字移除，避免影响主键
  s = s.replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();

  if (!s) return empty;

  const aliases = new Set<string>();
  const digitVariant = cnDigitsToArabic(s);
  if (digitVariant !== s) aliases.add(digitVariant.replace(/\s+/g, ''));
  aliases.add(s.replace(/\s+/g, ''));

  const normTitle = s.replace(/\s+/g, '');
  return {
    normTitle,
    prefix3: normTitle.slice(0, 3),
    seasonToken,
    year,
    aliases: [...aliases].filter((a) => a && a !== normTitle),
    normVersion: NORM_VERSION,
    ok: true
  };
}

/** 归一化算法版本（写入 profile.norm_version / catalog_meta） */
export function normVersion(): number {
  return NORM_VERSION;
}

/** 3 字符前缀桶 */
export function prefixBucket(normTitle: string): string {
  return normTitle.slice(0, 3);
}
