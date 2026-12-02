import { describe, expect, it, vi } from 'vitest';
import { handleSlashCommand, type CommandContext } from '../src/commands.js';
import { DEFAULT_PREFERENCES } from '../src/config.js';
import { Session } from '../src/session.js';
import { createIO } from '../src/ui.js';
import { memoryStream } from './helpers.js';

function makeContext(overrides: Partial<CommandContext> = {}) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const io = createIO(stdout, stderr, false);
  const session = new Session({ ...DEFAULT_PREFERENCES, model: 'test/model', targetLanguage: 'ja' });
  const ctx: CommandContext = {
    io,
    session,
    catalog: { peek: async () => ({ fetchedAt: Date.now(), count: 42 }) } as unknown as CommandContext['catalog'],
    probes: { get: async () => ({ status: 'verified', at: Date.now(), latencyMs: 320 }) } as unknown as CommandContext['probes'],
    selectModel: vi.fn(async () => 'new/model'),
    retestModel: vi.fn(async () => ({ status: 'verified', at: Date.now() })),
    apiKeyPresent: true,
    ...overrides,
  };
  return { ctx, stdout, stderr, session };
}

describe('/exit', () => {
  it('signals exit for /exit and /quit', async () => {
    const { ctx } = makeContext();
    expect(await handleSlashCommand('/exit', ctx)).toEqual({ exit: true });
    expect(await handleSlashCommand('/quit', ctx)).toEqual({ exit: true });
  });
});

describe('/help', () => {
  it('lists natural language examples and slash commands without network calls', async () => {
    const { ctx, stderr } = makeContext();
    expect(await handleSlashCommand('/help', ctx)).toEqual({ exit: false });
    const text = stderr.text();
    expect(text).toContain('再正式一点');
    expect(text).toContain('/model');
    expect(text).toContain('/clear');
    expect(text).toContain('/update');
    expect(text).toContain('隐私');
    expect(ctx.selectModel).not.toHaveBeenCalled();
  });
});

describe('/clear', () => {
  it('drops conversation turns but keeps preferences', async () => {
    const { ctx, session } = makeContext();
    session.record({ source: 'Hello', translation: 'こんにちは', targetLanguage: 'ja', at: Date.now() });
    await handleSlashCommand('/clear', ctx);
    expect(session.turns).toHaveLength(0);
    expect(session.prefs.targetLanguage).toBe('ja');
    expect(session.prefs.model).toBe('test/model');
  });
});

describe('/status', () => {
  it('reports model, languages, style and cache without translating', async () => {
    const { ctx, stderr, session } = makeContext();
    session.prefs.preserve = ['保留变量名'];
    await handleSlashCommand('/status', ctx);
    const text = stderr.text();
    expect(text).toContain('test/model');
    expect(text).toContain('已验证');
    expect(text).toContain('日语');
    expect(text).toContain('保留变量名');
    expect(text).toContain('42 个模型');
    expect(text).toContain('全新纯会话态');
    expect(text).toContain('已配置 API Key');
    expect(ctx.selectModel).not.toHaveBeenCalled();
  });

  it('shows unverified when there is no probe record', async () => {
    const { ctx, stderr } = makeContext({
      probes: { get: async () => null } as unknown as CommandContext['probes'],
    });
    await handleSlashCommand('/status', ctx);
    expect(stderr.text()).toContain('未验证');
  });
});

describe('/model', () => {
  it('opens the selector', async () => {
    const { ctx } = makeContext();
    await handleSlashCommand('/model', ctx);
    expect(ctx.selectModel).toHaveBeenCalledWith({ refresh: false });
  });

  it('forces a refresh with /model refresh', async () => {
    const { ctx } = makeContext();
    await handleSlashCommand('/model refresh', ctx);
    expect(ctx.selectModel).toHaveBeenCalledWith({ refresh: true });
  });

  it('retests the current model with /model test', async () => {
    const { ctx } = makeContext();
    await handleSlashCommand('/model test', ctx);
    expect(ctx.retestModel).toHaveBeenCalledOnce();
    expect(ctx.selectModel).not.toHaveBeenCalled();
  });
});

