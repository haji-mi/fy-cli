import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PREFERENCES, savePreferences } from '../src/config.js';
import { main, type CliDeps } from '../src/cli.js';
import type { FetchLike } from '../src/nvidia.js';
import { catalogCachePath, configPath, probeCachePath } from '../src/paths.js';
import type { ResolvedProvider } from '../src/providers.js';
import { VERSION } from '../src/version.js';
import { chatResponse, fakeStdin, jsonResponse, makeTmpDir, memoryStream, modelsResponse } from './helpers.js';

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
  stdinLines?: string[];
  tty?: boolean;
  env?: Record<string, string | undefined>;
  interactiveOverride?: boolean;
  selectModelImpl?: () => Promise<string | null>;
  promptProviderImpl?: () => Promise<ResolvedProvider | null>;
  chooseTargetLanguage?: () => Promise<string>;
  probeConcurrency?: number;
  probeTimeoutMs?: number;
  readClipboardImpl?: () => Promise<string>;
  writeClipboardImpl?: (text: string) => Promise<void>;
  ensureLmStudioImpl?: CliDeps['ensureLmStudioImpl'];
  ensureLocalBridgeImpl?: CliDeps['ensureLocalBridgeImpl'];
  promptQuickLaunchImpl?: CliDeps['promptQuickLaunchImpl'];
  detectLocalLmsImpl?: CliDeps['detectLocalLmsImpl'];
  detectLocalServersImpl?: CliDeps['detectLocalServersImpl'];
}

async function run(args: string[], options: RunOptions = {}) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const stdin = fakeStdin(options.tty ?? false);
  if (options.stdin !== undefined) stdin.write(options.stdin);
  if (!options.tty) stdin.end();
  const pending = main({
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
    promptProviderImpl: options.promptProviderImpl ? async () => options.promptProviderImpl?.() ?? null : undefined,
    chooseTargetLanguage: options.chooseTargetLanguage,
    probeConcurrency: options.probeConcurrency,
    probeTimeoutMs: options.probeTimeoutMs,
    readClipboardImpl: options.readClipboardImpl,
    writeClipboardImpl: options.writeClipboardImpl,
    ensureLmStudioImpl: options.ensureLmStudioImpl,
    ensureLocalBridgeImpl: options.ensureLocalBridgeImpl,
    promptQuickLaunchImpl: options.promptQuickLaunchImpl,
    detectLocalLmsImpl: options.detectLocalLmsImpl,
    detectLocalServersImpl: options.detectLocalServersImpl,
  });
  if (options.stdinLines) {
    for (const line of options.stdinLines) {
      await new Promise((resolve) => setTimeout(resolve, 45));
      stdin.write(`${line}\n`);
    }
  }
  const code = await pending;
  return { code, out: stdout.text(), err: stderr.text() };
}

function okFetch(text = '你好'): FetchLike {
  return async (url, init) => {
    if (url.endsWith('/models')) return modelsResponse(['test/model']);
    const body = init.body ? (JSON.parse(String(init.body)) as { messages?: { content: string }[] }) : {};
    const userText = body.messages?.[1]?.content ?? '';
    if (userText.includes('今天天气很好，我想喝一杯茶。')) {
      return chatResponse('The weather is nice today, and I would like a cup of tea.');
    }
    return chatResponse(text);
  };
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

  it('prints uninstall guide without requiring a key', async () => {
    const result = await run(['--uninstall'], { env: { NVIDIA_API_KEY: undefined } });
    expect(result.code).toBe(0);
    expect(result.err).toContain('npm uninstall -g @haji-mi/fy-ai-cli');
  });

  it('rejects unknown options with the usage exit code', async () => {
    const result = await run(['--nope']);
    expect(result.code).toBe(2);
  });

  it('rejects invalid timeout values', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model', '--timeout', '5']);
    expect(result.code).toBe(2);
  });
});

