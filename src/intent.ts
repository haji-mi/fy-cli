import {
  findLanguage,
  findPairLanguage,
  languageAlternation,
  pairLanguageAlternation,
  type Language,
} from './languages.js';
import type { Literalness, Register, Style } from './config.js';

export type Intent =
  | { kind: 'translate'; text: string; targetLanguage?: string; sourceLanguage?: string }
  | { kind: 'revise'; instruction: string }
  | { kind: 'retranslate'; targetLanguage?: string }
  | { kind: 'set_target'; language: Language; persist: boolean; source?: Language }
  | { kind: 'set_source'; language: Language | null }
  | { kind: 'set_auto_pair'; pair: [Language, Language] }
  | { kind: 'swap_languages' }
  | { kind: 'set_style'; patch: Partial<Style>; label: string }
  | { kind: 'add_preserve'; rule: string };

const LANG = languageAlternation();
const PAIR_LANG = pairLanguageAlternation();
const SHORT_LIMIT = 28;

// Common natural-language wrappers accepted after a leading "/".
const SWITCH_PREFIX =
  '(?:(?:请|帮我|给我|麻烦|现在|接下来|下面|先|那|改一下|换一下)[，,\\s]*)*' +
  '(?:(?:我想|我要|想|要|能不能|可以)?\\s*(?:帮我|给我|请)?\\s*(?:把方向|把语言|方向|语言)?' +
  '(?:切换成|切换为|切换到|切换|切回|切到|换成|换回|换为|改成|改为|改回|变成|变为|设为|设置为|设定为|调成|调为|开启|启用|进入|恢复|使用|用|做|来个|走)?)?';
const SWITCH_SUFFIX = '(?:翻译|模式|方向)?\\s*(?:吧|一下|好了|了|呀|啊|呢|吗)?\\s*[。.!！?？]?';

// Inline translation with explicit payload after a colon/comma (e.g. /汉译英：你好).
const INLINE_TRANSLATE = new RegExp(
  `^(?:请|帮我|麻烦)?(?:把|将)?(?:这段|下面|以下)?(?:话|文本|内容)?(?:翻译成|译成|翻成|翻译为|译为|用|改成|换成)\\s*(${LANG})\\s*[:：,，]\\s*([\\s\\S]+)$`,
  'i',
);
const INLINE_TRANSLATE_EN = new RegExp(
  `^translate\\s+(?:this\\s+|the\\s+following\\s+)?(?:in)?to\\s+(${LANG})\\s*[:：,]\\s*([\\s\\S]+)$`,
  'i',
);
const INLINE_PAIR_TRANSLATE = new RegExp(
  `^(?:请|帮我|麻烦)?(?:从|把|将)?\\s*(${PAIR_LANG})\\s*(?:翻译成|翻译为|译成|译为|译|翻成|翻为|翻|转成|转为|转|到|->|→|=>|-)\\s*(${PAIR_LANG})\\s*[:：,，]\\s*([\\s\\S]+)$`,
  'i',
);
const INLINE_PAIR_TRANSLATE_EN = new RegExp(
  `^(?:translate\\s+)?(?:from\\s+)?(${LANG})\\s+(?:to|->|→|=>)\\s+(${LANG})\\s*[:：,]\\s*([\\s\\S]+)$`,
  'i',
);

// Bidirectional auto-translation (e.g. /中英互译 /自动互译 /自动 /zh<->en).
const AUTO_PAIR_EXPLICIT = new RegExp(
  `^${SWITCH_PREFIX}\\s*(${PAIR_LANG})\\s*(?:和|与|、|/|⇄|↔|<->|<=>)?\\s*(${PAIR_LANG})\\s*(?:自动|智能|双向)?(?:互译|对译|互翻)${SWITCH_SUFFIX}$`,
  'i',
);
const AUTO_PAIR_ARROW = new RegExp(
  `^${SWITCH_PREFIX}\\s*(${PAIR_LANG})\\s*(?:⇄|↔|<->|<=>)\\s*(${PAIR_LANG})\\s*${SWITCH_SUFFIX}$`,
  'i',
);
const AUTO_PAIR_GENERIC = new RegExp(
  `^${SWITCH_PREFIX}\\s*(?:(?:自动|智能|双向)(?:互译|翻译|对译|切换|模式)?|互译(?:模式)?|中英文互译|auto)\\s*${SWITCH_SUFFIX}$`,
  'i',
);

