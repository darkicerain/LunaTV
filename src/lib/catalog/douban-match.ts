/* eslint-disable no-console */
/**
 * 豆瓣搜索相似度匹配（CATALOG_DESIGN.md §4.6 补充，见 CATALOG_DECISIONS.md §13）
 * 对没有 douban 外部 ID 的档案，调用豆瓣联想搜索接口 j/subject_suggest 按标题检索候选，
 * 用与判重一致的归一化（normalize.ts）做相似度/年份/季标记校验，
 * 达标后写入 catalog_external_ids（source_key=NULL 表示来自搜索匹配）并升级主外部 ID，
 * 随后走 enrichCluster 的豆瓣元数据充实流程。
 */

import https from 'node:https';

import { getCatalogStore } from './db';
import { enrichCluster } from './enrich';
import { normalizeTitle } from './normalize';
import type { CatalogProfile } from './types';

/**
 * 匹配阈值：权重体系与 sqlite.scoreCandidate 对齐
 * （normTitle 全等 0.55 + 季标记一致 0.15 + 年份一致 0.2 = 0.90 为满分）
 */
const DOUBAN_MATCH_SCORE = 0.85;

interface DoubanSuggestItem {
  id?: string;
  title?: string;
  sub_title?: string;
  year?: string;
  type?: string;
}

export interface DoubanCandidate {
  id: string;
  title: string;
  year: number;
  /** suggest 接口的 type：movie/tv，用于与档案 kind 校验 */
  type?: string;
}

/**
 * 豆瓣联想搜索接口按关键词返回候选（带 subject id/标题/年份）。
 * 相比 j/search_subjects 的 tag 参数，该接口对关键词检索有效（tag 仅作分类标签）。
 * 注意：实测 undici fetch 会被豆瓣反爬识别（200 但返回空数组），
 * node:https / curl 则正常，因此这里用 node:https 直连。
 */
