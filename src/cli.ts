import { Readable } from 'node:stream';
import type { Writable } from 'node:stream';
import { Command, CommanderError } from 'commander';
import {
  clearPersistedState,
  createFreshPreferences,
  resolveStylePreset,
  type Preferences,
} from './config.js';
import { FyError, exitCodeFor } from './errors.js';
import { translateFile } from './filePipeline.js';
import { extractFileReferences, stripFileReferences, type FileReference } from './fileRef.js';
import { loadGlossary, mergeGlossary } from './glossary.js';
import { mergeStyle, routeIntent } from './intent.js';
import { findLanguage, formatDirectionDescription, languageLabel } from './languages.js';
import {
  DEFAULT_PROBE_CONCURRENCY,
  DEFAULT_PROBE_TIMEOUT_MS,
  ModelCatalog,
  ProbeStore,
  assertModelSelected,
} from './models.js';
import { DEFAULT_BASE_URL, NvidiaClient, type FetchLike, type ModelClient } from './nvidia.js';
import { PROJECT_API_URL, PROJECT_MODEL, ProjectClient } from './project.js';
import { formatQualitySummary } from './quality.js';
import { reportError } from './report.js';
import { runRepl } from './repl.js';
import { probeAndFilterModels, retestCurrentModel, selectModel, type SelectorDeps } from './selector.js';
import { Session } from './session.js';
import { TranslationService } from './translate.js';
import { resolveEffectivePrefs } from './turn.js';
import { VERSION } from './version.js';
import { clearScreen, createIO, dim, info, warn, type IO } from './ui.js';
import type { CommandContext } from './commands.js';

export interface CliDeps {
  argv: string[];
  env: NodeJS.ProcessEnv;
  stdout: Writable;
  stderr: Writable;
  stdin: Readable & { isTTY?: boolean };
  fetchImpl?: FetchLike;
  interactiveOverride?: boolean;
  selectModelImpl?: (deps: SelectorDeps, options?: { refresh?: boolean }) => Promise<string | null>;
  chooseTargetLanguage?: (current: string) => Promise<string>;
  probeConcurrency?: number;
  probeTimeoutMs?: number;
}

interface CliOptions {
  print?: boolean;
  to?: string;
  from?: string;
  model?: string;
  baseUrl?: string;
  timeout?: string;
  refreshModels?: boolean;
  input?: string;
  output?: string;
  glossary?: string;
  preset?: string;
  concurrency?: string;
  chunkChars?: string;
  resume?: boolean;
  review?: boolean;
  report?: string;
  overwrite?: boolean;
}

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function resolveLanguageOption(value: string, label: string): string {
  if (value.trim().toLowerCase() === 'auto') return 'auto';
  const lang = findLanguage(value);
  if (!lang) {
    throw new FyError('usage', `无法识别${label}：${value}`, {
      hint: '可用语言名称（如 日语 / 英文）或代码（如 ja / en），运行 fy 后输入 /help 查看示例。',
    });
  }
  return lang.code;
}

function parseTimeout(value: string | undefined): number {
  if (!value) return 120_000;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1000) {
    throw new FyError('usage', `无效的超时设置：${value}`, { hint: '--timeout 需要不小于 1000 的毫秒数。' });
  }
  return Math.floor(parsed);
}

function parseProbeTimeout(value: string | undefined, requestTimeoutMs: number): number {
  if (!value) return Math.min(DEFAULT_PROBE_TIMEOUT_MS, requestTimeoutMs);
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 500) {
    return Math.min(DEFAULT_PROBE_TIMEOUT_MS, requestTimeoutMs);
  }
  return Math.min(Math.floor(parsed), requestTimeoutMs);
}

function parseProbeConcurrency(value: string | undefined): number {
  if (!value) return DEFAULT_PROBE_CONCURRENCY;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 16) return DEFAULT_PROBE_CONCURRENCY;
  return parsed;
}

function parsePositiveInt(value: string | undefined, fallback: number, min: number, max: number, flag: string): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new FyError('usage', `无效的 ${flag}：${value}`, { hint: `请输入 ${min}–${max} 之间的整数。` });
  }
  return parsed;
}

