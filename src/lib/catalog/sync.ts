/* eslint-disable no-console */
/**
 * Tier B/C 全量同步引擎（CATALOG_DESIGN.md §5 Tier C，决策 3c 不设上限）
 * - 一次启动、后台长跑；游标持久化在 catalog_source_state，可断点续跑
 * - 只同步列表元数据（不逐条抓详情）；**源之间并发**（默认 4，见 §28），每个源内部仍是串行分页 + 页间限速；
 *   失败指数退避 2s→4s→8s，连续失败暂停该源
 * - 每轮全量完成后打 watermark，之后支持 h= 增量；成员衰减 stale/dead
 */

import type { ApiSite } from '@/lib/config';
import { API_CONFIG } from '@/lib/config';

import { CAT_KEYS,getCatalogCache } from './cache';
import { getCatalogStore } from './db';
import { kindFromTypeName } from './kinds';
import { splitPersonList } from './people';
import type { CatalogSourceState, IngestCandidate } from './types';

const PAGE_TIMEOUT_MS = 15000;
const DEFAULT_PAGE_DELAY_MS = 400;
/** 源之间默认并发数（可用 CATALOG_SYNC_CONCURRENCY 或启动接口 concurrency 覆盖） */
const DEFAULT_SOURCE_CONCURRENCY = 4;
const MAX_SOURCE_CONCURRENCY = 8;
const MAX_RETRY = 3;
/** 同一轮长跑里，源连续多少轮零进展（每页都失败）就跳过该源 */
const MAX_STALLED_ROUNDS = 2;
const STALE_AFTER_MS = 30 * 24 * 3600 * 1000; // 30 天未见 → stale
const DEAD_AFTER_MS = 90 * 24 * 3600 * 1000; // 90 天未见 → dead

interface ListMeta {
  page: number;
  pagecount: number;
  total: number;
}
interface ListItem {
  vodId: string;
  title: string;
  poster: string;
  year: string;
  typeName: string;
  remarks: string;
  doubanId?: number;
  doubanScore?: number;
  region?: string;
  language?: string;
  summary?: string;
  actors?: string[];
  directors?: string[];
}

/** 去掉 CMS 富文本里的 HTML 标签，用作简介 */
function stripHtml(v: unknown): string | undefined {
  const s = String(v ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
  return s || undefined;
}

export interface SyncOptions {
  /** 每页间隔（毫秒），默认 400 */
  pageDelayMs?: number;
  /**
   * 源之间并发数，默认 `min(4, 源数)`，上限 8（也可用 `CATALOG_SYNC_CONCURRENCY` 设置默认值）。
   * 每源本就有独立 KV 锁与独立游标，并发只是同时跑多个源；页内写入仍按页串行提交。
   */
  concurrency?: number;
  /** 只同步这些源 */
  sources?: string[];
  /** 全量同步结束后自动充实 tv/movie 档案的豆瓣/TMDB 元数据（任务 7），默认开启 */
  autoEnrich?: boolean;
  /**
   * 自动元数据阶段的档案上限，默认 0（不限，直到候选耗尽）。
   * 未命中的档案会进入冷却期，因此不限也不会反复空转；需要限流时传正数。
   */
  autoEnrichLimit?: number;
}

export interface SyncProgressEntry {
  sourceKey: string;
  status: 'idle' | 'running' | 'paused' | 'done' | 'error';
  typeId?: string | null;
  page?: number;
  pagecount?: number;
  ingested?: number;
  error?: string;
  updatedAt?: number;
}

interface RunController {
  stopRequested: boolean;
  running: boolean;
}

function controller(): RunController {
  const g = globalThis as unknown as { __CATALOG_SYNC__?: RunController };
  if (!g.__CATALOG_SYNC__) g.__CATALOG_SYNC__ = { stopRequested: false, running: false };
  return g.__CATALOG_SYNC__;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url: string): Promise<any> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), PAGE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: API_CONFIG.search.headers,
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    // undici 只报 “fetch failed”，真正原因（DNS/连接/超时）在 cause 里；
    // 补进消息，后台「错误」列才能区分是源不可达还是网络抖动。
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
    const detail = cause?.code || cause?.message;
    if (detail && detail !== (err as Error).message) {
      throw new Error(`${(err as Error).message}: ${detail}`);
    }
    throw err;
  } finally {
    clearTimeout(t);
  }
}

