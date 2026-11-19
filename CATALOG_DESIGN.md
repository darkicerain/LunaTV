# 播放源本地化目录与跨源去重关联 · 方案设计

> 目标：把各视频源（CMS 采集源）的**播放源元数据**同步到本地，建立**一份去重的关联关系**，让用户搜索/换源时**直接命中本地目录**，而不是每次向每个源发起实时搜索。
>
> 版本：**v3 设计稿（已采纳全部决策）** · 适用分支：`dev`（v6.6.5）· 日期：2026-11-18
> 本版仅为**方案设计**，不含编程实现。

---

## 0. 一句话结论

做 **以影片为单位的聚合档案（VideoProfile / Cluster）+ 跨源成员映射表**，对**全部视频源的全部条目元数据**做本地镜像，采用 **catalog-first + 实时回源自学习**：

1. **种子回填**（一次性）：用现有播放记录 / 收藏记录（已含 `douban_id` + `source_name`）立即建目录，上线即有命中率；
2. **行为驱动沉淀**（常驻）：搜索/详情/收藏旁路写入，覆盖新出现的条目；
3. **全量元数据同步**（默认启用，**不设条数上限**）：分页遍历所有启用源，只存最小列，可断点续跑 + 按水位增量；**详情与播放直链不逐条抓**（N+1 不可接受），只按访问热度回源填充。

### ✅ 已确认的设计决策（v3 采纳；v2 的四项保留并细化）

| # | 决策 | 对方案的直接影响 |
|---|---|---|
| 1 | **两套独立配置**：元数据库配置（type 可选常用关系型数据库）+ 缓存数据配置（type 可选常用 KV 数据库） | 新增 `CATALOG_DB_*` 与 `CATALOG_CACHE_*` 两组环境变量；元数据走关系型（SQLite / PostgreSQL / MySQL…），缓存走 KV（Redis / Kvrocks / Upstash）；见 §3.7 |
| 2 | **新增关系表结构**（元数据） | 目录（档案/成员/外部ID/索引/同步游标/审核队列/审计）用正式表建模，不挤在通用 KV `cache` 里；见 §3.4 DDL；跨方言可移植性见 §3.4 末 |
| 3 | **播放直链要存**（缓存侧） | 双存储分工：关系库 = 目录权威元数据；KV = 播放直链/热查询缓存；见 §3.5 |
| 3b | **缓存 TTL = 7 天；容量不设上限** | `cat:play:*` 等缓存项默认 TTL 7 天；**不设总容量上限、不做 LRU 强制逐出**，增长由 TTL 自然收敛 + 监控告警；见 §3.5、§7 |
| 3c | **同步范围不设上限，同步所有数据** | 取消"每源 ≤ 2 万条"配额；Tier C 全量遍历所有源所有分页（可续跑）；见 §5 |
| 4 | **需要人工审核** | 后台待确认队列 + 合并/拆分/升级为必备交付；**暂不做通知推送**（决策 4b） |
| 5 | **播放记录与收藏记录改用本地 ID**（cluster_id） | 用户记录主键从 `source+vodId` 改为本地 `cluster_id`；含一次性迁移与双向兼容；见 §4.2 |
| 6 | **后台前端独立管理页面 + 独立布局** | 不复用前台 `src/app/layout.tsx`；新建后台路由组 + 专用 layout（侧边栏导航、桌面优先），并把 369KB 的 `admin/page.tsx` 拆分；见 §6.4 |

架构定位：**双数据源**——结构化关联与用户记录走关系型数据库，高频易失效的播放直链与热查询走 KV 缓存。

---

## 1. 现状（代码事实）

| 环节 | 现状实现 | 位置 |
|---|---|---|
| 聚合搜索 | 对**每个可用源**并发 `searchFromApi`，单源 10s 超时 `Promise.race` + `Promise.allSettled`，结果扁平化拼接 | [src/app/api/search/route.ts](src/app/api/search/route.ts)、[src/app/api/search/ws/route.ts](src/app/api/search/ws/route.ts) |
| 源协议 | 苹果CMS(maccms)：`?ac=videolist&wd=`（搜索）、`?ac=videolist&ids=`（详情）、`?ac=list`（分类）、`?ac=videolist&t=&pg=`（列表）；响应含 `pagecount`/`total` | [src/lib/config.ts](src/lib/config.ts)、[src/app/api/source-browser/list/route.ts](src/app/api/source-browser/list/route.ts) |
| 单条记录字段 | `vod_id / vod_name / vod_pic / vod_remarks / vod_year / vod_class / vod_content / type_name /` **`vod_douban_id`** `/ vod_play_url`（`组1$$$组2`，组内 `标题$URL#标题$URL`） | [src/lib/downstream.ts:36-48](src/lib/downstream.ts:36) |
| 播放分组择优 | 已按"是否媒体直链 + 集数长度"选最优分组（`isBetterEpisodeGroup`） | [src/lib/downstream.ts:14-33](src/lib/downstream.ts:14) |
| **已有的跨源身份线索** | `vod_douban_id` → `SearchResult.douban_id` 全链路传递；播放记录/收藏/视频缓存/HeroBanner 已用它做唯一标识；排序时有 ID 加分 | [src/lib/types.ts:31](src/lib/types.ts:31)、[src/lib/video-cache.ts:64](src/lib/video-cache.ts:64)、[src/lib/search-ranking.ts:135](src/lib/search-ranking.ts:135) |
| 标题变体/繁简 | `generateSearchVariants`（数字变体、标点变体）、`switch-chinese` 繁简转换 | [src/lib/downstream.ts:437](src/lib/downstream.ts:437) |
| 缓存 | 进程内搜索页缓存（10min、1000 条）；各源专用 `*-cache.ts`；通用 `db.getCache/setCache/deleteCache/scanKeys` | [src/lib/search-cache.ts](src/lib/search-cache.ts)、[src/lib/redis-base.db.ts:777-873](src/lib/redis-base.db.ts:777) |
| 后台任务 | `/api/cron`：全局锁 + 5 分钟最小间隔 + `processBatch(concurrency=5, batchSize=10)` + `withTimeout` + `withRetry` | [src/app/api/cron/route.ts](src/app/api/cron/route.ts) |
| 源排序权重 | `SourceConfig[].weight`（默认 50） | [src/app/api/source-weights/route.ts](src/app/api/source-weights/route.ts) |

**关键结论：项目已经具备"外部 ID（豆瓣）"和"标题变体归一"两块拼图，缺的是把它们落成一张持久化的关联表，以及把搜索路径从"实时扇出"改成"目录优先"。**

---

## 2. 为什么不直接做"全量镜像"

| 方案 | 数据量 | 评价 |
|---|---|---|
| 全量镜像所有源的**全部字段 + 详情** | 单源常见 10万–200万 条 × 20+ 源 → **千万级**记录，且详情要 N+1 次请求 | ❌ 不可行：详情请求数 = 条目数，跑不完也没人看 |
| 只做查询结果缓存（**现状**） | 小 | ❌ 只有"同词同页"命中，换词/换源/换季都命中不了；无法回答"这部片有哪些源能播" |
| **本方案（决策 3c）：全量列表元数据 + 详情按需** | 列表接口一次返回 20–30 条 → 请求数 = 条目数 / 页大小（可控） | ✅ **可行且已选定**：同步"所有数据"的**列表级最小列**（GB 级、可续跑），而详情/播放直链只在被访问时按需抓取。这样"覆盖全"与"成本可控"同时成立 |

> 关键洞察：**全量同步的成本不在存储，而在逐条抓详情。** 只要坚持"列表元数据全量、详情按热度"，无上限同步是自托管下完全合理的选择。

参考业界做法：这属于经典的 **record linkage / entity resolution**（记录链接 / 实体消解）问题——标准解法是 **blocking（分块缩小候选）→ scoring（多特征打分）→ threshold（高置信自动合并 / 中间置信进人工审核队列）**，而不是单一"标题相等"判断。
同类影音项目（如 MoviePilot / NAStool 系）也是以**外部元数据库（TMDB/豆瓣）的稳定 ID 作为聚合主键**，再把不同来源的实例挂到该主键下——印证了"必须有第三方权威 ID 作为最高优先级"的设计。

---

## 3. 数据模型

### 3.1 核心对象

