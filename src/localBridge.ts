import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FyError } from './errors.js';
import type { FetchLike } from './openaiCompat.js';
import { dim, success, type IO } from './ui.js';

export const HY_MT_MODEL_PATTERN = /(?:^|[/\\_. -])(?:hy-?mt|hunyuan-?mt)(?:$|[/\\_.0-9-])/i;
export const SPECIALIZED_MT_MODEL_PATTERN =
  /(?:^|[/\\_. -])(?:hy-?mt|hunyuan-?mt|translategemma|towerinstruct|tower-?|alma-?|aya-?expanse|aya-?23|nllb|madlad)(?:$|[/\\_.0-9-])/i;
const LOCAL_EMBEDDING_PATTERN =
  /(?:^|[/\\_. -])(?:embed|embeddings?|rerank(?:er)?|bge|e5|nomic-embed|mxbai-embed|snowflake-arctic-embed)(?:$|[/\\_.0-9-])/i;

export type LocalKernelKind =
  | 'local'
  | 'lmstudio'
  | 'llamacpp'
  | 'ollama'
  | 'vllm'
  | 'sglang'
  | 'jan'
  | 'tabby'
  | 'xinference';

export interface LocalKernelSpec {
  id: Exclude<LocalKernelKind, 'local'>;
  label: string;
  defaultPorts: readonly number[];
}

export const LOCAL_KERNEL_SPECS: readonly LocalKernelSpec[] = [
  { id: 'lmstudio', label: 'LM Studio', defaultPorts: [1234, 1235] },
  { id: 'llamacpp', label: 'llama.cpp', defaultPorts: [8080, 8081] },
  { id: 'ollama', label: 'Ollama', defaultPorts: [11434] },
  { id: 'vllm', label: 'vLLM / LocalAI', defaultPorts: [8000] },
  { id: 'sglang', label: 'SGLang', defaultPorts: [30000] },
  { id: 'jan', label: 'Jan', defaultPorts: [1337] },
  { id: 'tabby', label: 'TabbyAPI', defaultPorts: [5000] },
  { id: 'xinference', label: 'Xinference', defaultPorts: [9997] },
];

export function isHyMtModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return HY_MT_MODEL_PATTERN.test(modelId.trim());
}

export function isSpecializedMtModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return SPECIALIZED_MT_MODEL_PATTERN.test(modelId.trim());
}

export interface CommandRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type RunLmsCommand = (executable: string, args: string[], timeoutMs?: number) => Promise<CommandRunResult>;

