/**
 * 集数推导（CATALOG_DECISIONS §33）
 *
 * 背景：苹果CMS 的列表接口（ac=list / ac=videolist）不返回 vod_play_url，
 * 同步链路里拿不到真实分集数，catalog_members.episode_group_cnt 几乎全是 0。
 * 现网唯一稳定可用的信号是 vod_remarks（"更新至20集" / "已完结/共80集" 等），
 * 因此卡片上的集数以 catalog_profiles.episode_count 为准，由该模块从备注推导，
 * 并由定时任务批量补齐历史数据。
 *
 * 约定：解析不出明确数字时返回 0（表示"未知"），调用方保留原值而不是写 0，
 * 避免把已知的集数信息覆盖掉。
 */

/** 明确写出的总集数："共80集" / "全12集" / "80集全" */
const TOTAL_PATTERNS = [/共\s*(\d{1,4})\s*集/, /全\s*(\d{1,4})\s*集/, /(\d{1,4})\s*集全/];

/** 连载进度："更新至20集" / "更新18集" / "更新至第7集" */
const ONGOING_PATTERNS = [/更新到?第?\s*(\d{1,4})\s*(?:集|话|辑|期|章|部)/];

/** 裸数字 + 单位："20集" / "20 eps" */
const BARE_PATTERN = /(\d{1,4})\s*(?:集|话|eps?|episodes?)/i;

/** 明显不是集数的备注（电影/单集），直接判 0，避免把年份或评分当集数 */
const MOVIE_REMARKS = /^(HD|TC|TS|BD|蓝光|完结|已完结|正片|预告片?|独家|上线|首播)$/i;

/** 集数上限：超过该值视为脏数据（CMS 备注里偶有把 ID 当数字的） */
const MAX_EPISODE_COUNT = 2000;

function firstNumber(patterns: RegExp[], text: string): number {
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= MAX_EPISODE_COUNT) return n;
  }
  return 0;
}

/**
 * 从更新备注推导集数。
 * 优先级：明确总集数（共/全 N 集）> 连载进度（更新至 N 集）> 裸数字 + 单位。
 * 无法判断时返回 0。
 */
export function parseEpisodeCountFromRemarks(remarks?: string | null): number {
  const raw = typeof remarks === 'string' ? remarks.trim() : '';
  if (!raw || MOVIE_REMARKS.test(raw)) return 0;
  const total = firstNumber(TOTAL_PATTERNS, raw);
  if (total) return total;
  const ongoing = firstNumber(ONGOING_PATTERNS, raw);
  if (ongoing) return ongoing;
  return firstNumber([BARE_PATTERN], raw);
}

/**
 * 取一组候选值里的最大集数（档案备注、成员备注、真实分集组数三者取大）。
 * 全部为 0 时返回 0，表示未知。
 */
export function pickEpisodeCount(values: Array<number | null | undefined>): number {
  let best = 0;
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n > best && n <= MAX_EPISODE_COUNT) best = n;
  }
  return best;
}
