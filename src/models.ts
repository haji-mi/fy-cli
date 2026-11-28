import { rm } from 'node:fs/promises';
import { catalogCachePath, probeCachePath } from './paths.js';
import { readJson, writeJsonAtomic } from './jsonStore.js';
import { FyError, isFyError, type ErrorCode } from './errors.js';
import type { ModelClient, ModelInfo } from './nvidia.js';
import { buildProbeMessages, probeOutputAcceptable, probeSample } from './prompts.js';
import { stripTranslationDecorations } from './translate.js';

export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PROBE_CONCURRENCY = 6;
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export type ModelStatus = 'verified' | 'unverified' | 'unavailable' | 'invalid';

export const STATUS_LABELS: Record<ModelStatus, string> = {
  verified: '已验证',
  unverified: '未验证',
  unavailable: '当前不可用',
  invalid: '已失效',
};

export interface ProbeRecord {
  status: ModelStatus;
  at: number;
  latencyMs?: number;
  detail?: string;
  errorCode?: ErrorCode;
}

export interface CatalogSnapshot {
  models: ModelInfo[];
  fetchedAt: number;
  fromCache: boolean;
  stale: boolean;
}

interface CatalogCacheFile {
  fetchedAt: number;
  models: ModelInfo[];
}

export interface CatalogOptions {
  file?: string;
  ttlMs?: number;
  now?: () => number;
  persist?: boolean;
}

export class ModelCatalog {
  private readonly client: ModelClient;
  private readonly file: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly persist: boolean;
  private memorySnapshot: CatalogCacheFile | null = null;

  constructor(client: ModelClient, options: CatalogOptions = {}) {
    this.client = client;
    this.file = options.file ?? catalogCachePath();
    this.ttlMs = options.ttlMs ?? CATALOG_TTL_MS;
    this.now = options.now ?? Date.now;
    this.persist = options.persist ?? true;
  }

