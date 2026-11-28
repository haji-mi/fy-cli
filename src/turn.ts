import { extractFileReferences, stripFileReferences, type FileReference } from './fileRef.js';
import { mergeStyle, routeIntent } from './intent.js';
import { describeStyle, type Preferences } from './config.js';
import {
  formatDirectionDescription,
  languageLabel,
  resolveAutoPairDirection,
  scriptOf,
} from './languages.js';
import { Session, type Turn } from './session.js';
import type { TranslationOutcome, TranslationService } from './translate.js';
import { dim, emitTranslation, info, warn, type IO } from './ui.js';

export interface TurnContext {
  io: IO;
  session: Session;
  service: TranslationService;
  savePrefs: (prefs: Preferences) => Promise<void>;
  translateFile?: (refs: FileReference[], instruction: string, signal?: AbortSignal) => Promise<void>;
}

export function resolveEffectivePrefs(
  text: string,
  prefs: Preferences,
  override?: { sourceLanguage?: string; targetLanguage?: string },
): Preferences {
  if (override?.targetLanguage) {
    return {
      ...prefs,
      autoPair: null,
      targetLanguage: override.targetLanguage,
      sourceLanguage: override.sourceLanguage ?? prefs.sourceLanguage,
    };
  }
  if (prefs.autoPair) {
    const detected = resolveAutoPairDirection(text, prefs.autoPair);
    return {
      ...prefs,
      autoPair: null,
      sourceLanguage: detected.sourceLanguage,
      targetLanguage: detected.targetLanguage,
    };
  }
  return prefs;
}

export function swapSessionDirection(prefs: Preferences): { swapped: boolean; message: string } {
  if (prefs.autoPair) {
    const desc = formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair);
    return {
      swapped: false,
      message: `当前已是${desc}，输入中文或英文会自动互译；如需锁定单向，请直接说「汉译英」或「英译汉」。`,
    };
  }
  if (prefs.sourceLanguage !== 'auto' && prefs.sourceLanguage !== prefs.targetLanguage) {
    const prevSource = prefs.sourceLanguage;
    prefs.sourceLanguage = prefs.targetLanguage;
    prefs.targetLanguage = prevSource;
  } else if (prefs.targetLanguage === 'zh') {
    prefs.sourceLanguage = 'zh';
    prefs.targetLanguage = 'en';
  } else if (prefs.targetLanguage === 'en') {
    prefs.sourceLanguage = 'en';
    prefs.targetLanguage = 'zh';
  } else {
    prefs.sourceLanguage = prefs.targetLanguage;
    prefs.targetLanguage = 'zh';
  }
  return {
    swapped: true,
    message: `已对调翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`,
  };
}

function shouldAutoRetranslate(last: Turn, nextSource: string, nextTarget: string): boolean {
  if (last.targetLanguage === nextTarget) return false;
  if (nextSource === 'auto') return true;
  const sourceScript = scriptOf(nextSource);
  const targetScript = scriptOf(nextTarget);
  if (!sourceScript || !targetScript || sourceScript === targetScript) return true;
  const detected = resolveAutoPairDirection(last.source, [nextSource, nextTarget]);
  return detected.sourceLanguage === nextSource;
}

function recordTurn(ctx: TurnContext, source: string, outcome: TranslationOutcome, targetLanguage: string): void {
  const turn: Turn = { source, translation: outcome.text, targetLanguage, at: Date.now() };
  ctx.session.record(turn);
  emitTranslation(ctx.io, outcome.text);
  for (const warning of outcome.warnings) warn(ctx.io, warning);
}

async function translateAndRecord(
  ctx: TurnContext,
  source: string,
  prefs: Preferences,
  signal?: AbortSignal,
): Promise<void> {
  const outcome = await ctx.service.translate(source, prefs, signal);
  recordTurn(ctx, source, outcome, prefs.targetLanguage);
}

async function retranslateLast(ctx: TurnContext, signal?: AbortSignal): Promise<void> {
  const last = ctx.session.last;
  if (!last) return;
  const effective = resolveEffectivePrefs(last.source, ctx.session.prefs);
  await translateAndRecord(ctx, last.source, effective, signal);
}