function httpsGetJson<T>(url: string, timeoutMs = 10000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        // 实测：附完整浏览器请求头会被豆瓣反爬（200 但空数组），仅 UA+Referer 可正常返回
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Referer': 'https://movie.douban.com/'
        },
        timeout: timeoutMs
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if ((res.statusCode ?? 0) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(data) as T);
          } catch {
            reject(new Error(`invalid json (status ${res.statusCode}): ${data.slice(0, 120)}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

export async function searchDoubanSubjects(keyword: string): Promise<DoubanCandidate[]> {
  if (!keyword) return [];
  try {
    const data = await httpsGetJson<DoubanSuggestItem[]>(
      `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(keyword)}`
    );
    const items = Array.isArray(data) ? data : [];
    return items
      .filter((s) => s.id && s.title)
      .map((s) => {
        const year = Number.parseInt(String(s.year ?? ''), 10);
        return {
          id: String(s.id),
          // 优先 sub_title（如 "庆余年 第一季"），保留季标记供归一化抽取
          title: String(s.sub_title || s.title),
          year: Number.isFinite(year) ? year : 0,
          type: s.type ? String(s.type) : undefined
        };
      });
  } catch (e) {
    console.warn('[douban-match] suggest failed:', e instanceof Error ? e.message : e);
    return [];
  }
}

/**
 * 相似度打分（权重与 sqlite.scoreCandidate 保持同一体系）：
 * - normTitle 必须全等，否则 0 分
 * - 季标记一致加分、双方都有且不同直接 0 分
 * - 年份精确 +0.2 / 相差 1 +0.1 / 一方缺失 +0.1
 */
export function scoreDoubanCandidate(
  profile: CatalogProfile,
  candidate: DoubanCandidate
): number {
  const candNorm = normalizeTitle(candidate.title, candidate.year || undefined);
  if (!candNorm.ok) return 0;

  const profileNormTitle =
    profile.norm_title || normalizeTitle(profile.canonical_title, profile.year || undefined).normTitle;
  if (profileNormTitle !== candNorm.normTitle) return 0;
  let score = 0.55;

  const pSeason = profile.season_token || '';
  if (pSeason === candNorm.seasonToken) {
    score += 0.15;
  } else if (pSeason && candNorm.seasonToken) {
    return 0; // 季标记冲突
  }

  const candYear = candNorm.year || candidate.year || 0;
  if (candYear && profile.year) {
    const diff = Math.abs(candYear - profile.year);
    if (diff === 0) score += 0.2;
    else if (diff === 1) score += 0.1;
    else return 0; // 双方都有年份且相差超过 1 年，判为不同作品
  } else {
    score += 0.1; // 年份缺失只给少量分
  }

  // 品类校验（CATALOG_DECISIONS §17）：suggest 接口回传的 type 与档案 kind 一致加分，
  // 明确不一致（电影↔剧集）轻微减分，避免同名不同载体误匹配
  const candKind = candidate.type === 'movie' ? 'movie' : candidate.type === 'tv' ? 'tv' : '';
  const profileKind = profile.kind === 'movie' || profile.kind === 'tv' ? profile.kind : '';
  if (candKind && profileKind) {
    if (candKind === profileKind) score += 0.05;
    else score -= 0.05;
  }

  return Math.min(Math.max(score, 0), 1);
}

/** 对单个档案执行豆瓣搜索匹配。返回命中的豆瓣 ID；未达阈值返回 null */
export async function matchDoubanIdForProfile(
  profile: CatalogProfile
): Promise<{ doubanId: string; score: number } | null> {
  const store = getCatalogStore();
  if (!store) return null;

  // 已有 douban ID 直接返回现有值（幂等）
  const existing = await store.listExtIds(profile.cluster_id);
  const had = existing.find((e) => e.id_type === 'douban');
  if (had) return { doubanId: had.id_value, score: 1 };

  // 关键词：优先原标题，无果再尝试归一标题（去季标记/噪声后的形态）
  const keywords = [profile.canonical_title, profile.norm_title].filter(
    (k, i, arr) => k && arr.indexOf(k) === i
  );

  for (const keyword of keywords) {
    const candidates = await searchDoubanSubjects(keyword);
    let best: { id: string; score: number } | null = null;
    for (const c of candidates) {
      // 该豆瓣 ID 若已被其它档案占用（多源数据常见），跳过，避免抢占造成误并
      const taken = await store.getExtId('douban', c.id);
      if (taken && taken.cluster_id !== profile.cluster_id) continue;
      const s = scoreDoubanCandidate(profile, c);
      if (!best || s > best.score) best = { id: c.id, score: s };
    }
    if (best && best.score >= DOUBAN_MATCH_SCORE) {
      const ts = Date.now();
      await store.addExtId({
        id_type: 'douban',
        id_value: best.id,
        cluster_id: profile.cluster_id,
        source_key: null, // NULL=搜索匹配而非源数据自带（见 CATALOG_DECISIONS M8）
        created_at: ts
      });
      await store.promotePrimaryExt(profile.cluster_id, 'douban', best.id);
      return { doubanId: best.id, score: best.score };
    }
  }
  return null;
}

/**
 * 批量：为没有 douban ID 的档案做豆瓣搜索匹配，命中后立即充实元数据。
 * 豆瓣接口有限流（fetchDoubanData 内置），limit 不宜过大。
 */
export async function matchProfilesMissingDouban(opts: {
  limit?: number;
  kinds?: string[];
}): Promise<{
  scanned: number;
  matched: number;
  enriched: number;
  noMatch: number;
  failed: number;
  skipped: number;
}> {
  const store = getCatalogStore();
  if (!store) {
    return { scanned: 0, matched: 0, enriched: 0, noMatch: 0, failed: 0, skipped: 0 };
  }
  const kinds = opts.kinds ?? ['tv', 'movie'];
  // 品类过滤必须在 SQL 层做：否则候选被 short/adult 档案挤占，tv/movie 永远排不到队首（§23）
  const list = await store.listProfilesWithoutExtId(
    'douban',
    opts.limit ?? 20,
    kinds,
    true
  );
  const out = { scanned: list.length, matched: 0, enriched: 0, noMatch: 0, failed: 0, skipped: 0 };
  const tried: string[] = [];
  for (const p of list) {
    try {
      // 任务 7：只针对 tv/movie 做豆瓣匹配与同步，其它品类跳过
      if (!kinds.includes(p.kind)) {
        out.skipped++;
        continue;
      }
      tried.push(p.cluster_id);
      // 简易限流：豆瓣接口不宜高频
      await new Promise((r) => setTimeout(r, 500));
      const m = await matchDoubanIdForProfile(p);
      if (!m) {
        out.noMatch++;
        continue;
      }
      out.matched++;
      const r = await enrichCluster(p.cluster_id);
      if (r.applied === 'douban') out.enriched++;
      else out.failed++;
    } catch (e) {
      console.warn('[douban-match] 档案处理失败', p.cluster_id, e);
      out.failed++;
    }
  }
  // 未命中的档案记录尝试时间，下轮长跑跳过，让扫描能持续推进
  try {
    await store.markAttempt(tried, 'match', Date.now());
  } catch (err) {
    console.warn('[douban-match] 记录匹配尝试失败', (err as Error)?.message ?? err);
  }
  return out;
}