export function defaultRunLmsCommand(
  executable: string,
  args: string[],
  timeoutMs = 60_000,
): Promise<CommandRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`${executable} ${args.join(' ')} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => outChunks.push(Buffer.from(chunk)));
    child.stderr?.on('data', (chunk) => errChunks.push(Buffer.from(chunk)));
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
    child.stdin?.end();
  });
}

function searchBinaryOnPath(
  binaryName: string,
  extraCandidates: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  for (const candidate of extraCandidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  const pathEnv = env.PATH ?? env.Path ?? '';
  const separator = platform === 'win32' ? ';' : ':';
  for (const dir of pathEnv.split(separator)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, binaryName);
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function findLmsExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  const binaryName = platform === 'win32' ? 'lms.exe' : 'lms';
  const defaultBin = path.join(os.homedir(), '.lmstudio', 'bin', binaryName);
  return searchBinaryOnPath(binaryName, [defaultBin], env, platform, exists);
}

export function findOllamaExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  const binaryName = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const extras =
    platform === 'win32'
      ? [path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Ollama', binaryName)]
      : ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama'];
  return searchBinaryOnPath(binaryName, extras, env, platform, exists);
}

export function findLlamaServerExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  const explicit = env.FY_LLAMA_SERVER?.trim();
  if (explicit && exists(explicit)) return explicit;
  const binaryName = platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const extras =
    platform === 'win32'
      ? [
          path.join(os.homedir(), '.local', 'bin', binaryName),
          path.join('C:\\Program Files\\llama.cpp', binaryName),
        ]
      : [
          path.join(os.homedir(), '.local', 'bin', binaryName),
          '/opt/homebrew/bin/llama-server',
          '/usr/local/bin/llama-server',
        ];
  return searchBinaryOnPath(binaryName, extras, env, platform, exists);
}

export function detectInstalledLocalRuntimes(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): { lmstudio: string | null; ollama: string | null; llamacpp: string | null } {
  return {
    lmstudio: findLmsExecutable(env, platform, exists),
    ollama: findOllamaExecutable(env, platform, exists),
    llamacpp: findLlamaServerExecutable(env, platform, exists),
  };
}

export function discoverLocalGgufFiles(
  env: NodeJS.ProcessEnv = process.env,
  maxDepth = 3,
): string[] {
  const roots = [
    env.FY_LOCAL_MODELS_DIR?.trim(),
    path.join(os.homedir(), '.lmstudio', 'models'),
    path.join(os.homedir(), '.cache', 'lm-studio', 'models'),
    path.join(os.homedir(), 'models'),
    process.platform === 'win32' ? 'D:\\Model' : '',
  ].filter((dir): dir is string => Boolean(dir && existsSync(dir)));

  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || found.length >= 40) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && /\.gguf$/i.test(entry.name) && !LOCAL_EMBEDDING_PATTERN.test(entry.name)) {
        found.push(fullPath);
      } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
        walk(fullPath, depth + 1);
      }
    }
  };

  for (const root of new Set(roots)) {
    walk(root, 0);
  }
  return found.sort((a, b) => {
    const scoreA = isHyMtModel(a) ? 2 : isSpecializedMtModel(a) ? 1 : 0;
    const scoreB = isHyMtModel(b) ? 2 : isSpecializedMtModel(b) ? 1 : 0;
    return scoreB - scoreA || a.localeCompare(b);
  });
}

export function parseLmsServerPort(output: string): number | null {
  const patterns = [
    /running\s+on\s+port\s+(\d{2,5})/i,
    /port\s*[:=]\s*(\d{2,5})/i,
    /https?:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    if (match?.[1]) {
      const port = Number(match[1]);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
    }
  }
  return null;
}

export function parseLmsListedLlms(output: string): string[] {
  const models: string[] = [];
  let inLlmSection = false;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^LLM\s+PARAMS\b/i.test(line)) {
      inLlmSection = true;
      continue;
    }
    if (/^EMBEDDING\s+PARAMS\b/i.test(line)) {
      inLlmSection = false;
      continue;
    }
    if (!inLlmSection) continue;
    const id = line.split(/\s+/)[0]?.trim();
    if (id && !LOCAL_EMBEDDING_PATTERN.test(id)) {
      models.push(id);
    }
  }
  return models;
}

export function parseLmsLoadedModels(output: string): string[] {
  if (/No models are currently loaded/i.test(output)) return [];
  const models: string[] = [];
  let headerSeen = false;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^IDENTIFIER\s+MODEL\b/i.test(line)) {
      headerSeen = true;
      continue;
    }
    if (!headerSeen) continue;
    const id = line.split(/\s+/)[0]?.trim();
    if (id && !LOCAL_EMBEDDING_PATTERN.test(id)) {
      models.push(id);
    }
  }
  return models;
}

export function pickPreferredLocalModel(
  models: readonly string[],
  preferred?: string | null,
  preferHyMt = true,
): string | null {
  const cleaned = models.map((m) => m.trim()).filter((m) => m && !LOCAL_EMBEDDING_PATTERN.test(m));
  if (cleaned.length === 0) return null;
  if (preferred?.trim()) {
    const needle = preferred.trim().toLowerCase();
    const exact = cleaned.find((m) => m.toLowerCase() === needle);
    if (exact) return exact;
    const partial = cleaned.find((m) => m.toLowerCase().includes(needle));
    if (partial) return partial;
  }
  if (preferHyMt) {
    const hyModel = cleaned.find((m) => isHyMtModel(m));
    if (hyModel) return hyModel;
  }
  const mtModel = cleaned.find((m) => isSpecializedMtModel(m));
  if (mtModel) return mtModel;
  return cleaned[0] ?? null;
}

export function extractModelIdsFromPayload(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as { data?: unknown; models?: unknown };
  const list = Array.isArray(root.data) ? root.data : Array.isArray(root.models) ? root.models : null;
  if (!list) return [];
  const ids: string[] = [];
  for (const entry of list) {
    if (typeof entry === 'string' && entry.trim()) {
      ids.push(entry.trim());
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as { id?: unknown; name?: unknown; model?: unknown };
    const id =
      (typeof item.id === 'string' && item.id.trim()) ||
      (typeof item.model === 'string' && item.model.trim()) ||
      (typeof item.name === 'string' && item.name.trim()) ||
      '';
    if (id) ids.push(id);
  }
  return ids;
}

export async function probeEndpointModels(
  baseUrl: string,
  fetchImpl: FetchLike,
  timeoutMs = 1500,
): Promise<string[] | null> {
  const normalized = baseUrl.replace(/\/+$/, '');
  try {
    const response = await fetchImpl(`${normalized}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const payload = (await response.json()) as unknown;
      const ids = extractModelIdsFromPayload(payload);
      if (ids.length > 0) return ids;
      // Some llama.cpp / custom servers return empty data before /props fallback
      if (payload && typeof payload === 'object' && ('data' in payload || 'models' in payload)) {
        return ids;
      }
    }
  } catch {
    // Fall through to llama.cpp /props fallback below when applicable
  }

  // Fallback for older llama.cpp servers exposing /props at server root
  const rootUrl = normalized.replace(/\/v1$/i, '');
  if (rootUrl !== normalized) {
    try {
      const propsResp = await fetchImpl(`${rootUrl}/props`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (propsResp.ok) {
        const props = (await propsResp.json()) as {
          model_alias?: unknown;
          model_path?: unknown;
          default_generation_settings?: { model?: unknown };
        };
        const raw =
          (typeof props.model_alias === 'string' && props.model_alias.trim()) ||
          (typeof props.default_generation_settings?.model === 'string' &&
            props.default_generation_settings.model.trim()) ||
          (typeof props.model_path === 'string' && props.model_path.trim()) ||
          '';
        if (raw) return [raw];
      }
    } catch {
      // Not reachable
    }
  }

  return null;
}

