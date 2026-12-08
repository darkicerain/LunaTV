# LunaTV → Rust 后端 + Next.js/Flutter 双前端 移植方案

> 版本：v1.0 · 日期：2026-12-07 · 基于当前 `dev` 分支（v6.7.0，180 个 API 路由，`src/` 约 14 万行）
> 目标：后端从 Next.js API Routes 迁移到 Rust 独立服务；Next.js 前端保留（退化为纯展示/SSR 层）；新增 Flutter 客户端（移动优先）。

---

## 0. 结论速览（TL;DR）

| 决策点           | 选型                                                          | 一句话理由                                                                           |
| ---------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Web 框架         | **Axum 0.8 + tower-http**                                     | 2026 年社区新项目默认选择；Tokio 原生、middleware 生态最强、由 Tokio 团队维护        |
| 异步运行时       | **Tokio**（多线程）                                           | Axum/reqwest/SQLx/redis 全线兼容                                                     |
| HTTP 客户端      | **reqwest 0.12 + rustls**                                     | 对接 CMS/豆瓣/TMDB/Emby 等 20+ 第三方源                                              |
| 关系库           | **SQLx 0.9**（SQLite/PostgreSQL/MySQL）                       | 编译期 SQL 检查；**直接复用现有 catalog SQLite DDL，零数据迁移**                     |
| KV 缓存          | **redis crate（deadpool-redis）**                             | Redis 协议兼容 Kvrocks/Redis/Upstash，现有数据原样可用                               |
| 定时任务         | **tokio-cron-scheduler 0.15**                                 | 事实标准；注意 6 段 cron、默认 UTC、无错过补偿（用 DB 水位线兜底）                   |
| API 契约         | **utoipa → OpenAPI 3.1**                                      | 一份 spec 同时生成 TS 客户端（Next.js）与 Dart 客户端（Flutter），杜绝三端漂移       |
| Dart 代码生成    | **openapi_retrofit_generator 2.x** 或 **swagger_to_dart 6.0** | 前者明确支持 utoipa 的 discriminator/SSE 模式；后者生成 freezed+retrofit             |
| Flutter 播放器   | **media_kit（libmpv）**                                       | 第三方源格式杂乱（HLS/FLV/MP4/直播），libmpv 全格式全平台一致；代价是包体积 +30~50MB |
| Flutter 状态管理 | **Riverpod 3 + go_router + freezed + dio 5**                  | 2026 年 Flutter 社区主流组合                                                         |
| 迁移策略         | **绞杀者模式（Strangler Fig）按域灰度**                       | Next.js `rewrites` 按 API 域逐个切到 Rust，可随时回滚，Node API 保留为逃生舱         |
| 数据迁移         | **零迁移**                                                    | catalog SQLite 与 Redis/Kvrocks 数据格式不变，Rust 直连                              |

工作量粗估：后端移植约 **3~5 人月**（熟练 Rust 开发者，AI 辅助）；Flutter MVP 约 **1~1.5 人月**。详见 §7。

---

## 1. 现状盘点（移植的对象是什么）

### 1.1 后端面（要移植的部分）

- **180 个 `route.ts`**，54 个 API 域（完整清单见 `src/app/api/`）
- **70+ 个 `src/lib` 模块**：认证、配置合并、多后端存储（Redis/Kvrocks/Upstash/SQLite/localstorage）、catalog 子系统（24 模块）、第三方源客户端（豆瓣/TMDB/Emby/YouTube/Bilibili/Bangumi/网盘/ACG/IPTV）、缓存层 15+、HLS 加载优化、AI 编排、内置 cron 调度器
- 后端逻辑体量估算：`src/lib` + `src/app/api` 约 **6~8 万行 TS**

### 1.2 前端面（保留的部分）

- Next.js 16 App Router，23 个页面、111+ 组件、27+ hooks
- 所有数据请求走**相对路径 `/api/*`**（TanStack Query）→ 这是迁移的最大红利：**只要 Rust 后端路径与 JSON 契约不变，Next.js 前端几乎零改动**

### 1.3 边界外组件（不移植、保持原样）