describe('/preset', () => {
  it('lists built-in presets', async () => {
    const { ctx, stderr } = makeContext();
    await handleSlashCommand('/preset', ctx);
    expect(stderr.text()).toContain('formal');
    expect(stderr.text()).toContain('casual');
    expect(stderr.text()).toContain('literal');
  });

  it('applies a built-in preset to the session', async () => {
    const { ctx, session, stderr } = makeContext();
    await handleSlashCommand('/preset formal', ctx);
    expect(session.prefs.style.register).toBe('formal');
    expect(stderr.text()).toContain('已应用文体预设');
  });

  it('saves the current style as a custom preset', async () => {
    const savePrefs = vi.fn(async () => {});
    const { ctx, session, stderr } = makeContext({ savePrefs });
    session.prefs.style = { register: 'casual', literalness: 'free', extra: ['轻松'] };
    await handleSlashCommand('/preset save friendly', ctx);
    expect(session.prefs.presets?.friendly).toEqual(session.prefs.style);
    expect(savePrefs).toHaveBeenCalledOnce();
    expect(stderr.text()).toContain('已保存文体预设');
  });

  it('warns about unknown presets', async () => {
    const { ctx, stderr } = makeContext();
    await handleSlashCommand('/preset missing', ctx);
    expect(stderr.text()).toContain('未知预设');
  });
});

describe('unknown commands', () => {
  it('warns instead of translating', async () => {
    const { ctx, stderr, stdout } = makeContext();
    expect(await handleSlashCommand('/nope', ctx)).toEqual({ exit: false });
    expect(stderr.text()).toContain('未知命令');
    expect(stdout.text()).toBe('');
  });
});

