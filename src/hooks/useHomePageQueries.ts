'use client';

/**
 * 首页数据获取的 TanStack Query Hooks
 *
 * 基于 TanStack Query 源码最佳实践实现：
 * 1. 使用 useQueries 并行获取多个数据源
 * 2. 设置合适的 staleTime 避免重复请求
 * 3. 使用 combine 函数聚合查询结果
 * 4. 自动错误处理和重试机制
 *
 * 参考：
 * - TanStack Query useQueries 源码
 * - Promise.allSettled 模式
 * - Stale-While-Revalidate 策略
 */

import { useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import {
  BangumiCalendarData,
  GetBangumiCalendarData,
} from '@/lib/bangumi.client';
import { getDoubanCategories } from '@/lib/douban.client';
import { getRecommendedShortDramas } from '@/lib/shortdrama.client';
import { DoubanItem, SearchResult, ShortDramaItem } from '@/lib/types';

/** 首页成人模块：从本地目录索引取热门成人内容 */
async function getHotAdults(limit = 12): Promise<SearchResult[]> {
  try {
    const res = await fetch(
      `/api/catalog/search?kind=adult&mode=catalog&limit=${limit}&offset=0`
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  }
}

// ============================================================================
// 类型定义
// ============================================================================

export interface HomePageConfig {
  showHotMovies?: boolean;
  showHotTvShows?: boolean;
  showHotVariety?: boolean;
  showNewAnime?: boolean;
  showHotShortDramas?: boolean;
  showHotAdults?: boolean;
}

export interface HomePageData {
  hotMovies: DoubanItem[];
  hotTvShows: DoubanItem[];
  hotVarietyShows: DoubanItem[];
  hotAnime: DoubanItem[];
  hotShortDramas: ShortDramaItem[];
  hotAdults: SearchResult[];
  bangumiCalendar: BangumiCalendarData[];
}

export interface HomePageQueriesResult {
  data: HomePageData;
  isLoading: boolean;
  isFetching: boolean;
  /** 各区块是否仍无数据（用于逐块骨架屏，替代整页等待） */
  pending: {
    hotMovies: boolean;
    hotTvShows: boolean;
    hotVarietyShows: boolean;
    /** 「新番放送」区块使用番剧日历数据 */
    bangumiCalendar: boolean;
    hotShortDramas: boolean;
  };
  /** 所有数据源都还没有数据，此时才显示整屏加载动画 */
  nothingReady: boolean;
  errors: Error[];
  hasError: boolean;
  refetch: () => void;
}

// ============================================================================
// Hook: 首页数据查询
// ============================================================================

/**
 * 首页数据查询 Hook
 *
 * 特性：
 * - 并行获取 6 个数据源（热门电影、电视剧、综艺、动漫、短剧、番剧日历）
 * - 根据配置动态启用/禁用查询（enabled 参数）
 * - 不同数据类型设置不同的 staleTime
 * - 使用 combine 函数聚合结果，减少重渲染
 * - 任一查询失败不影响其他查询
 * - 自动重试失败的请求
 *
 * staleTime 配置：
 * - 热门内容（电影/电视剧/综艺/动漫）: 2分钟 - 更新较频繁
 * - 短剧推荐: 5分钟 - 更新较慢
 * - 番剧日历: 10分钟 - 每日更新，可以缓存更久
 *
 * @param config - 首页模块配置，控制哪些模块需要加载数据
 *
 * @example
 * ```tsx
 * function HomePage() {
 *   const config = { showHotMovies: true, showHotTvShows: false };
 *   const { data, isLoading, errors } = useHomePageQueries(config);
 *
 *   if (isLoading) return <LoadingSpinner />;
 *
 *   return (
 *     <div>
 *       <HotMovies movies={data.hotMovies} />
 *       {errors.length > 0 && <ErrorBanner errors={errors} />}
 *     </div>
 *   );
 * }
 * ```
 */
export function useHomePageQueries(config?: HomePageConfig): HomePageQueriesResult {
  // 默认所有模块都启用
  const enabledConfig = useMemo(() => ({
    showHotMovies: config?.showHotMovies ?? true,
    showHotTvShows: config?.showHotTvShows ?? true,
    showHotVariety: config?.showHotVariety ?? true,
    showNewAnime: config?.showNewAnime ?? true,
    showHotShortDramas: config?.showHotShortDramas ?? true,
    showHotAdults: config?.showHotAdults ?? false,
  }), [config]);

  // 使用 useCallback 缓存 combine 函数，避免每次渲染都重新创建
  const combine = useCallback((results: any[]) => {
    const [
      moviesResult,
      tvResult,
      varietyResult,
      animeResult,
      shortDramasResult,
      adultsResult,
      bangumiResult,
    ] = results;

    // 聚合数据
    const data: HomePageData = {
      hotMovies:
        moviesResult.data?.code === 200 ? moviesResult.data.list : [],
      hotTvShows: tvResult.data?.code === 200 ? tvResult.data.list : [],
      hotVarietyShows:
        varietyResult.data?.code === 200 ? varietyResult.data.list : [],
      hotAnime: animeResult.data?.code === 200 ? animeResult.data.list : [],
      hotShortDramas: shortDramasResult.data || [],
      hotAdults: adultsResult.data || [],
      bangumiCalendar: bangumiResult.data || [],
    };

    // 聚合加载状态
    const isLoading = results.some((r) => r.isLoading);
    const isFetching = results.some((r) => r.isFetching);

    // 逐块加载状态：让先到的数据先渲染，不必等所有数据源都返回
    const pending = {
      hotMovies: moviesResult.isLoading && data.hotMovies.length === 0,
      hotTvShows: tvResult.isLoading && data.hotTvShows.length === 0,
      hotVarietyShows: varietyResult.isLoading && data.hotVarietyShows.length === 0,
      hotAnime: animeResult.isLoading && data.hotAnime.length === 0,
      bangumiCalendar: bangumiResult.isLoading && data.bangumiCalendar.length === 0,
      hotShortDramas: shortDramasResult.isLoading && data.hotShortDramas.length === 0,
    };
    // 所有数据源都还没有数据时才需要整屏加载动画
    const nothingReady =
      isLoading && Object.values(data).every((list) => list.length === 0);

    // 聚合错误
    const errors = results
      .filter((r) => r.error)
      .map((r) => r.error as Error);
    const hasError = errors.length > 0;

    // 聚合 refetch 函数
    const refetch = () => {
      results.forEach((r) => r.refetch());
    };

    return {
      data,
      isLoading,
      isFetching,
      pending,
      nothingReady,
      errors,
      hasError,
      refetch,
    };
  }, []);

  // 使用 useQueries 并行获取所有数据
  const result = useQueries({
    queries: [
      // 1. 热门电影
      {
        queryKey: ['douban', 'categories', 'movie', '热门', '全部'],
        queryFn: () =>
          getDoubanCategories({
            kind: 'movie',
            category: '热门',
            type: '全部',
          }),
        staleTime: 2 * 60 * 1000, // 2分钟 - 热门内容更新较频繁
        gcTime: 10 * 60 * 1000, // 10分钟
        retry: 2, // 失败重试2次
        enabled: enabledConfig.showHotMovies, // 🔥 根据配置决定是否执行查询
      },
      // 2. 热门电视剧
      {
        queryKey: ['douban', 'categories', 'tv', 'tv', 'tv'],
        queryFn: () =>
          getDoubanCategories({ kind: 'tv', category: 'tv', type: 'tv' }),
        staleTime: 2 * 60 * 1000,
        gcTime: 10 * 60 * 1000,
        retry: 2,
        enabled: enabledConfig.showHotTvShows, // 🔥 根据配置决定是否执行查询
      },
      // 3. 热门综艺
      {
        queryKey: ['douban', 'categories', 'tv', 'show', 'show'],
        queryFn: () =>
          getDoubanCategories({ kind: 'tv', category: 'show', type: 'show' }),
        staleTime: 2 * 60 * 1000,
        gcTime: 10 * 60 * 1000,
        retry: 2,
        enabled: enabledConfig.showHotVariety, // 🔥 根据配置决定是否执行查询
      },
      // 4. 热门动漫
      {
        queryKey: ['douban', 'categories', 'tv', 'tv', 'tv_animation'],
        queryFn: () =>
          getDoubanCategories({
            kind: 'tv',
            category: 'tv',
            type: 'tv_animation',
          }),
        staleTime: 2 * 60 * 1000,
        gcTime: 10 * 60 * 1000,
        retry: 2,
        enabled: enabledConfig.showNewAnime, // 🔥 根据配置决定是否执行查询
      },
      // 5. 短剧推荐
      {
        queryKey: ['shortdramas', 'recommended', 8],
        queryFn: () => getRecommendedShortDramas(undefined, 8),
        staleTime: 5 * 60 * 1000, // 5分钟 - 短剧推荐更新较慢
        gcTime: 15 * 60 * 1000, // 15分钟
        retry: 2,
        enabled: enabledConfig.showHotShortDramas, // 🔥 根据配置决定是否执行查询
      },
      // 6. 成人热门（本地目录 kind=adult）
      {
        queryKey: ['catalog', 'home', 'adult'],
        queryFn: () => getHotAdults(),
        staleTime: 10 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
        retry: 1,
        enabled: enabledConfig.showHotAdults,
      },
      // 7. 番剧日历 - 总是启用，因为新番放送模块需要它
      {
        queryKey: ['bangumi', 'calendar'],
        queryFn: () => GetBangumiCalendarData(),
        staleTime: 10 * 60 * 1000, // 10分钟 - 每日更新，可以缓存更久
        gcTime: 30 * 60 * 1000, // 30分钟
        retry: 2,
        enabled: enabledConfig.showNewAnime, // 🔥 番剧日历跟随新番放送模块
      },
    ],
    combine,
  });

  return result;
}