function parseList(data: any, fallbackPage: number): { items: ListItem[]; meta: ListMeta } {
  const arr = Array.isArray(data?.list) ? data.list : Array.isArray(data?.data) ? data.data : [];
  const items: ListItem[] = arr
    .map((r: any) => ({
      vodId: String(r.vod_id ?? r.id ?? ''),
      title: String(r.vod_name ?? r.title ?? ''),
      poster: String(r.vod_pic ?? r.pic ?? ''),
      year: String(r.vod_year ?? r.year ?? ''),
      typeName: String(r.type_name ?? ''),
      remarks: String(r.vod_remarks ?? r.remarks ?? ''),
      doubanId: Number(r.vod_douban_id ?? r.douban_id ?? 0) || undefined,
      doubanScore: Number(r.vod_douban_score ?? r.douban_score ?? 0) || undefined,
      region: String(r.vod_area ?? '').trim() || undefined,
      language: String(r.vod_lang ?? '').trim() || undefined,
      summary: stripHtml(r.vod_content ?? r.vod_blurb),
      actors: splitPersonList(r.vod_actor),
      directors: splitPersonList(r.vod_director)
    }))
    .filter((r: ListItem) => r.vodId && r.title);
  return {
    items,
    meta: {
      page: Number(data?.page ?? fallbackPage),
      pagecount: Number(data?.pagecount ?? data?.pageCount ?? 1),
      total: Number(data?.total ?? 0)
    }
  };
}

/**
 * 返回 type_name → 本地 kind 的解析函数：
 * 优先当前遍历分类（t.id）在源配置里显式映射的 kind，其次按分类名匹配映射，
 * 再退回源侧回传的 type_name 关键词兜底。
 */
function kindResolverFor(
  site: ApiSite,
  t: { id: string; name: string } | null
): (itemTypeName?: string) => string {
  const mapping = Array.isArray(site.categories) ? site.categories : [];
  const exact = t ? mapping.find((x) => x.id === t.id) : undefined;
  return (itemTypeName) => {
    if (exact?.kind) return exact.kind;
    const name = itemTypeName ?? t?.name;
    const byName = name ? mapping.find((x) => x.name === name) : undefined;
    if (byName?.kind) return byName.kind;
    return kindFromTypeName(name);
  };
}

function candidateFromItem(apiKey: string, it: ListItem): IngestCandidate {
  return {
    sourceKey: apiKey,
    vodId: it.vodId,
    title: it.title,
    year: it.year,
    typeName: it.typeName,
    remarks: it.remarks,
    poster: it.poster,
    doubanId: it.doubanId,
    doubanScore: it.doubanScore,
    region: it.region,
    language: it.language,
    summary: it.summary,
    actors: it.actors,
    directors: it.directors
  };
}

/**
 * 读取源的分类列表，用于按分类分片游标。
 * 标准苹果CMS 的分类树只在 `ac=list` 的 `class` 字段里；`ac=videolist` 顶层并没有 `ttype`
 * （实测现网 11 个源全部没有，旧代码因此一律走 `[null]` 不分类型路径）。
 * `ttype` 仅作为少数定制源的历史兼容回退保留（CATALOG_DECISIONS §27）。
 * 两者都拿不到时返回 [null]（不分类型整体遍历）。
 */
async function discoverTypes(site: ApiSite): Promise<Array<{ id: string; name: string } | null>> {
  const toTypes = (raw: unknown[]): Array<{ id: string; name: string }> =>
    raw
      .map((t: any) => ({
        id: String(t?.type_id ?? t?.id ?? ''),
        name: String(t?.type_name ?? t?.name ?? '').trim()
      }))
      .filter((t) => t.id && t.name);

  try {
    const data = await fetchJson(`${site.api}?ac=videolist`);
    const fromTtype = toTypes(Array.isArray(data?.ttype) ? data.ttype : []);
    if (fromTtype.length > 0) return fromTtype;
  } catch {
    /* videolist 失败：继续尝试 ac=list */
  }
  try {
    const listData = await fetchJson(`${site.api}?ac=list`);
    // class 树含顶级（type_pid=0）与子分类两级，两级都要作为游标遍历：
    // 只遍历顶级实测会漏掉过半影片（§27）
    const fromClass = toTypes(Array.isArray(listData?.class) ? listData.class : []);
    if (fromClass.length > 0) return fromClass;
  } catch {
    /* ac=list 不支持 → 不分类型 */
  }
  return [null];
}