function buildProgram(io: IO): Command {
  const program = new Command();
  program
    .name('fy')
    .description('会话式 AI 翻译工具（NVIDIA Build / NIM）')
    .version(VERSION, '-V, --version', '显示版本号')
    .argument('[instruction...]', '首条指令或待翻译文本')
    .option('-p, --print', '非交互模式：输出译文后退出，适合脚本与管道')
    .option('-t, --to <language>', '目标语言（名称或代码，如 日语 / ja）')
    .option('-f, --from <language>', '源语言（默认自动识别，可用 auto）')
    .option('-m, --model <id>', '指定模型 ID')
    .option('--base-url <url>', 'API 基地址（默认使用项目在线 API）')
    .option('--timeout <ms>', '单次请求超时毫秒数（默认 120000）')
    .option('--refresh-models', '兼容选项（交互启动默认实时拉取并检测可连通模型）')
    .option('-i, --input <file>', '输入文件（也可用 @文件路径）')
    .option('-o, --output <file>', '输出文件（默认另存为 <原名>.<目标语言><扩展名>）')
    .option('--glossary <file>', '术语表 JSON 文件')
    .option('--preset <name>', '文体预设：formal / casual / literal / natural / concise 或自定义预设')
    .option('--concurrency <n>', '文件翻译并发数，1–8（默认 3）')
    .option('--chunk-chars <n>', '长文本分片字符预算（默认 4000）')
    .option('--resume', '从输出文件旁的检查点断点续跑')
    .option('--review', '翻译完成后进行可选二次审校')
    .option('--report <file>', '将质量报告写入 JSON 文件')
    .option('--overwrite', '明确确认覆盖已存在的输出文件')
    .helpOption('-h, --help', '显示帮助')
    .allowExcessArguments(false)
    .exitOverride();
  program.configureOutput({
    writeOut: (text) => io.stdout.write(text),
    writeErr: (text) => io.stderr.write(text),
  });
  return program;
}

function applySettingsIntent(
  prefs: Preferences,
  instruction: string,
): { prefs: Preferences; message: string; persist: boolean; needsContext: boolean } {
  const intent = routeIntent(instruction);
  switch (intent.kind) {
    case 'set_target':
      return {
        prefs: {
          ...prefs,
          autoPair: null,
          targetLanguage: intent.language.code,
          sourceLanguage: intent.source
            ? intent.source.code
            : prefs.sourceLanguage === intent.language.code
              ? 'auto'
              : prefs.sourceLanguage,
        },
        message: intent.persist
          ? `本次目标语言已设为${intent.language.label}（全新启动模式，不持久化到本地配置）`
          : intent.source
            ? `本次翻译方向：${formatDirectionDescription(intent.source.code, intent.language.code, null)}`
            : `本次目标语言：${intent.language.label}`,
        persist: false,
        needsContext: false,
      };
    case 'set_auto_pair':
      return {
        prefs: {
          ...prefs,
          autoPair: [intent.pair[0].code, intent.pair[1].code],
          sourceLanguage: 'auto',
          targetLanguage: intent.pair[0].code,
        },
        message: `本次翻译方向：${formatDirectionDescription('auto', intent.pair[0].code, [intent.pair[0].code, intent.pair[1].code])}`,
        persist: false,
        needsContext: false,
      };
    case 'swap_languages': {
      const nextTarget = prefs.sourceLanguage !== 'auto' ? prefs.sourceLanguage : prefs.targetLanguage === 'zh' ? 'en' : 'zh';
      const nextSource = prefs.targetLanguage;
      return {
        prefs: { ...prefs, autoPair: null, sourceLanguage: nextSource, targetLanguage: nextTarget },
        message: `本次翻译方向：${formatDirectionDescription(nextSource, nextTarget, null)}`,
        persist: false,
        needsContext: false,
      };
    }
    case 'set_source':
      return {
        prefs: { ...prefs, sourceLanguage: intent.language ? intent.language.code : 'auto' },
        message: `源语言：${languageLabel(intent.language ? intent.language.code : 'auto')}`,
        persist: false,
        needsContext: false,
      };
    case 'set_style':
      return {
        prefs: { ...prefs, style: mergeStyle(prefs.style, intent.patch) },
        message: `文体已调整为${intent.label}`,
        persist: false,
        needsContext: false,
      };
    case 'add_preserve':
      return {
        prefs: { ...prefs, preserve: [...new Set([...prefs.preserve, intent.rule])].slice(-12) },
        message: `已添加保留规则：${intent.rule}`,
        persist: false,
        needsContext: false,
      };
    case 'revise':
    case 'retranslate':
      return { prefs, message: '', persist: false, needsContext: true };
    default:
      return { prefs, message: '', persist: false, needsContext: false };
  }
}

