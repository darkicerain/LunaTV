/**
 * src/lib/cron-schedule.ts：后台可配置定时任务表达式，解析/匹配/预览必须与 cron 语义一致，
 * 否则内置调度会错触发或永不触发。
 */

import {
  cronMatches,
  describeCronExpression,
  isValidCronExpression,
  nextCronTime,
  parseCronExpression,
} from '@/lib/cron-schedule';

function at(y: number, mo: number, d: number, h: number, mi: number, wd?: number) {
  const dt = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (wd !== undefined) expect(dt.getDay()).toBe(wd);
  return dt;
}

describe('parseCronExpression', () => {
  it('拒绝段数错误与越界取值', () => {
    expect(() => parseCronExpression('0 1 * *')).toThrow(/5 段/);
    expect(() => parseCronExpression('60 1 * * *')).toThrow(/范围/);
    expect(() => parseCronExpression('0 1 * * 8')).toThrow(/范围/);
    expect(() => parseCronExpression('a 1 * * *')).toThrow();
    expect(isValidCronExpression('0 1 * * *')).toBe(true);
    expect(isValidCronExpression('bad')).toBe(false);
  });

  it('展开列表/区间/步长', () => {
    const p = parseCronExpression('0,30 */6 1-2 1,2 *');
    expect(Array.from(p.minute.values).sort((a, b) => a - b)).toEqual([0, 30]);
    expect(Array.from(p.hour.values).sort((a, b) => a - b)).toEqual([0, 6, 12, 18]);
    expect(Array.from(p.dayOfMonth.values)).toEqual([1, 2]);
    expect(Array.from(p.month.values)).toEqual([1, 2]);
    expect(p.dayOfWeek.wildcard).toBe(true);
  });

  it('day-of-week 的 7 视作周日', () => {
    expect(parseCronExpression('0 0 * * 7').dayOfWeek.values.has(0)).toBe(true);
  });
});

describe('cronMatches', () => {
  it('每天 01:00 只在 01:00 命中', () => {
    expect(cronMatches('0 1 * * *', at(2026, 11, 21, 1, 0))).toBe(true);
    expect(cronMatches('0 1 * * *', at(2026, 11, 21, 1, 1))).toBe(false);
    expect(cronMatches('0 1 * * *', at(2026, 11, 21, 2, 0))).toBe(false);
  });

  it('每 6 小时命中 0/6/12/18 点', () => {
    for (const h of [0, 6, 12, 18]) expect(cronMatches('0 */6 * * *', at(2026, 3, 5, h, 0))).toBe(true);
    expect(cronMatches('0 */6 * * *', at(2026, 3, 5, 7, 0))).toBe(false);
  });

  it('限定星期时按周匹配（2026-11-23 是周一）', () => {
    const monday = at(2026, 11, 23, 0, 0, 1);
    expect(cronMatches('0 0 * * 1', monday)).toBe(true);
    expect(cronMatches('0 0 * * 2', monday)).toBe(false);
    // 日与周都被显式限定时按"或"匹配（cron 经典语义）
    expect(cronMatches('0 0 23 * 2', monday)).toBe(true);
  });

  it('限定日期时按日匹配', () => {
    expect(cronMatches('30 2 1 * *', at(2026, 5, 1, 2, 30))).toBe(true);
    expect(cronMatches('30 2 1 * *', at(2026, 5, 2, 2, 30))).toBe(false);
  });
});

describe('nextCronTime / describeCronExpression', () => {
  it('给出下一次命中时间', () => {
    const next = nextCronTime('0 1 * * *', at(2026, 11, 21, 13, 31));
    expect(next).not.toBeNull();
    expect(next!.getFullYear()).toBe(2026);
    expect(next!.getMonth()).toBe(10);
    expect(next!.getDate()).toBe(22);
    expect(next!.getHours()).toBe(1);
    expect(next!.getMinutes()).toBe(0);
  });

  it('描述表达式，无效表达式不抛错', () => {
    expect(describeCronExpression('0 1 * * *')).toContain('1 点');
    expect(describeCronExpression('*/10 * * * *')).toContain('0,10,20,30,40,50 分');
    expect(describeCronExpression('0 3 * * 1')).toContain('周一');
    expect(describeCronExpression('nope')).toBe('无效的表达式');
  });
});
