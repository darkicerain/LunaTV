/**
 * Jest mock for the ESM-only `switch-chinese` package.
 * Jest 29 (CJS) cannot resolve its `exports.import`-only entry.
 * 仅实现测试所需的繁→简最小映射；其余文本原样返回。
 */

export enum ChineseType {
  SIMPLIFIED = 'zh-cn',
  TRADITIONAL = 'zh-tw'
}

const T2S: Record<string, string> = {
  鏈: '链',
  劇: '剧',
  電: '电',
  國: '国',
  產: '产',
  動: '动',
  資: '资',
  尋: '寻',
  寶: '宝',
  氣: '气',
  頭: '头',
  體: '体',
  點: '点',
  讓: '让',
  開: '开',
  關: '关',
  與: '与',
  為: '为',
  於: '于',
  後: '后',
  來: '来',
  個: '个',
  們: '们',
  這: '这',
  説: '说',
  話: '话',
  語: '语',
  網: '网',
  羅: '罗',
  馬: '马',
  長: '长',
  門: '门',
  風: '风',
  雲: '云',
  飛: '飞',
  車: '车',
  時: '时',
  間: '间'
};

const TRAD_CHARS = /[鏈劇電國產動資尋寶氣頭體點讓開關與為於後來個們這説話語網羅馬長門風雲飛車時間]/;

function convert(s: string): string {
  return s.replace(TRAD_CHARS, (c) => T2S[c] ?? c);
}

export default function stcasc() {
  return {
    detect(text: string): ChineseType {
      return TRAD_CHARS.test(text) ? ChineseType.TRADITIONAL : ChineseType.SIMPLIFIED;
    },
    simplized(text: string): string {
      return convert(text);
    },
    traditionalized(text: string): string {
      return text;
    }
  };
}
