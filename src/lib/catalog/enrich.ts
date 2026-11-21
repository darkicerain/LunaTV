/* eslint-disable no-console */
/**
 * 档案元数据充实（CATALOG_DESIGN.md §4.6）
 * 取信优先级：豆瓣 > TMDB > CMS。
 * - 豆瓣：服务端调用 m.douban.com rexxar API（与 /api/douban/details 的 Mobile API 路径一致，
 *   不引入客户端模块 douban.client.ts）
 * - TMDB：api.themoviedb.org（需要 TMDBApiKey 配置）
 * - 两者都取不到时保留 CMS 原值（meta_source='cms'）
 */

import { getConfig } from '@/lib/config';
import { DEFAULT_USER_AGENT } from '@/lib/user-agent';

import { getCatalogStore } from './db';
import type { CatalogExternalId, CatalogProfile } from './types';

export interface EnrichMeta {
  canonicalTitle?: string;
  poster?: string;
  year?: number;
  typeName?: string;
  region?: string;
  language?: string;
  summary?: string;
  actors?: string[];
  directors?: string[];
  genres?: string[];
  /** 该来源的评分（豆瓣 rating.value / TMDB vote_average） */
  score?: number;
  /** 评分人数 */
  voteCount?: number;
  /** 外部接口回传的其它外部 ID（如 TMDB external_ids.douban_id） */
  extraExtIds?: Array<{ type: 'douban' | 'imdb'; value: string }>;
}

const joinList = (arr: unknown): string | undefined => {
  const list = Array.isArray(arr)
    ? arr.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];
  return list.length ? list.join('/') : undefined;
};

async function fetchJsonWithTimeout(
  url: string,
  ms: number,
  headers: Record<string, string>
): Promise<any | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const res = await fetch(url, { signal: controller.signal, headers });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** 豆瓣移动端 API 取标题/海报/年份/评分/地区/语言/简介（电影失败自动尝试电视剧端点） */
export async function fetchDoubanMeta(doubanId: string): Promise<EnrichMeta | null> {
  for (const kind of ['movie', 'tv'] as const) {
    const data = await fetchJsonWithTimeout(
      `https://m.douban.com/rexxar/api/v2/${kind}/${encodeURIComponent(doubanId)}?for_mobile=1&summary_detail=1`,
      12000,
      {
        'User-Agent': DEFAULT_USER_AGENT,
        'Referer': 'https://movie.douban.com/',
        'Accept': 'application/json, text/plain, */*'
      }
    );
    if (!data?.title) continue;
    const year = Number.parseInt(String(data.year || data.pubdate?.[0] || ''), 10);
    const names = (arr: any): string[] =>
      Array.isArray(arr)
        ? arr.map((x: any) => String(x?.name ?? '')).filter(Boolean)
        : [];
    const genres = Array.isArray(data.genres)
      ? data.genres.map((g: any) => String(g ?? '')).filter(Boolean)
      : [];
    const ratingScore = Number(data.rating?.value ?? 0);
    const ratingVotes = Number(data.rating?.count ?? 0);
    const summary = String(data.summary ?? '').trim();
    return {
      canonicalTitle: String(data.title),
      poster: data.pic?.large || data.pic?.normal || undefined,
      year: Number.isFinite(year) ? year : undefined,
      typeName: genres.length ? genres.join('/') : undefined,
      genres: genres.length ? genres : undefined,
      region: joinList(data.countries) || joinList(data.regions),
      language: joinList(data.languages),
      summary: summary || undefined,
      score: ratingScore > 0 ? ratingScore : undefined,
      voteCount: ratingVotes > 0 ? ratingVotes : undefined,
      actors: names(data.actors).slice(0, 30),
      directors: names(data.directors).slice(0, 10)
    };
  }
  return null;
}