```mermaid
erDiagram
    VIDEO_PROFILE ||--o{ CLUSTER_MEMBER : "包含"
    CLUSTER_MEMBER }o--|| SOURCE : "属于"
    VIDEO_PROFILE ||--o{ EXTERNAL_ID : "标识"
    VIDEO_PROFILE ||--o{ ALIAS : "别名"
    SOURCE ||--o| SOURCE_STATE : "同步游标"
    VIDEO_PROFILE ||--o{ MERGE_LOG : "合并审计"
    VIDEO_PROFILE ||--o{ USER_MEDIA_RECORD : "用户记录(本地ID)"

    VIDEO_PROFILE {
        string clusterId PK "pl_xxx"
        string canonicalTitle
        string normTitle "归一化标题(索引键)"
        int year
        string kind "movie|tv|anime|short|doc"
        string poster
        string seasonToken "季/部归一标记"
        int episodeCountMax
        string primaryExtIdType "douban|tmdb|imdb|bangumi"
        string primaryExtId
        long lastConfirmedAt
    }
    CLUSTER_MEMBER {
        string sourceKey PK "源 key"
        string vodId PK "源内 vod_id"
        string clusterId FK
        string rawTitle
        int episodeGroupCount
        long firstSeenAt
        long lastSeenAt
        int hitCount
        int missStreak "连续未确认次数"
        string state "active|stale|dead"
    }
    EXTERNAL_ID {
        string idType PK
        string idValue PK
        string clusterId FK
    }
    SOURCE_STATE {
        string sourceKey PK
        string tier "hot|full"
        long cursorPage
        long watermarkUpdatedAt
        int profileCount
        int staleCount
    }
    MERGE_LOG {
        string logId PK
        string action "merge|split|confirm|reject"
        string from "clusterA"
        string to "clusterB"
        float score
        string actor "system|user:admin"
    }
    USER_MEDIA_RECORD {
        string username PK
        string clusterId PK "本地 ID（决策 5）"
        string kind "playrecord|favorite|reminder"
        string activeSourceKey "当前所选源（属性，可切换）"
        string activeVodId
        int episodeIndex "续播定位"
        int playTime
    }
```

### 3.2 双存储职责划分（决策 1 + 2 + 3）

| 存储 | 承载内容 | 理由 |
|---|---|---|
| **元数据库（关系型，type 可配；新增表见 §3.4）** | 目录档案 `catalog_profiles`、跨源成员映射 `catalog_members`、外部 ID `catalog_external_ids`、别名 `catalog_aliases`、标题索引 `catalog_title_index`、同步游标 `catalog_source_state`、审核队列 `catalog_review_queue`、审计 `catalog_merge_log`、目录元信息 `catalog_meta`；**以及改用本地 ID 后的播放记录 / 收藏 / 追剧提醒**（§4.2） | 去重/关联是**关系查询**（按标题/外部ID找候选、join 展开成员、按状态过滤队列）；需要真索引与事务；用户数据本就有关系型需求 |
| **缓存数据库（KV，type 可配）** | **播放直链缓存 `cat:play:*`**（决策 3）、热查询结果 `cat:q:*`、blocking 候选桶 `cat:bl:*`、同步锁与进度广播 | 播放直链**读写极热、需要自动过期**，KV+TTL 最合适；不需要被查询，只按 key 直取 |

> 原则：**"能被查询的" 放 SQL；"只按 key 直取且会过期的" 放 KV。** 索引层（`catalog_title_index` / `cat:bl:*`）永远可从 `catalog_profiles` + `catalog_members` 重建，坏了可丢弃重建。

### 3.2.1 KV 侧 key 方案（只放易失效/热数据）

| Key | 类型 | 用途 | TTL（决策 3b） |
|---|---|---|---|
| `cat:play:<clusterId>:<sourceKey>:<vodId>` | string(JSON) | **播放直链缓存**：播放分组摘要 + 择优后的 `episodes[]` + `detect` 状态 | **7 天**（统一默认值，可配置；播放失败即时失效） |
| `cat:q:<normQuery>` | string(JSON) | 预计算的聚合搜索结果（热查询） | **7 天**（可用请求级 `Cache-Control` 单独收紧） |
| `cat:bl:<normTitlePrefix>:<yearBucket>` | set(memberRef) | 同步期 blocking 候选加速（元数据检索仍以 SQL 为主） | **7 天**（可重建） |
| `cat:sync:lock` | string + `SETNX`/EX | 同步任务全局锁 | 30 分钟（锁，不属于业务缓存） |
| `cat:sync:progress` | string(JSON) | 同步进度实时广播（UI 读进度，避免打库） | 5 分钟（临时状态） |

> **容量策略（决策 3b：不设上限）**：不对 `cat:*` 设总量上限、不配置 LRU 强制逐出。理由：直链体积虽大但**都有 7 天 TTL**，稳态占用 ≈ "7 天内被访问过的条目 × 平均体积"，是可预测的，不会无界增长。
> 取而代之的是**监控 + 告警**：暴露 `cat:play:*` 键数、命中率、估算占用字节、逐出率（若 KV 侧本身配了 maxmemory 则会逐出）。超过阈值时后台提示，管理员可选择调低 TTL 或主动清理前缀。
> ⚠️ 运维注意：若 KV 服务端配置了 `maxmemory` + `allkeys-lru`，仍可能提前逐出，属于可接受行为（回源即可）；建议自托管为缓存实例预留充足内存。

> 约束：KV key 前缀统一 `cat:`，与现有 `u:*`（用户数据）、`sys:migration:*` 不冲突；批量写用 pipeline（`redis-base.db.ts` 已有重试与 pipeline 基础）。

> 说明：档案主体、成员映射、外部 ID/别名索引**不放 KV**，由 §3.4 的关系表承载——去重与候选检索用 SQL 索引实现，语义比 set 更清晰、更易审计与纠错。

### 3.3 标题归一化（决定成败，必须先做好）

归一化管道（`src/lib/catalog/normalize.ts`）：

1. Unicode NFKC + **全角→半角**；
2. **繁→简**（复用已引入的 `switch-chinese`，与现有 `downstream.ts` 转换器保持一致）；
3. 小写化、删除 HTML 标签（复用现有 `cleanHtmlTags`）；
4. 去除源站常见噪声：前缀站名水印（`[xxx]`、`【xxx】`、`xxx工作室`）、`HD/1080P/蓝光/完结/更新至N集/TC/抢先版` 等质量与状态词；
5. 标点与空白归一（`：:！!？?·.-_` → 空格折叠）；
6. **季/部标记抽取为独立字段**（关键，防止错并）：
   - `第N季 / 第N部 / SEASON N / S0N / Ⅱ Ⅲ Ⅳ(罗马) → 阿拉伯数字`，与现有 `generateNumberVariant` 逻辑对齐；
   - 输出 `seasonToken`（空表示无季标记）；
7. 数字与中文数字互转（`第二季 ↔ 第2季`）→ 写入别名索引而非主索引，避免不同作品被强行合并；
8. 生成 `normTitle`（去空格后的紧凑形式）与 `normTitlePrefix`（前 3 字符，用于 blocking）。

> 归一化必须**版本化**（`catalog_profiles.norm_version` + `catalog_meta.norm_version`），规则升级时可全量重建索引，避免历史脏数据永久污染。

### 3.3.1 逻辑实体 → 元数据库表映射

上文 ER 图是**逻辑模型**，物理落地按 §3.4 的关系表：

| ER 实体 | 元数据库表 | ER 字段 → 列 |
|---|---|---|
| VIDEO_PROFILE | `catalog_profiles` | `normTitle`→`norm_title`、`seasonToken`→`season_token`、`episodeCountMax`→`episode_count_max`、`primaryExtId*`→`primary_ext_*`、`lastConfirmedAt`→`last_confirmed_at` |
| CLUSTER_MEMBER | `catalog_members` | `sourceKey`→`source_key`、`missStreak`→`miss_streak`、`episodeGroupCount`→`episode_group_cnt` |
| EXTERNAL_ID | `catalog_external_ids` | — |
| ALIAS | `catalog_aliases` + `catalog_title_index(key_type='alias')` | — |
| SOURCE_STATE | `catalog_source_state` | `watermarkUpdatedAt`→`watermark_ms` |
| MERGE_LOG | `catalog_merge_log` | `actor`→`actor`、新增 `snapshot`（撤销依据） |
| （新增）审核队列 | `catalog_review_queue` | 见 §4.1、§6.3 |
| （新增）用户记录本地 ID 化 | `user_media_records` + `catalog_record_map` | 见 §4.2 |
| （新增）直链缓存 | KV `cat:play:*`（**不在关系库**） | 见 §3.5 |

### 3.4 元数据库表结构（新增，决策 1 + 2）

决策 1 把元数据库做成**可配置的关系型后端**。DDL 以 SQLite 为默认实现，同时保持**跨方言可移植**（PostgreSQL / MySQL 只需替换类型别名与建表包装）：

| 抽象类型 | SQLite | PostgreSQL | MySQL |
|---|---|---|---|
| 文本主键 | `TEXT` | `TEXT` | `VARCHAR(191)` |
| 时间戳 | `INTEGER`（epoch ms） | `BIGINT` | `BIGINT` |
| 布尔 | `INTEGER` 0/1 | `SMALLINT` | `TINYINT(1)` |
| JSON 载荷 | `TEXT` | `JSONB` | `JSON` |
| 浮点分数 | `REAL` | `REAL` | `DOUBLE` |
| 外键 | 可选（现有代码不用外键，靠应用层级联） | 支持 | 支持 |

实现方式：延续 [src/lib/sqlite.db.ts](src/lib/sqlite.db.ts) 现有风格——`initTables()` 内 `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`、`PRAGMA journal_mode = WAL` 已开启、`INTEGER` 存 epoch 毫秒、JSON 字段用 `TEXT`。DDL 以**方言适配器**产出（`catalog/ddl.<dialect>.ts`），列名与语义保持完全一致。

