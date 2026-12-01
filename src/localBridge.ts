import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FyError } from './errors.js';
import type { FetchLike } from './openaiCompat.js';
import { dim, success, type IO } from './ui.js';

export const HY_MT_MODEL_PATTERN = /(?:^|[/\-_.])(?:hy-?mt|hunyuan-?mt)(?:$|[/\-_.0-9])/i;
const LOCAL_EMBEDDING_PATTERN = /(?:^|[/\-_.])(?:embed|embeddings?|rerank(?:er)?|bge|e5|nomic-embed)(?:$|[/\-_.0-9])/i;

export function isHyMtModel(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  return HY_MT_MODEL_PATTERN.test(modelId.trim());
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

export function findLmsExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (filePath: string) => boolean = existsSync,
): string | null {
  const binaryName = platform === 'win32' ? 'lms.exe' : 'lms';
  const defaultBin = path.join(os.homedir(), '.lmstudio', 'bin', binaryName);
  if (exists(defaultBin)) return defaultBin;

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

export function pickPreferredLocalModel(models: readonly string[], preferred?: string | null): string | null {
  const cleaned = models.map((m) => m.trim()).filter((m) => m && !LOCAL_EMBEDDING_PATTERN.test(m));
  if (cleaned.length === 0) return null;
  if (preferred?.trim()) {
    const needle = preferred.trim().toLowerCase();
    const exact = cleaned.find((m) => m.toLowerCase() === needle);
    if (exact) return exact;
    const partial = cleaned.find((m) => m.toLowerCase().includes(needle));
    if (partial) return partial;
  }
  const hyModel = cleaned.find((m) => isHyMtModel(m));
  if (hyModel) return hyModel;
  return cleaned[0] ?? null;
}

async function probeEndpointModels(baseUrl: string, fetchImpl: FetchLike, timeoutMs = 2500): Promise<string[] | null> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { data?: Array<{ id?: unknown }> };
    if (!Array.isArray(payload?.data)) return null;
    return payload.data
      .map((entry) => (typeof entry?.id === 'string' ? entry.id.trim() : ''))
      .filter(Boolean);
  } catch {
    return null;
  }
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
  autoStarted: boolean;
  autoLoaded: boolean;
}

export async function ensureLmStudioBridge(options: LmStudioBridgeOptions): Promise<LmStudioBridgeResult> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const runLms: RunLmsCommand = options.runLms ?? defaultRunLmsCommand;
  const silent = options.silent ?? false;
  let activeBaseUrl = options.baseUrl.replace(/\/+$/, '');
  let autoStarted = false;
  let autoLoaded = false;

  // 1. If user explicitly supplied --base-url / FY_BASE_URL, probe it directly first.
  if (options.explicitBaseUrl) {
    const models = await probeEndpointModels(activeBaseUrl, fetchImpl);
    if (models) {
      return {
        baseUrl: activeBaseUrl,
        modelId: pickPreferredLocalModel(models, options.preferredModel),
        autoStarted: false,
        autoLoaded: false,
      };
    }
  }

  // 2. Check lms CLI to discover active server port or auto-start local server.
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

    // 3. Check loaded models in memory; auto-load HY-MT or preferred model if none loaded.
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
      return {
        baseUrl: activeBaseUrl,
        modelId: resolvedModel,
        autoStarted,
        autoLoaded,
      };
    }
  }

  // 4. Fallback without lms CLI: probe default LM Studio ports directly (1234, 1235).
  const fallbackUrls = options.explicitBaseUrl
    ? [activeBaseUrl]
    : [...new Set([activeBaseUrl, 'http://127.0.0.1:1234/v1', 'http://127.0.0.1:1235/v1'])];
  for (const candidateUrl of fallbackUrls) {
    const models = await probeEndpointModels(candidateUrl, fetchImpl);
    if (models) {
      return {
        baseUrl: candidateUrl,
        modelId: pickPreferredLocalModel(models, options.preferredModel),
        autoStarted,
        autoLoaded,
      };
    }
  }

  throw new FyError('network', `无法连接本地 LM Studio 服务（${activeBaseUrl}）`, {
    hint: lmsBin
      ? '请确认 LM Studio 本地模型已下载并尝试手动执行 lms server start 与 lms load hy-mt3-1.8b。'
      : '请先安装并启动 LM Studio Local Server（默认端口 1234/1235），或通过 --base-url 指定本地推理服务地址。',
  });
}