/** 探测源是否支持 h= 增量参数（结果为 0/1，仅用于之后增量阶段） */
async function probeHourSupport(site: ApiSite): Promise<boolean> {
  try {
    const data = await fetchJson(`${site.api}?ac=videolist&h=24&pg=1`);
    const arr = Array.isArray(data?.list) ? data.list : Array.isArray(data?.data) ? data.data : [];
    return arr.length > 0;
  } catch {
    return false;
  }
}

async function setProgress(entry: SyncProgressEntry): Promise<void> {
  const cache = getCatalogCache();
  if (!cache) return;
  await cache.set(CAT_KEYS.syncProgress(entry.sourceKey), { ...entry, updatedAt: Date.now() }, 3600);
}

/**
 * 对单个源执行一轮：从游标处继续，遍历剩余 (类型, 页)。
 * @param maxPages 本轮最多处理的页数（后台长跑传较大值；cron 场景传小值）
 */
export async function syncSource(
  site: ApiSite,
  opts: SyncOptions & { maxPages?: number } = {}
): Promise<{ pages: number; ingested: number; done: boolean }> {
  const store = getCatalogStore();
  if (!store) return { pages: 0, ingested: 0, done: false };
  const cache = getCatalogCache();
  const maxPages = opts.maxPages ?? 5;
  const delay = opts.pageDelayMs ?? DEFAULT_PAGE_DELAY_MS;

  // 每源锁，防并发重复跑
  if (cache) {
    const ok = await cache.setNx(CAT_KEYS.syncLock(site.key), site.key, 600);
    if (!ok) return { pages: 0, ingested: 0, done: false };
  }

  const now = () => Date.now();
  let state: CatalogSourceState = (await store.getSourceState(site.key)) ?? {
    source_key: site.key,
    tier: 'full',
    cursor_page: 0,
    cursor_type: null,
    supports_h_param: null,
    watermark_ms: 0,
    profile_count: 0,
    member_count: 0,
    stale_count: 0,
    last_run_at: now(),
    last_status: 'running',
    last_error: null
  };
  state.last_run_at = now();
  state.last_status = 'running';
  await store.saveSourceState(state);

  const allTypes = await discoverTypes(site);
  // 按源配置的分类映射过滤：enabled=false 的分类不入库（CATALOG_DECISIONS §15）。
  // 未配置 categories 时全部入库（保持旧行为）；配置了映射但未列出的分类也不入库。
  const mapping = site.categories;
  const types =
    Array.isArray(mapping) && mapping.length > 0
      ? allTypes.filter((t) => {
          if (t === null) return true;
          const m = mapping.find((c) => c.id === t.id || c.name === t.name);
          return m ? m.enabled !== false : false;
        })
      : allTypes;
  // 游标定位：找到当前类型与续跑页
  // 不分类型遍历时游标存的是空串（见下方 cursor_type 回写），两者都视为匹配
  let typeIdx = types.findIndex(
    (t) =>
      t === null ? state.cursor_type === null || state.cursor_type === '' : t.id === state.cursor_type
  );
  let page = state.cursor_page + 1;
  if (typeIdx < 0) {
    // 存的游标不在本次的分类列表里：要么是旧版「不分类型」留下的 cursor_type='' ，
    // 要么是分类映射/源分类树发生变化。两种情况续跑页都不可信，从第一个分类的第 1 页重来
    // （已入库的成员走 L2 命中，重跑成本低，决策 §27）
    typeIdx = 0;
    page = 1;
  }
  let pagesRun = 0;
  let ingested = 0;
  let consecutiveErrors = 0;

  outer: for (; typeIdx < types.length; typeIdx++) {
    const t = types[typeIdx];
    // 类型名回写游标
    state.cursor_type = t === null ? '' : t.id;
    state.cursor_page = page - 1;
    for (; page <= 100000; page++) {
      if (controller().stopRequested || pagesRun >= maxPages) break outer;
      let data: any;
      try {
        const url =
          `${site.api}?ac=videolist` +
          (t ? `&t=${encodeURIComponent(t.id)}` : '') +
          `&pg=${page}`;
        data = await fetchJson(url);
        // 成功后清掉旧错误：否则后台会一直显示早已恢复的历史错误（游标早已越过该页）。
        // 每轮最多触发一次写库（清空后 last_error 即为 null）。
        if (state.last_error !== null) {
          state.last_error = null;
          await store.saveSourceState(state);
        }
        consecutiveErrors = 0;
      } catch (err) {
        consecutiveErrors++;
        const msg = (err as Error)?.message ?? String(err);
        state.last_error = `pg=${page}: ${msg}`;
        await store.saveSourceState(state);
        await setProgress({
          sourceKey: site.key,
          status: 'error',
          typeId: t?.id ?? null,
          page,
          error: msg
        });
        if (consecutiveErrors >= MAX_RETRY) {
          state.last_status = 'paused';
          await store.saveSourceState(state);
          break outer;
        }
        const backoff = Math.min(2000 * Math.pow(2, consecutiveErrors - 1), 30000);
        await sleep(backoff);
        page--; // 重试同一页
        continue;
      }

      const { items, meta } = parseList(data, page);
      const kindFor = kindResolverFor(site, t);
      // 整页写入包进一个事务：逐条 autocommit 时每条都要单独 fsync，
      // 按页提交把写放大降到 1/N（决策 §27）
      const ingestOne = async (it: ListItem) => {
        // 无 ttype 分类树（t=null）但配置了分类映射时：条目按自身 type_name 匹配映射，
        // 未映射/未勾选的分类不入库（决策 §16 D1）。
        if (t === null && Array.isArray(mapping) && mapping.length > 0) {
          const m = mapping.find(
            (c) => (c.name && c.name === it.typeName) || (c.id && c.id === it.typeName)
          );
          if (!m || m.enabled === false) return;
        }
        const c = candidateFromItem(site.key, it);
        const k = kindFor(it.typeName);
        if (k) c.kind = k;
        const res = await store.ingest(c);
        if (res.clusterId) ingested++;
      };
      if (typeof store.runInTransaction === 'function') {
        await store.runInTransaction(async () => {
          for (const it of items) {
            try {
              await ingestOne(it);
            } catch {
              /* 单条失败不中断 */
            }
          }
        });
      } else {
        for (const it of items) {
          try {
            await ingestOne(it);
          } catch {
            /* 单条失败不中断 */
          }
        }
      }
      pagesRun++;

      // 无 pagecount 的源：空页即终止该类型（有 pagecount 则以其为准）
      const hasPagecount = Number.isFinite(meta.pagecount) && meta.pagecount >= 1;
      state.cursor_page = page;
      state.member_count += items.length;
      await store.saveSourceState(state);
      await setProgress({
        sourceKey: site.key,
        status: 'running',
        typeId: t?.id ?? null,
        page,
        pagecount: hasPagecount ? meta.pagecount : undefined,
        ingested
      });

      if (items.length === 0) break;
      if (hasPagecount && page >= meta.pagecount) break;
      await sleep(delay);
    }
    page = 1; // 下一个类型从头开始
  }

  const done = typeIdx >= types.length;
  if (done) {
    // 全量完成：打水位、探增量、衰减
    state.watermark_ms = now();
    state.cursor_page = 0;
    state.cursor_type = null;
    state.last_status = 'done';
    state.last_error = null;
    state.supports_h_param = (await probeHourSupport(site)) ? 1 : 0;
  } else {
    state.last_status = controller().stopRequested ? 'paused' : 'running';
  }
  await store.saveSourceState(state);
  await setProgress({
    sourceKey: site.key,
    status: done ? 'done' : 'running',
    ingested
  });
  if (cache) await cache.release(CAT_KEYS.syncLock(site.key), site.key);
  if (done) await decaySourceMembers(site.key);
  return { pages: pagesRun, ingested, done };
}

