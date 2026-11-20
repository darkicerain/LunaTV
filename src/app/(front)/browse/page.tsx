/* eslint-disable no-console */
'use client';

/**
 * 影视搜索页（CATALOG_DECISIONS §16 D3）
 * /browse?kind=adult|movie|tv|anime|doc|short —— 基于本地目录索引的影视搜索/筛选页，
 * 支持按演员/导演/标签/年份筛选（数据来自 catalog_people/catalog_tags）。
 * 导航"影视搜索"入口指向本页；"成人"入口指向 /adult 频道页。
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useRouter } from 'next/navigation';

import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';
import type { SearchResult } from '@/lib/types';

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

function BrowseContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const kind = searchParams.get('kind') || '';

  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [actor, setActor] = useState(searchParams.get('actor') || '');
  const [director, setDirector] = useState(searchParams.get('director') || '');
  const [tag, setTag] = useState(searchParams.get('tag') || '');
  const [year, setYear] = useState(searchParams.get('year') || '');

  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 补全下拉
  const [suggestType, setSuggestType] = useState<'actor' | 'director' | 'tag' | null>(null);
  const [suggestText, setSuggestText] = useState('');
  const [suggests, setSuggests] = useState<SuggestItem[]>([]);

  const pageSize = 24;

  const buildUrl = useCallback(
    (off: number) => {
      const sp = new URLSearchParams();
      if (kind) sp.set('kind', kind);
      if (query.trim()) sp.set('q', query.trim());
      if (actor) sp.set('actor', actor);
      if (director) sp.set('director', director);
      if (tag) sp.set('tag', tag);
      if (year) sp.set('year', year);
      sp.set('mode', 'catalog');
      sp.set('limit', String(pageSize));
      sp.set('offset', String(off));
      return `/api/catalog/search?${sp.toString()}`;
    },
    [kind, query, actor, director, tag, year]
  );

  const hasCondition = Boolean(
    kind || query.trim() || actor || director || tag || year
  );

  const load = useCallback(
    async (off: number, replace: boolean) => {
      if (!hasCondition) {
        setResults([]);
        setHasMore(false);
        return;
      }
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
    [buildUrl, hasCondition]
  );

  // 条件变化时重新搜索
  useEffect(() => {
    const t = setTimeout(() => load(0, true), 350);
    return () => clearTimeout(t);
  }, [load]);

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

  const updateParam = useCallback(
    (key: string, value: string) => {
      const sp = new URLSearchParams(searchParams.toString());
      if (value) sp.set(key, value);
      else sp.delete(key);
      router.replace(`/browse?${sp.toString()}`);
    },
    [router, searchParams]
  );

  // 按标题聚合成卡片组（与搜索页一致的聚合展示）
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
  if (actor)
    activeChips.push({
      label: `演员: ${actor}`,
      onClear: () => {
        setActor('');
        updateParam('actor', '');
      }
    });
  if (director)
    activeChips.push({
      label: `导演: ${director}`,
      onClear: () => {
        setDirector('');
        updateParam('director', '');
      }
    });
  if (tag)
    activeChips.push({
      label: `标签: ${tag}`,
      onClear: () => {
        setTag('');
        updateParam('tag', '');
      }
    });
  if (year)
    activeChips.push({
      label: `年份: ${year}`,
      onClear: () => {
        setYear('');
        updateParam('year', '');
      }
    });

  const setTitle = (v: string) => {
    if (v) return `筛选结果`;
    return KINDS.find((k) => k.value === kind)?.label
      ? `影视搜索 · ${KINDS.find((k) => k.value === kind)!.label}`
      : '影视搜索';
  };

  return (
    <PageLayout activePath="/browse">
      <div className="py-4">
        <h1 className="text-xl font-bold mb-4 text-gray-900 dark:text-white">
          {setTitle('')}
        </h1>

        {/* 品类切换 */}
        <div className="flex flex-wrap gap-2 mb-4">
          {KINDS.map((k) => (
            <button
              key={k.value}
              onClick={() => updateParam('kind', k.value)}
              className={`px-3 py-1.5 rounded-full text-sm transition-colors ${
                kind === k.value
                  ? 'bg-green-600 text-white'
                  : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>

        {/* 搜索与筛选 */}
        <div className="flex flex-wrap gap-2 mb-3">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="标题关键词"
            className="flex-1 min-w-[180px] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
          />
          {(['actor', 'director', 'tag'] as const).map((t) => (
            <div key={t} className="relative">
              <input
                value={t === 'actor' ? actor : t === 'director' ? director : tag}
                onChange={(e) => {
                  const v = e.target.value;
                  if (t === 'actor') setActor(v);
                  else if (t === 'director') setDirector(v);
                  else setTag(v);
                  setSuggestType(t);
                  setSuggestText(v);
                }}
                onFocus={() => {
                  setSuggestType(t);
                  setSuggestText(
                    t === 'actor' ? actor : t === 'director' ? director : tag
                  );
                }}
                placeholder={t === 'actor' ? '演员' : t === 'director' ? '导演' : '标签'}
                className="w-32 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
              />
              {suggestType === t && suggests.length > 0 && (
                <div className="absolute z-20 mt-1 w-56 max-h-64 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg">
                  {suggests.map((s) => (
                    <button
                      key={s.name}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-800 dark:text-gray-200"
                      onClick={() => {
                        if (t === 'actor') {
                          setActor(s.name);
                          updateParam('actor', s.name);
                        } else if (t === 'director') {
                          setDirector(s.name);
                          updateParam('director', s.name);
                        } else {
                          setTag(s.name);
                          updateParam('tag', s.name);
                        }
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
          ))}
          <input
            value={year}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '');
              setYear(v);
              updateParam('year', v);
            }}
            placeholder="年份"
            inputMode="numeric"
            className="w-20 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
          />
        </div>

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

        {/* 结果 */}
        {!hasCondition ? (
          <div className="text-center text-gray-500 dark:text-gray-400 py-12">
            选择一个品类，或输入标题/演员/标签进行筛选
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-3">
              {grouped.map(([key, group]) => {
                const first = group[0];
                return (
                  <VideoCard
                    key={key}
                    id={first.id}
                    title={first.title}
                    poster={first.poster}
                    year={first.year}
                    episodes={0}
                    source={first.source}
                    source_name={first.source_name}
                    remarks={first.remarks || undefined}
                    douban_id={first.douban_id}
                    from="search"
                    type={
                      kind === 'movie'
                        ? 'movie'
                        : kind === 'tv' || kind === 'short' || kind === 'adult'
                          ? 'tv'
                          : 'movie'
                    }
                  />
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
          </>
        )}
      </div>
    </PageLayout>
  );
}

export default function BrowsePage() {
  return (
    <Suspense>
      <BrowseContent />
    </Suspense>
  );
}