// Swap/reverse direction (e.g. /反过来 /对调 /切换方向 /swap).
const SWAP_DIRECTION =
  /^(?:(?:请|帮我|麻烦|现在)?(?:把语言|把方向|语言|方向)?(?:对调|互换|交换|调换|反转|颠倒)|(?:请|帮我|麻烦|现在)?(?:反过来|反向(?:翻译)?|切换方向|换个方向|换方向|调换方向|互换语言|对调语言)|(?:swap|flip|reverse)(?:\s+(?:languages?|direction))?)\s*(?:一下|吧|了)?\s*[。.!！?？]?$/i;

// Explicit source -> target direction switching (e.g. /汉译英 /英译汉 /zh-en /把中文翻译成英文).
const PAIR_DIRECTION_ZH = new RegExp(
  `^${SWITCH_PREFIX}\\s*(?:从|把|将)?\\s*(${PAIR_LANG})\\s*(?:翻译成|翻译为|译成|译为|译|翻成|翻为|翻|转成|转为|转|到|->|→|=>|-)\\s*(${PAIR_LANG})\\s*${SWITCH_SUFFIX}$`,
  'i',
);
const PAIR_DIRECTION_EN = new RegExp(
  `^(?:(?:please\\s+)?(?:switch(?:\\s+to)?|change(?:\\s+to)?|set(?:\\s+to)?|use|translate)?\\s*)?(?:from\\s+)?(${LANG})\\s+(?:to|->|→|=>)\\s+(${LANG})(?:\\s+(?:mode|translation))?\\s*[.!?]?$`,
  'i',
);

const PERSIST_HINT = /(默认|以後|以后|今后|之後|之后|下次|每次都|always|default|from now on)/i;
const PERSIST_TARGET = new RegExp(
  `(?:默认(?:目标)?语言\\s*(?:设置?为|设为|改成|改为|换成)\\s*(${LANG})|(?:以后|今后|之后|下次|每次都)?\\s*(?:都)?\\s*(?:默认)?\\s*(?:翻译成|译成|翻译为|译为|改成|换成|输出|用)\\s*(${LANG}))`,
  'i',
);
const PERSIST_TARGET_EN = new RegExp(
  `(?:default(?:\\s+target)?\\s+language\\s+(?:to|as)|(?:always|by default)\\s+translate\\s+(?:in)?to)\\s+(${LANG})`,
  'i',
);

const SESSION_TARGET = new RegExp(
  `^(?:(?:请|帮我|给我|麻烦|现在|接下来|下面|先)?(?:我想|我要|能不能|可以)?(?:帮我|给我|请)?(?:把|将)?(?:它|这段|这句话|文本|内容)?\\s*(?:切换成|切换为|切换到|切到|切回|翻译成|译成|翻成|翻译为|译为|改成|改为|改回|换成|换回|转成|转为|用|输出)\\s*(${LANG})(?:版本|版|的)?|(?:请|帮我|给我|麻烦|现在)?(?:我想|我要)\\s*(${LANG}))\\s*(?:吧|一下|了|吗)?\\s*[。.!！?？]?\\s*$`,
  'i',
);
const SESSION_TARGET_EN = new RegExp(
  `^(?:translate\\s+(?:it\\s+|this\\s+)?(?:in)?to|switch\\s+to|change\\s+to|use|in)\\s+(${LANG})\\s*[.!?]?$`,
  'i',
);

const SOURCE_ONLY = new RegExp(`^(?:从|由)\\s*(${LANG})\\s*(?:翻译|译|翻)?\\s*[。.!！]?$`, 'i');
const SOURCE_SET = new RegExp(
  `(?:源语言|原文语言|源文本语言|原文)\\s*(?:是|为|设为|设置成|设置为|改成|改为|换成)?\\s*(${LANG}|自动|auto)`,
  'i',
);
const SOURCE_SET_EN = new RegExp(`source\\s+language\\s*(?:is|to|as)?\\s*(${LANG}|auto)`, 'i');

const RETRANSLATE = /^(?:重新翻译|重译|再翻译一遍|再译一次|重新译一遍|重新翻一下|再翻一次|重新翻译一遍)(?:一下)?[。.!！]?$/;
const RETRANSLATE_LANG = new RegExp(
  `^(?:重新(?:翻译|译|翻)|重译|再(?:翻译|译|翻)一遍)(?:成|为|到)?\\s*(${LANG})\\s*[。.!！]?$`,
  'i',
);

