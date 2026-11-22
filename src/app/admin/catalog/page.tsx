/* eslint-disable react-hooks/exhaustive-deps */
'use client';

import {
  ArrowRightLeft,
  Check,
  Database,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Split,
  Square,
  Undo2,
  X} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

/**
 * 目录管理页（CATALOG_DESIGN.md §6.3，P5）：
 * 概览 / 待确认队列 / 档案检索 / 同步控制 / 记录迁移 / 审计。
 * 挂在 /admin 独立布局下，复用 /api/catalog/* 管理接口。
 */

type Tab = 'overview' | 'review' | 'profiles' | 'sync' | 'migrate' | 'audit';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: '概览' },
  { id: 'review', label: '待确认队列' },
  { id: 'profiles', label: '档案检索' },
  { id: 'sync', label: '同步控制' },
  { id: 'migrate', label: '记录迁移' },
  { id: 'audit', label: '审计' }
];

async function api(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers }
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

const fmtTime = (ms?: number | null) =>
  ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—';

export default function AdminCatalogPage() {
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);
  const notify = (e: unknown) =>
    setError(e instanceof Error ? e.message : String(e));

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <div className="flex items-center gap-2 mb-4">
        <Database className="h-5 w-5" />
        <h1 className="text-lg font-semibold">视频目录管理</h1>
      </div>

      <div className="flex flex-wrap gap-1 mb-4 border-b border-gray-200 dark:border-gray-800">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-sm rounded-t-md ${
              tab === t.id
                ? 'bg-white dark:bg-gray-900 font-semibold border border-b-0 border-gray-200 dark:border-gray-700'
                : 'text-gray-500 hover:text-gray-900 dark:hover:text-gray-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-3 p-2 text-sm rounded bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300 flex justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {tab === 'overview' && <OverviewTab onError={notify} />}
      {tab === 'review' && <ReviewTab onError={notify} />}
      {tab === 'profiles' && <ProfilesTab onError={notify} />}
      {tab === 'sync' && <SyncTab onError={notify} />}
      {tab === 'migrate' && <MigrateTab onError={notify} />}
      {tab === 'audit' && <AuditTab onError={notify} />}
    </div>
  );
}

/* ---------------- 概览 ---------------- */

