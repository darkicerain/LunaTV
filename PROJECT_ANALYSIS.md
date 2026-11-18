# LunaTV 项目分析报告

> 生成时间：2026-11-18 · 分析对象：`darkicerain/LunaTV`（fork 自正确上游，分支已同步至 `origin/main` @ `16023ad9`）
> 说明：本报告为**重新分析版**，替换此前基于错误 fork（旧 `d37fb8fc`，v6.5.0）的分析；旧分支已备份为本地 `backup/wrong-fork-main`。

---

## 1. 项目概览

LunaTV 是一个**全功能影视聚合播放平台**：聚合第三方 CMS 采集源、豆瓣/TMDB/Bangumi 元数据、Emby/TVBox 私有库、YouTube/Bilibili、网盘与 ACG 种子搜索，提供搜索、播放、弹幕、追剧提醒、AI 推荐、多人观影房、离线下载等完整观影体验。

| 项       | 内容                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------- |
| 版本     | **6.6.5**（`package.json` 与 `VERSION.txt` **已一致**，旧 fork 的不一致问题已修复）                                 |
| 包名     | `moontv`（私有包）                                                                                                  |
| 许可证   | CC BY-NC-SA 4.0（禁止商用；README 徽章已改为 CC BY-NC-SA，此前 MIT 徽章表述错误已修复）                             |
| 代码规模 | `src/` 共 **430 个文件**，约 **12.9 万行**（280 个 .ts + 138 个 .tsx + 7 个 .css）                                  |
| API 路由 | **163 个** `route.ts`（App Router）                                                                                 |
| 页面     | 首页、搜索、播放、豆瓣、Emby、直播、短剧、TVBox、源浏览、测速、播放统计、发布日历、观影房、崩溃日志、管理后台等 20+ |
| 部署     | Docker 多阶段、Vercel、Render、Fly.io、EdgeOne Pages                                                                |

### 与错误 fork 的差异（本次重新同步带来的变化）

- 正确上游领先旧分支 **289 个提交**，包含 v6.6.0 → v6.6.5 的完整演进（旧 fork 仅有 250 个独立提交，多为 CI/配置文件改动）。
- 新增模块：`src/lib/download/`（离线下载子系统）、`hls-loader.ts`（HLS 分片预取）、`sqlite.db.ts`（SQLite 存储后端）、`pansou-auth.ts`、`proxy-security.ts`、`video-quality.ts`、`server-cache.ts`、`aes-decryptor.ts`、`artplayer-plugin-auto-thumbnail.js`。
- 新页面/接口：`/crash-logs` 页面、`api/client-log`、`api/crash-report`（客户端崩溃上报链路）。
- 播放器：移除 `flv.js`，迁移到 **mpegts.js**；新增 iOS 17.1+ `preferManagedMediaSource` 支持。

---

## 2. 技术栈

### 核心框架

- **Next.js 16.3.6**（App Router + Turbopack；生产 `output: 'standalone'`；自动生成 `AGENTS.md`/`CLAUDE.md`）
- **React 19.3.0** + **TypeScript 5.8.3**
- **TailwindCSS 4.1.18**（PostCSS 插件）+ Framer Motion + HeadlessUI + MUI 9.5

### 播放器与媒体

- **ArtPlayer 5.4.0** + `artplayer-plugin-danmuku` 弹幕
- **HLS.js 1.7.4**（自研 `OptimizedHlsLoader` 并发预取 2-3 分片，带 50MB 缓存与熔断）+ **mpegts.js 1.8.2**
- 自研 ArtPlayer 插件：chromecast、liquid-glass、seek-buttons、auto-thumbnail
- WebRTC 屏幕共享（观影房）、Web Worker（发布日历解析）

### 数据与缓存

- 存储抽象 `src/lib/db.ts`，支持 **5 种后端**：Upstash Redis、Redis、**Kvrocks**、**SQLite（新增）**、localstorage；Redis 系通过 `redis-base.db.ts`/`redis-compat.ts` 统一实现
- 缓存层 15+ 模块：`unified-cache.ts`、`server-cache.ts`（新增服务端响应缓存）、`search-cache.ts`、`emby-cache.ts`、`tmdb-cache.ts`、`video-cache.ts`、`client-cache.ts` 等
- 离线下载子系统 `src/lib/download/`：`m3u8-downloader.ts`（Range 分块并发下载）、`mp4-transmuxer.ts`、`stream-saver.ts` + IndexedDB 管理、AES 解密
- Vercel Blob、Puppeteer + `@sparticuz/chromium`（豆瓣反爬抓取）

