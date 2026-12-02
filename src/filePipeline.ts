import { createHash } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { confirm } from '@inquirer/prompts';
import { chunkText, DEFAULT_CHUNK_CHARS } from './chunk.js';
import type { Preferences } from './config.js';
import { FyError, isFyError } from './errors.js';
import { writeJsonAtomic, writeTextAtomic, readJson } from './jsonStore.js';
import { protectContent } from './protect.js';
import { buildQualityReport, type ChunkMetric, type QualityReport } from './quality.js';
import type { TranslationService } from './translate.js';
import { dim, info, warn, type IO } from './ui.js';

export interface FileTranslateOptions {
  inputPath: string;
  outputPath?: string;
  prefs: Preferences;
  service: TranslationService;
  io: IO;
  signal?: AbortSignal;
  concurrency?: number;
  chunkChars?: number;
  resume?: boolean;
  review?: boolean;
  bilingual?: boolean;
  reportPath?: string;
  overwrite?: boolean;
  interactive?: boolean;
  onProgress?: (completed: number, total: number) => void;
}

export interface FileTranslateResult {
  inputPath: string;
  outputPath: string;
  report: QualityReport;
  reportPath?: string;
}

interface Checkpoint {
  version: 1;
  sourceHash: string;
  targetLanguage: string;
  model: string;
  chunkHashes: string[];
  translations: (string | null)[];
  completed: boolean[];
  updatedAt: string;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function defaultOutputPath(inputPath: string, targetLanguage: string, bilingual = false): string {
  const ext = path.extname(inputPath);
  const base = ext ? inputPath.slice(0, -ext.length) : inputPath;
  return bilingual ? `${base}.bilingual.${targetLanguage}${ext}` : `${base}.${targetLanguage}${ext}`;
}

function quoteMarkdownBlock(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

export function formatBilingualDocument(
  source: string,
  translated: string,
  chunkPairs?: readonly { source: string; translation: string }[],
): string {
  const splitParagraphs = (text: string): string[] =>
    text
      .split(/\r?\n[ \t]*\r?\n+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

  const srcParas = splitParagraphs(source);
  const tgtParas = splitParagraphs(translated);

  if (srcParas.length > 0 && srcParas.length === tgtParas.length) {
    return srcParas
      .map((srcPara, i) => {
        const tgtPara = tgtParas[i] as string;
        if (srcPara === tgtPara) return srcPara;
        return `${quoteMarkdownBlock(srcPara)}\n\n${tgtPara}`;
      })
      .join('\n\n');
  }

  if (chunkPairs && chunkPairs.length > 0) {
    return chunkPairs
      .map(({ source: srcChunk, translation: tgtChunk }) => {
        const s = srcChunk.trim();
        const t = tgtChunk.trim();
        if (!s && !t) return '';
        if (s === t) return s;
        return `${quoteMarkdownBlock(s)}\n\n${t}`;
      })
      .filter(Boolean)
      .join('\n\n');
  }

  return `${quoteMarkdownBlock(source.trim())}\n\n${translated.trim()}`;
}

function checkpointPath(outputPath: string): string {
  return `${outputPath}.fy-state.json`;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function ensureOutputAllowed(
  inputPath: string,
  outputPath: string,
  options: FileTranslateOptions,
): Promise<void> {
  const same = path.resolve(inputPath) === path.resolve(outputPath);
  if (!same && !(await exists(outputPath))) return;
  if (options.overwrite) return;
  if (options.interactive) {
    let accepted = false;
    try {
      accepted = await confirm({
        message: `输出文件已存在：${outputPath}。覆盖吗？`,
        default: false,
      });
    } catch {
      accepted = false;
    }
    if (accepted) return;
  }
  throw new FyError('config', `输出文件已存在：${outputPath}`, {
    hint: '请用 -o 指定其他文件，或显式加 --overwrite 确认覆盖。',
  });
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (signal?.aborted) throw new FyError('aborted', '文件翻译已取消');
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index] as T, index);
    }
  });
  await Promise.all(runners);
  return results;
}

function isFormatFailure(error: unknown): boolean {
  return isFyError(error) && (error.code === 'empty_response' || error.code === 'model');
}

