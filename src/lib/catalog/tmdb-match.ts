/* eslint-disable no-console */
/**
 * TMDB 搜索相似度匹配（CATALOG_DECISIONS §21）
 * 对没有 tmdb 外部 ID 的档案，调用 TMDB /search 接口按标题+年份检索候选，
 * 用与判重一致的归一化（normalize.ts）做相似度/年份/季标记校验，
 * 达标后写入 catalog_external_ids（source_key=NULL）并升级主外部 ID。
 * 与豆瓣匹配（douban-match.ts）一同在 tv/movie 全量扫描时执行；
 * 元数据取信优先级不变：豆瓣 > TMDB > CMS。
 */

import { getCatalogStore } from './db';
import { normalizeTitle } from './normalize';
import type { CatalogProfile } from './types';

/**
 * 匹配阈值：与判重同一权重体系（normTitle 全等 0.5 + 季标记一致 0.15 + 年份一致 0.2 = 0.85）
 */
const TMDB_MATCH_SCORE = 0.85;

interface TmdbSearchItem {
  id?: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  origin_country?: string[];
}

export interface TmdbCandidate {
  id: string;
  title: string;
  originalTitle?: string;
  year: number;
  type: 'movie' | 'tv';
}

async function tmdbJson<T>(url: string, timeoutMs = 10000): Promise<T | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** TMDB /search/movie 与 /search/tv 按关键词检索候选 */
export async function searchTmdbSubjects(
  keyword: string,
  year: number | undefined,
  apiKey: string
): Promise<TmdbCandidate[]> {
  if (!keyword || !apiKey) return [];
  const base = 'https://api.themoviedb.org/3/search';
  const yq = year ? `&year=${year}` : '';
  const tyq = year ? `&first_air_date_year=${year}` : '';
  const [movieRes, tvRes] = await Promise.all([
    tmdbJson<{ results?: TmdbSearchItem[] }>(
      `${base}/movie?api_key=${encodeURIComponent(apiKey)}&language=zh-CN&include_adult=false${yq}&query=${encodeURIComponent(keyword)}`
    ),
    tmdbJson<{ results?: TmdbSearchItem[] }>(
      `${base}/tv?api_key=${encodeURIComponent(apiKey)}&language=zh-CN&include_adult=false${tyq}&query=${encodeURIComponent(keyword)}`
    )
  ]);
  const out: TmdbCandidate[] = [];
  for (const it of movieRes?.results ?? []) {
    if (!it.id) continue;
    const y = Number.parseInt(String(it.release_date ?? '').slice(0, 4), 10);
    out.push({
      id: String(it.id),
      title: String(it.title || it.original_title || ''),
      originalTitle: it.original_title ? String(it.original_title) : undefined,
      year: Number.isFinite(y) ? y : 0,
      type: 'movie'
    });
  }
  for (const it of tvRes?.results ?? []) {
    if (!it.id) continue;
    const y = Number.parseInt(String(it.first_air_date ?? '').slice(0, 4), 10);
    out.push({
      id: String(it.id),
      title: String(it.name || it.original_name || ''),
      originalTitle: it.original_name ? String(it.original_name) : undefined,
      year: Number.isFinite(y) ? y : 0,
      type: 'tv'
    });
  }
  return out.filter((c) => c.title);
}

/**
 * 相似度打分（与 scoreCandidate / scoreDoubanCandidate 同一体系）：
 * normTitle 必须全等（档案标题或候选原标题任一命中），季标记冲突直接 0 分。
 */
export function scoreTmdbCandidate(
  profile: CatalogProfile,
  candidate: TmdbCandidate
): number {
  const variants = [candidate.title, candidate.originalTitle].filter(Boolean) as string[];
  const profileNormTitle =
    profile.norm_title ||
    normalizeTitle(profile.canonical_title, profile.year || undefined).normTitle;

  let matched = false;
  let candNorm: ReturnType<typeof normalizeTitle> | null = null;
  for (const v of variants) {
    const n = normalizeTitle(v, candidate.year || undefined);
    if (n.ok && n.normTitle === profileNormTitle) {
      matched = true;
      candNorm = n;
      break;
    }
  }
  if (!matched || !candNorm) return 0;

  let score = 0.5;
  const pSeason = profile.season_token || '';
  if (pSeason === candNorm.seasonToken) {
    score += 0.15;
  } else if (pSeason && candNorm.seasonToken) {
    return 0;
  }

  const candYear = candNorm.year || candidate.year || 0;
  if (candYear && profile.year) {
    const diff = Math.abs(candYear - profile.year);
    if (diff === 0) score += 0.2;
    else if (diff === 1) score += 0.1;
    else return 0;
  } else {
    score += 0.1;
  }

  if (candidate.type && (profile.kind === 'movie' || profile.kind === 'tv')) {
    if (candidate.type === profile.kind) score += 0.05;
    else score -= 0.05;
  }

  return Math.min(Math.max(score, 0), 1);
}

