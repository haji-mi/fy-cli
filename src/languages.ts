export type Script = 'cjk' | 'kana' | 'hangul' | 'cyrillic' | 'arabic' | 'thai' | 'devanagari' | 'latin';

export interface Language {
  code: string;
  label: string;
  shortLabel: string;
  english: string;
  aliases: string[];
  script: Script;
}

export const LANGUAGES: readonly Language[] = [
  {
    code: 'zh',
    label: '中文',
    shortLabel: '中',
    english: 'Chinese',
    aliases: ['中文', '汉语', '漢語', '简体中文', '简体', '中文简体', '国语', '普通话', 'chinese', 'mandarin', 'zh-cn', 'zh-hans', 'zh', 'cn'],
    script: 'cjk',
  },
  {
    code: 'zh-TW',
    label: '繁体中文',
    shortLabel: '繁',
    english: 'Traditional Chinese',
    aliases: ['繁体中文', '繁體中文', '繁体', '繁體', 'traditional chinese', 'zh-tw', 'zh-hant', 'zh-hk'],
    script: 'cjk',
  },
  {
    code: 'en',
    label: '英文',
    shortLabel: '英',
    english: 'English',
    aliases: ['英文', '英语', '英語', 'english', 'en-us', 'en-gb', 'en'],
    script: 'latin',
  },
  {
    code: 'ja',
    label: '日语',
    shortLabel: '日',
    english: 'Japanese',
    aliases: ['日语', '日文', '日本語', 'japanese', 'jp', 'ja'],
    script: 'kana',
  },
  {
    code: 'ko',
    label: '韩语',
    shortLabel: '韩',
    english: 'Korean',
    aliases: ['韩语', '韓語', '韩文', '朝鲜语', '한국어', 'korean', 'kr', 'ko'],
    script: 'hangul',
  },
  {
    code: 'fr',
    label: '法语',
    shortLabel: '法',
    english: 'French',
    aliases: ['法语', '法文', 'français', 'french', 'fr'],
    script: 'latin',
  },
  {
    code: 'de',
    label: '德语',
    shortLabel: '德',
    english: 'German',
    aliases: ['德语', '德文', 'deutsch', 'german', 'de'],
    script: 'latin',
  },
  {
    code: 'es',
    label: '西班牙语',
    shortLabel: '西',
    english: 'Spanish',
    aliases: ['西班牙语', '西班牙文', '西语', 'español', 'spanish', 'es'],
    script: 'latin',
  },
  {
    code: 'ru',
    label: '俄语',
    shortLabel: '俄',
    english: 'Russian',
    aliases: ['俄语', '俄文', 'русский', 'russian', 'ru'],
    script: 'cyrillic',
  },
  {
    code: 'pt',
    label: '葡萄牙语',
    shortLabel: '葡',
    english: 'Portuguese',
    aliases: ['葡萄牙语', '葡萄牙文', '葡语', 'português', 'portuguese', 'pt'],
    script: 'latin',
  },
  {
    code: 'it',
    label: '意大利语',
    shortLabel: '意',
    english: 'Italian',
    aliases: ['意大利语', '意大利文', '意语', 'italiano', 'italian', 'it'],
    script: 'latin',
  },
  {
    code: 'ar',
    label: '阿拉伯语',
    shortLabel: '阿',
    english: 'Arabic',
    aliases: ['阿拉伯语', '阿拉伯文', '阿语', 'العربية', 'arabic', 'ar'],
    script: 'arabic',
  },
  {
    code: 'th',
    label: '泰语',
    shortLabel: '泰',
    english: 'Thai',
    aliases: ['泰语', '泰文', 'ไทย', 'thai', 'th'],
    script: 'thai',
  },
  {
    code: 'vi',
    label: '越南语',
    shortLabel: '越',
    english: 'Vietnamese',
    aliases: ['越南语', '越南文', '越语', 'tiếng việt', 'vietnamese', 'vi'],
    script: 'latin',
  },
  {
    code: 'hi',
    label: '印地语',
    shortLabel: '印地',
    english: 'Hindi',
    aliases: ['印地语', '印地文', 'हिन्दी', 'hindi', 'hi'],
    script: 'devanagari',
  },
  {
    code: 'id',
    label: '印尼语',
    shortLabel: '印尼',
    english: 'Indonesian',
    aliases: ['印尼语', '印度尼西亚语', 'indonesian', 'bahasa', 'id'],
    script: 'latin',
  },
  {
    code: 'tr',
    label: '土耳其语',
    shortLabel: '土',
    english: 'Turkish',
    aliases: ['土耳其语', '土耳其文', 'türkçe', 'turkish', 'tr'],
    script: 'latin',
  },
  {
    code: 'nl',
    label: '荷兰语',
    shortLabel: '荷',
    english: 'Dutch',
    aliases: ['荷兰语', '荷蘭語', 'nederlands', 'dutch', 'nl'],
    script: 'latin',
  },
  {
    code: 'pl',
    label: '波兰语',
    shortLabel: '波',
    english: 'Polish',
    aliases: ['波兰语', '波蘭語', 'polski', 'polish', 'pl'],
    script: 'latin',
  },
  {
    code: 'uk',
    label: '乌克兰语',
    shortLabel: '乌',
    english: 'Ukrainian',
    aliases: ['乌克兰语', '烏克蘭語', 'українська', 'ukrainian', 'uk'],
    script: 'cyrillic',
  },
];

