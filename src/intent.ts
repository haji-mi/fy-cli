import { findLanguage, languageAlternation, type Language } from './languages.js';
import type { Literalness, Register, Style } from './config.js';

export type Intent =
  | { kind: 'translate'; text: string; targetLanguage?: string; sourceLanguage?: string }
  | { kind: 'revise'; instruction: string }
  | { kind: 'retranslate'; targetLanguage?: string }
  | { kind: 'set_target'; language: Language; persist: boolean; source?: Language }
  | { kind: 'set_source'; language: Language | null }
  | { kind: 'set_style'; patch: Partial<Style>; label: string }
  | { kind: 'add_preserve'; rule: string };

const LANG = languageAlternation();
const SHORT_LIMIT = 28;

const INLINE_TRANSLATE = new RegExp(
  `^(?:请|帮我|麻烦)?(?:把|将)?(?:这段|下面|以下)?(?:话|文本|内容)?(?:翻译成|译成|翻成|翻译为|译为|用|改成|换成)\\s*(${LANG})\\s*[:：,，]\\s*([\\s\\S]+)$`,
  'i',
);
const INLINE_TRANSLATE_EN = new RegExp(`^translate\\s+(?:this\\s+|the\\s+following\\s+)?(?:in)?to\\s+(${LANG})\\s*[:：,]\\s*([\\s\\S]+)$`, 'i');

const PERSIST_HINT = /(默认|以後|以后|今后|之後|之后|下次|每次都|always|default|from now on)/i;
const PERSIST_TARGET = new RegExp(
  `(?:默认(?:目标)?语言\\s*(?:设置?为|设为|改成|改为|换成)\\s*(${LANG})|(?:以后|今后|之后|下次|每次都)?\\s*(?:都)?\\s*(?:默认)?\\s*(?:翻译成|译成|翻译为|译为|改成|换成|输出|用)\\s*(${LANG}))`,
  'i',
);
const PERSIST_TARGET_EN = new RegExp(`(?:default(?:\\s+target)?\\s+language\\s+(?:to|as)|(?:always|by default)\\s+translate\\s+(?:in)?to)\\s+(${LANG})`, 'i');

const SESSION_TARGET = new RegExp(
  `^(?:请|帮我|麻烦)?(?:把|将)?(?:它|这段|这句话|文本|内容)?\\s*(?:翻译成|译成|翻成|翻译为|译为|改成|换成|用|输出)\\s*(${LANG})(?:版本|版|的)?\\s*[。.!！]?\\s*$`,
  'i',
);
const SESSION_TARGET_EN = new RegExp(`^(?:translate\\s+(?:it\\s+|this\\s+)?(?:in)?to|switch\\s+to|use|in)\\s+(${LANG})\\s*[.!]?$`, 'i');

const FROM_TO = new RegExp(`^从\\s*(${LANG})\\s*(?:翻译成|译成|翻成|翻译为|译为)\\s*(${LANG})\\s*[。.!！]?$`, 'i');
const SOURCE_ONLY = new RegExp(`^(?:从|由)\\s*(${LANG})\\s*(?:翻译|译|翻)?\\s*[。.!！]?$`, 'i');
const SOURCE_SET = new RegExp(`(?:源语言|原文语言|源文本语言|原文)\\s*(?:是|为|设为|设置成|设置为|改成|改为|换成)?\\s*(${LANG}|自动|auto)`, 'i');
const SOURCE_SET_EN = new RegExp(`source\\s+language\\s*(?:is|to|as)?\\s*(${LANG}|auto)`, 'i');

const RETRANSLATE = /^(?:重新翻译|重译|再翻译一遍|再译一次|重新译一遍|重新翻一下|再翻一次|重新翻译一遍)(?:一下)?[。.!！]?$/;
const RETRANSLATE_LANG = new RegExp(`^(?:重新(?:翻译|译|翻)|再(?:翻译|译|翻)一遍)(?:成|为|到)?\\s*(${LANG})\\s*[。.!！]?$`, 'i');

const PRESERVE = /(保留|不要翻译|别翻译|不翻译|不用翻译|原样|保持不变|不要改|别改|keep|preserve|do not translate|don't translate|leave .* unchanged)/i;
const REVISE = /(润色|润饰|优化|改进|修改|调整|改写|换一种说法|换个说法|polish|refine|rewrite|rephrase|improve)/i;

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
  { pattern: /(简洁|简短|精简|简短|concise|shorter)/i, patch: { extra: ['译文尽量简洁'] }, label: '简洁' },
  { pattern: /(详细|详尽|展开|detailed)/i, patch: { extra: ['译文可适度展开，保持信息完整'] }, label: '详尽' },
];

const INSTRUCTION_SHAPE = /(再|更|请|一点|一些|些|点|吧|改成|变得|调整|稍微|略微|一点|make it|more|less)/i;

function resolve(token: string): Language | null {
  return findLanguage(token);
}

function isShort(text: string, limit = SHORT_LIMIT): boolean {
  return text.length <= limit;
}

export function routeIntent(input: string): Intent {
  const text = input.trim();
  if (!text) return { kind: 'translate', text: '' };

  const inline = INLINE_TRANSLATE.exec(text) ?? INLINE_TRANSLATE_EN.exec(text);
  if (inline && inline[1] && inline[2]) {
    const lang = resolve(inline[1]);
    if (lang) return { kind: 'translate', text: inline[2].trim(), targetLanguage: lang.code };
  }

  const fromTo = FROM_TO.exec(text);
  if (fromTo && fromTo[1] && fromTo[2]) {
    const source = resolve(fromTo[1]);
    const target = resolve(fromTo[2]);
    if (source && target) return { kind: 'set_target', language: target, persist: false, source };
  }

  if (isShort(text, 40) && PERSIST_HINT.test(text)) {
    const persist = PERSIST_TARGET.exec(text) ?? PERSIST_TARGET_EN.exec(text);
    const token = persist?.[1] ?? persist?.[2];
    if (token) {
      const lang = resolve(token);
      if (lang) return { kind: 'set_target', language: lang, persist: true };
    }
  }

  const retranslateLang = RETRANSLATE_LANG.exec(text);
  if (retranslateLang && retranslateLang[1]) {
    const lang = resolve(retranslateLang[1]);
    if (lang) return { kind: 'retranslate', targetLanguage: lang.code };
  }
  if (RETRANSLATE.test(text)) return { kind: 'retranslate' };

  const sessionTarget = SESSION_TARGET.exec(text) ?? SESSION_TARGET_EN.exec(text);
  if (sessionTarget && sessionTarget[1]) {
    const lang = resolve(sessionTarget[1]);
    if (lang) return { kind: 'set_target', language: lang, persist: false };
  }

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

  return { kind: 'translate', text };
}

export function mergeStyle(current: Style, patch: Partial<Style>): Style {
  const extra = patch.extra ? [...new Set([...current.extra, ...patch.extra])].slice(-8) : current.extra;
  return {
    register: patch.register ?? current.register,
    literalness: patch.literalness ?? current.literalness,
    extra,
  };
}