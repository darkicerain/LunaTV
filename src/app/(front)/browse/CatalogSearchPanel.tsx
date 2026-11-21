 
'use client';

/**
 * 本地目录检索面板（/browse 的"影视资源"Tab，CATALOG_DECISIONS §16 D3/C1）
 * 基于本地目录索引 /api/catalog/search?mode=catalog，
 * 关键词已覆盖标题/演员/导演（人物写入 catalog_people 并被 q 检索），
 * 面板只提供标签输入与分类/年份/地区/语言的点击筛选（数据来自 catalog_tags 等）。
 * 顶部关键词来自页面级搜索框（query prop）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
    tmdbScore: (meta.tmdbScore as number | null) ?? null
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
  const [tag, setTag] = useState('');
  const [year, setYear] = useState('');
  // 点击筛选（§19）：分类/年份/地区/语言
  const [typeName, setTypeName] = useState('');
  const [region, setRegion] = useState('');
  const [language, setLanguage] = useState('');
  const [facets, setFacets] = useState<FacetGroup | null>(null);

  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 补全下拉
  const [suggestType, setSuggestType] = useState<'tag' | null>(null);
  const [suggestText, setSuggestText] = useState('');
  const [suggests, setSuggests] = useState<SuggestItem[]>([]);
  // 筛选项折叠状态（按分组标题）
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());

  const pageSize = 24;

  const buildUrl = useCallback(
    (off: number) => {
      const sp = new URLSearchParams();
      if (kind) sp.set('kind', kind);
      if (query.trim()) sp.set('q', query.trim());
      if (tag) sp.set('tag', tag);
      if (year) sp.set('year', year);
      if (typeName) sp.set('type_name', typeName);
      if (region) sp.set('region', region);
      if (language) sp.set('language', language);
      sp.set('mode', 'catalog');
      sp.set('limit', String(pageSize));
      sp.set('offset', String(off));
      return `/api/catalog/search?${sp.toString()}`;
    },
    [kind, query, tag, year, typeName, region, language]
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
      } catch {
        /* 取消或网络错误 */
      } finally {
        setLoading(false);
      }
    },
    [buildUrl]
  );

  // 条件变化时重新搜索
  useEffect(() => {
    const t = setTimeout(() => load(0, true), 350);
    return () => clearTimeout(t);
  }, [load]);

  // 筛选项（分类/年份/地区/语言）：只随品类与关键词刷新，不随已选筛选项变化
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const sp = new URLSearchParams();
        if (kind) sp.set('kind', kind);
        if (query.trim()) sp.set('q', query.trim());
        const res = await fetch(`/api/catalog/facets?${sp.toString()}`);
        const data = await res.json();
        setFacets(data.facets ?? null);
      } catch {
        setFacets(null);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [kind, query]);

  // 补全查询
  useEffect(() => {
    if (!suggestType || suggestText.trim().length < 1) {
      setSuggests([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/catalog/suggest?type=${suggestType}&q=${encodeURIComponent(suggestText)}&limit=10`
        );
        const data = await res.json();
        setSuggests(Array.isArray(data.results) ? data.results : []);
      } catch {
        setSuggests([]);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [suggestType, suggestText]);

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
  if (tag)
    activeChips.push({ label: `标签: ${tag}`, onClear: () => setTag('') });
  if (year)
    activeChips.push({ label: `年份: ${year}`, onClear: () => setYear('') });
  if (typeName)
    activeChips.push({ label: `分类: ${typeName}`, onClear: () => setTypeName('') });
  if (region)
    activeChips.push({ label: `地区: ${region}`, onClear: () => setRegion('') });
  if (language)
    activeChips.push({ label: `语言: ${language}`, onClear: () => setLanguage('') });

  // 点击筛选行（§19）：当前品类/关键词上下文下的分类、年份、地区、语言
  const facetRows: Array<{ title: string; items: SuggestItem[]; value: string; onPick: (v: string) => void }> = [];
  if (facets?.typeNames?.length)
    facetRows.push({ title: '分类', items: facets.typeNames, value: typeName, onPick: setTypeName });
  if (facets?.years?.length)
    facetRows.push({ title: '年份', items: facets.years, value: year, onPick: setYear });
  if (facets?.regions?.length)
    facetRows.push({ title: '地区', items: facets.regions, value: region, onPick: setRegion });
  if (facets?.languages?.length)
    facetRows.push({ title: '语言', items: facets.languages, value: language, onPick: setLanguage });

  return (
    <div className="py-4">
      {/* 品类切换 */}
      <div className="flex flex-wrap gap-2 mb-4">
        {KINDS.map((k) => (
          <a
            key={k.value}
            href={(() => {
              const sp = new URLSearchParams();
              if (k.value) sp.set('kind', k.value);
              if (query.trim()) sp.set('q', query.trim());
              sp.set('type', 'catalog');
              return `/browse?${sp.toString()}`;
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

      {/* 标签 / 年份输入（演员、导演已由顶部关键词统一检索） */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="relative">
          <input
            value={tag}
            onChange={(e) => {
              setTag(e.target.value);
              setSuggestType('tag');
              setSuggestText(e.target.value);
            }}
            onFocus={() => {
              setSuggestType('tag');
              setSuggestText(tag);
            }}
            placeholder="标签"
            className="w-40 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
          />
          {suggestType === 'tag' && suggests.length > 0 && (
            <div className="absolute z-20 mt-1 w-56 max-h-64 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg">
              {suggests.map((s) => (
                <button
                  key={s.name}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-800 dark:text-gray-200"
                  onClick={() => {
                    setTag(s.name);
                    setSuggests([]);
                    setSuggestType(null);
                  }}
                >
                  {s.name}
                  <span className="ml-2 text-xs text-gray-400">{s.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <input
          value={year}
          onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
          placeholder="年份"
          inputMode="numeric"
          className="w-24 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
        />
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
          {!loading && hasMore && (
            <div className="text-center py-6">
              <button
                onClick={() => load(offset, false)}
                className="px-4 py-2 rounded-lg bg-gray-200 text-gray-700 hover:bg-gray-300 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
              >
                加载更多
              </button>
            </div>
          )}
      </div>
    </div>
  );
}
