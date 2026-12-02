import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, type Preferences } from '../src/config.js';
import { NvidiaClient, type FetchLike } from '../src/nvidia.js';
import { completeSlashInput, runRepl } from '../src/repl.js';
import { Session } from '../src/session.js';
import { TranslationService } from '../src/translate.js';
import type { TurnContext } from '../src/turn.js';
import type { FileReference } from '../src/fileRef.js';
import type { CommandContext } from '../src/commands.js';
import { createIO } from '../src/ui.js';
import { chatResponse, fakeStdin, jsonResponse, memoryStream, recordingSleep, sseChatResponse } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';

function harness(fetchImpl: FetchLike, prefs: Partial<Preferences> = {}, translateFile?: TurnContext['translateFile']) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const io = createIO(stdout, stderr, false);
  const client = new NvidiaClient({ apiKey: KEY, fetchImpl, sleep: recordingSleep().sleep, retry: { maxRetries: 0 } });
  const session = new Session({ ...DEFAULT_PREFERENCES, model: 'test/model', ...prefs });
  const input = fakeStdin(false);
  const saved: Preferences[] = [];
  const savePrefs = async (next: Preferences) => {
    saved.push(JSON.parse(JSON.stringify(next)) as Preferences);
  };
  const commands: CommandContext = {
    io,
    session,
    catalog: { peek: async () => null } as unknown as CommandContext['catalog'],
    probes: { get: async () => null } as unknown as CommandContext['probes'],
    selectModel: vi.fn(async () => null),
    retestModel: vi.fn(async () => null),
    apiKeyPresent: true,
    savePrefs,
  };
  const done = runRepl({
    io,
    session,
    service: new TranslationService(client),
    commands,
    savePrefs,
    input,
    pasteWindowMs: 5,
    secrets: [KEY],
    translateFile,
  });
  return { stdout, stderr, session, input, done, saved, commands };
}

function bodies(): { calls: Record<string, unknown>[]; fetchImpl: FetchLike } {
  const calls: Record<string, unknown>[] = [];
  const fetchImpl: FetchLike = async (_url, init) => {
    const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push(parsed);
    const system = ((parsed.messages as { content: string }[])?.[0]?.content ?? '');
    if (system.includes('翻译成 英文 (English, en)')) return chatResponse('Hello');
    return chatResponse('你好');
  };
  return { calls, fetchImpl };
}

