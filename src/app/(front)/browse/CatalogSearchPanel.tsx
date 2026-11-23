 
'use client';

/**
 * 本地目录检索面板（/browse 的"影视资源"Tab，CATALOG_DECISIONS §16 D3/C1）
 * 基于本地目录索引 /api/catalog/search?mode=catalog，
 * 关键词已覆盖标题/演员/导演（人物写入 catalog_people 并被 q 检索），
 * 面板只提供分类/年份/地区/语言的点击筛选（数据来自 catalog_tags 等）。
 * 顶部关键词来自页面级搜索框（query prop）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import type { SearchResult } from '@/lib/types';

import VideoCard from '@/components/VideoCard';

/** 从 catalogHitsToSearchResults 透传的 catalog_meta 组装 VideoCard 的目录信息行 */
function catalogMetaOf(item: SearchResult) {
  const meta = (item as SearchResult & { catalog_meta?: Record<string, unknown> }).catalog_meta;
  if (!meta) return undefined;
  return {
    typeName: item.type_name ?? null,
    updatedAt: (meta.updatedAt as number | null) ?? null,
    doubanScore: (meta.doubanScore as number | null) ?? null,
    tmdbScore: (meta.tmdbScore as number | null) ?? null,
    // 集数与人物都取自 profiles（§33）
    episodeCount: (meta.episodeCount as number | null) ?? null,
    people: (meta.people as string | null) ?? null
  };
}

const KINDS: Array<{ value: string; label: string }> = [
  { value: '', label: '全部' },
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'anime', label: '动漫' },
  { value: 'short', label: '短剧' },
  { value: 'doc', label: '综艺/纪实' },
  { value: 'adult', label: '成人' }
];

interface SuggestItem {
  name: string;
  count: number;
}

/** 筛选项默认展示数量，超出部分折叠 */
const FACET_VISIBLE = 14;

interface FacetGroup {
  typeNames: SuggestItem[];
  years: SuggestItem[];
  regions: SuggestItem[];
  languages: SuggestItem[];
}