describe('missing configuration & custom providers', () => {
  it('requires user-configured provider or API key in non-interactive mode (no built-in proxy)', async () => {
    const result = await run(['-p', 'Hello'], {
      env: { NVIDIA_API_KEY: undefined },
      fetchImpl: okFetch(),
    });
    expect(result.code).toBe(2);
    expect(result.err).toContain('未配置 API Key 或模型供应商');
  });

  it('supports custom OpenAI-compatible provider via --provider custom --base-url --api-key', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const result = await run(
      ['-p', 'Hello', '-m', 'my/model', '--provider', 'custom', '--base-url', 'https://gateway.example.com/v1', '--api-key', 'sk-custom-999'],
      {
        env: { NVIDIA_API_KEY: undefined },
        fetchImpl: async (url, init) => {
          seenUrl = url;
          seenAuth = new Headers(init.headers).get('authorization') ?? '';
          return chatResponse('你好');
        },
      },
    );
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(seenUrl).toBe('https://gateway.example.com/v1/chat/completions');
    expect(seenAuth).toBe('Bearer sk-custom-999');
  });

  it('supports local Ollama without an API key', async () => {
    let seenUrl = '';
    let seenAuth = '';
    const result = await run(['-p', 'Hello', '-m', 'qwen2.5', '--provider', 'ollama'], {
      env: { NVIDIA_API_KEY: undefined },
      fetchImpl: async (url, init) => {
        seenUrl = url;
        seenAuth = new Headers(init.headers).get('authorization') ?? '';
        return chatResponse('你好');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(seenUrl).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(seenAuth).toBe('');
  });

  it('bridges local LM Studio / HY-MT via --hy without requiring API key or -m', async () => {
    let seenUrl = '';
    let seenModel = '';
    const result = await run(['--hy', '-p', 'Hello'], {
      env: { NVIDIA_API_KEY: undefined },
      ensureLmStudioImpl: async () => ({
        baseUrl: 'http://127.0.0.1:1235/v1',
        modelId: 'hy-mt3-1.8b',
        autoStarted: true,
        autoLoaded: true,
      }),
      fetchImpl: async (url, init) => {
        seenUrl = url;
        seenModel = (JSON.parse(String(init.body)) as { model: string }).model;
        return chatResponse('你好');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(seenUrl).toBe('http://127.0.0.1:1235/v1/chat/completions');
    expect(seenModel).toBe('hy-mt3-1.8b');
  });

  it('adapts running llama.cpp via --local and cleans up managed --gguf llama-server on exit', async () => {
    let seenUrl = '';
    let seenModel = '';
    const localResult = await run(['--local', '-p', 'Hello'], {
      env: { NVIDIA_API_KEY: undefined },
      ensureLocalBridgeImpl: async (opts) => {
        expect(opts.kernel).toBe('local');
        return {
          baseUrl: 'http://127.0.0.1:8080/v1',
          modelId: 'Hy-MT3-1.8B-Q8_0.gguf',
          kernel: 'llamacpp',
          kernelLabel: 'llama.cpp',
          autoStarted: false,
          autoLoaded: false,
        };
      },
      fetchImpl: async (url, init) => {
        seenUrl = url;
        seenModel = (JSON.parse(String(init.body)) as { model: string }).model;
        return chatResponse('你好');
      },
    });
    expect(localResult.code).toBe(0);
    expect(localResult.out).toBe('你好\n');
    expect(seenUrl).toBe('http://127.0.0.1:8080/v1/chat/completions');
    expect(seenModel).toBe('Hy-MT3-1.8B-Q8_0.gguf');

    let cleanedUp = false;
    let passedGguf = '';
    const ggufResult = await run(['--gguf', 'D:\\Model\\Hy-MT3-1.8B-Q8_0.gguf', '-p', 'Good morning'], {
      env: { NVIDIA_API_KEY: undefined },
      ensureLocalBridgeImpl: async (opts) => {
        expect(opts.kernel).toBe('llamacpp');
        passedGguf = opts.ggufPath ?? '';
        return {
          baseUrl: 'http://127.0.0.1:18080/v1',
          modelId: 'Hy-MT3-1.8B-Q8_0.gguf',
          kernel: 'llamacpp',
          kernelLabel: 'llama.cpp',
          autoStarted: true,
          autoLoaded: true,
          cleanup: async () => {
            cleanedUp = true;
          },
        };
      },
      fetchImpl: async () => chatResponse('早上好'),
    });
    expect(ggufResult.code).toBe(0);
    expect(ggufResult.out).toBe('早上好\n');
    expect(passedGguf).toBe('D:\\Model\\Hy-MT3-1.8B-Q8_0.gguf');
    expect(cleanedUp).toBe(true);
  });

  it('asks for a model in direct -p mode when -m is omitted even if legacy config exists', async () => {
    await savePreferences({ ...DEFAULT_PREFERENCES, model: 'stale/model', targetLanguage: 'ja', onboarded: true });
    const result = await run(['-p', 'Hello'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('尚未选择模型');
  });

  it('rejects unknown languages', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model', '-t', 'klingon'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('无法识别目标语言');
  });
});

describe('print mode', () => {
  it('writes only the translation to stdout and ignores stale persisted preferences', async () => {
    await savePreferences({ ...DEFAULT_PREFERENCES, model: 'stale/model', targetLanguage: 'ja', onboarded: true });
    let system = '';
    const result = await run(['-p', 'Hello', '-m', 'test/model'], {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('你好');
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(result.err).toBe('');
    expect(system).toContain('中文');
  });

  it('accepts piped stdin without -p', async () => {
    const result = await run(['-m', 'test/model'], { stdin: 'Hello\n', fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
  });

  it('accepts piped stdin with -p and -t', async () => {
    let system = '';
    const result = await run(['-p', '-t', 'ja', '-m', 'test/model'], {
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

  it('honours slash inline directives in -p while translating plain text verbatim', async () => {
    let system = '';
    const result = await run(['-p', '-m', 'test/model', '/翻译成日语：Hello'], {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.out).toBe('こんにちは\n');
    expect(system).toContain('日语');

    let plainPayload = '';
    const plain = await run(['-p', '-m', 'test/model', '-t', 'en', '汉译英'], {
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        plainPayload = body.messages[1]?.content ?? '';
        return chatResponse('Chinese to English');
      },
    });
    expect(plain.code).toBe(0);
    expect(plain.out).toBe('Chinese to English\n');
    expect(plainPayload).toContain('汉译英');
  });

  it('handles a default-language slash directive without writing persistent config', async () => {
    const result = await run(['-p', '-m', 'test/model', '/以后默认翻译成英文'], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('');
    expect(result.err).toContain('全新启动模式');
    expect(existsSync(configPath())).toBe(false);
  });

  it('applies a slash language directive to piped text without mutating disk config', async () => {
    let system = '';
    const result = await run(['-p', '-m', 'test/model', '/翻译成日语'], {
      stdin: 'Hello\n',
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        system = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(result.out).toBe('こんにちは\n');
    expect(system).toContain('日语');
    expect(existsSync(configPath())).toBe(false);
  });

  it('fails with usage code when there is no input', async () => {
    const result = await run(['-p', '-m', 'test/model'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('没有可翻译的输入');
  });

  it('keeps warnings off stdout', async () => {
    const result = await run(['-p', '-m', 'test/model', 'Hello'], { fetchImpl: okFetch('译文：你好') });
    expect(result.out).toBe('你好\n');
    expect(result.err).toContain('已移除');
  });

  it('uses -m to select the requested model', async () => {
    let model = '';
    await run(['-p', 'Hello', '-m', 'other/model'], {
      fetchImpl: async (_url, init) => {
        model = (JSON.parse(String(init.body)) as { model: string }).model;
        return chatResponse('你好');
      },
    });
    expect(model).toBe('other/model');
  });

  it('translates clipboard content via --clip and writes translation back', async () => {
    const written: string[] = [];
    const result = await run(['--clip', '-m', 'test/model'], {
      fetchImpl: okFetch('你好，剪贴板'),
      readClipboardImpl: async () => 'Hello clipboard',
      writeClipboardImpl: async (text) => {
        written.push(text);
      },
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好，剪贴板\n');
    expect(written).toEqual(['你好，剪贴板']);
    expect(result.err).toContain('写回系统剪贴板');
  });

  it('does not block on an unclosed non-TTY stdin when -p already has text argument', async () => {
    const stdout = memoryStream();
    const stderr = memoryStream();
    const openStdin = fakeStdin(false); // intentionally NOT ended
    const code = await main({
      argv: ['node', 'fy', '-p', 'Hello world', '-m', 'test/model'],
      env: { NVIDIA_API_KEY: KEY },
      stdout,
      stderr,
      stdin: openStdin,
      fetchImpl: okFetch('你好，世界'),
    });
    openStdin.end();
    expect(code).toBe(0);
    expect(stdout.text()).toBe('你好，世界\n');
  });
});

describe('print mode error codes', () => {
  it('maps auth failure to 3 and redacts the key', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model'], {
      fetchImpl: async () => new Response(`bad key ${KEY}`, { status: 401 }),
    });
    expect(result.code).toBe(3);
    expect(result.err).not.toContain(KEY);
    expect(result.out).toBe('');
  });

  it('maps a missing model to 6', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model'], { fetchImpl: async () => jsonResponse({}, 404) });
    expect(result.code).toBe(6);
  });

  it('maps exhausted rate limits to 4', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model'], {
      fetchImpl: async () => jsonResponse({}, 429, { 'retry-after': '0' }),
    });
    expect(result.code).toBe(4);
  }, 20_000);

  it('retries a transient network failure and succeeds', async () => {
    let calls = 0;
    const result = await run(['-p', 'Hello', '-m', 'test/model'], {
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
    const result = await run(['-p', 'Hello', '-m', 'test/model'], { fetchImpl: okFetch('   ') });
    expect(result.code).toBe(7);
  });
});

describe('file mode', () => {
  it('translates an input file and keeps stdout clean', async () => {
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '-o', outputPath, '-m', 'test/model'], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.out).toBe('');
    expect(result.err).toContain('已写入');
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('uses a safe default output name', async () => {
    const inputPath = path.join(tmp.dir, 'doc.md');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '-m', 'test/model'], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'doc.zh.md'), 'utf8')).toBe('你好');
  });

  it('accepts @file references in arguments and stdin', async () => {
    const inputPath = path.join(tmp.dir, 'input.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const fromArg = await run([`@${inputPath}`, '-m', 'test/model'], { fetchImpl: okFetch() });
    expect(fromArg.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'input.zh.txt'), 'utf8')).toBe('你好');

    const secondPath = path.join(tmp.dir, 'second.txt');
    await writeFile(secondPath, 'World', 'utf8');
    const fromStdin = await run(['-m', 'test/model'], { stdin: `@${secondPath}\n`, fetchImpl: okFetch() });
    expect(fromStdin.code).toBe(0);
    expect(await readFile(path.join(tmp.dir, 'second.zh.txt'), 'utf8')).toBe('你好');
  });

  it('applies language, glossary and preset options to file translation', async () => {
    const inputPath = path.join(tmp.dir, 'input.txt');
    const glossaryPath = path.join(tmp.dir, 'glossary.json');
    await writeFile(inputPath, 'Hello API', 'utf8');
    await writeFile(glossaryPath, JSON.stringify({ API: '接口' }), 'utf8');
    let system = '';
    const result = await run(['-i', inputPath, '-m', 'test/model', '/翻译成日语', '--glossary', glossaryPath, '--preset', 'formal'], {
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
    const inputPath = path.join(tmp.dir, 'input.txt');
    const reportPath = path.join(tmp.dir, 'report.json');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '-m', 'test/model', '--report', reportPath], { fetchImpl: okFetch() });
    expect(result.code).toBe(0);
    expect(result.err).toContain('质量报告');
    expect(JSON.parse(await readFile(reportPath, 'utf8'))).toMatchObject({ model: 'test/model', chunks: 1 });
  });

  it('refuses to overwrite unless --overwrite is explicit', async () => {
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    await writeFile(outputPath, 'keep', 'utf8');
    const refused = await run(['-i', inputPath, '-o', outputPath, '-m', 'test/model'], { fetchImpl: okFetch() });
    expect(refused.code).toBe(2);
    expect(await readFile(outputPath, 'utf8')).toBe('keep');

    const accepted = await run(['-i', inputPath, '-o', outputPath, '-m', 'test/model', '--overwrite'], { fetchImpl: okFetch() });
    expect(accepted.code).toBe(0);
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('runs second-pass review for files', async () => {
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    let calls = 0;
    const result = await run(['-i', inputPath, '-o', outputPath, '-m', 'test/model', '--review'], {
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
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const stdin = fakeStdin(false);
    const pending = main({
      argv: ['node', 'fy', '-i', inputPath, '-o', outputPath, '-m', 'test/model'],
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
    const inputPath = path.join(tmp.dir, 'input.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await run(['-i', inputPath, '-m', 'test/model', '--concurrency', '99'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('--concurrency');
  });

  it('rejects file-only options in plain text mode', async () => {
    const result = await run(['-p', 'Hello', '-m', 'test/model', '-o', 'out.txt'], { fetchImpl: okFetch() });
    expect(result.code).toBe(2);
    expect(result.err).toContain('仅用于文件模式');
  });
});

describe('interactive fresh startup & model connectivity probing', () => {
  it('probes models on startup, keeps only reachable models, and auto-selects the fastest', async () => {
    const usedForTranslation: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/models')) {
        return modelsResponse(['slow/model', 'broken/404', 'fast/model']);
      }
      const body = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
      const userContent = body.messages[1]?.content ?? '';
      if (userContent.includes('The weather is nice today')) {
        if (body.model === 'broken/404') return jsonResponse({}, 404);
        if (body.model === 'slow/model') {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return chatResponse('今天天气很好。');
        }
        if (body.model === 'fast/model') {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return chatResponse('今天天气很好。');
        }
      }
      if (userContent.includes('今天天气很好，我想喝一杯茶。')) {
        if (body.model === 'slow/model') {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return chatResponse('The weather is nice today.');
        }
        if (body.model === 'fast/model') {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return chatResponse('The weather is nice today.');
        }
      }
      usedForTranslation.push(body.model);
      return chatResponse('你好');
    };

    const result = await run(['Hello'], {
      tty: true,
      interactiveOverride: true,
      stdin: '/status\n/exit\n',
      fetchImpl,
      probeConcurrency: 3,
    });

    expect(result.code).toBe(0);
    expect(usedForTranslation).toEqual(['fast/model']);
    expect(result.out).toBe('你好\n');
    expect(result.err).toContain('共 3 个模型，保留 2 个可连通模型');
    expect(result.err).toContain('模型：fast/model');
    expect(result.err).toContain('本次可连通模型：2 个模型');
    expect(result.err).toContain('全新纯会话态');
  });

  it('prompts for custom provider on interactive startup when no env key is set and allows /provider switching', async () => {
    const requestedUrls: string[] = [];
    let promptCount = 0;
    const result = await run(['Hello'], {
      tty: true,
      interactiveOverride: true,
      env: { NVIDIA_API_KEY: undefined },
      stdinLines: ['/provider', '/uninstall', '/exit'],
      promptProviderImpl: async () => {
        promptCount += 1;
        return promptCount === 1
          ? {
              id: 'custom',
              name: '自定义供应商',
              baseUrl: 'https://first.example.com/v1',
              apiKey: 'sk-first',
              requiresKey: false,
              envKey: 'FY_API_KEY',
            }
          : {
              id: 'deepseek',
              name: 'DeepSeek',
              baseUrl: 'https://api.deepseek.com/v1',
              apiKey: 'sk-second',
              requiresKey: true,
              envKey: 'DEEPSEEK_API_KEY',
            };
      },
      fetchImpl: async (url, init) => {
        requestedUrls.push(url);
        if (url.endsWith('/models')) {
          return modelsResponse(url.includes('deepseek') ? ['deepseek-chat'] : ['custom/model']);
        }
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        const userText = body.messages[1]?.content ?? '';
        if (userText.includes('今天天气很好，我想喝一杯茶。')) return chatResponse('The weather is nice today.');
        return chatResponse('你好');
      },
    });

    expect(result.code).toBe(0);
    expect(promptCount).toBe(2);
    expect(result.out).toBe('你好\n');
    expect(requestedUrls.some((u) => u.startsWith('https://first.example.com/v1'))).toBe(true);
    expect(requestedUrls.some((u) => u.startsWith('https://api.deepseek.com/v1'))).toBe(true);
    expect(result.err).toContain('已切换供应商为 DeepSeek');
    expect(result.err).toContain('npm uninstall -g @haji-mi/fy-ai-cli');
  });

  it('exits with code 2 when interactive provider configuration is cancelled', async () => {
    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      env: { NVIDIA_API_KEY: undefined },
      promptProviderImpl: async () => null,
      fetchImpl: okFetch(),
    });

    expect(result.code).toBe(2);
    expect(result.err).toContain('未完成供应商配置');
  });

  it('clears screen, wipes legacy persisted state, and starts fresh on every launch', async () => {
    await savePreferences({ ...DEFAULT_PREFERENCES, model: 'legacy/model', targetLanguage: 'ja', onboarded: true });
    await mkdir(path.dirname(catalogCachePath()), { recursive: true });
    await writeFile(catalogCachePath(), '{"fetchedAt":1,"models":[{"id":"legacy/model","ownedBy":"legacy"}]}', 'utf8');
    await writeFile(probeCachePath(), '{"legacy/model":{"status":"verified","at":1}}', 'utf8');

    const first = await run([], {
      tty: true,
      interactiveOverride: true,
      stdinLines: ['/以后默认翻译成英文', '/再正式一点', '/status', '/exit'],
      fetchImpl: okFetch('今天天气很好。'),
    });

    expect(first.code).toBe(0);
    expect(first.err).toContain('\x1b[2J\x1b[3J\x1b[H');
    expect(first.out).toBe('');
    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(catalogCachePath())).toBe(false);
    expect(existsSync(probeCachePath())).toBe(false);
    expect(first.err).toContain('目标语言：英文');
    expect(first.err).toContain('文体：正式');

    // Second launch must start from completely fresh default state again (中⇄英 / neutral).
    const second = await run([], {
      tty: true,
      interactiveOverride: true,
      stdin: '/status\n/exit\n',
      fetchImpl: okFetch('今天天气很好。'),
    });

    expect(second.code).toBe(0);
    expect(second.err).toContain('中英自动互译（中⇄英）');
    expect(second.err).toContain('文体：中性');
    expect(second.err).toContain('会话上下文：0 轮');
    expect(existsSync(configPath())).toBe(false);
  });

  it('defaults to bidirectional zh<->en in interactive mode and honours slash direction switches without colliding with plain text', async () => {
    const systemPrompts: string[] = [];
    const userPayloads: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['fast/m']);
      const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      const userText = body.messages[1]?.content ?? '';
      if (userText.includes('The weather is nice today')) return chatResponse('今天天气很好。');
      if (userText.includes('今天天气很好，我想喝一杯茶。')) return chatResponse('The weather is nice today.');
      systemPrompts.push(body.messages[0]?.content ?? '');
      userPayloads.push(userText);
      if (userText.includes('汉译英')) return chatResponse('Chinese to English');
      return chatResponse(userText.includes('你好') || userText.includes('测试文本') ? 'Hello' : '你好');
    };

    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      stdinLines: ['Hello', '你好', '/汉译英', '汉译英', '/英译汉', '/swap', '/中英互译', '/exit'],
      fetchImpl,
    });

    expect(result.code).toBe(0);
    expect(systemPrompts).toHaveLength(3);
    expect(systemPrompts[0]).toContain('中文');
    expect(systemPrompts[1]).toContain('英文');
    expect(systemPrompts[2]).toContain('英文');
    expect(userPayloads[2]).toContain('汉译英');
    expect(result.out).toContain('Chinese to English\n');
    expect(result.err).toContain('[中⇄英] >');
    expect(result.err).toContain('[中→英] >');
    expect(result.err).toContain('[英→中] >');
  });

  it('honours an explicit reachable -m model and rejects an unreachable -m model', async () => {
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['fast/m', 'slow/m', 'dead/m']);
      const body = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
      if (body.model === 'dead/m') return jsonResponse({}, 404);
      const userText = body.messages[1]?.content ?? '';
      if (body.model === 'slow/m') {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (userText.includes('今天天气很好，我想喝一杯茶。')) return chatResponse('The weather is nice today.');
      return chatResponse('今天天气很好。');
    };

    const ok = await run(['-m', 'slow/m'], {
      tty: true,
      interactiveOverride: true,
      stdin: '/status\n/exit\n',
      fetchImpl,
    });
    expect(ok.code).toBe(0);
    expect(ok.err).toContain('模型：slow/m');

    const bad = await run(['-m', 'dead/m'], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl,
    });
    expect(bad.code).toBe(6);
    expect(bad.err).toContain('指定模型 dead/m 当前不可连通');
  });

  it('fast-starts interactive and print mode when FY_MODEL is set without scanning /models', async () => {
    let modelsEndpointCalls = 0;
    const probedModels: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.endsWith('/models')) {
        modelsEndpointCalls += 1;
        return modelsResponse(['a/m', 'b/m', 'pinned/model']);
      }
      const body = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
      probedModels.push(body.model);
      const userText = body.messages[1]?.content ?? '';
      if (userText.includes('今天天气很好，我想喝一杯茶。')) return chatResponse('The weather is nice today.');
      return chatResponse('今天天气很好。');
    };

    const interactive = await run([], {
      tty: true,
      interactiveOverride: true,
      env: { FY_MODEL: 'pinned/model' },
      stdin: '/status\n/exit\n',
      fetchImpl,
    });
    expect(interactive.code).toBe(0);
    expect(modelsEndpointCalls).toBe(0);
    expect(new Set(probedModels)).toEqual(new Set(['pinned/model']));
    expect(interactive.err).toContain('模型：pinned/model');

    const print = await run(['-p', 'Hello'], {
      env: { FY_MODEL: 'pinned/model' },
      fetchImpl: okFetch('你好'),
    });
    expect(print.code).toBe(0);
    expect(print.out).toBe('你好\n');

    let envSystem = '';
    const withEnvDefaults = await run(['-p', 'Hello'], {
      env: { FY_MODEL: 'pinned/model', FY_TO: 'ja', FY_PRESET: 'formal' },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        envSystem = body.messages[0]?.content ?? '';
        return chatResponse('こんにちは');
      },
    });
    expect(withEnvDefaults.code).toBe(0);
    expect(envSystem).toContain('日语');
    expect(envSystem).toContain('正式');
  });

  it('exits with code 6 when no models are reachable and code 3 on 401 auth failure', async () => {
    const noModels = await run([], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl: async (url) => (url.endsWith('/models') ? modelsResponse(['a/m', 'b/m']) : jsonResponse({}, 404)),
    });
    expect(noModels.code).toBe(6);
    expect(noModels.err).toContain('检测到任何可连通模型');

    const authFail = await run([], {
      tty: true,
      interactiveOverride: true,
      stdin: '/exit\n',
      fetchImpl: async (url) =>
        url.endsWith('/models') ? modelsResponse(['a/m']) : new Response(`bad key ${KEY}`, { status: 401 }),
    });
    expect(authFail.code).toBe(3);
    expect(authFail.err).not.toContain(KEY);
  });

  it('shows quick-launch menu when both local LM Studio and cloud key are available, and switches via /nvidia without re-prompting key', async () => {
    let quickLaunchCount = 0;
    let promptProviderCount = 0;
    const seenUrls: string[] = [];

    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      detectLocalLmsImpl: () => true,
      promptQuickLaunchImpl: async (_io, candidates) => {
        quickLaunchCount += 1;
        // Default first choice is universal local adapter; second is NVIDIA
        expect(candidates.map((c) => c.provider.id)).toEqual(['local', 'nvidia']);
        return candidates[0]?.provider ?? null;
      },
      promptProviderImpl: async () => {
        promptProviderCount += 1;
        return null;
      },
      ensureLmStudioImpl: async () => ({
        baseUrl: 'http://127.0.0.1:1235/v1',
        modelId: 'hy-mt3-1.8b',
        kernel: 'lmstudio',
        kernelLabel: 'LM Studio',
        autoStarted: false,
        autoLoaded: false,
      }),
      stdinLines: ['/nvidia', '/hy', '/exit'],
      fetchImpl: async (url, init) => {
        seenUrls.push(url);
        if (url.endsWith('/models')) {
          return modelsResponse(url.includes('nvidia') ? ['qwen/qwen2.5-32b'] : ['hy-mt3-1.8b']);
        }
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        const text = body.messages.map((m) => m.content).join('\n');
        if (text.includes('今天天气很好')) return chatResponse('The weather is nice today.');
        return chatResponse('今天天气很好，我想喝一杯茶。');
      },
    });

    expect(result.code).toBe(0);
    expect(quickLaunchCount).toBe(1);
    expect(promptProviderCount).toBe(0); // Never re-prompted for API key when switching /nvidia <-> /hy!
    expect(seenUrls.some((u) => u.startsWith('http://127.0.0.1:1235/v1'))).toBe(true);
    expect(seenUrls.some((u) => u.startsWith('https://integrate.api.nvidia.com/v1'))).toBe(true);
    expect(result.err).toContain('已切换供应商为 NVIDIA Build');
    expect(result.err).toContain('已切换供应商为 本地推理（LM Studio）');
  });

  it('lists multiple running local kernels in quick-launch and supports switching to /vllm and /llamacpp in-session', async () => {
    const bridgedKernels: string[] = [];
    const result = await run([], {
      tty: true,
      interactiveOverride: true,
      detectLocalServersImpl: async () => [
        {
          kernel: 'llamacpp',
          kernelLabel: 'llama.cpp',
          baseUrl: 'http://127.0.0.1:8080/v1',
          models: ['Hy-MT3-1.8B-Q8_0.gguf'],
        },
        {
          kernel: 'ollama',
          kernelLabel: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          models: ['qwen2.5:7b'],
        },
      ],
      promptQuickLaunchImpl: async (_io, candidates) => {
        expect(candidates.map((c) => c.provider.id)).toEqual(['llamacpp', 'ollama', 'nvidia']);
        return candidates[0]?.provider ?? null;
      },
      ensureLocalBridgeImpl: async (opts) => {
        bridgedKernels.push(opts.kernel);
        if (opts.kernel === 'vllm') {
          return {
            baseUrl: 'http://127.0.0.1:8000/v1',
            modelId: 'Qwen/Qwen2.5-14B-Instruct',
            kernel: 'vllm',
            kernelLabel: 'vLLM / LocalAI',
            autoStarted: false,
            autoLoaded: false,
          };
        }
        return {
          baseUrl: 'http://127.0.0.1:8080/v1',
          modelId: 'Hy-MT3-1.8B-Q8_0.gguf',
          kernel: 'llamacpp',
          kernelLabel: 'llama.cpp',
          autoStarted: false,
          autoLoaded: false,
        };
      },
      stdinLines: ['/vllm', '/llamacpp', '/exit'],
      fetchImpl: async (url, init) => {
        if (url.endsWith('/models')) {
          return modelsResponse(url.includes(':8000') ? ['Qwen/Qwen2.5-14B-Instruct'] : ['Hy-MT3-1.8B-Q8_0.gguf']);
        }
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        const text = body.messages.map((m) => m.content).join('\n');
        if (text.includes('今天天气很好')) return chatResponse('The weather is nice today.');
        return chatResponse('今天天气很好，我想喝一杯茶。');
      },
    });

    expect(result.code).toBe(0);
    expect(bridgedKernels).toEqual(['llamacpp', 'vllm', 'llamacpp']);
    expect(result.err).toContain('vLLM / LocalAI');
    expect(result.err).toContain('llama.cpp');
  });

  it('probes local multi-model endpoints serially by default to avoid concurrent VRAM spikes', async () => {
    let activeChats = 0;
    let maxActiveChats = 0;
    const result = await run(['--provider', 'ollama'], {
      tty: true,
      interactiveOverride: true,
      ensureLocalBridgeImpl: async () => ({
        baseUrl: 'http://127.0.0.1:11434/v1',
        modelId: null,
        kernel: 'ollama',
        kernelLabel: 'Ollama',
        autoStarted: false,
        autoLoaded: false,
      }),
      stdinLines: ['/exit'],
      fetchImpl: async (url, init) => {
        if (url.endsWith('/models')) {
          return modelsResponse(['qwen2.5:7b', 'llama3.1:8b', 'gemma2:9b']);
        }
        activeChats += 1;
        maxActiveChats = Math.max(maxActiveChats, activeChats);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeChats -= 1;
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        const text = body.messages.map((m) => m.content).join('\n');
        if (text.includes('今天天气很好')) return chatResponse('The weather is nice today.');
        return chatResponse('今天天气很好，我想喝一杯茶。');
      },
    });

    expect(result.code).toBe(0);
    expect(maxActiveChats).toBe(1);
  });

  it('checks remote updates cleanly via /update check inside REPL', async () => {
    const result = await run(['-m', 'test/model'], {
      tty: true,
      interactiveOverride: true,
      env: { NVIDIA_API_KEY: 'nvapi-test' },
      stdinLines: ['/update check', '/exit'],
      fetchImpl: async (url, init) => {
        if (url.includes('raw.githubusercontent.com')) {
          return jsonResponse({ name: '@haji-mi/fy-ai-cli', version: '0.9.0' });
        }
        const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
        const text = body.messages.map((m) => m.content).join('\n');
        if (text.includes('今天天气很好')) return chatResponse('The weather is nice today.');
        return chatResponse('今天天气很好，我想喝一杯茶。');
      },
    });

    expect(result.code).toBe(0);
    expect(result.err).toContain('发现新版本：v0.9.0');
  });
});
