/* eslint-disable no-console */
'use client';

/**
 * 后台总览页的全站播放统计卡片（CATALOG_DECISIONS §16 D4）。
 * 复用 /api/admin/play-stats；本地存储模式（400）时降级为提示 + 前台统计页入口。
 */

import Link from 'next/link';
import { useMemo } from 'react';

import { useAdminStatsQuery } from '@/hooks/usePlayStatsQueries';
import type { PlayStatsResult } from '@/lib/types';

function formatDuration(seconds: number): string {
  if (!seconds || seconds < 0) return '0 分钟';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function StatBox({ label, value }: { label: string; value: string }) {
  return (
    <div className='rounded-lg p-3 bg-gray-50/80 dark:bg-gray-900/40 ring-1 ring-gray-200 dark:ring-gray-700'>
      <div className='text-xs text-gray-500 dark:text-gray-400'>{label}</div>
      <div className='mt-1 text-lg font-semibold text-gray-900 dark:text-gray-100'>
        {value}
      </div>
    </div>
  );
}

function TrendChart({ stats }: { stats: PlayStatsResult['dailyStats'] }) {
  const max = useMemo(
    () => Math.max(1, ...stats.map((s) => s.plays)),
    [stats]
  );
  return (
    <div className='flex items-end gap-1 h-24'>
      {stats.map((s) => (
        <div key={s.date} className='flex-1 flex flex-col items-center gap-1'>
          <div
            className='w-full rounded-t bg-blue-500/70 dark:bg-blue-400/60'
            style={{ height: `${Math.round((s.plays / max) * 80)}px` }}
            title={`${s.date}：${s.plays} 次播放，${formatDuration(s.watchTime)}`}
          />
          <span className='text-[10px] text-gray-400 dark:text-gray-500'>
            {s.date.slice(5)}
          </span>
        </div>
      ))}
    </div>
  );
}

export default function AdminPlayStatsCard() {
  const { data, isLoading, error } = useAdminStatsQuery(true);

  return (
    <div className='rounded-xl shadow-sm mb-4 overflow-hidden bg-white/80 backdrop-blur-md dark:bg-gray-800/50 dark:ring-1 dark:ring-gray-700'>
      <div className='px-6 py-4 flex items-center justify-between bg-gray-50/70 dark:bg-gray-800/60'>
        <div className='flex items-center gap-3'>
          <span className='text-lg' aria-hidden>
            📊
          </span>
          <h3 className='text-lg font-medium text-gray-900 dark:text-gray-100'>
            全站播放统计
          </h3>
        </div>
        <Link
          href='/play-stats'
          className='text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400'
        >
          查看详情 →
        </Link>
      </div>

      <div className='p-6'>
        {isLoading && (
          <div className='text-sm text-gray-500 dark:text-gray-400'>
            正在加载统计数据…
          </div>
        )}
        {!isLoading && (error || !data) && (
          <div className='text-sm text-gray-500 dark:text-gray-400'>
            {error?.message === 'UNAUTHORIZED'
              ? '登录状态已失效，请重新登录。'
              : (error?.message ??
                '当前存储类型不支持播放统计（需 Redis / Upstash / Kvrocks）。')}
          </div>
        )}
        {!isLoading && data && (
          <>
            <div className='grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6'>
              <StatBox label='总播放次数' value={String(data.totalPlays)} />
              <StatBox
                label='总观看时长'
                value={formatDuration(data.totalWatchTime)}
              />
              <StatBox label='总用户数' value={String(data.totalUsers)} />
              <StatBox
                label='日活跃用户'
                value={String(data.activeUsers?.daily ?? 0)}
              />
              <StatBox
                label='周活跃用户'
                value={String(data.activeUsers?.weekly ?? 0)}
              />
              <StatBox
                label='今日新增用户'
                value={String(data.registrationStats?.todayNewUsers ?? 0)}
              />
            </div>

            <div className='grid grid-cols-1 lg:grid-cols-2 gap-6'>
              <div>
                <div className='text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
                  近 7 天播放趋势
                </div>
                {data.dailyStats?.length ? (
                  <TrendChart stats={data.dailyStats} />
                ) : (
                  <div className='text-xs text-gray-400'>暂无数据</div>
                )}
              </div>
              <div>
                <div className='text-sm font-medium text-gray-700 dark:text-gray-300 mb-2'>
                  热门来源 Top 5
                </div>
                {data.topSources?.length ? (
                  <ul className='space-y-1.5'>
                    {data.topSources.map((s) => (
                      <li
                        key={s.source}
                        className='flex items-center justify-between text-sm text-gray-700 dark:text-gray-300'
                      >
                        <span className='truncate'>{s.source}</span>
                        <span className='ml-2 text-gray-500 dark:text-gray-400'>
                          {s.count}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className='text-xs text-gray-400'>暂无数据</div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