export async function translateFile(options: FileTranslateOptions): Promise<FileTranslateResult> {
  const startedAt = Date.now();
  const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency ?? 3)));
  const chunkChars = Math.max(200, Math.floor(options.chunkChars ?? DEFAULT_CHUNK_CHARS));
  const outputPath = path.resolve(
    options.outputPath ?? defaultOutputPath(options.inputPath, options.prefs.targetLanguage, Boolean(options.bilingual)),
  );
  const inputPath = path.resolve(options.inputPath);

  let source: string;
  try {
    source = await readFile(inputPath, 'utf8');
  } catch (error) {
    throw new FyError('config', `无法读取输入文件：${inputPath}`, {
      hint: '确认文件存在且为 UTF-8 文本。',
      cause: error,
    });
  }

  await ensureOutputAllowed(inputPath, outputPath, options);
  if (source.length === 0) {
    const report = buildQualityReport({
      source,
      output: '',
      protectedSpans: [],
      chunkMetrics: [],
      concurrency,
      targetLanguage: options.prefs.targetLanguage,
      model: options.prefs.model as string,
      durationMs: Date.now() - startedAt,
      reviewed: false,
    });
    report.successRate = 1;
    await writeTextAtomic(outputPath, '');
    let reportPath: string | undefined;
    if (options.reportPath) {
      reportPath = path.resolve(options.reportPath);
      await writeJsonAtomic(reportPath, report);
    }
    return { inputPath, outputPath, report, reportPath };
  }

  const protectedContent = protectContent(source);
  const chunks = chunkText(protectedContent.text, { maxChars: chunkChars });
  const checkpointEnabled = chunks.length > 1;
  const chunkHashes = checkpointEnabled ? chunks.map((chunk) => sha256(chunk)) : [];
  const sourceHash = checkpointEnabled ? sha256(source) : '';
  const statePath = checkpointPath(outputPath);
  const translations: (string | null)[] = new Array(chunks.length).fill(null);
  const completed: boolean[] = new Array(chunks.length).fill(false);
  let resumedChunks = 0;

  if (options.resume && checkpointEnabled && (await exists(statePath))) {
    const checkpoint = (await readJson<Checkpoint>(statePath)) ?? null;
    const compatible =
      checkpoint?.version === 1 &&
      checkpoint.sourceHash === sourceHash &&
      checkpoint.targetLanguage === options.prefs.targetLanguage &&
      checkpoint.model === options.prefs.model &&
      checkpoint.chunkHashes.length === chunkHashes.length &&
      checkpoint.chunkHashes.every((hash, index) => hash === chunkHashes[index]);
    if (compatible && checkpoint) {
      for (let i = 0; i < chunks.length; i += 1) {
        if (checkpoint.completed[i] && typeof checkpoint.translations[i] === 'string') {
          translations[i] = checkpoint.translations[i] as string;
          completed[i] = true;
          resumedChunks += 1;
        }
      }
      if (resumedChunks > 0) info(options.io, `从检查点恢复：${resumedChunks}/${chunks.length} 个分片已完成`);
    } else if (checkpoint) {
      warn(options.io, '检查点与当前输入或配置不匹配，已忽略并重新开始。');
    }
  }

  const CHECKPOINT_INTERVAL_MS = 1500;
  let checkpointDirty = false;
  let lastCheckpointAt = startedAt;
  let inFlightCheckpoint: Promise<void> | null = null;

  const writeCheckpointNow = (): Promise<void> => {
    checkpointDirty = false;
    lastCheckpointAt = Date.now();
    const snapshot: Checkpoint = {
      version: 1,
      sourceHash,
      targetLanguage: options.prefs.targetLanguage,
      model: options.prefs.model as string,
      chunkHashes,
      translations,
      completed,
      updatedAt: new Date().toISOString(),
    };
    return writeJsonAtomic(statePath, snapshot, { compact: true });
  };

  const scheduleCheckpoint = (): void => {
    if (!checkpointEnabled) return;
    checkpointDirty = true;
    if (inFlightCheckpoint) return;
    if (Date.now() - lastCheckpointAt < CHECKPOINT_INTERVAL_MS) return;
    inFlightCheckpoint = writeCheckpointNow()
      .catch(() => {})
      .finally(() => {
        inFlightCheckpoint = null;
      });
  };

  const flushCheckpoint = async (): Promise<void> => {
    if (inFlightCheckpoint) await inFlightCheckpoint;
    if (checkpointEnabled && checkpointDirty && finished > 0 && finished < chunks.length) {
      await writeCheckpointNow();
    }
  };

  const metrics: ChunkMetric[] = new Array(chunks.length);
  let finished = resumedChunks;
  options.onProgress?.(finished, chunks.length);

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await mapLimit(
      chunks,
      concurrency,
      async (chunk, index) => {
        if (completed[index]) {
          const previous = translations[index] as string;
          metrics[index] = {
            index,
            sourceChars: chunk.length,
            outputChars: previous.length,
            latencyMs: 0,
            resumed: true,
            warnings: [],
          };
          return;
        }

        const chunkStartedAt = Date.now();
        let outcome: Awaited<ReturnType<TranslationService['translate']>> | null = null;
        let lastError: unknown;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            outcome = await options.service.translate(chunk, options.prefs, controller.signal);
            const missing = protectedContent.missingTokens(outcome.text, chunk);
            if (missing.length > 0) {
              throw new FyError('model', `分片 ${index + 1} 丢失受保护内容：${missing[0]}`, {
                hint: '可降低并发后重试，或换用更遵循格式的模型。',
              });
            }
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            if (!isFormatFailure(error) || attempt === 1 || controller.signal.aborted) throw error;
          }
        }
        if (!outcome) throw lastError ?? new FyError('model', `分片 ${index + 1} 翻译失败`);

        const restored = protectedContent.restore(outcome.text);
        translations[index] = restored;
        completed[index] = true;
        metrics[index] = {
          index,
          sourceChars: chunk.length,
          outputChars: restored.length,
          latencyMs: Date.now() - chunkStartedAt,
          resumed: false,
          warnings: outcome.warnings,
        };
        finished += 1;
        options.onProgress?.(finished, chunks.length);
        scheduleCheckpoint();
      },
      controller.signal,
    ).catch(async (error) => {
      controller.abort();
      await flushCheckpoint().catch(() => {});
      throw error;
    });

    if (inFlightCheckpoint) await inFlightCheckpoint;

    const needsReview = Boolean(options.review ?? options.prefs.review ?? false);
    const needsBilingual = Boolean(options.bilingual);
    let output = translations.join('');
    chunkHashes.length = 0;
    if (!needsReview && !needsBilingual) {
      chunks.length = 0;
      translations.length = 0;
    }

    let reviewed = false;
    if (needsReview) {
      if (chunks.length <= 1) {
        info(options.io, '正在进行二次审校…');
        const review = await options.service.review(source, output, options.prefs, controller.signal);
        output = review.text;
        reviewed = true;
        for (const warning of review.warnings) warn(options.io, warning);
      } else {
        info(options.io, `正在进行分片二次审校（共 ${chunks.length} 个分片）…`);
        const reviewedChunks = await mapLimit(
          chunks,
          concurrency,
          async (chunk, index) => {
            const sourceChunk = protectedContent.restore(chunk);
            const translatedChunk = translations[index] as string;
            const review = await options.service.review(sourceChunk, translatedChunk, options.prefs, controller.signal);
            for (const warning of review.warnings) warn(options.io, `分片 ${index + 1} 审校：${warning}`);
            // Ensure review did not accidentally drop any protected spans belonging to this chunk.
            const expectedSpans = protectedContent.missingTokens('', chunk);
            const lostSpan = expectedSpans.find((span) => !review.text.includes(span));
            if (lostSpan) {
              warn(options.io, `分片 ${index + 1} 审校丢失受保护内容（${lostSpan.slice(0, 32)}），已保留初译结果`);
              return translatedChunk;
            }
            return review.text;
          },
          controller.signal,
        );
        output = reviewedChunks.join('');
        reviewed = true;
      }
    }

    const report = buildQualityReport({
      source,
      output,
      protectedSpans: protectedContent.spans,
      chunkMetrics: metrics,
      concurrency,
      targetLanguage: options.prefs.targetLanguage,
      model: options.prefs.model as string,
      durationMs: Date.now() - startedAt,
      reviewed,
    });

    const finalText = needsBilingual
      ? formatBilingualDocument(
          source,
          output,
          chunks.map((chunk, i) => ({
            source: protectedContent.restore(chunk),
            translation: translations[i] as string,
          })),
        )
      : output;

    await writeTextAtomic(outputPath, finalText);
    let reportPath: string | undefined;
    if (options.reportPath) {
      reportPath = path.resolve(options.reportPath);
      await writeJsonAtomic(reportPath, report);
    }
    if (checkpointEnabled) {
      await rm(statePath, { force: true }).catch(() => {});
    }
    return { inputPath, outputPath, report, reportPath };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
