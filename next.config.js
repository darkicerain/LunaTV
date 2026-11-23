/** @type {import('next').NextConfig} */
const { PHASE_PRODUCTION_BUILD } = require('next/constants');

module.exports = (phase) => {
  // 构建阶段标记：直接设置 process.env（非 env 配置字段），
  // 这样子进程/worker 能继承，但 Turbopack 不会将其内联到编译产物中
  if (phase === PHASE_PRODUCTION_BUILD) {
    process.env.IS_BUILD_PHASE = 'true';
  }

  const nextConfig = {
    // 生产环境始终使用 standalone 模式（Vercel/Docker/Render）
    // 本地开发时（NODE_ENV !== 'production'）不使用 standalone
    ...(process.env.NODE_ENV === 'production' ? { output: 'standalone' } : {}),

    reactStrictMode: false,

    // 源浏览器已迁移到管理后台，旧地址保持可用
    async redirects() {
      return [
        {
          source: '/source-browser',
          destination: '/admin/source-browser',
          permanent: false,
        },
      ];
    },

    // 缓存响应头：站点经 Cloudflare 反代回家源，家宽上行带宽有限，
    // 只有可缓存资源才能被边缘缓存、避免每次访问都走家宽上行。
    // Next 对 public/ 默认只给 `public, max-age=0`，这里显式延长（sw.js 保持不缓存以便更新）。
    async headers() {
      const immutableImages = [
        '/logo.png',
        '/screenshot1.png',
        '/screenshot2.png',
        '/screenshot3.png',
        '/placeholder-cover.jpg',
      ].map((source) => ({
        source,
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=2592000',
          },
        ],
      }));

      return [
        ...immutableImages,
        {
          source: '/favicon.ico',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=86400' }],
        },
        {
          source: '/manifest.json',
          headers: [{ key: 'Cache-Control', value: 'public, max-age=3600' }],
        },
      ];
    },

    // Puppeteer/Chromium 相关包不进行 bundle（用于 Vercel serverless）
    // 已移除 Puppeteer 依赖以减少包体积（78MB），如需恢复请取消注释并安装依赖
    // serverExternalPackages: ['@sparticuz/chromium', 'puppeteer-core'],

    // Next.js 16 使用 Turbopack，配置 SVG 加载
    turbopack: {
      root: __dirname,
      rules: {
        '*.svg': {
          loaders: ['@svgr/webpack'],
          as: '*.js',
        },
      },
    },

    // 性能优化：包体积优化和模块化导入
    experimental: {
      // 自动优化大型库的导入，只打包实际使用的部分
      optimizePackageImports: [
        'lucide-react',
        '@heroicons/react',
        'framer-motion',
        'react-icons',
      ],
    },

    // 图片优化配置
    images: {
      // 禁用 Next.js 图片优化（代理图片不兼容）
      unoptimized: true,
      // 组件里用到 75（卡片）与 100（HeroBanner/ImageViewer），需登记白名单，否则每张图都会告警
      qualities: [75, 100],
      remotePatterns: [
        {
          protocol: 'https',
          hostname: '**',
        },
        {
          protocol: 'http',
          hostname: '**',
        },
      ],
    },
  };

  return nextConfig;
};