async function runFileTranslation(
  io: IO,
  deps: CliDeps,
  prefs: Preferences,
  client: ModelClient,
  inputPath: string,
  options: CliOptions,
  signal?: AbortSignal,
): Promise<number> {
  assertModelSelected(prefs.model);
  const concurrency = parsePositiveInt(options.concurrency, 3, 1, 8, '--concurrency');
  const chunkChars = parsePositiveInt(options.chunkChars, 4000, 200, 100_000, '--chunk-chars');
  const service = new TranslationService(client);
  const result = await translateFile({
    inputPath,
    outputPath: options.output,
    prefs,
    service,
    io,
    signal,
    concurrency,
    chunkChars,
    resume: options.resume,
    review: options.review,
    reportPath: options.report,
    overwrite: options.overwrite,
    interactive: deps.interactiveOverride ?? Boolean((deps.stdout as { isTTY?: boolean }).isTTY),
    onProgress: (completed, total) => dim(io, `分片 ${completed}/${total}`),
  });
  info(io, `已写入 ${result.outputPath}`);
  dim(io, formatQualitySummary(result.report));
  for (const warning of result.report.warnings.slice(0, 5)) warn(io, warning);
  if (result.reportPath) info(io, `质量报告：${result.reportPath}`);
  return 0;
}

async function runPrintMode(
  io: IO,
  deps: CliDeps,
  prefs: Preferences,
  client: ModelClient,
  instruction: string,
  options: CliOptions,
): Promise<number> {
  const instructionRefs = extractFileReferences(instruction);
  const hasExplicitFileInput = Boolean(options.input) || instructionRefs.length > 0;
  const stdinText = deps.stdin.isTTY || hasExplicitFileInput ? '' : await readAll(deps.stdin);
  const refs: FileReference[] = options.input ? [{ raw: options.input, path: options.input }] : [];
  refs.push(...instructionRefs);
  if (refs.length === 0) refs.push(...extractFileReferences(stdinText));
  const uniqueRefs = [...new Map(refs.map((ref) => [ref.path, ref])).values()];

  if (uniqueRefs.length > 0) {
    if (uniqueRefs.length > 1) {
      throw new FyError('usage', '一次只能翻译一个文件', { hint: '请逐个文件运行 fy。' });
    }
    const fileInstruction = stripFileReferences(instruction) || stripFileReferences(stdinText);
    let effective = prefs;
    if (fileInstruction) {
      const intent = routeIntent(fileInstruction);
      if (intent.kind === 'translate') {
        throw new FyError('usage', '文件模式不接受额外的待翻译文本', {
          hint: '请用 -t / -f / --preset 或 /指令 指定翻译要求，例如 fy -i doc.md -t ja 或 fy -i doc.md /翻译成日语。',
        });
      }
      const applied = applySettingsIntent(prefs, fileInstruction);
      effective = applied.prefs;
    }
    return await runFileTranslation(io, deps, effective, client, uniqueRefs[0].path, options);
  }

  if (options.output || options.resume || options.report || options.overwrite) {
    throw new FyError('usage', '--output / --resume / --report / --overwrite 仅用于文件模式', {
      hint: '请用 -i <文件> 或 @文件路径 指定输入文件。',
    });
  }

  let effective = prefs;
  let payload = stdinText;
  let settingsMessage = '';

  if (instruction) {
    const intent = routeIntent(instruction);
    if (intent.kind === 'translate') {
      payload = intent.text;
      effective = {
        ...prefs,
        targetLanguage: intent.targetLanguage ?? prefs.targetLanguage,
        sourceLanguage: intent.sourceLanguage ?? prefs.sourceLanguage,
      };
    } else {
      const applied = applySettingsIntent(prefs, instruction);
      effective = applied.prefs;
      settingsMessage = applied.message;
      if (applied.needsContext && !stdinText.trim()) {
        throw new FyError('usage', '非交互模式没有可修改的会话上下文', {
          hint: '直接提供待翻译文本，例如 fy -p "Hello" -t zh。',
        });
      }
    }
  }

  if (!payload.trim()) {
    if (settingsMessage) {
      info(io, settingsMessage);
      return 0;
    }
    throw new FyError('usage', '没有可翻译的输入', {
      hint: '用法：fy -p "待翻译文本"，或 echo "Hello" | fy -p -t zh。',
    });
  }

  assertModelSelected(effective.model);
  const resolved = resolveEffectivePrefs(payload, effective);
  const service = new TranslationService(client);
  let outcome = await service.translate(payload, resolved);
  if (options.review ?? resolved.review ?? false) {
    info(io, '正在进行二次审校…');
    outcome = await service.review(payload, outcome.text, resolved);
  }
  io.stdout.write(`${outcome.text}\n`);
  for (const warning of outcome.warnings) dim(io, warning);
  return 0;
}

