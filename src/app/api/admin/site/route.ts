/* eslint-disable no-console */

import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';

import { type AdminConfig,DEFAULT_CRON_CONFIG } from '@/lib/admin.types';
import { getAuthInfoFromCookie } from '@/lib/auth';
import { clearConfigCache, getConfig } from '@/lib/config';
import { isValidCronExpression } from '@/lib/cron-schedule';
import { db } from '@/lib/db';

export const runtime = 'nodejs';

/** 后台提交的 Cron 配置（可能只含部分字段，缺省沿用已存值或默认值） */
type CronConfigPayload = Partial<NonNullable<AdminConfig['CronConfig']>>;

export async function POST(request: NextRequest) {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return NextResponse.json(
      {
        error: '不支持本地存储进行管理员配置',
      },
      { status: 400 }
    );
  }

  try {
    const body = await request.json();

    const authInfo = getAuthInfoFromCookie(request);
    if (!authInfo || !authInfo.username) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const username = authInfo.username;

    const {
      SiteName,
      Announcement,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      DoubanProxyType,
      DoubanProxy,
      DoubanImageProxyType,
      DoubanImageProxy,
      BangumiApiType,
      BangumiApiProxy,
      BangumiImageProxyType,
      BangumiImageProxy,
      DisableYellowFilter,
      ShowAdultContent,
      FluidSearch,
      EnableWebLive,
      EnablePuppeteer,
      DoubanCookies,
      TMDBApiKey,
      TMDBLanguage,
      EnableTMDBActorSearch,
      cronConfig,
    } = body as {
      SiteName: string;
      Announcement: string;
      SearchDownstreamMaxPage: number;
      SiteInterfaceCacheTime: number;
      DoubanProxyType: string;
      DoubanProxy: string;
      DoubanImageProxyType: string;
      DoubanImageProxy: string;
      BangumiApiType?: string;
      BangumiApiProxy?: string;
      BangumiImageProxyType?: string;
      BangumiImageProxy?: string;
      DisableYellowFilter: boolean;
      ShowAdultContent: boolean;
      FluidSearch: boolean;
      EnableWebLive: boolean;
      EnablePuppeteer: boolean;
      DoubanCookies?: string;
      TMDBApiKey?: string;
      TMDBLanguage?: string;
      EnableTMDBActorSearch?: boolean;
      cronConfig?: CronConfigPayload;
    };

    // 参数校验
    if (
      typeof SiteName !== 'string' ||
      typeof Announcement !== 'string' ||
      typeof SearchDownstreamMaxPage !== 'number' ||
      typeof SiteInterfaceCacheTime !== 'number' ||
      typeof DoubanProxyType !== 'string' ||
      typeof DoubanProxy !== 'string' ||
      typeof DoubanImageProxyType !== 'string' ||
      typeof DoubanImageProxy !== 'string' ||
      typeof DisableYellowFilter !== 'boolean' ||
      typeof FluidSearch !== 'boolean' ||
      typeof EnablePuppeteer !== 'boolean'
    ) {
      return NextResponse.json({ error: '参数格式错误' }, { status: 400 });
    }

    if (cronConfig?.schedule !== undefined && !isValidCronExpression(cronConfig.schedule)) {
      return NextResponse.json(
        { error: '定时任务表达式无效，需为 5 段 cron（分 时 日 月 周），如 "0 1 * * *"' },
        { status: 400 }
      );
    }

    const adminConfig = await getConfig();

    // 权限校验
    if (username !== process.env.USERNAME) {
      // 管理员
      const user = adminConfig.UserConfig.Users.find(
        (u) => u.username === username
      );
      if (!user || user.role !== 'admin' || user.banned) {
        return NextResponse.json({ error: '权限不足' }, { status: 401 });
      }
    }

    // 更新缓存中的站点设置，保留现有的自定义去广告配置
    adminConfig.SiteConfig = {
      ...adminConfig.SiteConfig, // 保留所有现有字段
      SiteName,
      Announcement,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      DoubanProxyType,
      DoubanProxy,
      DoubanImageProxyType,
      DoubanImageProxy,
      BangumiApiType: BangumiApiType || 'server',
      BangumiApiProxy: BangumiApiProxy || '',
      BangumiImageProxyType: BangumiImageProxyType || 'server',
      BangumiImageProxy: BangumiImageProxy || '',
      DisableYellowFilter,
      ShowAdultContent,
      FluidSearch,
      EnableWebLive: EnableWebLive ?? false,
      TMDBApiKey: TMDBApiKey || '',
      TMDBLanguage: TMDBLanguage || 'zh-CN',
      EnableTMDBActorSearch: EnableTMDBActorSearch || false,
    };

    // 更新豆瓣配置
    if (!adminConfig.DoubanConfig) {
      adminConfig.DoubanConfig = {
        enablePuppeteer: false,
      };
    }
    adminConfig.DoubanConfig.enablePuppeteer = EnablePuppeteer;
    adminConfig.DoubanConfig.cookies = DoubanCookies || undefined;

    // 更新 Cron 配置
    if (cronConfig) {
      // 逐字段合并：未提交的字段沿用已存值（再退回默认值），
      // 避免新增的 Cron 字段被旧接口签名覆盖丢失
      const prev = adminConfig.CronConfig;
      adminConfig.CronConfig = {
        enableAutoRefresh:
          cronConfig.enableAutoRefresh ?? prev?.enableAutoRefresh ?? DEFAULT_CRON_CONFIG.enableAutoRefresh,
        maxRecordsPerRun:
          cronConfig.maxRecordsPerRun ?? prev?.maxRecordsPerRun ?? DEFAULT_CRON_CONFIG.maxRecordsPerRun,
        onlyRefreshRecent:
          cronConfig.onlyRefreshRecent ?? prev?.onlyRefreshRecent ?? DEFAULT_CRON_CONFIG.onlyRefreshRecent,
        recentDays: cronConfig.recentDays ?? prev?.recentDays ?? DEFAULT_CRON_CONFIG.recentDays,
        onlyRefreshOngoing:
          cronConfig.onlyRefreshOngoing ?? prev?.onlyRefreshOngoing ?? DEFAULT_CRON_CONFIG.onlyRefreshOngoing,
        enableCatalogIncremental:
          cronConfig.enableCatalogIncremental ??
          prev?.enableCatalogIncremental ??
          DEFAULT_CRON_CONFIG.enableCatalogIncremental,
        catalogIncrementalHours:
          cronConfig.catalogIncrementalHours ??
          prev?.catalogIncrementalHours ??
          DEFAULT_CRON_CONFIG.catalogIncrementalHours,
        enableCatalogMeta:
          cronConfig.enableCatalogMeta ??
          prev?.enableCatalogMeta ??
          DEFAULT_CRON_CONFIG.enableCatalogMeta,
        catalogMetaLimit:
          cronConfig.catalogMetaLimit ??
          prev?.catalogMetaLimit ??
          DEFAULT_CRON_CONFIG.catalogMetaLimit,
        enableCatalogEpisodeAudit:
          cronConfig.enableCatalogEpisodeAudit ??
          prev?.enableCatalogEpisodeAudit ??
          DEFAULT_CRON_CONFIG.enableCatalogEpisodeAudit,
        catalogEpisodeAuditLimit:
          cronConfig.catalogEpisodeAuditLimit ??
          prev?.catalogEpisodeAuditLimit ??
          DEFAULT_CRON_CONFIG.catalogEpisodeAuditLimit,
        schedule: cronConfig.schedule ?? prev?.schedule ?? DEFAULT_CRON_CONFIG.schedule,
        enableSchedule:
          cronConfig.enableSchedule ?? prev?.enableSchedule ?? DEFAULT_CRON_CONFIG.enableSchedule,
      };
    }

    // 写入数据库
    await db.saveAdminConfig(adminConfig);

    // 清除配置缓存，强制下次重新从数据库读取
    clearConfigCache();

    // 🔥 刷新所有页面的缓存，使新配置立即生效（无需重启Docker）
    revalidatePath('/', 'layout');

    // 🔥 添加强制no-cache headers，防止Docker环境下Next.js Router Cache问题
    // 参考：https://github.com/vercel/next.js/issues/62071
    return NextResponse.json(
      { ok: true, shouldReload: true }, // 添加shouldReload标志通知前端刷新页面
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (error) {
    console.error('更新站点配置失败:', error);
    return NextResponse.json(
      {
        error: '更新站点配置失败',
        details: (error as Error).message,
      },
      { status: 500 }
    );
  }
}