/** TMDB API 取标题/海报/年份 */
export async function fetchTmdbMeta(tmdbId: string, apiKey: string): Promise<EnrichMeta | null> {
  const lang = 'zh-CN';
  // 电影与电视剧 ID 可能重合，先试电影，再试电视剧
  const movie = await fetchJsonWithTimeout(
    `https://api.themoviedb.org/3/movie/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(apiKey)}&language=${lang}`,
    10000,
    { 'User-Agent': DEFAULT_USER_AGENT }
  );
  const source = movie?.id
    ? movie
    : await fetchJsonWithTimeout(
        `https://api.themoviedb.org/3/tv/${encodeURIComponent(tmdbId)}?api_key=${encodeURIComponent(apiKey)}&language=${lang}`,
        10000,
        { 'User-Agent': DEFAULT_USER_AGENT }
      );
  if (!source?.id) return null;
  const dateStr = String(source.release_date || source.first_air_date || '');
  const year = Number.parseInt(dateStr.slice(0, 4), 10);
  const genreNames = Array.isArray(source.genres)
    ? source.genres.map((g: any) => String(g?.name ?? '')).filter(Boolean)
    : [];
  const genres = genreNames.length ? genreNames.join('/') : undefined;
  // credits 需要单独接口；失败时降级为无演职人员
  const credits = await fetchJsonWithTimeout(
    `https://api.themoviedb.org/3/${source.id === movie?.id ? 'movie' : 'tv'}/${encodeURIComponent(String(source.id))}/credits?api_key=${encodeURIComponent(apiKey)}&language=${lang}`,
    10000,
    { 'User-Agent': DEFAULT_USER_AGENT }
  );
  const cast = Array.isArray(credits?.cast) ? credits.cast : [];
  const crew = Array.isArray(credits?.crew) ? credits.crew : [];
  const directors = crew
    .filter((c: any) => c?.job === 'Director')
    .map((c: any) => String(c?.name ?? ''))
    .filter(Boolean)
    .slice(0, 10);
  const actors = cast
    .map((c: any) => String(c?.name ?? ''))
    .filter(Boolean)
    .slice(0, 30);
  const overview = String(source.overview ?? '').trim();
  // external_ids 接口可能带回 douban_id，用于回填外部 ID
  const ext = await fetchJsonWithTimeout(
    `https://api.themoviedb.org/3/${source.id === movie?.id ? 'movie' : 'tv'}/${encodeURIComponent(String(source.id))}/external_ids?api_key=${encodeURIComponent(apiKey)}`,
    10000,
    { 'User-Agent': DEFAULT_USER_AGENT }
  );
  const extraExtIds: Array<{ type: 'douban' | 'imdb'; value: string }> = [];
  const doubanFromTmdb = String(ext?.douban_id ?? '').trim();
  if (doubanFromTmdb) extraExtIds.push({ type: 'douban', value: doubanFromTmdb });
  const imdb = String(ext?.imdb_id || source.imdb_id || '').trim();
  if (imdb) extraExtIds.push({ type: 'imdb', value: imdb });
  const score = Number(source.vote_average ?? 0);
  const voteCount = Number(source.vote_count ?? 0);
  return {
    canonicalTitle: String(source.title || source.name || ''),
    poster: source.poster_path ? `https://image.tmdb.org/t/p/w500${source.poster_path}` : undefined,
    year: Number.isFinite(year) ? year : undefined,
    typeName: genres || undefined,
    genres: genreNames.length ? genreNames : undefined,
    region: joinList(source.origin_country),
    language: String(source.original_language ?? '').trim() || undefined,
    summary: overview || undefined,
    score: score > 0 ? score : undefined,
    voteCount: voteCount > 0 ? voteCount : undefined,
    actors: actors.length ? actors : undefined,
    directors: directors.length ? directors : undefined,
    extraExtIds: extraExtIds.length ? extraExtIds : undefined
  };
}

const firstValue = (a: unknown, b: unknown): unknown => {
  if (typeof a === 'string') return a.trim() ? a : b;
  if (typeof a === 'number') return Number.isFinite(a) && a !== 0 ? a : b;
  return a ?? b;
};

