import { writeClipboard } from './clipboard.js';
import { describeStyle, resolveStylePreset, STYLE_PRESETS, type Preferences } from './config.js';
import { parseSlashIntent } from './intent.js';
import {
  findPairLanguage,
  formatDirectionDescription,
  languageLabel,
} from './languages.js';
import { STATUS_LABELS, type ModelCatalog, type ProbeStore } from './models.js';
import { PROVIDER_PRESETS } from './providers.js';
import type { Session } from './session.js';
import { executeSlashIntent, swapSessionDirection, type TurnContext } from './turn.js';
import { printUninstallGuide } from './uninstall.js';
import { runSelfUpdate } from './update.js';
import { dim, heading, info, success, warn, type IO } from './ui.js';

export interface ActiveProviderInfo {
  id: string;
  name: string;
  baseUrl: string;
  hasKey: boolean;
  requiresKey: boolean;
}

export interface CommandContext {
  io: IO;
  session: Session;
  catalog: ModelCatalog;
  probes: ProbeStore;
  selectModel: (options?: { refresh?: boolean; query?: string }) => Promise<string | null>;
  retestModel: () => Promise<unknown>;
  apiKeyPresent: boolean;
  getProvider?: () => ActiveProviderInfo;
  switchProvider?: (targetId?: string) => Promise<boolean>;
  savePrefs?: (prefs: Preferences) => Promise<void>;
  turnCtx?: TurnContext;
  writeClipboard?: (text: string) => Promise<void>;
  runUpdate?: (args: readonly string[], signal?: AbortSignal) => Promise<void>;
}

export interface CommandResult {
  exit: boolean;
}

const HELP_LINES = [
  '使用原则：不带 / 的所有输入一律直接翻译（绝不与正文冲突）；以 / 开头表示给程序下指令。',
  '',
  '默认开启「中⇄英」自动互译（输入中文自动译英文，输入英文自动译中文）。',
  '',
  '方向与翻译指令（均以 / 开头）：',
  '  /汉译英 /英译汉 /中译英    锁定单向翻译方向（也支持 /zh-en、/en-zh、/中译日 等）',
  '  /中英互译 /自动互译 /自动  切回双向自动互译（也支持 /中日互译、/zh<->ja）',
  '  /反过来 /对调 /swap       一键反转当前源语言与目标语言',
  '  /英文 /中文 /日语 /to en  快捷切换目标语言（/to auto 切回中英自动互译）',
  '  /lang [方向]              查看或切换方向（/lang auto、/lang zh-en、/lang en-zh）',
  '  /汉译英：今天天气真好       单次按指定方向翻译冒号后的文本',
  '  /再正式一点 /口语化        调整文体并重译上一段（也支持 /直译、/意译、/简洁）',
  '  /润色 /换个说法            基于上一版译文修改',
  '  /重译 /重新翻译成英文       按当前设置或指定语言重译上一段原文',
  '  /保留代码和变量名不翻译     添加保留规则',
  '',
  '系统命令：',
  '  /model            统一选模面板（当前模型 + 一键跨源切本地内核 / 云端）',
  '  /model <关键词>    按关键词直接切换模型（如 /model qwen、/model hy、/model local）',
  '  /model refresh    重新拉取并测试当前供应商全部模型',
  '  /model test       重新测试当前模型连通性',
  '  /local (或 /hy)   一键自动适配本机推理内核（LM Studio / llama.cpp / Ollama / vLLM 等）',
  '  /llamacpp         直连本地 llama.cpp / llama-server（也支持 /lmstudio /ollama /vllm /sglang）',
  '  /provider [名称]  切换供应商（如 /provider nvidia，复用已有 Key 免重输；/provider list 查看列表）',
  '  /preset           列出文体预设',
  '  /preset <名称>    应用文体预设',
  '  /preset save <名称> 将当前文体保存为本次会话预设',
  '  /copy (或 /cp)    复制最新一条译文到系统剪贴板',
  '  /context [on|off] 查看或开关跨段滑动上下文（默认开启，保持术语一致）',
  '  /file <路径>      翻译本地文件（可跟方向指令，如 /file README.md /翻译成英文）',
  '  /status           查看供应商、模型、方向、文体与可连通模型状态',
  '  /clear            清空当前会话上下文',
  '  /update           检查并自动更新到最新版本（支持 /update check、/update --force）',
  '  /uninstall        清理本地残留缓存并查看完整卸载方式',
  '  /help             显示本帮助',
  '  /exit             退出（Ctrl+D 同样退出）',
  '',
  '隐私与状态：每次终端启动均为全新状态，不读写本地配置与模型缓存；原文仅发往你选择的供应商接口，API Key 不落盘。',
];

