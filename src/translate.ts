import { FyError } from './errors.js';
import type { ChatClient, ChatResult } from './nvidia.js';
import type { Preferences } from './config.js';
import { buildRevisionMessages, buildReviewMessages, buildTranslationMessages, maxTokensFor } from './prompts.js';

export interface CleanResult {
  text: string;
  warnings: string[];
}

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

export class TranslationService {
  private readonly client: ChatClient;

  constructor(client: ChatClient) {
    this.client = client;
  }

  async translate(text: string, prefs: Preferences, signal?: AbortSignal): Promise<TranslationOutcome> {
    const result = await this.client.chat(
      {
        model: prefs.model as string,
        messages: buildTranslationMessages(prefs, text),
        temperature: 0.2,
        top_p: 0.7,
        max_tokens: maxTokensFor(text),
        targetLanguage: prefs.targetLanguage,
        tone: projectTone(prefs),
      },
      signal,
    );
    return toOutcome(result, text);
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
  ): Promise<TranslationOutcome> {
    const result = await this.client.chat(
      {
        model: prefs.model as string,
        messages: buildRevisionMessages(prefs, previous, instruction),
        temperature: 0.3,
        top_p: 0.8,
        max_tokens: maxTokensFor(previous.source + instruction),
        targetLanguage: prefs.targetLanguage,
        tone: projectTone(prefs),
      },
      signal,
    );
    return toOutcome(result, previous.source);
  }
}