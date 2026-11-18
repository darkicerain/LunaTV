import nextDynamic from 'next/dynamic';
import { cookies } from 'next/headers';
import { Suspense } from 'react';

import { CinematicLoadingFallback } from '../../components/CinematicLoadingFallback';
import { DOMErrorBoundary } from '../../components/DOMErrorBoundary';
import NavigationShell from '../../components/NavigationShell';
import { SiteProvider } from '../../components/SiteProvider';
import { WatchRoomProvider } from '../../components/WatchRoomProvider';
import { DownloadProvider } from '../../contexts/DownloadContext';
import { GlobalCacheProvider } from '../../contexts/GlobalCacheContext';
import { getSiteRuntimeConfig } from '@/lib/site-runtime-config';

// 懒加载非关键 UI 组件，减少首屏 JS 体积（代码分割）
// 未设置 ssr: false，保持服务端渲染兼容性
const SessionTracker = nextDynamic(() =>
  import('../../components/SessionTracker').then((m) => m.SessionTracker)
);
const RouteWarmup = nextDynamic(() => import('../../components/RouteWarmup'));
const DownloadPanel = nextDynamic(() =>
  import('../../components/download/DownloadPanel').then((m) => m.DownloadPanel)
);
const ChatFloatingWindow = nextDynamic(() => import('../../components/watch-room/ChatFloatingWindow'));

export const dynamic = 'force-dynamic';

/**
 * 前台布局：导航栏、下载面板、聊天浮窗、观影房、全局缓存等都只对前台生效。
 * 后台（/admin）不挂载这些组件。
 */
export default async function FrontLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // 🔥 调用 cookies() 强制动态渲染，防止 Docker 环境下的缓存问题
  await cookies();

  const { siteName, announcement } = await getSiteRuntimeConfig();

  return (
    <GlobalCacheProvider>
      <DownloadProvider>
        <WatchRoomProvider>
          <SiteProvider siteName={siteName} announcement={announcement}>
            <SessionTracker />
            <RouteWarmup />
            {/* 导航栏在 layout 层，自动持久化 */}
            <NavigationShell />
            {/* 主内容区域 - 只有这部分会在路由切换时重新渲染 */}
            <main className='w-full min-h-screen pt-[calc(44px+env(safe-area-inset-top))] md:pt-16 pb-16 md:pb-8'>
              <div className='w-full max-w-[2560px] mx-auto px-4 sm:px-6 md:px-8 lg:px-12 xl:px-16 2xl:px-20'>
                <DOMErrorBoundary componentName='PageContent'>
                  <Suspense
                    fallback={
                      <div className='fixed inset-0 z-50'>
                        <CinematicLoadingFallback />
                      </div>
                    }
                  >
                    {children}
                  </Suspense>
                </DOMErrorBoundary>
              </div>
            </main>
          </SiteProvider>
          <Suspense fallback={null}>
            <DownloadPanel />
            <ChatFloatingWindow />
          </Suspense>
        </WatchRoomProvider>
      </DownloadProvider>
    </GlobalCacheProvider>
  );
}
