import { FyError } from './errors.js';
import type { ChatClient, ChatResult } from './nvidia.js';
import type { Preferences } from './config.js';
import { countScriptChars, matchesScript, scriptOf } from './languages.js';
import {
  buildCorrectionMessages,
  buildReviewMessages,
  buildRevisionMessages,
  buildTranslationMessages,
  maxTokensFor,
  type ContextTurn,
} from './prompts.js';

export interface CleanResult {
  text: string;
  warnings: string[];
}

const THINK_BLOCK = /<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>\s*/gi;
const LABEL_PREFIX =
  /^(?:(?:以下|下面|这)?(?:是)?(?:[^：:\n]{0,12})?(?:译文|翻译结果|翻译|译|translation|translated(?:\s+text)?)\s*[:：])\s*/i;
const COURTESY_PREFIX = /^(?:当然|好的|抱歉|对不起|sure|certainly|of course|here you go)[，,。.!！\s]+/i;
const FENCE = /^```[^\n]*\n([\s\S]*?)\n?```$/;
const QUOTE_PAIRS: [string, string][] = [
  ['"', '"'],
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ["'", "'"],
];

export function stripTranslationDecorations(raw: string): CleanResult {
  const warnings: string[] = [];
  let text = raw.trim();

  if (THINK_BLOCK.test(text)) {
    THINK_BLOCK.lastIndex = 0;
    text = text.replace(THINK_BLOCK, '').trim();
  }

  const fenced = FENCE.exec(text);
  if (fenced && fenced[1] !== undefined) {
    text = fenced[1].trim();
    warnings.push('已移除模型额外添加的代码块包裹');
  }

  const labeled = LABEL_PREFIX.exec(text);
  if (labeled) {
    text = text.slice(labeled[0].length).trim();
    warnings.push('已移除模型添加的说明前缀');
  }

  const courtesy = COURTESY_PREFIX.exec(text);
  if (courtesy) {
    text = text.slice(courtesy[0].length).trim();
    warnings.push('已移除模型添加的客套前缀');
  }

  for (const [open, close] of QUOTE_PAIRS) {
    if (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(open.length, -close.length).trim();
      if (inner && !inner.includes(open)) {
        text = inner;
        warnings.push('已移除模型额外添加的引号包裹');
        break;
      }
    }
  }

  return { text, warnings };
}

export function cleanTranslation(raw: string, source: string, finishReason: string | null): CleanResult {
  const cleaned = stripTranslationDecorations(raw);
  const warnings = [...cleaned.warnings];
  if (!cleaned.text) {
    throw new FyError('empty_response', '模型没有返回可用译文', {
      hint: '可用 /model 更换模型，或把原文拆短后重试。',
    });
  }
  if (finishReason === 'length') {
    warnings.push('响应可能被截断（达到长度上限），建议分段翻译');
  }
  if (cleaned.text.length > Math.max(400, source.length * 6)) {
    warnings.push('译文异常冗长，模型可能输出了额外解释');
  }
  if (COURTESY_PREFIX.test(raw.trim())) {
    warnings.push('模型可能未遵守“仅输出译文”的要求');
  }
  return { text: cleaned.text, warnings };
}

export interface TranslationOutcome {
  text: string;
  warnings: string[];
  finishReason: string | null;
  streamed?: boolean;
  corrected?: boolean;
}

export interface StreamOptions {
  onToken?: (delta: string) => void;
  onRetryNotice?: (reason: string) => void;
  recentTurns?: readonly ContextTurn[];
}

function toOutcome(result: ChatResult, source: string): TranslationOutcome {
  const cleaned = cleanTranslation(result.text, source, result.finishReason);
  return { text: cleaned.text, warnings: cleaned.warnings, finishReason: result.finishReason };
}

function projectTone(prefs: Preferences): string {
  if (prefs.style.register === 'formal') return 'formal';
  if (prefs.style.register === 'casual') return 'casual';
  if (prefs.style.literalness === 'literal') return 'literal';
  if (prefs.style.literalness === 'free') return 'free';
  return 'neutral';
}

