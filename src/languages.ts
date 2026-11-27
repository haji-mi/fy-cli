export type Script = 'cjk' | 'kana' | 'hangul' | 'cyrillic' | 'arabic' | 'thai' | 'devanagari' | 'latin';

export interface Language {
  code: string;
  label: string;
  english: string;
  aliases: string[];
  script: Script;
}

export const LANGUAGES: readonly Language[] = [
  { code: 'zh', label: '中文', english: 'Chinese', aliases: ['中文', '汉语', '简体中文', '简体', '中文简体', 'chinese', 'mandarin', 'zh-cn', 'zh-hans', 'zh'], script: 'cjk' },
  { code: 'zh-TW', label: '繁体中文', english: 'Traditional Chinese', aliases: ['繁体中文', '繁體中文', '繁体', '繁體', 'traditional chinese', 'zh-tw', 'zh-hant', 'zh-hk'], script: 'cjk' },
  { code: 'en', label: '英文', english: 'English', aliases: ['英文', '英语', '英語', 'english', 'en-us', 'en-gb', 'en'], script: 'latin' },
  { code: 'ja', label: '日语', english: 'Japanese', aliases: ['日语', '日文', '日本語', 'japanese', 'jp', 'ja'], script: 'kana' },
  { code: 'ko', label: '韩语', english: 'Korean', aliases: ['韩语', '韓語', '韩文', '朝鲜语', '한국어', 'korean', 'kr', 'ko'], script: 'hangul' },
  { code: 'fr', label: '法语', english: 'French', aliases: ['法语', '法文', 'français', 'french', 'fr'], script: 'latin' },
  { code: 'de', label: '德语', english: 'German', aliases: ['德语', '德文', 'deutsch', 'german', 'de'], script: 'latin' },
  { code: 'es', label: '西班牙语', english: 'Spanish', aliases: ['西班牙语', '西班牙文', 'español', 'spanish', 'es'], script: 'latin' },
  { code: 'ru', label: '俄语', english: 'Russian', aliases: ['俄语', '俄文', 'русский', 'russian', 'ru'], script: 'cyrillic' },
  { code: 'pt', label: '葡萄牙语', english: 'Portuguese', aliases: ['葡萄牙语', '葡萄牙文', '葡语', 'português', 'portuguese', 'pt'], script: 'latin' },
  { code: 'it', label: '意大利语', english: 'Italian', aliases: ['意大利语', '意大利文', '意语', 'italiano', 'italian', 'it'], script: 'latin' },
  { code: 'ar', label: '阿拉伯语', english: 'Arabic', aliases: ['阿拉伯语', '阿拉伯文', '阿语', 'العربية', 'arabic', 'ar'], script: 'arabic' },
  { code: 'th', label: '泰语', english: 'Thai', aliases: ['泰语', '泰文', 'ไทย', 'thai', 'th'], script: 'thai' },
  { code: 'vi', label: '越南语', english: 'Vietnamese', aliases: ['越南语', '越南文', 'tiếng việt', 'vietnamese', 'vi'], script: 'latin' },
  { code: 'hi', label: '印地语', english: 'Hindi', aliases: ['印地语', '印地文', 'हिन्दी', 'hindi', 'hi'], script: 'devanagari' },
  { code: 'id', label: '印尼语', english: 'Indonesian', aliases: ['印尼语', '印度尼西亚语', 'indonesian', 'bahasa', 'id'], script: 'latin' },
  { code: 'tr', label: '土耳其语', english: 'Turkish', aliases: ['土耳其语', '土耳其文', 'türkçe', 'turkish', 'tr'], script: 'latin' },
  { code: 'nl', label: '荷兰语', english: 'Dutch', aliases: ['荷兰语', '荷蘭語', 'nederlands', 'dutch', 'nl'], script: 'latin' },
  { code: 'pl', label: '波兰语', english: 'Polish', aliases: ['波兰语', '波蘭語', 'polski', 'polish', 'pl'], script: 'latin' },
  { code: 'uk', label: '乌克兰语', english: 'Ukrainian', aliases: ['乌克兰语', '烏克蘭語', 'українська', 'ukrainian', 'uk'], script: 'cyrillic' },
];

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

export function languageLabel(code: string): string {
  if (code === 'auto') return '自动识别';
  return findLanguage(code)?.label ?? code;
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

export function matchesScript(text: string, script: Script): boolean {
  return SCRIPT_PATTERNS[script].test(text);
}

export function scriptOf(code: string): Script | null {
  return findLanguage(code)?.script ?? null;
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
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
}