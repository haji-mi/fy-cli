import { Readable } from 'node:stream';
import type { Writable } from 'node:stream';
import { Command, CommanderError } from 'commander';
import { readClipboard, writeClipboard } from './clipboard.js';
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
  detectInstalledLocalRuntimes,
  discoverRunningLocalServers,
  ensureLocalBridge,
  type DiscoveredLocalServer,
  type LmStudioBridgeOptions,
  type LmStudioBridgeResult,
  type LocalBridgeOptions,
} from './localBridge.js';
import {
  DEFAULT_PROBE_CONCURRENCY,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_STARTUP_PROBE_LIMIT,
  ModelCatalog,
  ProbeStore,
  assertModelSelected,
} from './models.js';
import { NvidiaClient, type FetchLike, type ModelClient } from './nvidia.js';
import {
  discoverReadyProviders,
  isLocalProviderId,
  promptProviderConfig,
  promptQuickLaunch,
  resolveProviderConfig,
  resolveQuickProvider,
  type ReadyProviderCandidate,
  type ResolvedProvider,
} from './providers.js';
import { formatQualitySummary } from './quality.js';
import { reportError } from './report.js';
import { runRepl } from './repl.js';
import { probeAndFilterModels, retestCurrentModel, selectModel, type SelectorDeps } from './selector.js';
import { Session } from './session.js';
import { TranslationService } from './translate.js';
import { resolveEffectivePrefs } from './turn.js';
import { printUninstallGuide } from './uninstall.js';
import { runSelfUpdate } from './update.js';
import { VERSION } from './version.js';
import { clearScreen, createIO, dim, info, success, warn, type IO } from './ui.js';
import type { CommandContext } from './commands.js';

export interface CliDeps {
  argv: string[];
  env: NodeJS.ProcessEnv;
  stdout: Writable;
  stderr: Writable;
  stdin: Readable & { isTTY?: boolean };
  fetchImpl?: FetchLike;
  interactiveOverride?: boolean;
  selectModelImpl?: (deps: SelectorDeps, options?: { refresh?: boolean; query?: string }) => Promise<string | null>;
  promptProviderImpl?: (
    io: IO,
    options?: {
      headingText?: string;
      env?: NodeJS.ProcessEnv;
      sessionKeys?: Readonly<Record<string, string>>;
      preselectedId?: string;
    },
  ) => Promise<ResolvedProvider | null>;
  promptQuickLaunchImpl?: (
    io: IO,
    candidates: readonly ReadyProviderCandidate[],
    options?: { env?: NodeJS.ProcessEnv; sessionKeys?: Readonly<Record<string, string>> },
  ) => Promise<ResolvedProvider | null>;
  detectLocalLmsImpl?: () => boolean;
  detectLocalServersImpl?: () => Promise<DiscoveredLocalServer[]>;
  chooseTargetLanguage?: (current: string) => Promise<string>;
  probeConcurrency?: number;
  probeTimeoutMs?: number;
  readClipboardImpl?: () => Promise<string>;
  writeClipboardImpl?: (text: string) => Promise<void>;
  ensureLmStudioImpl?: (options: LmStudioBridgeOptions) => Promise<LmStudioBridgeResult>;
  ensureLocalBridgeImpl?: (options: LocalBridgeOptions) => Promise<LmStudioBridgeResult>;
}