| 组件                                        | 处置                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----- | ------------------------- |
| `proxy.worker.js`（Cloudflare Worker 代理） | 保留，独立部署，Rust 后端只是它的配置方                                                                |
| 观影房 Socket.IO 信令服务器                 | **外部独立服务**（`tgs9915/watch-room-server`），WebRTC 为浏览器 P2P；Rust 只需移植 `watch-room/config | stats | test-connection` 3 个路由 |
| TVBox spider.jar                            | Java 产物，但服务端只做**下载/缓存/分发/代理**（`spiderJar.ts`），**不需要 JVM**                       |
| 浏览器端离线下载（IndexedDB）               | 纯客户端逻辑，与后端移植无关；Flutter 端另行实现（§6.4）                                               |
| 弹幕渲染、ArtPlayer 插件                    | 纯客户端，保留                                                                                         |

### 1.4 已确认的"以为难、实际不难"的点

- **豆瓣抓取**：v6.6.x 已移除 Puppeteer，现为纯 HTTP + 反爬处理（`douban-anti-crawler.ts`），Rust reqwest + cookie 池即可复刻；若将来需要 headless，可加 `chromiumoxide`（CDP 客户端）或保留 Node sidecar，**不阻塞主线**
- **Bilibili WBI 签名**：MD5 + 固定查表，纯算法，Rust 直接实现（现有 `bilibili-wbi.ts` 可逐行对照移植）
- **AES 解密/加密**：`aes`/`cbc`/`hmac`/`sha2` crate 全覆盖现有 crypto-js 用法

---

## 2. 目标架构

```
                    ┌─────────────────────────────────────────┐
                    │              客户端层                     │
                    │  Next.js Web（保留）   Flutter App（新增）  │
                    │  SSR + 浏览器播放      移动/桌面原生播放      │
                    └───────────┬───────────────┬─────────────┘
                                │ 同一份 OpenAPI 契约（utoipa 生成）│
                                ▼               ▼
                    ┌─────────────────────────────────────────┐
                    │        lunatv-server（Rust / Axum）       │
                    │  ┌─────────┬──────────┬───────────────┐  │
                    │  │ REST API │ WebSocket │  SSE（AI 流式）│  │
                    │  ├─────────┴──────────┴───────────────┤  │
                    │  │ 领域层：catalog / sources / auth /   │  │
                    │  │ proxy / admin / cron / watch-room   │  │
                    │  ├─────────────────────────────────────┤  │
                    │  │ 集成层：豆瓣 TMDB Emby YT B站 IPTV    │  │
                    │  │        网盘 ACG TVBox AI (reqwest)   │  │
                    │  └─────────────────────────────────────┘  │
                    └──────┬───────────────────────┬───────────┘
                           ▼                       ▼
                 ┌──────────────────┐    ┌──────────────────┐
                 │ SQLite/PG/MySQL  │    │ Redis/Kvrocks/    │
                 │ （catalog 元数据） │    │ Upstash（缓存/会话）│
                 └──────────────────┘    └──────────────────┘
         （可选）外部：watch-room Socket.IO 信令服务器、Cloudflare Worker 代理
```

要点：

1. **Rust 服务是唯一后端**，Web 与 Flutter 消费同一契约，杜绝"两套后端行为漂移"
2. **单二进制部署**：`cargo build --release` 产物 + 静态资源即可跑，Docker 镜像从数百 MB（node_modules）降到 ~50MB，内存占用大幅下降
3. Next.js 在过渡期通过 `next.config.js` 的 `rewrites` 把已移植的 `/api/*` 域转发到 Rust，未移植域仍走 Node——**按域灰度、随时回滚**

---

## 3. Rust 技术选型详情

### 3.1 Web 框架：Axum 0.8（不选 Actix-web 的理由）

2026 年多方评测结论一致：**新项目默认 Axum**。

- Tower middleware 生态（CORS/压缩/限流/trace/request-id/body-limit）类型级组合，比 Actix 自有 middleware 模型可移植（tonic、lambda_http 同栈复用）
- 由 Tokio 官方团队维护，与 tokio/hyper/tower 演进同步
- 性能与 Actix 在真实 JSON 负载下差距 <5%，本项目瓶颈在第三方源 I/O，框架性能不是变量
- 代价：仍是 0.x（每年约一次机械式 breaking，锁 `Cargo.lock` 即可）；handler 编译错误较晦涩（开发期开 `#[debug_handler]`）
- 备选：若团队已有 Actix 经验或需要大量 first-party crate（session 等），Actix-web 4 也完全够用；**本方案按 Axum 展开**

### 3.2 核心依赖清单

