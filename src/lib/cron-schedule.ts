/**
 * 极简 cron 表达式解析/匹配（5 段：分 时 日 月 周），用于自建部署的内置定时调度。
 * 支持星号通配、步长（星号斜杠 n，如每 6 小时）、a-b 区间、a,b,c 列表、单值；
 * 不做时区处理，按服务器本地时间匹配。
 * 不引入第三方依赖，且与 vercel.json 的 crons 使用同一表达式格式。
 */

export const DEFAULT_CRON_SCHEDULE = '0 1 * * *';

interface FieldSpec {
  /** 该段允许的值集合（已展开） */
  values: Set<number>;
  /** 是否为通配（用于"日/周"二选一的 classic cron 语义） */
  wildcard: boolean;
}

export interface ParsedCron {
  minute: FieldSpec;
  hour: FieldSpec;
  dayOfMonth: FieldSpec;
  month: FieldSpec;
  dayOfWeek: FieldSpec;
}

const RANGE: Array<[key: keyof ParsedCron, min: number, max: number]> = [
  ['minute', 0, 59],
  ['hour', 0, 23],
  ['dayOfMonth', 1, 31],
  ['month', 1, 12],
  ['dayOfWeek', 0, 7],
];

function parseField(raw: string, min: number, max: number): FieldSpec {
  const values = new Set<number>();
  let wildcard = false;
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('空的 cron 字段');

  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) throw new Error(`非法的 cron 片段: "${part}"`);

    let body = token;
    let step = 1;
    const stepIdx = token.indexOf('/');
    if (stepIdx >= 0) {
      body = token.slice(0, stepIdx).trim();
      step = Number(token.slice(stepIdx + 1));
      if (!Number.isInteger(step) || step <= 0) throw new Error(`非法的步长: ${token}`);
    }

    let lo = min;
    let hi = max;
    if (body === '*') {
      // 带步长（*/n）在 cron 里算"受限列表"，不算通配，影响 日/周 的"或"语义
      wildcard = step === 1;
    } else if (/^\d+$/.test(body)) {
      lo = Number(body);
      hi = step > 1 ? max : lo;
    } else {
      const m = body.match(/^(\d+)-(\d+)$/);
      if (!m) throw new Error(`非法的 cron 片段: "${token}"`);
      lo = Number(m[1]);
      hi = Number(m[2]);
    }

    if (lo < min || hi > max || lo > hi) {
      throw new Error(`取值超出范围 ${min}-${max}: "${token}"`);
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }

  // day-of-week: 7 与 0 同为周日
  if (max === 7 && values.has(7)) values.add(0);

  return { values, wildcard };
}

/** 解析表达式；不合法时抛出带说明的错误 */
export function parseCronExpression(expr: string): ParsedCron {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error('cron 表达式需要 5 段（分 时 日 月 周），例如 "0 1 * * *"');
  }
  const out = {} as ParsedCron;
  RANGE.forEach(([key, min, max], i) => {
    out[key] = parseField(parts[i], min, max);
  });
  return out;
}

export function isValidCronExpression(expr: string): boolean {
  try {
    parseCronExpression(expr);
    return true;
  } catch {
    return false;
  }
}

/**
 * 判断某个时刻是否命中表达式。
 * 日期字段沿用 cron 经典语义：两段都是通配才同时约束；若任一段被显式限定，
 * 则日/周按"或"匹配（`0 0 * * 1` 表示每周一）。
 */
export function cronMatches(expr: string | ParsedCron, at: Date = new Date()): boolean {
  const parsed = typeof expr === 'string' ? parseCronExpression(expr) : expr;
  if (!parsed.minute.values.has(at.getMinutes())) return false;
  if (!parsed.hour.values.has(at.getHours())) return false;
  if (!parsed.month.values.has(at.getMonth() + 1)) return false;

  const domWildcard = parsed.dayOfMonth.wildcard;
  const dowWildcard = parsed.dayOfWeek.wildcard;
  const domOk = parsed.dayOfMonth.values.has(at.getDate());
  const dowOk = parsed.dayOfWeek.values.has(at.getDay());

  if (domWildcard && dowWildcard) return true;
  if (domWildcard) return dowOk;
  if (dowWildcard) return domOk;
  return domOk || dowOk;
}

/** 人类可读的中文描述（用于后台提示，尽力而为，不追求全覆盖） */
export function describeCronExpression(expr: string): string {
  try {
    const p = parseCronExpression(expr);
    const list = (s: FieldSpec) => Array.from(s.values).sort((a, b) => a - b).join(',');
    const parts: string[] = [];
    parts.push(p.minute.wildcard ? '每分钟' : `第 ${list(p.minute)} 分`);
    parts.push(p.hour.wildcard ? '每小时' : `${list(p.hour)} 点`);
    if (!p.dayOfMonth.wildcard) parts.push(`${list(p.dayOfMonth)} 日`);
    if (!p.month.wildcard) parts.push(`${list(p.month)} 月`);
    if (!p.dayOfWeek.wildcard) {
      const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      parts.push(Array.from(p.dayOfWeek.values).filter((v) => v <= 6).map((v) => names[v]).join(','));
    }
    return parts.join(' / ');
  } catch {
    return '无效的表达式';
  }
}

/** 下一次命中时间（按分钟步进有限次探测，用于后台预览） */
export function nextCronTime(expr: string, from: Date = new Date()): Date | null {
  const parsed = parseCronExpression(expr);
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 400; i++) {
    if (cronMatches(parsed, cursor)) return cursor;
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}