/** 成员衰减：长期未见 → stale → dead（并回收 profile 计数） */
async function decaySourceMembers(sourceKey: string): Promise<void> {
  const store = getCatalogStore();
  if (!store) return;
  try {
    await store.decayMembers(sourceKey, Date.now(), STALE_AFTER_MS, DEAD_AFTER_MS);
  } catch (err) {
    console.error('[catalog] decay failed:', (err as Error)?.message ?? err);
  }
}

/** 一轮（一个批次）每个源最多处理的页数 */
const PAGES_PER_ROUND = 20;

/** 解析源间并发数：显式参数 > CATALOG_SYNC_CONCURRENCY > 默认值；不超过源数与上限 */
function resolveSourceConcurrency(requested: number | undefined, targetCount: number): number {
  const env = Number.parseInt(process.env.CATALOG_SYNC_CONCURRENCY ?? '', 10);
  const n =
    Number.isFinite(Number(requested)) && Number(requested) > 0
      ? Number(requested)
      : Number.isFinite(env) && env > 0
        ? env
        : DEFAULT_SOURCE_CONCURRENCY;
  return Math.max(1, Math.min(MAX_SOURCE_CONCURRENCY, targetCount, Math.trunc(n)));
}

/**
 * 后台长跑：多个源并发执行，直到全部 done 或请求停止。
 * 每个源一条独立的作业队列（每批 PAGES_PER_ROUND 页），完成一批立即重新排队继续跑，
 * 因此慢源不会再阻塞其它源（旧实现是严格串行轮转，一个不可达源会让全部源等它重试退避）。
 * 并发上限限制「同时在跑的源数」；每源自身仍是串行分页 + 页间限速。
 */