| 领域        | crate                                                   | 版本（2026-12） | 用途/备注                                                          |
| ----------- | ------------------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| Web         | `axum`                                                  | 0.8             | 路由、extractor、内置 ws feature                                   |
| 中间件      | `tower-http`                                            | 0.6             | CORS、compression、timeout、limit、trace、fs                       |
| 限流        | `tower_governor`                                        | 0.5             | 登录限流（对齐现有按账号+来源分桶）                                |
| 运行时      | `tokio`                                                 | 1               | full features                                                      |
| HTTP 客户端 | `reqwest`                                               | 0.12            | json、stream、cookies、gzip、rustls                                |
| 序列化      | `serde` / `serde_json`                                  | 1               | 所有 JSON 契约                                                     |
| 关系库      | `sqlx`                                                  | 0.9             | sqlite/postgres/mysql，runtime-tokio-rustls；`sqlx-cli` 管迁移     |
| KV          | `redis`（配 `deadpool-redis` 或自带 multiplexed）       | 0.32 / 0.13     | Redis 协议 → Kvrocks/Redis/Upstash 通吃                            |
| 定时        | `tokio-cron-scheduler`                                  | 0.15            | 6 段 cron；`Job::new_async_tz` 固定时区                            |
| WebSocket   | `axum` ws + `tokio-tungstenite`                         | 0.8 / 0.26      | search/ws 移植；观影房信令如自研再用                               |
| SSE         | `axum` SSE（手写 `Body` stream 即可）                   | —               | AI 流式、同步进度推送                                              |
| 认证        | `hmac` `sha2` `hex` `rand`                              | —               | 复刻现有 HMAC-SHA256 密码哈希与会话签名，**用户密码零重置**        |
| 会话        | `axum-extra`（cookie）+ Redis 存储                      | 0.10            | 对齐现有 cookie 名与 TTL 语义                                      |
| OpenAPI     | `utoipa` + `utoipa-swagger-ui`                          | 4 / 0.9         | 契约源头；Rustdoc 内联注解                                         |
| 配置        | `config` + `dotenvy`                                    | 0.15            | 兼容现有 `.env` 变量名（`KVROCKS_URL`、`CATALOG_DB_*` 等原样保留） |
| 日志/追踪   | `tracing` `tracing-subscriber` `tracing-opentelemetry`  | 0.1             | 对齐现有可观测性（性能监控/流量监控路由也要移植）                  |
| 错误        | `thiserror` + 统一 `AppError`                           | 1 / 2           | 保证错误 JSON 结构与现前端期望一致                                 |
| 代理        | `reqwest` stream + `bytes`                              | —               | m3u8 改写、segment/stream 透传、Range 支持                         |
| 图像        | `image`                                                 | 0.25            | image-proxy 压缩（豆瓣图床限速对策）                               |
| 繁简转换    | `opencc-rs` 或移植 `switch-chinese` 词表                | —               | 搜索变体生成                                                       |
| 拼音        | `pinyin`                                                | 0.x             | 搜索归一（对照 `pinyin-pro` 用法）                                 |
| 测试        | `wiremock` `insta` `tower::ServiceExt` `testcontainers` | —               | 见 §3.5                                                            |

### 3.3 数据库层设计

**关系库（catalog 权威元数据）**

- 现有 `src/lib/catalog/db/ddl.sqlite.ts` 的 DDL **原样移植**为 `sqlx` migrations（`migrations/0001_catalog.sql`…）
- Rust 直连现有 SQLite 文件 / 未来的 PostgreSQL/MySQL：`sqlx` 三方言支持，`CATALOG_DB_*` 环境变量语义不变
- 查询写法：catalog 检索/facet 是重 SQL（现有提交刚补过覆盖索引），**用 SQLx 手写 SQL + `query_as!` 编译期校验**，不引入 ORM——catalog 本来就是 SQL 密集型，SeaORM 的运行时 schema 检查反而是减分项
- 用户记录/收藏/播放记录：现存 KV（Redis 系），**保持存 KV 不变**（零迁移）；是否顺手迁关系库留作后续可选优化

**KV（缓存/会话/直链）**

- `redis` crate 兼容 Redis 协议：Redis、Kvrocks、Upstash（Redis API）三种现有后端全部直接支持
- 移植 `redis-base.db.ts` 的键空间约定（含 dev/prod namespace 隔离规范，见近期 docs 提交）
- localstorage 后端：Rust 服务端无意义，直接砍掉（前端游客态本就存浏览器本地）

### 3.4 定时任务与同步引擎

