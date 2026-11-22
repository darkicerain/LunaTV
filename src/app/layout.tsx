import type { Metadata, Viewport } from 'next';
import nextDynamic from 'next/dynamic';
import { Inter } from 'next/font/google';
import { cookies } from 'next/headers';
import { Toaster } from 'sonner';

import './globals.css';

import { getSiteName, getSiteRuntimeConfig } from '@/lib/site-runtime-config';

import { ChunkErrorGuard } from '../components/ChunkErrorGuard';
import { GlobalDOMErrorHandler } from '../components/GlobalDOMErrorHandler';
import { GlobalErrorIndicator } from '../components/GlobalErrorIndicator';
import NavigationProgress from '../components/NavigationProgress';
import QueryProvider from '../components/QueryProvider';
import { ThemeProvider } from '../components/ThemeProvider';

// 懒加载非关键 UI 组件，减少首屏 JS 体积（代码分割）
// 未设置 ssr: false，保持服务端渲染兼容性
const TranslationWarningToast = nextDynamic(() =>
  import('../components/TranslationWarningToast').then(
    (m) => m.TranslationWarningToast,
  ),
);

const inter = Inter({ subsets: ['latin'] });
export const dynamic = 'force-dynamic';

// 动态生成 metadata，支持配置更新后的标题变化
export async function generateMetadata(): Promise<Metadata> {
  // 🔥 调用 cookies() 强制动态渲染，防止 Docker 环境下的缓存问题
  await cookies();

  return {
    title: await getSiteName(),
    description: '影视聚合',
    manifest: '/manifest.json',
  };
}

export const viewport: Viewport = {
  viewportFit: 'cover',
};

/**
 * 根布局：只承担所有页面都必需的部分（字体、全局 meta、RUNTIME_CONFIG、
 * 主题、数据请求客户端、全局错误上报）。
 * 前台专属的导航栏、下载面板、观影房、全局缓存等已下沉到 (front)/layout.tsx；
 * 后台由 src/app/admin/layout.tsx 提供独立布局，不加载任何前台组件。
 */
export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // 🔥 调用 cookies() 强制动态渲染，防止 Docker 环境下的缓存问题
  await cookies();

  const { runtimeConfig } = await getSiteRuntimeConfig();

  return (
    <html lang='zh-CN' translate='no' suppressHydrationWarning>
      <head>
        <meta
          name='viewport'
          content='width=device-width, initial-scale=1.0, viewport-fit=cover'
        />
        <meta name='color-scheme' content='light dark' />
        <meta name='google' content='notranslate' />
        {/* iOS PWA 沉浸式状态栏：manifest.json 里的同名字段对 Safari 无效，必须通过 meta 标签设置 */}
        <meta name='apple-mobile-web-app-capable' content='yes' />
        <meta
          name='apple-mobile-web-app-status-bar-style'
          content='black-translucent'
        />
        <link rel='apple-touch-icon' href='/icons/icon-192x192.png' />
        {/* 将配置序列化后直接写入脚本，浏览器端可通过 window.RUNTIME_CONFIG 获取 */}
        {}
        <script
          dangerouslySetInnerHTML={{
            // 转义 < 与分隔符，避免站点名/公告等配置内容中的 </script> 提前闭合脚本标签
            __html: `window.RUNTIME_CONFIG = ${JSON.stringify(runtimeConfig)
              .replace(/</g, '\\u003c')
              .replace(/2028/g, '\u2028')
              .replace(/2029/g, '\u2029')};`,
          }}
        />
      </head>
      <body
        translate='no'
        className={`${inter.className} min-h-screen bg-white text-gray-900 dark:bg-black dark:text-gray-200`}
      >
        {/*
          iOS 沉浸式状态栏（black-translucent）下，状态栏图标固定为白色，
          不随亮/暗主题切换。用一条固定深色条带盖住状态栏区域，
          确保任何主题下时间/电量图标都清晰可读。安全区外的设备该高度为 0，不受影响。
        */}
        <div
          className='fixed top-0 left-0 right-0 z-1000 bg-black md:hidden'
          style={{ height: 'env(safe-area-inset-top)' }}
        />
        <ThemeProvider
          attribute='class'
          defaultTheme='system'
          enableSystem
          disableTransitionOnChange
        >
          <QueryProvider>
            <GlobalDOMErrorHandler />
            <ChunkErrorGuard />
            <TranslationWarningToast />
            <GlobalErrorIndicator />
            {/* 客户端导航的即时反馈（顶部进度条） */}
            <NavigationProgress />
            {children}
          </QueryProvider>
          <Toaster position='top-center' richColors closeButton />
        </ThemeProvider>
      </body>
    </html>
  );
}