### 状态与数据获取

- **TanStack Query 5.105.1** + React Query DevTools、TanStack Virtual 3.14.23（虚拟滚动）
- Socket.IO Client（搜索 WS、观影房同步）、@dnd-kit（拖拽排序）

### 安全与认证

- 统一认证模块 `src/lib/auth.ts`：登录/注册/OIDC/Telegram 统一 HMAC-SHA256 密码哈希与签名（v6.6.5 重构）
- 密码加盐哈希 + 存量明文密码自动迁移；登录限流按账号+来源分桶；弱默认密码检测警告页；SSRF 校验；代理响应体大小上限

### 工程化

- ESLint 9 + Prettier + Husky + lint-staged + commitlint
- Jest + Testing Library（配置完备）
- GitHub Actions：多架构 Docker 镜像推送、按 `VERSION.txt` 自动发 Release、上游同步（sync.yml）

---

## 3. 架构分析

### 3.1 目录结构

```
src/
├── app/            # App Router：20+ 页面 + 163 个 API 路由（admin 含 40+ 管理子路由）
├── components/     # 111 个组件 + admin/download/play/watch-room 子目录
├── contexts/       # DownloadContext、GlobalCacheContext
├── hooks/          # 27 个自定义 hooks（弹幕、观影房、语音、屏幕共享、追剧更新等）
├── lib/            # 70+ 库模块：认证/配置/多后端存储/缓存/各数据源客户端/download/
├── workers/        # Web Worker（发布日历解析）
└── types/          # 类型定义
```

### 3.2 关键架构模式

- **BFF 聚合层**：所有第三方源在服务端聚合（CMS、豆瓣、TMDB、Bangumi、Bilibili、YouTube、Emby、TVBox、Mikan/Nyaa/动漫组、盘搜），前端经 TanStack Query 消费，密钥与跨域问题收敛在服务端；Cloudflare Worker（`proxy.worker.js` + corsapi）作为第三方加速/代理层。
- **配置系统**：`config.ts` 合并环境变量 + DB 管理员配置 + 配置文件订阅（`ConfigFile` JSON），运行时热更新。
- **三级播放 fallback**：直连 → Worker 直连 → 第一方 HLS 代理；播放/下载链路有完整的错误降级。
- **可观测性**：`performance-monitor.ts` API 性能监控、`external-traffic-monitor.ts` 流量分析、`client-log`/`crash-report`/`/crash-logs` 客户端崩溃上报闭环。

### 3.3 大型集成

- **观影房**：WebRTC 屏幕共享 + Socket.IO 同步 + 语音聊天，独立部署文档。
- **弹幕**：腾讯/爱奇艺/优酷/B站第三方弹幕 API + 分级渲染 + Web Worker + 手动匹配。
- **AI 推荐**：`ai-orchestrator.ts` 编排 GPT-5/o 系列模型，流式输出，Tavily 搜索降级。
- **TVBox**：自定义 spider jar 加载与 md5 锁定、健康检查、jar 诊断修复，独有复杂子系统。
- **离线下载**：m3u8/TS 分片 Range 并发下载、fMP4 转封装、IndexedDB 存储，浏览器端完成。

---

## 4. 代码质量与风险

### 优点

1. **版本一致性已修复**：`package.json`/`VERSION.txt` 同步为 6.6.5；Release/镜像 tag 流程可靠。
2. **安全加固体系化**（v6.6.x 系列）：统一密码哈希、登录限流、SSRF 校验、代理大小上限、MIME 校验。
3. 播放与下载性能优化深入：HLS 并发预取 + 熔断、Range 分块下载、动态导入减首屏体积、缓存 public/private 分级。
4. 文档体系完善：`docs/` 按 deployment/features/integration/authentication/security 分类，CHANGELOG 规范详细。
5. 存储后端可插拔（含 SQLite），EdgeOne 平台不支持 SQLite 时有明确报错提示。

### 风险与问题