/** 按 norm 名去重合并演职/标签列表（高优先级来源在前） */
function mergeNames(primary?: string[], secondary?: string[]): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of [...(primary ?? []), ...(secondary ?? [])]) {
    const v = String(n ?? '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.length ? out : undefined;
}

/**
 * 字段级合并两份元数据（§21）：以 primary（豆瓣）为准，primary 缺失或为空的字段
 * 用 secondary（TMDB）补上；演职人员与类型标签取并集。
 * 合并结果只含非空字段，因此写库时不会把原字段清成空值。
 */
export function mergeEnrichMeta(primary: EnrichMeta, secondary?: EnrichMeta): EnrichMeta {
  if (!secondary) return primary;
  const merged: EnrichMeta = { ...primary };
  const scalarKeys: Array<keyof EnrichMeta> = [
    'canonicalTitle',
    'poster',
    'year',
    'typeName',
    'region',
    'language',
    'summary'
  ];
  for (const k of scalarKeys) {
    (merged as Record<string, unknown>)[k] = firstValue(primary[k], secondary[k]) ?? undefined;
  }
  merged.actors = mergeNames(primary.actors, secondary.actors);
  merged.directors = mergeNames(primary.directors, secondary.directors);
  merged.genres = mergeNames(primary.genres, secondary.genres);
  const extras = [...(primary.extraExtIds ?? [])];
  for (const x of secondary.extraExtIds ?? []) {
    if (!extras.some((e) => e.type === x.type && e.value === x.value)) extras.push(x);
  }
  merged.extraExtIds = extras.length ? extras : undefined;
  return merged;
}

/**
 * 按优先级充实单个档案。
 * 返回实际写入的来源；档案没有任何外部 ID 或均失败时 applied 为 null（保留 CMS 值）。
 */
export async function enrichCluster(
  clusterId: string,
  opts: { forceDoubanId?: string; forceTmdbId?: string } = {}
): Promise<{ applied: 'douban' | 'tmdb' | null; reason?: string }> {
  const store = getCatalogStore();
  if (!store) return { applied: null, reason: 'catalog disabled' };
  const profile = await store.getProfile(clusterId);
  if (!profile) return { applied: null, reason: 'cluster 不存在' };

  // 外部 ID 候选：显式参数 > 档案主 ID > 档案全部外部 ID（主 ID 已按 douban 优先选择）
  const ids = await store.listExtIds(clusterId);
  const doubanId =
    opts.forceDoubanId ||
    (profile.primary_ext_type === 'douban' ? profile.primary_ext_id : undefined) ||
    ids.find((e) => e.id_type === 'douban')?.id_value;
  const tmdbId =
    opts.forceTmdbId ||
    (profile.primary_ext_type === 'tmdb' ? profile.primary_ext_id : undefined) ||
    ids.find((e) => e.id_type === 'tmdb')?.id_value;

  /** 评分写入外部 ID 记录，并把接口回传的额外外部 ID 补入 */
  const persistExt = async (
    idType: string,
    value: string,
    meta: EnrichMeta
  ): Promise<void> => {
    try {
      await store.addExtId({
        id_type: idType as CatalogExternalId['id_type'],
        id_value: value,
        cluster_id: clusterId,
        rating: meta.score ?? null,
        vote_count: meta.voteCount ?? null,
        created_at: Date.now()
      });
      for (const x of meta.extraExtIds ?? []) {
        const exists = await store.getExtId(x.type, x.value);
        if (exists && exists.cluster_id !== clusterId) continue;
        await store.addExtId({
          id_type: x.type,
          id_value: x.value,
          cluster_id: clusterId,
          created_at: Date.now()
        });
      }
    } catch (err) {
      console.warn('[enrich] 外部 ID 评分写入失败', clusterId, (err as Error)?.message ?? err);
    }
  };

  let doubanMeta: EnrichMeta | null = null;
  let tmdbMeta: EnrichMeta | null = null;
  let apiKeyMissing = false;

  // 优先级 1：豆瓣
  if (doubanId) {
    const meta = await fetchDoubanMeta(String(doubanId));
    if (meta) {
      doubanMeta = meta;
      await persistExt('douban', String(doubanId), meta);
    }
  }
  // 优先级 2：TMDB（两个来源都尝试，供字段级合并补空）
  if (tmdbId) {
    const cfg = await getConfig();
    const apiKey = cfg.SiteConfig?.TMDBApiKey || '';
    if (apiKey) {
      const meta = await fetchTmdbMeta(String(tmdbId), apiKey);
      if (meta) {
        tmdbMeta = meta;
        await persistExt('tmdb', String(tmdbId), meta);
      }
    } else {
      apiKeyMissing = true;
    }
  }

  if (doubanMeta) {
    // 豆瓣为准，TMDB 只补豆瓣没有的字段；整份按 douban 优先级写入
    const merged = mergeEnrichMeta(doubanMeta, tmdbMeta ?? undefined);
    await store.applyEnrichedMeta(clusterId, merged, 'douban', Date.now());
    return { applied: 'douban' };
  }
  if (tmdbMeta) {
    await store.applyEnrichedMeta(clusterId, tmdbMeta, 'tmdb', Date.now());
    return { applied: 'tmdb' };
  }
  // 均不可用 → 保留 CMS 数据
  if (tmdbId && apiKeyMissing) return { applied: null, reason: 'TMDBApiKey 未配置' };
  return {
    applied: null,
    reason: doubanId || tmdbId ? '外部元数据获取失败' : '无外部 ID'
  };
}

/** 批量充实：处理缺少海报（或尚未取信豆瓣元数据）的档案 */
export async function enrichProfiles(opts: {
  limit?: number;
  onlyMissingPoster?: boolean;
  kinds?: string[];
}): Promise<{ scanned: number; douban: number; tmdb: number; failed: number; skipped: number }> {
  const store = getCatalogStore();
  if (!store) {
    return { scanned: 0, douban: 0, tmdb: 0, failed: 0, skipped: 0 };
  }
  const kinds = opts.kinds ?? ['tv', 'movie'];
  const list: CatalogProfile[] = await store.listProfilesNeedingMeta(
    opts.limit ?? 50,
    opts.onlyMissingPoster ?? true,
    kinds
  );
  const out = { scanned: list.length, douban: 0, tmdb: 0, failed: 0, skipped: 0 };
  const failedIds: string[] = [];
  for (const p of list) {
    // 任务 7：只对 tv/movie 同步豆瓣/TMDB 元数据，其它品类跳过
    if (!kinds.includes(p.kind)) {
      out.skipped++;
      continue;
    }
    const r = await enrichCluster(p.cluster_id);
    if (r.applied === 'douban') out.douban++;
    else if (r.applied === 'tmdb') out.tmdb++;
    else {
      out.failed++;
      failedIds.push(p.cluster_id);
    }
  }
  // 没有外部 ID / 外部接口取不到的档案记录尝试时间，批量任务才能持续推进（§23）
  try {
    await store.markAttempt(failedIds, 'meta', Date.now());
  } catch (err) {
    console.warn('[enrich] 记录充实尝试失败', (err as Error)?.message ?? err);
  }
  return out;
}
