import { extractFileReferences, stripFileReferences, type FileReference } from './fileRef.js';
import { mergeStyle, type Intent } from './intent.js';
import { describeStyle, type Preferences } from './config.js';
import {
  formatDirectionBadge,
  formatDirectionDescription,
  languageLabel,
  resolveAutoPairDirection,
} from './languages.js';
import { Session, type Turn } from './session.js';
import type { TranslationOutcome, TranslationService } from './translate.js';
import { dim, emitTranslation, info, startSpinner, success, translationSection, warn, type IO } from './ui.js';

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
      message: `当前已是${desc}，输入中文或英文会自动互译；如需锁定单向，请输入 /汉译英 或 /英译汉。`,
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

function recordTurn(
  ctx: TurnContext,
  source: string,
  outcome: TranslationOutcome,
  sourceLanguage: string,
  targetLanguage: string,
  options: { showSource?: boolean } = {},
): void {
  const turn: Turn = { source, translation: outcome.text, targetLanguage, at: Date.now() };
  ctx.session.record(turn);
  translationSection(ctx.io, {
    directionLabel: formatDirectionBadge(sourceLanguage, targetLanguage, null),
    sourcePreview: options.showSource ? source : undefined,
  });
  emitTranslation(ctx.io, outcome.text);
  for (const warning of outcome.warnings) warn(ctx.io, warning);
}

async function translateAndRecord(
  ctx: TurnContext,
  source: string,
  prefs: Preferences,
  signal?: AbortSignal,
  options: { showSource?: boolean } = {},
): Promise<void> {
  const directionLabel = formatDirectionBadge(prefs.sourceLanguage, prefs.targetLanguage, null);
  const canStream = ctx.io.isTTY && typeof ctx.service.supportsStreaming === 'function' && ctx.service.supportsStreaming();
  const spinner = startSpinner(ctx.io, '正在翻译…');
  let headerPrinted = false;
  let streamedOutput = false;
  let wroteRetryNewline = false;

  const recentTurns =
    prefs.contextWindow !== false && ctx.session.turns.length > 0 && !options.showSource
      ? ctx.session.turns.slice(-2).map((turn) => ({ source: turn.source, translation: turn.translation }))
      : undefined;

  try {
    const outcome = await ctx.service.translate(
      source,
      prefs,
      signal,
      canStream
        ? {
            recentTurns,
            onToken: (delta) => {
              if (!headerPrinted) {
                spinner.stop();
                translationSection(ctx.io, {
                  directionLabel,
                  sourcePreview: options.showSource ? source : undefined,
                });
                headerPrinted = true;
              }
              streamedOutput = true;
              ctx.io.stdout.write(delta);
            },
            onRetryNotice: (reason) => {
              if (streamedOutput && !wroteRetryNewline) {
                ctx.io.stdout.write('\n');
                wroteRetryNewline = true;
              }
              spinner.stop();
              dim(ctx.io, `↺ 检测到未完整转换（${reason}），正在自动纠偏重译…`);
            },
          }
        : { recentTurns },
    );
    spinner.stop();

    if (streamedOutput) {
      if (outcome.corrected) {
        translationSection(ctx.io, { directionLabel: `${directionLabel} · 已纠偏` });
        emitTranslation(ctx.io, outcome.text);
      } else {
        ctx.io.stdout.write('\n');
      }
      ctx.session.record({ source, translation: outcome.text, targetLanguage: prefs.targetLanguage, at: Date.now() });
      for (const warning of outcome.warnings) warn(ctx.io, warning);
      return;
    }

    recordTurn(ctx, source, outcome, prefs.sourceLanguage, prefs.targetLanguage, options);
  } finally {
    spinner.stop();
  }
}

async function retranslateLast(ctx: TurnContext, signal?: AbortSignal): Promise<void> {
  const last = ctx.session.last;
  if (!last) return;
  const effective = resolveEffectivePrefs(last.source, ctx.session.prefs);
  await translateAndRecord(ctx, last.source, effective, signal, { showSource: true });
}

