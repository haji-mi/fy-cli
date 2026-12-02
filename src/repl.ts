import readline from 'node:readline';
import type { Readable } from 'node:stream';
import type { Preferences } from './config.js';
import { handleSlashCommand, type CommandContext } from './commands.js';
import { formatDirectionBadge, formatDirectionDescription } from './languages.js';
import { reportError } from './report.js';
import type { Session } from './session.js';
import { handleNaturalLanguage, type TurnContext } from './turn.js';
import type { TranslationService } from './translate.js';
import { dim, heading, info, sessionDivider, warn, type IO } from './ui.js';

export interface ReplDeps {
  io: IO;
  session: Session;
  service: TranslationService;
  commands: CommandContext;
  savePrefs: (prefs: Preferences) => Promise<void>;
  input?: Readable;
  initialText?: string;
  translateFile?: TurnContext['translateFile'];
  pasteWindowMs?: number;
  secrets?: readonly string[];
}

export const SLASH_COMPLETIONS: readonly string[] = [
  '/help',
  '/model',
  '/model refresh',
  '/model test',
  '/local',
  '/hy',
  '/llamacpp',
  '/lmstudio',
  '/ollama',
  '/vllm',
  '/sglang',
  '/nvidia',
  '/deepseek',
  '/provider',
  '/provider list',
  '/provider local',
  '/provider llamacpp',
  '/provider lmstudio',
  '/provider ollama',
  '/provider vllm',
  '/provider nvidia',
  '/lang',
  '/to',
  '/swap',
  '/preset',
  '/preset formal',
  '/preset casual',
  '/preset literal',
  '/preset natural',
  '/preset concise',
  '/context',
  '/context on',
  '/context off',
  '/copy',
  '/file',
  '/status',
  '/clear',
  '/update',
  '/update check',
  '/update --force',
  '/更新',
  '/uninstall',
  '/exit',
  '/汉译英',
  '/英译汉',
  '/中英互译',
  '/再正式一点',
  '/口语化',
  '/直译',
  '/意译',
  '/简洁',
  '/润色',
  '/重译',
];

export function completeSlashInput(line: string): [string[], string] {
  if (!line.startsWith('/')) return [[], line];
  const lower = line.toLowerCase();
  const hits = SLASH_COMPLETIONS.filter((cmd) => cmd.toLowerCase().startsWith(lower));
  return [hits.length > 0 ? hits : [...SLASH_COMPLETIONS], line];
}

function formatPrompt(prefs: Preferences): string {
  return `[${formatDirectionBadge(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}] > `;
}