function OverviewTab({ onError }: { onError: (e: unknown) => void }) {
  const [stats, setStats] = useState<any>(null);

  const load = useCallback(() => {
    api('/api/catalog/stats').then(setStats).catch(onError);
  }, []);
  useEffect(() => load(), []);

  if (!stats) return <p className="text-sm text-gray-500">加载中…</p>;
  if (stats.enabled === false)
    return (
      <p className="text-sm text-amber-600">
        目录功能未启用：{JSON.stringify(stats.config ?? {})}
      </p>
    );

  const cards: Array<[string, string | number]> = [
    ['档案 cluster', stats.profiles],
    ['跨源成员', stats.members],
    ['外部 ID', stats.externalIds],
    ['别名', stats.aliases],
    ['待审核', stats.pendingReviews],
    ['归一化版本', stats.normVersion]
  ];
  const lc = stats.linksCache || {};

  return (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {cards.map(([k, v]) => (
          <div key={k} className="p-3 rounded-lg border border-gray-200 dark:border-gray-800">
            <div className="text-xs text-gray-500">{k}</div>
            <div className="text-xl font-semibold">{v}</div>
          </div>
        ))}
      </div>

      <h2 className="text-sm font-semibold mb-2">存储配置</h2>
      <div className="text-sm p-3 rounded-lg border border-gray-200 dark:border-gray-800 space-y-1">
        <div>元数据库：{stats.storage?.dbType ?? '—'}{stats.storage?.dbPath ? `（${stats.storage.dbPath}）` : ''}</div>
        <div>缓存：{stats.storage?.cacheType ?? '未配置'}</div>
      </div>

      <h2 className="text-sm font-semibold mt-4 mb-2 flex items-center gap-2">
        直链缓存观测
        <button onClick={load} className="p-1 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </h2>
      <div className="text-sm p-3 rounded-lg border border-gray-200 dark:border-gray-800 space-y-1">
        {lc.available === false ? (
          <div className="text-amber-600">直链缓存不可用（{lc.reason === 'not_configured' ? '未配置 CATALOG_CACHE_TYPE/CATALOG_CACHE_URL' : '连接失败'}），直链读取将回源</div>
        ) : (
          <>
            <div>缓存后端可达：{lc.cacheReachable ? '是' : '否'}</div>
            <div>键数：{lc.keys ?? 0}{lc.truncated ? '（截断计数）' : ''}</div>
            <div>估算占用：{(((lc.estimatedBytes ?? 0) / 1024 / 1024)).toFixed(2)} MB（无单值上限，TTL {((lc.ttlSeconds ?? 0) / 86400).toFixed(1)} 天）</div>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------------- 待确认队列 ---------------- */

function ReviewTab({ onError }: { onError: (e: unknown) => void }) {
  const [status, setStatus] = useState('pending');
  const [items, setItems] = useState<any[]>([]);
  const [total, setTotal] = useState(0);

  const load = useCallback(() => {
    api(`/api/catalog/review?status=${status}&limit=20`).then((d) => {
      setItems(d.items || []);
      setTotal(d.total || 0);
    }).catch(onError);
  }, [status]);
  useEffect(() => load(), []);

  const decide = (reviewId: string, decision: string) =>
    api('/api/catalog/review', { method: 'POST', body: JSON.stringify({ reviewId, decision }) })
      .then(load)
      .catch(onError);

  return (
    <div>
      <div className="flex items-center gap-2 mb-3">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="text-sm p-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
        >
          <option value="pending">待处理</option>
          <option value="approved">已批准</option>
          <option value="rejected">已拒绝</option>
        </select>
        <span className="text-sm text-gray-500">共 {total} 条</span>
        <button onClick={load} className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      <div className="mb-3">
        <DedupRulesPanel />
      </div>

      {items.length === 0 && <p className="text-sm text-gray-500">队列为空</p>}
      <div className="space-y-3">
        {items.map((it) => (
          <div key={it.review_id} className="p-3 rounded-lg border border-gray-200 dark:border-gray-800 text-sm">
            <div className="mb-2 text-xs text-gray-500">
              {it.kind} · 置信度 {Number(it.score).toFixed(2)} · {fmtTime(it.created_at)}
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              <ProfileCard p={it.left} label="保留（左）" />
              <ProfileCard p={it.right} label="待并入（右）" />
            </div>
            <DedupEvidence evidence={it.evidence} />
            {it.status === 'pending' && (
              <div className="mt-2 flex gap-2">
                <button
                  onClick={() => decide(it.review_id, 'approve')}
                  className="px-2 py-1 text-xs rounded bg-emerald-600 text-white flex items-center gap-1"
                >
                  <Check className="h-3 w-3" />批准合并
                </button>
                <button
                  onClick={() => decide(it.review_id, 'reject')}
                  className="px-2 py-1 text-xs rounded bg-gray-200 dark:bg-gray-800 flex items-center gap-1"
                >
                  <X className="h-3 w-3" />拒绝
                </button>
                <button
                  onClick={() => decide(it.review_id, 'keep_apart')}
                  className="px-2 py-1 text-xs rounded bg-amber-500 text-white flex items-center gap-1"
                >
                  <Split className="h-3 w-3" />同名不同作品
                </button>
              </div>
            )}
            {it.status !== 'pending' && (
              <div className="mt-1 text-xs">状态：{it.status}（{it.decided_by || '—'}）</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** 当前判重规则（版本+权重）展示，数据来自 /api/catalog/rules */
function DedupRulesPanel() {
  const [rules, setRules] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api('/api/catalog/rules').then(setRules).catch(() => setRules(null));
  }, []);
  if (!rules) return null;
  return (
    <div className="text-xs text-gray-500">
      <button onClick={() => setOpen((v) => !v)} className="hover:underline">
        判重规则 v{rules.version} · 阈值 {Number(rules.autoMergeScore).toFixed(2)} 自动合并 /{' '}
        {Number(rules.reviewScoreFloor).toFixed(2)} 入队
      </button>
      {open && (
        <div className="mt-2 p-2 rounded border border-gray-200 dark:border-gray-800">
          <table className="w-auto text-xs">
            <thead>
              <tr className="text-gray-400">
                <th className="text-left pr-3 font-normal">信号</th>
                <th className="text-right pr-3 font-normal">权重</th>
                <th className="text-left font-normal">说明</th>
              </tr>
            </thead>
            <tbody>
              {rules.rules.map((r: any) => (
                <tr key={r.signal}>
                  <td className="pr-3 py-0.5">{r.signal}</td>
                  <td className="pr-3 py-0.5 text-right">{Number(r.weight).toFixed(2)}</td>
                  <td className="py-0.5">{r.note}</td>
                </tr>
              ))}
              {rules.excluded.map((r: any) => (
                <tr key={r.signal} className="text-gray-400">
                  <td className="pr-3 py-0.5 line-through">{r.signal}</td>
                  <td className="pr-3 py-0.5 text-right">—</td>
                  <td className="py-0.5">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 判重信号中文说明（与 db/sqlite.ts scoreCandidate 的 evidence 对应） */
const DEDUP_SIGNAL_LABEL: Record<string, string> = {
  normTitle: '归一化标题完全一致',
  seasonToken: '季标记一致',
  'season-conflict': '季标记冲突（直接判为不同作品）',
  year: '年份完全一致',
  'year±1': '年份相差 1 年',
  'year-missing': '一方缺少年份',
  kind: '品类一致',
  'region-conflict': '地区明确不一致',
  'language-conflict': '语言明确不一致',
  'score~': '（旧规则）评分接近',
  'score-diff': '（旧规则）评分差异大'
};

function signalLabel(sig: string): string {
  if (DEDUP_SIGNAL_LABEL[sig]) return DEDUP_SIGNAL_LABEL[sig];
  if (sig.startsWith('people:')) return `演职人员同名交集 ${sig.slice(7)} 人`;
  if (sig.startsWith('region:')) return `地区一致 ${sig.slice(7)} 项`;
  if (sig.startsWith('language:')) return `语言一致 ${sig.slice(9)} 项`;
  return sig;
}

/** 判重证据结构化展示（§21）：命中信号 + 规则版本 + 双方字段对比 */
function DedupEvidence({ evidence }: { evidence: string }) {
  let data: any = null;
  try {
    data = JSON.parse(evidence);
  } catch {
    /* 旧格式或人工写入的文本，退回原始展示 */
  }
  if (!data) {
    return (
      <details className="mt-2 text-xs text-gray-500">
        <summary>判重证据</summary>
        <pre className="whitespace-pre-wrap mt-1">{evidence}</pre>
      </details>
    );
  }
  const signals: string[] = Array.isArray(data.signals) ? data.signals : [];
  const rows: Array<[string, unknown, unknown]> = [
    ['标题', data.incoming?.title, data.existing?.title],
    ['归一标题', data.incoming?.norm_title, data.existing?.norm_title],
    ['年份', data.incoming?.year, data.existing?.year],
    ['季标记', data.incoming?.season_token, data.existing?.season_token],
    ['品类', data.incoming?.kind, data.existing?.kind],
    ['地区', data.incoming?.region, data.existing?.region],
    ['语言', data.incoming?.language, data.existing?.language]
  ];
  return (
    <details className="mt-2 text-xs text-gray-500" open>
      <summary>
        判重证据
        {data.ruleVersion ? <span className="ml-2">（规则版本 v{data.ruleVersion}）</span> : null}
      </summary>
      <div className="mt-1 space-y-1">
        {signals.length > 0 ? (
          <ul className="list-disc pl-5">
            {signals.map((s) => (
              <li key={s}>{signalLabel(s)}</li>
            ))}
          </ul>
        ) : (
          <div>无命中信号</div>
        )}
        {data.incoming || data.existing ? (
          <table className="mt-2 w-auto text-xs border-collapse">
            <thead>
              <tr className="text-gray-400">
                <th className="text-left pr-3 font-normal">字段</th>
                <th className="text-left pr-3 font-normal">新采集条目</th>
                <th className="text-left font-normal">已有档案</th>
              </tr>
            </thead>
            <tbody>
              {rows
                .filter((r) => r[1] != null || r[2] != null)
                .map(([k, a, b]) => (
                  <tr key={k}>
                    <td className="pr-3 py-0.5 text-gray-400">{k}</td>
                    <td className="pr-3 py-0.5 break-all">{String(a ?? '—')}</td>
                    <td className="py-0.5 break-all">{String(b ?? '—')}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : null}
        <details className="mt-1">
          <summary className="cursor-pointer">原始 JSON</summary>
          <pre className="whitespace-pre-wrap mt-1">{JSON.stringify(data, null, 2)}</pre>
        </details>
      </div>
    </details>
  );
}

function ProfileCard({ p, label }: { p: any; label: string }) {
  if (!p) return <div className="p-2 rounded bg-gray-50 dark:bg-gray-900 text-xs text-gray-500">{label}：不存在</div>;
  return (
    <div className="p-2 rounded bg-gray-50 dark:bg-gray-900">
      <div className="text-xs text-gray-500 mb-1">{label}</div>
      <div className="font-medium">{p.canonical_title}</div>
      <div className="text-xs text-gray-500">
        {p.year || '—'} 年 · {p.type_name || p.kind || '—'} · 成员 {p.member_count} · {p.cluster_id}
      </div>
      <MemberSourcesPanel clusterId={p.cluster_id} />
    </div>
  );
}

/** 待确认队列卡片内：展开查看该档案各源成员的原始元数据与播放直链 */
function MemberSourcesPanel({ clusterId }: { clusterId: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sources, setSources] = useState<any[] | null>(null);
  const [error, setError] = useState('');

  const fetchSources = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await api(`/api/catalog/cluster/${clusterId}/sources?links=1`);
      setSources(d.sources || []);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [clusterId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !loaded) {
      setLoaded(true);
      fetchSources();
    }
  };

  // 主动回源填充直链缓存（POST links），随后再读取
  const fillLinks = async () => {
    setLoading(true);
    setError('');
    try {
      await api(`/api/catalog/cluster/${clusterId}/links`, { method: 'POST', body: JSON.stringify({}) });
      const d = await api(`/api/catalog/cluster/${clusterId}/sources?links=1`);
      setSources(d.sources || []);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-2">
      <button
        onClick={toggle}
        className="text-xs text-sky-600 dark:text-sky-400 hover:underline flex items-center gap-1"
      >
        <Play className="h-3 w-3" />
        {open ? '收起各源元数据/播放直链' : '查看各源元数据/播放直链'}
      </button>
      {open && (
        <div className="mt-1 text-xs">
          {loading && <div className="text-gray-400">加载中…</div>}
          {error && <div className="text-red-500">{error}</div>}
          {!loading && !error && sources !== null && sources.length === 0 && (
            <div className="text-gray-400">该档案没有成员</div>
          )}
          {sources && sources.length > 0 && (
            <div className="space-y-2">
              {sources.map((s) => (
                <div key={`${s.sourceKey}:${s.vodId}`} className="p-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950">
                  <div className="font-medium">
                    {s.sourceKey} · {s.vodId}
                    <span className="ml-2 font-normal text-gray-500">
                      {s.playable ? '已缓存直链' : '无直链缓存'} · 分集 {s.episodeCount || 0} · {s.state || 'active'}
                    </span>
                  </div>
                  <div className="text-gray-600 dark:text-gray-300">
                    源标题：{s.rawTitle || '—'}
                    {s.rawYear ? ` · 源年份：${s.rawYear}` : ''}
                    {s.remarks ? ` · 备注：${s.remarks}` : ''}
                  </div>
                  {s.links && s.links.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-gray-500">
                        播放直链（{s.links.length} 集{Array.isArray(s.episodeTitles) && s.episodeTitles.length ? '，含分集标题' : ''}）
                      </summary>
                      <ol className="mt-1 list-decimal pl-5 max-h-40 overflow-auto break-all">
                        {s.links.map((l: string, i: number) => (
                          <li key={i}>
                            {s.episodeTitles?.[i] ? <span className="text-gray-500">{s.episodeTitles[i]}：</span> : null}
                            <a
                              href={l}
                              target="_blank"
                              rel="noreferrer"
                              className="text-sky-600 dark:text-sky-400 hover:underline"
                            >
                              {l.length > 120 ? `${l.slice(0, 120)}…` : l}
                            </a>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </div>
              ))}
              <button
                onClick={fillLinks}
                disabled={loading}
                className="px-2 py-1 text-xs rounded bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-50"
              >
                回源填充直链
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- 档案检索 ---------------- */

function ProfilesTab({ onError }: { onError: (e: unknown) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[]>([]);
  const [detail, setDetail] = useState<any | null>(null);
  const [moveTarget, setMoveTarget] = useState('');
  const [busy, setBusy] = useState(false);

  const search = () => {
    if (!q.trim()) return;
    api(`/api/catalog/search?q=${encodeURIComponent(q)}&mode=catalog&limit=30`)
      .then((d) => {
        setHits(d.results || []);
        setDetail(null);
      })
      .catch(onError);
  };

  const openCluster = (clusterId: string) =>
    api(`/api/catalog/cluster/${encodeURIComponent(clusterId)}`)
      .then((d) => setDetail(d))
      .catch(onError);

  const moveMember = (sourceKey: string, vodId: string) => {
    if (!moveTarget) return onError('请先在上方输入目标 cluster id');
    api('/api/catalog/member/move', {
      method: 'POST',
      body: JSON.stringify({ sourceKey, vodId, toClusterId: moveTarget })
    })
      .then(() => openCluster(detail?.cluster?.cluster_id))
      .catch(onError);
  };

  const enrich = (clusterId?: string) => {
    const body = clusterId ? { clusterId } : { batch: true, limit: 50 };
    setBusy(true);
    api('/api/catalog/enrich', { method: 'POST', body: JSON.stringify(body) })
      .then((d) => {
        if (clusterId) {
          if (d.applied) openCluster(clusterId);
          else onError(`充实失败：${d.reason || '未知原因'}`);
        } else {
          alert(
            `批量充实完成：扫描 ${d.scanned}，豆瓣 ${d.douban}，TMDB ${d.tmdb}，跳过(非影视) ${d.skipped ?? 0}，失败 ${d.failed}`
          );
        }
      })
      .catch(onError)
      .finally(() => setBusy(false));
  };

  const matchDouban = () => {
    setBusy(true);
    api('/api/catalog/enrich', { method: 'POST', body: JSON.stringify({ matchDouban: true, limit: 20 }) })
      .then((d) => {
        alert(
          `豆瓣搜索匹配完成：扫描 ${d.scanned}，命中 ${d.matched}，充实 ${d.enriched}，未匹配 ${d.noMatch}，跳过(非影视) ${d.skipped ?? 0}，失败 ${d.failed}`
        );
      })
      .catch(onError)
      .finally(() => setBusy(false));
  };

  return (
    <div>
      <div className="flex gap-2 mb-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && search()}
          placeholder="按标题检索已入库档案"
          className="flex-1 text-sm p-2 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
        />
        <button onClick={search} className="px-3 text-sm rounded bg-blue-600 text-white flex items-center gap-1">
          <Search className="h-4 w-4" />检索
        </button>
        <button
          onClick={() => enrich()}
          disabled={busy}
          title="按 豆瓣 > TMDB 优先级批量补充缺海报档案的元数据"
          className="px-3 text-sm rounded bg-emerald-600 text-white disabled:opacity-50 flex items-center gap-1"
        >
          <Sparkles className="h-4 w-4" />批量充实元数据
        </button>
        <button
          onClick={matchDouban}
          disabled={busy}
          title="为没有 douban ID 的档案调用豆瓣搜索接口做相似度匹配，命中后写入外部 ID 并充实元数据"
          className="px-3 text-sm rounded bg-indigo-600 text-white disabled:opacity-50 flex items-center gap-1"
        >
          <Search className="h-4 w-4" />豆瓣搜索匹配
        </button>
      </div>

      {hits.length > 0 && (
        <div className="mb-4 space-y-2">
          {(() => {
            // 同一 cluster 的多个成员只展示一条（转换器按成员展开）
            const byCluster = new Map<string, any>();
            for (const h of hits) {
              const cid: string = h.cluster_id;
              if (!cid) continue;
              if (!byCluster.has(cid)) byCluster.set(cid, h);
            }
            return [...byCluster.values()].map((h) => (
              <button
                key={h.cluster_id}
                onClick={() => openCluster(h.cluster_id)}
                className="w-full text-left p-2 text-sm rounded border border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900"
              >
                <span className="font-medium">{h.title}</span>{' '}
                <span className="text-xs text-gray-500">
                  {h.year || ''} {h.type_name || ''} 成员 {h.catalog_member_count ?? 0} · {h.cluster_id}
                </span>
              </button>
            ));
          })()}
        </div>
      )}

      {detail?.found && (
        <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-800 text-sm">
          <div className="font-semibold mb-1">
            {detail.cluster.canonical_title}
            <span className="ml-2 text-xs text-gray-500">{detail.cluster.cluster_id}</span>
          </div>
          <div className="mb-2 text-xs text-gray-500">
            {detail.cluster.year || ''} · {detail.cluster.type_name || detail.cluster.kind || ''} · 状态 {detail.cluster.state}
          </div>
          <div className="flex items-center gap-2 mb-2 text-xs">
            <span>移动成员到目标 cluster：</span>
            <input
              value={moveTarget}
              onChange={(e) => setMoveTarget(e.target.value)}
              placeholder="pl_xxx"
              className="p-1 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
            />
          </div>
          <div className="flex items-center gap-2 mb-2 text-xs text-gray-500">
            <span>
              元数据来源：{detail.cluster.meta_source || 'cms'}（可信度 {detail.cluster.meta_rank ?? 1}）
            </span>
            <button
              onClick={() => enrich(detail.cluster.cluster_id)}
              disabled={busy}
              className="px-1.5 py-0.5 rounded bg-emerald-600 text-white disabled:opacity-50 flex items-center gap-1"
            >
              <Sparkles className="h-3 w-3" />按豆瓣/TMDB 充实
            </button>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-gray-500">
                <th className="py-1">源</th><th>vod_id</th><th>原始标题</th><th>集数</th><th>状态</th><th>最后确认</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              {detail.sources.map((m: any) => (
                <tr key={`${m.sourceKey}-${m.vodId}`} className="border-t border-gray-100 dark:border-gray-800">
                  <td className="py-1">{m.sourceKey}</td>
                  <td>{m.vodId}</td>
                  <td className="truncate max-w-[180px]">{m.title}</td>
                  <td>{m.episodeCount}</td>
                  <td>{m.state}</td>
                  <td>{fmtTime(m.lastSeenAt)}</td>
                  <td>
                    <button
                      onClick={() => moveMember(m.sourceKey, m.vodId)}
                      className="px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-800 flex items-center gap-1"
                    >
                      <ArrowRightLeft className="h-3 w-3" />移动
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------------- 同步控制 ---------------- */

function SyncTab({ onError }: { onError: (e: unknown) => void }) {
  const [status, setStatus] = useState<any>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [concurrency, setConcurrency] = useState('4');
  const [reclassifying, setReclassifying] = useState(false);
  const [reclassifyMsg, setReclassifyMsg] = useState('');

  const load = useCallback(() => {
    api('/api/catalog/sync/status').then(setStatus).catch(onError);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const toggle = (key: string) =>
    setSelected((s) => (s.includes(key) ? s.filter((k) => k !== key) : [...s, key]));

  const start = () =>
    api('/api/catalog/sync/start', {
      method: 'POST',
      body: JSON.stringify({
        sources: selected.length ? selected : undefined,
        concurrency: Number(concurrency) > 0 ? Number(concurrency) : undefined
      })
    }).then(load).catch((e) => {
      if (String(e?.message) === 'already-running') return;
      onError(e);
    });
  const stop = () => api('/api/catalog/sync/start', { method: 'DELETE' }).then(load).catch(onError);

  // 重跑分类：按当前源分类映射/关键词规则重新计算全部档案 kind，分批直到完成
  const reclassify = async () => {
    setReclassifying(true);
    setReclassifyMsg('重跑分类中…');
    try {
      let after = '';
      let changed = 0;
      let scanned = 0;
      for (let i = 0; i < 400; i++) {
        const d = await api('/api/catalog/reclassify', {
          method: 'POST',
          body: JSON.stringify({ limit: 2000, after })
        });
        scanned += d.scanned ?? 0;
        changed += d.changed ?? 0;
        if (d.completed || !d.lastClusterId) break;
        after = d.lastClusterId;
      }
      setReclassifyMsg(`完成：扫描 ${scanned}，更新 ${changed}`);
    } catch (e) {
      setReclassifyMsg('');
      onError(e);
    } finally {
      setReclassifying(false);
    }
  };

  if (!status) return <p className="text-sm text-gray-500">加载中…</p>;

  const progressByKey = new Map<string, any>(
    (status.progress || []).map((p: any) => [p.sourceKey, p] as [string, any])
  );

  return (
    <div>
      <div className="flex items-center gap-2 mb-3 text-sm">
        <button onClick={start} disabled={status.running} className="px-3 py-1.5 rounded bg-emerald-600 text-white disabled:opacity-50 flex items-center gap-1">
          <Play className="h-4 w-4" />{status.running ? '同步运行中' : '启动同步'}
        </button>
        <button onClick={stop} disabled={!status.running} className="px-3 py-1.5 rounded bg-gray-200 dark:bg-gray-800 disabled:opacity-50 flex items-center gap-1">
          <Square className="h-4 w-4" />停止
        </button>
        <label className="flex items-center gap-1 text-xs text-gray-500" title="同时同步的源数量（每个源内部仍是串行分页 + 页间限速）。上限 8，也可用 CATALOG_SYNC_CONCURRENCY 设置默认值">
          源并发
          <input
            value={concurrency}
            onChange={(e) => setConcurrency(e.target.value.replace(/[^0-9]/g, ''))}
            className="w-12 text-sm p-1 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
          />
        </label>
        <button onClick={load} className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-4 w-4" />
        </button>
        <button
          onClick={reclassify}
          disabled={reclassifying}
          title="按当前源分类映射与关键词规则重新计算所有档案的品类（kind），外部元数据（豆瓣/TMDB）取信的档案不受影响"
          className="px-3 py-1.5 rounded bg-indigo-600 text-white disabled:opacity-50"
        >
          {reclassifying ? '重跑分类中…' : '重跑分类(kind)'}
        </button>
        {reclassifyMsg && <span className="text-xs text-indigo-600 dark:text-indigo-400">{reclassifyMsg}</span>}
        <span className="text-xs text-gray-500">勾选源则只同步所选；不勾选为全部（后台长跑，游标续跑）</span>
      </div>

      <MetaTaskPanel onError={onError} />

      <div className="space-y-2">
        {(status.sources || []).map((s: any) => {
          const st = (status.states || []).find((x: any) => x.source_key === s.key);
          const pr = progressByKey.get(s.key);
          return (
            <div key={s.key} className="p-3 rounded-lg border border-gray-200 dark:border-gray-800 text-sm">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={selected.includes(s.key)} onChange={() => toggle(s.key)} />
                {s.name}
                <span className="text-xs text-gray-500">{s.key}</span>
              </label>
              <div className="mt-1 text-xs text-gray-500">
                游标：类型 {st?.cursor_type || '全部'} 第 {st?.cursor_page ?? 0} 页 · 状态 {st?.last_status || '未开始'}
                {pr?.pagecount ? ` / ${pr.pagecount} 页` : ''}
                {pr?.ingested != null && pr.status === 'running' ? ` · 本轮已处理 ${pr.ingested} 条` : ''}
                {st?.last_error ? <span className="text-red-500 block">错误：{st.last_error}</span> : null}
                {st?.watermark_ms ? <span> · 水位 {fmtTime(st.watermark_ms)}</span> : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---------------- 元数据任务（豆瓣/TMDB 匹配 + 充实，CATALOG_DECISIONS §23） ---------------- */

function MetaTaskPanel({ onError }: { onError: (e: unknown) => void }) {
  const [status, setStatus] = useState<any>(null);
  const [limit, setLimit] = useState('0');

  const load = useCallback(() => {
    api('/api/catalog/meta').then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const start = () =>
    api('/api/catalog/meta', {
      method: 'POST',
      body: JSON.stringify({ limit: Number.parseInt(limit, 10) || 0 })
    })
      .then(load)
      .catch((e) => {
        if (String(e?.message) === 'already-running') return;
        onError(e);
      });
  const stop = () => api('/api/catalog/meta', { method: 'DELETE' }).then(load).catch(onError);

  const stats = status?.stats;
  return (
    <div className="mb-4 p-3 rounded-lg border border-gray-200 dark:border-gray-800">
      <div className="flex items-center gap-2 mb-2 text-sm">
        <span className="font-medium flex items-center gap-1">
          <Sparkles className="h-4 w-4" />元数据同步（豆瓣 / TMDB）
        </span>
        <button
          onClick={start}
          disabled={status?.running}
          title="为 tv/movie 档案匹配豆瓣 ID、TMDB ID，并按 豆瓣 > TMDB 优先级充实标题/海报/简介/评分。任务可停止后续跑"
          className="px-3 py-1.5 rounded bg-emerald-600 text-white disabled:opacity-50 flex items-center gap-1"
        >
          <Play className="h-4 w-4" />
          {status?.running ? '元数据任务运行中' : '启动元数据同步'}
        </button>
        <button
          onClick={stop}
          disabled={!status?.running}
          className="px-3 py-1.5 rounded bg-gray-200 dark:bg-gray-800 disabled:opacity-50 flex items-center gap-1"
        >
          <Square className="h-4 w-4" />停止
        </button>
        <label className="flex items-center gap-1 text-xs text-gray-500">
          上限（0=不限）
          <input
            value={limit}
            onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ''))}
            className="w-20 text-sm p-1 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900"
          />
        </label>
        <button onClick={load} className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      <div className="text-xs text-gray-500 space-y-0.5">
        <div>
          开始：{fmtTime(status?.startedAt)} · 状态：
          {status?.running ? '运行中' : status?.error ? `失败（${status.error}）` : stats ? '已结束' : '未运行'}
        </div>
        {stats && (
          <div>
            豆瓣匹配：扫描 {stats.doubanMatch?.scanned ?? 0} / 命中 {stats.doubanMatch?.matched ?? 0}
            （充实成功 {stats.doubanMatch?.enriched ?? 0}，未匹配 {stats.doubanMatch?.noMatch ?? 0}）
            · TMDB 匹配：扫描 {stats.tmdbMatch?.scanned ?? 0} / 命中 {stats.tmdbMatch?.matched ?? 0}
            · 元数据充实：豆瓣 {stats.enrich?.douban ?? 0} / TMDB {stats.enrich?.tmdb ?? 0} / 失败 {stats.enrich?.failed ?? 0}
            {stats.stopped ? '（已手动停止）' : ''}
          </div>
        )}
        <div>
          未命中的档案会进入 30 天冷却期，重复启动会从未处理的档案继续扫描；评分写入
          catalog_external_ids，前台按 豆瓣 &gt; TMDB 展示。
        </div>
      </div>
    </div>
  );
}

/* ---------------- 记录迁移 ---------------- */

function MigrateTab({ onError }: { onError: (e: unknown) => void }) {
  const [report, setReport] = useState<any>(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(() => {
    api('/api/catalog/migrate-records').then(setReport).catch(onError);
  }, []);
  useEffect(() => load(), []);

  const run = () => {
    setRunning(true);
    api('/api/catalog/migrate-records', { method: 'POST' })
      .then((d) => setReport(d))
      .catch(onError)
      .finally(() => setRunning(false));
  };

  return (
    <div className="text-sm">
      <div className="flex items-center gap-2 mb-3">
        <button onClick={run} disabled={running} className="px-3 py-1.5 rounded bg-blue-600 text-white disabled:opacity-50">
          {running ? '迁移中…' : '运行迁移（幂等）'}
        </button>
        <button onClick={load} className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      {!report && <p className="text-gray-500">尚无迁移报告</p>}
      {report && (
        <div className="space-y-2">
          <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-800 grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
            {['scanned', 'linked', 'created', 'unresolved', 'written'].map((k) => (
              <div key={k}>
                <div className="text-xs text-gray-500">{k}</div>
                <div className="text-lg font-semibold">{report[k] ?? 0}</div>
              </div>
            ))}
          </div>
          {(report.perUser || []).map((u: any) => (
            <div key={u.username} className="p-2 rounded border border-gray-200 dark:border-gray-800 text-xs">
              {u.username}：扫描 {u.scanned} · 关联 {u.linked} · 新建 {u.created} · 未关联 {u.unresolved}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- 审计 ---------------- */

function AuditTab({ onError }: { onError: (e: unknown) => void }) {
  const [logs, setLogs] = useState<any[]>([]);

  const load = useCallback(() => {
    api('/api/catalog/merge/undo?limit=100').then((d) => setLogs(d.logs || [])).catch(onError);
  }, []);
  useEffect(() => load(), []);

  const undo = (logId: string) =>
    api('/api/catalog/merge/undo', { method: 'POST', body: JSON.stringify({ logId }) })
      .then(load)
      .catch(onError);

  return (
    <div className="text-sm">
      <div className="mb-2 flex items-center gap-2">
        <button onClick={load} className="p-1.5 text-gray-400 hover:text-gray-900 dark:hover:text-gray-100">
          <RefreshCw className="h-4 w-4" />
        </button>
        <span className="text-xs text-gray-500">合并 / 成员移动 / 撤销历史</span>
      </div>
      {logs.length === 0 && <p className="text-gray-500">暂无记录</p>}
      <div className="space-y-2">
        {logs.map((l) => (
          <div key={l.log_id} className="p-2 rounded border border-gray-200 dark:border-gray-800 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-mono">{l.action}</span>
              <span>{l.from_id}</span>
              <span className="text-gray-400">→</span>
              <span>{l.to_id}</span>
              {l.score != null && <span className="text-gray-500">score {Number(l.score).toFixed(2)}</span>}
              <span className="ml-auto text-gray-500">{fmtTime(l.created_at)} · {l.actor}</span>
            </div>
            {l.action === 'merge' && !l.undone && (
              <button
                onClick={() => undo(l.log_id)}
                className="mt-1 px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 flex items-center gap-1"
              >
                <Undo2 className="h-3 w-3" />撤销
              </button>
            )}
            {l.undone ? <div className="mt-1 text-amber-600">已撤销</div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