function applyAutoPair(prefs: Preferences, firstCode: string, secondCode: string): void {
  prefs.autoPair = [firstCode, secondCode];
  prefs.sourceLanguage = 'auto';
  prefs.targetLanguage = firstCode;
}

function applySingleTarget(prefs: Preferences, targetCode: string, sourceCode?: string): void {
  prefs.autoPair = null;
  prefs.targetLanguage = targetCode;
  if (sourceCode) {
    prefs.sourceLanguage = sourceCode;
  } else if (prefs.sourceLanguage === targetCode) {
    prefs.sourceLanguage = 'auto';
  }
}

function handleToCommand(args: string[], ctx: CommandContext): void {
  const prefs = ctx.session.prefs;
  const raw = args.join(' ').trim();
  if (!raw) {
    info(ctx.io, `当前翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
    dim(ctx.io, '用法：/to en（英文） · /to zh（中文） · /to ja（日语） · /to auto（中英自动互译）');
    return;
  }
  if (/^(?:auto|自动|互译|中英|中英互译)$/i.test(raw)) {
    applyAutoPair(prefs, 'zh', 'en');
    success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
    return;
  }
  const lang = findPairLanguage(raw);
  if (!lang) {
    warn(ctx.io, `无法识别目标语言：${raw}。示例：/to en、/to zh、/to 日语、/to auto`);
    return;
  }
  applySingleTarget(prefs, lang.code);
  success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`);
}

function handleLangCommand(args: string[], ctx: CommandContext): void {
  const prefs = ctx.session.prefs;
  const raw = args.join(' ').trim();
  if (!raw) {
    info(ctx.io, `当前翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
    dim(ctx.io, '示例：/lang auto（中⇄英） · /lang zh-en（汉译英） · /lang en-zh（英译汉） · /lang zh<->ja（中⇄日）');
    return;
  }

  if (/^(?:auto|自动|自动互译|双向|双向互译|互译|中英|中英互译|英汉互译)$/i.test(raw)) {
    applyAutoPair(prefs, 'zh', 'en');
    success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
    return;
  }

  // Bidirectional pair: zh<->ja / 中⇄日
  const biMatch = /^([^\s<⇄↔]+)\s*(?:<->|<=>|⇄|↔)\s*([^\s<⇄↔]+)$/.exec(raw);
  if (biMatch && biMatch[1] && biMatch[2]) {
    const first = findPairLanguage(biMatch[1]);
    const second = findPairLanguage(biMatch[2]);
    if (first && second && first.code !== second.code) {
      applyAutoPair(prefs, first.code, second.code);
      success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
      return;
    }
  }

  // Unidirectional pair: zh-en / zh->en / 汉译英 / 中文 英文
  const uniMatch =
    args.length === 2
      ? [raw, args[0], args[1]]
      : /^([^\s\->→=>译翻转到]+)\s*(?:->|→|=>|-|译成|译为|译|翻成|翻|转成|转|到)\s*([^\s\->→=>译翻转到]+)$/.exec(raw);
  if (uniMatch && uniMatch[1] && uniMatch[2]) {
    const source = findPairLanguage(uniMatch[1]);
    const target = findPairLanguage(uniMatch[2]);
    if (source && target && source.code !== target.code) {
      applySingleTarget(prefs, target.code, source.code);
      success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`);
      return;
    }
  }

  // Single language shorthand fallback: /lang en
  const single = findPairLanguage(raw);
  if (single) {
    applySingleTarget(prefs, single.code);
    success(ctx.io, `已切换翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, null)}`);
    return;
  }

  warn(ctx.io, `无法识别语言方向：${raw}。示例：/lang auto、/lang zh-en、/lang en-zh、/lang 汉译英`);
}