export async function startFullSync(sites: ApiSite[], opts: SyncOptions = {}): Promise<boolean> {
  const c = controller();
  if (c.running) return false;
  c.running = true;
  c.stopRequested = false;

  const run = async () => {
    try {
      const targets = sites.filter((s) => !opts.sources?.length || opts.sources.includes(s.key));
      const siteByKey = new Map(targets.map((s) => [s.key, s]));
      // 连续多轮毫无进展（如源不可达、每页都超时）→ 本次长跑跳过该源，避免循环永不终止。
      // 其游标保持 paused，下次再触发同步时会从原位续跑。
      const failedRounds = new Map<string, number>();
      const stalled = new Set<string>();
      const concurrency = resolveSourceConcurrency(opts.concurrency, targets.length);
      console.log(`[catalog] 全量同步开始：${targets.length} 个源，并发 ${concurrency}`);

      // 队列里放的是「待跑的源」，跑完一批未完成就重新排队
      const queue = targets.map((s) => s.key);
      const running = new Set<Promise<void>>();
      const runJob = async (key: string): Promise<void> => {
        const site = siteByKey.get(key);
        if (!site || stalled.has(key) || c.stopRequested) return;
        let r = { pages: 0, ingested: 0, done: false };
        try {
          r = await syncSource(site, { ...opts, maxPages: PAGES_PER_ROUND });
        } catch (err) {
          console.error(`[catalog] 源 ${key} 本轮异常:`, (err as Error)?.message ?? err);
        }
        if (r.done) return;
        if (r.pages === 0) {
          const fails = (failedRounds.get(key) ?? 0) + 1;
          failedRounds.set(key, fails);
          if (fails >= MAX_STALLED_ROUNDS) {
            stalled.add(key);
            console.warn(
              `[catalog] 源 ${key} 连续 ${fails} 轮零进展（不可达？），本次长跑跳过；下次启动同步时续跑`
            );
            return;
          }
        } else {
          failedRounds.set(key, 0);
        }
        queue.push(key);
      };

      while (!c.stopRequested) {
        while (running.size < concurrency && queue.length > 0) {
          const key = queue.shift()!;
          // p 在 finally 里引用：先声明再赋值，保证任务结束时能把自己从 running 移除
          let p: Promise<void>;
          p = runJob(key).finally(() => {
            running.delete(p);
          });
          running.add(p);
        }
        if (running.size === 0) break; // 队列与在途任务都空 → 全部 done 或已跳过
        await Promise.race(running);
      }
      // 优雅停止：等在途的批次跑完（每页都会检查 stopRequested，不会长时间挂住）
      await Promise.allSettled(running);
      // 任务 7：全量同步结束后，自动为 tv/movie 档案同步豆瓣/TMDB 元数据（其它品类跳过）。
      // 分批小步执行，失败不影响同步结果本身。
      if (!c.stopRequested && opts.autoEnrich !== false) {
        try {
          const stats = await runMetaPass({
            limit: opts.autoEnrichLimit ?? DEFAULT_AUTO_ENRICH_LIMIT,
            shouldStop: () => c.stopRequested
          });
          console.log(
            `[catalog] 元数据阶段完成：豆瓣匹配 ${stats.doubanMatch.matched}/${stats.doubanMatch.scanned}，` +
              `TMDB 匹配 ${stats.tmdbMatch.matched}/${stats.tmdbMatch.scanned}，` +
              `充实 豆瓣 ${stats.enrich.douban} / TMDB ${stats.enrich.tmdb} / 失败 ${stats.enrich.failed}`
          );
        } catch (err) {
          console.warn('[catalog] 自动元数据充实失败:', (err as Error)?.message ?? err);
        }
      }
    } catch (err) {
      console.error('[catalog] full sync crashed:', (err as Error)?.message ?? err);
    } finally {
      c.running = false;
    }
  };
  void run();
  return true;
}