// Single-character shorthand tokens accepted only inside explicit pair patterns (e.g. 汉译英 / 英译汉 / 中英互译).
export const SHORT_LANGUAGE_CODES: Readonly<Record<string, string>> = {
  汉: 'zh',
  漢: 'zh',
  中: 'zh',
  简: 'zh',
  繁: 'zh-TW',
  英: 'en',
  日: 'ja',
  韩: 'ko',
  韓: 'ko',
  法: 'fr',
  德: 'de',
  俄: 'ru',
  西: 'es',
  葡: 'pt',
  意: 'it',
  阿: 'ar',
  泰: 'th',
  越: 'vi',
};

const BY_CODE = new Map(LANGUAGES.map((lang) => [lang.code.toLowerCase(), lang]));

function normalizeToken(input: string): string {
  return input.trim().toLowerCase().replace(/[\s_]+/g, '').replace(/[（(].*?[)）]/g, '');
}

export function findLanguage(input: string): Language | null {
  const token = normalizeToken(input);
  if (!token) return null;
  const direct = BY_CODE.get(token);
  if (direct) return direct;
  for (const lang of LANGUAGES) {
    if (lang.aliases.some((alias) => normalizeToken(alias) === token)) return lang;
  }
  return null;
}

export function findPairLanguage(input: string): Language | null {
  const full = findLanguage(input);
  if (full) return full;
  const trimmed = input.trim();
  const code = SHORT_LANGUAGE_CODES[trimmed];
  return code ? findLanguage(code) : null;
}

export function languageLabel(code: string): string {
  if (code === 'auto') return '自动识别';
  return findLanguage(code)?.label ?? code;
}

export function shortLanguageLabel(code: string): string {
  if (code === 'auto') return '自动';
  return findLanguage(code)?.shortLabel ?? languageLabel(code);
}

export function languagePromptName(code: string): string {
  const lang = findLanguage(code);
  if (!lang) return code;
  return `${lang.label} (${lang.english}, ${lang.code})`;
}

const SCRIPT_PATTERNS: Record<Script, RegExp> = {
  cjk: /[一-鿿]/,
  kana: /[぀-ヿ]/,
  hangul: /[가-힯ᄀ-ᇿ]/,
  cyrillic: /[Ѐ-ӿ]/,
  arabic: /[؀-ۿ]/,
  thai: /[฀-๿]/,
  devanagari: /[ऀ-ॿ]/,
  latin: /[A-Za-z]/,
};

