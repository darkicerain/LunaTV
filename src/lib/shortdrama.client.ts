/* eslint-disable no-console */

import {
  getCache,
  getCacheKey,
  setCache,
  SHORTDRAMA_CACHE_EXPIRE,
} from './shortdrama-cache';
import { ShortDramaCategory, ShortDramaItem } from './types';

// 🔄 请求去重：存储正在进行的请求
const pendingRequests = new Map<string, Promise<any>>();

// 获取API基础URL - 统一使用内部 API 代理避免 CORS 问题
const getApiBase = () => {
  // 所有请求都通过内部 API 代理
  return '/api/shortdrama';
};

// 获取短剧分类列表
export async function getShortDramaCategories(): Promise<ShortDramaCategory[]> {
  // scope 用于让旧版本（按 type_id）的本地缓存自动失效
  const cacheKey = getCacheKey('categories', { scope: 'canonical' });

  try {
    // 检查缓存
    const cached = await getCache(cacheKey);
    if (cached) {
      return cached;
    }

    // 🔄 请求去重
    const pendingKey = `categories-${cacheKey}`;
    if (pendingRequests.has(pendingKey)) {
      console.log('短剧分类请求去重');
      return pendingRequests.get(pendingKey)!;
    }

    const requestPromise = (async () => {
      // 🕐 超时保护：30秒后自动清理
      const timeoutId = setTimeout(() => {
        pendingRequests.delete(pendingKey);
        console.warn('短剧分类请求超时');
      }, 30000);

      try {
        // 使用内部 API 代理
        const apiUrl = `${getApiBase()}/categories`;

        const response = await fetch(apiUrl);

        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        const data = await response.json();

        // 内部 API 已经处理好格式
        const result: ShortDramaCategory[] = data;

        // 只缓存非空结果，避免缓存错误/空数据
        if (Array.isArray(result) && result.length > 0) {
          await setCache(cacheKey, result, SHORTDRAMA_CACHE_EXPIRE.categories);
        }
        clearTimeout(timeoutId);
        return result;
      } finally {
        clearTimeout(timeoutId);
        pendingRequests.delete(pendingKey);
      }
    })();

    pendingRequests.set(pendingKey, requestPromise);
    return requestPromise;
  } catch (error) {
    console.error('获取短剧分类失败:', error);
    return [];
  }
}

// 获取推荐短剧列表
export async function getRecommendedShortDramas(
  category?: string,
  size = 10,
): Promise<ShortDramaItem[]> {
  const cacheKey = getCacheKey('recommends', { category, size });

  try {
    // 检查缓存
    const cached = await getCache(cacheKey);
    if (cached) {
      return cached;
    }

    // 使用内部 API 代理
    const params = new URLSearchParams();
    if (category) params.append('category', category);
    params.append('size', size.toString());
    const apiUrl = `${getApiBase()}/recommend?${params.toString()}`;

    const response = await fetch(apiUrl);

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const result = await response.json();

    // 只缓存非空结果，避免缓存错误/空数据
    if (Array.isArray(result) && result.length > 0) {
      await setCache(cacheKey, result, SHORTDRAMA_CACHE_EXPIRE.recommends);
    }
    return result;
  } catch (error) {
    console.error('获取推荐短剧失败:', error);
    return [];
  }
}

// 获取分类短剧列表（分页）
export async function getShortDramaList(
  category: string,
  page = 1,
  size = 20,
): Promise<{ list: ShortDramaItem[]; hasMore: boolean }> {
  const cacheKey = getCacheKey('lists', { category, page, size });

  try {
    // 检查缓存
    const cached = await getCache(cacheKey);
    if (cached) {
      return cached;
    }

    // 🔄 请求去重
    const pendingKey = `list-${cacheKey}`;
    if (pendingRequests.has(pendingKey)) {
      console.log(`短剧列表请求去重: ${category}/${page}`);
      return pendingRequests.get(pendingKey)!;
    }

    const requestPromise = (async () => {
      // 🕐 超时保护：30秒后自动清理
      const timeoutId = setTimeout(() => {
        pendingRequests.delete(pendingKey);
        console.warn(`短剧列表请求超时: ${category}/${page}`);
      }, 30000);

      try {
        // 使用内部 API 代理
        const apiUrl = `${getApiBase()}/list?category=${encodeURIComponent(category)}&page=${page}&size=${size}`;

        const response = await fetch(apiUrl);

        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();

        // 只缓存非空结果，避免缓存错误/空数据
        if (
          result.list &&
          Array.isArray(result.list) &&
          result.list.length > 0
        ) {
          const cacheTime =
            page === 1
              ? SHORTDRAMA_CACHE_EXPIRE.lists * 2
              : SHORTDRAMA_CACHE_EXPIRE.lists;
          await setCache(cacheKey, result, cacheTime);
        }
        clearTimeout(timeoutId);
        return result;
      } finally {
        clearTimeout(timeoutId);
        pendingRequests.delete(pendingKey);
      }
    })();

    pendingRequests.set(pendingKey, requestPromise);
    return requestPromise;
  } catch (error) {
    console.error('获取短剧列表失败:', error);
    return { list: [], hasMore: false };
  }
}