export function stopFullSync(): void {
  controller().stopRequested = true;
}

/* ---------------- 元数据阶段（豆瓣/TMDB 匹配 + 充实，CATALOG_DECISIONS §23） ---------------- */

/** 自动元数据阶段的档案上限：0 表示不限，直到没有候选为止 */
export const DEFAULT_AUTO_ENRICH_LIMIT = 0;

export interface MetaPassStats {
  doubanMatch: { scanned: number; matched: number; enriched: number; noMatch: number; failed: number; skipped: number };
  tmdbMatch: { scanned: number; matched: number; noMatch: number; failed: number; skipped: number };
  enrich: { scanned: number; douban: number; tmdb: number; failed: number; skipped: number };
  stopped: boolean;
}

const emptyDoubanMatch = () => ({ scanned: 0, matched: 0, enriched: 0, noMatch: 0, failed: 0, skipped: 0 });
const emptyTmdbMatch = () => ({ scanned: 0, matched: 0, noMatch: 0, failed: 0, skipped: 0 });
const emptyEnrich = () => ({ scanned: 0, douban: 0, tmdb: 0, failed: 0, skipped: 0 });

/**
 * 元数据阶段：为缺 douban ID 的 tv/movie 档案做豆瓣搜索匹配 → 补 TMDB ID 匹配 →
 * 按 豆瓣 > TMDB > CMS 优先级批量充实（含评分，写入 catalog_external_ids）。
 * 三个阶段都是"可续跑"的：未命中的档案会被打上尝试时间，下轮跳过，
 * 因此反复调用能持续推进，直到候选耗尽（limit=0 表示不限）。
 */
export async function runMetaPass(
  opts: {
    limit?: number;
    shouldStop?: () => boolean;
    /** 每批结束后回调最新统计，供后台任务面板显示实时进度 */
    onProgress?: (stats: MetaPassStats) => void;
  } = {}
): Promise<MetaPassStats> {
  const { matchProfilesMissingDouban } = await import('./douban-match');
  const { matchProfilesMissingTmdb } = await import('./tmdb-match');
  const { enrichProfiles } = await import('./enrich');
  const stop = opts.shouldStop ?? (() => false);
  // limit <= 0 → 不限，跑到没有候选为止
  const budget = opts.limit ?? DEFAULT_AUTO_ENRICH_LIMIT;
  const stats: MetaPassStats = {
    doubanMatch: emptyDoubanMatch(),
    tmdbMatch: emptyTmdbMatch(),
    enrich: emptyEnrich(),
    stopped: false
  };

  const phases: Array<{
    budget: number;
    step: (n: number) => Promise<number>;
  }> = [
    {
      budget: budget,
      step: async (n) => {
        const m = await matchProfilesMissingDouban({ limit: Math.min(20, n) });
        Object.assign(stats.doubanMatch, {
          scanned: stats.doubanMatch.scanned + m.scanned,
          matched: stats.doubanMatch.matched + m.matched,
          enriched: stats.doubanMatch.enriched + m.enriched,
          noMatch: stats.doubanMatch.noMatch + m.noMatch,
          failed: stats.doubanMatch.failed + m.failed,
          skipped: stats.doubanMatch.skipped + m.skipped
        });
        return m.scanned;
      }
    },
    {
      budget: budget,
      step: async (n) => {
        const m = await matchProfilesMissingTmdb({ limit: Math.min(20, n) });
        Object.assign(stats.tmdbMatch, {
          scanned: stats.tmdbMatch.scanned + m.scanned,
          matched: stats.tmdbMatch.matched + m.matched,
          noMatch: stats.tmdbMatch.noMatch + m.noMatch,
          failed: stats.tmdbMatch.failed + m.failed,
          skipped: stats.tmdbMatch.skipped + m.skipped
        });
        return m.scanned;
      }
    },
    {
      budget: budget,
      step: async (n) => {
        const r = await enrichProfiles({
          limit: Math.min(50, n),
          onlyMissingPoster: false
        });
        Object.assign(stats.enrich, {
          scanned: stats.enrich.scanned + r.scanned,
          douban: stats.enrich.douban + r.douban,
          tmdb: stats.enrich.tmdb + r.tmdb,
          failed: stats.enrich.failed + r.failed,
          skipped: stats.enrich.skipped + r.skipped
        });
        return r.scanned;
      }
    }
  ];

  for (const phase of phases) {
    let remaining = Math.max(0, phase.budget);
    while (!stop() && (remaining > 0 || phase.budget <= 0)) {
      const step = phase.budget > 0 ? Math.min(200, remaining) : 200;
      const scanned = await phase.step(step);
      opts.onProgress?.(stats);
      if (scanned === 0) break;
      remaining -= scanned;
    }
    if (stop()) {
      stats.stopped = true;
      break;
    }
  }
  return stats;
}