const SCRIPT_GLOBAL_PATTERNS: Record<Script, RegExp> = {
  cjk: /[一-鿿]/g,
  kana: /[぀-ヿ]/g,
  hangul: /[가-힯ᄀ-ᇿ]/g,
  cyrillic: /[Ѐ-ӿ]/g,
  arabic: /[؀-ۿ]/g,
  thai: /[฀-๿]/g,
  devanagari: /[ऀ-ॿ]/g,
  latin: /[A-Za-z]/g,
};

export function matchesScript(text: string, script: Script): boolean {
  return SCRIPT_PATTERNS[script].test(text);
}

export function countScriptChars(text: string, script: Script): number {
  return text.match(SCRIPT_GLOBAL_PATTERNS[script])?.length ?? 0;
}

export function scriptOf(code: string): Script | null {
  return findLanguage(code)?.script ?? null;
}

/**
 * Resolves the concrete source and target languages for a bidirectional auto-pair (such as ['zh', 'en']).
 * Weight CJK/kana/hangul characters higher than Latin letters so Chinese sentences containing technical
 * identifiers like "API" or "JSON" are still detected as Chinese -> English.
 */
export function resolveAutoPairDirection(
  text: string,
  pair: readonly [string, string],
): { sourceLanguage: string; targetLanguage: string } {
  const [first, second] = pair;
  const scoreFor = (code: string): number => {
    const script = scriptOf(code);
    if (!script) return 0;
    if (script === 'kana') {
      const kana = countScriptChars(text, 'kana');
      // Only treat as Japanese when kana appears; pure kanji belongs to Chinese when paired with zh.
      return kana > 0 ? kana * 4 + countScriptChars(text, 'cjk') : 0;
    }
    if (script === 'cjk') {
      return countScriptChars(text, 'cjk') * 2.5;
    }
    if (script === 'hangul') {
      return countScriptChars(text, 'hangul') * 3;
    }
    return countScriptChars(text, script);
  };

  const firstScore = scoreFor(first);
  const secondScore = scoreFor(second);

  if (firstScore === 0 && secondScore === 0) {
    return { sourceLanguage: 'auto', targetLanguage: first };
  }
  if (firstScore >= secondScore) {
    return { sourceLanguage: first, targetLanguage: second };
  }
  return { sourceLanguage: second, targetLanguage: first };
}

export function formatDirectionBadge(
  sourceLanguage: string,
  targetLanguage: string,
  autoPair?: readonly [string, string] | null,
): string {
  if (autoPair) {
    return `${shortLanguageLabel(autoPair[0])}⇄${shortLanguageLabel(autoPair[1])}`;
  }
  return `${shortLanguageLabel(sourceLanguage)}→${shortLanguageLabel(targetLanguage)}`;
}

export function formatDirectionDescription(
  sourceLanguage: string,
  targetLanguage: string,
  autoPair?: readonly [string, string] | null,
): string {
  if (autoPair) {
    const first = shortLanguageLabel(autoPair[0]);
    const second = shortLanguageLabel(autoPair[1]);
    return `${first}${second}自动互译（${first}⇄${second}）`;
  }
  return `${languageLabel(sourceLanguage)} → ${languageLabel(targetLanguage)}`;
}

function escapeRegExp(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function languageAlternation(): string {
  const tokens = new Set<string>();
  for (const lang of LANGUAGES) {
    tokens.add(lang.code);
    for (const alias of lang.aliases) tokens.add(alias);
  }
  return [...tokens]
    .filter((token) => token.length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
}

export function pairLanguageAlternation(): string {
  const tokens = new Set<string>(Object.keys(SHORT_LANGUAGE_CODES));
  for (const lang of LANGUAGES) {
    tokens.add(lang.code);
    for (const alias of lang.aliases) tokens.add(alias);
  }
  return [...tokens]
    .filter((token) => token.length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
}