export interface DiscoveredLocalServer {
  kernel: Exclude<LocalKernelKind, 'local'>;
  kernelLabel: string;
  baseUrl: string;
  models: string[];
}

function normalizeOllamaBaseUrl(ollamaHost: string | undefined): string {
  const raw = ollamaHost?.trim();
  if (!raw) return 'http://127.0.0.1:11434/v1';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  const cleaned = withScheme.replace(/\/+$/, '').replace(/0\.0\.0\.0/, '127.0.0.1');
  return cleaned.endsWith('/v1') ? cleaned : `${cleaned}/v1`;
}

export async function discoverRunningLocalServers(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  onlyKernel?: Exclude<LocalKernelKind, 'local'>;
  extraBaseUrl?: string;
} = {}): Promise<DiscoveredLocalServer[]> {
  const env = options.env ?? process.env;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 800;

  const targets: { kernel: Exclude<LocalKernelKind, 'local'>; kernelLabel: string; baseUrl: string }[] = [];
  const seen = new Set<string>();
  const addTarget = (kernel: Exclude<LocalKernelKind, 'local'>, kernelLabel: string, baseUrl: string): void => {
    const normalized = baseUrl.replace(/\/+$/, '');
    if (seen.has(normalized)) return;
    seen.add(normalized);
    targets.push({ kernel, kernelLabel, baseUrl: normalized });
  };

  if (options.extraBaseUrl?.trim()) {
    const k = options.onlyKernel ?? 'llamacpp';
    const spec = LOCAL_KERNEL_SPECS.find((s) => s.id === k);
    addTarget(k, spec?.label ?? '本地推理服务', options.extraBaseUrl.trim());
  }
  if (!options.onlyKernel && env.FY_LOCAL_URL?.trim()) {
    addTarget('llamacpp', '自定义本地服务', env.FY_LOCAL_URL.trim());
  }

  for (const spec of LOCAL_KERNEL_SPECS) {
    if (options.onlyKernel && spec.id !== options.onlyKernel) continue;
    if (spec.id === 'ollama') {
      addTarget('ollama', spec.label, normalizeOllamaBaseUrl(env.OLLAMA_HOST));
    }
    for (const port of spec.defaultPorts) {
      addTarget(spec.id, spec.label, `http://127.0.0.1:${port}/v1`);
    }
  }

  const probed = await Promise.all(
    targets.map(async (target) => {
      const models = await probeEndpointModels(target.baseUrl, fetchImpl, timeoutMs);
      if (!models) return null;
      return {
        kernel: target.kernel,
        kernelLabel: target.kernelLabel,
        baseUrl: target.baseUrl,
        models,
      } satisfies DiscoveredLocalServer;
    }),
  );

  return probed.filter((item): item is DiscoveredLocalServer => item !== null);
}

async function findFreePort(preferredPort = 8080): Promise<number> {
  const tryPort = (port: number): Promise<number | null> =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.unref();
      server.once('error', () => resolve(null));
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        const actual = typeof addr === 'object' && addr ? addr.port : port;
        server.close(() => resolve(actual));
      });
    });

  const preferred = await tryPort(preferredPort);
  if (preferred) return preferred;
  const random = await tryPort(0);
  if (!random) throw new FyError('network', '无法为本地 llama-server 分配空闲端口');
  return random;
}

export interface ManagedServerHandle {
  baseUrl: string;
  modelId: string;
  cleanup: () => Promise<void>;
}

