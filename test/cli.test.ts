import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PREFERENCES, loadPreferences, savePreferences } from '../src/config.js';
import { main } from '../src/cli.js';
import type { FetchLike } from '../src/nvidia.js';
import { VERSION } from '../src/version.js';
import { chatResponse, fakeStdin, jsonResponse, makeTmpDir, memoryStream } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';

let tmp: { dir: string; cleanup: () => Promise<void> };
let previousHome: string | undefined;

beforeEach(async () => {
  tmp = await makeTmpDir();
  previousHome = process.env.FY_CLI_HOME;
  process.env.FY_CLI_HOME = tmp.dir;
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.FY_CLI_HOME;
  else process.env.FY_CLI_HOME = previousHome;
  await tmp.cleanup();
});

interface RunOptions {
  fetchImpl?: FetchLike;
  stdin?: string;
  tty?: boolean;
  env?: Record<string, string | undefined>;
  interactiveOverride?: boolean;
  selectModelImpl?: () => Promise<string | null>;
  chooseTargetLanguage?: () => Promise<string>;
}

async function run(args: string[], options: RunOptions = {}) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const stdin = fakeStdin(options.tty ?? false);
  if (options.stdin !== undefined) stdin.write(options.stdin);
  if (!options.tty) stdin.end();
  const code = await main({
    argv: ['node', 'fy', ...args],
    env: { NVIDIA_API_KEY: KEY, ...options.env },
    stdout,
    stderr,
    stdin,
    fetchImpl: options.fetchImpl,
    interactiveOverride: options.interactiveOverride,
    selectModelImpl: options.selectModelImpl
      ? async () => options.selectModelImpl?.() ?? null
      : undefined,
    chooseTargetLanguage: options.chooseTargetLanguage,
  });
  return { code, out: stdout.text(), err: stderr.text() };
}

async function withModel(model = 'test/model') {
  await savePreferences({ ...DEFAULT_PREFERENCES, model, onboarded: true });
}

function okFetch(text = '你好'): FetchLike {
  return async () => chatResponse(text);
}

describe('startup arguments', () => {
  it('prints the version', async () => {
    const result = await run(['--version']);
    expect(result.code).toBe(0);
    expect(result.out.trim()).toBe(VERSION);
  });

  it('prints help without requiring a key', async () => {
    const result = await run(['--help'], { env: { NVIDIA_API_KEY: undefined } });
    expect(result.code).toBe(0);
    expect(result.out).toContain('--print');
    expect(result.out).toContain('--to');
  });

  it('rejects unknown options with the usage exit code', async () => {
    const result = await run(['--nope']);
    expect(result.code).toBe(2);
  });

  it('rejects invalid timeout values', async () => {
    await withModel();
    const result = await run(['-p', 'Hello', '--timeout', '5']);
    expect(result.code).toBe(2);
  });
});