export async function handleNaturalLanguage(line: string, ctx: TurnContext, signal?: AbortSignal): Promise<void> {
  const fileRefs = extractFileReferences(line);
  if (fileRefs.length > 0) {
    if (!ctx.translateFile) {
      throw new Error('当前会话未启用文件翻译');
    }
    await ctx.translateFile(fileRefs, stripFileReferences(line), signal);
    return;
  }

  const intent = routeIntent(line);
  const prefs = ctx.session.prefs;

  switch (intent.kind) {
    case 'translate': {
      if (!intent.text.trim()) {
        info(ctx.io, '请输入要翻译的文本，或输入 /help 查看用法。');
        return;
      }
      const effective = resolveEffectivePrefs(intent.text, prefs, {
        targetLanguage: intent.targetLanguage,
        sourceLanguage: intent.sourceLanguage,
      });
      await translateAndRecord(ctx, intent.text, effective, signal);
      return;
    }

    case 'set_auto_pair': {
      prefs.autoPair = [intent.pair[0].code, intent.pair[1].code];
      prefs.sourceLanguage = 'auto';
      prefs.targetLanguage = intent.pair[0].code;
      info(
        ctx.io,
        `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`,
      );
      return;
    }

    case 'swap_languages': {
      const result = swapSessionDirection(prefs);
      info(ctx.io, result.message);
      if (result.swapped && ctx.session.last && shouldAutoRetranslate(ctx.session.last, prefs.sourceLanguage, prefs.targetLanguage)) {
        await retranslateLast(ctx, signal);
      }
      return;
    }

    case 'set_target': {
      prefs.autoPair = null;
      prefs.targetLanguage = intent.language.code;
      if (intent.source) {
        prefs.sourceLanguage = intent.source.code;
      } else if (prefs.sourceLanguage === intent.language.code) {
        prefs.sourceLanguage = 'auto';
      }
      if (intent.persist) {
        await ctx.savePrefs(prefs);
        info(ctx.io, `已将当前会话默认目标语言设为${intent.language.label}（全新启动模式，仅本次会话生效）`);
        return;
      }
      if (intent.source) {
        info(
          ctx.io,
          `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`,
        );
      } else {
        info(ctx.io, `本次会话目标语言：${intent.language.label}`);
      }
      if (ctx.session.last && shouldAutoRetranslate(ctx.session.last, prefs.sourceLanguage, prefs.targetLanguage)) {
        await retranslateLast(ctx, signal);
      }
      return;
    }

    case 'set_source': {
      prefs.autoPair = null;
      prefs.sourceLanguage = intent.language ? intent.language.code : 'auto';
      if (prefs.sourceLanguage !== 'auto' && prefs.sourceLanguage === prefs.targetLanguage) {
        prefs.targetLanguage = prefs.sourceLanguage === 'zh' ? 'en' : 'zh';
      }
      info(ctx.io, `源语言：${languageLabel(prefs.sourceLanguage)}（当前方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}）`);
      if (ctx.session.last && shouldAutoRetranslate(ctx.session.last, prefs.sourceLanguage, prefs.targetLanguage)) {
        await retranslateLast(ctx, signal);
      }
      return;
    }

    case 'set_style': {
      prefs.style = mergeStyle(prefs.style, intent.patch);
      info(ctx.io, `文体已调整为${intent.label}（${describeStyle(prefs.style)}）`);
      await retranslateLast(ctx, signal);
      return;
    }

    case 'add_preserve': {
      if (!prefs.preserve.includes(intent.rule)) {
        prefs.preserve = [...prefs.preserve, intent.rule].slice(-12);
      }
      info(ctx.io, `已添加保留规则：${intent.rule}`);
      dim(ctx.io, '输入“重新翻译”可让规则作用于上一段原文。');
      return;
    }

    case 'retranslate': {
      const last = ctx.session.last;
      if (!last) {
        warn(ctx.io, '当前会话还没有可重新翻译的原文。');
        return;
      }
      const effective = resolveEffectivePrefs(
        last.source,
        prefs,
        intent.targetLanguage ? { targetLanguage: intent.targetLanguage } : undefined,
      );
      await translateAndRecord(ctx, last.source, effective, signal);
      return;
    }

    case 'revise': {
      const last = ctx.session.last;
      if (!last) {
        warn(ctx.io, '当前会话还没有可修改的译文，请先输入要翻译的文本。');
        return;
      }
      const effective = resolveEffectivePrefs(last.source, prefs, {
        targetLanguage: last.targetLanguage,
      });
      const outcome = await ctx.service.revise(
        { source: last.source, translation: last.translation },
        intent.instruction,
        effective,
        signal,
      );
      recordTurn(ctx, last.source, outcome, effective.targetLanguage);
      return;
    }
  }
}