export interface LlamaVramConfig {
  ctxSize: number;
  gpuLayers: string;
  parallel?: number;
  kvCacheType?: string;
  flashAttn?: string;
}

export function resolveLlamaVramConfig(env: NodeJS.ProcessEnv = process.env): LlamaVramConfig {
  const rawCtx = Number(env.FY_LLAMA_CTX);
  const ctxSize = Number.isInteger(rawCtx) && rawCtx >= 512 && rawCtx <= 262_144 ? rawCtx : 8192;

  const rawNgl = env.FY_LLAMA_NGL?.trim();
  const gpuLayers = rawNgl && /^(?:auto|all|\d+)$/i.test(rawNgl) ? rawNgl : 'auto';

  const rawParallel = Number(env.FY_LLAMA_PARALLEL);
  const parallel =
    Number.isInteger(rawParallel) && rawParallel >= 1 && rawParallel <= 16 ? rawParallel : undefined;

  const rawKv = env.FY_LLAMA_KV_TYPE?.trim().toLowerCase();
  const kvCacheType =
    rawKv && /^(?:f32|f16|bf16|q8_0|q4_0|q4_1|iq4_nl|q5_0|q5_1)$/.test(rawKv) ? rawKv : undefined;

  const rawFa = env.FY_LLAMA_FLASH_ATTN?.trim().toLowerCase();
  let flashAttn: string | undefined;
  if (rawFa === 'on' || rawFa === '1' || rawFa === 'true') flashAttn = 'on';
  else if (rawFa === 'off' || rawFa === '0' || rawFa === 'false') flashAttn = 'off';
  else if (rawFa === 'auto') flashAttn = 'auto';

  return { ctxSize, gpuLayers, parallel, kvCacheType, flashAttn };
}

export type SpawnLlamaServerFn = (options: {
  binary: string;
  ggufPath: string;
  port: number;
  ctxSize: number;
  gpuLayers: string;
  parallel?: number;
  kvCacheType?: string;
  flashAttn?: string;
}) => { pid?: number; kill: () => void };

export function buildLlamaServerArgs(options: {
  ggufPath: string;
  port: number;
  ctxSize: number;
  gpuLayers: string;
  parallel?: number;
  kvCacheType?: string;
  flashAttn?: string;
}): string[] {
  const args = [
    '-m',
    options.ggufPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(options.port),
    '-ngl',
    options.gpuLayers,
    '-c',
    String(options.ctxSize),
  ];
  if (options.parallel !== undefined) args.push('-np', String(options.parallel));
  if (options.kvCacheType) args.push('-ctk', options.kvCacheType, '-ctv', options.kvCacheType);
  if (options.flashAttn) args.push('-fa', options.flashAttn);
  return args;
}

function defaultSpawnLlamaServer(options: {
  binary: string;
  ggufPath: string;
  port: number;
  ctxSize: number;
  gpuLayers: string;
  parallel?: number;
  kvCacheType?: string;
  flashAttn?: string;
}): { pid?: number; kill: () => void } {
  const child = spawn(options.binary, buildLlamaServerArgs(options), { windowsHide: true, stdio: 'ignore' });
  return {
    pid: child.pid,
    kill: () => {
      try {
        child.kill();
      } catch {
        // Ignore already exited
      }
    },
  };
}