```sql
-- 1) 聚合档案（去重后的"一部作品"）
CREATE TABLE IF NOT EXISTS catalog_profiles (
  cluster_id        TEXT PRIMARY KEY,          -- pl_xxx（nanoid）
  canonical_title   TEXT NOT NULL,
  norm_title        TEXT NOT NULL,             -- 归一化标题（检索主键）
  season_token      TEXT NOT NULL DEFAULT '',  -- 季/部归一标记（防错并）
  year              INTEGER NOT NULL DEFAULT 0,
  kind              TEXT NOT NULL DEFAULT '',  -- movie|tv|anime|short|doc|''
  type_name         TEXT,
  poster            TEXT,
  episode_count_max INTEGER NOT NULL DEFAULT 0,
  primary_ext_type  TEXT,                      -- douban|tmdb|imdb|bangumi|NULL
  primary_ext_id    TEXT,
  meta_source       TEXT NOT NULL DEFAULT 'cms', -- 展示元数据取信来源（§4.6）
  meta_rank         INTEGER NOT NULL DEFAULT 1,  -- douban=3 > tmdb=2 > cms=1
  member_count      INTEGER NOT NULL DEFAULT 0,
  hit_count         INTEGER NOT NULL DEFAULT 0,
  norm_version      INTEGER NOT NULL DEFAULT 1,
  state             TEXT NOT NULL DEFAULT 'active', -- active|merged|split|dead
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  last_confirmed_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cp_normtitle ON catalog_profiles(norm_title, season_token);
CREATE INDEX IF NOT EXISTS idx_cp_extid     ON catalog_profiles(primary_ext_type, primary_ext_id);
CREATE INDEX IF NOT EXISTS idx_cp_title     ON catalog_profiles(canonical_title);
CREATE INDEX IF NOT EXISTS idx_cp_state     ON catalog_profiles(state, updated_at);

-- 2) 跨源成员映射（去重的核心：源内 vod_id → cluster，唯一约束即判重）
CREATE TABLE IF NOT EXISTS catalog_members (
  source_key        TEXT NOT NULL,
  vod_id            TEXT NOT NULL,
  cluster_id        TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  raw_title         TEXT NOT NULL,
  raw_year          INTEGER NOT NULL DEFAULT 0,
  remarks           TEXT,
  episode_group_cnt INTEGER NOT NULL DEFAULT 0,
  has_ext_id        INTEGER NOT NULL DEFAULT 0,
  first_seen_at     INTEGER NOT NULL,
  last_seen_at      INTEGER NOT NULL,
  hit_count         INTEGER NOT NULL DEFAULT 0,
  miss_streak       INTEGER NOT NULL DEFAULT 0,
  state             TEXT NOT NULL DEFAULT 'active', -- active|stale|dead
  PRIMARY KEY (source_key, vod_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_cluster ON catalog_members(cluster_id, state);
CREATE INDEX IF NOT EXISTS idx_cm_state   ON catalog_members(state, last_seen_at);

-- 3) 外部 ID（多对一，L0/L1 判定的依据）
CREATE TABLE IF NOT EXISTS catalog_external_ids (
  id_type    TEXT NOT NULL,   -- douban|tmdb|imdb|bangumi
  id_value   TEXT NOT NULL,
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  source_key TEXT,            -- 该 ID 的来源（可信度追溯）
  created_at INTEGER NOT NULL,
  PRIMARY KEY (id_type, id_value)
);
CREATE INDEX IF NOT EXISTS idx_cei_cluster ON catalog_external_ids(cluster_id);

-- 4) 别名（繁简/数字变体/去水印名，扩大召回但不直接参与"仅标题相等"合并）
CREATE TABLE IF NOT EXISTS catalog_aliases (
  alias_norm  TEXT NOT NULL,
  cluster_id  TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  alias_type  TEXT NOT NULL,  -- t2s|s2t|digit|strip
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (alias_norm, cluster_id)
);

-- 5) 标题索引（等价于倒排；对 norm_title/别名/前缀建立可查表）
CREATE TABLE IF NOT EXISTS catalog_title_index (
  key_type   TEXT NOT NULL,   -- norm|alias|prefix3
  key_value  TEXT NOT NULL,
  cluster_id TEXT NOT NULL REFERENCES catalog_profiles(cluster_id) ON DELETE CASCADE,
  PRIMARY KEY (key_type, key_value, cluster_id)
);
CREATE INDEX IF NOT EXISTS idx_cti_key ON catalog_title_index(key_type, key_value);

-- 6) 同步游标与水位（Tier B/C 可断点续跑）
CREATE TABLE IF NOT EXISTS catalog_source_state (
  source_key        TEXT PRIMARY KEY,
  tier              TEXT NOT NULL,          -- hot|full
  cursor_page       INTEGER NOT NULL DEFAULT 0,
  cursor_type       TEXT,                   -- 当前分类
  supports_h_param  INTEGER,                -- 是否支持 ?h=<小时> 增量（探测结果）
  watermark_ms      INTEGER NOT NULL DEFAULT 0,
  profile_count     INTEGER NOT NULL DEFAULT 0,
  member_count      INTEGER NOT NULL DEFAULT 0,
  stale_count       INTEGER NOT NULL DEFAULT 0,
  last_run_at       INTEGER NOT NULL DEFAULT 0,
  last_status       TEXT,
  last_error        TEXT
);

-- 7) 人工审核队列（决策 4：必备）
CREATE TABLE IF NOT EXISTS catalog_review_queue (
  review_id    TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,   -- merge_candidate|split_suspect|ext_id_conflict
  left_cluster TEXT NOT NULL,
  right_cluster TEXT,
  score        REAL NOT NULL,
  evidence     TEXT NOT NULL,   -- JSON：命中的字段与打分明细（UI 对比卡片用）
  status       TEXT NOT NULL DEFAULT 'pending', -- pending|approved|rejected|auto_merged
  decided_by   TEXT,            -- user:<admin>
  decided_at   INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crq_status ON catalog_review_queue(status, created_at);

-- 8) 合并/拆分审计（可撤销，防误操作）
CREATE TABLE IF NOT EXISTS catalog_merge_log (
  log_id     TEXT PRIMARY KEY,
  action     TEXT NOT NULL,   -- merge|split|confirm|reject|undo
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  score      REAL,
  snapshot   TEXT NOT NULL,   -- JSON：操作前双方成员快照（撤销依据）
  actor      TEXT NOT NULL,   -- system|user:<admin>
  created_at INTEGER NOT NULL
);

-- 9) 目录元信息（归一化版本、统计缓存）
CREATE TABLE IF NOT EXISTS catalog_meta (
  key   TEXT PRIMARY KEY,     -- norm_version|built_at|schema_version|cache_ttl_seconds
  value TEXT NOT NULL
);

-- 10) 用户记录的本地 ID 化（决策 5）：身份 = cluster，正在看的源/集降为属性
--     这是"新形态"目标表；旧 play_records/favorites/reminders 保持不动用于灰度与回滚
CREATE TABLE IF NOT EXISTS user_media_records (
  username        TEXT NOT NULL,
  cluster_id      TEXT NOT NULL,          -- 本地 ID（决策 5 的核心变更）
  kind            TEXT NOT NULL,          -- playrecord|favorite|reminder
  active_source_key TEXT,                 -- 当前正在播放/收藏时所选的源（可为空，换源自动更新）
  active_vod_id   TEXT,
  -- 播放进度/续播定位
  episode_index   INTEGER NOT NULL DEFAULT 0,
  play_time       INTEGER NOT NULL DEFAULT 0,
  total_time      INTEGER NOT NULL DEFAULT 0,
  -- 展示快照（避免列表页必须 join 目录，也兼容目录被清理的情况）
  title           TEXT NOT NULL,
  cover           TEXT,
  year            TEXT,
  total_episodes  INTEGER NOT NULL DEFAULT 0,
  remarks         TEXT,
  douban_id       TEXT,
  type            TEXT,
  origin          TEXT,                   -- vod|live|shortdrama
  search_title    TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (username, cluster_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_umr_user_kind ON user_media_records(username, kind, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_umr_cluster   ON user_media_records(cluster_id);

-- 11) 旧 key → 本地 ID 的迁移映射（灰度/回滚/幂等迁移用）
CREATE TABLE IF NOT EXISTS catalog_record_map (
  old_key    TEXT PRIMARY KEY,   -- "<source>+<vodId>"（现有 generateStorageKey 格式）
  cluster_id TEXT NOT NULL,
  resolved   INTEGER NOT NULL DEFAULT 1,  -- 0=未能关联（保留旧 key 继续工作）
  created_at INTEGER NOT NULL
);
```

**迁移与兼容**

- 表全部用 `CREATE TABLE IF NOT EXISTS`，与现有 `initTables()` 一致，随进程启动自动建表；后续变更走 `catalog_meta.schema_version` + 增量 `ALTER`（项目现有做法是 `sys:migration:*` 标记，可沿用该思路）。
- 元数据访问通过新增的 **`ICatalogStore` 抽象**（见 §3.7、§8 P1），按 `CATALOG_DB_TYPE` 选择 SQLite / PostgreSQL / MySQL 驱动实现；不要求 SQL 能力的环境（如 Vercel + Upstash）直接禁用目录功能。
- **ON DELETE CASCADE**：SQLite 需确保外键可用；若不启用外键（现有表未使用外键），则由 Store 层显式删除从表行（沿用 `deleteUser()` 手动级联的既有模式）。
- **用户记录新表与旧表并存**：`user_media_records` 是决策 5 的目标形态；旧 `play_records` / `favorites` / `reminders` 在灰度期内**不删除**，通过 `catalog_record_map` 做双向映射，迁移完成并验证一致后再下线旧表（详见 §4.2）。