describe('REPL basics', () => {
  it('prints only the translation to stdout', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello, how are you?\n');
    await vi.waitFor(() => expect(h.stdout.text()).toBe('你好\n'));
    expect(h.stderr.text()).toContain('fy · AI 翻译');
    expect(calls).toHaveLength(1);
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
  });

  it('processes initial text before the loop', async () => {
    const { calls, fetchImpl } = bodies();
    const stdout = memoryStream();
    const stderr = memoryStream();
    const io = createIO(stdout, stderr, false);
    const client = new NvidiaClient({ apiKey: KEY, fetchImpl });
    const session = new Session({ ...DEFAULT_PREFERENCES, model: 'test/model' });
    const input = fakeStdin(false);
    const done = runRepl({
      io,
      session,
      service: new TranslationService(client),
      commands: {
        io,
        session,
        catalog: { peek: async () => null } as unknown as CommandContext['catalog'],
        probes: { get: async () => null } as unknown as CommandContext['probes'],
        selectModel: async () => null,
        retestModel: async () => null,
        apiKeyPresent: true,
      },
      savePrefs: async () => {},
      input,
      initialText: 'Hello',
      pasteWindowMs: 5,
    });
    await vi.waitFor(() => expect(stdout.text()).toBe('你好\n'));
    expect(calls).toHaveLength(1);
    input.write('/exit\n');
    expect(await done).toBe(0);
  });

  it('joins a multi-line paste into one request', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('first line\nsecond line\nthird line\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const messages = calls[0]?.messages as { content: string }[];
    expect(messages[1]?.content).toContain('first line\nsecond line\nthird line');
    h.input.write('/exit\n');
    await h.done;
  });

  it('ignores blank lines', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('\n   \n');
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('routes @file input to the file translation handler', async () => {
    const { fetchImpl } = bodies();
    const translateFile = vi.fn(async (_refs: FileReference[], _instruction: string) => {});
    const h = harness(fetchImpl, {}, translateFile);
    h.input.write('@doc.md /翻译成日语\n');
    await vi.waitFor(() => expect(translateFile).toHaveBeenCalledOnce());
    expect(translateFile.mock.calls[0]?.[0]).toEqual([{ raw: '@doc.md', path: 'doc.md' }]);
    expect(translateFile.mock.calls[0]?.[1]).toBe('/翻译成日语');
    h.input.write('/exit\n');
    await h.done;
  });

  it('translates prose containing @mentions, decorators or @user.name without hijacking as file mode', async () => {
    const { calls, fetchImpl } = bodies();
    const translateFile = vi.fn(async (_refs: FileReference[], _instruction: string) => {});
    const h = harness(fetchImpl, {}, translateFile);
    h.input.write('Thanks @alice and @john.doe for installing @haji-mi/fy-ai-cli!\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(translateFile).not.toHaveBeenCalled();
    h.input.write('/exit\n');
    await h.done;
  });

  it('exits on EOF', async () => {
    const { fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.end();
    expect(await h.done).toBe(0);
  });

  it('executes consecutive slash commands separately instead of merging them as a paste', async () => {
    const { fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('/status\n/exit\n');
    expect(await h.done).toBe(0);
    expect(h.stderr.text()).toContain('fy 状态');
  });
});

describe('REPL multi-turn & slash directive behaviour', () => {
  it('re-translates the last source when style changes via slash directive', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('/再正式一点\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const system = (calls[1]?.messages as { content: string }[])[0]?.content ?? '';
    expect(system).toContain('正式');
    expect((calls[1]?.messages as { content: string }[])[1]?.content).toContain('Hello');
    expect(h.session.prefs.style.register).toBe('formal');
    h.input.write('/exit\n');
    await h.done;
  });

  it('switches direction cleanly via /汉译英 and /英译汉 without firing extra requests, and translates plain 汉译英 verbatim', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl, { autoPair: ['zh', 'en'] });

    // Non-slash "汉译英" is treated strictly as text to translate (no collision).
    h.input.write('汉译英\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0]?.messages as { content: string }[])[0]?.content).toContain('英文');
    expect((calls[0]?.messages as { content: string }[])[1]?.content).toContain('汉译英');

    // Leading slash "/汉译英" switches direction with 0 translation calls.
    h.input.write('/汉译英\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('中文 → 英文'));
    expect(calls).toHaveLength(1);
    expect(h.session.prefs.sourceLanguage).toBe('zh');
    expect(h.session.prefs.targetLanguage).toBe('en');
    expect(h.session.prefs.autoPair).toBeNull();

    // "/英译汉" switches direction immediately with 0 extra translation calls.
    h.input.write('/英译汉\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('英文 → 中文'));
    expect(calls).toHaveLength(1);
    expect(h.session.prefs.sourceLanguage).toBe('en');
    expect(h.session.prefs.targetLanguage).toBe('zh');

    // "/中英互译" returns to bidirectional auto-pair.
    h.input.write('/中英互译\n');
    await vi.waitFor(() => expect(h.session.prefs.autoPair).toEqual(['zh', 'en']));
    expect(calls).toHaveLength(1);

    h.input.write('/exit\n');
    await h.done;
  });

  it('switches target via /改成英文 and retranslates only when asked via /重译', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    h.input.write('/改成英文\n');
    await vi.waitFor(() => expect(h.session.prefs.targetLanguage).toBe('en'));
    expect(calls).toHaveLength(1);

    h.input.write('/重译\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]?.messages as { content: string }[])[0]?.content).toContain('英文');

    h.input.write('/exit\n');
    await h.done;
  });

  it('handles /以后默认翻译成英文 without re-translating', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('/以后默认翻译成英文\n');
    await vi.waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0]?.targetLanguage).toBe('en');
    expect(calls).toHaveLength(1);
    h.input.write('/exit\n');
    await h.done;
  });

  it('revises the previous translation via /润色一下', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('/润色一下\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const user = (calls[1]?.messages as { content: string }[])[1]?.content ?? '';
    expect(user).toContain('<previous_translation>\n你好\n</previous_translation>');
    expect(user).toContain('<instruction>\n润色一下\n</instruction>');
    h.input.write('/exit\n');
    await h.done;
  });

  it('adjusts style without translating when there is no prior turn', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('/再正式一点\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('文体已调整'));
    expect(calls).toHaveLength(0);
    h.input.write('/exit\n');
    await h.done;
  });

  it('clears context with /clear', async () => {
    const { fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(h.session.turns).toHaveLength(1));
    h.input.write('/clear\n');
    await vi.waitFor(() => expect(h.session.turns).toHaveLength(0));
    h.input.write('/exit\n');
    await h.done;
  });

  it('keeps only a bounded number of turns', async () => {
    const { fetchImpl } = bodies();
    const h = harness(fetchImpl);
    for (let i = 0; i < 9; i += 1) {
      h.input.write(`text ${i}\n`);
      await vi.waitFor(() => expect(h.session.last?.source).toBe(`text ${i}`));
    }
    expect(h.session.turns).toHaveLength(6);
    expect(h.session.last?.source).toBe('text 8');
    h.input.write('/exit\n');
    await h.done;
  });

  it('auto-translates Chinese to English and English to Chinese in auto-pair mode', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl, { autoPair: ['zh', 'en'] });

    h.input.write('Hello, how are you?\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0]?.messages as { content: string }[])[0]?.content).toContain('中文');

    h.input.write('今天天气很好，我想喝一杯茶。\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]?.messages as { content: string }[])[0]?.content).toContain('英文');

    h.input.write('/exit\n');
    await h.done;
  });

  it('visually separates source/translation within a turn and adds dividers between turns while keeping stdout clean', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl, { autoPair: ['zh', 'en'] });

    h.input.write('Hello, how are you?\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    h.input.write('/润色一下\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    h.input.write('/exit\n');
    expect(await h.done).toBe(0);

    // stdout must remain strictly pure translations
    expect(h.stdout.text()).toBe('你好\n你好\n');

    // stderr must contain source/translation section markers and inter-turn dividers
    const err = h.stderr.text();
    expect(err).toContain('▸ 译文（英→中）');
    expect(err).toContain('▸ 原文');
    expect(err).toContain('Hello, how are you?');
    expect(err).toContain('┄'.repeat(20));
    const dividerCount = err.split('─'.repeat(20)).length - 1;
    // Banner divider + turn 1 divider + turn 2 divider = at least 3
    expect(dividerCount).toBeGreaterThanOrEqual(3);
  });
});