/**
 * Executes an already-parsed slash directive inside an active REPL session.
 * Direction switches update session state immediately without firing redundant API calls.
 */
export async function executeSlashIntent(
  intent: Intent,
  ctx: TurnContext,
  signal?: AbortSignal,
): Promise<void> {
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
      success(
        ctx.io,
        `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`,
      );
      return;
    }

    case 'swap_languages': {
      const result = swapSessionDirection(prefs);
      if (result.swapped) success(ctx.io, result.message);
      else info(ctx.io, result.message);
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
        success(ctx.io, `已将当前会话目标语言设为${intent.language.label}（全新启动模式，仅本次会话生效）`);
        return;
      }
      success(
        ctx.io,
        `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`,
      );
      if (ctx.session.last) dim(ctx.io, '直接输入新文本即可翻译；如需按新方向重译上一段，请输入 /重译。');
      return;
    }

    case 'set_source': {
      prefs.autoPair = null;
      prefs.sourceLanguage = intent.language ? intent.language.code : 'auto';
      if (prefs.sourceLanguage !== 'auto' && prefs.sourceLanguage === prefs.targetLanguage) {
        prefs.targetLanguage = prefs.sourceLanguage === 'zh' ? 'en' : 'zh';
      }
      success(
        ctx.io,
        `源语言：${languageLabel(prefs.sourceLanguage)}（当前方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}）`,
      );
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
      success(ctx.io, `已添加保留规则：${intent.rule}`);
      dim(ctx.io, '输入 /重译 可让规则作用于上一段原文。');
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
      await translateAndRecord(ctx, last.source, effective, signal, { showSource: true });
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
      const directionLabel = formatDirectionBadge(effective.sourceLanguage, effective.targetLanguage, null);
      const canStream =
        ctx.io.isTTY && typeof ctx.service.supportsStreaming === 'function' && ctx.service.supportsStreaming();
      const spinner = startSpinner(ctx.io, '正在润色译文…');
      let headerPrinted = false;
      let streamedOutput = false;
      try {
        const outcome = await ctx.service.revise(
          { source: last.source, translation: last.translation },
          intent.instruction,
          effective,
          signal,
          canStream
            ? {
                onToken: (delta) => {
                  if (!headerPrinted) {
                    spinner.stop();
                    translationSection(ctx.io, { directionLabel, sourcePreview: last.source });
                    headerPrinted = true;
                  }
                  streamedOutput = true;
                  ctx.io.stdout.write(delta);
                },
              }
            : undefined,
        );
        spinner.stop();
        if (streamedOutput) {
          ctx.io.stdout.write('\n');
          ctx.session.record({
            source: last.source,
            translation: outcome.text,
            targetLanguage: effective.targetLanguage,
            at: Date.now(),
          });
          for (const warning of outcome.warnings) warn(ctx.io, warning);
          return;
        }
        recordTurn(ctx, last.source, outcome, effective.sourceLanguage, effective.targetLanguage, { showSource: true });
      } finally {
        spinner.stop();
      }
      return;
    }
  }
}

/**
 * Handles ordinary (non-slash) user input in REPL:
 * - @file references trigger file translation.
 * - Everything else is translated verbatim with zero heuristic hijacking.
 */
export async function handleNaturalLanguage(line: string, ctx: TurnContext, signal?: AbortSignal): Promise<void> {
  const trimmed = line.trim();
  const fileRefs = extractFileReferences(trimmed);
  if (fileRefs.length > 0) {
    const rest = stripFileReferences(trimmed);
    if (!rest || rest.startsWith('/')) {
      if (!ctx.translateFile) {
        throw new Error('当前会话未启用文件翻译');
      }
      await ctx.translateFile(fileRefs, rest, signal);
      return;
    }
  }

  const text = trimmed;
  if (!text) {
    info(ctx.io, '请输入要翻译的文本，或输入 /help 查看用法。');
    return;
  }

  const effective = resolveEffectivePrefs(text, ctx.session.prefs);
  await translateAndRecord(ctx, text, effective, signal);
}