interface CliOptions {
  print?: boolean;
  clip?: boolean;
  local?: boolean;
  gguf?: string;
  hy?: boolean;
  to?: string;
  from?: string;
  model?: string;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  timeout?: string;
  refreshModels?: boolean;
  uninstall?: boolean;
  input?: string;
  output?: string;
  glossary?: string;
  preset?: string;
  concurrency?: string;
  chunkChars?: string;
  resume?: boolean;
  review?: boolean;
  bilingual?: boolean;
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

function parseProbeLimit(value: string | undefined): number | undefined {
  if (!value) return DEFAULT_STARTUP_PROBE_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_STARTUP_PROBE_LIMIT;
  return parsed === 0 ? undefined : parsed;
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
    .description('会话式 AI 翻译命令行工具（支持自定义任意 OpenAI 兼容供应商）')
    .version(VERSION, '-V, --version', '显示版本号')
    .argument('[instruction...]', '首条指令或待翻译文本')
    .option('-p, --print', '非交互模式：输出译文后退出，适合脚本与管道')
    .option('--clip', '从系统剪贴板读取待翻译文本，翻译后输出并写回剪贴板')
    .option('-t, --to <language>', '目标语言（名称或代码，如 日语 / ja）')
    .option('-f, --from <language>', '源语言（默认自动识别，可用 auto）')
    .option('-m, --model <id>', '指定模型 ID')
    .option('--provider <name>', '模型供应商：nvidia / deepseek / openai / siliconflow / openrouter / local / llamacpp / lmstudio / ollama / vllm / sglang / custom')
    .option('--local', '一键自动适配本机推理内核（LM Studio / llama.cpp / Ollama / vLLM / SGLang 等）')
    .option('--gguf <file>', '直接通过 llama.cpp（llama-server）托管加载指定本地 GGUF 模型文件')
    .option('--hy', '一键桥接本地 HY-MT 翻译模型（自动适配 LM Studio / llama.cpp / Ollama 等本地内核）')
    .option('--base-url <url>', '自定义 OpenAI 兼容 API 基地址（Base URL）')
    .option('--api-key <key>', '本次使用的 API Key（不落盘；建议优先通过环境变量配置）')
    .option('--timeout <ms>', '单次请求超时毫秒数（默认 120000）')
    .option('--refresh-models', '兼容选项（交互启动默认实时拉取并检测可连通模型）')
    .option('--uninstall', '清理本地残留缓存并显示完整卸载方法')
    .option('-i, --input <file>', '输入文件（也可用 @文件路径）')
    .option('-o, --output <file>', '输出文件（默认另存为 <原名>.<目标语言><扩展名>）')
    .option('--glossary <file>', '术语表 JSON 文件')
    .option('--preset <name>', '文体预设：formal / casual / literal / natural / concise 或自定义预设')
    .option('--concurrency <n>', '文件翻译并发数，1–8（默认 3）')
    .option('--chunk-chars <n>', '长文本分片字符预算（默认 4000）')
    .option('--resume', '从输出文件旁的检查点断点续跑')
    .option('--review', '翻译完成后进行可选二次审校')
    .option('--bilingual', '文件模式输出双语对照 Markdown（原文引用块 + 译文交替）')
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

function createClientsForProvider(
  provider: ResolvedProvider,
  io: IO,
  deps: CliDeps,
  timeoutMs: number,
  probeTimeoutMs: number,
): { client: ModelClient; probeClient: ModelClient } {
  const allowEmptyKey = !provider.requiresKey;
  const client = new NvidiaClient({
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    providerName: provider.name,
    envKey: provider.envKey,
    allowEmptyKey,
    fetchImpl: deps.fetchImpl,
    timeoutMs,
    onRetry: (event) => dim(io, `第 ${event.attempt} 次重试（${event.delayMs}ms 后）：${event.reason}`),
  });
  const probeClient = new NvidiaClient({
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    providerName: provider.name,
    envKey: provider.envKey,
    allowEmptyKey,
    fetchImpl: deps.fetchImpl,
    timeoutMs: probeTimeoutMs,
    retry: { maxRetries: 0 },
  });
  return { client, probeClient };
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
    bilingual: options.bilingual,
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
  const rawInstructionRefs = extractFileReferences(instruction);
  const instructionRemainder = stripFileReferences(instruction);
  const instructionRefs =
    rawInstructionRefs.length > 0 && (!instructionRemainder || instructionRemainder.startsWith('/'))
      ? rawInstructionRefs
      : [];
  const hasExplicitFileInput = Boolean(options.input) || instructionRefs.length > 0;
  const instructionIntent = instruction ? routeIntent(instruction) : null;
  const hasDirectTextPayload = Boolean(
    instructionIntent && instructionIntent.kind === 'translate' && instructionIntent.text.trim(),
  );
  const stdinText =
    deps.stdin.isTTY || hasExplicitFileInput || Boolean(options.clip) || hasDirectTextPayload
      ? ''
      : await readAll(deps.stdin);
  const refs: FileReference[] = options.input ? [{ raw: options.input, path: options.input }] : [];
  refs.push(...instructionRefs);
  if (refs.length === 0) {
    const rawStdinRefs = extractFileReferences(stdinText);
    const stdinRemainder = stripFileReferences(stdinText);
    if (rawStdinRefs.length > 0 && (!stdinRemainder || stdinRemainder.startsWith('/'))) {
      refs.push(...rawStdinRefs);
    }
  }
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

  if (options.output || options.resume || options.report || options.overwrite || options.bilingual) {
    throw new FyError('usage', '--output / --resume / --report / --overwrite / --bilingual 仅用于文件模式', {
      hint: '请用 -i <文件> 或 @文件路径 指定输入文件。',
    });
  }

  let effective = prefs;
  let payload = stdinText;
  let settingsMessage = '';

  if (options.clip) {
    const reader = deps.readClipboardImpl ?? readClipboard;
    payload = await reader();
    if (!payload.trim()) {
      throw new FyError('usage', '系统剪贴板为空，没有可翻译的文本', {
        hint: '请先复制要翻译的内容，再运行 fy --clip。',
      });
    }
    if (!options.to && !options.from) {
      effective = { ...effective, autoPair: ['zh', 'en'] };
    }
  }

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
          hint: '直接提供待翻译文本，例如 fy -p "Hello" -t zh -m <模型ID>。',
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
      hint: '用法：fy -p "待翻译文本" -m <模型ID>，或 echo "Hello" | fy -p -t zh -m <模型ID>。',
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
  if (options.clip) {
    const writer = deps.writeClipboardImpl ?? writeClipboard;
    await writer(outcome.text);
    dim(io, '已将译文写回系统剪贴板。');
  }
  for (const warning of outcome.warnings) dim(io, warning);
  return 0;
}

export async function main(deps: CliDeps): Promise<number> {
  const stdinIsTTY = Boolean(deps.stdin.isTTY);
  const stdoutIsTTY = Boolean((deps.stdout as { isTTY?: boolean }).isTTY);
  const interactive = deps.interactiveOverride ?? (stdinIsTTY && stdoutIsTTY);
  const io = createIO(deps.stdout, deps.stderr, interactive);
  const secrets: string[] = [];
  const registerSecret = (key: string): void => {
    if (key && !secrets.includes(key)) secrets.push(key);
  };

  let options: CliOptions;
  let instruction: string;
  try {
    const program = buildProgram(io);
    await program.parseAsync(deps.argv);
    options = program.opts<CliOptions>();
    instruction = program.args.join(' ').trim();
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    reportError(io, error, secrets);
    return exitCodeFor(error);
  }

  if (options.uninstall) {
    await printUninstallGuide(io, { cleanCache: true });
    return 0;
  }

  let activeCleanup: (() => Promise<void>) | null = null;
  const releaseActiveCleanup = async (): Promise<void> => {
    if (!activeCleanup) return;
    const fn = activeCleanup;
    activeCleanup = null;
    await fn().catch(() => {});
  };
  const onTermSignal = (): void => {
    void releaseActiveCleanup();
  };
  process.once('SIGTERM', onTermSignal);

  try {
    const prefs = createFreshPreferences();
    const targetOption = options.to?.trim() || deps.env.FY_TO?.trim() || undefined;
    const presetOption = options.preset?.trim() || deps.env.FY_PRESET?.trim() || undefined;
    const glossaryOption = options.glossary?.trim() || deps.env.FY_GLOSSARY?.trim() || undefined;
    if (targetOption) prefs.targetLanguage = resolveLanguageOption(targetOption, '目标语言');
    if (options.from) prefs.sourceLanguage = resolveLanguageOption(options.from, '源语言');
    const explicitModel = options.model?.trim() || deps.env.FY_MODEL?.trim() || null;
    if (explicitModel) prefs.model = explicitModel;
    if (presetOption) {
      const style = resolveStylePreset(prefs, presetOption);
      if (!style) {
        throw new FyError('usage', `未知文体预设：${presetOption}`, {
          hint: '内置预设：formal / casual / literal / natural / concise；自定义预设可在会话中用 /preset save <名称> 创建。',
        });
      }
      prefs.style = style;
    }
    if (glossaryOption) prefs.glossary = mergeGlossary(prefs.glossary ?? {}, await loadGlossary(glossaryOption));
    if (options.review) prefs.review = true;

    const printMode = Boolean(options.print) || Boolean(options.clip) || !stdinIsTTY || Boolean(options.input);
    const timeoutMs = parseTimeout(options.timeout ?? deps.env.FY_CLI_TIMEOUT_MS);
    const probeTimeoutMs = deps.probeTimeoutMs ?? parseProbeTimeout(deps.env.FY_CLI_PROBE_TIMEOUT_MS, timeoutMs);
    const explicitProbeConcurrency =
      deps.probeConcurrency !== undefined || Boolean(deps.env.FY_CLI_PROBE_CONCURRENCY?.trim());
    const probeConcurrency = deps.probeConcurrency ?? parseProbeConcurrency(deps.env.FY_CLI_PROBE_CONCURRENCY);
    const startupProbeLimit = parseProbeLimit(deps.env.FY_CLI_PROBE_LIMIT);

    const ggufOption = options.gguf?.trim() || deps.env.FY_GGUF_PATH?.trim() || undefined;
    const explicitProvider = options.gguf
      ? 'llamacpp'
      : options.local || options.hy
        ? 'local'
        : options.provider;
    const explicitBaseUrl = Boolean(options.baseUrl?.trim() || deps.env.FY_BASE_URL?.trim() || deps.env.FY_CLI_BASE_URL?.trim());
    let activeProvider = resolveProviderConfig(
      {
        provider: explicitProvider,
        baseUrl: options.baseUrl,
        apiKey: options.apiKey,
      },
      deps.env,
    );
    if (activeProvider?.apiKey) registerSecret(activeProvider.apiKey);

    const bridgeProviderIfNeeded = async (
      provider: ResolvedProvider,
      preferredModel: string | null,
      silent: boolean,
      bridgeOpts: { skipDirectPreflight?: boolean; ggufPath?: string | null; preferHyMt?: boolean } = {},
    ): Promise<{ provider: ResolvedProvider; modelId: string | null; cleanup?: () => Promise<void> }> => {
      if (!isLocalProviderId(provider.id)) return { provider, modelId: preferredModel };

      const ggufPath =
        bridgeOpts.ggufPath !== undefined
          ? bridgeOpts.ggufPath
          : provider.id === 'llamacpp' || provider.id === 'local'
            ? ggufOption
            : undefined;

      if (
        bridgeOpts.skipDirectPreflight &&
        !ggufPath &&
        provider.id !== 'local' &&
        provider.id !== 'lmstudio' &&
        preferredModel &&
        !deps.ensureLocalBridgeImpl
      ) {
        return { provider, modelId: preferredModel };
      }

      let bridge: LmStudioBridgeResult;
      if (deps.ensureLocalBridgeImpl) {
        bridge = await deps.ensureLocalBridgeImpl({
          io,
          kernel: provider.id,
          baseUrl: provider.baseUrl,
          explicitBaseUrl,
          preferredModel,
          ggufPath,
          preferHyMt: bridgeOpts.preferHyMt ?? true,
          silent,
          env: deps.env,
          fetchImpl: deps.fetchImpl,
        });
      } else if (deps.ensureLmStudioImpl && (provider.id === 'lmstudio' || provider.id === 'local')) {
        bridge = await deps.ensureLmStudioImpl({
          io,
          baseUrl: provider.baseUrl,
          explicitBaseUrl,
          preferredModel,
          silent,
          env: deps.env,
          fetchImpl: deps.fetchImpl,
        });
      } else {
        bridge = await ensureLocalBridge({
          io,
          kernel: provider.id,
          baseUrl: provider.baseUrl,
          explicitBaseUrl,
          preferredModel,
          ggufPath,
          preferHyMt: bridgeOpts.preferHyMt ?? true,
          silent,
          env: deps.env,
          fetchImpl: deps.fetchImpl,
        });
      }

      const nextName =
        bridge.kernelLabel && provider.id === 'local'
          ? `本地推理（${bridge.kernelLabel}）`
          : bridge.kernelLabel && !provider.name.includes(bridge.kernelLabel)
            ? `${provider.name} · ${bridge.kernelLabel}`
            : provider.name;

      return {
        provider: {
          ...provider,
          name: nextName,
          baseUrl: bridge.baseUrl,
        },
        modelId: preferredModel ?? bridge.modelId,
        cleanup: bridge.cleanup,
      };
    };

    if (printMode) {
      if (!activeProvider) {
        throw new FyError('config', '未配置 API Key 或模型供应商', {
          hint: '默认推荐先到 https://build.nvidia.com 免费获取密钥并设置环境变量 NVIDIA_API_KEY；也可用 --local / --hy / --gguf 桥接本地模型，或直接运行 fy 进入交互引导。',
        });
      }
      const bridged = await bridgeProviderIfNeeded(activeProvider, explicitModel, true, {
        skipDirectPreflight: true,
        preferHyMt: Boolean(options.hy) || !explicitModel,
      });
      activeProvider = bridged.provider;
      activeCleanup = bridged.cleanup ?? null;
      if (!prefs.model && bridged.modelId) prefs.model = bridged.modelId;
      const { client } = createClientsForProvider(activeProvider, io, deps, timeoutMs, probeTimeoutMs);
      return await runPrintMode(io, deps, prefs, client, instruction, options);
    }

    // 交互拉起默认进入「中⇄英」自动互译，若命令行或 FY_TO 显式指定了方向则尊重显式方向。
    if (!targetOption && !options.from) {
      prefs.autoPair = ['zh', 'en'];
    }

    // 交互拉起：清屏、清理遗留磁盘状态，确保每次都是纯内存全新会话。
    clearScreen(io);
    await clearPersistedState();

    const promptProviderFn = deps.promptProviderImpl ?? promptProviderConfig;
    const promptQuickLaunchFn = deps.promptQuickLaunchImpl ?? promptQuickLaunch;
    const sessionKeys: Record<string, string> = {};
    const rememberProviderKey = (provider: ResolvedProvider | null): void => {
      if (provider?.apiKey) {
        registerSecret(provider.apiKey);
        sessionKeys[provider.id] = provider.apiKey;
      }
    };
    rememberProviderKey(activeProvider);

    let runningLocalServers: DiscoveredLocalServer[] = [];
    const installedLocalLabels: string[] = [];
    let hasLocalRuntime = false;

    if (deps.detectLocalServersImpl) {
      runningLocalServers = await deps.detectLocalServersImpl();
      if (runningLocalServers.length > 0) hasLocalRuntime = true;
    }
    if (deps.detectLocalLmsImpl) {
      if (deps.detectLocalLmsImpl()) {
        hasLocalRuntime = true;
        installedLocalLabels.push('LM Studio');
      }
    } else if (!deps.fetchImpl && !deps.detectLocalServersImpl) {
      runningLocalServers = await discoverRunningLocalServers({ env: deps.env, timeoutMs: 450 });
      const runtimes = detectInstalledLocalRuntimes(deps.env);
      if (runtimes.lmstudio) installedLocalLabels.push('LM Studio');
      if (runtimes.llamacpp) installedLocalLabels.push('llama.cpp');
      if (runtimes.ollama) installedLocalLabels.push('Ollama');
      hasLocalRuntime = installedLocalLabels.length > 0 || runningLocalServers.length > 0;
    }

    const hasExplicitProviderSelection = Boolean(
      options.local ||
        options.gguf ||
        options.hy ||
        options.provider ||
        options.baseUrl ||
        options.apiKey ||
        deps.env.FY_PROVIDER ||
        deps.env.FY_BASE_URL ||
        deps.env.FY_CLI_BASE_URL ||
        deps.env.FY_API_KEY,
    );

    if (!hasExplicitProviderSelection) {
      const readyCandidates = discoverReadyProviders(deps.env, {
        runningLocalServers,
        installedLocalLabels,
        hasLocalRuntime,
        sessionKeys,
      });
      if (readyCandidates.length >= 2 || (readyCandidates.length === 1 && !activeProvider)) {
        activeProvider = await promptQuickLaunchFn(io, readyCandidates, { env: deps.env, sessionKeys });
        if (!activeProvider) {
          throw new FyError('config', '未完成供应商配置', {
            hint: '重新运行 fy 选择翻译引擎，或直接用 fy --local / fy --hy / fy --gguf 启动本地模型。',
          });
        }
        rememberProviderKey(activeProvider);
      }
    }

    if (!activeProvider) {
      activeProvider = await promptProviderFn(io, { env: deps.env, sessionKeys });
      if (!activeProvider) {
        throw new FyError('config', '未完成供应商配置', {
          hint: '重新运行 fy 选择或自定义供应商，或先设置环境变量（如 NVIDIA_API_KEY / DEEPSEEK_API_KEY / FY_BASE_URL + FY_API_KEY）。',
        });
      }
      rememberProviderKey(activeProvider);
    }

    let resolvedExplicitModel = explicitModel;
    const bridgedStartup = await bridgeProviderIfNeeded(activeProvider, resolvedExplicitModel, false, {
      preferHyMt: Boolean(options.hy) || !resolvedExplicitModel,
    });
    activeProvider = bridgedStartup.provider;
    activeCleanup = bridgedStartup.cleanup ?? null;
    if (!resolvedExplicitModel && bridgedStartup.modelId) {
      resolvedExplicitModel = bridgedStartup.modelId;
      prefs.model = bridgedStartup.modelId;
    }

    let currentProvider: ResolvedProvider = activeProvider;
    let clients = createClientsForProvider(currentProvider, io, deps, timeoutMs, probeTimeoutMs);
    const dynamicClient: ModelClient = {
      listModels: (signal) => clients.client.listModels(signal),
      chat: (request, signal) => clients.client.chat(request, signal),
      chatStream: (request, onDelta, signal) =>
        clients.client.chatStream
          ? clients.client.chatStream(request, onDelta, signal)
          : clients.client.chat(request, signal).then((res) => ({ ...res, streamed: false })),
    };
    const dynamicProbeClient: ModelClient = {
      listModels: (signal) => clients.probeClient.listModels(signal),
      chat: (request, signal) => clients.probeClient.chat(request, signal),
    };

    const catalog = new ModelCatalog(dynamicClient, { persist: false });
    const probes = new ProbeStore({ persist: false });
    const savePrefs = async (_next: Preferences): Promise<void> => {};
    const effectiveProbeConcurrency = (provider: ResolvedProvider): number =>
      !explicitProbeConcurrency && isLocalProviderId(provider.id) ? 1 : probeConcurrency;
    const selectorDeps: SelectorDeps = {
      io,
      client: dynamicClient,
      probeClient: dynamicProbeClient,
      catalog,
      probes,
      prefs,
      savePrefs,
      interactive,
      probeConcurrency: effectiveProbeConcurrency(currentProvider),
      probeTimeoutMs,
    };

    const runStartupProbe = async (targetExplicitModel: string | null) => {
      const probeAbort = new AbortController();
      const onProbeSigint = (): void => {
        probeAbort.abort();
      };
      process.on('SIGINT', onProbeSigint);
      try {
        // Fast-start path: when -m or FY_MODEL is specified, probe ONLY that model instead of scanning the full catalog.
        if (targetExplicitModel) {
          return await probeAndFilterModels(selectorDeps, {
            signal: probeAbort.signal,
            models: [{ id: targetExplicitModel, ownedBy: null }],
          });
        }
        return await probeAndFilterModels(selectorDeps, {
          signal: probeAbort.signal,
          maxCandidates: startupProbeLimit,
        });
      } finally {
        process.removeListener('SIGINT', onProbeSigint);
      }
    };

    const discovery = await runStartupProbe(resolvedExplicitModel);

    if (discovery.reachable.length === 0) {
      if (discovery.authError) {
        throw new FyError('auth', discovery.authError, {
          status: 401,
          hint: `API Key 无效或已过期。请检查 ${currentProvider.name} 的密钥配置（${currentProvider.envKey}）。`,
        });
      }
      if (resolvedExplicitModel) {
        const failed = discovery.records[resolvedExplicitModel];
        throw new FyError(
          'model',
          `指定模型 ${resolvedExplicitModel} 当前不可连通${failed?.detail ? `：${failed.detail}` : ''}`,
          {
            hint: '去掉 -m / FY_MODEL 让 fy 自动选用可连通模型，或更换其他可连通模型。',
          },
        );
      }
      throw new FyError('model', `未从 ${currentProvider.name} 检测到任何可连通模型`, {
        hint: '请检查网络连接、代理设置、Base URL 或 API Key 权限后重试。',
      });
    }

    if (resolvedExplicitModel) {
      const matched = discovery.reachable.find((entry) => entry.model.id === resolvedExplicitModel);
      if (!matched) {
        const failed = discovery.records[resolvedExplicitModel];
        throw new FyError(
          'model',
          `指定模型 ${resolvedExplicitModel} 当前不可连通${failed?.detail ? `：${failed.detail}` : ''}`,
          {
            hint: '去掉 -m 让 fy 自动选用最快的可连通模型，或更换其他可连通模型。',
          },
        );
      }
      prefs.model = resolvedExplicitModel;
    } else {
      prefs.model = discovery.reachable[0]?.model.id ?? null;
    }
    prefs.onboarded = true;

    const selectModelFn = deps.selectModelImpl ?? selectModel;
    const session = new Session(prefs);

    const switchToProvider = async (targetId?: string): Promise<boolean> => {
      let nextProvider: ResolvedProvider | null = null;
      if (targetId) {
        const quick = resolveQuickProvider(targetId, deps.env, sessionKeys);
        if (quick.resolved) {
          nextProvider = quick.resolved;
        } else {
          nextProvider = await promptProviderFn(io, {
            headingText: `fy · 配置 ${quick.preset.name}`,
            preselectedId: quick.preset.id,
            env: deps.env,
            sessionKeys,
          });
        }
      } else {
        nextProvider = await promptProviderFn(io, {
          headingText: 'fy · 切换或自定义模型供应商',
          env: deps.env,
          sessionKeys,
        });
      }
      if (!nextProvider) {
        dim(io, '已取消切换供应商。');
        return false;
      }
      rememberProviderKey(nextProvider);
      const prevProvider = currentProvider;
      const prevClients = clients;
      const prevModels = catalog.current();
      const prevRecords = await probes.all();

      let bridgedNext = nextProvider;
      let bridgedModel: string | null = null;
      let pendingCleanup: (() => Promise<void>) | null = null;
      try {
        if (isLocalProviderId(nextProvider.id)) {
          const bridged = await bridgeProviderIfNeeded(nextProvider, null, false, {
            ggufPath: null,
            preferHyMt: true,
          });
          bridgedNext = bridged.provider;
          bridgedModel = bridged.modelId;
          pendingCleanup = bridged.cleanup ?? null;
        }
        currentProvider = bridgedNext;
        selectorDeps.probeConcurrency = effectiveProbeConcurrency(bridgedNext);
        clients = createClientsForProvider(bridgedNext, io, deps, timeoutMs, probeTimeoutMs);
        const nextDiscovery = await runStartupProbe(bridgedModel);
        if (nextDiscovery.reachable.length === 0) {
          await pendingCleanup?.().catch(() => {});
          warn(io, `未从 ${bridgedNext.name} 检测到可连通模型，已保持原供应商（${prevProvider.name}）。`);
          currentProvider = prevProvider;
          selectorDeps.probeConcurrency = effectiveProbeConcurrency(prevProvider);
          clients = prevClients;
          catalog.setModels(prevModels);
          await probes.replaceAll(prevRecords);
          return false;
        }
        await releaseActiveCleanup();
        activeCleanup = pendingCleanup;
        const fastest = nextDiscovery.reachable[0]?.model.id ?? null;
        session.prefs.model = fastest;
        success(io, `已切换供应商为 ${bridgedNext.name}，当前模型：${fastest ?? '未选择'}`);
        return true;
      } catch (error) {
        await pendingCleanup?.().catch(() => {});
        currentProvider = prevProvider;
        selectorDeps.probeConcurrency = effectiveProbeConcurrency(prevProvider);
        clients = prevClients;
        catalog.setModels(prevModels);
        await probes.replaceAll(prevRecords);
        reportError(io, error, secrets);
        warn(io, `切换供应商失败，已恢复原供应商（${prevProvider.name}）。`);
        return false;
      }
    };

    selectorDeps.getQuickSwitchTargets = () =>
      discoverReadyProviders(deps.env, {
        runningLocalServers,
        installedLocalLabels,
        hasLocalRuntime,
        sessionKeys,
      }).filter((candidate) => candidate.provider.id !== currentProvider.id);
    selectorDeps.onSwitchProvider = switchToProvider;

    const commands: CommandContext = {
      io,
      session,
      catalog,
      probes,
      selectModel: (selectOptions) => selectModelFn(selectorDeps, selectOptions),
      retestModel: () => retestCurrentModel(selectorDeps),
      apiKeyPresent: Boolean(currentProvider.apiKey),
      getProvider: () => ({
        id: currentProvider.id,
        name: currentProvider.name,
        baseUrl: currentProvider.baseUrl,
        hasKey: Boolean(currentProvider.apiKey),
        requiresKey: currentProvider.requiresKey,
      }),
      switchProvider: switchToProvider,
      savePrefs,
      writeClipboard: deps.writeClipboardImpl ?? writeClipboard,
      runUpdate: (args, signal) =>
        runSelfUpdate({
          io,
          args,
          signal,
          env: deps.env,
          fetchImpl: deps.fetchImpl,
        }),
    };

    return await runRepl({
      io,
      session,
      service: new TranslationService(dynamicClient),
      commands,
      savePrefs,
      input: deps.stdin,
      initialText: instruction || undefined,
      secrets,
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
        await runFileTranslation(io, deps, session.prefs, dynamicClient, refs[0].path, options, signal);
      },
    });
  } catch (error) {
    reportError(io, error, secrets);
    return exitCodeFor(error);
  } finally {
    process.removeListener('SIGTERM', onTermSignal);
    await releaseActiveCleanup();
  }
}