describe('REPL error handling', () => {
  it('reports API errors and keeps the session alive', async () => {
    let calls = 0;
    const h = harness(async () => {
      calls += 1;
      return calls === 1 ? jsonResponse({ error: 'unauthorized' }, 401) : chatResponse('你好');
    });
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('401'));
    expect(h.stderr.text()).not.toContain(KEY);
    h.input.write('Hello again\n');
    await vi.waitFor(() => expect(h.stdout.text()).toBe('你好\n'));
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
  });

  it('suggests /model when the model is gone', async () => {
    const h = harness(async () => jsonResponse({}, 404));
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('可运行 /model'));
    expect(h.stderr.text()).not.toContain(KEY);
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
  });

  it('streams SSE tokens live in TTY interactive sessions', async () => {
    const stdout = memoryStream();
    const stderr = memoryStream();
    const io = createIO(stdout, stderr, true);
    const input = fakeStdin(true);
    const prefs: Preferences = {
      ...DEFAULT_PREFERENCES,
      model: 'test/model',
      targetLanguage: 'zh',
      autoPair: ['zh', 'en'],
      onboarded: true,
    };
    const client = new NvidiaClient({
      apiKey: KEY,
      fetchImpl: async () => sseChatResponse(['你', '好', '，世界']),
      sleep: recordingSleep().sleep,
      retry: { maxRetries: 0 },
    });
    const session = new Session(prefs);
    const done = runRepl({
      io,
      session,
      service: new TranslationService(client),
      commands: {
        io,
        session,
        catalog: { peek: async () => null } as unknown as CommandContext['catalog'],
        probes: { get: async () => null } as unknown as CommandContext['probes'],
        selectModel: async () => null,
        retestModel: async () => null,
        apiKeyPresent: true,
      },
      savePrefs: async () => {},
      input,
      pasteWindowMs: 5,
    });
    input.write('Hello world\n');
    await vi.waitFor(() => expect(stdout.text()).toContain('你好，世界\n'));
    input.write('/exit\n');
    expect(await done).toBe(0);
    expect(session.last?.translation).toBe('你好，世界');
  });

  it('provides slash command Tab completion and ignores plain text', () => {
    expect(completeSlashInput('hello')).toEqual([[], 'hello']);
    const [modelHits] = completeSlashInput('/mod');
    expect(modelHits).toContain('/model');
    expect(modelHits).toContain('/model refresh');
    expect(modelHits).toContain('/model test');
    const [ctxHits] = completeSlashInput('/con');
    expect(ctxHits).toContain('/context on');
    expect(ctxHits).toContain('/context off');
    const [updateHits] = completeSlashInput('/upd');
    expect(updateHits).toContain('/update');
    expect(updateHits).toContain('/update check');
    expect(updateHits).toContain('/update --force');
  });

  it('collects """ multiline blocks verbatim including leading slash lines', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('"""\n/etc/nginx/nginx.conf\nsecond line\n"""\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const messages = calls[0]?.messages as { content: string }[];
    expect(messages[1]?.content).toContain('/etc/nginx/nginx.conf\nsecond line');
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
  });

  it('routes /file command to translateFile with quoted paths and directives', async () => {
    const { fetchImpl } = bodies();
    const translateFile = vi.fn(async (_refs: FileReference[], _instruction: string) => {});
    const h = harness(fetchImpl, {}, translateFile);
    h.input.write('/file "my docs/a.md" /翻译成日语\n');
    await vi.waitFor(() => expect(translateFile).toHaveBeenCalledOnce());
    expect(translateFile.mock.calls[0]?.[0]).toEqual([{ raw: 'my docs/a.md', path: 'my docs/a.md' }]);
    expect(translateFile.mock.calls[0]?.[1]).toBe('/翻译成日语');
    h.input.write('/exit\n');
    expect(await h.done).toBe(0);
  });
});
