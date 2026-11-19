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
import type { CatalogProfile } from './types';

export interface EnrichMeta {
  canonicalTitle?: string;
  poster?: string;
  year?: number;
  typeName?: string;
  actors?: string[];
  directors?: string[];
  genres?: string[];
}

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

/** 豆瓣移动端 API 取标题/海报/年份（电影失败自动尝试电视剧端点） */
export async function fetchDoubanMeta(doubanId: string): Promise<EnrichMeta | null> {
  for (const kind of ['movie', 'tv'] as const) {
    const data = await fetchJsonWithTimeout(
      `https://m.douban.com/rexxar/api/v2/${kind}/${encodeURIComponent(doubanId)}?for_mobile=1`,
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
    return {
      canonicalTitle: String(data.title),
      poster: data.pic?.large || data.pic?.normal || undefined,
      year: Number.isFinite(year) ? year : undefined,
      typeName: genres.length ? genres.join('/') : undefined,
      genres: genres.length ? genres : undefined,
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
  return {
    canonicalTitle: String(source.title || source.name || ''),
    poster: source.poster_path ? `https://image.tmdb.org/t/p/w500${source.poster_path}` : undefined,
    year: Number.isFinite(year) ? year : undefined,
    typeName: genres || undefined,
    genres: genreNames.length ? genreNames : undefined,
    actors: actors.length ? actors : undefined,
    directors: directors.length ? directors : undefined
  };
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

  // 优先级 1：豆瓣
  if (doubanId) {
    const meta = await fetchDoubanMeta(String(doubanId));
    if (meta && (await store.applyEnrichedMeta(clusterId, meta, 'douban', Date.now()))) {
      return { applied: 'douban' };
    }
  }
  // 优先级 2：TMDB
  if (tmdbId) {
    const cfg = await getConfig();
    const apiKey = cfg.SiteConfig?.TMDBApiKey || '';
    if (apiKey) {
      const meta = await fetchTmdbMeta(String(tmdbId), apiKey);
      if (meta && (await store.applyEnrichedMeta(clusterId, meta, 'tmdb', Date.now()))) {
        return { applied: 'tmdb' };
      }
    } else {
      return { applied: null, reason: 'TMDBApiKey 未配置' };
    }
  }
  // 优先级 3：均不可用 → 保留 CMS 数据
  return {
    applied: null,
    reason: doubanId || tmdbId ? '外部元数据获取失败' : '无外部 ID'
  };
}

/** 批量充实：处理缺少海报（或尚未取信豆瓣元数据）的档案 */
export async function enrichProfiles(opts: {
  limit?: number;
  onlyMissingPoster?: boolean;
}): Promise<{ scanned: number; douban: number; tmdb: number; failed: number }> {
  const store = getCatalogStore();
  if (!store) return { scanned: 0, douban: 0, tmdb: 0, failed: 0 };
  const list: CatalogProfile[] = await store.listProfilesNeedingMeta(
    opts.limit ?? 50,
    opts.onlyMissingPoster ?? true
  );
  const out = { scanned: list.length, douban: 0, tmdb: 0, failed: 0 };
  for (const p of list) {
    const r = await enrichCluster(p.cluster_id);
    if (r.applied === 'douban') out.douban++;
    else if (r.applied === 'tmdb') out.tmdb++;
    else out.failed++;
  }
  return out;
}
