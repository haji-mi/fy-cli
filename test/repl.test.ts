import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, type Preferences } from '../src/config.js';
import { NvidiaClient, type FetchLike } from '../src/nvidia.js';
import { runRepl } from '../src/repl.js';
import { Session } from '../src/session.js';
import { TranslationService } from '../src/translate.js';
import type { TurnContext } from '../src/turn.js';
import type { FileReference } from '../src/fileRef.js';
import type { CommandContext } from '../src/commands.js';
import { createIO } from '../src/ui.js';
import { chatResponse, fakeStdin, jsonResponse, memoryStream, recordingSleep } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';

function harness(fetchImpl: FetchLike, prefs: Partial<Preferences> = {}, translateFile?: TurnContext['translateFile']) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const io = createIO(stdout, stderr, false);
  const client = new NvidiaClient({ apiKey: KEY, fetchImpl, sleep: recordingSleep().sleep, retry: { maxRetries: 0 } });
  const session = new Session({ ...DEFAULT_PREFERENCES, model: 'test/model', ...prefs });
  const input = fakeStdin(false);
  const saved: Preferences[] = [];
  const commands: CommandContext = {
    io,
    session,
    catalog: { peek: async () => null } as unknown as CommandContext['catalog'],
    probes: { get: async () => null } as unknown as CommandContext['probes'],
    selectModel: vi.fn(async () => null),
    retestModel: vi.fn(async () => null),
    apiKeyPresent: true,
  };
  const done = runRepl({
    io,
    session,
    service: new TranslationService(client),
    commands,
    savePrefs: async (next) => {
      saved.push(JSON.parse(JSON.stringify(next)) as Preferences);
    },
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
    calls.push(JSON.parse(String(init.body)) as Record<string, unknown>);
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
    expect(h.stderr.text()).toContain('fy · NVIDIA AI 翻译');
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
    h.input.write('@doc.md 翻译成日语\n');
    await vi.waitFor(() => expect(translateFile).toHaveBeenCalledOnce());
    expect(translateFile.mock.calls[0]?.[0]).toEqual([{ raw: '@doc.md', path: 'doc.md' }]);
    expect(translateFile.mock.calls[0]?.[1]).toBe('翻译成日语');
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

describe('REPL multi-turn behaviour', () => {
  it('re-translates the last source when the style changes', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('再正式一点\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const system = (calls[1]?.messages as { content: string }[])[0]?.content ?? '';
    expect(system).toContain('正式');
    expect((calls[1]?.messages as { content: string }[])[1]?.content).toContain('Hello');
    expect(h.session.prefs.style.register).toBe('formal');
    h.input.write('/exit\n');
    await h.done;
  });

  it('switches target language and re-translates', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('改成英文\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(h.session.prefs.targetLanguage).toBe('en');
    expect((calls[1]?.messages as { content: string }[])[0]?.content).toContain('英文');
    h.input.write('/exit\n');
    await h.done;
  });

  it('persists the default language without re-translating', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('以后默认翻译成英文\n');
    await vi.waitFor(() => expect(h.saved).toHaveLength(1));
    expect(h.saved[0]?.targetLanguage).toBe('en');
    expect(calls).toHaveLength(1);
    h.input.write('/exit\n');
    await h.done;
  });

  it('revises the previous translation', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('Hello\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    h.input.write('润色一下\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    const user = (calls[1]?.messages as { content: string }[])[1]?.content ?? '';
    expect(user).toContain('<previous_translation>\n你好\n</previous_translation>');
    expect(user).toContain('<instruction>\n润色一下\n</instruction>');
    h.input.write('/exit\n');
    await h.done;
  });

  it('warns when there is nothing to revise', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl);
    h.input.write('再正式一点\n');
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

  it('switches cleanly between 汉译英 and 英译汉 without translating the command or mis-retranslating', async () => {
    const { calls, fetchImpl } = bodies();
    const h = harness(fetchImpl, { autoPair: ['zh', 'en'] });

    // Say "汉译英" directly — must NOT send a translation request ("Chinese to English").
    h.input.write('汉译英\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('中文 → 英文'));
    expect(calls).toHaveLength(0);
    expect(h.session.prefs.sourceLanguage).toBe('zh');
    expect(h.session.prefs.targetLanguage).toBe('en');
    expect(h.session.prefs.autoPair).toBeNull();

    // Translate Chinese text under 汉译英.
    h.input.write('你好世界\n');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect((calls[0]?.messages as { content: string }[])[0]?.content).toContain('英文');

    // Switch to 英译汉 to prepare for upcoming English input — must NOT retranslate previous Chinese text into Chinese!
    h.input.write('切换成英译汉\n');
    await vi.waitFor(() => expect(h.stderr.text()).toContain('英文 → 中文'));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toHaveLength(1);
    expect(h.session.prefs.sourceLanguage).toBe('en');
    expect(h.session.prefs.targetLanguage).toBe('zh');

    // Now translate English input.
    h.input.write('Good morning\n');
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]?.messages as { content: string }[])[0]?.content).toContain('中文');

    // Switch back to bidirectional auto-pair.
    h.input.write('中英互译\n');
    await vi.waitFor(() => expect(h.session.prefs.autoPair).toEqual(['zh', 'en']));
    expect(calls).toHaveLength(2);

    h.input.write('/exit\n');
    await h.done;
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
});