const PRESERVE =
  /(保留|不要翻译|别翻译|不翻译|不用翻译|原样|保持不变|不要改|别改|keep|preserve|do not translate|don't translate|leave .* unchanged)/i;
const REVISE =
  /(润色|润饰|优化|改进|修改|调整|改写|换一种说法|换个说法|polish|refine|rewrite|rephrase|improve)/i;

interface StyleRule {
  pattern: RegExp;
  patch: Partial<Style>;
  label: string;
}

const STYLE_RULES: StyleRule[] = [
  { pattern: /(正式|庄重|书面|礼貌|客气|恭敬|formal|polite)/i, patch: { register: 'formal' as Register }, label: '正式' },
  { pattern: /(口语|随意|轻松|通俗|日常|活泼|casual|informal|colloquial)/i, patch: { register: 'casual' as Register }, label: '口语化' },
  { pattern: /(直译|逐字|字面|literal)/i, patch: { literalness: 'literal' as Literalness }, label: '偏直译' },
  { pattern: /(意译|地道|自然|流畅|idiomatic|natural|fluent)/i, patch: { literalness: 'free' as Literalness }, label: '偏意译' },
  { pattern: /(简洁|简短|精简|concise|shorter)/i, patch: { extra: ['译文尽量简洁'] }, label: '简洁' },
  { pattern: /(详细|详尽|展开|detailed)/i, patch: { extra: ['译文可适度展开，保持信息完整'] }, label: '详尽' },
];

const INSTRUCTION_SHAPE = /(再|更|请|一点|一些|些|点|吧|改成|变得|调整|稍微|略微|make it|more|less)/i;

function resolve(token: string): Language | null {
  return findLanguage(token);
}

function resolvePair(token: string): Language | null {
  return findPairLanguage(token);
}

function isShort(text: string, limit = SHORT_LIMIT): boolean {
  return text.length <= limit;
}

/**
 * Parses a command payload (with leading "/" already stripped) into a structured intent.
 * Returns null if the slash payload does not match any known control or inline-translation directive.
 */
export function parseSlashIntent(rawBody: string): Intent | null {
  const text = rawBody.trim();
  if (!text) return null;

  // 1. Inline one-shot translation with explicit payload after colon/comma (e.g. /汉译英：你好).
  const inlinePair = INLINE_PAIR_TRANSLATE.exec(text) ?? INLINE_PAIR_TRANSLATE_EN.exec(text);
  if (inlinePair && inlinePair[1] && inlinePair[2] && inlinePair[3]) {
    const source = resolvePair(inlinePair[1]);
    const target = resolvePair(inlinePair[2]);
    if (source && target && source.code !== target.code) {
      return {
        kind: 'translate',
        text: inlinePair[3].trim(),
        sourceLanguage: source.code,
        targetLanguage: target.code,
      };
    }
  }

  const inline = INLINE_TRANSLATE.exec(text) ?? INLINE_TRANSLATE_EN.exec(text);
  if (inline && inline[1] && inline[2]) {
    const lang = resolve(inline[1]);
    if (lang) return { kind: 'translate', text: inline[2].trim(), targetLanguage: lang.code };
  }

  // 2. Direct single-language shorthand after "/" (e.g. /en, /zh, /中文, /英文, /日语).
  const directLang = resolve(text);
  if (directLang) {
    return { kind: 'set_target', language: directLang, persist: false };
  }

  // 3. Bidirectional auto-translation switching (e.g. /中英互译 /自动互译 /自动 /zh<->en).
  if (isShort(text, 36)) {
    const autoPairMatch = AUTO_PAIR_EXPLICIT.exec(text) ?? AUTO_PAIR_ARROW.exec(text);
    if (autoPairMatch && autoPairMatch[1] && autoPairMatch[2]) {
      const first = resolvePair(autoPairMatch[1]);
      const second = resolvePair(autoPairMatch[2]);
      if (first && second && first.code !== second.code) {
        return { kind: 'set_auto_pair', pair: [first, second] };
      }
    }
    if (AUTO_PAIR_GENERIC.test(text)) {
      const zh = resolve('zh');
      const en = resolve('en');
      if (zh && en) return { kind: 'set_auto_pair', pair: [zh, en] };
    }
  }

  // 4. Swap/reverse current translation direction.
  if (isShort(text, 24) && SWAP_DIRECTION.test(text)) {
    return { kind: 'swap_languages' };
  }

  // 5. Explicit source -> target direction switching (e.g. /汉译英 /英译汉 /zh-en /Chinese to English).
  if (isShort(text, 40)) {
    const pairMatch = PAIR_DIRECTION_ZH.exec(text) ?? PAIR_DIRECTION_EN.exec(text);
    if (pairMatch && pairMatch[1] && pairMatch[2]) {
      const source = resolvePair(pairMatch[1]);
      const target = resolvePair(pairMatch[2]);
      if (source && target && source.code !== target.code) {
        return { kind: 'set_target', language: target, persist: false, source };
      }
    }
  }

  // 6. Default/persistent target phrasing.
  if (isShort(text, 40) && PERSIST_HINT.test(text)) {
    const persist = PERSIST_TARGET.exec(text) ?? PERSIST_TARGET_EN.exec(text);
    const token = persist?.[1] ?? persist?.[2];
    if (token) {
      const lang = resolve(token);
      if (lang) return { kind: 'set_target', language: lang, persist: true };
    }
  }

  // 7. Retranslate commands.
  const retranslateLang = RETRANSLATE_LANG.exec(text);
  if (retranslateLang && retranslateLang[1]) {
    const lang = resolve(retranslateLang[1]);
    if (lang) return { kind: 'retranslate', targetLanguage: lang.code };
  }
  if (RETRANSLATE.test(text)) return { kind: 'retranslate' };

  // 8. Single-target language switch (e.g. /翻译成日语 /切到英文 /切回中文).
  if (isShort(text, 36)) {
    const sessionTarget = SESSION_TARGET.exec(text) ?? SESSION_TARGET_EN.exec(text);
    const token = sessionTarget?.[1] ?? sessionTarget?.[2];
    if (token) {
      const lang = resolve(token);
      if (lang) return { kind: 'set_target', language: lang, persist: false };
    }
  }

  // 9. Source language specification.
  if (/(源语言|原文语言|原文|source language)/i.test(text) && isShort(text, 40)) {
    const sourceMatch = SOURCE_SET.exec(text) ?? SOURCE_SET_EN.exec(text);
    if (sourceMatch && sourceMatch[1]) {
      const token = sourceMatch[1];
      if (/^(自动|auto)$/i.test(token)) return { kind: 'set_source', language: null };
      const lang = resolve(token);
      if (lang) return { kind: 'set_source', language: lang };
    }
  }

  const sourceOnly = SOURCE_ONLY.exec(text);
  if (sourceOnly && sourceOnly[1]) {
    const lang = resolve(sourceOnly[1]);
    if (lang) return { kind: 'set_source', language: lang };
  }

  // 10. Preserve rules & style/revise intents.
  if (isShort(text, 60) && PRESERVE.test(text)) {
    return { kind: 'add_preserve', rule: text.replace(/^(?:请|帮我|麻烦)\s*/, '') };
  }

  if (isShort(text, 24)) {
    for (const rule of STYLE_RULES) {
      if (rule.pattern.test(text) && (INSTRUCTION_SHAPE.test(text) || text.length <= 8)) {
        return { kind: 'set_style', patch: rule.patch, label: rule.label };
      }
    }
    if (REVISE.test(text)) return { kind: 'revise', instruction: text };
  }

  return null;
}

/**
 * Routes any user input:
 * - Only "/" prefixed inputs are interpreted as control/directive intents.
 * - All non-slash inputs are ALWAYS treated as literal source text to translate (zero collision).
 */
export function routeIntent(input: string): Intent {
  const text = input.trim();
  if (!text) return { kind: 'translate', text: '' };
  if (!text.startsWith('/')) return { kind: 'translate', text };
  return parseSlashIntent(text.slice(1)) ?? { kind: 'translate', text };
}

export function mergeStyle(current: Style, patch: Partial<Style>): Style {
  const extra = patch.extra ? [...new Set([...current.extra, ...patch.extra])].slice(-8) : current.extra;
  return {
    register: patch.register ?? current.register,
    literalness: patch.literalness ?? current.literalness,
    extra,
  };
}