### 3.5 播放直链的存放与失效（决策 3 + 3b）

决策要求把播放直链也存下来，因此把"直链"做成**分层缓存**：

| 层级 | 内容 | 位置 | TTL / 失效 |
|---|---|---|---|
| L1 档案摘要 | `episode_group_cnt`、是否有媒体直链、集数、择优分组索引 | 元数据库 `catalog_members` | 常驻（元数据，不过期） |
| L2 **播放直链缓存** | 择优后的 `episodes[]` + `episodes_titles[]` + 检测状态 | **KV `cat:play:<clusterId>:<sourceKey>:<vodId>`** | **统一 7 天**（决策 3b）；播放成功可续期；播放失败即时失效 |
| L3 实时回源 | `getDetailFromApi` 现取 | — | 不缓存时走这里（现有逻辑） |

要点：

1. **写入时机**：`/api/detail`、`fetchVideoDetail`、播放页加载成功后，旁路写 `cat:play:*`；同时把"是否有可用直链"的布尔摘要写回元数据库。
2. **播放路径**：`cat:play:*` 命中 → 直接返回直链（**跳过一次外部详情请求**）；未命中 → 走现有 `getDetailFromApi` 并回填。
3. **脏链接防护**：播放失败（404/空列表/连续 3 次不可播）→ 立即删除该缓存键并递增 `miss_streak`，避免把坏链当有效缓存反复返回。**"7 天 TTL" 是上限，不是保命机制**——失效判定始终由可用性检测驱动。
4. **体积控制（决策 3b 不设总容量上限）**：仍然**保留单值上限**（例如 256KB 以上只存"分组结构 + 前 N 集"），因为单条超长剧集的体积异常值会拖慢单次读写；但**不对前缀设总量、不做 LRU 逐出**，总体占用由 7 天 TTL 自然收敛。
5. **不使用业务 `cache` 表存直链**：独立 `cat:play:*` 命名空间便于**按前缀批量失效**（某源整体故障时清空）与统计命中率。
6. **可观测性**：暴露键数量、命中率、估算占用字节；后台目录管理页显示，超阈值给出告警（决策 3b 明确不做强制上限，因此只告警不干预）。

### 3.6 单后端场景下的能力差异（未配置双数据源时）

若部署只配了一个存储（例如只配 KV），目录功能会退化，需在 UI 明确标注：

| 能力 | 元数据库（SQLite/PG/MySQL） | 仅 KV 后端 |
|---|---|---|
| 判重（源+ID → cluster） | 主键查询 O(1) | `GET cat:m:*`（退化为 KV 映射，无候选检索） |
| 标题/别名候选检索 | `catalog_title_index` 索引查询 | `SMEMBERS cat:ix:*`（功能受限） |
| 外部 ID 检索 | 复合索引 | `GET cat:ix:e:*` |
| 审核队列分页/状态过滤 | 真索引 + `LIMIT/OFFSET` | **明显受限**（需自建 list/zset） |
| 播放记录按 cluster 聚合（决策 5） | 主键 + 索引 | **退化为按旧 key 存取** |
| 播放直链缓存 | 交给 KV | **原生强项（TTL）** |

**结论**：`CATALOG_DB_TYPE` 未配置或为 `none` 时，目录与用户记录本地 ID 化功能**整体关闭**（保持现有行为），前端不显示相关入口；这是最安全的降级路径。

### 3.7 两套配置的落地方式（决策 1）

新增两组互相独立的环境变量，**不复用**现有 `NEXT_PUBLIC_STORAGE_TYPE`（用户数据现状保持不变，避免一次性大改）：

```env
# ── 元数据库（目录 / 去重关联 / 本地 ID 用户记录）──
CATALOG_DB_TYPE=sqlite            # sqlite | postgres | mysql | none
CATALOG_DB_PATH=/app/data/catalog.db        # sqlite
# CATALOG_DB_URL=postgres://user:pw@host:5432/lunatv   # postgres
# CATALOG_DB_URL=mysql://user:pw@host:3306/lunatv      # mysql（或用 HOST/PORT/USER/PASSWORD/DB 分项）
CATALOG_DB_POOL_MAX=5

# ── 缓存数据库（播放直链 / 热查询 / 同步锁与进度）──
CATALOG_CACHE_TYPE=kvrocks        # redis | kvrocks | upstash | none
CATALOG_CACHE_URL=redis://127.0.0.1:6666
# UPSTASH_URL / UPSTASH_TOKEN（复用现有变量名）
CATALOG_CACHE_TTL_SECONDS=604800  # 7 天（决策 3b）

# ── 功能开关 ──
CATALOG_ENABLED=true              # 关闭则完全回退到现有实时搜索
CATALOG_USER_RECORDS_LOCAL_ID=true  # 决策 5 的灰度开关（默认 false，迁移完成后置 true）
CATALOG_SYNC_NO_LIMIT=true        # 决策 3c：同步全部数据，不设条数上限
```

代码结构（设计，不是实现清单）：

```
src/lib/catalog/
  config.ts        # 读取两组配置、能力探测、降级判定
  db/
    index.ts       # ICatalogStore 工厂（按 CATALOG_DB_TYPE 选择驱动）
    sqlite.ts      # 默认实现（node:sqlite）
    postgres.ts    # 可选
    mysql.ts       # 可选
    ddl.<dialect>.ts
  cache/
    index.ts       # ICatalogCache 工厂（按 CATALOG_CACHE_TYPE 选择驱动）
    redis.ts / kvrocks.ts / upstash.ts   # 尽量复用现有 redis-client / Upstash 客户端
  normalize.ts · types.ts · resolve.ts · ingest.ts · links.ts · sync.ts
```

- **接口分层**：`ICatalogStore`（元数据，关系查询）与 `ICatalogCache`（KV，TTL 读写）分离，各自按 type 选择驱动 → 决策 1 的"可选常用关系型 / 可选常用 KV"直接对应到这两个工厂。
- **未配置即关闭**：`CATALOG_DB_TYPE=none` 或未配置 → 整个目录子系统不初始化，`/api/search` 走现有路径（保证零风险灰度）。
- **可选优化**：若用户把 `CATALOG_CACHE_URL` 配成与 `KVROCKS_URL` 同一个实例，实现层允许**复用连接**（同实例不同 key 前缀），避免多开连接。

---

## 4. 去重/关联判定（entity resolution）

按优先级短路，越靠前越权威：

| 层级 | 规则 | 动作 |
|---|---|---|
| **L0** 精确外部 ID | `douban_id > 0` 且相等（已全链路可用） | **自动合并**，权重最高 |
| L1 其他外部 ID | 通过现有 [src/lib/tmdb.client.ts](src/lib/tmdb.client.ts) / [src/lib/douban.client.ts](src/lib/douban.client.ts) / [src/lib/bangumi.client.ts](src/lib/bangumi.client.ts) 反查补齐 TMDB/IMDb/Bangumi ID 后相等 | 自动合并 |
| **L2** 归一化标题 + 年份 + 类型 + 季标记 全等 | `normTitle` 与 `seasonToken` 与 `year`（±0）与 `kind` 全一致 | 自动合并 |
| **L3** 归一化标题 + 季标记全等、年份缺失或差 1 年 | 常见于采集源乱填年份 | **自动合并 + 记录 log**，年份取众数 |
| **L4** 相似打分（blocking 内） | `score = 0.45·标题相似(jaccard/token-set) + 0.20·年份接近 + 0.15·集数接近 + 0.10·主演/导演重叠 + 0.10·海报感知相似或类型一致` | score ≥ **0.88** 自动合并；**0.62–0.88** 进人工确认队列；< 0.62 视为不同作品 |
| **L5** 同名不同作品（保护） | 短剧/成人/老片同名极多 → 若 `kind` 冲突或集数差 > 2 倍或年份差 > 3，**禁止自动合并**，即使 L2 命中也要要求年份一致 | 拆分为不同 cluster + 互为 `sibling` 提示 |

**两层去重要分开表述**（避免概念混淆）：

- **跨源去重**：不同 `sourceKey` 指向同一作品 → 合并进同一 `cluster`（本方案主体）。
- **同源去重**：同一 `vod_id` 下多个播放分组（`$$$` 多组）→ 沿用现有 `isBetterEpisodeGroup` 择优，**不进 catalog 的 merge 流程**，只在 `catalog_members.episode_group_cnt` 存摘要，择优后的直链写 KV `cat:play:*`（§3.5）。

### 4.1 人工审核（决策 4：必备，不再是可选项）

纯自动判定一定会错，因此审核链路是**交付的一部分**，而不是后续增强：

