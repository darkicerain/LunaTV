/**
 * 人物 / 标签归一化（CATALOG_DECISIONS §15）
 * 全局按 norm 去重：同一演员/导演的不同写法（多余空格、大小写、全角）合并到同一条记录。
 */

/** 去掉分隔符包装，拆出人名列表（苹果 cms 的 vod_actor/vod_director 用 / 或 , 分隔） */
export function splitPersonList(raw?: string | null): string[] {
  if (!raw) return [];
  return String(raw)
    .split(/[\/,、|;；]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 64 && !/^(未知|无|-|NULL|null)$/.test(s));
}

/** 人名归一化：全角转半角、去多余空白、小写（拉丁名） */
export function normPersonName(name: string): string {
  return foldWidth(String(name))
    .replace(/\s+/g, ' ')
    .replace(/\s*([,，])\s*/g, '$1')
    .trim()
    .toLowerCase();
}

/** 标签归一化 */
export function normTagName(name: string): string {
  return foldWidth(String(name))
    .replace(/\s+/g, '')
    .replace(/[（(].*?[)）]$/, '')
    .trim()
    .toLowerCase();
}

function foldWidth(s: string): string {
  return s.replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
}