export async function runRepl(deps: ReplDeps): Promise<number> {
  const io = deps.io;
  const input = deps.input ?? process.stdin;
  const pasteWindow = deps.pasteWindowMs ?? 25;
  const secrets = deps.secrets ?? [];
  const turnCtx: TurnContext = {
    io,
    session: deps.session,
    service: deps.service,
    savePrefs: deps.savePrefs,
    translateFile: deps.translateFile,
  };
  const commandCtx: CommandContext = { ...deps.commands, turnCtx };

  const currentModel = deps.session.prefs.model;
  const [probeRecord, catalogInfo] = await Promise.all([
    currentModel ? commandCtx.probes.get(currentModel) : Promise.resolve(null),
    commandCtx.catalog.peek(),
  ]);
  const latencyText = probeRecord?.latencyMs !== undefined ? `（${probeRecord.latencyMs}ms）` : '';
  const poolText = catalogInfo ? ` · 可用模型 ${catalogInfo.count} 个` : '';
  const directionText = formatDirectionDescription(
    deps.session.prefs.sourceLanguage,
    deps.session.prefs.targetLanguage,
    deps.session.prefs.autoPair,
  );

  const providerName = commandCtx.getProvider?.().name;
  heading(io, providerName ? `fy · AI 翻译（${providerName}）` : 'fy · AI 翻译');
  info(io, `模型：${currentModel ?? '未选择'}${latencyText}${poolText} · 当前方向：${directionText}`);
  dim(io, '全新会话状态 · 不带 / 直接翻译，加 / 下指令（/model 统一换模型，/local 秒切本地内核，Tab 补全，/help 帮助）');
  sessionDivider(io);
  info(io, '');

  const rl = readline.createInterface({
    input,
    output: io.stderr,
    terminal: io.isTTY,
    prompt: formatPrompt(deps.session.prefs),
    completer: completeSlashInput,
  });

  let inFlight: AbortController | null = null;
  let exiting = false;
  let buffer: string[] = [];
  let multilineDraft: string[] | null = null;
  let timer: NodeJS.Timeout | null = null;
  let queue: Promise<void> = Promise.resolve();
  let lastSigint = 0;
  let settled = false;

  async function processLine(line: string, forceTranslate = false): Promise<boolean> {
    const text = line.trim();
    if (!text) return false;
    try {
      inFlight = new AbortController();
      if (!forceTranslate && text.startsWith('/')) {
        const result = await handleSlashCommand(text, commandCtx, inFlight.signal);
        if (result.exit) {
          exiting = true;
          return false;
        }
        return true;
      }
      await handleNaturalLanguage(text, turnCtx, inFlight.signal);
      return true;
    } catch (error) {
      reportError(io, error, secrets);
      return true;
    } finally {
      inFlight = null;
    }
  }

  function onSigint(): void {
    if (multilineDraft !== null) {
      multilineDraft = null;
      warn(io, '已取消多行输入草稿');
      rl.setPrompt(formatPrompt(deps.session.prefs));
      rl.prompt();
      return;
    }
    if (inFlight) {
      inFlight.abort();
      warn(io, '已取消当前请求');
      return;
    }
    const now = Date.now();
    if (now - lastSigint < 1500) {
      exiting = true;
      rl.close();
      return;
    }
    lastSigint = now;
    dim(io, '再按一次 Ctrl+C 退出，或输入 /exit');
    rl.prompt();
  }

  return new Promise<number>((resolve) => {
    function finish(code: number): void {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      process.removeListener('SIGINT', onSigint);
      rl.close();
      input.pause?.();
      resolve(code);
    }

    function flush(forceTranslate = false): void {
      timer = null;
      if (buffer.length === 0) return;
      const line = buffer.join('\n');
      buffer = [];
      queue = queue
        .then(() => processLine(line, forceTranslate))
        .then((handled) => {
          rl.setPrompt(formatPrompt(deps.session.prefs));
          if (exiting) {
            rl.close();
          } else if (!settled) {
            if (handled) {
              sessionDivider(io);
              info(io, '');
            }
            rl.prompt();
          }
        });
    }

    function scheduleFlush(): void {
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, pasteWindow);
    }

    rl.on('line', (line) => {
      const trimmed = line.trim();

      // Multiline compose mode triggered by """ on its own line.
      if (multilineDraft !== null) {
        if (trimmed === '"""') {
          const payload = multilineDraft.join('\n');
          multilineDraft = null;
          rl.setPrompt(formatPrompt(deps.session.prefs));
          if (!payload.trim()) {
            dim(io, '多行输入为空，已取消。');
            rl.prompt();
            return;
          }
          buffer.push(payload);
          flush(true);
          return;
        }
        multilineDraft.push(line);
        rl.prompt();
        return;
      }

      if (trimmed === '"""') {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (buffer.length > 0) flush();
        multilineDraft = [];
        dim(io, '已进入多行输入模式，粘贴或输入多行正文后单独输入 """ 提交（Ctrl+C 取消）');
        rl.setPrompt('... > ');
        rl.prompt();
        return;
      }

      if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (buffer.length > 0) flush();
        buffer.push(line);
        flush();
        return;
      }
      buffer.push(line);
      scheduleFlush();
    });

    rl.on('close', () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (multilineDraft && multilineDraft.length > 0) {
        buffer.push(multilineDraft.join('\n'));
        multilineDraft = null;
      }
      flush();
      queue.then(() => finish(0)).catch(() => finish(1));
    });

    if (io.isTTY) rl.on('SIGINT', onSigint);
    else process.on('SIGINT', onSigint);

    if (deps.initialText) {
      queue = queue
        .then(() => processLine(deps.initialText as string))
        .then((handled) => {
          rl.setPrompt(formatPrompt(deps.session.prefs));
          if (!exiting && !settled) {
            if (handled) {
              sessionDivider(io);
              info(io, '');
            }
            rl.prompt();
          }
        });
    } else {
      rl.prompt();
    }
  });
}