async function showStatus(ctx: CommandContext): Promise<void> {
  const { session, io } = ctx;
  const prefs = session.prefs;
  const model = prefs.model;
  const record = model ? await ctx.probes.get(model) : null;
  const cached = await ctx.catalog.peek();

  heading(io, 'fy 状态');
  info(io, `模型：${model ?? '未选择'}${record ? `（${STATUS_LABELS[record.status]}${record.latencyMs !== undefined ? ` · ${record.latencyMs}ms` : ''}）` : `（${STATUS_LABELS.unverified}）`}`);
  if (record?.detail) dim(io, `  探测详情：${record.detail}`);
  info(io, `翻译方向：${formatDirectionDescription(prefs.sourceLanguage, prefs.targetLanguage, prefs.autoPair)}`);
  info(
    io,
    `目标语言：${prefs.autoPair ? `自动（${languageLabel(prefs.autoPair[0])} / ${languageLabel(prefs.autoPair[1])}）` : languageLabel(prefs.targetLanguage)}    源语言：${languageLabel(prefs.sourceLanguage)}`,
  );
  info(io, `文体：${describeStyle(prefs.style)}`);
  info(io, `保留规则：${prefs.preserve.length === 0 ? '无' : prefs.preserve.join('；')}`);
  const ctxEnabled = prefs.contextWindow !== false;
  info(io, `会话上下文：${session.turns.length} 轮（跨段参考：${ctxEnabled ? '开启' : '关闭'}，/context 可切换，/clear 可清空）`);
  const provider = ctx.getProvider?.();
  if (provider) {
    const keyStatus = provider.hasKey ? '已配置 API Key' : provider.requiresKey ? '未配置 API Key' : '免密钥';
    info(io, `供应商：${provider.name}（${provider.baseUrl} · ${keyStatus}）`);
  } else {
    info(io, `API：${ctx.apiKeyPresent ? '已配置 API Key' : '未配置'}`);
  }
  info(io, `本次可连通模型：${cached ? `${cached.count} 个模型 · ${new Date(cached.fetchedAt).toLocaleString()}` : '未检测'}`);
  dim(io, '会话状态：全新纯会话态（每次启动自动重置，不读写本地配置与缓存）');
}

