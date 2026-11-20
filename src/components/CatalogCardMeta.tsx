'use client';

/**
 * 目录卡片附加信息行（CATALOG_DECISIONS §17）
 * 影视资源搜索/成人列表用：不展示视频源，改展示分类、更新日期、豆瓣/TMDB 评分、remarks。
 */

import type { SearchResult } from '@/lib/types';

interface CatalogMeta {
  doubanScore?: number | null;
  tmdbScore?: number | null;
  updatedAt?: number | null;
  region?: string | null;
}

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function CatalogCardMeta({ item }: { item: SearchResult }) {
  // catalog_meta 由 catalogHitsToSearchResults 附加
  const meta = (item as SearchResult & { catalog_meta?: CatalogMeta }).catalog_meta;
  const parts: string[] = [];
  if (item.type_name) parts.push(item.type_name);
  if (meta?.updatedAt) parts.push(`更新 ${fmtDate(meta.updatedAt)}`);
  if (meta?.doubanScore) parts.push(`豆瓣 ${meta.doubanScore.toFixed(1)}`);
  if (meta?.tmdbScore) parts.push(`TMDB ${meta.tmdbScore.toFixed(1)}`);
  const remarks = item.remarks?.trim();

  if (!parts.length && !remarks) return null;
  return (
    <div className="mt-1 text-[11px] leading-tight text-gray-500 dark:text-gray-400 space-y-0.5">
      {parts.length > 0 && <div className="truncate">{parts.join(' · ')}</div>}
      {remarks && (
        <div className="truncate text-gray-600 dark:text-gray-300">{remarks}</div>
      )}
    </div>
  );
}