export async function launchManagedLlamaServer(options: {
  io: IO;
  ggufPath: string;
  binary: string;
  preferredPort?: number;
  ctxSize?: number;
  gpuLayers?: string;
  parallel?: number;
  kvCacheType?: string;
  flashAttn?: string;
  env?: NodeJS.ProcessEnv;
  silent?: boolean;
  startupTimeoutMs?: number;
  fetchImpl?: FetchLike;
  spawnServer?: SpawnLlamaServerFn;
  pollIntervalMs?: number;
}): Promise<ManagedServerHandle> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const spawnServer = options.spawnServer ?? defaultSpawnLlamaServer;
  const vram = resolveLlamaVramConfig(options.env);
  const ctxSize = options.ctxSize ?? vram.ctxSize;
  const gpuLayers = options.gpuLayers ?? vram.gpuLayers;
  const parallel = options.parallel ?? vram.parallel;
  const kvCacheType = options.kvCacheType ?? vram.kvCacheType;
  const flashAttn = options.flashAttn ?? vram.flashAttn;
  const port = await findFreePort(options.preferredPort ?? 8080);
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  const healthUrl = `http://127.0.0.1:${port}/health`;
  const modelDisplay = path.basename(options.ggufPath);

  if (!options.silent) {
    dim(
      options.io,
      `正在通过 llama.cpp（llama-server）加载 ${modelDisplay}（端口 ${port} · ctx=${ctxSize} · ngl=${gpuLayers}）…`,
    );
  }

  const proc = spawnServer({
    binary: options.binary,
    ggufPath: options.ggufPath,
    port,
    ctxSize,
    gpuLayers,
    parallel,
    kvCacheType,
    flashAttn,
  });

  const cleanup = async (): Promise<void> => {
    proc.kill();
  };

  const deadline = Date.now() + (options.startupTimeoutMs ?? 45_000);
  const pollMs = options.pollIntervalMs ?? 300;
  let lastStatus = 0;

  while (Date.now() < deadline) {
    try {
      const health = await fetchImpl(healthUrl, { method: 'GET', signal: AbortSignal.timeout(1500) });
      lastStatus = health.status;
      if (health.ok) {
        const models = (await probeEndpointModels(baseUrl, fetchImpl, 2000)) ?? [modelDisplay];
        const modelId = pickPreferredLocalModel(models, modelDisplay) ?? modelDisplay;
        if (!options.silent) {
          success(options.io, `llama.cpp 本地服务已就绪：${modelId}（${baseUrl}）`);
        }
        return { baseUrl, modelId, cleanup };
      }
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  await cleanup();
  throw new FyError(
    'timeout',
    `llama-server 启动或加载模型超时（${modelDisplay}${lastStatus ? ` · HTTP ${lastStatus}` : ''}）`,
    {
      hint: '请确认 GGUF 文件完整且显存/内存充足，或手动运行 llama-server 后再通过 --provider llamacpp 连接。',
    },
  );
}

export interface LmStudioBridgeOptions {
  io: IO;
  baseUrl: string;
  explicitBaseUrl?: boolean;
  preferredModel?: string | null;
  silent?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  findLms?: () => string | null;
  runLms?: RunLmsCommand;
}

export interface LmStudioBridgeResult {
  baseUrl: string;
  modelId: string | null;
  kernel?: Exclude<LocalKernelKind, 'local'>;
  kernelLabel?: string;
  autoStarted: boolean;
  autoLoaded: boolean;
  cleanup?: () => Promise<void>;
}

export async function ensureLmStudioBridge(options: LmStudioBridgeOptions): Promise<LmStudioBridgeResult> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const runLms: RunLmsCommand = options.runLms ?? defaultRunLmsCommand;
  const silent = options.silent ?? false;
  let activeBaseUrl = options.baseUrl.replace(/\/+$/, '');
  let autoStarted = false;
  let autoLoaded = false;

  if (options.explicitBaseUrl) {
    const models = await probeEndpointModels(activeBaseUrl, fetchImpl, 2500);
    if (models) {
      return {
        baseUrl: activeBaseUrl,
        modelId: pickPreferredLocalModel(models, options.preferredModel),
        kernel: 'lmstudio',
        kernelLabel: 'LM Studio',
        autoStarted: false,
        autoLoaded: false,
      };
    }
  }

  const lmsBin = (options.findLms ?? (() => findLmsExecutable(options.env)))();
  let endpointModels: string[] | null = null;

  if (lmsBin) {
    const statusRes = await runLms(lmsBin, ['server', 'status'], 10_000).catch(() => null);
    const statusOutput = statusRes ? `${statusRes.stdout}\n${statusRes.stderr}` : '';
    let port = parseLmsServerPort(statusOutput);

    if (!port && /not running|OFF/i.test(statusOutput)) {
      if (!silent) dim(options.io, '正在启动本地 LM Studio 推理服务…');
      const startRes = await runLms(lmsBin, ['server', 'start'], 30_000).catch(() => null);
      const startOutput = startRes ? `${startRes.stdout}\n${startRes.stderr}` : '';
      port = parseLmsServerPort(startOutput);
      if (port) {
        autoStarted = true;
        if (!silent) success(options.io, `LM Studio 本地服务已就绪（http://127.0.0.1:${port}/v1）`);
      }
    }

    if (port && !options.explicitBaseUrl) {
      activeBaseUrl = `http://127.0.0.1:${port}/v1`;
    }

    const psRes = await runLms(lmsBin, ['ps'], 10_000).catch(() => null);
    const loaded = psRes ? parseLmsLoadedModels(`${psRes.stdout}\n${psRes.stderr}`) : [];
    let selectedLoaded = pickPreferredLocalModel(loaded, options.preferredModel);

    const needsTargetLoad =
      !selectedLoaded ||
      (options.preferredModel &&
        !loaded.some((m) => m.toLowerCase() === options.preferredModel?.trim().toLowerCase()));

    if (needsTargetLoad) {
      const lsRes = await runLms(lmsBin, ['ls'], 15_000).catch(() => null);
      const installed = lsRes ? parseLmsListedLlms(`${lsRes.stdout}\n${lsRes.stderr}`) : [];
      const toLoad = pickPreferredLocalModel(installed, options.preferredModel);
      if (toLoad && !loaded.some((m) => m.toLowerCase() === toLoad.toLowerCase())) {
        if (!silent) dim(options.io, `正在加载本地翻译模型 ${toLoad}…`);
        const loadRes = await runLms(lmsBin, ['load', toLoad, '--yes'], 90_000).catch(() => null);
        if (loadRes && loadRes.code === 0) {
          autoLoaded = true;
          selectedLoaded = toLoad;
          if (!silent) success(options.io, `本地翻译模型已加载：${toLoad}`);
        }
      }
    }

    endpointModels = await probeEndpointModels(activeBaseUrl, fetchImpl, 5000);
    if (endpointModels) {
      const resolvedModel = selectedLoaded ?? pickPreferredLocalModel(endpointModels, options.preferredModel);
      const unloadOnExit = /^(?:1|true|yes)$/i.test((options.env ?? process.env).FY_LOCAL_UNLOAD_ON_EXIT ?? '');
      const cleanup =
        unloadOnExit && autoLoaded && selectedLoaded
          ? async (): Promise<void> => {
              await runLms(lmsBin, ['unload', selectedLoaded], 10_000).catch(() => {});
            }
          : undefined;
      return {
        baseUrl: activeBaseUrl,
        modelId: resolvedModel,
        kernel: 'lmstudio',
        kernelLabel: 'LM Studio',
        autoStarted,
        autoLoaded,
        cleanup,
      };
    }
  }

  const fallbackUrls = options.explicitBaseUrl
    ? [activeBaseUrl]
    : [...new Set([activeBaseUrl, 'http://127.0.0.1:1234/v1', 'http://127.0.0.1:1235/v1'])];
  for (const candidateUrl of fallbackUrls) {
    const models = await probeEndpointModels(candidateUrl, fetchImpl, 2000);
    if (models) {
      return {
        baseUrl: candidateUrl,
        modelId: pickPreferredLocalModel(models, options.preferredModel),
        kernel: 'lmstudio',
        kernelLabel: 'LM Studio',
        autoStarted,
        autoLoaded,
      };
    }
  }

  throw new FyError('network', `无法连接本地 LM Studio 服务（${activeBaseUrl}）`, {
    hint: lmsBin
      ? '请确认 LM Studio 本地模型已下载并尝试手动执行 lms server start 与 lms load hy-mt3-1.8b。'
      : '请先安装并启动 LM Studio Local Server（默认端口 1234/1235），或改用 --provider llamacpp / --provider ollama / --base-url。',
  });
}