- **触发进入队列**：L4 中间置信（0.62–0.88）、`ext_id_conflict`（两个 cluster 的豆瓣 ID 冲突）、L5 判定的"疑似同名不同作品"、以及同步期发现的"同 cluster 内年份/集数严重分歧"。
- **队列载体**：元数据库 `catalog_review_queue`（§3.4 表 7），带 `evidence` JSON（命中字段 + 打分明细），支持按 `status`/`kind` 分页。
- **管理后台"目录管理"页**（详见 §6.3）：左右卡片对比（标题、年份、季标记、集数、主演/导演、海报、各源成员列表）→ 批准合并 / 拒绝 / 标记同名不同作品 / 手动指定 cluster；操作写入 `catalog_merge_log`（含操作前快照）并支持**撤销**。
- **不做人工也安全**：未决项**不会**被自动合并（保守），只是换源时少一个候选源，不影响可用性。
- **通知（决策 4b）**：本期**不做**通知推送。队列只在后台展示；后续若需要，可复用现有 Telegram 集成（[src/lib/telegram-tokens.ts](src/lib/telegram-tokens.ts)、`/api/telegram/*`）作为独立增量。
- 交互可复用现有"手动弹幕匹配"[src/components/DanmuManualMatchModal.tsx](src/components/DanmuManualMatchModal.tsx) 的挑选/确认模式。

### 4.2 播放记录与收藏改用本地 ID（决策 5）

**现状**（代码事实）：用户记录的主键是**外部坐标**：

- `db.generateStorageKey(source, id)` → `"<sourceKey>+<vodId>"`（[src/lib/db.ts:64](src/lib/db.ts:64)），播放记录 / 收藏 / 追剧提醒都走这个 key（[src/app/api/playrecords/route.ts:253](src/app/api/playrecords/route.ts:253) 里 `key.split('+')` 反解）；
- 记录体里还冗余存了 `source_name / title / cover / year / douban_id`（[src/lib/types.ts:18-48](src/lib/types.ts:18)）。

**问题**：同一部作品在每个源是一条独立记录 → 追剧进度无法跨源共享、换源即"丢进度"、收藏/追剧列表按源重复、"更新提醒"无法跨源聚合。**这正是决策 5 要解决的**。

**目标形态**：身份改为本地 `cluster_id`，"正在看哪个源/哪一集"降为属性：

```
旧：key = "xx源+12345"            → 换源 = 另一条记录（进度丢失）
新：key = cluster_id("pl_ab12")   → active_source_key 只是可切换的属性
```

落地设计：

1. **新表 `user_media_records`**（§3.4 表 10），主键 `(username, cluster_id, kind)`，把播放记录/收藏/提醒统一为同一身份下的不同 `kind`；`active_source_key`/`active_vod_id` 随换源更新，进度与"看到第几集"跟着 cluster 走。
2. **保留展示快照列**（`title/cover/year/total_episodes/remarks/douban_id`）：列表页无需 join 目录，且目录条目被清理或失效时用户记录仍能正常显示。**不要**为了"规范化"而强制 join——这是刻意的取舍。
3. **一次性迁移 + 双向映射**（可重入、可回滚）：
   - 扫描现有 `getAllPlayRecords` / `getAllFavorites` / `getAllReminders`；
   - 每条用 `douban_id`（若有）→ L0 命中 cluster；否则用归一化标题+年份 → L2/L3 命中；再否则**新建 cluster**（用记录自带的 `title/year/cover` 作为种子）；
   - 结果写 `catalog_record_map(old_key → cluster_id)`；同作品多源的多条旧记录**合并为一条**（进度取 `save_time` 最新，`total_episodes`/`play_time` 按该条），旧记录不删；
   - 迁移报告：可关联数 / 新建 cluster 数 / 未能关联数（`resolved=0` 的走旧路径继续工作）。
4. **灰度与回滚**：`CATALOG_USER_RECORDS_LOCAL_ID=false` 默认关闭；开启后**双写**（新表 + 旧表），读优先新表；出现异常一键关回旧路径。API（`/api/playrecords`、`/api/favorites`、`/api/reminders`）响应结构对前端保持兼容：仍返回 `key`，但值为 `cluster_id`，并在响应里带上 `active_source_key`/`active_vod_id` 供播放页定位。
5. **对现有链路的连带收益**（值得写进实现清单）：
   - 继续观看 / 追剧更新 / 收藏去重 / 播放统计（`getContentStats`）都能按 cluster 聚合，**天然跨源去重**；
   - 换源时进度直接复用，不需要现有的"按标题重新匹配"逻辑；
   - 用户记录同时是**目录的最佳种子数据**（见 §5 Tier A′）：上线时先跑一次回填，目录立刻有内容。
6. **风险与边界**：
   - 若某作品被误并，用户的两条记录会被合并 → 因此**只有 L0/L2 高置信**才自动合并用户记录，L4 中置信**保持两条**并在审核队列里给出"合并用户记录"的后续操作；
   - cluster 被人工拆分时，必须按 `catalog_record_map` 的原始 `old_key` 把用户记录拆回对应 cluster（快照在 `catalog_merge_log.snapshot` 里，可精确还原）；
   - cluster 被删除/合并时，用户记录**不删除**，通过 `merged_into` 指针重定向（`catalog_record_map` 支持二次跳转）。

### 4.6 档案元数据取信优先级（用户决策：豆瓣 > TMDB > CMS）

`catalog_profiles` 的展示元数据（`canonical_title`/`poster`/`year`/`type_name`）按来源可信度仲裁：

- **豆瓣**（rank 3）> **TMDB**（rank 2）> **CMS 源数据**（rank 1）。
- 新增列 `meta_source`（douban|tmdb|cms）与 `meta_rank`（1/2/3），SQLite 轻量列迁移自动补列。
- **CMS 入库路径**（`ingest`→`upsertProfile`）：只有 incoming rank ≥ 现存 rank 时展示字段才允许覆盖；身份字段（`norm_title`/`season_token`）仍由归一化结果决定。带 doubanId 的候选只提升其 `meta_rank` 候选资格——源数据本身仍记为 cms，取信升级只能由豆瓣/TMDB 详情充实写入。
- **主外部 ID**（`primary_ext_*`）同样 douban 优先：已有 tmdb 时，发现 douban ID 会升级主 ID。
- **充实流程**（`src/lib/catalog/enrich.ts`）：`enrichCluster(clusterId)` 按优先级取豆瓣（m.douban.com rexxar 移动端 API，服务端直连，不复用客户端 `douban.client.ts`）→ 失败退 TMDB（`api.themoviedb.org`，需 `TMDBApiKey`）→ 都失败保留 CMS 原值。`enrichProfiles()` 批量处理缺海报档案。`applyEnrichedMeta()` 只覆盖非空字段且不低取信降级。
- **触发方式**：当前为手动（管理页"档案检索"的批量/单档案按钮，`POST /api/catalog/enrich`）。自动触发（同步后批量充实）留待后续，见 CATALOG_DECISIONS §12。

---

## 5. 同步策略（四个层次）

### Tier A′ · 种子回填（一次性，上线即用）

用户已有数据是目录的最佳种子：播放记录 / 收藏 / 追剧提醒里已含 `title / source_name / year / cover / douban_id / total_episodes`。上线时跑一次"记录回填"（即 §4.2 的迁移）：

- 一次遍历全部用户记录 → 建立 cluster + 成员 + 外部 ID → 同时完成用户记录本地 ID 化；
- 规模小（用户级数据），单进程即可跑完，无需分页续跑；
- 效果：**目录上线首日就有真实覆盖**，而不是"等用户搜出来才有数据"。

### Tier A · 行为驱动沉淀（默认开启，零额外成本）

现有 `/api/search` 各源返回结果时，**fire-and-forget** 异步把结果写入 catalog（不阻塞响应）：

```
/api/search 返回 → normalize → catalog_members 主键判重(SQLite)
   → L0..L5 判定（候选来自 catalog_title_index / catalog_external_ids）
   → 写 catalog_profiles / catalog_members / catalog_external_ids
        / catalog_aliases / catalog_title_index
   → 直链旁路写 KV cat:play:<sourceKey>:<vodId>（§3.5）
```

同样在播放详情加载（`/api/detail`、`fetchVideoDetail`）、收藏、追剧提醒刷新时沉淀。这样**用户搜索什么，目录就覆盖什么**，与真实需求分布天然对齐。

写入必须是**旁路（sidecar）**：`void ingest(...).catch(...)` + 独立错误计数，任何 catalog 故障都不能影响搜索可用性。

### Tier B · 优先预取（默认开启，保证"刚同步完就好用"）

全量同步是分页逐步推进的，为了让"最可能被搜到的条目"最先可用，先做优先预取（不是配额限制，而是**顺序优先级**）：

- 最近更新优先：maccms 通用参数 `?ac=videolist&t=<tid>&h=<小时>`（**需在 `/api/source-test` 里对实际源探测是否支持**；不支持则退回按 `pg` 从新到旧遍历）
- 再按 `pg=1..` 顺序推进（`pagecount` 已在 [src/app/api/source-browser/list/route.ts](src/app/api/source-browser/list/route.ts) 解析，可直接复用）
- 分类顺序：按目录/首页实际用到的分类（电影、剧集、动漫、综艺、短剧）优先，其余分类靠后

### Tier C · 全量元数据同步（**默认启用，不设条数上限**，决策 3c）

决策 3c 明确"不设上限，所有数据"。因此取消 v2 的"每源 ≤ 2 万条"配额，改为**遍历全部源的全部条目**，工程上必须满足：