- `tokio-cron-scheduler` 承载现有三类任务：播放记录刷新、目录增量同步、目录元数据充实（+集数巡检）
- **三个已知坑的对策**（来自 2026 年评测）：
  1. 6 段 cron（秒在前）：后台 Cron 表达式输入框加校验与转换提示
  2. 默认 UTC/本地时区漂移：统一 `Job::new_async_tz` + 后台可配时区
  3. 无错过补偿：现有 catalog 设计本就是**水位线 + 游标续跑**（`catalog` 同步游标表），天然幂等，任务重启后从游标继续——把"上次成功水位"存 DB，不依赖调度器
- 同步引擎（对应 `sync.ts`/`ingest.ts`/`enrich.ts`）：源间并发用 `futures::stream::iter(...).buffer_unordered(n)`，进度经 SSE/DB 暴露给后台

### 3.5 测试策略（本次移植的质量护栏）

现有 TS 侧测试稀疏（14 个文件），Rust 侧必须从第一天就建立：

1. **契约金样测试（最高优先级）**：迁移期用脚本录制现有 180 个路由的真实响应（固定输入 → 固定 fixture），Rust 实现用 `insta` 快照逐字节比对 JSON 结构。这是"Next.js 前端零改动"承诺的唯一可靠保证
2. **单元**：纯逻辑（判重 cluster、normalize、WBI 签名、HMAC 哈希、m3u8 解析）——catalog 现有 10 个测试文件的用例直接翻译成 Rust 测试
3. **集成**：`wiremock` 模拟第三方源（CMS/豆瓣/TMDB）；`testcontainers` 起真 Redis 与 SQLite 跑存储层
4. **端到端**：`tower::ServiceExt::oneshot` 打全路由，覆盖鉴权中间件
5. **CI 影子对比（可选但推荐）**：迁移期对读路径做双跑（Node vs Rust 响应 diff 上报），灰度切换前清零 diff

### 3.6 工程结构（Cargo workspace）

```
server/
├── Cargo.toml              # workspace
├── crates/
│   ├── lunatv-api/         # axum 应用：路由注册、中间件、extractor、OpenAPI 装配
│   ├── lunatv-core/        # 领域层：catalog（sync/cluster/enrich/dedup）、auth、config、sources 抽象
│   ├── lunatv-storage/     # sqlx（关系库+migrations）与 redis（KV）封装，对齐现有键空间
│   ├── lunatv-clients/     # 第三方源客户端：cms、douban、tmdb、emby、youtube、bilibili、
│   │                       #   bangumi、netdisk(pansou)、acg(mikan/nyaa)、live(iptv)、tvbox、ai
│   └── lunatv-proxy/       # m3u8 改写、segment/stream 透传、image-proxy、ad-filter
├── migrations/             # sqlx migrations（catalog DDL 原样移植）
├── tests/                  # 集成测试 + 契约金样
└── Dockerfile              # 多阶段：cargo-chef 缓存依赖 → distroless/static 运行
```

拆 crate 的理由：第三方源客户端可并行开发/独立测试；`lunatv-core` 无 IO 依赖便于单测；未来若要把 catalog 同步拆成独立 worker 进程，直接复用。

---

## 4. API 契约与兼容策略（迁移成败的关键）

### 4.1 三条铁律

1. **路径不变**：`/api/catalog/search` 还是 `/api/catalog/search`，方法、query/body 参数名不变
2. **JSON 结构不变**：字段名、可空性、嵌套结构、错误体格式与现前端消费逻辑完全一致（TS 里 `undefined` 字段在 Rust 用 `Option<T> + skip_serializing_if`，数字/日期格式逐一对拍）
3. **会话不变**：cookie 名、HMAC 签名算法、Redis 中 session 结构照抄——已注册用户无感

### 4.2 契约单一来源

- Rust 侧用 `utoipa` 注解生成 `openapi.json`（CI 里导出到 `packages/api-spec/`）
- Next.js：`openapi-typescript` 生成 TS 类型，替换现有手写 `src/lib/types.ts` 中对应部分（渐进）
- Flutter：`openapi_retrofit_generator`（2.2 明确支持 utoipa 的 `oneOf` discriminator 模式与 SSE `text/event-stream`）或 `swagger_to_dart` 6.0（freezed + retrofit）生成 Dart 客户端
- **spec 从 Rust 代码生成，而不是手写**——保证"实现即文档"

### 4.3 过渡期路由切换

