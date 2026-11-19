import { getConfig } from '@/lib/config';

/**
 * 站点展示配置 + 注入到 window.RUNTIME_CONFIG 的运行时配置。
 * 原先内联在根 layout 中；拆分后台布局后，根 layout 只需要 runtimeConfig，
 * 前台 layout 需要 siteName/announcement，因此提取为共享模块（getConfig 自带内存缓存）。
 */

const DEFAULT_ANNOUNCEMENT =
  '本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。';

export interface CustomCategory {
  name: string;
  type: 'movie' | 'tv';
  query: string;
}

export interface SiteRuntimeConfig {
  runtimeConfig: Record<string, unknown>;
  siteName: string;
  announcement: string;
  customCategories: CustomCategory[];
}

export async function getSiteRuntimeConfig(): Promise<SiteRuntimeConfig> {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';

  let siteName = process.env.NEXT_PUBLIC_SITE_NAME || 'MoonTV';
  let announcement = process.env.ANNOUNCEMENT || DEFAULT_ANNOUNCEMENT;

  let doubanProxyType = process.env.NEXT_PUBLIC_DOUBAN_PROXY_TYPE || 'direct';
  let doubanProxy = process.env.NEXT_PUBLIC_DOUBAN_PROXY || '';
  let doubanImageProxyType =
    process.env.NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE || 'server';
  let doubanImageProxy = process.env.NEXT_PUBLIC_DOUBAN_IMAGE_PROXY || '';
  let disableYellowFilter =
    process.env.NEXT_PUBLIC_DISABLE_YELLOW_FILTER === 'true';
  let fluidSearch = process.env.NEXT_PUBLIC_FLUID_SEARCH !== 'false';
  let enableWebLive = false;
  let customAdFilterVersion = 0;
  let aiRecommendEnabled = false;
  let embyEnabled = false;
  let videoProxyEnabled = false;
  let videoProxyUrl = '';
  let showAdultContent = false;
  let customCategories = [] as CustomCategory[];

  if (storageType !== 'localstorage') {
    const config = await getConfig();
    siteName = config.SiteConfig.SiteName;
    announcement = config.SiteConfig.Announcement;

    doubanProxyType = config.SiteConfig.DoubanProxyType;
    doubanProxy = config.SiteConfig.DoubanProxy;
    doubanImageProxyType = config.SiteConfig.DoubanImageProxyType;
    doubanImageProxy = config.SiteConfig.DoubanImageProxy;
    disableYellowFilter = config.SiteConfig.DisableYellowFilter;
    customCategories = config.CustomCategories.filter(
      (category) => !category.disabled
    ).map((category) => ({
      name: category.name || '',
      type: category.type,
      query: category.query,
    }));
    fluidSearch = config.SiteConfig.FluidSearch;
    enableWebLive = config.SiteConfig.EnableWebLive ?? false;
    customAdFilterVersion = config.SiteConfig?.CustomAdFilterVersion || 0;
    aiRecommendEnabled = config.AIRecommendConfig?.enabled ?? false;
    // 检查是否启用了 Emby 功能（支持多源）
    embyEnabled = !!(
      config.EmbyConfig?.Sources &&
      config.EmbyConfig.Sources.length > 0 &&
      config.EmbyConfig.Sources.some((s) => s.enabled && s.ServerURL)
    );
    videoProxyEnabled = config.VideoProxyConfig?.enabled ?? false;
    videoProxyUrl = config.VideoProxyConfig?.proxyUrl || '';
    showAdultContent = !!config.SiteConfig.ShowAdultContent;
  }

  const runtimeConfig = {
    STORAGE_TYPE: storageType,
    DOUBAN_PROXY_TYPE: doubanProxyType,
    DOUBAN_PROXY: doubanProxy,
    DOUBAN_IMAGE_PROXY_TYPE: doubanImageProxyType,
    DOUBAN_IMAGE_PROXY: doubanImageProxy,
    BANGUMI_IMAGE_PROXY_TYPE: process.env.NEXT_PUBLIC_BANGUMI_IMAGE_PROXY_TYPE || 'server',
    BANGUMI_IMAGE_PROXY: process.env.NEXT_PUBLIC_BANGUMI_IMAGE_PROXY || '',
    DISABLE_YELLOW_FILTER: disableYellowFilter,
    CUSTOM_CATEGORIES: customCategories,
    FLUID_SEARCH: fluidSearch,
    ENABLE_WEB_LIVE: enableWebLive,
    // 站点级成人内容开关：前台导航据此显示"成人"入口（CATALOG_DECISIONS §15）
    SHOW_ADULT_CONTENT: showAdultContent,
    CUSTOM_AD_FILTER_VERSION: customAdFilterVersion,
    AI_RECOMMEND_ENABLED: aiRecommendEnabled,
    EMBY_ENABLED: embyEnabled,
    PRIVATE_LIBRARY_ENABLED: embyEnabled,
    VIDEO_PROXY_ENABLED: videoProxyEnabled,
    VIDEO_PROXY_URL: videoProxyUrl,
    // 禁用预告片：Vercel 自动检测，或用户手动设置 DISABLE_HERO_TRAILER=true
    DISABLE_HERO_TRAILER: process.env.VERCEL === '1' || process.env.DISABLE_HERO_TRAILER === 'true',
  };

  return { runtimeConfig, siteName, announcement, customCategories };
}

/** 仅取站点名，用于 metadata（避免未登录/无权限页面做完整配置计算） */
export async function getSiteName(): Promise<string> {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return process.env.NEXT_PUBLIC_SITE_NAME || 'MoonTV';
  }
  const config = await getConfig();
  return config.SiteConfig.SiteName;
}
