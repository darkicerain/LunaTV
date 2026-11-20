/* eslint-disable no-console */
'use client';

/**
 * 源分类 → 本地 kind 映射编辑面板（CATALOG_DECISIONS §15）
 * - 检测源有效性并解析分类树（GET /api/catalog/source/probe）
 * - 每个分类可勾选是否入库、映射本地 kind（默认按关键词自动推断）
 * - 未勾选/未列出的分类不入库；kind 为空时按分类名关键词兜底
 */

import { useCallback, useState } from 'react';

export interface SourceCategoryRow {
  id: string;
  name: string;
  kind: string;
  enabled?: boolean;
}

const KIND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: '自动（按名称推断）' },
  { value: 'movie', label: '电影' },
  { value: 'tv', label: '剧集' },
  { value: 'anime', label: '动漫' },
  { value: 'doc', label: '综艺/纪实' },
  { value: 'short', label: '短剧' },
  { value: 'adult', label: '成人' }
];

interface ProbeResult {
  ok: boolean;
  reachable?: boolean;
  total?: number;
  categories?: SourceCategoryRow[];
  supportsTtype?: boolean;
  aggregatedFromItems?: boolean;
  error?: string;
}

export default function SourceCategoryEditor({
  api,
  value,
  onChange
}: {
  api: string;
  value: SourceCategoryRow[] | undefined;
  onChange: (rows: SourceCategoryRow[] | undefined) => void;
}) {
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);

  const runProbe = useCallback(async () => {
    if (!api) return;
    setProbing(true);
    setProbe(null);
    try {
      const res = await fetch(
        `/api/catalog/source/probe?api=${encodeURIComponent(api)}`
      );
      const data: ProbeResult = await res.json();
      setProbe(data);
      if (data.ok && Array.isArray(data.categories)) {
        // 与已保存的映射合并：保留用户已配置的 kind/enabled
        const saved = new Map((value ?? []).map((v) => [v.id, v]));
        const merged = data.categories.map((c) => {
          const s = saved.get(c.id);
          return s ? { ...c, kind: s.kind || c.kind, enabled: s.enabled !== false } : c;
        });
        // 已保存但探测不到的分类保留（可能源临时故障）
        for (const s of value ?? []) {
          if (!merged.some((m) => m.id === s.id)) merged.push(s);
        }
        onChange(merged);
      }
    } catch (err) {
      setProbe({ ok: false, error: (err as Error)?.message ?? String(err) });
    } finally {
      setProbing(false);
    }
  }, [api, onChange, value]);

  const rows = value ?? [];

  const patch = (id: string, p: Partial<SourceCategoryRow>) => {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  };

  return (
    <div className='p-3 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 space-y-3'>
      <div className='flex items-center justify-between'>
        <div>
          <div className='text-sm font-medium text-gray-700 dark:text-gray-300'>
            目录分类映射（用于本地视频目录）
          </div>
          <div className='text-xs text-gray-500 dark:text-gray-400 mt-0.5'>
            检测源有效性并解析分类树；未勾选的分类不会进入本地目录
          </div>
        </div>
        <button
          type='button'
          onClick={runProbe}
          disabled={!api || probing}
          className={`px-3 py-1.5 text-sm rounded-lg ${
            !api || probing
              ? 'bg-gray-200 text-gray-400 dark:bg-gray-700 dark:text-gray-500 cursor-not-allowed'
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          {probing ? '检测中…' : '检测有效性 / 解析分类'}
        </button>
      </div>

      {probe && (
        <div
          className={`text-xs px-3 py-2 rounded ${
            probe.ok
              ? 'bg-green-50 text-green-700 dark:bg-green-900/30 dark:text-green-300'
              : 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
          }`}
        >
          {probe.ok
            ? `源可用${typeof probe.total === 'number' ? `，条目约 ${probe.total}` : ''}${
                probe.supportsTtype
                  ? `，识别到 ${probe.categories?.length ?? 0} 个分类`
                  : probe.aggregatedFromItems
                    ? `，已从条目分类聚合 ${probe.categories?.length ?? 0} 个分类（未映射/未勾选的分类不入库）`
                    : '，未提供分类树（将按条目自身分类名兜底归类）'
              }`
            : `检测失败：${probe.error ?? '未知错误'}`}
        </div>
      )}

      {rows.length > 0 && (
        <div className='overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='text-left text-xs text-gray-500 dark:text-gray-400'>
                <th className='py-1 pr-2'>入库</th>
                <th className='py-1 pr-2'>源分类</th>
                <th className='py-1'>本地品类</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className='border-t border-gray-100 dark:border-gray-700'>
                  <td className='py-1.5 pr-2'>
                    <input
                      type='checkbox'
                      checked={r.enabled !== false}
                      onChange={(e) => patch(r.id, { enabled: e.target.checked })}
                      className='w-4 h-4'
                    />
                  </td>
                  <td className='py-1.5 pr-2 text-gray-800 dark:text-gray-200'>
                    {r.name}
                    <span className='ml-1 text-xs text-gray-400'>#{r.id}</span>
                  </td>
                  <td className='py-1.5'>
                    <select
                      value={r.kind}
                      onChange={(e) => patch(r.id, { kind: e.target.value })}
                      className='px-2 py-1 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100'
                    >
                      {KIND_OPTIONS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length === 0 && !probe && (
        <div className='text-xs text-gray-500 dark:text-gray-400'>
          尚未解析分类。若不设置，将按分类名关键词自动归类且全部入库。
        </div>
      )}
    </div>
  );
}