export async function handleSlashCommand(
  line: string,
  ctx: CommandContext,
  signal?: AbortSignal,
): Promise<CommandResult> {
  const trimmed = line.trim();
  const [rawCommand, ...rest] = trimmed.split(/\s+/);
  const command = (rawCommand ?? '').toLowerCase();
  const arg = (rest[0] ?? '').toLowerCase();

  switch (command) {
    case '/exit':
    case '/quit':
      return { exit: true };

    case '/help':
    case '/?':
      for (const helpLine of HELP_LINES) info(ctx.io, helpLine);
      return { exit: false };

    case '/to':
    case '/t':
      handleToCommand(rest, ctx);
      return { exit: false };

    case '/lang':
    case '/l':
      handleLangCommand(rest, ctx);
      return { exit: false };

    case '/swap': {
      const result = swapSessionDirection(ctx.session.prefs);
      if (result.swapped) success(ctx.io, result.message);
      else info(ctx.io, result.message);
      return { exit: false };
    }

    case '/clear':
      ctx.session.clear();
      success(ctx.io, '已清空当前会话上下文（当前翻译方向与保留规则保持不变）');
      return { exit: false };

    case '/copy':
    case '/cp': {
      const last = ctx.session.last;
      if (!last) {
        warn(ctx.io, '当前会话还没有可复制的译文。');
        return { exit: false };
      }
      const writer = ctx.writeClipboard ?? writeClipboard;
      await writer(last.translation);
      success(ctx.io, `已复制最新译文到剪贴板（${last.translation.length} 字）`);
      return { exit: false };
    }

    case '/context':
    case '/ctx': {
      const current = ctx.session.prefs.contextWindow !== false;
      if (!arg) {
        info(ctx.io, `跨段滑动上下文：${current ? '开启（携带最近 2 轮参考以保持术语一致）' : '关闭'}`);
        dim(ctx.io, '用法：/context on 或 /context off');
        return { exit: false };
      }
      if (/^(?:on|true|1|开|开启)$/.test(arg)) {
        ctx.session.prefs.contextWindow = true;
        success(ctx.io, '已开启跨段滑动上下文（翻译新段落时参考最近 2 轮术语与语气）');
        return { exit: false };
      }
      if (/^(?:off|false|0|关|关闭)$/.test(arg)) {
        ctx.session.prefs.contextWindow = false;
        success(ctx.io, '已关闭跨段滑动上下文（每次翻译独立处理，不附带历史参考）');
        return { exit: false };
      }
      warn(ctx.io, `无法识别参数：${arg}。用法：/context on 或 /context off`);
      return { exit: false };
    }

    case '/preset': {
      const action = (rest[0] ?? '').toLowerCase();
      const name = rest[1] ?? '';
      const customNames = Object.keys(ctx.session.prefs.presets ?? {});
      if (!action) {
        heading(ctx.io, '文体预设');
        for (const presetName of Object.keys(STYLE_PRESETS)) {
          info(ctx.io, `  ${presetName} · ${describeStyle(STYLE_PRESETS[presetName] as Preferences['style'])}`);
        }
        for (const presetName of customNames) {
          info(ctx.io, `  ${presetName} · ${describeStyle(ctx.session.prefs.presets?.[presetName] as Preferences['style'])}`);
        }
        return { exit: false };
      }
      if (action === 'save') {
        if (!name) {
          warn(ctx.io, '用法：/preset save <名称>');
          return { exit: false };
        }
        ctx.session.prefs.presets = {
          ...(ctx.session.prefs.presets ?? {}),
          [name]: { ...ctx.session.prefs.style, extra: [...ctx.session.prefs.style.extra] },
        };
        if (ctx.savePrefs) await ctx.savePrefs(ctx.session.prefs);
        success(ctx.io, `已保存文体预设：${name}（仅本次会话生效）`);
        return { exit: false };
      }
      const style = resolveStylePreset(ctx.session.prefs, action);
      if (!style) {
        warn(ctx.io, `未知预设：${action}。输入 /preset 查看可用预设。`);
        return { exit: false };
      }
      ctx.session.prefs.style = style;
      success(ctx.io, `已应用文体预设：${action}（${describeStyle(style)}）`);
      return { exit: false };
    }

    case '/status':
      await showStatus(ctx);
      return { exit: false };

    case '/model': {
      if (arg === 'test') {
        await ctx.retestModel();
        return { exit: false };
      }
      if (arg === 'refresh') {
        const selected = await ctx.selectModel({ refresh: true });
        if (!selected) dim(ctx.io, '未更改模型。');
        return { exit: false };
      }
      const query = rest.join(' ').trim();
      const selected = await ctx.selectModel(query ? { query } : { refresh: false });
      if (!selected) dim(ctx.io, '未更改模型。');
      return { exit: false };
    }

    case '/hy':
    case '/hymt':
    case '/local': {
      if (!ctx.switchProvider) {
        warn(ctx.io, '当前上下文不支持交互切换供应商。');
        return { exit: false };
      }
      await ctx.switchProvider('local');
      return { exit: false };
    }

    case '/lms':
    case '/lmstudio': {
      if (!ctx.switchProvider) {
        warn(ctx.io, '当前上下文不支持交互切换供应商。');
        return { exit: false };
      }
      await ctx.switchProvider('lmstudio');
      return { exit: false };
    }

    case '/llamacpp':
    case '/llama':
    case '/llama-server':
    case '/gguf': {
      if (!ctx.switchProvider) {
        warn(ctx.io, '当前上下文不支持交互切换供应商。');
        return { exit: false };
      }
      await ctx.switchProvider('llamacpp');
      return { exit: false };
    }

    case '/nvidia':
    case '/deepseek':
    case '/openai':
    case '/siliconflow':
    case '/openrouter':
    case '/ollama':
    case '/vllm':
    case '/localai':
    case '/sglang':
    case '/jan':
    case '/tabby':
    case '/tabbyapi':
    case '/xinference': {
      if (!ctx.switchProvider) {
        warn(ctx.io, '当前上下文不支持交互切换供应商。');
        return { exit: false };
      }
      await ctx.switchProvider(command.slice(1));
      return { exit: false };
    }

    case '/provider':
    case '/api': {
      if (arg === 'list') {
        heading(ctx.io, '支持的模型供应商（OpenAI 兼容）');
        for (const preset of PROVIDER_PRESETS) {
          const urlPart = preset.baseUrl ? preset.baseUrl : '自定义 Base URL';
          info(ctx.io, `  ${preset.id.padEnd(12)} ${preset.name} · ${urlPart} · 环境变量 ${preset.envKey}`);
        }
        dim(ctx.io, '直接输入 /provider <名称>（如 /provider nvidia、/local、/llamacpp、/ollama、/vllm、/sglang）可一步切换。');
        return { exit: false };
      }
      if (!ctx.switchProvider) {
        warn(ctx.io, '当前上下文不支持交互切换供应商。');
        return { exit: false };
      }
      await ctx.switchProvider(arg || undefined);
      return { exit: false };
    }

    case '/update':
    case '/upgrade':
    case '/更新':
      if (ctx.runUpdate) {
        await ctx.runUpdate(rest, signal);
      } else {
        await runSelfUpdate({ io: ctx.io, args: rest, signal });
      }
      return { exit: false };

    case '/uninstall':
      await printUninstallGuide(ctx.io, { cleanCache: true });
      return { exit: false };

    case '/file': {
      const translateFile = ctx.turnCtx?.translateFile;
      if (!translateFile) {
        warn(ctx.io, '当前上下文未启用文件翻译。');
        return { exit: false };
      }
      const rawArgs = trimmed.slice(command.length).trim();
      if (!rawArgs) {
        warn(ctx.io, '用法：/file <文件路径> [方向指令]，例如 /file README.md /翻译成英文');
        return { exit: false };
      }
      const quoted = /^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+([\s\S]+))?$/.exec(rawArgs);
      const filePath = (quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? '').trim();
      const extraInstruction = (quoted?.[4] ?? '').trim();
      if (!filePath) {
        warn(ctx.io, '请提供有效的文件路径。');
        return { exit: false };
      }
      await translateFile([{ raw: filePath, path: filePath }], extraInstruction, signal);
      return { exit: false };
    }

    default: {
      // Fall back to Chinese / natural-language slash directives (e.g. /汉译英, /英译汉, /中英互译, /再正式一点, /润色, /重译).
      const body = trimmed.slice(1).trim();
      const slashIntent = parseSlashIntent(body);
      if (slashIntent) {
        const turnCtx: TurnContext = ctx.turnCtx ?? {
          io: ctx.io,
          session: ctx.session,
          service: {
            translate: async () => {
              throw new Error('当前上下文未绑定翻译服务');
            },
            review: async () => {
              throw new Error('当前上下文未绑定翻译服务');
            },
            revise: async () => {
              throw new Error('当前上下文未绑定翻译服务');
            },
          } as unknown as TurnContext['service'],
          savePrefs: ctx.savePrefs ?? (async () => {}),
        };
        await executeSlashIntent(slashIntent, turnCtx, signal);
        return { exit: false };
      }
      warn(ctx.io, `未知命令 ${command}，输入 /help 查看可用命令。`);
      return { exit: false };
    }
  }
}