  async load(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<CatalogSnapshot> {
    if (!this.persist) {
      if (this.memorySnapshot && !options.refresh) {
        return {
          models: [...this.memorySnapshot.models],
          fetchedAt: this.memorySnapshot.fetchedAt,
          fromCache: true,
          stale: false,
        };
      }
      const models = await this.client.listModels(options.signal);
      const fetchedAt = this.now();
      this.memorySnapshot = { fetchedAt, models: [...models] };
      return { models: [...models], fetchedAt, fromCache: false, stale: false };
    }

    const cached = await readJson<CatalogCacheFile>(this.file);
    const valid = cached && Array.isArray(cached.models) && typeof cached.fetchedAt === 'number' ? cached : null;
    const fresh = valid !== null && this.now() - valid.fetchedAt < this.ttlMs;

    if (valid && fresh && !options.refresh) {
      this.memorySnapshot = { fetchedAt: valid.fetchedAt, models: [...valid.models] };
      return { models: valid.models, fetchedAt: valid.fetchedAt, fromCache: true, stale: false };
    }

    try {
      const models = await this.client.listModels(options.signal);
      const fetchedAt = this.now();
      this.memorySnapshot = { fetchedAt, models: [...models] };
      await writeJsonAtomic(this.file, { fetchedAt, models } satisfies CatalogCacheFile);
      return { models, fetchedAt, fromCache: false, stale: false };
    } catch (error) {
      if (valid) {
        return { models: valid.models, fetchedAt: valid.fetchedAt, fromCache: true, stale: true };
      }
      throw error;
    }
  }

  setModels(models: readonly ModelInfo[], fetchedAt: number = this.now()): void {
    this.memorySnapshot = { fetchedAt, models: [...models] };
  }

  removeModel(modelId: string): void {
    if (!this.memorySnapshot) return;
    this.memorySnapshot = {
      fetchedAt: this.memorySnapshot.fetchedAt,
      models: this.memorySnapshot.models.filter((model) => model.id !== modelId),
    };
  }

  current(): ModelInfo[] {
    return this.memorySnapshot ? [...this.memorySnapshot.models] : [];
  }

  async invalidate(): Promise<void> {
    this.memorySnapshot = null;
    if (this.persist) {
      await rm(this.file, { force: true }).catch(() => {});
    }
  }

  async peek(): Promise<{ fetchedAt: number; count: number } | null> {
    if (this.memorySnapshot) {
      return { fetchedAt: this.memorySnapshot.fetchedAt, count: this.memorySnapshot.models.length };
    }
    if (!this.persist) return null;
    const cached = await readJson<CatalogCacheFile>(this.file);
    if (!cached || !Array.isArray(cached.models) || typeof cached.fetchedAt !== 'number') return null;
    return { fetchedAt: cached.fetchedAt, count: cached.models.length };
  }
}

function subsequenceScore(text: string, query: string): number {
  let index = 0;
  for (const char of query) {
    index = text.indexOf(char, index);
    if (index === -1) return 0;
    index += 1;
  }
  return 1;
}

export function searchModels(models: readonly ModelInfo[], query: string): ModelInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...models].sort((a, b) => a.id.localeCompare(b.id));
  const scored: { model: ModelInfo; score: number }[] = [];
  for (const model of models) {
    const id = model.id.toLowerCase();
    const owner = (model.ownedBy ?? '').toLowerCase();
    let score = 0;
    if (id === q) score = 100;
    else if (id.startsWith(q)) score = 80;
    else if (id.includes(q)) score = 60;
    else if (owner.includes(q)) score = 40;
    else if (subsequenceScore(id, q)) score = 20;
    if (score > 0) scored.push({ model, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.model.id.localeCompare(b.model.id))
    .map((entry) => entry.model);
}

interface ProbeCacheFile {
  [modelId: string]: ProbeRecord;
}

export interface ProbeStoreOptions {
  file?: string;
  persist?: boolean;
}

export class ProbeStore {
  private readonly file: string;
  private readonly persist: boolean;
  private memory: Record<string, ProbeRecord> = {};

  constructor(fileOrOptions: string | ProbeStoreOptions = {}) {
    if (typeof fileOrOptions === 'string') {
      this.file = fileOrOptions;
      this.persist = true;
    } else {
      this.file = fileOrOptions.file ?? probeCachePath();
      this.persist = fileOrOptions.persist ?? true;
    }
  }

  async all(): Promise<Record<string, ProbeRecord>> {
    if (!this.persist) return { ...this.memory };
    const raw = await readJson<ProbeCacheFile>(this.file);
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, ProbeRecord> = {};
    for (const [id, record] of Object.entries(raw)) {
      if (record && typeof record.status === 'string' && record.status in STATUS_LABELS) {
        out[id] = record;
      }
    }
    return out;
  }

  async get(modelId: string): Promise<ProbeRecord | null> {
    return (await this.all())[modelId] ?? null;
  }

  async set(modelId: string, record: ProbeRecord): Promise<void> {
    if (!this.persist) {
      this.memory[modelId] = record;
      return;
    }
    const all = await this.all();
    all[modelId] = record;
    await writeJsonAtomic(this.file, all);
  }

  async delete(modelId: string): Promise<void> {
    if (!this.persist) {
      delete this.memory[modelId];
      return;
    }
    const all = await this.all();
    delete all[modelId];
    await writeJsonAtomic(this.file, all);
  }

  async replaceAll(records: Record<string, ProbeRecord>): Promise<void> {
    if (!this.persist) {
      this.memory = { ...records };
      return;
    }
    await writeJsonAtomic(this.file, records);
  }

  async clear(): Promise<void> {
    this.memory = {};
    if (this.persist) {
      await rm(this.file, { force: true }).catch(() => {});
    }
  }
}

export interface ProbeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => number;
}