export default function CatalogSearchPanel({
  query,
  kind
}: {
  /** 页面级搜索框的标题关键词 */
  query: string;
  /** 品类（来自 URL ?kind=） */
  kind: string;
}) {
  // 点击筛选（§19）：分类/年份/地区/语言放在 URL 上，
  // 这样切换品类、翻页、刷新都不会丢掉已选条件。
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const year = sp.get('year') ?? '';
  const typeName = sp.get('type_name') ?? '';
  const region = sp.get('region') ?? '';
  const language = sp.get('language') ?? '';
  const [facets, setFacets] = useState<FacetGroup | null>(null);

  const setFacet = useCallback(
    (key: 'year' | 'type_name' | 'region' | 'language', value: string) => {
      const next = new URLSearchParams(sp.toString());
      if (value) next.set(key, value);
      else next.delete(key);
      router.replace(`${pathname}?${next.toString()}`);
    },
    [pathname, router, sp]
  );

  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // 自动翻页：哨兵元素进入视口即加载下一页（与 /adult 一致，不必再手点"加载更多"）
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // load/offset 的最新引用，供 IntersectionObserver 回调使用，
  // 避免把 load 放进依赖数组导致观察器反复重建
  const loadRef = useRef<(off: number, replace: boolean) => Promise<void>>(
    async () => {},
  );
  const offsetRef = useRef(0);

  // 筛选项折叠状态（按分组标题）
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  const pageSize = 24;

  const buildUrl = useCallback(
    (off: number) => {
      const params = new URLSearchParams();
      if (kind) params.set('kind', kind);
      if (query.trim()) params.set('q', query.trim());
      if (year) params.set('year', year);
      if (typeName) params.set('type_name', typeName);
      if (region) params.set('region', region);
      if (language) params.set('language', language);
      params.set('mode', 'catalog');
      params.set('limit', String(pageSize));
      params.set('offset', String(off));
      return `/api/catalog/search?${params.toString()}`;
    },
    [kind, query, year, typeName, region, language]
  );

  const load = useCallback(
    async (off: number, replace: boolean) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      try {
        const res = await fetch(buildUrl(off), { signal: ac.signal });
        const data = await res.json();
        const list: SearchResult[] = Array.isArray(data.results) ? data.results : [];
        setResults((prev) => (replace ? list : [...prev, ...list]));
        setHasMore(list.length >= pageSize);
        setOffset(off + list.length);
        offsetRef.current = off + list.length;
      } catch {
        /* 取消或网络错误 */
      } finally {
        setLoading(false);
      }
    },
    [buildUrl]
  );

  loadRef.current = load;

  // 条件变化时重新搜索
  useEffect(() => {
    const t = setTimeout(() => load(0, true), 350);
    return () => clearTimeout(t);
  }, [load]);

  // 自动加载下一页：哨兵进入视口即继续请求（§33）
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loading) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadRef.current(offsetRef.current, false);
        }
      },
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading]);

  // 筛选项（分类/年份/地区/语言）：只随品类与关键词刷新，不随已选筛选项变化
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (kind) params.set('kind', kind);
        if (query.trim()) params.set('q', query.trim());
        const res = await fetch(`/api/catalog/facets?${params.toString()}`);
        const data = await res.json();
        setFacets(data.facets ?? null);
      } catch {
        setFacets(null);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [kind, query]);

  // 按标题聚合成卡片组
  const grouped = useMemo(() => {
    const map = new Map<string, SearchResult[]>();
    for (const r of results) {
      const key = `${r.title}|${r.year || ''}`;
      const arr = map.get(key) ?? [];
      arr.push(r);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [results]);

  const activeChips: Array<{ label: string; onClear: () => void }> = [];
  if (year)
    activeChips.push({ label: `年份: ${year}`, onClear: () => setFacet('year', '') });
  if (typeName)
    activeChips.push({ label: `分类: ${typeName}`, onClear: () => setFacet('type_name', '') });
  if (region)
    activeChips.push({ label: `地区: ${region}`, onClear: () => setFacet('region', '') });
  if (language)
    activeChips.push({ label: `语言: ${language}`, onClear: () => setFacet('language', '') });

  // 点击筛选行（§19）：当前品类/关键词上下文下的分类、年份、地区、语言
  const facetRows: Array<{ title: string; items: SuggestItem[]; value: string; onPick: (v: string) => void }> = [];
  if (facets?.typeNames?.length)
    facetRows.push({ title: '分类', items: facets.typeNames, value: typeName, onPick: (v) => setFacet('type_name', v) });
  if (facets?.years?.length)
    facetRows.push({ title: '年份', items: facets.years, value: year, onPick: (v) => setFacet('year', v) });
  if (facets?.regions?.length)
    facetRows.push({ title: '地区', items: facets.regions, value: region, onPick: (v) => setFacet('region', v) });
  if (facets?.languages?.length)
    facetRows.push({ title: '语言', items: facets.languages, value: language, onPick: (v) => setFacet('language', v) });

  return (
    <div className="py-4">
      {/* 品类切换 */}
      <div className="flex flex-wrap gap-2 mb-4">
        {KINDS.map((k) => (
          <a
            key={k.value}
            href={(() => {
              // 切换品类时保留关键词与已选筛选条件（只替换 kind）
              const next = new URLSearchParams(sp.toString());
              if (k.value) next.set('kind', k.value);
              else next.delete('kind');
              next.set('type', 'catalog');
              return `/browse?${next.toString()}`;
            })()}
            className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
              kind === k.value
                ? 'bg-green-600 text-white'
                : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'
            }`}
          >
            {k.label}
          </a>
        ))}
      </div>

      {/* 点击筛选：当前上下文下的分类/年份/地区/语言（§19） */}
      {facetRows.length > 0 && (
        <div className="mb-4 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-900/40 p-3 space-y-2.5">
          {facetRows.map((row) => {
            const expanded = expandedRows.has(row.title);
            const shown = expanded ? row.items : row.items.slice(0, FACET_VISIBLE);
            return (
              <div key={row.title} className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-gray-500 dark:text-gray-400 shrink-0 w-10">
                  {row.title}
                </span>
                <button
                  onClick={() => row.onPick('')}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    row.value === ''
                      ? 'bg-green-600 text-white'
                      : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 dark:hover:bg-gray-700'
                  }`}
                >
                  全部
                </button>
                {shown.map((it) => (
                  <button
                    key={it.name}
                    onClick={() => row.onPick(it.name)}
                    title={`${it.count} 部`}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                      row.value === it.name
                        ? 'bg-green-600 text-white'
                        : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700 dark:hover:bg-gray-700'
                    }`}
                  >
                    {it.name}
                    <span
                      className={`text-[10px] tabular-nums ${
                        row.value === it.name ? 'text-white/70' : 'text-gray-400 dark:text-gray-500'
                      }`}
                    >
                      {it.count}
                    </span>
                  </button>
                ))}
                {row.items.length > FACET_VISIBLE && (
                  <button
                    onClick={() =>
                      setExpandedRows((prev) => {
                        const next = new Set(prev);
                        if (next.has(row.title)) next.delete(row.title);
                        else next.add(row.title);
                        return next;
                      })
                    }
                    className="px-2.5 py-1 rounded-full text-xs text-green-700 hover:bg-green-50 dark:text-green-400 dark:hover:bg-green-900/30 transition-colors"
                  >
                    {expanded ? '收起' : `展开其他 ${row.items.length - FACET_VISIBLE} 项`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 已选筛选条件 */}
      {activeChips.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {activeChips.map((c) => (
            <span
              key={c.label}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-green-100 text-green-800 text-xs dark:bg-green-900/40 dark:text-green-300"
            >
              {c.label}
              <button
                onClick={c.onClear}
                className="text-green-700 hover:text-green-900 dark:text-green-300"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {/* 结果：无条件时 browse 模式按热度展示全库 */}
      <div>
        <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-3">
            {grouped.map(([key, group]) => {
              const first = group[0];
              return (
                <div key={key}>
                  <VideoCard
                    id={first.id}
                    title={first.title}
                    poster={first.poster}
                    year={first.year}
                    episodes={0}
                    source={first.source}
                    source_name={undefined}
                    remarks={first.remarks || undefined}
                    douban_id={first.douban_id}
                    from="search"
                    catalogMeta={catalogMetaOf(first)}
                    type={
                      kind === 'movie'
                        ? 'movie'
                        : kind === 'tv' || kind === 'short' || kind === 'adult'
                          ? 'tv'
                          : 'movie'
                    }
                  />
                </div>
              );
            })}
          </div>
          {loading && (
            <div className="text-center text-gray-500 dark:text-gray-400 py-6">
              加载中…
            </div>
          )}
          {!loading && grouped.length === 0 && (
            <div className="text-center text-gray-500 dark:text-gray-400 py-12">
              没有找到匹配的结果
            </div>
          )}
          {/* 自动翻页：哨兵进入视口自动加载下一页；加载中显示提示（§33） */}
          {hasMore && (
            <>
              <div ref={sentinelRef} aria-hidden="true" className="h-px" />
              {loading && (
                <div className="text-center text-gray-400 dark:text-gray-500 py-4 text-sm">
                  加载更多…
                </div>
              )}
            </>
          )}
      </div>
    </div>
  );
}