const NON_TRANSLATABLE_ONLY =
  /^(?:https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[a-zA-Z]:\\|\/)[\S]+|\{\{[^}]+\}\}|\{[^}]+\}|FYPROTECT\w*Y|[\d\s.,:;!?+\-*/=()[\]{}<>#%$@^&_~|`'"\\]+)$/i;

function hasTranslatableLetters(text: string): boolean {
  return (
    matchesScript(text, 'cjk') ||
    matchesScript(text, 'kana') ||
    matchesScript(text, 'hangul') ||
    matchesScript(text, 'cyrillic') ||
    matchesScript(text, 'arabic') ||
    matchesScript(text, 'thai') ||
    matchesScript(text, 'devanagari') ||
    matchesScript(text, 'latin')
  );
}

/**
 * Checks whether a model output appears untranslated (verbatim echo or wrong script for targetLanguage).
 * Returns a short Chinese reason string when a correction retry should be attempted, or null if acceptable.
 */
export function detectUntranslatedReason(
  source: string,
  translated: string,
  targetLanguage: string,
): string | null {
  const src = source.trim();
  const out = translated.trim();
  if (!src || !out) return null;
  if (NON_TRANSLATABLE_ONLY.test(src) || !hasTranslatableLetters(src)) return null;

  const targetScript = scriptOf(targetLanguage);
  if (!targetScript) return null;

  const echoed = src.toLowerCase() === out.toLowerCase();

  if (targetScript === 'latin') {
    const srcHasNonLatin =
      matchesScript(src, 'cjk') ||
      matchesScript(src, 'kana') ||
      matchesScript(src, 'hangul') ||
      matchesScript(src, 'cyrillic') ||
      matchesScript(src, 'arabic') ||
      matchesScript(src, 'thai') ||
      matchesScript(src, 'devanagari');
    if (srcHasNonLatin) {
      if (echoed) return '译文原样照抄了源语言原文';
      if (!matchesScript(out, 'latin')) return '译文不包含目标语言拉丁字母';
      const outCjk = countScriptChars(out, 'cjk');
      const outLatin = countScriptChars(out, 'latin');
      if (outCjk > 0 && outCjk * 2 > outLatin) return '译文仍以中文为主，未完整翻译成目标语言';
    }
    return null;
  }

  if (targetScript === 'cjk') {
    const srcHasOther =
      matchesScript(src, 'latin') ||
      matchesScript(src, 'kana') ||
      matchesScript(src, 'hangul') ||
      matchesScript(src, 'cyrillic') ||
      matchesScript(src, 'arabic') ||
      matchesScript(src, 'thai') ||
      matchesScript(src, 'devanagari');
    if (srcHasOther) {
      if (echoed) return '译文原样照抄了源语言原文';
      if (!matchesScript(out, 'cjk')) return '译文不包含中文字符';
    }
    return null;
  }

  if (echoed && !matchesScript(src, targetScript)) {
    return '译文原样照抄了源语言原文';
  }
  if (!matchesScript(out, targetScript)) {
    return '译文未遵循目标语言文字体系';
  }
  return null;
}

export class TranslationService {
  private readonly client: ChatClient;

  constructor(client: ChatClient) {
    this.client = client;
  }

  supportsStreaming(): boolean {
    return typeof this.client.chatStream === 'function';
  }

  async translate(
    text: string,
    prefs: Preferences,
    signal?: AbortSignal,
    streamOptions?: StreamOptions,
  ): Promise<TranslationOutcome> {
    const maxTokens = maxTokensFor(text);
    const tone = projectTone(prefs);
    const request = {
      model: prefs.model as string,
      messages: buildTranslationMessages(prefs, text, streamOptions?.recentTurns),
      temperature: 0.2,
      top_p: 0.7,
      max_tokens: maxTokens,
      targetLanguage: prefs.targetLanguage,
      tone,
    };

    let streamed = false;
    let result: ChatResult;
    if (streamOptions?.onToken && this.client.chatStream) {
      const streamResult = await this.client.chatStream(request, streamOptions.onToken, signal);
      streamed = streamResult.streamed;
      result = streamResult;
    } else {
      result = await this.client.chat(request, signal);
    }

    const outcome = toOutcome(result, text);
    const issue = detectUntranslatedReason(text, outcome.text, prefs.targetLanguage);
    if (!issue) return { ...outcome, streamed };

    streamOptions?.onRetryNotice?.(issue);

    // One automatic corrective retry when the model echoed the source or answered in the wrong script.
    const retryResult = await this.client.chat(
      {
        model: prefs.model as string,
        messages: buildCorrectionMessages(prefs, text, outcome.text, issue),
        temperature: 0.35,
        top_p: 0.8,
        max_tokens: maxTokens,
        targetLanguage: prefs.targetLanguage,
        tone,
      },
      signal,
    );
    const retried = toOutcome(retryResult, text);
    const stillBad = detectUntranslatedReason(text, retried.text, prefs.targetLanguage);
    if (!stillBad) return { ...retried, streamed, corrected: true };

    return {
      ...retried,
      streamed,
      corrected: true,
      warnings: [
        ...retried.warnings,
        `译文可能未成功转换为目标语言（${stillBad}），可用 /重译 或 /model 切换模型。`,
      ],
    };
  }

  async review(
    sourceText: string,
    translatedText: string,
    prefs: Preferences,
    signal?: AbortSignal,
  ): Promise<TranslationOutcome> {
    const result = await this.client.chat(
      {
        model: prefs.model as string,
        messages: buildReviewMessages(prefs, sourceText, translatedText),
        temperature: 0.1,
        top_p: 0.7,
        max_tokens: maxTokensFor(sourceText),
        targetLanguage: prefs.targetLanguage,
        tone: projectTone(prefs),
      },
      signal,
    );
    return toOutcome(result, sourceText);
  }

  async revise(
    previous: { source: string; translation: string },
    instruction: string,
    prefs: Preferences,
    signal?: AbortSignal,
    streamOptions?: StreamOptions,
  ): Promise<TranslationOutcome> {
    const request = {
      model: prefs.model as string,
      messages: buildRevisionMessages(prefs, previous, instruction),
      temperature: 0.3,
      top_p: 0.8,
      max_tokens: maxTokensFor(previous.source + instruction),
      targetLanguage: prefs.targetLanguage,
      tone: projectTone(prefs),
    };
    let streamed = false;
    let result: ChatResult;
    if (streamOptions?.onToken && this.client.chatStream) {
      const streamResult = await this.client.chatStream(request, streamOptions.onToken, signal);
      streamed = streamResult.streamed;
      result = streamResult;
    } else {
      result = await this.client.chat(request, signal);
    }
    return { ...toOutcome(result, previous.source), streamed };
  }
}