describe('/to, /lang and /swap', () => {
  it('switches target language or auto-pair via /to', async () => {
    const { ctx, session, stderr } = makeContext();
    await handleSlashCommand('/to en', ctx);
    expect(session.prefs.targetLanguage).toBe('en');
    expect(session.prefs.autoPair).toBeNull();

    await handleSlashCommand('/to auto', ctx);
    expect(session.prefs.autoPair).toEqual(['zh', 'en']);
    expect(stderr.text()).toContain('中英自动互译');
  });

  it('switches explicit pair, bidirectional pair, and shorthand via /lang', async () => {
    const { ctx, session } = makeContext();
    await handleSlashCommand('/lang zh-en', ctx);
    expect(session.prefs.sourceLanguage).toBe('zh');
    expect(session.prefs.targetLanguage).toBe('en');
    expect(session.prefs.autoPair).toBeNull();

    await handleSlashCommand('/lang 英译汉', ctx);
    expect(session.prefs.sourceLanguage).toBe('en');
    expect(session.prefs.targetLanguage).toBe('zh');

    await handleSlashCommand('/lang zh<->ja', ctx);
    expect(session.prefs.autoPair).toEqual(['zh', 'ja']);

    await handleSlashCommand('/lang auto', ctx);
    expect(session.prefs.autoPair).toEqual(['zh', 'en']);
  });

  it('swaps unidirectional source and target via /swap', async () => {
    const { ctx, session, stderr } = makeContext();
    await handleSlashCommand('/lang zh-en', ctx);
    await handleSlashCommand('/swap', ctx);
    expect(session.prefs.sourceLanguage).toBe('en');
    expect(session.prefs.targetLanguage).toBe('zh');
    expect(stderr.text()).toContain('英文 → 中文');
  });

  it('handles Chinese natural-language slash commands like /汉译英, /英译汉, /中英互译, /反过来', async () => {
    const { ctx, session, stderr } = makeContext();

    await handleSlashCommand('/汉译英', ctx);
    expect(session.prefs.sourceLanguage).toBe('zh');
    expect(session.prefs.targetLanguage).toBe('en');
    expect(session.prefs.autoPair).toBeNull();

    await handleSlashCommand('/英译汉', ctx);
    expect(session.prefs.sourceLanguage).toBe('en');
    expect(session.prefs.targetLanguage).toBe('zh');

    await handleSlashCommand('/反过来', ctx);
    expect(session.prefs.sourceLanguage).toBe('zh');
    expect(session.prefs.targetLanguage).toBe('en');

    await handleSlashCommand('/中英互译', ctx);
    expect(session.prefs.autoPair).toEqual(['zh', 'en']);

    await handleSlashCommand('/日语', ctx);
    expect(session.prefs.targetLanguage).toBe('ja');
    expect(session.prefs.autoPair).toBeNull();

    expect(stderr.text()).toContain('中文 → 英文');
    expect(stderr.text()).toContain('英文 → 中文');
    expect(stderr.text()).toContain('中英自动互译');
  });

  it('lists providers via /provider list, invokes switchProvider via /provider, and shows uninstall guide via /uninstall', async () => {
    const switchProvider = vi.fn(async () => true);
    const { ctx, stderr } = makeContext({ switchProvider });

    await handleSlashCommand('/provider list', ctx);
    expect(stderr.text()).toContain('deepseek');
    expect(stderr.text()).toContain('custom');

    await handleSlashCommand('/provider', ctx);
    expect(switchProvider).toHaveBeenCalledOnce();

    await handleSlashCommand('/uninstall', ctx);
    expect(stderr.text()).toContain('npm uninstall -g @haji-mi/fy-ai-cli');
  });

  it('routes /update, /upgrade, and /更新 to runUpdate handler', async () => {
    const runUpdate = vi.fn(async () => {});
    const { ctx } = makeContext({ runUpdate });

    await handleSlashCommand('/update', ctx);
    await handleSlashCommand('/upgrade check', ctx);
    await handleSlashCommand('/更新 --force', ctx);

    expect(runUpdate).toHaveBeenNthCalledWith(1, [], undefined);
    expect(runUpdate).toHaveBeenNthCalledWith(2, ['check'], undefined);
    expect(runUpdate).toHaveBeenNthCalledWith(3, ['--force'], undefined);
  });

  it('copies the latest translation via /copy and toggles sliding context via /context', async () => {
    const copied: string[] = [];
    const { ctx, session, stderr } = makeContext({
      writeClipboard: async (text) => {
        copied.push(text);
      },
    });

    await handleSlashCommand('/copy', ctx);
    expect(copied).toEqual([]);
    expect(stderr.text()).toContain('还没有可复制的译文');

    session.record({ source: 'Hello', translation: '你好世界', targetLanguage: 'zh', at: Date.now() });
    await handleSlashCommand('/cp', ctx);
    expect(copied).toEqual(['你好世界']);
    expect(stderr.text()).toContain('已复制最新译文到剪贴板');

    await handleSlashCommand('/context off', ctx);
    expect(session.prefs.contextWindow).toBe(false);
    await handleSlashCommand('/context on', ctx);
    expect(session.prefs.contextWindow).toBe(true);
  });

  it('supports one-line /hy, /nvidia, /provider <name> and /model <query> shortcuts', async () => {
    const switchProvider = vi.fn(async (_targetId?: string) => true);
    const selectModel = vi.fn(async () => 'qwen/qwen2.5');
    const { ctx } = makeContext({ switchProvider, selectModel });

    await handleSlashCommand('/hy', ctx);
    await handleSlashCommand('/nvidia', ctx);
    await handleSlashCommand('/provider deepseek', ctx);
    await handleSlashCommand('/model qwen', ctx);

    expect(switchProvider).toHaveBeenNthCalledWith(1, 'local');
    expect(switchProvider).toHaveBeenNthCalledWith(2, 'nvidia');
    expect(switchProvider).toHaveBeenNthCalledWith(3, 'deepseek');
    expect(selectModel).toHaveBeenCalledWith({ query: 'qwen' });
  });

  it('dispatches /local, /llamacpp, /lmstudio, /ollama, /vllm and /sglang to switchProvider', async () => {
    const switchProvider = vi.fn(async (_targetId?: string) => true);
    const { ctx } = makeContext({ switchProvider });

    await handleSlashCommand('/local', ctx);
    await handleSlashCommand('/llamacpp', ctx);
    await handleSlashCommand('/llama', ctx);
    await handleSlashCommand('/lmstudio', ctx);
    await handleSlashCommand('/ollama', ctx);
    await handleSlashCommand('/vllm', ctx);
    await handleSlashCommand('/sglang', ctx);

    expect(switchProvider.mock.calls.map((c) => c[0])).toEqual([
      'local',
      'llamacpp',
      'llamacpp',
      'lmstudio',
      'ollama',
      'vllm',
      'sglang',
    ]);
  });
});