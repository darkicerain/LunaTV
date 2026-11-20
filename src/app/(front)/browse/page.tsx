/* eslint-disable react-hooks/exhaustive-deps, @typescript-eslint/no-explicit-any,@typescript-eslint/no-non-null-assertion,no-empty */
'use client';

import { ChevronUp, Search, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Select from 'react-select';
import { useQuery, useInfiniteQuery, infiniteQueryOptions } from '@tanstack/react-query';

import {
  addSearchHistory,
  clearSearchHistory,
  deleteSearchHistory,
  getSearchHistory,
  subscribeToDataUpdates,
} from '@/lib/db.client';

import PageLayout from '@/components/PageLayout';
import SearchSuggestions from '@/components/SearchSuggestions';
import VideoCard from '@/components/VideoCard';
import NetDiskSearchResults from '@/components/NetDiskSearchResults';
import YouTubeVideoCard from '@/components/YouTubeVideoCard';
import BilibiliVideoCard from '@/components/BilibiliVideoCard';
import BilibiliUpuserCard from '@/components/BilibiliUpuserCard';
import TMDBFilterPanel, { TMDBFilterState } from '@/components/TMDBFilterPanel';
import AcgSearch from '@/components/AcgSearch';
import CatalogSearchPanel from './CatalogSearchPanel';


// YouTube 热门推荐 Query Options
const youtubePopularOptions = (regionCode: string, enabled: boolean) => infiniteQueryOptions({
  queryKey: ['youtube-popular', regionCode],
  queryFn: async ({ pageParam }) => {
    let url = `/api/youtube/popular?regionCode=${regionCode}`;
    if (pageParam) {
      url += `&pageToken=${pageParam}`;
    }
    const response = await fetch(url);
    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || 'YouTube热门视频获取失败');
    }

    return {
      videos: data.videos || [],
      nextPageToken: data.nextPageToken || null,
      warning: data.warning || null,
    };
  },
  initialPageParam: null as string | null,
  getNextPageParam: (lastPage) => lastPage.nextPageToken,
  enabled,
  staleTime: 5 * 60 * 1000,
  gcTime: 10 * 60 * 1000,
});

// Bilibili 热门推荐 Query Options
const bilibiliPopularOptions = (enabled: boolean) => ({
  queryKey: ['bilibili-popular'],
  queryFn: async () => {
    const response = await fetch(`/api/bilibili/popular?pn=1&ps=50`);
    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || 'Bilibili热门视频获取失败');
    }

    return data.videos || [];
  },
  enabled,
  staleTime: 5 * 60 * 1000,
  gcTime: 10 * 60 * 1000,
});