/* ---------------- 后台元数据任务（可反复启动，断点续跑） ---------------- */

interface MetaController {
  running: boolean;
  stopRequested: boolean;
  startedAt?: number;
  lastStats?: MetaPassStats;
  error?: string;
}

function metaController(): MetaController {
  const g = globalThis as unknown as { __CATALOG_META__?: MetaController };
  if (!g.__CATALOG_META__) g.__CATALOG_META__ = { running: false, stopRequested: false };
  return g.__CATALOG_META__;
}

export function isMetaTaskRunning(): boolean {
  return metaController().running;
}

export function getMetaTaskStatus(): Omit<MetaController, 'lastStats'> & {
  stats?: MetaPassStats;
} {
  const m = metaController();
  const { lastStats, ...rest } = m;
  return { ...rest, stats: lastStats };
}

export function stopMetaTask(): void {
  metaController().stopRequested = true;
}

/**
 * 启动后台元数据任务（豆瓣匹配 → TMDB 匹配 → 充实）。
 * 与全量同步独立，可单独反复调用；候选耗尽或调用 stopMetaTask 时结束。
 */
export function startMetaTask(opts: { limit?: number } = {}): boolean {
  const m = metaController();
  if (m.running) return false;
  m.running = true;
  m.stopRequested = false;
  m.startedAt = Date.now();
  m.error = undefined;
  void (async () => {
    try {
      m.lastStats = await runMetaPass({
        limit: opts.limit ?? DEFAULT_AUTO_ENRICH_LIMIT,
        shouldStop: () => m.stopRequested,
        // 长跑期间后台面板要能看到进度，不能等整轮结束才更新
        onProgress: (stats) => {
          m.lastStats = { ...stats };
        }
      });
    } catch (err) {
      m.error = (err as Error)?.message ?? String(err);
      console.error('[catalog] 元数据任务失败:', m.error);
    } finally {
      m.running = false;
    }
  })();
  return true;
}

/* ---------------- 增量同步（§21，苹果 CMS 的 h= 参数） ---------------- */

export interface IncrementalResult {
  sourceKey: string;
  /** 该源是否执行了增量（未做全量 / 不支持 h= 时跳过） */
  ran: boolean;
  pages: number;
  ingested: number;
  reason?: string;
}

/**
 * 按量增量更新：对已完成全量（last_status='done'）的源，用苹果 CMS 的
 * `h=<小时>` 参数只取最近变更的条目（苹果 CMS 还支持 t=<时间戳>，实测支持率低于 h=，
 * 故统一用 h=，小时数由水位推算并封顶）。未做过全量的源跳过，等全量长跑覆盖。
 * 增量不推进全量游标，只更新水位与计数。
 */
