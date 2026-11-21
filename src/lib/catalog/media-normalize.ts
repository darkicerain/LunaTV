/**
 * 语言 / 地区取值归一化（CATALOG_DECISIONS §21）
 * CMS、豆瓣、TMDB 对同一语言/地区写法不同（普通话/国语/汉语普通话、大陆/中国大陆），
 * 归一后只保留一个规范值，便于检索筛选聚合与判重比对。
 * 值为 "/" 分隔的多值串（豆瓣 joinList 用 '/'，CMS 常见 '/'、','、'、'、'|'）。
 */

/** 语言别名 → 规范值 */
const LANGUAGE_CANON: Array<[string, string[]]> = [
  ['普通话', ['普通话', '国语', '汉语普通话', '汉语', '中文', '华语', '普通话对白', 'zh', 'zh-cmn', 'zh-cn', 'cmn', 'chinese', 'mandarin', 'simplified chinese', '中文(普通话)', '中文普通话']],
  ['粤语', ['粤语', '广东话', '粤', '广普', 'cantonese', 'yue', 'guangdong']],
  ['闽南语', ['闽南语', '闽南话', '台语', 'min nan', 'hokkien', 'nan', 'taiwanese']],
  ['英语', ['英语', '英文', 'english', 'en', 'en-us', 'en-gb', 'uk english', 'american english']],
  ['日语', ['日语', '日文', 'japanese', 'ja', 'jp']],
  ['韩语', ['韩语', '韩文', '朝鲜语', 'korean', 'ko', 'kr']],
  ['法语', ['法语', '法文', 'french', 'fr']],
  ['德语', ['德语', '德文', 'german', 'de']],
  ['西班牙语', ['西班牙语', '西语', 'spanish', 'es', 'castilian']],
  ['泰语', ['泰语', '泰国语', 'thai', 'th']],
  ['印地语', ['印地语', ' hindi', 'hindi', 'hi']],
  ['俄语', ['俄语', '俄文', 'russian', 'ru']],
  ['意大利语', ['意大利语', 'italian', 'it']],
  ['葡萄牙语', ['葡萄牙语', 'portuguese', 'pt']],
  ['荷兰语', ['荷兰语', 'dutch', 'nl']],
  ['瑞典语', ['瑞典语', 'swedish', 'sv']],
  ['丹麦语', ['丹麦语', 'danish', 'da']],
  ['挪威语', ['挪威语', 'norwegian', 'no']],
  ['波兰语', ['波兰语', 'polish', 'pl']],
  ['匈牙利语', ['匈牙利语', 'hungarian', 'hu']],
  ['捷克语', ['捷克语', 'czech', 'cs']],
  ['希腊语', ['希腊语', 'greek', 'el']],
  ['希伯来语', ['希伯来语', 'hebrew', 'he']],
  ['土耳其语', ['土耳其语', 'turkish', 'tr']],
  ['越南语', ['越南语', 'vietnamese', 'vi']],
  ['印尼语', ['印尼语', '印度尼西亚语', 'indonesian', 'id']],
  ['马来语', ['马来语', 'malay', 'ms']],
  ['菲律宾语', ['菲律宾语', '他加禄语', 'filipino', 'tagalog', 'tl']],
  ['无对白', ['无对白', '无台词', '无声', 'no dialogue', 'silent']]
];