function SearchPageClient() {

  // 搜索历史
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  // 返回顶部按钮显示状态
  const [showBackToTop, setShowBackToTop] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [showResults, setShowResults] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // 网盘搜索相关状态
  const [searchType, setSearchType] = useState<'catalog' | 'netdisk' | 'youtube' | 'bilibili' | 'tmdb-actor'>('catalog');
  const [netdiskResourceType, setNetdiskResourceType] = useState<'netdisk' | 'acg'>('netdisk'); // 网盘资源类型：普通网盘或动漫磁力
  const [netdiskResults, setNetdiskResults] = useState<{ [key: string]: any[] } | null>(null);
  const [netdiskLoading, setNetdiskLoading] = useState(false);
  const [netdiskError, setNetdiskError] = useState<string | null>(null);
  const [netdiskTotal, setNetdiskTotal] = useState(0);

  // ACG动漫磁力搜索相关状态
  const [acgTriggerSearch, setAcgTriggerSearch] = useState<boolean>();
  const [acgError, setAcgError] = useState<string | null>(null);
  
  // YouTube搜索相关状态
  const [youtubeResults, setYoutubeResults] = useState<any[] | null>(null);
  const [youtubeLoading, setYoutubeLoading] = useState(false);
  const [youtubeError, setYoutubeError] = useState<string | null>(null);
  const [youtubeWarning, setYoutubeWarning] = useState<string | null>(null);
  const [youtubeContentType, setYoutubeContentType] = useState<'all' | 'music' | 'movie' | 'educational' | 'gaming' | 'sports' | 'news'>('all');
  const [youtubeSortOrder, setYoutubeSortOrder] = useState<'relevance' | 'date' | 'rating' | 'viewCount' | 'title'>('relevance');
  const [youtubeMode, setYoutubeMode] = useState<'search' | 'popular'>('popular'); // YouTube模式：搜索或热门推荐
  const [youtubeRegion, setYoutubeRegion] = useState<string>('US'); // 热门视频地区
  const [youtubeRegions, setYoutubeRegions] = useState<Array<{id: string, name: string}>>([]);
  const [youtubeRegionsLoading, setYoutubeRegionsLoading] = useState(false);

  // 使用 useInfiniteQuery 获取 YouTube 热门推荐
  const {
    data: youtubePopularData,
    fetchNextPage: fetchNextYoutubePopular,
    hasNextPage: hasNextYoutubePopular,
    isFetchingNextPage: isFetchingNextYoutubePopular,
    isLoading: isLoadingYoutubePopular,
    error: youtubePopularError,
    refetch: refetchYoutubePopular,
  } = useInfiniteQuery(
    youtubePopularOptions(youtubeRegion, searchType === 'youtube' && youtubeMode === 'popular')
  );

  // 扁平化 YouTube 热门推荐数据
  const youtubePopular = useMemo(
    () => youtubePopularData?.pages.flatMap((page) => page.videos) ?? [],
    [youtubePopularData]
  );

  // YouTube 热门推荐的警告信息
  const youtubePopularWarning = useMemo(
    () => youtubePopularData?.pages[youtubePopularData.pages.length - 1]?.warning ?? null,
    [youtubePopularData]
  );

  // Bilibili搜索相关状态
  const [bilibiliResults, setBilibiliResults] = useState<any[] | null>(null);
  const [bilibiliLoading, setBilibiliLoading] = useState(false);
  const [bilibiliError, setBilibiliError] = useState<string | null>(null);
  const [bilibiliTab, setBilibiliTab] = useState<'video' | 'bangumi' | 'upuser'>('video');
  const [bilibiliMode, setBilibiliMode] = useState<'search' | 'popular'>('popular');

  // 使用 useQuery 获取 Bilibili 热门推荐
  const {
    data: bilibiliPopular,
    isLoading: isLoadingBilibiliPopular,
    error: bilibiliPopularError,
    refetch: refetchBilibiliPopular,
  } = useQuery(
    bilibiliPopularOptions(searchType === 'bilibili' && bilibiliMode === 'popular')
  );

  // TMDB演员搜索相关状态
  const [tmdbActorResults, setTmdbActorResults] = useState<any[] | null>(null);
  const [tmdbActorLoading, setTmdbActorLoading] = useState(false);
  const [tmdbActorError, setTmdbActorError] = useState<string | null>(null);
  const [tmdbActorType, setTmdbActorType] = useState<'movie' | 'tv'>('movie');

  // TMDB筛选状态
  const [tmdbFilterState, setTmdbFilterState] = useState<TMDBFilterState>({
    startYear: undefined,
    endYear: undefined,
    minRating: undefined,
    maxRating: undefined,
    minPopularity: undefined,
    maxPopularity: undefined,
    minVoteCount: undefined,
    minEpisodeCount: undefined,
    genreIds: [],
    languages: [],
    onlyRated: false,
    sortBy: 'popularity',
    sortOrder: 'desc',
    limit: undefined // 移除默认限制，显示所有结果
  });

  // TMDB筛选面板显示状态
  const [tmdbFilterVisible, setTmdbFilterVisible] = useState(false);

  // ─── TanStack Query 驱动搜索 ────────────────────────────────────────────────
  const trimmedQuery = useMemo(() => (searchParams.get('q') || '').trim(), [searchParams]);

  // URL 的 type=catalog 参数用于直达“影视资源”Tab（如 /browse?kind=tv&type=catalog）
  useEffect(() => {
    if (searchParams?.get('type') === 'catalog') setSearchType('catalog');
  }, [searchParams]);







  useEffect(() => {
    // 无搜索参数时聚焦搜索框
    !searchParams.get('q') && document.getElementById('searchInput')?.focus();

    // 初始加载搜索历史
    getSearchHistory().then(setSearchHistory);

    // 检查URL参数并处理初始搜索
    const initialQuery = searchParams.get('q');
    if (initialQuery) {
      setSearchQuery(initialQuery);
      setShowResults(true);
      // 如果当前是网盘搜索模式，触发网盘搜索
      if (searchType === 'netdisk') {
        handleNetDiskSearch(initialQuery);
      }
    }


    // 监听搜索历史更新事件
    const unsubscribe = subscribeToDataUpdates(
      'searchHistoryUpdated',
      (newHistory: string[]) => {
        setSearchHistory(newHistory);
      }
    );

    // 获取滚动位置的函数 - 专门针对 body 滚动
    const getScrollTop = () => {
      return document.body.scrollTop || 0;
    };

    // 使用 requestAnimationFrame 持续检测滚动位置
    let isRunning = false;
    const checkScrollPosition = () => {
      if (!isRunning) return;

      const scrollTop = getScrollTop();
      const shouldShow = scrollTop > 300;
      setShowBackToTop(shouldShow);

      requestAnimationFrame(checkScrollPosition);
    };

    // 启动持续检测
    isRunning = true;
    checkScrollPosition();

    // 监听 body 元素的滚动事件
    const handleScroll = () => {
      const scrollTop = getScrollTop();
      setShowBackToTop(scrollTop > 300);
    };

    document.body.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      unsubscribe();
      isRunning = false; // 停止 requestAnimationFrame 循环

      // 移除 body 滚动事件监听器
      document.body.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // 监听搜索类型变化，如果切换到网盘/YouTube/Bilibili/TMDB演员搜索且有搜索词，立即搜索
  useEffect(() => {
    if ((searchType === 'netdisk' || searchType === 'youtube' || searchType === 'bilibili' || searchType === 'tmdb-actor') && showResults) {
      const currentQuery = searchQuery.trim() || searchParams.get('q');
      if (currentQuery) {
        if (searchType === 'netdisk' && netdiskResourceType === 'netdisk') {
          handleNetDiskSearch(currentQuery);
        } else if (searchType === 'netdisk' && netdiskResourceType === 'acg') {
          // ACG 搜索：触发 AcgSearch 组件搜索
          setAcgTriggerSearch(prev => !prev);
        } else if (searchType === 'youtube') {
          handleYouTubeSearch(currentQuery);
        } else if (searchType === 'bilibili') {
          handleBilibiliSearch(currentQuery);
        } else if (searchType === 'tmdb-actor') {
          handleTmdbActorSearch(currentQuery, tmdbActorType, tmdbFilterState);
        }
      }
    }
  }, [searchType, netdiskResourceType, showResults, searchQuery, searchParams]);

  useEffect(() => {
    // 当搜索参数变化时更新 UI 状态（数据获取由 TanStack Query 驱动）
    const query = searchParams.get('q') || '';

    if (query) {
      setSearchQuery(query);
      setShowResults(true);
      setShowSuggestions(false);

      addSearchHistory(query);
    } else {
      setShowResults(false);
      setShowSuggestions(false);
    }
  }, [searchParams]);

  // 输入框内容变化时触发，显示搜索建议
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setSearchQuery(value);

    // 如果输入框为空，隐藏搜索结果，显示搜索历史
    if (!value.trim()) {
      setShowResults(false);
    }

    // 无论输入框是否为空，都显示建议（空时显示搜索历史）
    setShowSuggestions(true);
  };

  // 搜索框聚焦时触发，显示搜索建议
  const handleInputFocus = () => {
    // 聚焦时始终显示建议（空时显示搜索历史）
    setShowSuggestions(true);
  };

  // YouTube搜索函数
  const handleYouTubeSearch = async (query: string, contentType = youtubeContentType, sortOrder = youtubeSortOrder) => {
    if (!query.trim()) return;

    setYoutubeLoading(true);
    setYoutubeError(null);
    setYoutubeWarning(null);
    setYoutubeResults(null);

    try {
      // 构建搜索URL，包含内容类型和排序参数
      let searchUrl = `/api/youtube/search?q=${encodeURIComponent(query.trim())}`;
      if (contentType && contentType !== 'all') {
        searchUrl += `&contentType=${contentType}`;
      }
      if (sortOrder && sortOrder !== 'relevance') {
        searchUrl += `&order=${sortOrder}`;
      }
      const response = await fetch(searchUrl);
      const data = await response.json();

      if (response.ok && data.success) {
        setYoutubeResults(data.videos || []);
        // 如果有警告信息，设置警告状态
        if (data.warning) {
          setYoutubeWarning(data.warning);
        }
      } else {
        setYoutubeError(data.error || 'YouTube搜索失败');
      }
    } catch (error: any) {
      console.error('YouTube搜索请求失败:', error);
      // 尝试提取具体的错误消息
      let errorMessage = 'YouTube搜索请求失败，请稍后重试';
      if (error.message) {
        errorMessage = error.message;
      } else if (typeof error === 'string') {
        errorMessage = error;
      }
      setYoutubeError(errorMessage);
    } finally {
      setYoutubeLoading(false);
    }
  };

  // YouTube热门推荐函数
  // 获取YouTube地区列表
  const fetchYoutubeRegions = async () => {
    setYoutubeRegionsLoading(true);

    try {
      const response = await fetch('/api/youtube/regions');
      const data = await response.json();

      if (response.ok && data.success) {
        setYoutubeRegions(data.regions || []);
      } else {
        console.error('获取YouTube地区列表失败:', data.error);
        // 设置默认地区列表
        setYoutubeRegions([
          { id: 'US', name: '美国 (United States)' },
          { id: 'GB', name: '英国 (United Kingdom)' },
          { id: 'JP', name: '日本 (Japan)' },
          { id: 'KR', name: '韩国 (South Korea)' },
          { id: 'TW', name: '台湾 (Taiwan)' },
          { id: 'HK', name: '香港 (Hong Kong)' },
          { id: 'SG', name: '新加坡 (Singapore)' },
          { id: 'MY', name: '马来西亚 (Malaysia)' }
        ]);
      }
    } catch (error: any) {
      console.error('获取YouTube地区列表请求失败:', error);
      // 设置默认地区列表
      setYoutubeRegions([
        { id: 'US', name: '美国 (United States)' },
        { id: 'GB', name: '英国 (United Kingdom)' },
        { id: 'JP', name: '日本 (Japan)' },
        { id: 'KR', name: '韩国 (South Korea)' },
        { id: 'TW', name: '台湾 (Taiwan)' },
        { id: 'HK', name: '香港 (Hong Kong)' },
        { id: 'SG', name: '新加坡 (Singapore)' },
        { id: 'MY', name: '马来西亚 (Malaysia)' }
      ]);
    } finally {
      setYoutubeRegionsLoading(false);
    }
  };

  // Bilibili搜索函数
  const handleBilibiliSearch = async (query: string) => {
    if (!query.trim()) return;

    setBilibiliLoading(true);
    setBilibiliError(null);
    setBilibiliResults(null);

    try {
      const response = await fetch(`/api/bilibili/search?q=${encodeURIComponent(query.trim())}`);
      const data = await response.json();

      if (response.ok && data.success) {
        // 合并视频、番剧和UP主结果
        const allResults = [
          ...(data.videos || []).map((v: any) => ({ ...v, type: 'video' })),
          ...(data.bangumi || []).map((b: any) => ({ ...b, type: 'bangumi' })),
          ...(data.upusers || []).map((u: any) => ({ ...u, type: 'upuser' }))
        ];
        setBilibiliResults(allResults);
      } else {
        setBilibiliError(data.error || 'Bilibili搜索失败');
      }
    } catch (error: any) {
      console.error('Bilibili搜索请求失败:', error);
      setBilibiliError('Bilibili搜索请求失败，请稍后重试');
    } finally {
      setBilibiliLoading(false);
    }
  };

  // Bilibili热门推荐函数
  // 网盘搜索函数
  const handleNetDiskSearch = async (query: string) => {
    if (!query.trim()) return;

    setNetdiskLoading(true);
    setNetdiskError(null);
    setNetdiskResults(null);
    setNetdiskTotal(0);

    try {
      const response = await fetch(`/api/netdisk/search?q=${encodeURIComponent(query.trim())}`);
      const data = await response.json();

      // 检查响应状态和success字段
      if (response.ok && data.success) {
        setNetdiskResults(data.data.merged_by_type || {});
        setNetdiskTotal(data.data.total || 0);
      } else {
        // 处理错误情况（包括功能关闭、配置错误等）
        setNetdiskError(data.error || '网盘搜索失败');
      }
    } catch (error: any) {
      console.error('网盘搜索请求失败:', error);
      setNetdiskError('网盘搜索请求失败，请稍后重试');
    } finally {
      setNetdiskLoading(false);
    }
  };

  // TMDB演员搜索函数
  const handleTmdbActorSearch = async (query: string, type = tmdbActorType, filterState = tmdbFilterState) => {
    if (!query.trim()) return;

    console.log(`🚀 [前端TMDB] 开始搜索: ${query}, type=${type}`);

    setTmdbActorLoading(true);
    setTmdbActorError(null);
    setTmdbActorResults(null);

    try {
      // 构建筛选参数
      const params = new URLSearchParams({
        actor: query.trim(),
        type: type
      });

      // 只有设置了limit且大于0时才添加limit参数
      if (filterState.limit && filterState.limit > 0) {
        params.append('limit', filterState.limit.toString());
      }

      // 添加筛选参数
      if (filterState.startYear) params.append('startYear', filterState.startYear.toString());
      if (filterState.endYear) params.append('endYear', filterState.endYear.toString());
      if (filterState.minRating) params.append('minRating', filterState.minRating.toString());
      if (filterState.maxRating) params.append('maxRating', filterState.maxRating.toString());
      if (filterState.minPopularity) params.append('minPopularity', filterState.minPopularity.toString());
      if (filterState.maxPopularity) params.append('maxPopularity', filterState.maxPopularity.toString());
      if (filterState.minVoteCount) params.append('minVoteCount', filterState.minVoteCount.toString());
      if (filterState.minEpisodeCount) params.append('minEpisodeCount', filterState.minEpisodeCount.toString());
      if (filterState.genreIds && filterState.genreIds.length > 0) params.append('genreIds', filterState.genreIds.join(','));
      if (filterState.languages && filterState.languages.length > 0) params.append('languages', filterState.languages.join(','));
      if (filterState.onlyRated) params.append('onlyRated', 'true');
      if (filterState.sortBy) params.append('sortBy', filterState.sortBy);
      if (filterState.sortOrder) params.append('sortOrder', filterState.sortOrder);

      // 调用TMDB API端点
      const response = await fetch(`/api/tmdb/actor?${params.toString()}`);
      const data = await response.json();

      if (response.ok && data.code === 200) {
        setTmdbActorResults(data.list || []);
      } else {
        setTmdbActorError(data.error || data.message || '搜索演员失败');
      }
    } catch (error: any) {
      console.error('TMDB演员搜索请求失败:', error);
      setTmdbActorError('搜索演员失败，请稍后重试');
    } finally {
      setTmdbActorLoading(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim().replace(/\s+/g, ' ');
    if (!trimmed) return;

    // 回显搜索框
    setSearchQuery(trimmed);
    setShowSuggestions(false);
    setShowResults(true);

    if (searchType === 'netdisk') {
      // 网盘搜索 - 也更新URL保持一致性
      router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
      if (netdiskResourceType === 'netdisk') {
        handleNetDiskSearch(trimmed);
      } else {
        // ACG 搜索：触发 AcgSearch 组件搜索
        setAcgTriggerSearch(prev => !prev);
      }
    } else if (searchType === 'youtube') {
      // YouTube搜索 - 只在搜索模式下执行
      if (youtubeMode === 'search') {
        router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
        handleYouTubeSearch(trimmed);
      }
    } else if (searchType === 'bilibili') {
      // Bilibili搜索 - 只在搜索模式下执行
      if (bilibiliMode === 'search') {
        router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
        handleBilibiliSearch(trimmed);
      }
    } else if (searchType === 'tmdb-actor') {
      // TMDB演员搜索
      router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
      handleTmdbActorSearch(trimmed, tmdbActorType, tmdbFilterState);
    } else {
      // 影视资源（本地目录）：面板由 URL query 驱动
      router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
    }
  };

  const handleSuggestionSelect = (suggestion: string) => {
    setSearchQuery(suggestion);
    setShowSuggestions(false);

    // 自动执行搜索
    setShowResults(true);

    router.push(`/browse?q=${encodeURIComponent(suggestion)}`);
    // 其余由 searchParams 变化的 effect 处理
  };

  // 返回顶部功能 - 同时滚动页面和重置虚拟列表
  const scrollToTop = () => {
    try {
      // 1. 滚动页面到顶部
      document.body.scrollTo({
        top: 0,
        behavior: 'smooth',
      });
    } catch (error) {
      // 如果平滑滚动完全失败，使用立即滚动
      document.body.scrollTop = 0;
    }
  };

  return (
    <PageLayout activePath='/browse'>
      <div className='overflow-visible mb-10 -mt-6 md:mt-0 pb-40 md:pb-safe-bottom'>
        {/* 搜索框区域 - 美化版 */}
        <div className='mb-8'>
          {/* 搜索类型选项卡 - 移动优先响应式设计 */}
          <div className='max-w-3xl mx-auto mb-6 px-3 sm:px-0'>
            {/* 移动端：可滚动横向布局；桌面端：居中排列 */}
            <div className='overflow-x-auto scrollbar-hide -mx-3 px-3 sm:mx-0 sm:px-0'>
              <div className='inline-flex sm:flex items-center justify-start sm:justify-center min-w-full sm:min-w-0 bg-gradient-to-r from-gray-100 via-white to-gray-100 dark:from-gray-800/95 dark:via-gray-750/95 dark:to-gray-800/95 rounded-2xl p-2 gap-2 sm:gap-2.5 shadow-xl border-2 border-gray-200/70 dark:border-gray-600/70 backdrop-blur-md'>
                <button
                  type='button'
                  onClick={() => {
                    setSearchType('catalog');
                    // 切换到影视资源时，清除网盘/YouTube/TMDB演员搜索状态
                    setNetdiskResults(null);
                    setNetdiskError(null);
                    setNetdiskTotal(0);
                    setYoutubeResults(null);
                    setYoutubeError(null);
                    setTmdbActorResults(null);
                    setTmdbActorError(null);
                    const currentQuery = searchQuery.trim() || searchParams?.get('q');
                    if (currentQuery && showResults) {
                      router.push(`/browse?q=${encodeURIComponent(currentQuery)}`);
                    }
                  }}
                  className={`flex-shrink-0 px-4 sm:px-6 py-3 text-sm sm:text-base font-bold rounded-xl transition-all duration-300 whitespace-nowrap min-w-[110px] sm:min-w-0 ${
                    searchType === 'catalog'
                      ? 'bg-gradient-to-br from-emerald-400 via-teal-500 to-cyan-600 text-white shadow-lg shadow-teal-500/50 scale-105 ring-2 ring-teal-400/60 dark:ring-teal-500/80'
                      : 'bg-gray-200/60 dark:bg-gray-700/80 text-gray-800 dark:text-gray-100 border-2 border-gray-300/50 dark:border-gray-600/50 shadow-md hover:bg-gray-300/80 dark:hover:bg-gray-600/90 hover:scale-105 hover:shadow-lg active:scale-100'
                  }`}
                >
                  🎬 影视资源
                </button>
                <button
                  type='button'
                  onClick={() => {
                    setSearchType('netdisk');
                    // 清除之前的网盘搜索状态，确保重新开始
                    setNetdiskError(null);
                    setNetdiskResults(null);
                    setYoutubeResults(null);
                    setYoutubeError(null);
                    setTmdbActorResults(null);
                    setTmdbActorError(null);
                    // 如果当前有搜索词，立即触发网盘搜索
                    const currentQuery = searchQuery.trim() || searchParams?.get('q');
                    if (currentQuery && showResults) {
                      handleNetDiskSearch(currentQuery);
                    }
                  }}
                  className={`flex-shrink-0 px-4 sm:px-6 py-3 text-sm sm:text-base font-bold rounded-xl transition-all duration-300 whitespace-nowrap min-w-[110px] sm:min-w-0 ${
                    searchType === 'netdisk'
                      ? 'bg-gradient-to-br from-blue-400 via-blue-500 to-indigo-600 text-white shadow-lg shadow-blue-500/50 scale-105 ring-2 ring-blue-400/60 dark:ring-blue-500/80'
                      : 'bg-gray-200/60 dark:bg-gray-700/80 text-gray-800 dark:text-gray-100 border-2 border-gray-300/50 dark:border-gray-600/50 shadow-md hover:bg-gray-300/80 dark:hover:bg-gray-600/90 hover:scale-105 hover:shadow-lg active:scale-100'
                  }`}
                >
                  💾 网盘资源
                </button>
                <button
                  type='button'
                  onClick={() => {
                    const wasAlreadyYoutube = searchType === 'youtube';
                    setSearchType('youtube');
                    // 清除之前的YouTube搜索状态，确保重新开始
                    setYoutubeError(null);
                    setYoutubeWarning(null);
                    setYoutubeResults(null);
                    // 注意：不重置排序和内容类型，保持用户选择
                    setNetdiskResults(null);
                    setNetdiskError(null);
                    setNetdiskTotal(0);
                    setTmdbActorResults(null);
                    setTmdbActorError(null);
                    // 如果是热门推荐模式，加载地区列表
                    if (youtubeMode === 'popular') {
                      if (youtubeRegions.length === 0) {
                        setTimeout(() => fetchYoutubeRegions(), 0);
                      }
                    }
                    // 如果是搜索模式且当前有搜索词，立即触发YouTube搜索
                    if (youtubeMode === 'search') {
                      const currentQuery = searchQuery.trim() || searchParams?.get('q');
                      if (currentQuery && showResults) {
                        setTimeout(() => handleYouTubeSearch(currentQuery), 0);
                      }
                    }
                  }}
                  className={`flex-shrink-0 px-4 sm:px-6 py-3 text-sm sm:text-base font-bold rounded-xl transition-all duration-300 whitespace-nowrap min-w-[110px] sm:min-w-0 ${
                    searchType === 'youtube'
                      ? 'bg-gradient-to-br from-red-400 via-red-500 to-rose-600 text-white shadow-lg shadow-red-500/50 scale-105 ring-2 ring-red-400/60 dark:ring-red-500/80'
                      : 'bg-gray-200/60 dark:bg-gray-700/80 text-gray-800 dark:text-gray-100 border-2 border-gray-300/50 dark:border-gray-600/50 shadow-md hover:bg-gray-300/80 dark:hover:bg-gray-600/90 hover:scale-105 hover:shadow-lg active:scale-100'
                  }`}
                >
                  📺 YouTube
                </button>
                <button
                  type='button'
                  onClick={() => {
                    setSearchType('bilibili');
                    // 清除之前的搜索状态
                    setBilibiliError(null);
                    setBilibiliResults(null);
                    setNetdiskResults(null);
                    setNetdiskError(null);
                    setNetdiskTotal(0);
                    setYoutubeResults(null);
                    setYoutubeError(null);
                    setTmdbActorResults(null);
                    setTmdbActorError(null);
                    // 如果是搜索模式且当前有搜索词，立即触发Bilibili搜索
                    if (bilibiliMode === 'search') {
                      const currentQuery = searchQuery.trim() || searchParams?.get('q');
                      if (currentQuery && showResults) {
                        setTimeout(() => handleBilibiliSearch(currentQuery), 0);
                      }
                    }
                  }}
                  className={`flex-shrink-0 px-4 sm:px-6 py-3 text-sm sm:text-base font-bold rounded-xl transition-all duration-300 whitespace-nowrap min-w-[110px] sm:min-w-0 ${
                    searchType === 'bilibili'
                      ? 'bg-gradient-to-br from-pink-400 via-pink-500 to-rose-600 text-white shadow-lg shadow-pink-500/50 scale-105 ring-2 ring-pink-400/60 dark:ring-pink-500/80'
                      : 'bg-gray-200/60 dark:bg-gray-700/80 text-gray-800 dark:text-gray-100 border-2 border-gray-300/50 dark:border-gray-600/50 shadow-md hover:bg-gray-300/80 dark:hover:bg-gray-600/90 hover:scale-105 hover:shadow-lg active:scale-100'
                  }`}
                >
                  📺 Bilibili
                </button>
                <button
                  type='button'
                  onClick={() => {
                    setSearchType('tmdb-actor');
                    // 清除之前的搜索状态
                    setTmdbActorError(null);
                    setTmdbActorResults(null);
                    setNetdiskResults(null);
                    setNetdiskError(null);
                    setNetdiskTotal(0);
                    setYoutubeResults(null);
                    setYoutubeError(null);
                    // 如果当前有搜索词，立即触发TMDB演员搜索
                    const currentQuery = searchQuery.trim() || searchParams?.get('q');
                    if (currentQuery && showResults) {
                      handleTmdbActorSearch(currentQuery, tmdbActorType, tmdbFilterState);
                    }
                  }}
                  className={`flex-shrink-0 px-4 sm:px-6 py-3 text-sm sm:text-base font-bold rounded-xl transition-all duration-300 whitespace-nowrap min-w-[110px] sm:min-w-0 ${
                    searchType === 'tmdb-actor'
                      ? 'bg-gradient-to-br from-purple-400 via-purple-500 to-violet-600 text-white shadow-lg shadow-purple-500/50 scale-105 ring-2 ring-purple-400/60 dark:ring-purple-500/80'
                      : 'bg-gray-200/60 dark:bg-gray-700/80 text-gray-800 dark:text-gray-100 border-2 border-gray-300/50 dark:border-gray-600/50 shadow-md hover:bg-gray-300/80 dark:hover:bg-gray-600/90 hover:scale-105 hover:shadow-lg active:scale-100'
                  }`}
                >
                  🎬 TMDB演员
                </button>
              </div>
            </div>
          </div>

          <form onSubmit={handleSearch} className='max-w-2xl mx-auto'>
            <div className='relative group'>
              {/* 搜索图标 - 增强动画 */}
              <Search className='absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400 dark:text-gray-500 transition-all duration-300 group-focus-within:text-green-500 dark:group-focus-within:text-green-400 group-focus-within:scale-110' />

              {/* 搜索框 - 美化版 */}
              <input
                id='searchInput'
                type='text'
                value={searchQuery}
                onChange={handleInputChange}
                onFocus={handleInputFocus}
                placeholder={searchType === 'catalog' ? '🎬 搜索电影、电视剧...' : searchType === 'netdisk' ? '💾 搜索网盘资源...' : searchType === 'youtube' ? '📺 搜索YouTube视频...' : searchType === 'bilibili' ? '📺 搜索Bilibili视频...' : '🎭 搜索演员姓名...'}
                autoComplete="off"
                className='w-full h-14 rounded-xl bg-white/90 py-4 pl-12 pr-14 text-sm text-gray-700 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-green-400 focus:bg-white border-2 border-gray-200/80 shadow-lg hover:shadow-xl focus:shadow-2xl focus:border-green-400 transition-all duration-300 dark:bg-gray-800/90 dark:text-gray-300 dark:placeholder-gray-500 dark:focus:bg-gray-800 dark:border-gray-700 dark:focus:border-green-500 backdrop-blur-sm'
              />

              {/* 清除按钮 - 美化版 */}
              {searchQuery && (
                <button
                  type='button'
                  onClick={() => {
                    setSearchQuery('');
                    setShowResults(false); // 隐藏搜索结果，显示搜索历史
                    setShowSuggestions(true); // 清空后显示搜索历史
                    document.getElementById('searchInput')?.focus();
                  }}
                  className='absolute right-4 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-full bg-gray-200/80 hover:bg-red-500 text-gray-500 hover:text-white transition-all duration-300 hover:scale-110 hover:rotate-90 dark:bg-gray-700/80 dark:text-gray-400 dark:hover:bg-red-600 shadow-sm hover:shadow-md'
                  aria-label='清除搜索内容'
                >
                  <X className='h-4 w-4' />
                </button>
              )}

              {/* 搜索建议 */}
              <SearchSuggestions
                query={searchQuery}
                isVisible={showSuggestions}
                onSelect={handleSuggestionSelect}
                onClose={() => setShowSuggestions(false)}
                onEnterKey={() => {
                  // 当用户按回车键时，使用搜索框的实际内容进行搜索
                  const trimmed = searchQuery.trim().replace(/\s+/g, ' ');
                  if (!trimmed) return;

                  // 回显搜索框
                  setSearchQuery(trimmed);
                  setShowResults(true);
                  setShowSuggestions(false);

                  router.push(`/browse?q=${encodeURIComponent(trimmed)}`);
                }}
              />
            </div>
          </form>
        </div>

        {/* 搜索结果或搜索历史 */}
        <div className='max-w-[95%] mx-auto mt-12 overflow-visible'>
          {showResults ||
           searchType === 'catalog' ||
           (searchType === 'youtube' && (youtubeMode === 'popular' || youtubeResults)) ||
           (searchType === 'bilibili' && (bilibiliMode === 'popular' || bilibiliResults)) ? (
            <section className='mb-12'>
              {searchType === 'catalog' ? (
                /* 本地目录检索结果 */
                <CatalogSearchPanel
                  query={trimmedQuery}
                  kind={searchParams?.get('kind') ?? ''}
                />
              ) : searchType === 'netdisk' ? (
                /* 网盘搜索结果 */
                <>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      资源搜索
                      {netdiskLoading && netdiskResourceType === 'netdisk' && (
                        <span className='ml-2 inline-block align-middle'>
                          <span className='inline-block h-3 w-3 border-2 border-gray-300 border-t-green-500 rounded-full animate-spin'></span>
                        </span>
                      )}
                    </h2>

                    {/* 资源类型切换器 */}
                    <div className='mt-3 flex items-center gap-2'>
                      <span className='text-sm text-gray-600 dark:text-gray-400'>资源类型：</span>
                      <div className='flex gap-2'>
                        <button
                          onClick={() => {
                            setNetdiskResourceType('netdisk');
                            setAcgError(null);
                            const currentQuery = searchQuery.trim() || searchParams?.get('q');
                            if (currentQuery) {
                              handleNetDiskSearch(currentQuery);
                            }
                          }}
                          className={`px-3 py-1.5 text-sm font-medium rounded-lg border transition-all ${
                            netdiskResourceType === 'netdisk'
                              ? 'bg-blue-500 text-white border-blue-500 shadow-md'
                              : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-700'
                          }`}
                        >
                          💾 网盘资源
                        </button>
                        <button
                          onClick={() => {
                            setNetdiskResourceType('acg');
                            setNetdiskResults(null);
                            setNetdiskError(null);
                            const currentQuery = searchQuery.trim() || searchParams?.get('q');
                            if (currentQuery) {
                              setAcgTriggerSearch(prev => !prev);
                            }
                          }}
                          className={`px-3 py-1.5 text-sm font-medium rounded-lg border transition-all ${
                            netdiskResourceType === 'acg'
                              ? 'bg-purple-500 text-white border-purple-500 shadow-md'
                              : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-700'
                          }`}
                        >
                          🎌 动漫磁力
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 根据资源类型显示不同的搜索结果 */}
                  {netdiskResourceType === 'netdisk' ? (
                    <NetDiskSearchResults
                      results={netdiskResults}
                      loading={netdiskLoading}
                      error={netdiskError}
                      total={netdiskTotal}
                    />
                  ) : (
                    <AcgSearch
                      keyword={searchQuery.trim() || searchParams?.get('q') || ''}
                      triggerSearch={acgTriggerSearch}
                      onError={(error) => setAcgError(error)}
                    />
                  )}
                </>
              ) : searchType === 'tmdb-actor' ? (
                /* TMDB演员搜索结果 */
                <>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      TMDB演员搜索结果
                      {tmdbActorLoading && (
                        <span className='ml-2 inline-block align-middle'>
                          <span className='inline-block h-3 w-3 border-2 border-gray-300 border-t-blue-500 rounded-full animate-spin'></span>
                        </span>
                      )}
                    </h2>

                    {/* 电影/电视剧类型选择器 */}
                    <div className='mt-3 flex items-center gap-2'>
                      <span className='text-sm text-gray-600 dark:text-gray-400'>类型：</span>
                      <div className='flex gap-2'>
                        {[
                          { key: 'movie', label: '电影' },
                          { key: 'tv', label: '电视剧' }
                        ].map((type) => (
                          <button
                            key={type.key}
                            onClick={() => {
                              setTmdbActorType(type.key as 'movie' | 'tv');
                              const currentQuery = searchQuery.trim() || searchParams?.get('q');
                              if (currentQuery) {
                                handleTmdbActorSearch(currentQuery, type.key as 'movie' | 'tv', tmdbFilterState);
                              }
                            }}
                            className={`px-3 py-1 text-sm rounded-full border transition-colors ${
                              tmdbActorType === type.key
                                ? 'bg-blue-500 text-white border-blue-500'
                                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-700'
                            }`}
                            disabled={tmdbActorLoading}
                          >
                            {type.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* TMDB筛选面板 */}
                    <div className='mt-4'>
                      <TMDBFilterPanel
                        contentType={tmdbActorType}
                        filters={tmdbFilterState}
                        onFiltersChange={(newFilterState) => {
                          setTmdbFilterState(newFilterState);
                          const currentQuery = searchQuery.trim() || searchParams?.get('q');
                          if (currentQuery) {
                            handleTmdbActorSearch(currentQuery, tmdbActorType, newFilterState);
                          }
                        }}
                        isVisible={tmdbFilterVisible}
                        onToggleVisible={() => setTmdbFilterVisible(!tmdbFilterVisible)}
                        resultCount={tmdbActorResults?.length || 0}
                      />
                    </div>
                  </div>

                  {tmdbActorError ? (
                    <div className='text-center py-8'>
                      <div className='text-red-500 mb-2'>{tmdbActorError}</div>
                      <button
                        onClick={() => {
                          const currentQuery = searchQuery.trim() || searchParams?.get('q');
                          if (currentQuery) {
                            handleTmdbActorSearch(currentQuery, tmdbActorType, tmdbFilterState);
                          }
                        }}
                        className='px-4 py-2 bg-red-100 hover:bg-red-200 text-red-700 rounded-lg transition-colors'
                      >
                        重试
                      </button>
                    </div>
                  ) : tmdbActorResults && tmdbActorResults.length > 0 ? (
                    <div className='grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
                      {tmdbActorResults.map((item, index) => (
                        <div key={item.id || index} className='w-full'>
                          <VideoCard
                            title={item.title}
                            poster={item.poster}
                            year={item.year}
                            rate={item.rate}
                            from='douban'
                            type={tmdbActorType}
                          />
                        </div>
                      ))}
                    </div>
                  ) : !tmdbActorLoading ? (
                    <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                      未找到相关演员作品
                    </div>
                  ) : null}
                </>
              ) : searchType === 'youtube' ? (
                /* YouTube搜索结果 */
                <>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      {youtubeMode === 'search' ? 'YouTube搜索' : '🔥 YouTube热门推荐'}
                      {(youtubeLoading || isLoadingYoutubePopular) && (
                        <span className='ml-2 inline-block align-middle'>
                          <span className='inline-block h-3 w-3 border-2 border-gray-300 border-t-red-500 rounded-full animate-spin'></span>
                        </span>
                      )}
                    </h2>

                    {/* YouTube模式切换 */}
                    <div className='mt-3 flex items-center gap-2'>
                      <div className='inline-flex items-center bg-gray-100 dark:bg-gray-800 rounded-lg p-1 space-x-1'>
                        <button
                          type='button'
                          onClick={() => {
                            setYoutubeMode('search');
                            setYoutubeError(null);
                            setYoutubeWarning(null);
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            youtubeMode === 'search'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔍 搜索
                        </button>
                        <button
                          type='button'
                          onClick={() => {
                            setYoutubeMode('popular');
                            setYoutubeResults(null);
                            setYoutubeError(null);
                            setYoutubeWarning(null);
                            // 如果还没加载地区列表，立即加载
                            if (youtubeRegions.length === 0) {
                              fetchYoutubeRegions();
                            }
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            youtubeMode === 'popular'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔥 热门推荐
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* YouTube内容区域 */}
                  {youtubeMode === 'search' ? (
                    /* 搜索模式 */
                    <>
                      {/* 内容类型选择器 */}
                      <div className='mt-3 flex flex-wrap gap-2'>
                        {[
                          { key: 'all', label: '全部' },
                          { key: 'music', label: '音乐' },
                          { key: 'movie', label: '电影' },
                          { key: 'educational', label: '教育' },
                          { key: 'gaming', label: '游戏' },
                          { key: 'sports', label: '体育' },
                          { key: 'news', label: '新闻' }
                        ].map((type) => (
                          <button
                            key={type.key}
                            onClick={() => {
                              setYoutubeContentType(type.key as any);
                              const currentQuery = searchQuery.trim() || searchParams?.get('q');
                              if (currentQuery) {
                                handleYouTubeSearch(currentQuery, type.key as any, youtubeSortOrder);
                              }
                            }}
                            className={`px-3 py-1 text-sm rounded-full border transition-colors ${
                              youtubeContentType === type.key
                                ? 'bg-red-500 text-white border-red-500'
                                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:bg-gray-700'
                            }`}
                            disabled={youtubeLoading}
                          >
                            {type.label}
                          </button>
                        ))}
                      </div>
                      
                      {/* 排序选择器 */}
                      <div className='mt-3 flex items-center gap-3'>
                        <span className='text-sm text-gray-600 dark:text-gray-400'>排序：</span>
                        <div className='flex flex-wrap gap-2'>
                          {[
                            { key: 'relevance', label: '相关性' },
                            { key: 'date', label: '最新发布', icon: '🕒' },
                            { key: 'viewCount', label: '观看次数', icon: '👀' },
                            { key: 'rating', label: '评分', icon: '⭐' },
                            { key: 'title', label: '标题', icon: '🔤' }
                          ].map((sort) => (
                            <button
                              key={sort.key}
                              onClick={() => {
                                setYoutubeSortOrder(sort.key as any);
                                const currentQuery = searchQuery.trim() || searchParams?.get('q');
                                if (currentQuery) {
                                  handleYouTubeSearch(currentQuery, youtubeContentType, sort.key as any);
                                }
                              }}
                              className={`px-2 py-1 text-xs rounded border transition-colors flex items-center gap-1 ${
                                youtubeSortOrder === sort.key
                                  ? 'bg-blue-500 text-white border-blue-500'
                                  : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-400 dark:border-gray-600 dark:hover:bg-gray-700'
                              }`}
                              disabled={youtubeLoading}
                            >
                              {sort.icon && <span>{sort.icon}</span>}
                              <span>{sort.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      
                      {/* 警告信息显示 */}
                      {youtubeWarning && (
                        <div className='mb-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg dark:bg-yellow-900/20 dark:border-yellow-800'>
                          <div className='flex items-center text-yellow-800 dark:text-yellow-200'>
                            <svg className='w-4 h-4 mr-2' fill='currentColor' viewBox='0 0 20 20'>
                              <path fillRule='evenodd' d='M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z' clipRule='evenodd' />
                            </svg>
                            <span className='text-sm'>{youtubeWarning}</span>
                          </div>
                        </div>
                      )}
                      
                      {youtubeError ? (
                        <div className='text-center py-8'>
                          <div className='text-red-500 mb-2'>{youtubeError}</div>
                          <button
                            onClick={() => {
                              const currentQuery = searchQuery.trim() || searchParams?.get('q');
                              if (currentQuery) {
                                handleYouTubeSearch(currentQuery, youtubeContentType, youtubeSortOrder);
                              }
                            }}
                            className='px-4 py-2 bg-red-100 hover:bg-red-200 text-red-700 rounded-lg transition-colors'
                          >
                            重试
                          </button>
                        </div>
                      ) : youtubeResults && youtubeResults.length > 0 ? (
                        <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'>
                          {youtubeResults.map((video, index) => (
                            <YouTubeVideoCard key={video.videoId || index} video={video} />
                          ))}
                        </div>
                      ) : !youtubeLoading ? (
                        <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                          在上方搜索框输入关键词
                          <br />
                          开始搜索YouTube视频
                        </div>
                      ) : null}
                    </>
                  ) : (
                    /* 热门推荐模式 */
                    <>
                      {/* 地区选择器 */}
                      <div className='mt-3 mb-4'>
                        <label className='block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
                          选择地区：
                        </label>
                        <Select
                          value={youtubeRegions.find(r => r.id === youtubeRegion) ? { value: youtubeRegion, label: youtubeRegions.find(r => r.id === youtubeRegion)!.name } : null}
                          onChange={(option) => {
                            if (option) {
                              setYoutubeRegion(option.value);
                            }
                          }}
                          options={youtubeRegions
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map((region) => ({
                              value: region.id,
                              label: region.name
                            }))}
                          isDisabled={isLoadingYoutubePopular}
                          isSearchable={true}
                          placeholder='搜索或选择地区...'
                          noOptionsMessage={() => '未找到匹配的地区'}
                          className='max-w-md'
                          classNamePrefix='react-select'
                          styles={{
                            control: (base, state) => ({
                              ...base,
                              borderColor: state.isFocused ? '#ef4444' : '#d1d5db',
                              boxShadow: state.isFocused ? '0 0 0 2px rgba(239, 68, 68, 0.2)' : 'none',
                              '&:hover': {
                                borderColor: '#ef4444'
                              }
                            }),
                            option: (base, state) => ({
                              ...base,
                              backgroundColor: state.isSelected ? '#ef4444' : state.isFocused ? '#fee2e2' : 'white',
                              color: state.isSelected ? 'white' : '#1f2937',
                              '&:active': {
                                backgroundColor: '#ef4444'
                              }
                            })
                          }}
                        />
                      </div>

                      {/* 警告信息显示 */}
                      {youtubePopularWarning && (
                        <div className='mb-4 p-3 bg-yellow-50 border border-yellow-200 rounded-lg dark:bg-yellow-900/20 dark:border-yellow-800'>
                          <div className='flex items-center text-yellow-800 dark:text-yellow-200'>
                            <svg className='w-4 h-4 mr-2' fill='currentColor' viewBox='0 0 20 20'>
                              <path fillRule='evenodd' d='M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z' clipRule='evenodd' />
                            </svg>
                            <span className='text-sm'>{youtubePopularWarning}</span>
                          </div>
                        </div>
                      )}

                      {/* 错误信息显示 */}
                      {youtubePopularError ? (
                        <div className='text-center py-8'>
                          <div className='text-red-500 mb-2'>{youtubePopularError.message || '加载失败'}</div>
                          <button
                            onClick={() => refetchYoutubePopular()}
                            className='px-4 py-2 bg-red-100 hover:bg-red-200 text-red-700 rounded-lg transition-colors'
                          >
                            重试
                          </button>
                        </div>
                      ) : youtubePopular && youtubePopular.length > 0 ? (
                        <>
                          <div className='mb-3 text-sm text-gray-500 dark:text-gray-400'>
                            当前显示 {youtubeRegions.find(r => r.id === youtubeRegion)?.name || youtubeRegion} 的热门视频
                          </div>
                          <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'>
                            {youtubePopular.map((video, index) => (
                              <YouTubeVideoCard key={video.id || index} video={video} />
                            ))}
                          </div>

                          {/* 加载更多按钮 */}
                          {hasNextYoutubePopular && (
                            <div className='mt-6 text-center'>
                              <button
                                onClick={() => fetchNextYoutubePopular()}
                                disabled={isFetchingNextYoutubePopular}
                                className='relative px-8 py-4 rounded-2xl bg-gradient-to-r from-red-50 via-pink-50 to-rose-50 dark:from-red-900/20 dark:via-pink-900/20 dark:to-rose-900/20 border border-red-200/50 dark:border-red-700/50 shadow-lg backdrop-blur-sm overflow-hidden hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed'
                              >
                                {isFetchingNextYoutubePopular ? (
                                  <>
                                    <div className='absolute inset-0 bg-gradient-to-r from-red-400/10 via-pink-400/10 to-rose-400/10 animate-pulse'></div>
                                    <div className='relative flex items-center gap-3 justify-center'>
                                      <div className='relative'>
                                        <div className='animate-spin rounded-full h-6 w-6 border-[3px] border-red-200 dark:border-red-800'></div>
                                        <div className='absolute inset-0 animate-spin rounded-full h-6 w-6 border-[3px] border-transparent border-t-red-500 dark:border-t-red-400'></div>
                                      </div>
                                      <div className='flex items-center gap-1'>
                                        <span className='text-sm font-medium text-gray-700 dark:text-gray-300'>加载中</span>
                                        <span className='flex gap-0.5'>
                                          <span className='animate-bounce' style={{ animationDelay: '0ms' }}>.</span>
                                          <span className='animate-bounce' style={{ animationDelay: '150ms' }}>.</span>
                                          <span className='animate-bounce' style={{ animationDelay: '300ms' }}>.</span>
                                        </span>
                                      </div>
                                    </div>
                                  </>
                                ) : (
                                  <span className='text-sm font-medium text-gray-700 dark:text-gray-300'>👆 点我加载更多</span>
                                )}
                              </button>
                            </div>
                          )}
                        </>
                      ) : !isLoadingYoutubePopular ? (
                        <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                          暂无热门推荐内容
                        </div>
                      ) : null}
                    </>
                  )}
                </>
              ) : searchType === 'bilibili' ? (
                /* Bilibili搜索结果 */
                <>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      {bilibiliMode === 'search' ? 'Bilibili搜索' : '🔥 Bilibili热门推荐'}
                      {(bilibiliLoading || isLoadingBilibiliPopular) && (
                        <span className='ml-2 inline-block align-middle'>
                          <span className='inline-block h-3 w-3 border-2 border-gray-300 border-t-pink-500 rounded-full animate-spin'></span>
                        </span>
                      )}
                    </h2>

                    {/* Bilibili模式切换 */}
                    <div className='mt-3 flex items-center gap-2'>
                      <div className='inline-flex items-center bg-gray-100 dark:bg-gray-800 rounded-lg p-1 space-x-1'>
                        <button
                          type='button'
                          onClick={() => {
                            setBilibiliMode('search');
                            setBilibiliError(null);
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            bilibiliMode === 'search'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔍 搜索
                        </button>
                        <button
                          type='button'
                          onClick={() => {
                            setBilibiliMode('popular');
                            setBilibiliResults(null);
                            setBilibiliError(null);
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            bilibiliMode === 'popular'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔥 热门推荐
                        </button>
                      </div>
                    </div>

                    {/* 视频/番剧/UP主切换 - 仅搜索结果显示 */}
                    {bilibiliResults && (
                      <div className='mt-3 flex items-center gap-2'>
                        <div className='inline-flex items-center bg-gray-100 dark:bg-gray-800 rounded-lg p-1 space-x-1'>
                          <button
                            type='button'
                            onClick={() => setBilibiliTab('video')}
                            className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                              bilibiliTab === 'video'
                                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                            }`}
                          >
                            📹 视频
                          </button>
                          <button
                            type='button'
                            onClick={() => setBilibiliTab('bangumi')}
                            className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                              bilibiliTab === 'bangumi'
                                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                            }`}
                          >
                            🎬 番剧
                          </button>
                          <button
                            type='button'
                            onClick={() => setBilibiliTab('upuser')}
                            className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                              bilibiliTab === 'upuser'
                                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                                : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                            }`}
                          >
                            👤 UP主
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Bilibili错误提示 */}
                  {bilibiliError && (
                    <div className='mb-4 p-4 bg-red-50 border border-red-200 rounded-lg dark:bg-red-900/20 dark:border-red-800'>
                      <div className='flex items-center text-red-800 dark:text-red-200'>
                        <svg className='w-5 h-5 mr-2' fill='currentColor' viewBox='0 0 20 20'>
                          <path fillRule='evenodd' d='M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z' clipRule='evenodd' />
                        </svg>
                        <span>{bilibiliError}</span>
                      </div>
                    </div>
                  )}

                  {/* Bilibili结果展示 */}
                  {bilibiliMode === 'search' ? (
                    // 搜索模式
                    bilibiliResults && bilibiliResults.length > 0 ? (
                      <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4'>
                        {bilibiliResults
                          .filter((item: any) => item.type === bilibiliTab)
                          .map((item: any, index: number) => {
                            if (item.type === 'upuser') {
                              return <BilibiliUpuserCard key={`upuser-${item.mid}-${index}`} upuser={item} />;
                            } else {
                              return <BilibiliVideoCard key={`${item.type}-${item.bvid || item.season_id}-${index}`} video={item} />;
                            }
                          })}
                      </div>
                    ) : bilibiliResults && bilibiliResults.length === 0 ? (
                      <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                        未找到相关Bilibili内容
                      </div>
                    ) : !bilibiliLoading ? (
                      <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                        在上方搜索框输入关键词
                        <br />
                        开始搜索Bilibili视频和番剧
                      </div>
                    ) : null
                  ) : (
                    // 热门推荐模式
                    bilibiliPopular && bilibiliPopular.length > 0 ? (
                      <>
                        <div className='mb-3 text-sm text-gray-500 dark:text-gray-400'>
                          当前显示Bilibili热门视频
                        </div>
                        <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4'>
                          {bilibiliPopular.map((video: any, index: number) => (
                            <BilibiliVideoCard key={`popular-${video.bvid}-${index}`} video={video} />
                          ))}
                        </div>
                      </>
                    ) : !isLoadingBilibiliPopular ? (
                      <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                        暂无热门推荐内容
                      </div>
                    ) : null
                  )}
                </>
              ) : null}
            </section>
          ) : (
            /* 搜索历史或YouTube无搜索状态 */
            <>
              {/* 搜索历史 - 优先显示 */}
              {searchHistory.length > 0 && (
                <section className='mb-12'>
                  <h2 className='mb-4 text-xl font-bold text-gray-800 text-left dark:text-gray-200'>
                    搜索历史
                    {searchHistory.length > 0 && (
                      <button
                        onClick={() => {
                          clearSearchHistory(); // 事件监听会自动更新界面
                        }}
                        className='ml-3 text-sm text-gray-500 hover:text-red-500 transition-colors dark:text-gray-400 dark:hover:text-red-500'
                      >
                        清空
                      </button>
                    )}
                  </h2>
                  <div className='flex flex-wrap gap-2'>
                    {searchHistory.map((item) => (
                      <div key={item} className='relative group'>
                        <button
                          onClick={() => {
                            setSearchQuery(item);
                            router.push(
                              `/browse?q=${encodeURIComponent(item.trim())}`
                            );
                          }}
                          className='px-4 py-2 bg-gray-500/10 hover:bg-gray-300 rounded-full text-sm text-gray-700 transition-colors duration-200 dark:bg-gray-700/50 dark:hover:bg-gray-600 dark:text-gray-300'
                        >
                          {item}
                        </button>
                        {/* 删除按钮 */}
                        <button
                          aria-label='删除搜索历史'
                          onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            deleteSearchHistory(item); // 事件监听会自动更新界面
                          }}
                          className='absolute -top-1 -right-1 w-4 h-4 opacity-0 group-hover:opacity-100 bg-gray-400 hover:bg-red-500 text-white rounded-full flex items-center justify-center text-[10px] transition-colors'
                        >
                          <X className='w-3 h-3' />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* YouTube特殊模式显示 - 在搜索历史之后 */}
              {(searchType as string) === 'youtube' && (
                <section className='mb-12'>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      YouTube视频
                    </h2>

                    {/* YouTube模式切换 */}
                    <div className='mt-3 flex items-center gap-2'>
                      <div className='inline-flex items-center bg-gray-100 dark:bg-gray-800 rounded-lg p-1 space-x-1'>
                        <button
                          type='button'
                          onClick={() => {
                            setYoutubeMode('search');
                            setYoutubeError(null);
                            setYoutubeWarning(null);
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            youtubeMode === 'search'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔍 搜索视频
                        </button>
                        <button
                          type='button'
                          onClick={() => {
                            setYoutubeMode('popular');
                            setYoutubeResults(null);
                            setYoutubeError(null);
                            setYoutubeWarning(null);
                            // 加载地区列表
                            if (youtubeRegions.length === 0) {
                              fetchYoutubeRegions();
                            }
                          }}
                          className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                            youtubeMode === 'popular'
                              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-sm'
                              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                          }`}
                        >
                          🔥 热门推荐
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* YouTube内容区域 */}
                  {youtubeMode === 'search' ? (
                    /* 搜索模式提示 */
                    <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                      <div className='mb-4'>
                        <svg className='w-16 h-16 mx-auto text-gray-300 dark:text-gray-600' fill='currentColor' viewBox='0 0 20 20'>
                          <path fillRule='evenodd' d='M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z' clipRule='evenodd' />
                        </svg>
                      </div>
                      <p className='text-lg mb-2'>在上方搜索框输入关键词</p>
                      <p className='text-sm'>开始搜索YouTube视频</p>
                    </div>
                  ) : (
                    /* 热门推荐模式提示 */
                    <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                      <div className='mb-4'>
                        <svg className='w-16 h-16 mx-auto text-gray-300 dark:text-gray-600' fill='currentColor' viewBox='0 0 20 20'>
                          <path fillRule='evenodd' d='M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z' clipRule='evenodd' />
                        </svg>
                      </div>
                      <p className='text-lg mb-2'>点击上方"热门推荐"按钮</p>
                      <p className='text-sm'>查看YouTube热门视频</p>
                    </div>
                  )}
                </section>
              )}

              {/* Bilibili特殊模式显示 - 在搜索历史之后 */}
              {(searchType as string) === 'bilibili' && (
                <section className='mb-12'>
                  <div className='mb-4'>
                    <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                      Bilibili视频
                    </h2>
                  </div>

                  {/* 搜索提示 */}
                  <div className='text-center text-gray-500 py-8 dark:text-gray-400'>
                    <div className='mb-4'>
                      <svg className='w-16 h-16 mx-auto text-gray-300 dark:text-gray-600' fill='currentColor' viewBox='0 0 20 20'>
                        <path fillRule='evenodd' d='M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z' clipRule='evenodd' />
                      </svg>
                    </div>
                    <p className='text-lg mb-2'>在上方搜索框输入关键词</p>
                    <p className='text-sm'>开始搜索Bilibili视频和番剧</p>
                  </div>
                </section>
              )}

            </>
          )}
        </div>
      </div>

      {/* 返回顶部悬浮按钮 */}
      <button
        onClick={scrollToTop}
        className={`fixed bottom-20 right-6 md:bottom-6 z-50 w-12 h-12 bg-green-500 hover:bg-green-600 text-white rounded-full shadow-lg hover:shadow-xl transition-all duration-300 flex items-center justify-center ${showBackToTop
          ? 'opacity-100 translate-y-0'
          : 'opacity-0 translate-y-4 pointer-events-none'
          }`}
        aria-label='返回顶部'
      >
        <ChevronUp className='w-6 h-6' />
      </button>
    </PageLayout>
  );
}

export default function SearchPage() {
  return (
    <Suspense>
      <SearchPageClient />
    </Suspense>
  );
}