describe('missing configuration', () => {
  it('uses the project API when no NVIDIA key is set', async () => {
    let requestUrl = '';
    let requestOrigin = '';
    const result = await run(['-p', 'Hello'], {
      env: { NVIDIA_API_KEY: undefined },
      fetchImpl: async (url, init) => {
        requestUrl = url;
        requestOrigin = new Headers(init.headers).get('origin') ?? '';
        return chatResponse('你好');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(result.err).toBe('');
    expect(requestUrl).toContain('/api/cli/chat');
    expect(requestOrigin).toBe('https://fy-translator-rotsdrhw6bt.qoder.zone');
  });

  it('asks for a model when none is configured', async () => {
    const result = await run(['-p', 'Hello'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('尚未选择模型');
  });

  it('rejects unknown languages', async () => {
    await withModel();
    const result = await run(['-p', 'Hello', '-t', 'klingon'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('无法识别目标语言');
  });
});

describe('print mode', () => {
  it('writes only the translation to stdout', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(result.err).toBe('');
  });

  it('accepts piped stdin without -p', async () => {
    await withModel();
    const result = await run([], { stdin: 'Hello\n', fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
  });

  it('accepts piped stdin with -p and -t', async () => {
    await withModel();
    let system = '';
    const result = await run(['-p', '-t', 'ja'], {
      stdin: 'Hello\n',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('こんにちは\n');
    expect(system).toContain('日语');
  });

  it('honours natural language instructions in -p', async () => {
    await withModel();
    let system = '';
    const result = await run(['-p', '翻译成日语：Hello'], {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.out).toBe('こんにちは\n');
    expect(system).toContain('日语');
  });

  it('persists a default-language instruction without translating', async () => {
    await withModel();
    const result = await run(['-p', '以后默认翻译成英文'], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('');
    expect((await loadPreferences()).targetLanguage).toBe('en');
  });

  it('applies a language instruction to piped text', async () => {
    await withModel();
    let system = '';
    const result = await run(['-p', '翻译成日语'], {
      stdin: 'Hello\n',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.out).toBe('こんにちは\n');
    expect(system).toContain('日语');
    expect((await loadPreferences()).targetLanguage).toBe('zh');
  });

  it('fails with usage code when there is no input', async () => {
    await withModel();
    const result = await run(['-p'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('没有可翻译的输入');
  });

  it('keeps warnings off stdout', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], { fetchImpl: okFetch('译文：你好') });
    expect(result.out).toBe('你好\n');
    expect(result.err).toContain('已移除');
  });

  it('uses -m to override the stored model', async () => {
    await withModel('stored/model');
    let model = '';
    await run(['-p', 'Hello', '-m', 'other/model'], {
      fetchImpl: async (_url, init) => {
        model = (JSON.parse(String(init.body)) as { model: string }).model;
        return chatResponse('你好');
      },
    });
    expect(model).toBe('other/model');
    expect((await loadPreferences()).model).toBe('stored/model');
  });
});

describe('print mode error codes', () => {
  it('maps auth failure to 3 and redacts the key', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], { fetchImpl: async () => new Response(`bad key ${KEY}`, { status: 401 }) });
    expect(result.code).toBe(3);
    expect(result.err).not.toContain(KEY);
    expect(result.out).toBe('');
  });

  it('maps a missing model to 6', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], { fetchImpl: async () => jsonResponse({}, 404) });
    expect(result.code).toBe(6);
  });

  it('maps exhausted rate limits to 4', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], {
      fetchImpl: async () => jsonResponse({}, 429, { 'retry-after': '0' }),
    });
    expect(result.code).toBe(4);
  }, 20_000);

  it('retries a transient network failure and succeeds', async () => {
    await withModel();
    let calls = 0;
    const result = await run(['-p', 'Hello'], {
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) throw new TypeError('fetch failed');
        return chatResponse('你好');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(result.err).toContain('重试');
  });

  it('maps empty model output to 7', async () => {
    await withModel();
    const result = await run(['-p', 'Hello'], { fetchImpl: okFetch('   ') });
    expect(result.code).toBe(7);
  });
});

describe('file mode', () => {
  it('translates an input file and keeps stdout clean', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '-o', outputPath], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('');
    expect(result.err).toContain('已写入');
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('uses a safe default output name', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'doc.md');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'doc.zh.md'), 'utf8')).toBe('你好');
  });

  it('accepts @file references in arguments and stdin', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const fromArg = await run([`@${inputPath}`], { fetchImpl: okFetch() });
    expect(fromArg.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'input.zh.txt'), 'utf8')).toBe('你好');

    const secondPath = path.join(tmp.dir, 'second.txt');
    await writeFile(secondPath, 'World', 'utf8');
    const fromStdin = await run([], { stdin: `@${secondPath}\n`, fetchImpl: okFetch() });
    expect(fromStdin.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'second.zh.txt'), 'utf8')).toBe('你好');
  });

  it('applies language, glossary and preset options to file translation', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const glossaryPath = path.join(tmp.dir, 'glossary.json');
    await writeFile(inputPath, 'Hello API', 'utf8');
    await writeFile(glossaryPath, JSON.stringify({ API: '接口' }), 'utf8');
    let system = '';
    const result = await run(['-i', inputPath, '翻译成日语', '--glossary', glossaryPath, '--preset', 'formal'], {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.code).toBe(0);
    expect(system).toContain('日语');
    expect(system).toContain('API => 接口');
    expect(system).toContain('正式');
  });

  it('writes an optional JSON quality report', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const reportPath = path.join(tmp.dir, 'report.json');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '--report', reportPath], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.err).toContain('质量报告');
    expect(JSON.parse(await readFile(reportPath, 'utf8'))).toMatchObject({ model: 'test/model', chunks: 1 });
  });

  it('refuses to overwrite unless --overwrite is explicit', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    await writeFile(outputPath, 'keep', 'utf8');
    const refused = await run(['-i', inputPath, '-o', outputPath], { fetchImpl: okFetch() });
    expect(refused.code).toBe(2);
    expect(await readFile(outputPath, 'utf8')).toBe('keep');

    const accepted = await run(['-i', inputPath, '-o', outputPath, '--overwrite'], { fetchImpl: okFetch() });
    expect(accepted.code).toBe(0);
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('runs second-pass review for files', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    let calls = 0;
    const result = await run(['-i', inputPath, '-o', outputPath, '--review'], {
      fetchImpl: async () => {
        calls += 1;
        return chatResponse(calls === 1 ? '你好' : '您好');
      },
    });
    expect(result.code).toBe(0);
    expect(calls).toBe(2);
    expect(await readFile(outputPath, 'utf8')).toBe('您好');
  });

  it('does not wait for stdin when an input file is explicit', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const stdin = fakeStdin(false);
    const pending = main({
      argv: ['node', 'fy', '-i', inputPath, '-o', outputPath],
      env: { NVIDIA_API_KEY: KEY },
      stdout: memoryStream(),
      stderr: memoryStream(),
      stdin,
      fetchImpl: okFetch(),
    });
    const code = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve('timeout'), 1000))]);
    stdin.end();
    expect(code).toBe(0);
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('rejects invalid file options', async () => {
    await withModel();
    const inputPath = path.join(tmp.dir, 'input.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '--concurrency', '99'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('--concurrency');
  });

  it('rejects file-only options in plain text mode', async () => {
    await withModel();
    const result = await run(['-p', 'Hello', '-o', 'out.txt'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('仅用于文件模式');
  });
});

describe('interactive onboarding', () => {
  it('selects a model, asks for the default language and saves preferences', async () => {
    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl: okFetch(),
      selectModelImpl: async () => 'chosen/model',
      chooseTargetLanguage: async () => 'ja',
    });
    expect(result.code).toBe(0);
    const prefs = await loadPreferences();
    expect(prefs.model).toBe('chosen/model');
    expect(prefs.targetLanguage).toBe('ja');
    expect(prefs.onboarded).toBe(true);
    expect(result.err).toContain('首次配置');
  });

  it('skips onboarding when already configured', async () => {
    await withModel('stored/model');
    let selected = 0;
    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl: okFetch(),
      selectModelImpl: async () => {
        selected += 1;
        return 'other/model';
      },
    });
    expect(result.code).toBe(0);
    expect(selected).toBe(0);
    expect((await loadPreferences()).model).toBe('stored/model');
  });

  it('translates the first instruction then stays in the session', async () => {
    await withModel();
    const result = await run(['Hello'], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl: okFetch(),
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
  });
});