export async function probeModel(
  client: ModelClient,
  modelId: string,
  targetLanguage: string,
  options: ProbeOptions = {},
): Promise<ProbeRecord> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const timeoutMs = options.timeoutMs;
  const timeoutSignal = timeoutMs !== undefined && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const requestSignal =
    options.signal && timeoutSignal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : options.signal ?? timeoutSignal;

  try {
    const result = await client.chat(
      {
        model: modelId,
        messages: buildProbeMessages(targetLanguage),
        temperature: 0,
        max_tokens: 256,
        targetLanguage,
        tone: 'neutral',
      },
      requestSignal,
    );
    const latencyMs = Math.max(0, now() - startedAt);
    const text = stripTranslationDecorations(result.text).text.trim();
    if (!text) {
      return { status: 'invalid', at: startedAt, latencyMs, detail: '探测返回空文本', errorCode: 'empty_response' };
    }
    if (!probeOutputAcceptable(text, targetLanguage)) {
      return {
        status: 'invalid',
        at: startedAt,
        latencyMs,
        detail: `探测译文未遵循目标语言（期望 ${probeSample(targetLanguage).expectedScript} 文字）`,
        errorCode: 'model',
      };
    }
    if (result.finishReason === 'length') {
      return { status: 'invalid', at: startedAt, latencyMs, detail: '探测响应被截断', errorCode: 'model' };
    }
    return { status: 'verified', at: startedAt, latencyMs };
  } catch (error) {
    const latencyMs = Math.max(0, now() - startedAt);
    if (options.signal?.aborted) {
      throw isFyError(error) && error.code === 'aborted'
        ? error
        : new FyError('aborted', '请求已取消', { cause: error });
    }
    if (timeoutSignal?.aborted) {
      return {
        status: 'unavailable',
        at: startedAt,
        latencyMs,
        detail: `连通性测试超时（${Math.max(1, Math.round((timeoutMs ?? 0) / 1000))}s）`,
        errorCode: 'timeout',
      };
    }
    if (!isFyError(error)) {
      return {
        status: 'unavailable',
        at: startedAt,
        latencyMs,
        detail: error instanceof Error ? error.message : String(error),
        errorCode: 'network',
      };
    }
    if (error.code === 'aborted') throw error;
    const transient =
      error.code === 'rate_limit' ||
      error.code === 'network' ||
      error.code === 'timeout' ||
      (error.status ?? 0) >= 500;
    return {
      status: transient ? 'unavailable' : 'invalid',
      at: startedAt,
      latencyMs,
      detail: error.message,
      errorCode: error.code,
    };
  }
}

export interface ReachableModel {
  model: ModelInfo;
  record: ProbeRecord;
}

export interface ProbeProgress {
  completed: number;
  total: number;
  modelId: string;
  record: ProbeRecord;
  reachableCount: number;
}

export interface DiscoverOptions {
  concurrency?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => number;
  extraModels?: readonly string[];
  models?: readonly ModelInfo[];
  secondaryTargetLanguage?: string;
  onProgress?: (progress: ProbeProgress) => void;
}

export interface DiscoveryResult {
  total: number;
  reachable: ReachableModel[];
  unreachableCount: number;
  records: Record<string, ProbeRecord>;
  fetchedAt: number;
  authError?: string;
}

