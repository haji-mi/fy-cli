import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeTmpDir } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'dist', 'index.js');
const built = existsSync(bin);

interface MockState {
  status: number;
  text: string;
  finishReason: string;
  requests: { route: string; body: Record<string, unknown> | null }[];
}

const state: MockState = { status: 200, text: '你好', finishReason: 'stop', requests: [] };
let server: http.Server;
let baseUrl = '';
let tmp: { dir: string; cleanup: () => Promise<void> };

beforeAll(async () => {
  if (!built) return;
  tmp = await makeTmpDir('fy-cli-e2e-');
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const route = req.url ?? '';
      state.requests.push({ route, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null });
      if (route.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'test/model', owned_by: 'test' }] }));
        return;
      }
      if (state.status !== 200) {
        res.writeHead(state.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'mock failure' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'test/model',
          choices: [{ message: { role: 'assistant', content: state.text }, finish_reason: state.finishReason }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}/v1`;
});

afterAll(async () => {
  if (!built) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await tmp.cleanup();
});

function runCli(args: string[], options: { stdin?: string; key?: string | null; baseUrl?: string | null } = {}) {
  return new Promise<{ code: number; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: {
        ...process.env,
        NVIDIA_API_KEY: options.key === null ? '' : (options.key ?? 'nvapi-e2e-test-key'),
        DEEPSEEK_API_KEY: '',
        OPENAI_API_KEY: '',
        SILICONFLOW_API_KEY: '',
        OPENROUTER_API_KEY: '',
        FY_API_KEY: '',
        FY_PROVIDER: '',
        FY_BASE_URL: '',
        FY_CLI_BASE_URL: options.baseUrl === null ? '' : (options.baseUrl ?? baseUrl),
        FY_CLI_HOME: tmp.dir,
        NO_COLOR: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    if (options.stdin !== undefined) child.stdin.write(options.stdin);
    child.stdin.end();
  });
}

describe.skipIf(!built)('packaged CLI end-to-end', () => {
  it('prints the version', async () => {
    const result = await runCli(['--version']);
    expect(result.code).toBe(0);
    expect(result.out.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('keeps stdout clean for scripting', async () => {
    state.status = 200;
    state.text = '你好';
    const result = await runCli(['-p', 'Hello', '-m', 'test/model']);
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好\n');
    expect(result.err).toBe('');
  });

  it('translates piped stdin', async () => {
    state.text = '你好，世界';
    const result = await runCli(['-p', '-t', 'zh', '-m', 'test/model'], { stdin: 'Hello world\n' });
    expect(result.code).toBe(0);
    expect(result.out).toBe('你好，世界\n');
  });

  it('passes the requested target language to the API', async () => {
    state.requests.length = 0;
    state.text = 'こんにちは';
    await runCli(['-p', 'Hello', '-t', '日语', '-m', 'test/model']);
    const body = state.requests.at(-1)?.body as { messages?: { content: string }[] };
    expect(body?.messages?.[0]?.content).toContain('日语');
  });

  it('requires user-configured API key or provider when no key is set', async () => {
    const result = await runCli(['-p', 'Hello', '-m', 'test/model'], { key: null, baseUrl: null });
    expect(result.code).toBe(2);
    expect(result.err).toContain('未配置 API Key');
  });

  it('prints uninstall instructions via --uninstall without requiring a key', async () => {
    const result = await runCli(['--uninstall'], { key: null, baseUrl: null });
    expect(result.code).toBe(0);
    expect(result.err).toContain('npm uninstall -g @haji-mi/fy-ai-cli');
  });

  it('exits 3 on auth failure and never leaks the key', async () => {
    state.status = 401;
    const result = await runCli(['-p', 'Hello', '-m', 'test/model'], { key: 'nvapi-secret-e2e-key' });
    expect(result.code).toBe(3);
    expect(result.err).not.toContain('nvapi-secret-e2e-key');
    state.status = 200;
  });

  it('exits 6 when the model is gone', async () => {
    state.status = 404;
    const result = await runCli(['-p', 'Hello', '-m', 'test/model']);
    expect(result.code).toBe(6);
    state.status = 200;
  });

  it('translates a file through the packaged CLI', async () => {
    state.status = 200;
    state.text = '你好';
    const inputPath = path.join(tmp.dir, 'input.txt');
    const outputPath = path.join(tmp.dir, 'output.txt');
    await writeFile(inputPath, 'Hello', 'utf8');
    const result = await runCli(['-i', inputPath, '-o', outputPath, '-m', 'test/model']);
    expect(result.code).toBe(0);
    expect(result.out).toBe('');
    expect(result.err).toContain('已写入');
    expect(await readFile(outputPath, 'utf8')).toBe('你好');
  });

  it('exits 2 when there is no input', async () => {
    const result = await runCli(['-p', '-m', 'test/model']);
    expect(result.code).toBe(2);
  });
});