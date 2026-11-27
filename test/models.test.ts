import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { NvidiaClient } from '../src/nvidia.js';
import {
  CATALOG_TTL_MS,
  ModelCatalog,
  ProbeStore,
  assertModelSelected,
  probeModel,
  searchModels,
} from '../src/models.js';
import { chatResponse, jsonResponse, makeTmpDir, modelsResponse, recordingSleep } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';
const MODELS = [
  { id: 'qwen/qwen3-coder', ownedBy: 'qwen' },
  { id: 'meta/llama-3.1-70b-instruct', ownedBy: 'meta' },
  { id: 'nvidia/nemotron-4-340b-instruct', ownedBy: 'nvidia' },
  { id: 'deepseek-ai/deepseek-r1', ownedBy: 'deepseek-ai' },
];

let tmp: { dir: string; cleanup: () => Promise<void> };

beforeEach(async () => {
  tmp = await makeTmpDir();
});

afterEach(async () => {
  await tmp.cleanup();
});

function makeClient(fetchImpl: ConstructorParameters<typeof NvidiaClient>[0]['fetchImpl']) {
  return new NvidiaClient({ apiKey: KEY, fetchImpl, sleep: recordingSleep().sleep, retry: { maxRetries: 0 } });
}

describe('ModelCatalog caching', () => {
  it('fetches once and serves the fresh cache', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return modelsResponse(MODELS.map((m) => m.id));
    });
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json') });
    const first = await catalog.load();
    const second = await catalog.load();
    expect(calls).toBe(1);
    expect(first.fromCache).toBe(false);
    expect(second.fromCache).toBe(true);
    expect(second.models).toHaveLength(4);
  });

  it('refetches when the cache is older than the TTL', async () => {
    let calls = 0;
    let now = 1_000_000;
    const client = makeClient(async () => {
      calls += 1;
      return modelsResponse(['a/b']);
    });
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json'), now: () => now });
    await catalog.load();
    now += CATALOG_TTL_MS + 1;
    const snapshot = await catalog.load();
    expect(calls).toBe(2);
    expect(snapshot.fromCache).toBe(false);
  });

  it('honours manual refresh', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return modelsResponse(['a/b']);
    });
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json') });
    await catalog.load();
    await catalog.load({ refresh: true });
    expect(calls).toBe(2);
  });

  it('falls back to a stale cache when the network fails', async () => {
    let calls = 0;
    let now = 1_000_000;
    const client = makeClient(async () => {
      calls += 1;
      if (calls === 1) return modelsResponse(['a/b']);
      throw new TypeError('fetch failed');
    });
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json'), now: () => now });
    await catalog.load();
    now += CATALOG_TTL_MS + 1;
    const snapshot = await catalog.load();
    expect(snapshot.stale).toBe(true);
    expect(snapshot.models).toHaveLength(1);
  });

  it('propagates the error when there is no cache', async () => {
    const client = makeClient(async () => jsonResponse({}, 401));
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json') });
    await expect(catalog.load()).rejects.toMatchObject({ code: 'auth' });
  });

  it('peek reads the cache without network access', async () => {
    let calls = 0;
    const client = makeClient(async () => {
      calls += 1;
      return modelsResponse(['a/b']);
    });
    const catalog = new ModelCatalog(client, { file: path.join(tmp.dir, 'models.json') });
    expect(await catalog.peek()).toBeNull();
    await catalog.load();
    const peeked = await catalog.peek();
    expect(peeked?.count).toBe(1);
    expect(calls).toBe(1);
  });
});

describe('searchModels', () => {
  it('returns everything sorted when the query is empty', () => {
    expect(searchModels(MODELS, '  ').map((m) => m.id)).toEqual([...MODELS.map((m) => m.id)].sort());
  });

  it('ranks exact, prefix, substring and provider matches', () => {
    expect(searchModels(MODELS, 'meta/llama-3.1-70b-instruct')[0]?.id).toBe('meta/llama-3.1-70b-instruct');
    expect(searchModels(MODELS, 'llama')[0]?.id).toBe('meta/llama-3.1-70b-instruct');
    expect(searchModels(MODELS, 'deepseek')[0]?.id).toBe('deepseek-ai/deepseek-r1');
    expect(searchModels(MODELS, 'qwen').map((m) => m.id)).toEqual(['qwen/qwen3-coder']);
  });

  it('supports fuzzy subsequence matching', () => {
    expect(searchModels(MODELS, 'nmtrn').map((m) => m.id)).toContain('nvidia/nemotron-4-340b-instruct');
  });

  it('returns nothing for unmatched queries', () => {
    expect(searchModels(MODELS, 'zzzzzz')).toEqual([]);
  });
});

describe('probeModel', () => {
  it('marks a model verified when it follows the target language', async () => {
    const client = makeClient(async () => chatResponse('今天天气很好，我想喝一杯茶。'));
    const record = await probeModel(client, 'm', 'zh');
    expect(record.status).toBe('verified');
    expect(record.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('marks a model invalid when it answers in the wrong script', async () => {
    const client = makeClient(async () => chatResponse('The weather is nice today.'));
    const record = await probeModel(client, 'm', 'zh');
    expect(record.status).toBe('invalid');
    expect(record.detail).toContain('目标语言');
  });

  it('marks a model invalid on empty output', async () => {
    const client = makeClient(async () => chatResponse('   '));
    expect((await probeModel(client, 'm', 'zh')).status).toBe('invalid');
  });

  it('marks a model invalid when truncated', async () => {
    const client = makeClient(async () => chatResponse('今天天气很好', 'length'));
    expect((await probeModel(client, 'm', 'zh')).status).toBe('invalid');
  });

  it('marks auth failures invalid and rate limits unavailable', async () => {
    const unauthorized = makeClient(async () => jsonResponse({}, 401));
    expect((await probeModel(unauthorized, 'm', 'zh')).status).toBe('invalid');
    const limited = makeClient(async () => jsonResponse({}, 429));
    expect((await probeModel(limited, 'm', 'zh')).status).toBe('unavailable');
    const missing = makeClient(async () => jsonResponse({}, 404));
    expect((await probeModel(missing, 'm', 'zh')).status).toBe('invalid');
  });

  it('accepts latin-script targets translated away from Chinese', async () => {
    const client = makeClient(async () => chatResponse('The weather is nice today.'));
    expect((await probeModel(client, 'm', 'en')).status).toBe('verified');
  });
});

describe('ProbeStore', () => {
  it('persists records per model', async () => {
    const store = new ProbeStore(path.join(tmp.dir, 'probes.json'));
    expect(await store.get('m')).toBeNull();
    await store.set('m', { status: 'verified', at: 1, latencyMs: 120 });
    await store.set('n', { status: 'invalid', at: 2, detail: '权限不足' });
    expect((await store.get('m'))?.status).toBe('verified');
    expect(Object.keys(await store.all())).toEqual(['m', 'n']);
  });

  it('ignores corrupt cache content', async () => {
    const { writeFile } = await import('node:fs/promises');
    const file = path.join(tmp.dir, 'probes.json');
    await writeFile(file, '{"m":{"status":"bogus"}}', 'utf8');
    expect(await new ProbeStore(file).all()).toEqual({});
  });
});

describe('assertModelSelected', () => {
  it('throws a config error when no model is chosen', () => {
    expect(() => assertModelSelected(null)).toThrowError(/尚未选择模型/);
    expect(assertModelSelected('m')).toBe('m');
  });
});