export async function discoverReachableModels(
  client: ModelClient,
  targetLanguage: string,
  options: DiscoverOptions = {},
): Promise<DiscoveryResult> {
  const now = options.now ?? Date.now;
  const fetchedAt = now();
  const baseModels = options.models ? [...options.models] : await client.listModels(options.signal);
  const byId = new Map<string, ModelInfo>();
  for (const model of baseModels) {
    const id = model.id.trim();
    if (id && !byId.has(id)) {
      byId.set(id, { id, ownedBy: model.ownedBy ?? null });
    }
  }
  for (const extra of options.extraModels ?? []) {
    const id = extra.trim();
    if (id && !byId.has(id)) {
      byId.set(id, { id, ownedBy: null });
    }
  }

  const candidates = [...byId.values()];
  if (candidates.length === 0) {
    return { total: 0, reachable: [], unreachableCount: 0, records: {}, fetchedAt };
  }

  const concurrency = Math.max(1, Math.min(16, Math.floor(options.concurrency ?? DEFAULT_PROBE_CONCURRENCY)));
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const internalAbort = new AbortController();
  const combinedSignal = options.signal ? AbortSignal.any([options.signal, internalAbort.signal]) : internalAbort.signal;

  const records: Record<string, ProbeRecord> = {};
  const reachable: ReachableModel[] = [];
  let completed = 0;
  let nextIndex = 0;
  let authError: string | undefined;

  const worker = async (): Promise<void> => {
    while (true) {
      if (options.signal?.aborted || internalAbort.signal.aborted) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= candidates.length) return;
      const candidate = candidates[index] as ModelInfo;
      let record: ProbeRecord;
      try {
        record = await probeModel(client, candidate.id, targetLanguage, {
          signal: combinedSignal,
          timeoutMs,
          now,
        });
      } catch (error) {
        if (options.signal?.aborted) throw error;
        if (internalAbort.signal.aborted) return;
        throw error;
      }

      if (internalAbort.signal.aborted && !options.signal?.aborted) return;

      records[candidate.id] = record;
      if (record.status === 'verified') {
        reachable.push({ model: candidate, record });
      }
      completed += 1;
      options.onProgress?.({
        completed,
        total: candidates.length,
        modelId: candidate.id,
        record,
        reachableCount: reachable.length,
      });

      if (record.errorCode === 'auth') {
        authError = record.detail ?? 'API Key 鉴权失败';
        internalAbort.abort();
        return;
      }
    }
  };

  const workerCount = Math.min(concurrency, candidates.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (options.signal?.aborted) {
    throw new FyError('aborted', '已取消模型连通性检测');
  }

  // Stage 2 (bidirectional funnel): when a secondary target language is requested (e.g. zh<->en),
  // verify only Stage-1-verified models in the reverse direction so one-way/echo models are filtered out.
  const secondaryLang = options.secondaryTargetLanguage;
  if (secondaryLang && secondaryLang !== targetLanguage && reachable.length > 0 && !authError) {
    const stage1 = [...reachable];
    reachable.length = 0;
    let stage2Index = 0;
    const stage2Worker = async (): Promise<void> => {
      while (true) {
        if (options.signal?.aborted) return;
        const idx = stage2Index;
        stage2Index += 1;
        if (idx >= stage1.length) return;
        const entry = stage1[idx] as ReachableModel;
        const reverseRecord = await probeModel(client, entry.model.id, secondaryLang, {
          signal: options.signal,
          timeoutMs,
          now,
        });
        if (reverseRecord.status === 'verified') {
          const avgLatency = Math.round(
            ((entry.record.latencyMs ?? 0) + (reverseRecord.latencyMs ?? 0)) / 2,
          );
          const merged: ProbeRecord = {
            ...entry.record,
            latencyMs: avgLatency,
          };
          records[entry.model.id] = merged;
          reachable.push({ model: entry.model, record: merged });
        } else {
          records[entry.model.id] = {
            ...reverseRecord,
            detail: `双向复核未通过（${secondaryLang}）：${reverseRecord.detail ?? '无法正确翻译'}`,
          };
        }
      }
    };
    const stage2Workers = Math.min(concurrency, stage1.length);
    await Promise.all(Array.from({ length: stage2Workers }, () => stage2Worker()));
    if (options.signal?.aborted) {
      throw new FyError('aborted', '已取消模型连通性检测');
    }
  }

  reachable.sort((a, b) => {
    const latencyA = a.record.latencyMs ?? Number.MAX_SAFE_INTEGER;
    const latencyB = b.record.latencyMs ?? Number.MAX_SAFE_INTEGER;
    return latencyA - latencyB || a.model.id.localeCompare(b.model.id);
  });

  return {
    total: candidates.length,
    reachable,
    unreachableCount: candidates.length - reachable.length,
    records,
    fetchedAt,
    authError,
  };
}

export function assertModelSelected(model: string | null): string {
  if (!model) {
    throw new FyError('config', '尚未选择模型', {
      hint: '直接运行 fy 进入交互会话自动检测可连通模型，或用 -m <模型ID> 指定模型。',
    });
  }
  return model;
}