```js
// next.config.js（迁移期示例）
async rewrites() {
  const rustDomains = (process.env.RUST_API_DOMAINS || '').split(','); // 如 catalog,search,favorites
  return rustDomains.map(d => ({
    source: `/api/${d}/:path*`,
    destination: `${process.env.RUST_API_URL}/api/${d}/:path*`,
  }));
}
```

- 按域加入 `RUST_API_DOMAINS` 白名单即切换；出问题从白名单移除即回滚（Node 路由一直在）
- 全部切完后删除 `src/app/api/`，Next.js 变成纯前端（可保留 `output: 'standalone'` 或转静态导出 + 独立部署）

---

## 5. 后端移植分期计划（绞杀者模式）

> 每期结束都可独立上线、可回滚。难度：🟢低 🟡中 🔴高

### Phase 0 — 契约冻结与骨架（1~2 周）

- [ ] 录制 180 路由金样 fixture（脚本遍历 + 手动补鉴权态）
- [ ] Cargo workspace 骨架：axum + config + tracing + AppError + /api/health + /api/server-config
- [ ] SQLx 接现有 catalog SQLite；redis crate 接现有 Kvrocks（dev namespace）
- [ ] HMAC 认证模块 + 登录/登出路由（金样对拍）
- [ ] `next.config.js` 域级 rewrite 开关 + CI 契约测试流水线
- **验收**：Flutter/浏览器用同一 fixture 集打 Rust，登录 + server-config 全绿

### Phase 1 — 高频读路径与用户数据（3~5 周）🔴 核心

- catalog：`search` `facets` `suggest` `stats` `meta` `categories`（🔴 检索 SQL 最复杂，但价值最高）
- 搜索/播放：`detail` `parse` `sources` `search/*`（含 ws）`video-proxy` `image-proxy`
- 用户数据：`favorites(+stats)` `playrecords` `searchhistory` `reminders` `skipconfigs` `episode-skip-config` `invites/validate` `user/*`
- 杂项：`server-config` `bing-wallpaper` `source-weights` `source-test` `ad-filter`
- **验收**：Web 端首页/浏览/搜索/播放/收藏/历史全链路走 Rust，金样 diff 为零

### Phase 2 — 第三方源集成与代理（4~6 周）

- 源客户端：`douban/*`(9) `tmdb/*`(2) `emby/*`(10) `youtube/*`(3) `bilibili/*`(2)+`admin/bilibili/*`(5) `live/*`(6) `netdisk/search` `acg/*`(4) `shortdrama/*`(3) `release-calendar` `proxy/bangumi|youtube|shortdrama|key|logo`
- 代理族：`proxy/cms` `proxy/m3u8`（🔴 m3u8 改写+Range）`proxy/segment` `proxy/stream` `proxy/spider.jar`
- catalog 写路径 + 调度器：`sync/start|status` `ingest` `enrich` `reclassify` `review` `merge/undo` `rules` `member/move` `migrate-records` `source/probe`；cron 任务迁移
- **验收**：换源/取直链/直播/网盘搜索/ACG 全可用；catalog 全量同步可断点续跑

### Phase 3 — 后台、AI 与长尾（3~4 周）

- `admin/*` 约 45 路由（config/cache/source/site/user/reset/trusted-network/performance/play-stats/data_migration/download-config/homepage-config/danmu-api/...）
- `ai-recommend`（🟡 SSE 流式 + Tavily 降级）
- `tvbox/*`(8) `tvbox-config`、`watch-room/*`(3)、`client-log` `crash-report` `cron/stats` `telegram/*` `auth/oidc/*`
- **验收**：Node `src/app/api/` 可整体删除；后台管理全功能在 Rust

### 每期通用出口标准

`cargo clippy -- -D warnings` + 全部测试绿 + 金样契约零 diff + Docker 镜像可构建 + 回滚演练一次。

---

## 6. Flutter 客户端方案

### 6.1 定位与平台

- **移动优先（Android/iOS），可选桌面（Windows/macOS/Linux）**；**不建议 Flutter Web**——视频播放、弹幕、HLS 直播在 Flutter Web 上体验差，Web 场景已由保留的 Next.js 覆盖
- 功能对齐 Web 端的核心用户旅程：浏览/搜索 → 详情 → 换源播放 → 收藏/历史 → 追剧提醒

### 6.2 技术栈（2026 社区主流）