/** 对单个档案执行 TMDB 搜索匹配。返回命中的 TMDB ID；未达阈值返回 null */
export async function matchTmdbIdForProfile(
  profile: CatalogProfile,
  apiKey: string
): Promise<{ tmdbId: string; score: number } | null> {
  const store = getCatalogStore();
  if (!store || !apiKey) return null;

  const existing = await store.listExtIds(profile.cluster_id);
  const had = existing.find((e) => e.id_type === 'tmdb');
  if (had) return { tmdbId: had.id_value, score: 1 };

  const keywords = [profile.canonical_title, profile.norm_title].filter(
    (k, i, arr) => k && arr.indexOf(k) === i
  );

  for (const keyword of keywords) {
    const candidates = await searchTmdbSubjects(keyword, profile.year || undefined, apiKey);
    let best: { id: string; score: number } | null = null;
    for (const c of candidates) {
      const taken = await store.getExtId('tmdb', c.id);
      if (taken && taken.cluster_id !== profile.cluster_id) continue;
      const s = scoreTmdbCandidate(profile, c);
      if (!best || s > best.score) best = { id: c.id, score: s };
    }
    if (best && best.score >= TMDB_MATCH_SCORE) {
      await store.addExtId({
        id_type: 'tmdb',
        id_value: best.id,
        cluster_id: profile.cluster_id,
        source_key: null,
        created_at: Date.now()
      });
      await store.promotePrimaryExt(profile.cluster_id, 'tmdb', best.id);
      return { tmdbId: best.id, score: best.score };
    }
  }
  return null;
}

/**
 * 批量：为没有 tmdb ID 的档案做 TMDB 搜索匹配（只处理 tv/movie，其它品类跳过）。
 * 只做 ID 匹配，元数据写入统一由 enrichCluster 完成。
 */
export async function matchProfilesMissingTmdb(opts: {
  limit?: number;
  kinds?: string[];
}): Promise<{
  scanned: number;
  matched: number;
  noMatch: number;
  failed: number;
  skipped: number;
}> {
  const store = getCatalogStore();
  if (!store) {
    return { scanned: 0, matched: 0, noMatch: 0, failed: 0, skipped: 0 };
  }
  // 动态导入：避免单测直接引用本模块时拉起整个存储层依赖链
  const { getConfig } = await import('@/lib/config');
  const cfg = await getConfig();
  const apiKey = cfg.SiteConfig?.TMDBApiKey || '';
  if (!apiKey) {
    return { scanned: 0, matched: 0, noMatch: 0, failed: 0, skipped: 0 };
  }
  const list = await store.listProfilesWithoutExtId(
    'tmdb',
    opts.limit ?? 20,
    opts.kinds ?? ['tv', 'movie'],
    true
  );
  const out = { scanned: list.length, matched: 0, noMatch: 0, failed: 0, skipped: 0 };
  const kinds = opts.kinds ?? ['tv', 'movie'];
  const tried: string[] = [];
  for (const p of list) {
    try {
      if (!kinds.includes(p.kind)) {
        out.skipped++;
        continue;
      }
      tried.push(p.cluster_id);
      const m = await matchTmdbIdForProfile(p, apiKey);
      if (!m) out.noMatch++;
      else out.matched++;
    } catch (e) {
      console.warn('[tmdb-match] 档案处理失败', p.cluster_id, e);
      out.failed++;
    }
  }
  try {
    await store.markAttempt(tried, 'match', Date.now());
  } catch (err) {
    console.warn('[tmdb-match] 记录匹配尝试失败', (err as Error)?.message ?? err);
  }
  return out;
}
