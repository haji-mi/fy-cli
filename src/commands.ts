import { describeStyle, resolveStylePreset, STYLE_PRESETS, type Preferences } from './config.js';
import { languageLabel } from './languages.js';
import { STATUS_LABELS, type ModelCatalog, type ProbeStore } from './models.js';
import type { Session } from './session.js';
import { dim, heading, info, success, warn, type IO } from './ui.js';

export interface CommandContext {
  io: IO;
  session: Session;
  catalog: ModelCatalog;
  probes: ProbeStore;
  selectModel: (options?: { refresh?: boolean }) => Promise<string | null>;
  retestModel: () => Promise<unknown>;
  apiKeyPresent: boolean;
  apiMode?: 'nvidia' | 'project';
  savePrefs?: (prefs: Preferences) => Promise<void>;
}

export interface CommandResult {
  exit: boolean;
}

const HELP_LINES = [
  '直接输入文本即可翻译，也可以用自然语言下指令：',
  '  Hello, how are you?        翻译成当前默认语言',
  '  翻译成日语                  切换本次会话目标语言',
  '  从日语翻译成中文             同时指定源语言和目标语言',
  '  再正式一点 / 更口语化一些     调整文体并重译上一段',
  '  直译一点 / 意译一点          调整直译程度',
  '  润色一下 / 换个说法          基于上一版译文修改',
  '  重新翻译 / 重新翻译成英文     重译上一段原文',
  '  保留代码和变量名不翻译        添加保留规则',
  '  以后默认翻译成英文           更新当前会话默认目标语言（全新启动模式下仅本次生效）',
  '',
  '斜杠命令（不消耗翻译请求）：',
  '  /model            从本次可连通模型中搜索并切换',
  '  /model refresh    重新拉取并测试模型连通性（仅保留可连通模型）',
  '  /model test       重新测试当前模型连通性',
  '  /preset           列出文体预设',
  '  /preset <名称>    应用文体预设',
  '  /preset save <名称> 将当前文体保存为本次会话预设',
  '  /status           查看模型、语言、文体与可连通模型状态',
  '  /clear            清空当前会话上下文',
  '  /help             显示本帮助',
  '  /exit             退出（Ctrl+D 同样退出）',
  '',
  '隐私与状态：每次终端启动均为全新状态，不读写本地配置与模型缓存；原文会发送到翻译服务，个人 API Key 仅从环境变量读取。',
];

async function showStatus(ctx: CommandContext): Promise<void> {
  const { session, io } = ctx;
  const prefs = session.prefs;
  const model = prefs.model;
  const record = model ? await ctx.probes.get(model) : null;
  const cached = await ctx.catalog.peek();

  heading(io, 'fy 状态');
  info(io, `模型：${model ?? '未选择'}${record ? `（${STATUS_LABELS[record.status]}${record.latencyMs !== undefined ? ` · ${record.latencyMs}ms` : ''}）` : `（${STATUS_LABELS.unverified}）`}`);
  if (record?.detail) dim(io, `  探测详情：${record.detail}`);
  info(io, `目标语言：${languageLabel(prefs.targetLanguage)}    源语言：${languageLabel(prefs.sourceLanguage)}`);
  info(io, `文体：${describeStyle(prefs.style)}`);
  info(io, `保留规则：${prefs.preserve.length === 0 ? '无' : prefs.preserve.join('；')}`);
  info(io, `会话上下文：${session.turns.length} 轮（/clear 可清空）`);
  info(io, `API：${ctx.apiMode === 'project' ? '项目在线翻译服务（密钥由服务端管理）' : ctx.apiKeyPresent ? 'NVIDIA API（NVIDIA_API_KEY）' : '未配置'}`);
  info(io, `本次可连通模型：${cached ? `${cached.count} 个模型 · ${new Date(cached.fetchedAt).toLocaleString()}` : '未检测'}`);
  dim(io, '会话状态：全新纯会话态（每次启动自动重置，不读写本地配置与缓存）');
}

export async function handleSlashCommand(line: string, ctx: CommandContext): Promise<CommandResult> {
  const [command, ...rest] = line.trim().split(/\s+/);
  const arg = (rest[0] ?? '').toLowerCase();

  switch (command) {
    case '/exit':
    case '/quit':
      return { exit: true };

    case '/help':
    case '/?':
      for (const helpLine of HELP_LINES) info(ctx.io, helpLine);
      return { exit: false };

    case '/clear':
      ctx.session.clear();
      success(ctx.io, '已清空当前会话上下文（默认语言与保留规则保持不变）');
      return { exit: false };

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
      const selected = await ctx.selectModel({ refresh: arg === 'refresh' });
      if (!selected) dim(ctx.io, '未更改模型。');
      return { exit: false };
    }

    default:
      warn(ctx.io, `未知命令 ${command}，输入 /help 查看可用命令。`);
      return { exit: false };
  }
}