| 层         | 选型                                                                                        | 备注                                                   |
| ---------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 状态管理   | **Riverpod 3**（codegen）                                                                   | `AsyncValue` 天然对应 loading/data/error；官方推荐搭配 |
| 路由       | **go_router**                                                                               | 深度链接（分享剧集/电影）支持好                        |
| 网络       | **dio 5** + 拦截器（鉴权注入/401 处理/日志/重试）                                           | 生成客户端走 retrofit（见下）                          |
| 模型       | **freezed + json_serializable**                                                             | 不可变模型 + sealed union                              |
| API 客户端 | **OpenAPI 生成**（`openapi_retrofit_generator` / `swagger_to_dart`）                        | 与 Rust utoipa spec 同源，编译期捕捉契约破坏           |
| 本地存储   | **drift**（SQLite，缓存/下载索引）+ **flutter_secure_storage**（token）+ shared_preferences | 游客态记录存本地（对齐 Web 游客行为）                  |
| 播放器     | **media_kit 1.2.x**（media_kit_video + media_kit_libs_video）                               | 见 6.3                                                 |
| 弹幕       | 自绘 `CustomPainter` + Overlay（Phase 2），或评估 `flutter_danmaku` 成熟度                  | Web 端弹幕逻辑（分级渲染/手动匹配）需重写为 Dart       |
| 直播       | media_kit 原生支持 FLV/HLS 需实测；FLV 直播可走后端转 HLS 或 mpegts 替代源                  | Phase 2                                                |
| 推送/通知  | **复用现有 Telegram 集成**（项目已有 magic link/通知链路）；Firebase Push 可选              | 中国国内分发时 Firebase 可用性需评估                   |
| 图片缓存   | `cached_network_image`                                                                      | 走现有 image-proxy                                     |

### 6.3 播放器决策：media_kit vs video_player

| 维度          | video_player(+chewie)        | **media_kit（推荐）**                                                                                                                         |
| ------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 引擎          | ExoPlayer/AVPlayer（系统）   | libmpv（自带 FFmpeg）                                                                                                                         |
| 格式覆盖      | 依赖系统；MKV/ASS/FLV 常翻车 | **几乎全格式**——第三方采集源格式极杂，这点是决定性差异                                                                                        |
| 直播 FLV      | 不支持                       | libmpv 可播（需实测）                                                                                                                         |
| HTTP 自定义头 | 有限                         | **支持 headers**——防盗链 Referer/UA 必需（本项目大量源需要）                                                                                  |
| 多实例/预加载 | 受硬解数量限制               | `open()` 复用 Player，适合信息流                                                                                                              |
| 包体积        | ~0（系统引擎）               | +30~50MB（`--split-per-abi` 可缓解）                                                                                                          |
| 已知坑        | —                            | mpv 对 m3u8 发 `Range: bytes=0-`（后端代理需接受 200/206）；响应必须正确 close；Android Surface 时序（社区 2026-05 踩坑实录已总结，照抄规避） |

结论：影视聚合 App 属"视频为中心"场景，**media_kit**；若首期只要 MP4/HLS 点播且极度在意包体积，可 video_player 起步、接口抽象好 Player 层便于替换。

### 6.4 分期

- **F0（2 周）**：工程骨架、登录/游客态、首页、浏览（catalog 检索）、搜索
- **F1（3~4 周）**：详情页、播放页（media_kit + 换源 + 选集）、收藏/播放历史、设置
- **F2（3 周）**：弹幕、直播频道、追剧提醒、AI 助手（SSE）、短剧/成人频道开关
- **F3（可选）**：离线下载（dio 流式 + Isolate 下载器 + drift 索引，对齐 Web 端 m3u8-downloader 语义）、观影房（flutter_webrtc + 复用现有外部信令服务器）、只读后台看板

### 6.5 与后端的协作契约

- Flutter 直接消费 Rust API（§4.2 生成客户端），**不经过 Next.js**
- 游客态：播放记录/收藏存本地（drift），登录后由 Rust 端提供合并接口（现有 `catalog_record_map`/`migrate-records` 语义可复用）
- 播放直链：沿用现有 `parse`/`video-proxy` 链路，Flutter 播放器直接拉流；防盗链头由 media_kit `httpHeaders` 传入

---

## 7. 工作量与人力估算