/** 地区别名 → 规范值 */
const REGION_CANON: Array<[string, string[]]> = [
  ['中国大陆', ['中国大陆', '大陆', '中国内地', '内地', '国产', '中国', 'china', 'mainland china', 'pr china', 'cn', "china mainland"]],
  ['中国香港', ['中国香港', '香港', '港片', '港产', 'hong kong', 'hk', 'hongkong']],
  ['中国台湾', ['中国台湾', '台湾', '台剧', 'taiwan', 'taiwan, china', 'tw']],
  ['美国', ['美国', '美剧', '米剧', 'usa', 'u.s.', 'u.s.a.', 'united states', 'us', 'america', 'american']],
  ['英国', ['英国', '英剧', 'uk', 'united kingdom', 'great britain', 'gbr', 'england']],
  ['日本', ['日本', '日剧', '日漫', 'japan', 'jp', 'jpn']],
  ['韩国', ['韩国', '韩剧', '韩剧', '南韩', 'korea', 'south korea', 'kr', 'kor', 'korea, south']],
  ['泰国', ['泰国', '泰剧', 'thailand', 'th', 'tha']],
  ['印度', ['印度', '印剧', 'india', 'in', 'ind']],
  ['法国', ['法国', 'french', 'france', 'fr', 'fra']],
  ['德国', ['德国', 'germany', 'de', 'deu']],
  ['加拿大', ['加拿大', 'canada', 'ca', 'can']],
  ['澳大利亚', ['澳大利亚', '澳洲', 'australia', 'au']],
  ['新加坡', ['新加坡', 'singapore', 'sg']],
  ['马来西亚', ['马来西亚', '马来', 'malaysia', 'my']],
  ['西班牙', ['西班牙', 'spain', 'es', 'spa']],
  ['意大利', ['意大利', 'italy', 'it', 'ita']],
  ['俄罗斯', ['俄罗斯', 'russia', 'ru', 'rus']],
  ['瑞典', ['瑞典', 'sweden', 'se']],
  ['挪威', ['挪威', 'norway', 'no']],
  ['丹麦', ['丹麦', 'denmark', 'dk']],
  ['荷兰', ['荷兰', 'netherlands', 'nl', 'holland']],
  ['波兰', ['波兰', 'poland', 'pl']],
  ['匈牙利', ['匈牙利', 'hungary', 'hu']],
  ['捷克', ['捷克', 'czech republic', 'czechia', 'cz']],
  ['希腊', ['希腊', 'greece', 'gr']],
  ['以色列', ['以色列', 'israel', 'il']],
  ['土耳其', ['土耳其', 'turkey', 'türkiye', 'tr']],
  ['越南', ['越南', 'vietnam', 'vn']],
  ['印度尼西亚', ['印度尼西亚', '印尼', 'indonesia', 'id']],
  ['菲律宾', ['菲律宾', 'philippines', 'ph']],
  ['巴西', ['巴西', 'brazil', 'br']],
  ['墨西哥', ['墨西哥', 'mexico', 'mx']],
  ['新西兰', ['新西兰', 'new zealand', 'nz']],
  ['爱尔兰', ['爱尔兰', 'ireland', 'ie']],
  ['瑞士', ['瑞士', 'switzerland', 'ch']],
  ['奥地利', ['奥地利', 'austria', 'at']],
  ['比利时', ['比利时', 'belgium', 'be']],
  ['瑞典/挪威', ['北欧']]
];

/**
 * 归一化规则版本：别名表扩充后 bump 此值，启动时会重新扫描存量档案并改写。
 * 记录在 catalog_meta.facet_norm_version（见 db/sqlite.ts）。
 */
export const FACET_NORM_VERSION = 1;

export type MediaMetaFieldKind = 'language' | 'region';

const SPLIT_RE = /[/,、|；;·]| 或 /;

function aliasMap(kind: MediaMetaFieldKind): Map<string, string> {
  const table = kind === 'language' ? LANGUAGE_CANON : REGION_CANON;
  const m = new Map<string, string>();
  for (const [canon, aliases] of table) {
    m.set(canon.toLowerCase(), canon);
    for (const a of aliases) m.set(a.toLowerCase().trim(), canon);
  }
  return m;
}

const LANG_MAP = aliasMap('language');
const REGION_MAP = aliasMap('region');

/** 拆分成 token 列表（不做归一） */
export function splitMediaMeta(value: unknown): string[] {
  const s = String(value ?? '').trim();
  if (!s) return [];
  return s
    .split(SPLIT_RE)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** 单个 token 归一：命中别名返回规范值，否则返回清洗后的原值 */
function normalizeToken(token: string, kind: MediaMetaFieldKind): string {
  const key = token.toLowerCase().replace(/\s+/g, ' ').trim();
  const map = kind === 'language' ? LANG_MAP : REGION_MAP;
  const hit = map.get(key);
  if (hit) return hit;
  // 常见的包含式写法（"汉语普通话(对白)"、"国语/闽南语"已被拆分处理）
  for (const [alias, canon] of map) {
    if (alias.length >= 2 && key.includes(alias)) return canon;
  }
  return token;
}

/**
 * 归一多值串：逐项映射到规范值并去重，保持首次出现顺序，用 '/' 连接。
 * 全部为空时返回 null。
 */
export function normalizeMediaMeta(value: unknown, kind: MediaMetaFieldKind): string | null {
  const tokens = splitMediaMeta(value);
  if (tokens.length === 0) return null;
  const out: string[] = [];
  for (const t of tokens) {
    const canon = normalizeToken(t, kind);
    if (canon && !out.includes(canon)) out.push(canon);
  }
  return out.length ? out.join('/') : null;
}

/** 两个多值串归一后的交集数量（判重的地区/语言一致性信号） */
export function mediaMetaOverlap(
  a: unknown,
  b: unknown,
  kind: MediaMetaFieldKind
): { overlap: number; bothKnown: boolean } {
  const sa = splitMediaMeta(a).map((t) => normalizeToken(t, kind));
  const sb = splitMediaMeta(b).map((t) => normalizeToken(t, kind));
  if (sa.length === 0 || sb.length === 0) return { overlap: 0, bothKnown: false };
  let overlap = 0;
  for (const x of sa) if (sb.includes(x)) overlap++;
  return { overlap, bothKnown: true };
}