- **只同步列表元数据，不同步详情**：列表接口一次返回 20–30 条，`vod_id / vod_name / vod_pic / vod_year / type_name / vod_remarks / douban_id`，成本 = O(条目数 / 页大小) 次请求；**详情与播放直链不逐条抓**（N+1 不可接受），只按访问热度回源填 `cat:play:*`（§3.5 L2）
- **可断点续跑**：游标持久化在 **`catalog_source_state`**（`cursor_page` / `cursor_type` / `watermark_ms` / `supports_h_param` / `last_status` / `last_error`），进程重启、崩溃、Serverless 时间片耗尽都能继续
- **驱动方式**：由 `/api/cron` 的 `processBatch(concurrency=5, batchSize=10)` + `withTimeout` + `withRetry` 复用驱动；每轮固定页数（例如每源 5 页）而非一次跑完，避免单次超时；全局锁用 KV `cat:sync:lock`（`SETNX` + EX），进度实时写 KV `cat:sync:progress` 供后台显示
- **增量水位**：全量完成后打 `watermark_ms`，之后只按 `h=<距水位小时数>` 拉更新；删除检测用"本轮未再出现 + `miss_streak`"判断（见下方衰减）
- **成本与容量预期（无上限的真实代价）**：20 源 × 30 万条 = 600 万成员行 ≈ **元数据 1.2–1.8 GB**（含索引），全量首轮请求数 ≈ 600万/25 ≈ **24 万次 HTTP**（分批跑，按源限速，预计数小时到一两天完成首轮，之后每天增量很小）。需要：
  - 每源**限速**（避免打爆上游源站，也避免被对端封）；
  - 后台可**按源启停**，让管理员优先跑常用源；
  - 磁盘与内存监控（决策 3b 不设上限，所以监控与告警是必须的补偿手段）。
- **对不支持分页/无 `pagecount` 的源**：用"连续空页或重复 `vod_id`"作为终止条件，避免死循环。

### 失效与衰减（不可省略）

CMS 源经常删片、断链。每个成员维护 `firstSeenAt / lastSeenAt / hitCount / missStreak`：

- 每次成功播放/详情确认可播 → `lastSeenAt` 更新、`missStreak` 清零
- 回源 404 / 空 `vod_play_url` / 连续 3 次不可播 → `state=stale`，搜索排序降权
- `stale` 超过 N 天未确认 → `state=dead`，从 `catalog_title_index` 移除但保留 `catalog_members` 行（防重新出现时重复建档）
- 成员 `state` 变化时同步递减 `catalog_profiles.member_count`，避免档案显示过期源数
- 播放时的"源可用性检测"复用现有 `search-ranking` + `source-weights` 打分，把不可播源沉到后面或直接过滤

---

## 6. 查询路径改造（对用户真正的收益）

```mermaid
flowchart LR
    Q[用户搜索/换源] --> N[标题归一化]
    N --> L1{"目录命中?<br/>catalog_title_index<br/>catalog_external_ids"}
    L1 -- 命中 --> EX[SQL 展开 cluster 全部成员<br/>跨源去重完成]
    EX --> P{"直链缓存命中?<br/>KV cat:play:*"}
    P -- 命中 --> RK[排序: source-weights<br/>+ video-quality + search-ranking]
    P -- 未命中 --> RT[lazy 回源 getDetailFromApi<br/>并回填 cat:play:*]
    RT --> RK
    RK --> RES[返回聚合结果<br/>标注 目录命中]
    L1 -- 未命中 --> FO[现有实时扇出<br/>每源 10s 超时]
    FO --> WB[结果旁路写目录<br/>自学习]
    FO --> RES2[返回结果<br/>标注 实时搜索]
    WB -.异步.-> DB[(元数据库<br/>catalog_* 表)]
    RT -.异步.-> KV[(缓存库 KV<br/>cat:play:* · TTL 7天)]
```

### 6.1 查询流程说明

1. 归一化查询词 → 2. 查 `catalog_title_index`（norm/alias/prefix）与 `catalog_external_ids` → 3. 命中则 SQL join 展开该 cluster 的全部活跃成员（**跨源去重在此完成**）→ 4. 直链优先取 KV `cat:play:*`，未命中才对该成员 lazy 回源并回填 → 5. 复用现有 `source-weights` + `video-quality` + `search-ranking` 排序返回。
未命中则走现有实时扇出，并**旁路写回目录**（自学习）。响应中带 `mode` 字段（`catalog`/`mixed`/`live`）便于前端与埋点区分。

### 6.2 API 设计（新增，命名建议）

| 接口 | 作用 |
|---|---|
| `GET /api/catalog/search?q=` | 目录优先查询：返回 `{mode: 'catalog'\|'mixed'\|'live', clusters: [...] }`，每个 cluster 带成员列表。**前端搜索页首选此接口** |
| `GET /api/catalog/cluster/:clusterId` | 档案详情 + 全部可用源（换源面板直接用它，**不再全源搜索**） |
| `GET /api/catalog/cluster/:id/sources?check=1` | 换源专用：只返回 `{sourceKey, vodId, playable}`，播放页按需并发探测 |
| `POST /api/catalog/ingest` | 内部旁路写入（服务端自用） |
| `POST /api/catalog/cluster/:id/links` | 主动填充/刷新直链到 `cat:play:*`（决策 3 的写入口） |
| `POST /api/catalog/sync/{start\|pause\|resume}` | Tier B/C 同步控制，读写 `catalog_source_state` 游标，返回进度 |
| `GET /api/catalog/stats` | 覆盖率、cluster/成员/源计数、命中率、stale 比例、直链缓存命中率 |
| `GET\|POST /api/catalog/review` | 人工审核队列：读取待确认项、批准合并 / 拒绝 / 标记同名不同作品（决策 4） |
| `POST /api/catalog/merge/undo` | 按 `catalog_merge_log` 撤销一次合并/拆分 |
| `POST /api/catalog/index/rebuild` | 重建 `catalog_title_index`（归一化版本升级时用） |

### 6.3 目录管理页面内容（决策 4，必备）

- **概览**：cluster 数 / 成员数 / 各源同步状态与游标 / 目录命中率 / stale 比例 / 直链缓存命中率与占用（无上限，只告警）
- **待确认队列**：左右对比卡片 + 证据（命中字段与打分明细），支持批准 / 拒绝 / 标记同名不同作品 / 手动指定目标 cluster；分页与按 `kind` 过滤
- **档案检索**：按标题/外部 ID 查 cluster，查看其全部成员（源、集数、首次/最后确认时间、`miss_streak`），支持手动移动成员到其它 cluster
- **同步控制**：启动/暂停 Tier B（优先预取）与 Tier C（全量、无上限），显示进度与错误，支持按源单独启停
- **记录迁移**：展示 §4.2 迁移报告（可关联 / 新建 / 未关联），可重跑、可回滚
- **审计**：合并/拆分历史与一键撤销；索引重建入口

### 6.4 后台前端独立布局（决策 6）

**现状问题**：`/admin` 只有一个 369KB 的 [src/app/admin/page.tsx](src/app/admin/page.tsx)，并且**继承前台根布局** [src/app/layout.tsx](src/app/layout.tsx)——包含 `NavigationShell`（前台导航栏）、`MobileBottomNav`、`DownloadPanel`、`ChatFloatingWindow`、`WatchRoomProvider`、`GlobalCacheProvider`、`RouteWarmup`、首页预取与影院级加载动画等，全都与后台无关，却都会加载/挂载；前台 `main` 的 padding、max-width、移动端安全区适配也不适合后台的数据表格。

**设计**：在现有 `admin/` 目录上新建**后台专用 layout**，与前台 layout 完全分离；其余前台页面迁入 `(front)` 路由组。

> 决策 4 已定：**URL 保持单一 `/admin` 路径**，不引入 `(admin)` 路由组与新顶级路径。因此后台布局用 Next.js 的 **段级 layout**（`src/app/admin/layout.tsx`）实现——它只对 `/admin/*` 生效，前台页面完全不受影响，也不需要任何重定向。

```
src/app/
├── (front)/                     # 前台路由组（现有页面迁入，URL 不变）
│   ├── layout.tsx               # 现根布局的前台专属部分
│   ├── page.tsx · search/ · play/ · douban/ · live/ · emby/ · ...
├── admin/                       # ★ 保持原路径，新增独立 layout
│   ├── layout.tsx               # ★ 后台专用布局（不复用前台 layout）
│   ├── page.tsx                 # 后台首页（概览，地址不变）
│   └── sources/  users/  catalog/  records/  settings/ ...   # 后续按需新增子路由
└── layout.tsx                   # 根 layout 只保留 html/body + 全局必需 Provider
```

要点：