1. **零测试用例**：Jest/Testing Library 配置完备，但 `src/` 下仍无任何 `*.test.*` 文件——约 13 万行代码、163 个 API 无自动化回归保护，是当前最大风险。
2. **巨型页面文件**（较旧版进一步增长）：
   - `src/app/admin/page.tsx` **369KB**
   - `src/app/play/page.tsx` **280KB**
   - `src/app/live/page.tsx` 157KB、`search/page.tsx` 127KB、`play-stats/page.tsx` 111KB、`tvbox/page.tsx` 109KB
     单文件体量过大导致编译慢、diff 冲突频繁、code review 困难，是最优先的重构对象。
3. **双 ESLint 配置并存**：`.eslintrc.js` 与 `eslint.config.mjs`（flat config）同时存在，旧文件疑似遗留。
4. **缓存模块未收敛**：15+ 个 `*-cache.ts` 独立实现，虽有 `unified-cache.ts`/`server-cache.ts` 但未完全统一，TTL/失效策略易不一致。
5. **`reactStrictMode: false`**：掩盖副作用与竞态问题（历史多次修复竞态 crash）。
6. **图片完全不经优化**：`images.unoptimized: true` + 通配 `remotePatterns`，带宽和移动端性能有代价（为代理兼容性的妥协）。
7. **本地运行时存在 `/api/v1/system/message` 404**：前端某组件请求了不存在的接口（可能是外部组件默认地址），应确认调用来源并消除无效请求。
8. **Windows 开发环境坑**：系统自带 `USERNAME` 环境变量不会被 `.env` 覆盖，kvrocks/redis 模式下站长账号失效（已用启动前 `$env:USERNAME='admin'` 规避；建议文档化或用 cross-env 固化）。

---

## 5. 改进建议（按优先级）

| 优先级 | 建议                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 高     | 为 `src/lib/` 核心纯逻辑补单元测试（`auth.ts` 哈希/签名、`config.ts` 合并、`redis-base.db.ts` 迁移、`hls-loader.ts` 熔断、download 的 m3u8 解析）——现有 Jest 配置可直接使用 |
| 高     | 拆分 `admin/page.tsx`、`play/page.tsx`：按 tab/功能切分为子组件 + 数据 hooks                                                                                                |
| 高     | 排查并消除前端对 `/api/v1/system/message` 的无效请求                                                                                                                        |
| 中     | 删除遗留 `.eslintrc.js`，统一到 flat config                                                                                                                                 |
| 中     | 将各 `*-cache.ts` 收敛到 `unified-cache.ts`/`server-cache.ts` 统一策略                                                                                                      |
| 中     | 在 `dev` 脚本或文档中固化 Windows 的 `USERNAME` 覆盖（如 `cross-env USERNAME=admin`）                                                                                       |
| 低     | 评估恢复 `reactStrictMode: true`，系统性消除副作用 bug                                                                                                                      |
| 低     | 探索对代理后图片启用 Next.js 优化                                                                                                                                           |

---

## 6. 当前本地运行状态（已验证）

- 分支：`main` = `origin/main`（`16023ad9`）；旧错误 fork 备份在 `backup/wrong-fork-main`。
- 依赖：`pnpm install --frozen-lockfile` 成功（pnpm 10.14.0，Node 22）。
- 存储：**Kvrocks** 容器（`apache/kvrocks`，端口 6666，卷 `kvrocks-data`，healthy），`.env` 配置：
  ```
  NEXT_PUBLIC_STORAGE_TYPE=kvrocks
  KVROCKS_URL=redis://127.0.0.1:6666
  USERNAME=admin
  PASSWORD=<本地随机密码>
  ```
- dev 服务器：Next.js 16.3.6 (Turbopack) Ready ~0.9s，日志显示 `Kvrocks connected / ready / connected successfully`；`/login`、`/api/server-config`、`/api/bing-wallpaper` 均 200；站长登录接口 `{"ok":true}` 200。

---

## 7. 总结

同步到正确上游后的 LunaTV **v6.6.5** 相比旧 fork 明显更成熟：版本一致性、许可证表述、认证安全、播放性能（HLS 预取/mpegts.js）、可观测性（崩溃上报）均已改善，并新增 SQLite 存储与浏览器端离线下载子系统。当前剩余的核心技术债集中在**零测试**与**超大页面组件**两点，其次是缓存层收敛与 ESLint 配置清理。建议下一迭代优先补 `src/lib` 核心逻辑单测并拆分 `admin`/`play` 巨型页面。