export async function incrementalSyncSource(
  site: ApiSite,
  opts: { hours?: number; maxPages?: number } = {}
): Promise<IncrementalResult> {
  const store = getCatalogStore();
  if (!store) return { sourceKey: site.key, ran: false, pages: 0, ingested: 0, reason: 'catalog disabled' };
  const cache = getCatalogCache();
  if (cache) {
    const ok = await cache.setNx(CAT_KEYS.syncLock(site.key), site.key, 600);
    if (!ok) return { sourceKey: site.key, ran: false, pages: 0, ingested: 0, reason: 'locked' };
  }

  try {
    const state: CatalogSourceState | null = await store.getSourceState(site.key);
    if (!state || state.last_status !== 'done') {
      return { sourceKey: site.key, ran: false, pages: 0, ingested: 0, reason: '尚未完成全量同步' };
    }

    // 小时窗口：水位至今的间隔（至少 1 小时，最多 24 小时，避免一次拉太多）
    const since = state.watermark_ms || state.last_run_at || 0;
    const hoursSpan = since ? Math.ceil((Date.now() - since) / 3600000) : 0;
    const hours = Math.min(24, Math.max(1, opts.hours ?? hoursSpan ?? 24));

    let supported = state.supports_h_param === 1;
    if (state.supports_h_param === null) {
      supported = await probeHourSupport(site);
      state.supports_h_param = supported ? 1 : 0;
      await store.saveSourceState(state);
    }
    if (!supported) {
      return { sourceKey: site.key, ran: false, pages: 0, ingested: 0, reason: '源不支持 h= 增量参数' };
    }

    const mapping = site.categories;
    const maxPages = opts.maxPages ?? 20;
    let pages = 0;
    let ingested = 0;
    let pagecount = 1;
    for (let page = 1; page <= Math.min(maxPages, Math.max(1, pagecount)); page++) {
      let data: any;
      try {
        data = await fetchJson(`${site.api}?ac=videolist&h=${hours}&pg=${page}`);
      } catch (err) {
        state.last_error = `incremental pg=${page}: ${(err as Error)?.message ?? err}`;
        await store.saveSourceState(state);
        break;
      }
      const parsed = parseList(data, page);
      pagecount = Number.isFinite(parsed.meta.pagecount) ? parsed.meta.pagecount : 1;
      const kindFor = kindResolverFor(site, null);
      const ingestOne = async (it: ListItem) => {
        if (Array.isArray(mapping) && mapping.length > 0) {
          const m = mapping.find(
            (c) => (c.name && c.name === it.typeName) || (c.id && c.id === it.typeName)
          );
          if (!m || m.enabled === false) return;
        }
        const c = candidateFromItem(site.key, it);
        const k = kindFor(it.typeName);
        if (k) c.kind = k;
        const res = await store.ingest(c);
        if (res.clusterId) ingested++;
      };
      const ingestBatch = async () => {
        for (const it of parsed.items) {
          try {
            await ingestOne(it);
          } catch {
            /* 单条失败不中断 */
          }
        }
      };
      // 与全量同步一致：整页写入包进一个事务（§27）
      if (typeof store.runInTransaction === 'function') await store.runInTransaction(ingestBatch);
      else await ingestBatch();
      pages++;
      if (parsed.items.length === 0) break;
      await sleep(DEFAULT_PAGE_DELAY_MS);
    }

    state.watermark_ms = Date.now();
    state.last_run_at = Date.now();
    state.last_error = null;
    await store.saveSourceState(state);
    await setProgress({ sourceKey: site.key, status: 'done', ingested });
    return { sourceKey: site.key, ran: true, pages, ingested };
  } finally {
    if (cache) await cache.release(CAT_KEYS.syncLock(site.key), site.key);
  }
}

/** 定时增量：对所有已完成全量的源跑一轮 h= 增量（供 /api/cron 调用），源之间并发 */
export async function runIncrementalSync(
  sites: ApiSite[],
  opts: { maxHours?: number; maxPagesPerSource?: number; concurrency?: number } = {}
): Promise<{ sources: IncrementalResult[]; ingested: number }> {
  const targets = sites.filter((s) => s && typeof s.api === 'string' && s.api);
  const concurrency = resolveSourceConcurrency(opts.concurrency, targets.length);
  const out = new Array<IncrementalResult>(targets.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= targets.length) return;
      const site = targets[i];
      try {
        out[i] = await incrementalSyncSource(site, {
          hours: opts.maxHours,
          maxPages: opts.maxPagesPerSource
        });
      } catch (err) {
        out[i] = {
          sourceKey: site.key,
          ran: false,
          pages: 0,
          ingested: 0,
          reason: (err as Error)?.message ?? String(err)
        };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, () => worker())
  );
  return { sources: out, ingested: out.reduce((s, r) => s + r.ingested, 0) };
}

export function isSyncRunning(): boolean {
  return controller().running;
}

export async function getSyncProgress(sourceKeys: string[]): Promise<SyncProgressEntry[]> {
  const cache = getCatalogCache();
  if (!cache) return [];
  const out: SyncProgressEntry[] = [];
  for (const k of sourceKeys) {
    const p = await cache.get<SyncProgressEntry>(CAT_KEYS.syncProgress(k));
    if (p) out.push(p);
  }
  return out;
}