export interface LocalBridgeOptions {
  io: IO;
  kernel: LocalKernelKind;
  baseUrl: string;
  explicitBaseUrl?: boolean;
  preferredModel?: string | null;
  ggufPath?: string | null;
  preferHyMt?: boolean;
  silent?: boolean;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  findLms?: () => string | null;
  findOllama?: () => string | null;
  findLlamaServer?: () => string | null;
  discoverGguf?: () => string[];
  runLms?: RunLmsCommand;
  spawnLlamaServer?: SpawnLlamaServerFn;
}

export async function ensureLocalBridge(options: LocalBridgeOptions): Promise<LmStudioBridgeResult> {
  const env = options.env ?? process.env;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const silent = options.silent ?? false;
  const ggufPath = options.ggufPath?.trim() || env.FY_GGUF_PATH?.trim() || null;
  const findLlama = options.findLlamaServer ?? (() => findLlamaServerExecutable(env));
  const findLms = options.findLms ?? (() => findLmsExecutable(env));
  const findOllama = options.findOllama ?? (() => findOllamaExecutable(env));
  const discoverGguf = options.discoverGguf ?? (() => discoverLocalGgufFiles(env));

  // Case 1: Explicit --gguf / FY_GGUF_PATH -> launch managed llama.cpp server directly.
  if (ggufPath) {
    if (!existsSync(ggufPath) && !options.spawnLlamaServer) {
      throw new FyError('config', `找不到 GGUF 模型文件：${ggufPath}`, {
        hint: '请确认 --gguf 或 FY_GGUF_PATH 指向存在的 .gguf 文件。',
      });
    }
    const llamaBin = findLlama();
    if (!llamaBin) {
      throw new FyError('config', '未找到 llama-server 可执行文件，无法直接托管 GGUF 模型', {
        hint: '请安装 llama.cpp 并将 llama-server 加入 PATH，或通过 FY_LLAMA_SERVER 指定路径；也可改用 LM Studio / Ollama 加载该 GGUF。',
      });
    }
    const preferredPort = Number(env.FY_LOCAL_PORT ?? 8080) || 8080;
    const managed = await launchManagedLlamaServer({
      io: options.io,
      ggufPath,
      binary: llamaBin,
      preferredPort,
      silent,
      env,
      fetchImpl,
      spawnServer: options.spawnLlamaServer,
    });
    return {
      baseUrl: managed.baseUrl,
      modelId: managed.modelId,
      kernel: 'llamacpp',
      kernelLabel: 'llama.cpp',
      autoStarted: true,
      autoLoaded: true,
      cleanup: managed.cleanup,
    };
  }

  // Case 2: Explicit lmstudio kernel -> use LM Studio auto-bridge directly.
  if (options.kernel === 'lmstudio') {
    return await ensureLmStudioBridge({
      io: options.io,
      baseUrl: options.baseUrl,
      explicitBaseUrl: options.explicitBaseUrl,
      preferredModel: options.preferredModel,
      silent,
      env,
      fetchImpl,
      findLms,
      runLms: options.runLms,
    });
  }

  // Case 3: Explicit ollama kernel -> probe OLLAMA_HOST/11434 first, or guide/start.
  if (options.kernel === 'ollama') {
    const ollamaUrl = options.explicitBaseUrl ? options.baseUrl : normalizeOllamaBaseUrl(env.OLLAMA_HOST);
    const models = await probeEndpointModels(ollamaUrl, fetchImpl, 2000);
    if (models) {
      return {
        baseUrl: ollamaUrl,
        modelId: pickPreferredLocalModel(models, options.preferredModel, options.preferHyMt ?? true),
        kernel: 'ollama',
        kernelLabel: 'Ollama',
        autoStarted: false,
        autoLoaded: false,
      };
    }
    const ollamaBin = findOllama();
    throw new FyError('network', `无法连接本地 Ollama 服务（${ollamaUrl}）`, {
      hint: ollamaBin
        ? '请先启动 Ollama（运行 ollama serve 或打开 Ollama 客户端），并确保已拉取对话模型（如 ollama pull qwen2.5）。'
        : '请先安装并启动 Ollama（https://ollama.com），或使用 --provider local 自动发现其他已运行的本地推理内核。',
    });
  }

  // Case 4: Explicit llamacpp kernel -> probe running llama-server on 8080/8081/explicitBaseUrl, or auto-launch if llama-server + GGUF available.
  if (options.kernel === 'llamacpp') {
    const running = await discoverRunningLocalServers({
      env,
      fetchImpl,
      onlyKernel: 'llamacpp',
      extraBaseUrl: options.explicitBaseUrl ? options.baseUrl : undefined,
    });
    const first = running[0];
    if (first) {
      const modelId = pickPreferredLocalModel(first.models, options.preferredModel, options.preferHyMt ?? true);
      if (!silent) success(options.io, `已连接本地 llama.cpp 服务（${first.baseUrl}）`);
      return {
        baseUrl: first.baseUrl,
        modelId,
        kernel: 'llamacpp',
        kernelLabel: 'llama.cpp',
        autoStarted: false,
        autoLoaded: false,
      };
    }

    const llamaBin = findLlama();
    if (llamaBin) {
      const ggufs = discoverGguf();
      const targetGguf = options.preferredModel
        ? ggufs.find((file) => file.toLowerCase().includes(options.preferredModel!.toLowerCase())) ?? ggufs[0]
        : ggufs[0];
      if (targetGguf) {
        const managed = await launchManagedLlamaServer({
          io: options.io,
          ggufPath: targetGguf,
          binary: llamaBin,
          preferredPort: Number(env.FY_LOCAL_PORT ?? 8080) || 8080,
          silent,
          env,
          fetchImpl,
          spawnServer: options.spawnLlamaServer,
        });
        return {
          baseUrl: managed.baseUrl,
          modelId: managed.modelId,
          kernel: 'llamacpp',
          kernelLabel: 'llama.cpp',
          autoStarted: true,
          autoLoaded: true,
          cleanup: managed.cleanup,
        };
      }
    }

    throw new FyError('network', `未检测到运行中的 llama.cpp 服务（${options.baseUrl}）`, {
      hint: '请先启动 llama-server -m <模型.gguf> --port 8080，或直接运行 fy --gguf <模型.gguf> 由 fy 自动托管启动。',
    });
  }

  // Case 5: Specific OpenAI-compat local engine (vllm / sglang / jan / tabby / xinference)
  if (options.kernel !== 'local') {
    const running = await discoverRunningLocalServers({
      env,
      fetchImpl,
      onlyKernel: options.kernel,
      extraBaseUrl: options.explicitBaseUrl ? options.baseUrl : undefined,
    });
    const matched = running[0];
    if (matched) {
      const modelId = pickPreferredLocalModel(matched.models, options.preferredModel, options.preferHyMt ?? true);
      if (!silent) success(options.io, `已连接本地 ${matched.kernelLabel} 服务（${matched.baseUrl}）`);
      return {
        baseUrl: matched.baseUrl,
        modelId,
        kernel: matched.kernel,
        kernelLabel: matched.kernelLabel,
        autoStarted: false,
        autoLoaded: false,
      };
    }
    const spec = LOCAL_KERNEL_SPECS.find((s) => s.id === options.kernel);
    throw new FyError('network', `无法连接本地 ${spec?.label ?? options.kernel} 服务（${options.baseUrl}）`, {
      hint: `请确认 ${spec?.label ?? options.kernel} 已启动并监听 ${options.baseUrl}，或用 --base-url 指定实际端口。`,
    });
  }

  // Case 6: Universal `local` auto-adapter!
  // Step 6a: Probe ALL running local OpenAI-compatible kernels in parallel first (fastest, kernel-agnostic).
  const runningServers = await discoverRunningLocalServers({
    env,
    fetchImpl,
    extraBaseUrl: options.explicitBaseUrl ? options.baseUrl : undefined,
  });

  if (runningServers.length > 0) {
    // Score servers: prefer exact preferredModel match, then HY-MT / specialized MT model, then any chat LLM.
    const scored = runningServers
      .map((server) => {
        const picked = pickPreferredLocalModel(server.models, options.preferredModel, options.preferHyMt ?? true);
        let score = picked ? 10 : 0;
        if (picked && options.preferredModel && picked.toLowerCase().includes(options.preferredModel.toLowerCase())) {
          score += 100;
        }
        if (picked && isHyMtModel(picked)) score += 50;
        else if (picked && isSpecializedMtModel(picked)) score += 30;
        return { server, picked, score };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (best && best.picked) {
      if (!silent) {
        success(options.io, `已自动连接本地 ${best.server.kernelLabel} 服务（${best.server.baseUrl} · ${best.picked}）`);
      }
      return {
        baseUrl: best.server.baseUrl,
        modelId: best.picked,
        kernel: best.server.kernel,
        kernelLabel: best.server.kernelLabel,
        autoStarted: false,
        autoLoaded: false,
      };
    }
  }

  // Step 6b: Nothing running yet -> auto-launch LM Studio if installed.
  if (findLms()) {
    return await ensureLmStudioBridge({
      io: options.io,
      baseUrl: options.baseUrl,
      explicitBaseUrl: options.explicitBaseUrl,
      preferredModel: options.preferredModel,
      silent,
      env,
      fetchImpl,
      findLms,
      runLms: options.runLms,
    });
  }

  // Step 6c: Fallback to standalone llama-server + discovered local GGUF file if installed.
  const llamaBin = findLlama();
  if (llamaBin) {
    const ggufs = discoverGguf();
    const targetGguf = options.preferredModel
      ? ggufs.find((file) => file.toLowerCase().includes(options.preferredModel!.toLowerCase())) ?? ggufs[0]
      : ggufs[0];
    if (targetGguf) {
      const managed = await launchManagedLlamaServer({
        io: options.io,
        ggufPath: targetGguf,
        binary: llamaBin,
        preferredPort: Number(env.FY_LOCAL_PORT ?? 8080) || 8080,
        silent,
        env,
        fetchImpl,
        spawnServer: options.spawnLlamaServer,
      });
      return {
        baseUrl: managed.baseUrl,
        modelId: managed.modelId,
        kernel: 'llamacpp',
        kernelLabel: 'llama.cpp',
        autoStarted: true,
        autoLoaded: true,
        cleanup: managed.cleanup,
      };
    }
  }

  throw new FyError('network', '未检测到运行中的本地推理内核（LM Studio / llama.cpp / Ollama / vLLM / SGLang 等）', {
    hint: '启动任一本地 OpenAI 兼容服务（如 llama-server --port 8080、ollama serve、vllm serve 或 LM Studio），或用 fy --gguf <模型.gguf> / --base-url http://127.0.0.1:<端口>/v1 直连。',
  });
}
