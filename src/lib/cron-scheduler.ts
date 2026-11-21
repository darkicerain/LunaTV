/**
 * 内置定时调度：自建（Docker/Node）部署没有 Vercel Cron，`vercel.json` 的 crons 不生效，
 * 因此由服务端进程自己按 CronConfig.schedule 的表达式每分钟检查一次，命中时调用 /api/cron。
 * Vercel 平台由平台触发，这里不重复调度。
 */
/* eslint-disable no-console */

import { type AdminConfig, DEFAULT_CRON_CONFIG } from '@/lib/admin.types';
import { cronMatches, isValidCronExpression, parseCronExpression } from '@/lib/cron-schedule';
import { db } from '@/lib/db';

export const CRON_TRIGGER_PATH = '/api/cron';
/** 调度检查粒度（毫秒） */
const TICK_MS = 60 * 1000;

interface SchedulerState {
  started: boolean;
  timer: ReturnType<typeof setInterval> | null;
  /** 已触发过的分钟键，避免同一分钟重复触发 */
  lastFiredMinute: string;
  lastExpression: string | null;
  lastError: string | null;
  lastFiredAt: number | null;
}

declare global {
  var __LUNATV_CRON_SCHEDULER__: SchedulerState | undefined;
}

function state(): SchedulerState {
  if (!global.__LUNATV_CRON_SCHEDULER__) {
    global.__LUNATV_CRON_SCHEDULER__ = {
      started: false,
      timer: null,
      lastFiredMinute: '',
      lastExpression: null,
      lastError: null,
      lastFiredAt: null
    };
  }
  return global.__LUNATV_CRON_SCHEDULER__;
}

function minuteKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`;
}

function selfBaseUrl(): string {
  const port = process.env.PORT || process.env.SERVER_PORT || '3000';
  return `http://127.0.0.1:${port}`;
}

async function trigger(reason: string, force = false): Promise<{ ok: boolean; message: string }> {
  const s = state();
  try {
    const url = `${selfBaseUrl()}${CRON_TRIGGER_PATH}${force ? '?force=1' : ''}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'user-agent': 'lunatv-internal-cron' },
      cache: 'no-store'
    });
    const text = await res.text().catch(() => '');
    s.lastError = res.ok ? null : `HTTP ${res.status}: ${text.slice(0, 200)}`;
    s.lastFiredAt = Date.now();
    console.log(
      s.lastError
        ? `⚠️ 定时调度触发失败 (${reason}): ${s.lastError}`
        : `⏰ 已触发 /api/cron (${reason})`
    );
    return { ok: res.ok, message: s.lastError ?? text.slice(0, 200) };
  } catch (err) {
    s.lastError = (err as Error)?.message ?? String(err);
    console.warn(`⚠️ 定时调度触发异常 (${reason}):`, s.lastError);
    return { ok: false, message: s.lastError };
  }
}

async function tick(): Promise<void> {
  const s = state();
  const now = new Date();
  const key = minuteKey(now);

  let cfg: AdminConfig | null = null;
  try {
    // 直接读库：getConfig() 有 5 分钟进程内缓存，后台改完表达式应立即生效
    cfg = await db.getAdminConfig();
  } catch (err) {
    s.lastError = `读取配置失败: ${(err as Error)?.message ?? err}`;
    return;
  }

  const schedule = cfg?.CronConfig?.schedule ?? DEFAULT_CRON_CONFIG.schedule;
  const enabled = cfg?.CronConfig?.enableSchedule !== false;

  if (!enabled) {
    s.lastExpression = null;
    return;
  }
  if (!isValidCronExpression(schedule)) {
    s.lastError = `无效的 cron 表达式: ${schedule}`;
    return;
  }
  s.lastExpression = schedule;
  if (key === s.lastFiredMinute) return;
  if (!cronMatches(parseCronExpression(schedule), now)) return;

  s.lastFiredMinute = key;
  s.lastFiredAt = Date.now();
  // force=1：表达式本身就是频率定义，且本调度器已做"同一分钟只触发一次"去重，
  // 因此跳过 /api/cron 的 5 分钟节流，否则小于 5 分钟的表达式会被吞掉。
  await trigger(`schedule=${schedule} @ ${now.toLocaleString()}`, true);
}

/** 手动触发（后台"立即执行"按钮走这里，不等表达式命中） */
export async function runCronNow(): Promise<{ ok: boolean; message: string }> {
  return trigger('手动触发');
}

export function getCronSchedulerStatus() {
  const s = state();
  return {
    started: s.started,
    expression: s.lastExpression,
    lastFiredAt: s.lastFiredAt,
    lastError: s.lastError
  };
}

/** 幂等启动；返回是否本次新建了定时器 */
export function startCronScheduler(): boolean {
  if (process.env.NEXT_RUNTIME === 'edge') return false;
  // Vercel 等平台自带 Cron，避免双重触发
  if (process.env.VERCEL === '1') return false;
  if (process.env.LUNATV_DISABLE_INTERNAL_CRON === '1') return false;

  const s = state();
  if (s.started) return false;
  s.started = true;

  s.timer = setInterval(() => {
    void tick().catch((err) => {
      console.warn('⚠️ 内置定时调度检查异常:', err);
    });
  }, TICK_MS);
  // 不阻止进程退出
  if (typeof s.timer?.unref === 'function') s.timer.unref();

  console.log('⏰ 内置定时调度已启动（每分钟检查 CronConfig.schedule）');
  return true;
}

export function stopCronScheduler(): void {
  const s = state();
  if (s.timer) clearInterval(s.timer);
  s.timer = null;
  s.started = false;
}