export async function main(deps: CliDeps): Promise<number> {
  const stdinIsTTY = Boolean(deps.stdin.isTTY);
  const stdoutIsTTY = Boolean((deps.stdout as { isTTY?: boolean }).isTTY);
  const interactive = deps.interactiveOverride ?? (stdinIsTTY && stdoutIsTTY);
  const io = createIO(deps.stdout, deps.stderr, interactive);
  const apiKey = (deps.env.NVIDIA_API_KEY ?? '').trim();
  const projectMode = !apiKey;

  let options: CliOptions;
  let instruction: string;
  try {
    const program = buildProgram(io);
    await program.parseAsync(deps.argv);
    options = program.opts<CliOptions>();
    instruction = program.args.join(' ').trim();
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    reportError(io, error, [apiKey]);
    return exitCodeFor(error);
  }

  try {
    const prefs = createFreshPreferences();
    if (options.to) prefs.targetLanguage = resolveLanguageOption(options.to, '目标语言');
    if (options.from) prefs.sourceLanguage = resolveLanguageOption(options.from, '源语言');
    const explicitModel = options.model?.trim() || null;
    if (explicitModel) prefs.model = explicitModel;
    if (options.preset) {
      const style = resolveStylePreset(prefs, options.preset);
      if (!style) {
        throw new FyError('usage', `未知文体预设：${options.preset}`, {
          hint: '内置预设：formal / casual / literal / natural / concise；自定义预设可在会话中用 /preset save <名称> 创建。',
        });
      }
      prefs.style = style;
    }
    if (options.glossary) prefs.glossary = mergeGlossary(prefs.glossary ?? {}, await loadGlossary(options.glossary));
    if (options.review) prefs.review = true;
    if (projectMode) {
      prefs.model = PROJECT_MODEL;
      prefs.onboarded = true;
    }

    const printMode = Boolean(options.print) || !stdinIsTTY || Boolean(options.input);
    const timeoutMs = parseTimeout(options.timeout ?? deps.env.FY_CLI_TIMEOUT_MS);
    const baseUrl = projectMode
      ? options.baseUrl ?? deps.env.FY_CLI_PROJECT_API_URL ?? PROJECT_API_URL
      : options.baseUrl ?? deps.env.FY_CLI_BASE_URL ?? DEFAULT_BASE_URL;

    const client: ModelClient = projectMode
      ? new ProjectClient({
          baseUrl,
          fetchImpl: deps.fetchImpl,
          timeoutMs,
        })
      : new NvidiaClient({
          apiKey,
          baseUrl,
          fetchImpl: deps.fetchImpl,
          timeoutMs,
          onRetry: (event) => dim(io, `第 ${event.attempt} 次重试（${event.delayMs}ms 后）：${event.reason}`),
        });

    if (printMode) return await runPrintMode(io, deps, prefs, client, instruction, options);

    // 交互拉起默认进入「中⇄英」自动互译，若命令行显式指定了 -t 或 -f 则尊重显式方向。
    if (!options.to && !options.from) {
      prefs.autoPair = ['zh', 'en'];
    }

    // 交互拉起：清屏、清理遗留磁盘状态，确保每次都是纯内存全新会话。
    clearScreen(io);
    await clearPersistedState();

    const probeTimeoutMs = deps.probeTimeoutMs ?? parseProbeTimeout(deps.env.FY_CLI_PROBE_TIMEOUT_MS, timeoutMs);
    const probeConcurrency = deps.probeConcurrency ?? parseProbeConcurrency(deps.env.FY_CLI_PROBE_CONCURRENCY);
    const probeClient: ModelClient = projectMode
      ? new ProjectClient({
          baseUrl,
          fetchImpl: deps.fetchImpl,
          timeoutMs: probeTimeoutMs,
        })
      : new NvidiaClient({
          apiKey,
          baseUrl,
          fetchImpl: deps.fetchImpl,
          timeoutMs: probeTimeoutMs,
          retry: { maxRetries: 0 },
        });

    const catalog = new ModelCatalog(client, { persist: false });
    const probes = new ProbeStore({ persist: false });
    const savePrefs = async (_next: Preferences): Promise<void> => {};
    const selectorDeps: SelectorDeps = {
      io,
      client,
      probeClient,
      catalog,
      probes,
      prefs,
      savePrefs,
      interactive,
      probeConcurrency,
      probeTimeoutMs,
    };

    const probeAbort = new AbortController();
    const onProbeSigint = (): void => {
      probeAbort.abort();
    };
    process.on('SIGINT', onProbeSigint);
    let discovery;
    try {
      discovery = await probeAndFilterModels(selectorDeps, {
        signal: probeAbort.signal,
        extraModels: !projectMode && explicitModel ? [explicitModel] : undefined,
      });
    } finally {
      process.removeListener('SIGINT', onProbeSigint);
    }

    if (discovery.reachable.length === 0) {
      if (discovery.authError) {
        throw new FyError('auth', discovery.authError, {
          status: 401,
          hint: 'API Key 无效或已过期。请重新设置环境变量 NVIDIA_API_KEY。',
        });
      }
      throw new FyError('model', projectMode ? '项目在线翻译模型当前不可连通' : '未检测到任何可连通模型', {
        hint: projectMode
          ? '请检查网络连接后重试，或设置 NVIDIA_API_KEY 直连 NVIDIA Build。'
          : '请检查网络连接、代理设置或 NVIDIA_API_KEY 权限后重试。',
      });
    }

    if (!projectMode && explicitModel) {
      const matched = discovery.reachable.find((entry) => entry.model.id === explicitModel);
      if (!matched) {
        const failed = discovery.records[explicitModel];
        throw new FyError(
          'model',
          `指定模型 ${explicitModel} 当前不可连通${failed?.detail ? `：${failed.detail}` : ''}`,
          {
            hint: '去掉 -m 让 fy 自动选用最快的可连通模型，或更换其他可连通模型。',
          },
        );
      }
      prefs.model = explicitModel;
    } else {
      prefs.model = discovery.reachable[0]?.model.id ?? null;
    }
    prefs.onboarded = true;

    const selectModelFn = deps.selectModelImpl ?? selectModel;
    const session = new Session(prefs);
    const commands: CommandContext = {
      io,
      session,
      catalog,
      probes,
      selectModel: (selectOptions) => selectModelFn(selectorDeps, selectOptions),
      retestModel: () => retestCurrentModel(selectorDeps),
      apiKeyPresent: !projectMode,
      apiMode: projectMode ? 'project' : 'nvidia',
      savePrefs,
    };

    return await runRepl({
      io,
      session,
      service: new TranslationService(client),
      commands,
      savePrefs,
      input: deps.stdin,
      initialText: instruction || undefined,
      secrets: apiKey ? [apiKey] : [],
      translateFile: async (refs, fileInstruction, signal) => {
        if (refs.length > 1) {
          throw new FyError('usage', '一次只能翻译一个文件', { hint: '请逐个文件运行 fy。' });
        }
        if (fileInstruction) {
          const intent = routeIntent(fileInstruction);
          if (intent.kind === 'translate') {
            throw new FyError('usage', '文件模式不接受额外的待翻译文本', {
              hint: '请用 -t / -f / --preset 或 /指令 指定翻译要求（例如 @doc.md /翻译成日语）。',
            });
          }
          const applied = applySettingsIntent(session.prefs, fileInstruction);
          Object.assign(session.prefs, applied.prefs);
        }
        await runFileTranslation(io, deps, session.prefs, client, refs[0].path, options, signal);
      },
    });
  } catch (error) {
    reportError(io, error, [apiKey]);
    return exitCodeFor(error);
  }
}
