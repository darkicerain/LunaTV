 
'use client';

/**
 * 成人频道页（CATALOG_DECISIONS §16 D3 / C3）
 * 页面结构参照短剧频道页（搜索 + 分类标签行 + 虚拟网格 + 无限滚动），
 * 数据走本地目录索引 /api/catalog/search?kind=adult，
 * 分类标签来自 /api/catalog/categories?kind=adult（按档案 type_name 聚合）。
 */

import { Filter, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { SearchResult } from '@/lib/types';

import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';
import VirtualGrid from '@/components/VirtualGrid';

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

const PAGE_SIZE = 24;

interface GroupedCard {
  key: string;
  first: SearchResult;
}

interface CategoryTag {
  name: string;
  count: number;
}

export default function AdultChannelPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [categories, setCategories] = useState<CategoryTag[]>([]);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [groups, setGroups] = useState<GroupedCard[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [initialLoad, setInitialLoad] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const observer = useRef<IntersectionObserver | undefined>(undefined);

  const load = useCallback(
    async (off: number, replace: boolean) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      try {
        const sp = new URLSearchParams();
        sp.set('kind', 'adult');
        sp.set('mode', 'catalog');
        sp.set('limit', String(PAGE_SIZE));
        sp.set('offset', String(off));
        if (searchQuery.trim()) sp.set('q', searchQuery.trim());
        if (selectedCategory) sp.set('type_name', selectedCategory);
        const res = await fetch(`/api/catalog/search?${sp.toString()}`, {
          signal: ac.signal,
        });
        const data = await res.json();
        const list: SearchResult[] = Array.isArray(data.results)
          ? data.results
          : [];
        // 按标题聚合去重展示
        const next: GroupedCard[] = [];
        const seen = new Set<string>(replace ? [] : groups.map((g) => g.key));
        for (const r of list) {
          const key = `${r.title}|${r.year || ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          next.push({ key, first: r });
        }
        setGroups((prev) => (replace ? next : [...prev, ...next]));
        setHasMore(list.length >= PAGE_SIZE);
        setOffset(off + list.length);
      } catch {
        /* 取消或网络错误 */
      } finally {
        setLoading(false);
        setInitialLoad(false);
      }
    },
    // groups 通过函数式更新使用；仅在 off=0 replace 流程经由搜索/分类切换调用
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchQuery, selectedCategory]
  );

  // 搜索词变化时重新加载
  useEffect(() => {
    const t = setTimeout(() => load(0, true), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  // 分类切换时立即重新加载
  useEffect(() => {
    void load(0, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCategory]);

  // 初次加载：分类标签 + 首页数据
  useEffect(() => {
    void load(0, true);
    void (async () => {
      try {
        const res = await fetch('/api/catalog/categories?kind=adult');
        const data = await res.json();
        setCategories(Array.isArray(data.categories) ? data.categories : []);
      } catch {
        setCategories([]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lastElementRef = useCallback(
    (node: HTMLDivElement) => {
      if (loading) return;
      if (observer.current) observer.current.disconnect();
      observer.current = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore) {
          void load(offset, false);
        }
      });
      if (node) observer.current.observe(node);
    },
    [loading, hasMore, offset, load]
  );

  return (
    <PageLayout activePath="/adult">
      <div className="min-h-screen -mt-6 md:mt-0 pb-40 md:pb-safe-bottom">
        {/* 页面标题 */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            成人频道
          </h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            来自本地目录的成人内容
          </p>
        </div>

        {/* 搜索栏 */}
        <div className="mb-6">
          <div className="relative group">
            <Search className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400 dark:text-gray-500 transition-all duration-300 group-focus-within:text-rose-500 group-focus-within:scale-110" />
            <input
              type="text"
              placeholder="搜索成人内容名称..."
              className="w-full rounded-xl border border-gray-200 bg-white/80 pl-11 pr-4 py-3 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-rose-400 focus:border-transparent focus:bg-white shadow-sm hover:shadow-md dark:bg-gray-800/80 dark:text-white dark:placeholder-gray-500 dark:border-gray-700 transition-all duration-300"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        {/* 分类标签行（按档案 type_name 聚合，§16 C3） */}
        {categories.length > 0 && (
          <div className='mb-6'>
            <div className="flex items-center space-x-2.5 mb-4">
              <div className="w-9 h-9 rounded-xl bg-linear-to-br from-rose-500 via-rose-600 to-pink-500 flex items-center justify-center shadow-lg shadow-rose-500/30">
                <Filter className="h-4 w-4 text-white" />
              </div>
              <span className="text-base font-bold text-gray-900 dark:text-gray-100">
                分类筛选
              </span>
              <div className="flex-1"></div>
              <span className="text-xs px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 font-medium">
                {categories.length} 个分类
              </span>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                onClick={() => setSelectedCategory('')}
                className={`rounded-xl px-5 py-2.5 text-sm font-medium transition-all duration-300 ${
                  selectedCategory === ''
                    ? 'bg-linear-to-r from-rose-500 via-rose-600 to-pink-500 text-white shadow-lg shadow-rose-500/40'
                    : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-2 border-gray-200 dark:border-gray-700 hover:border-rose-300 dark:hover:border-rose-600 hover:shadow-md'
                }`}
              >
                全部
              </button>
              {categories.map((c) => (
                <button
                  key={c.name}
                  onClick={() => setSelectedCategory(c.name)}
                  className={`rounded-xl px-5 py-2.5 text-sm font-medium transition-all duration-300 ${
                    selectedCategory === c.name
                      ? 'bg-linear-to-r from-rose-500 via-rose-600 to-pink-500 text-white shadow-lg shadow-rose-500/40'
                      : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-2 border-gray-200 dark:border-gray-700 hover:border-rose-300 dark:hover:border-rose-600 hover:shadow-md'
                  }`}
                >
                  {c.name}
                  <span
                    className={`ml-1.5 text-xs ${
                      selectedCategory === c.name ? 'text-white/80' : 'text-gray-400'
                    }`}
                  >
                    {c.count}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 内容网格 */}
        <VirtualGrid
          items={groups}
          className="grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
          rowGapClass="pb-4"
          estimateRowHeight={280}
          endReached={() => {
            if (hasMore && !loading) void load(offset, false);
          }}
          endReachedThreshold={3}
          restoreKey={`adult:${selectedCategory}:${searchQuery.trim()}`}
          renderItem={(item, index) => (
            <div>
              <VideoCard
                id={item.first.id}
                title={item.first.title}
                poster={item.first.poster}
                year={item.first.year}
                episodes={0}
                source={item.first.source}
                source_name={undefined}
                remarks={item.first.remarks || undefined}
                douban_id={item.first.douban_id}
                from="search"
                type="tv"
                priority={index < 30}
                catalogMeta={catalogMetaOf(item.first)}
              />
            </div>
          )}
        />

        {/* 加载状态 */}
        {loading && (
          <div className="text-center text-gray-500 dark:text-gray-400 py-6">
            加载中…
          </div>
        )}
        {!loading && !initialLoad && groups.length === 0 && (
          <div className="text-center text-gray-500 dark:text-gray-400 py-12">
            暂无成人内容。请在后台为视频源配置成人分类映射并同步数据。
          </div>
        )}
        {hasMore && !loading && <div ref={lastElementRef} className="h-10" />}
      </div>
    </PageLayout>
  );
}