1. **根 layout 瘦身**：`<html>/<body>`、字体、`ThemeProvider`、`QueryProvider`、`Toaster`、错误边界与全局错误上报——即"任何页面都需要"的部分；把 `NavigationShell`、`MobileBottomNav`、`DownloadPanel`、`ChatFloatingWindow`、`WatchRoomProvider`、`RouteWarmup`、`CinematicLoadingFallback` 全部下沉到 `(front)/layout.tsx`。
2. **`src/app/admin/layout.tsx` 独立布局**：桌面优先（后台表格密集）、可折叠左侧二级导航、独立的面包屑与页头、`min-w` 与表格宽度不受前台 `max-w-[2560px] px-*` 约束、不挂载下载面板/聊天窗/观影房等前台 Provider。保留 `ThemeProvider`（继承根）与 `QueryProvider`（继承根）即可。
3. **鉴权**：后台 layout 层统一做 `getAdminRole` 校验（服务端），未授权直接跳转 `/login?redirect=/admin`，比现在在每个 API 里各自 `ensureAdmin` 更早失败、更省渲染。
4. **拆分巨型文件**：`admin/page.tsx`（369KB）按功能拆成多个页面/组件，**全部挂在现有 `/admin` 路径下**（决策 4：URL 规划已定，不引入新顶级路径）：`src/app/admin/sources/`（源管理）、`/admin/users`、`/admin/settings`（站点/跳过/广告/安全）、`/admin/catalog`（目录管理）、`/admin/records`（记录迁移）、`/admin/performance`（性能监控）等；通用组件放 [src/components/admin/](src/components/admin/)。**迁移策略**：逐 tab 迁移，`/admin` 本身保持概览页功能与地址不变，现有书签全部有效，**无需 302**。
5. **收益**：后台不再加载前台无关 bundle（首屏更快、内存更省）；前台 layout 逻辑更清晰；后台可自由设计信息密度与分页/表格；新增"目录管理"有明确落点，不再让 `admin/page.tsx` 继续膨胀。
6. **风险控制**：这是**结构性改动**。因为 URL 全部保持不变（决策 4），风险主要在 layout 层面：`(front)` 路由组迁移后需逐个页面回归（尤其 `play`、`search`、`watch-room` 依赖 Provider 的页面）、`proxy.ts`/middleware 放行规则同步确认、移动端后台可访问性验证。建议作为 **P0 先做**（详见 §8、§11.3 决策 5），这样 P5 的目录管理页一次落在新布局里，不必二次搬迁。

### 6.5 前端接入顺序（低风险灰度）

1. **先只做"换源加速"**：播放页换源/`EpisodeSelector` 的候选源改为读目录 cluster，实时搜索作为补充 → 收益最大、风险最低（不动搜索主链路）。
2. 再让 `/api/search` 采用 **混合模式**：目录结果 + 实时结果合并去重，UI 标注来源。
3. 最后把目录作为默认主路径，实时扇出退化为兜底与新片路径。

现有 `/api/search/one`（单源按标题精确匹配）可保留给"指定源播放"场景，逻辑不变。

---

## 7. 规模与成本估算

按"同步全部数据（决策 3c）+ 缓存 7 天 TTL、无容量上限（决策 3b）"的真实口径：

| 项 | 估算 |
|---|---|
| `catalog_members` 单行（不含直链） | ~180 B；含索引开销按 1.5–2× 计 |
| `catalog_profiles` 单档案（平均 8 个成员） | ~3 KB + 索引行 |
| 中等规模：20 源 × 30 万条 | 600 万成员 + ~80 万档案 ≈ **元数据 1.2–1.8 GB**；首轮 HTTP ≈ 24 万次（分批跑，按源限速，数小时～1 天完成首轮，之后增量很小） |
| 较大规模：20 源 × 100 万条 | 2000 万成员 ≈ **元数据 4–6 GB**；首轮 ≈ 80 万次 HTTP（建议按源优先级分多天跑完） |
| 一次目录命中查询（元数据） | 索引查询 + 一次 join → **< 10 ms**（本机 SQLite） |
| 一次目录命中 + 直链缓存命中 | + 1 次 KV `GET` → **总 < 30 ms** |
| **现状一次实时搜索** | 20 次外部 HTTP（P95 常 3–10 s，且受源可用性影响） |
| **`cat:play:*` 稳态占用（7 天 TTL、无上限）** | ≈ "7 天内被访问过的条目 × 平均体积"。经验值：单条电影 ~2KB、长剧集可达数百 KB（已被 256KB 单值上限截断）。假设 7 天内访问 10 万条 → **约 0.5–2 GB**，可预测、不会无界增长 |

**因"无上限"而必须配套的补偿措施**：

1. 每源**限速**（保护上游源站，避免被封）；
2. 按源**启停**与优先级（后台可控）；
3. **监控与告警**：元数据库大小、成员行数、同步游标落后时长、`cat:play:*` 键数与估算占用；超阈值只提示管理员（调 TTL / 清前缀 / 暂停某源），不自动干预；
4. 元数据库**容量水位**检查（自托管磁盘）。

**收益指标（验收口径）**：搜索 P95 延迟、外部回源请求数/搜索、目录命中率（catalog hit ratio）、换源耗时、不可播源占比、跨源追剧进度共享成功率。埋点：`/api/search` 已有 `recordRequest` 性能监控 [src/lib/performance-monitor.ts](src/lib/performance-monitor.ts)，扩展字段 `catalogHit`、`liveFanoutCount` 即可。

---

## 8. 实现路线（分阶段，可独立交付）

| 阶段 | 内容 | 规模 | 交付判据 |
|---|---|---|---|
| **P0 后台独立布局 ✅ 已完成**（见 §11.3 决策 5）| 新增 `(front)/` 路由组（URL 不变）、根 layout 瘦身；新增 `src/app/admin/layout.tsx` 独立后台布局（侧边导航、桌面优先、后台鉴权前置）；`/admin` 地址与功能不变，无需 302；`proxy.ts` 放行规则同步 | 中 | 后台不再挂载前台 Provider；所有现有 URL 完全不变；移动端后台可用 |
| **P1 目录基础设施** | `src/lib/catalog/`：`config.ts`（两套配置 + 能力探测 + 未配置即关闭）、`db/`（`ICatalogStore` 工厂 + SQLite 实现 + DDL 方言适配）、`cache/`（`ICatalogCache` 工厂，复用现有 Redis/Kvrocks/Upstash 客户端）、`normalize/types/resolve/ingest/links`；`catalog_*` 表（§3.4 表 1–9）；`/api/catalog/ingest`、`/stats`；埋点扩展 `catalogHit`/`liveFanoutCount` | 中 | 归一化单测通过；主键判重命中；`CATALOG_DB_TYPE=none` 时完全回退现有行为 |
| **P2 Tier A′ 种子回填 + Tier A 沉淀** | 用户记录回填（§4.2 迁移 + `catalog_record_map`）；搜索/详情/收藏旁路写入；直链旁路写 `cat:play:*`（TTL 7 天）；单测（归一化、L0/L2 合并、L5 保护） | 小 | 回填后目录立刻有覆盖；重复搜索不产生重复 cluster；迁移报告可重跑可回滚 |
| **P3 换源加速 + 直链读取** | `/api/catalog/cluster/:id/sources`、`/links`；播放页换源与 `EpisodeSelector` 读目录；直链优先读缓存（命中跳过详情请求，失败自动回退）；`GET /api/catalog/search` 混合模式（后端先做，前端灰度） | 中 | 换源不再触发全源搜索；回源请求数下降 ≥ 60%；直链缓存命中率可观测 |
| **P4 全量同步（无上限）+ 衰减 + 审核队列后端** | 源 `h=`/`pagecount` 支持性探测（扩展 `/api/source-test`）+ 全量分页遍历 + 按源限速 + 游标续跑；优先顺序（最近更新优先）；stale/dead 衰减；`catalog_review_queue` 生产与 API；容量/游标落后监控告警 | 大 | 多源首轮能在多天窗口内跑完；进程重启从游标续跑；无上限下磁盘/键数可观测；队列可读写 |
| **P5 后台目录管理页（必备）** | 在 `/admin/catalog` 下实现：概览 / 待确认队列（批准·拒绝·标记同名）/ 档案检索与成员移动 / 同步控制与按源启停 / 记录迁移报告 / 审计与撤销 / 索引重建；组件放 `src/components/admin/` | 中 | 管理员可纠错、可撤销、可控速，且不影响在线查询 |
| **P6 用户记录本地 ID 化全量切换** | 双写稳定后开启 `CATALOG_USER_RECORDS_LOCAL_ID=true`；继续观看/收藏/追剧/播放统计按 cluster 聚合；下线旧 `play_records`/`favorites`/`reminders` 读路径 | 中 | 换源后进度不丢；跨源收藏/追剧不再重复；统计按作品聚合 |

> 依赖关系：P1 → P2 → P3 → P4 → P6；P5 依赖 P4 的队列与统计；**P0 独立**，可提前做（做 P5 之前完成最好，这样目录管理页一开始就落在新布局里，不用二次搬迁）。

---

## 9. 关键风险与对策

