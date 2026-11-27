import { rm } from 'node:fs/promises';
import { catalogCachePath, probeCachePath } from './paths.js';
import { readJson, writeJsonAtomic } from './jsonStore.js';
import { FyError, isFyError } from './errors.js';
import type { ModelClient, ModelInfo } from './nvidia.js';
import { buildProbeMessages, probeOutputAcceptable, probeSample } from './prompts.js';
import { stripTranslationDecorations } from './translate.js';

export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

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
}

export class ModelCatalog {
  private readonly client: ModelClient;
  private readonly file: string;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(client: ModelClient, options: CatalogOptions = {}) {
    this.client = client;
    this.file = options.file ?? catalogCachePath();
    this.ttlMs = options.ttlMs ?? CATALOG_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  async load(options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<CatalogSnapshot> {
    const cached = await readJson<CatalogCacheFile>(this.file);
    const valid = cached && Array.isArray(cached.models) && typeof cached.fetchedAt === 'number' ? cached : null;
    const fresh = valid !== null && this.now() - valid.fetchedAt < this.ttlMs;

    if (valid && fresh && !options.refresh) {
      return { models: valid.models, fetchedAt: valid.fetchedAt, fromCache: true, stale: false };
    }

    try {
      const models = await this.client.listModels(options.signal);
      const fetchedAt = this.now();
      await writeJsonAtomic(this.file, { fetchedAt, models } satisfies CatalogCacheFile);
      return { models, fetchedAt, fromCache: false, stale: false };
    } catch (error) {
      if (valid) {
        return { models: valid.models, fetchedAt: valid.fetchedAt, fromCache: true, stale: true };
      }
      throw error;
    }
  }

  async invalidate(): Promise<void> {
    await rm(this.file, { force: true }).catch(() => {});
  }

  async peek(): Promise<{ fetchedAt: number; count: number } | null> {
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

export class ProbeStore {
  private readonly file: string;

  constructor(file: string = probeCachePath()) {
    this.file = file;
  }

  async all(): Promise<Record<string, ProbeRecord>> {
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
    const all = await this.all();
    all[modelId] = record;
    await writeJsonAtomic(this.file, all);
  }
}

export interface ProbeOptions {
  signal?: AbortSignal;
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
      options.signal,
    );
    const latencyMs = now() - startedAt;
    const text = stripTranslationDecorations(result.text).text.trim();
    if (!text) {
      return { status: 'invalid', at: startedAt, latencyMs, detail: '探测返回空文本' };
    }
    if (!probeOutputAcceptable(text, targetLanguage)) {
      return {
        status: 'invalid',
        at: startedAt,
        latencyMs,
        detail: `探测译文未遵循目标语言（期望 ${probeSample(targetLanguage).expectedScript} 文字）`,
      };
    }
    if (result.finishReason === 'length') {
      return { status: 'invalid', at: startedAt, latencyMs, detail: '探测响应被截断' };
    }
    return { status: 'verified', at: startedAt, latencyMs };
  } catch (error) {
    const latencyMs = now() - startedAt;
    if (!isFyError(error)) {
      return { status: 'unavailable', at: startedAt, latencyMs, detail: error instanceof Error ? error.message : String(error) };
    }
    if (error.code === 'aborted') throw error;
    const transient = error.code === 'rate_limit' || error.code === 'network' || error.code === 'timeout' || (error.status ?? 0) >= 500;
    return {
      status: transient ? 'unavailable' : 'invalid',
      at: startedAt,
      latencyMs,
      detail: error.message,
    };
  }
}

export function assertModelSelected(model: string | null): string {
  if (!model) {
    throw new FyError('config', '尚未选择模型', {
      hint: '运行 fy 进入交互会话完成首次配置，或用 -m <模型ID> 指定模型。',
    });
  }
  return model;
}