| 阶段    | 内容                                 | 估算（熟练 Rust + AI 辅助） |
| ------- | ------------------------------------ | --------------------------- |
| Phase 0 | 契约冻结 + 骨架                      | 1~2 周                      |
| Phase 1 | 读路径 + 用户数据（~50 路由）        | 3~5 周                      |
| Phase 2 | 源集成 + 代理 + 同步引擎（~70 路由） | 4~6 周                      |
| Phase 3 | 后台 + AI + 长尾（~60 路由）         | 3~4 周                      |
| 并行    | Flutter F0+F1                        | 5~6 周（可与 Phase 2 并行） |

- 总计约 **3~5 人月**（后端）+ **1.5~2 人月**（Flutter 至 F2）
- Rust 新手需乘以 1.5~2.5 倍系数（async/Send、借用检查、生态选型学习曲线）
- 压缩风险的最大杠杆：**金样契约测试先行**（Phase 0），它把"移植对不对"从人肉验证变成 CI 断言

### 收益（值不值）

- 单二进制部署、内存与镜像体积大幅下降、冷启动毫秒级
- catalog 同步/判重等 CPU 密集任务在 Rust 下可再做数量级优化（现有 TS 实现已出现 10s+ 检索，靠补索引缓解）
- 三端（Web/Flutter/未来桌面）共享一份强类型契约
- 代价：失去 Next.js 全栈同构的开发便利；团队需维护 Rust 能力

---

## 8. 风险清单与对策

| #   | 风险                                                                      | 等级 | 对策                                                                                 |
| --- | ------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 1   | JSON 细节不兼容（undefined/null、数字字符串、日期、中文转义）导致前端白屏 | 🔴   | 金样 fixture 全量对拍 + CI 阻断；`skip_serializing_if` 规范统一                      |
| 2   | 180 路由体量大、迁移期 Node/Rust 双维护漂移                               | 🔴   | 绞杀者按域灰度；每域切换后 Node 路由标记 deprecated，Phase 3 末删除                  |
| 3   | 第三方源反爬变化（豆瓣等）在移植期叠加                                    | 🟡   | reqwest cookie 池 + UA 轮换；保留 Node 实现作 reference 与逃生舱；金样含真实响应样本 |
| 4   | m3u8 代理改写边界情况（多码率、EXT-X-MAP、AES-128、Range）                | 🟡   | 以现有 `proxy/m3u8                                                                   | segment` 行为为契约逐条移植；补 wiremock 用例覆盖 ffmpeg/hls.js/mpv 三种客户端行为（mpv 会发 Range！） |
| 5   | tokio-cron-scheduler 无错过补偿/时区坑                                    | 🟡   | 水位线存 DB + 幂等任务；统一 `_tz` 构造                                              |
| 6   | Flutter 播放器生态坑（mpv Range/206、Android Surface 时序）               | 🟡   | §6.3 已列社区踩坑结论；Player 层做接口抽象                                           |
| 7   | Rust async 生态陷阱（误用 blocking、Send 约束、CPU 密集卡 runtime）       | 🟡   | 判重/同步等重计算放 `spawn_blocking` 或独立 task 池；clippy + tokio-console          |
| 8   | 观影房/TVBox 等长尾功能移植 ROI 低                                        | 🟢   | 放 Phase 3 最后，允许长期保留 Node 实现（混合部署）直至确认无回退需求                |
| 9   | 许可合规                                                                  | 🟢   | 上游 CC BY-NC-SA 4.0 约束继承：Rust/Flutter 代码同样禁商用、需署名                   |

---

## 9. 决策记录（ADR 摘要）

1. **Axum 而非 Actix**：Tokio 生态一致性 + tower middleware + 团队上手成本；Actix 仅在已有经验/极致吞吐诉求时翻盘
2. **SQLx 而非 SeaORM/Diesel**：catalog 是 SQL 密集型（已有手写 DDL 与覆盖索引调优），要编译期检查而非 ORM 抽象；Diesel 同步核心排除
3. **契约用 utoipa 从 Rust 生成**：而非手写 OpenAPI 或从 TS 生成——实现即文档，三端同源
4. **数据零迁移**：复用现有 SQLite/KV 数据与键空间，把风险全部收敛在"代码行为等价"上
5. **Flutter 不做 Web**：Web 场景由 Next.js 承担，Flutter 专注原生体验
6. **media_kit 为主播放器**：格式覆盖 + 自定义请求头是硬需求；包体积用 split-per-abi 消化
7. **绞杀者而非大爆炸重写**：按域灰度 + 随时回滚 + Node 逃生舱直到 Phase 3 结束

---

## 附录 A：路由 → 模块映射（180 路由全量分组）