| 风险 | 对策 |
|---|---|
| **错并（最危险）**：`庆余年` 与 `庆余年 第二季` 合并、同名短剧互相污染 | `season_token` 独立成字段且不参与"仅标题相等"合并；L5 保护规则（kind/集数/年份冲突禁止自动合并）；中置信一律进人工队列（§4.1） |
| 归一化规则变更导致历史数据不一致 | `norm_version` 版本化（存 `catalog_meta`）+ `POST /api/catalog/index/rebuild` 全量重建索引（索引永远可丢弃重建） |
| **存了直链却失效**（TTL 已延长到 7 天，风险上升） | TTL 只是上限，**失效判定由可用性检测驱动**：① 播放失败立即删键 + 递增 `miss_streak`；② 播放失败时自动回退 `getDetailFromApi`（对用户无感）；③ 提供按 `cat:play:` 前缀一键清空（某源整体故障时）；④ 后台展示缓存命中率，命中率异常升高说明脏链多，可下调 TTL |
| **不设容量上限 → KV 无限增长**（决策 3b） | ① 全部 `cat:*` 都有 7 天 TTL，稳态占用可预测（§7）；② 保留**单值 256KB 上限**（超长剧集只存结构 + 前 N 集）；③ 监控键数/估算字节/命中率并后台告警，由管理员决定是否下调 TTL 或清前缀；④ 若 KV 实例本身配了 `maxmemory`，提前逐出可接受（回源即可） |
| **不设同步上限 → 元数据库与上游压力大**（决策 3c） | ① 只同步列表最小列，详情/直链按需；② 按源**限速**与**启停**，避免打爆源站或被封；③ 游标续跑，首轮分多天完成；④ 磁盘水位与游标落后时长告警；⑤ 无 `pagecount` 的源用"连续空页/重复 vod_id"终止，防死循环 |
| Vercel/无持久文件系统 | `CATALOG_DB_TYPE=none` 时目录与全量同步整体关闭，行为完全回退现状；现有代码已在 `EDGEONE_PAGES=1` 时对 SQLite 抛错提示（[src/lib/db.ts:38-43](src/lib/db.ts:38)），沿用该守卫模式 |
| **`node:sqlite` 是实验特性** | 已实测 `node:sqlite` 在 Node 22.19 可用（仅实验警告）；`.nvmrc` 为 v24、Dockerfile 为 `node:22-alpine`（≥22.5 起内置）。需在部署说明中明确：SQLite 驱动要求 Node ≥ 22.5，推荐 v24；若 Node 升级导致 API 变化，只改 `catalog/db/sqlite.ts`（决策 1 的工厂结构使驱动可替换为 PG/MySQL） |
| 多关系型方言差异（决策 1 引入） | DDL 走方言适配器 + 类型映射表（§3.4）；只用各家都支持的特性（普通索引、`LIMIT/OFFSET`、事务、`INSERT ... ON CONFLICT`/`ON DUPLICATE` 由各驱动封装）；不使用全文检索、JSON 函数、CTE 等方言相关特性 |
| 写放大（每次搜索都写库） | 成员用主键 `INSERT OR IGNORE`（幂等）；索引/别名批量事务写；ingest 全部旁路异步、失败只计数不抛出 |
| **用户记录改本地 ID 的风险**（决策 5） | ① 默认开关关闭 + 双写 + 读优先新表，可一键回滚；② 只有 L0/L2 高置信才自动合并用户记录，中置信保持两条并交人工；③ `catalog_record_map` 保留 `old_key → cluster_id` 与原快照，cluster 拆分可按 `merge_log.snapshot` 精确还原；④ 未关联成功的记录 `resolved=0` 走旧路径，不阻塞用户使用 |
| 成人/擦边内容污染 | 复用现有 `yellowWords` 过滤在 ingest 阶段同样生效 |
| 版权与合规（内容来自第三方） | 目录只存元数据、标识符与第三方直链，不存储视频文件；延续项目"不存储任何视频文件"的定位 |
| `admin/page.tsx` 已 369KB 且继承前台布局 | 见 §6.4 / P0：独立 `(admin)` 路由组与 layout，按功能拆页面；目录管理页直接落在新布局，不再让旧文件膨胀 |

---

## 10. 附录：业界参考（本方案的外部依据）

- **Record linkage / entity resolution**（Wikipedia, en.wikipedia.org/wiki/Record_linkage）：跨源"指向同一实体的记录"的识别问题，标准范式是 blocking → 多特征 scoring → 阈值分流（自动合并 / 人工复核）。本方案 §4 直接采用该范式。
- **MoviePilot / NAStool**（github.com/jxxghp/MoviePilot）：影音管理领域成熟的聚合实现，以 **TMDB 等外部权威元数据 ID 作为聚合主键**，各来源实例挂载其下——与本方案 "L0 外部 ID 最高优先级" 一致。
- **苹果CMS(maccms) 采集协议**：`ac=videolist`（`wd` 搜索 / `ids` 详情 / `t`+`pg` 分页 / `h` 按小时增量）、`pagecount`、`vod_play_url` 的 `$$$`/`#`/`$` 三级分隔——本项目已完整解析（`downstream.ts`），Tier B/C 的增量与分页能力来自该协议。
- **豆瓣 ID 作为跨源主键**：本项目已在 `vod_douban_id` 上做全链路传递与缓存键使用，说明"第三方稳定 ID"在该生态里可行且已落地。

---

## 11. 决策汇总与推荐配置

### 11.1 已确认决策（v3 全部采纳，无待决问题）

| # | 决策 | 落地位置 |
|---|---|---|
| 1 | **两套独立配置**：元数据库（关系型可配）+ 缓存数据库（KV 可配） | §3.7 `CATALOG_DB_*` / `CATALOG_CACHE_*` + `ICatalogStore`/`ICatalogCache` 双工厂；§3.4 方言映射 |
| 2 | **新增关系表结构**承载目录与去重关联 | §3.4 共 **11 张表** DDL（含用户记录新表与迁移映射表） |
| 3 | **播放直链存到缓存侧** | §3.2 分工 + §3.5 三层直链缓存 |
| 3b | **缓存 TTL = 7 天，容量不设上限** | §3.2.1 TTL 表、§3.5 第 4 点、§7 补偿措施（保留单值 256KB 上限 + 监控告警） |
| 3c | **同步范围不设上限，所有数据** | §5 Tier C（全量列表元数据 + 详情按需）、§7 容量/请求数估算 |
| 4 | **需要人工审核** | §4.1 + `catalog_review_queue` + §6.3/§6.4 后台页 + P5 |
| 4b | **暂不做通知** | §4.1 明确本期不做，列为后续可选增量 |
| 5 | **播放记录/收藏改用本地 ID** | §4.2（含 `user_media_records`、`catalog_record_map`、双写灰度与回滚）+ §5 Tier A′ 种子回填 + P2/P6 |
| 6 | **后台独立管理页面与独立布局，不与前台共用 layout** | §6.4（`src/app/admin/layout.tsx` 段级布局 + `(front)/` 路由组、根 layout 瘦身、鉴权前置、URL 全部不变）+ P0 |

### 11.2 推荐配置（自托管，当前环境可直接用）

```env
# 用户数据（保持现状不变，本次不动）
NEXT_PUBLIC_STORAGE_TYPE=kvrocks
KVROCKS_URL=redis://127.0.0.1:6666

# 目录元数据（决策 1：关系型；默认 SQLite，可换 PG/MySQL）
CATALOG_DB_TYPE=sqlite
CATALOG_DB_PATH=/app/data/catalog.db

# 目录缓存（决策 1：KV；可与上面的 Kvrocks 同实例，实现层复用连接）
CATALOG_CACHE_TYPE=kvrocks
CATALOG_CACHE_URL=redis://127.0.0.1:6666
CATALOG_CACHE_TTL_SECONDS=604800          # 7 天（决策 3b）

# 功能开关
CATALOG_ENABLED=true
CATALOG_USER_RECORDS_LOCAL_ID=false       # 决策 5：先灰度，验证后改 true
CATALOG_SYNC_NO_LIMIT=true                # 决策 3c：全量同步，不设上限
```

要点：把元数据放 SQLite 文件（挂载卷持久化），缓存复用已在跑的 Kvrocks 实例（不同 key 前缀、可共用连接），互不干扰且各自可独立换型。

运行时要求：SQLite 驱动需 **Node ≥ 22.5**（`node:sqlite`，已实测 22.19 可用）；推荐 `.nvmrc` 的 **v24**；当前 Dockerfile 为 `node:22-alpine`（满足）。若换 PostgreSQL/MySQL 则无此约束。
容器部署需为 `CATALOG_DB_PATH` 挂载持久卷（与现有 `video-cache` 卷做法一致）。

### 11.3 执行参数（已全部确认，v3.1 定稿）

| # | 参数 | 最终决定 |
|---|---|---|
| 1 | **同步限速** | 采纳建议：每源并发 2、请求间隔 300–500ms；源站报错/超时按指数退避（2s→4s→8s，上限 30s），连续 5 次失败则暂停该源并记录到 `catalog_source_health` |
| 2 | **首轮全量执行策略** | **一次性长跑**（不做每晚分批）。实现要求：可中断续跑（每源每页提交游标）、按源顺序串行推进、进程重启后从游标恢复；长跑期间在线查询不受影响（读写分离在同一 SQLite 上用 WAL + 只读连接） |
| 3 | **`user_media_records` 展示快照刷新** | **只在关键信息变化时更新**：仅当 catalog 的 `title`/`cover`/`total_episodes`/`season_token` 任一变化时才回写用户表快照；目录其余字段（简介、评分、外部 ID、成员关系）变化不触碰用户表 |
| 4 | **后台 URL 规划** | **保留单一 `/admin` 路径**，在其下挂子路由：`/admin`（现有概览，功能不变）、`/admin/catalog`、`/admin/catalog/review`、`/admin/catalog/sources` 等。不引入新顶级路径，旧书签全部有效，无需 302 |
| 5 | **P0 / P1 先后** | **先做 P0**（后台独立布局与 `admin/page.tsx` 拆分），P5 的目录管理页随后直接落在同一布局下，无需二次搬迁 |

> 决策与执行参数均已齐备，按 §8 阶段顺序进入实现，起点为 **P0**。
