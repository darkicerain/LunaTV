<div align="center">

[![English Doc](https://img.shields.io/badge/Doc-English-blue)](README_EN.md)
[![中文文档](https://img.shields.io/badge/文档-中文-blue)](README.md)

</div>

---

# LunaTV Enhanced Edition

<div align="center">
  <img src="public/logo.png" alt="LunaTV Logo" width="120">
</div>

> 🎬 **LunaTV Enhanced Edition** 是基于 MoonTV 深度二次开发的全功能影视聚合播放平台。在原版基础上新增了 **YouTube 集成**、**网盘搜索**、**AI 推荐**、**短剧功能**、**IPTV 直播**、**Bangumi 动漫**、**播放统计**、**弹幕系统**等 60+ 重大功能增强，打造极致的在线观影体验。

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-16.3.6-000?logo=nextdotjs)
![React](https://img.shields.io/badge/React-19.3.0-61dafb?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8.3-3178c6?logo=typescript)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-4.1.18-38bdf8?logo=tailwindcss)
![ArtPlayer](https://img.shields.io/badge/ArtPlayer-5.4.0-ff6b6b)
![HLS.js](https://img.shields.io/badge/HLS.js-1.7.4-ec407a)
![mpegts.js](https://img.shields.io/badge/mpegts.js-1.8.2-8e24aa)
![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-green)
![Docker Ready](https://img.shields.io/badge/Docker-ready-blue?logo=docker)
![Version](https://img.shields.io/badge/Version-6.7.0-orange)

</div>

---

## 📢 项目说明

本项目是在 **MoonTV** 基础上进行的深度二次开发版本，从 **v4.3.1** 版本开始，持续迭代至当前 **v6.7.0**，累计新增 70+ 重大功能模块，450+ 细节优化。所有新增功能详见 [CHANGELOG](CHANGELOG)。

## ⚠️ 重要声明

本项目仅供学习交流使用，请勿用于商业用途。所有视频内容均来自第三方平台，本项目不存储任何视频文件。使用本项目产生的任何法律责任由使用者自行承担。

## 💡 核心增强亮点

### 📚 本地影视目录（Catalog）

本站最核心的改动：把「每个视频源各自实时搜索」的模型，改成「先把所有采集源同步成本地目录，再基于本地目录检索/换源/展示」。

- **全量与增量同步**：按视频源分页拉取苹果 CMS 数据入库（`catalog_profiles` 档案 / `catalog_members` 源成员 / `catalog_clusters` 判重簇）；支持一次性全量重跑与按 `ac=list` 分类树增量的定时更新，任务可续跑、可中断、带进度
- **判重合并 v2**：以标题归一、season、年份、语言、地区等特征聚类，自动合并同一内容的多个源；评分不参与判重；无法确定的进入「待确认队列」，后台可查看判重证据、各源成员原始元数据与播放直链，手动合并或撤销
- **元数据自动充实**：档案元数据取信优先级 **豆瓣 > TMDB > CMS**；无豆瓣 ID 的档案走豆瓣相似度搜索补 ID，并做 TMDB ID 匹配；对 tv/movie 类型全量同步评分、简介、演员等信息（评分只存 `catalog_external_ids`，查询时关联取回，不在大表冗余）
- **语言/地区归一化**：普通话 / 国语 / 汉语普通话、大陆 / 中国大陆 等同义值自动归并，提供一次性存量迁移
- **本地检索取代逐源搜索**：`/api/catalog/search` 以 profile 为主列（一个档案只出一条结果），关键词同时匹配标题、演员/导演（`catalog_people`）、标签（`catalog_tags`）；`/browse` 的「影视资源」Tab 支持分类/年份/地区/语言点击筛选，空条件按热度浏览全库；换源与取播放直链直接读本地索引，不再逐个请求远端 CMS
- **品类配置化与成人频道**：kind（movie/tv/anime/short/doc/adult）可配置，视频源分类映射支持编辑与有效性检测；新增 `/adult` 频道页与首页「成人热门」模块
- **播放记录 / 收藏 / 短剧统一以档案 ID 为准**：短剧卡片就是「带 `source_key` 的真实源条目」，走普通 CMS 播放路径；收藏与播放记录写入时经 `catalog_record_map` 关联到目录档案（`cluster_id`），不再有独立的短剧伪源
- **后台管理**：独立后台布局（前台组件不再挂载于 `/admin`），「视频目录」页可查看档案、判重证据、待确认队列、分类映射与同步控制；`admin_config` 采用 key/value 多行结构
- **可观测与可调**：同步、判重、元数据同步、定时任务均可在后台开关与配置 Cron；目录库可独立配置（`CATALOG_DB_*` / `CATALOG_CACHE_*`），未配置时整体优雅降级回旧行为
- 设计文档见 [CATALOG_DESIGN.md](CATALOG_DESIGN.md)，逐条决策与踩坑记录见 [CATALOG_DECISIONS.md](CATALOG_DECISIONS.md)

### 🎥 内容生态扩展

- **多人观影房**：支持同步播放、屏幕共享、实时聊天、语音通话，WebRTC 实时传输，画质预设可调 → [详细文档](docs/deployment/WATCH_ROOM_DEPLOYMENT.md)
- **Emby 私有库**：完整的 Emby 媒体服务器集成，支持免密登录、认证模式切换和多音轨播放 → [详细文档](docs/integration/EMBY_GUIDE.md)
- **YouTube 集成**：完整的 YouTube 搜索、播放、直播功能，支持热门视频和地区选择器
- **Bilibili 集成**：Bilibili 搜索和播放功能，支持 UP主视频、热门视频、QR码登录、Cookie管理
- **网盘搜索**：集成高级筛选和缓存管理的网盘资源搜索，PanSou 支持身份认证
- **ACG 种子搜索**：Mikan Project 双源系统 + Nyaa 搜索，支持种子下载链接导出，丰富的动漫资源
- **IPTV 直播**：m3u/m3u8 订阅、FLV 直播流、EPG 节目单、M3U 导入导出
- **Bangumi 动漫**：动漫信息智能检测、API 集成
- **繁体中文搜索**：智能繁简转换、多策略搜索
- **搜索列表视图**：支持列表/网格双视图模式切换，列表模式带图片预览和快捷播放
- **豆瓣快速信息面板**：移动端 ActionSheet 接入豆瓣详情，支持 quick-info 和 suggest API

### 🎬 播放器增强

- **TMDB Hero Banner**：播放页以 TMDB backdrop 为主视觉，展示 logo、海报、评分、简介，支持多季徽章
- **剧集选择器增强**：手动速度测试功能，实时显示源状态徽章（可用/不可用/测试中）
- **控制栏透明度控制**：可自定义控制栏遮挡度（10-80%），实时调整透明度和模糊效果，改善字幕可见性
- **快进快退按钮**：可自定义时间间隔的快进快退按钮，Netflix 风格设计，响应式布局
- **超宽显示器适配**：视频显示模式控制，完美支持超宽显示器
- **片头片尾跳过预设**：灵活的片头片尾模板系统，支持导入导出和验证
- **播放速率持久化**：记住播放速率设置，跨会话保持
- **多音轨支持**：Emby 播放自动选择浏览器兼容音轨，支持音轨切换；支持自定义 X-Emby-Authorization 请求头
- **视频分辨率筛选**：自动推断视频流分辨率并支持按分辨率筛选源
- **直播流播放**：直播由 flv.js 迁移至 mpegts.js，FLV/HLS 直播流更稳定；iOS 17.1+ 启用 `preferManagedMediaSource` 硬解
- **广告过滤**：URL 关键字检测 + 自定义去广告代码，兼容 hls.js 标准加载

### 🔔 内容追踪系统

- **即将上映提醒**：完整的即将上映内容关注列表和提醒系统
- **自动发布通知**：收藏内容发布时自动推送通知
- **邀请码系统**：支持邀请码注册、历史记录和管理功能

### 🤖 智能推荐系统

- **AI 智能助手**：支持 GPT-5/o 系列模型，流式传输 → [详细文档](docs/features/AI_FEATURES.md)
- **Tavily 搜索模式**：无需 AI API 的搜索模式
- **TMDB 演员搜索**：完整的演员搜索、过滤和缓存
- **发布日历**：即将上映内容预览和跟踪

### 💬 弹幕生态系统

- **第三方弹幕 API**：集成腾讯、爱奇艺、优酷、B站等主流平台
- **智能性能优化**：分级渲染、Web Worker 加速
- **手动弹幕匹配**：精准获取对应弹幕
- **综合设置面板**：完整的弹幕配置

### 📊 性能与监控

- **首屏与导航提速**：卡片收藏/提醒状态复用整份列表缓存（首页 `/api/favorites` 由 34 次请求降到 2 次）；首页逐块渲染，先到的数据先显示，不再被最慢的数据源整屏阻塞
- **游客免登录观看**：游客可直接浏览与播放，播放记录/收藏存浏览器本地；登录仅用于跨设备同步
- **性能监控仪表板**：完整的 API 性能监控系统
- **流量监控系统**：真实流量监控、域名分解
- **播放统计增强**：记录用户登入 IP、归属地（城市/省份/国家）、设备类型、浏览器及操作系统，管理员可在统计面板查看
- **Kvrocks 持久化**：高性能缓存系统
- **TanStack Query 全面集成**：
  - 智能数据缓存和自动重新验证
  - 无限滚动优化（豆瓣、短剧页面）
  - 虚拟滚动提升大列表性能
  - 统一的 API 缓存策略（2小时）
  - 减少不必要的网络请求和重复渲染

## 🚀 快速开始

### Docker 部署（推荐）

```bash
# 克隆项目
git clone https://github.com/SzeMeng76/LunaTV.git
cd LunaTV

# 复制环境变量配置
cp .env.example .env

# 编辑 .env 文件，配置必要的环境变量
nano .env

# 启动服务
docker-compose up -d
```

访问 `http://localhost:3000` 即可使用。

### 本地开发

```bash
# 安装依赖
pnpm install

# 启动开发服务器
pnpm dev
```

**详细部署指南**：[查看完整部署文档](docs/deployment/DEPLOYMENT.md)

## 📚 文档导航

### 核心文档

- 📖 [完整文档中心](docs/README.md) - 所有文档的导航页
- 🚀 [部署指南](docs/deployment/DEPLOYMENT.md) - Docker、Vercel 等部署方式
- ⚙️ [配置说明](docs/deployment/CONFIGURATION.md) - 环境变量和功能配置
- 📱 [移动端使用](docs/mobile/MOBILE.md) - 移动端 APP 和 AndroidTV 使用

### 影视目录（Catalog）

- 📚 [目录系统设计](CATALOG_DESIGN.md) - 数据模型、同步与判重流程、双存储拆分
- 🧭 [目录设计决策记录](CATALOG_DECISIONS.md) - 逐条决策、取舍与踩坑

### 功能文档

- 🤖 [AI 功能详解](docs/features/AI_FEATURES.md)
- 📥 [下载功能](docs/features/DOWNLOAD_FEATURES.md)
- 📺 [虚拟滚动指南](docs/features/VIRTUAL_SCROLL_GUIDE.md)
- 🎥 [观影房部署](docs/deployment/WATCH_ROOM_DEPLOYMENT.md)

### 集成指南

- 🎬 [Emby 集成](docs/integration/EMBY_GUIDE.md)
- 📺 [TVBox 集成](docs/integration/TVBOX.md)
- 🔒 [TVBox 安全](docs/integration/TVBOX_SECURITY.md)

### 认证配置

- 🔐 [OIDC 认证](docs/authentication/OIDC_SETUP.md)
- 💬 [Telegram 认证](docs/authentication/TELEGRAM_AUTH.md)
- 🌐 [可信网络](docs/authentication/TRUSTED_NETWORK.md)

### 高级配置

- 🔧 [代理配置](docs/advanced/PROXY_CONFIG.md)
- 🚫 [广告过滤](docs/advanced/CUSTOM_AD_FILTER.md)
- ⏭️ [跳过控制器](docs/advanced/SKIP_CONTROLLER_GUIDE.md)

## 🔧 技术栈

- **前端框架**：Next.js 16.3.6 + React 19.3.0
- **开发语言**：TypeScript 5.8.3
- **样式方案**：TailwindCSS 4.1.18
- **UI 组件**：MUI 9.5.0（后台）+ 自研前台组件
- **视频播放**：ArtPlayer 5.4.0 + HLS.js 1.7.4 + mpegts.js 1.8.2
- **状态管理**：TanStack Query 5.105.1（全面迁移完成，优化数据获取和缓存）
- **数据存储**：元数据与缓存双存储拆分 —— 元数据存关系数据库（SQLite / PostgreSQL / MySQL，`METADATA_DB_TYPE`），缓存存 KV（Kvrocks / Redis / Upstash，`CACHE_DB_TYPE`）；影视目录库可独立配置（`CATALOG_DB_TYPE` / `CATALOG_CACHE_TYPE`）。不设置 `METADATA_DB_TYPE` 时保持旧的单体模式（`NEXT_PUBLIC_STORAGE_TYPE`）
- **本地存储**：better-sqlite3（自托管推荐，容器需挂载持久卷）
- **部署方案**：Docker / Vercel / Render / 腾讯云 EdgeOne（Vercel 等无持久磁盘环境建议 `CATALOG_DB_TYPE=none` 关闭目录功能）

## 📜 更新日志

查看 [CHANGELOG](CHANGELOG) 了解所有版本更新内容。

## 🔐 安全与隐私

详细的安全配置和隐私保护说明请查看 [安全文档](docs/security/SECURITY.md)。

## 📄 License

[![CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc-sa/4.0/)

本项目采用 [CC BY-NC-SA 4.0 协议](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans) 开源。

**这意味着**：

- ✅ 您可以自由地分享、复制和修改本项目
- ✅ 您必须给予适当的署名，提供指向本许可协议的链接
- ❌ 您不得将本项目用于商业目的
- ⚠️ 若您修改、转换或以本项目为基础进行创作，您必须以相同的许可协议分发您的作品

© 2025-2026 LunaTV Enhanced Edition & Contributors

基于 [MoonTV](https://github.com/MoonTechLab/LunaTV) 进行二次开发。

## 🙏 致谢

### 原始项目

- [MoonTV](https://github.com/MoonTechLab/LunaTV) — 项目原始版本
- [Selene](https://github.com/MoonTechLab/Selene) — 官方移动端 APP（iOS / Android 手机）
- [Selene-TV](https://github.com/MoonTechLab/Selene-TV) — 官方 Android TV 客户端，针对遥控器设备优化
- [LibreTV](https://github.com/LibreSpark/LibreTV) — 灵感来源

### 核心依赖

- [Next.js](https://nextjs.org/) — React 框架
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) — 强大的网页视频播放器
- [HLS.js](https://github.com/video-dev/hls.js) — HLS 流媒体支持
- [TanStack Virtual](https://github.com/TanStack/virtual) — 虚拟滚动组件
- [Tailwind CSS](https://tailwindcss.com/) — CSS 框架

### 数据源与服务

- [豆瓣](https://movie.douban.com/) — 影视信息数据
- [TMDB](https://www.themoviedb.org/) — 电影数据库
- [Bangumi](https://bangumi.tv/) — 动漫信息

### 设计与实现参考

本项目在开发过程中参考了以下优秀开源项目的设计思路和实现方案：

- **[MoonTVPlus](https://github.com/mtvpls/MoonTVPlus)** — 观影室同步播放、移动端优化等功能实现参考
- **[DecoTV](https://github.com/Decohererk/DecoTV)** — TVBox 安全策略、性能优化、UI 设计等实现参考

感谢这些项目及其作者的开源贡献和优秀实现！

### 特别感谢

- 所有提供免费影视接口的站点
- 开源社区的贡献者们
- 使用并反馈问题的用户们

---

## 📊 Star History

<a href="https://www.star-history.com/?repos=SzeMeng76%2FLunaTV&type=date&legend=top-left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=SzeMeng76/LunaTV&type=date&theme=dark&legend=top-left&sealed_token=iij9XuMQwh5rb8SNAKGkKG5rQoIEeYszjWID7ySfhAdCizmcs0StkAebYFZMZOzsSKDK1sYEu3OfbTZO9KQmhzwxg11xBpI8j_clH-lZWfr14521J0-L7Q" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=SzeMeng76/LunaTV&type=date&legend=top-left&sealed_token=iij9XuMQwh5rb8SNAKGkKG5rQoIEeYszjWID7ySfhAdCizmcs0StkAebYFZMZOzsSKDK1sYEu3OfbTZO9KQmhzwxg11xBpI8j_clH-lZWfr14521J0-L7Q" />
    <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=SzeMeng76/LunaTV&type=date&legend=top-left&sealed_token=iij9XuMQwh5rb8SNAKGkKG5rQoIEeYszjWID7ySfhAdCizmcs0StkAebYFZMZOzsSKDK1sYEu3OfbTZO9KQmhzwxg11xBpI8j_clH-lZWfr14521J0-L7Q" />
  </picture>
</a>

---

<div align="center">

**如果这个项目对你有帮助，请给个 ⭐ Star 支持一下！**

Made with ❤️ by LunaTV Enhanced Edition Team

</div>