| 组              | 路由（前缀）                                                                                                                                           | 数量    | Rust crate         | 期次       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------------ | ---------- | -------------------------------------------- | --------------------------------------- | ---------- | ------------- | --------------- | ------------- | --- | -------------------- | --- |
| 搜索/播放核心   | `search/*` `detail` `parse` `sources` `source-test/*` `source-weights` `source-browser/*` `video-proxy` `video-cache/*`                                | ~14     | api+clients(cms)   | P1         |
| Catalog 读      | `catalog/search                                                                                                                                        | facets  | suggest            | stats      | meta                                         | categories`                             | 6          | core::catalog | P1              |
| Catalog 写/同步 | `catalog/sync/\*                                                                                                                                       | ingest  | enrich             | reclassify | review                                       | merge/undo                              | rules      | member/move   | migrate-records | source/probe` | 14  | core::catalog + cron | P2  |
| 用户数据        | `favorites/*` `playrecords` `searchhistory` `reminders` `skipconfigs` `episode-skip-config` `invites/validate` `user/*` `change-password`              | ~12     | api+storage        | P1         |
| 认证            | `login` `logout` `register` `auth/oidc/*` `telegram/*`                                                                                                 | ~10     | core::auth         | P1/P3      |
| 第三方源        | `douban/*` `tmdb/*` `emby/*` `youtube/*` `bilibili/*` `admin/bilibili/*` `live/*` `netdisk/*` `acg/*` `shortdrama/*` `release-calendar` `proxy/bangumi | youtube | shortdrama         | key        | logo`                                        | ~45                                     | clients/\* | P2            |
| 代理族          | `proxy/cms                                                                                                                                             | m3u8    | segment            | stream     | spider.jar` `image-proxy` `admin/video-proxy | tvbox-proxy` `proxy-status` `ad-filter` | ~10        | proxy         | P1~P2           |
| 后台管理        | `admin/*`（其余）                                                                                                                                      | ~35     | api::admin         | P3         |
| AI              | `ai-recommend` `admin/ai-recommend/*`                                                                                                                  | 4       | clients::ai（SSE） | P3         |
| TVBox           | `tvbox/*` `tvbox-config`                                                                                                                               | 9       | clients::tvbox     | P3         |
| 任务/观测       | `cron` `cron/stats` `client-log` `crash-report`                                                                                                        | 4       | cron + api         | P2~P3      |
| 观影房          | `watch-room/*`                                                                                                                                         | 3       | api                | P3         |
| 其他            | `/`（根）`bing-wallpaper` `server-config` `sources` `cache`                                                                                            | ~5      | api                | P1         |

## 附录 B：现有 TS 模块 → Rust 移植对照（重点）

| TS 模块                                                                 | Rust 落点                          | 备注                                                                                  |
| ----------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `lib/catalog/*`（24 模块）                                              | `lunatv-core::catalog`             | 已有 10 个测试文件用例全部翻译为 Rust 测试                                            |
| `lib/auth.ts` `password.ts` `admin-auth.ts`                             | `lunatv-core::auth`                | HMAC-SHA256 参数逐位对齐                                                              |
| `lib/config.ts`（env+DB+订阅合并）                                      | `lunatv-core::config`              | 合并优先级不变；配置订阅 fetch 用 reqwest                                             |
| `lib/db.ts` + 5 后端                                                    | `lunatv-storage`                   | 收敛为 sqlx + redis 两后端（localstorage 砍掉）                                       |
| `lib/downstream.ts`（CMS 协议）                                         | `lunatv-clients::cms`              | `ac=videolist/videolist&ids/list` 三接口 + 播放分组择优 `isBetterEpisodeGroup` 照移植 |
| `lib/hls-loader.ts` 熔断逻辑                                            | 前端保留（浏览器侧）               | 服务端只涉代理，不需移植                                                              |
| `lib/ai-orchestrator.ts`                                                | `lunatv-clients::ai`               | SSE 透传 + Tavily 降级                                                                |
| `lib/cron-scheduler.ts`                                                 | `tokio-cron-scheduler` 封装        | 任务注册表 + 全局锁语义对齐                                                           |
| `lib/douban*.ts` `tmdb.client.ts` `emby.client.ts` `bilibili-wbi.ts` 等 | `lunatv-clients::*`                | 逐一对照移植；WBI 为纯算法                                                            |
| `lib/download/*`                                                        | 浏览器端保留；Flutter 端 Dart 重写 | 不进 Rust                                                                             |
