import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { NvidiaClient } from '../src/nvidia.js';
import {
  CATALOG_TTL_MS,
  ModelCatalog,
  ProbeStore,
  assertModelSelected,
  discoverReachableModels,
  isLikelyNonChatModel,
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

describe('in-memory catalog and probe store', () => {
  it('keeps ModelCatalog strictly in memory when persist is false', async () => {
    const file = path.join(tmp.dir, 'models.json');
    const client = makeClient(async () => modelsResponse(['a/fast', 'b/slow']));
    const catalog = new ModelCatalog(client, { file, persist: false });

    const loaded = await catalog.load();
    expect(loaded.models.map((m) => m.id)).toEqual(['a/fast', 'b/slow']);
    expect(existsSync(file)).toBe(false);

    catalog.setModels([{ id: 'a/fast', ownedBy: 'a' }], 1234);
    expect(catalog.current().map((m) => m.id)).toEqual(['a/fast']);
    expect(await catalog.peek()).toEqual({ fetchedAt: 1234, count: 1 });

    catalog.removeModel('a/fast');
    expect(catalog.current()).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it('keeps ProbeStore strictly in memory when persist is false', async () => {
    const file = path.join(tmp.dir, 'probes.json');
    const store = new ProbeStore({ file, persist: false });
    await store.set('m1', { status: 'verified', at: 1, latencyMs: 50 });
    await store.set('m2', { status: 'invalid', at: 2 });
    expect(existsSync(file)).toBe(false);

    await store.replaceAll({ m1: { status: 'verified', at: 1, latencyMs: 50 } });
    expect(Object.keys(await store.all())).toEqual(['m1']);
    await store.delete('m1');
    expect(await store.get('m1')).toBeNull();
    expect(existsSync(file)).toBe(false);
  });
});

describe('discoverReachableModels', () => {
  it('probes catalog concurrently, keeps only reachable models, and sorts by latency', async () => {
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) {
        return modelsResponse(['slow/model', 'broken/404', 'fast/model', 'wrong-lang/model']);
      }
      const body = JSON.parse(String(init.body)) as { model: string };
      if (body.model === 'slow/model') {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return chatResponse('今天天气很好。');
      }
      if (body.model === 'fast/model') {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return chatResponse('今天天气很好。');
      }
      if (body.model === 'broken/404') {
        return jsonResponse({}, 404);
      }
      return chatResponse('The weather is nice today.');
    });

    const progressEvents: number[] = [];
    const result = await discoverReachableModels(client, 'zh', {
      concurrency: 4,
      onProgress: (p) => progressEvents.push(p.completed),
    });

    expect(result.total).toBe(4);
    expect(result.reachable.map((entry) => entry.model.id)).toEqual(['fast/model', 'slow/model']);
    expect(result.unreachableCount).toBe(2);
    expect(progressEvents).toEqual([1, 2, 3, 4]);
    expect(result.authError).toBeUndefined();
  });

  it('includes extraModels even if absent from /models', async () => {
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['broken/model']);
      const body = JSON.parse(String(init.body)) as { model: string };
      if (body.model === 'custom/model') return chatResponse('你好世界');
      return jsonResponse({}, 404);
    });

    const result = await discoverReachableModels(client, 'zh', { extraModels: ['custom/model'] });
    expect(result.total).toBe(2);
    expect(result.reachable.map((entry) => entry.model.id)).toEqual(['custom/model']);
  });

  it('marks hanging models as unavailable when probe timeout expires', async () => {
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['hang/model', 'ok/model']);
      const body = JSON.parse(String(init.body)) as { model: string };
      if (body.model === 'hang/model') {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return chatResponse('今天天气很好。');
    });

    const result = await discoverReachableModels(client, 'zh', { timeoutMs: 40, concurrency: 2 });
    expect(result.reachable.map((entry) => entry.model.id)).toEqual(['ok/model']);
    expect(result.records['hang/model']?.status).toBe('unavailable');
    expect(result.records['hang/model']?.errorCode).toBe('timeout');
  });

  it('short-circuits remaining probes on 401 auth failure', async () => {
    let chatCalls = 0;
    const client = makeClient(async (url) => {
      if (url.endsWith('/models')) return modelsResponse(['m1', 'm2', 'm3', 'm4', 'm5']);
      chatCalls += 1;
      return jsonResponse({ error: 'unauthorized' }, 401);
    });

    const result = await discoverReachableModels(client, 'zh', { concurrency: 1 });
    expect(result.reachable).toEqual([]);
    expect(result.authError).toBeTruthy();
    expect(chatCalls).toBe(1);
  });

  it('filters out one-way models that fail reverse-direction check when secondaryTargetLanguage is set', async () => {
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['oneway/m', 'bilingual/m', 'dead/m']);
      const body = JSON.parse(String(init.body)) as { model: string; messages: { content: string }[] };
      const user = body.messages[1]?.content ?? '';
      if (body.model === 'dead/m') return jsonResponse({}, 404);
      if (user.includes('The weather is nice today')) {
        // Both pass en -> zh
        return chatResponse('今天天气很好，我想喝一杯茶。');
      }
      // Reverse probe (zh -> en): oneway/m echoes Chinese, bilingual/m translates to English
      if (body.model === 'oneway/m') return chatResponse('今天天气很好，我想喝一杯茶。');
      return chatResponse('The weather is nice today, and I would like a cup of tea.');
    });

    const result = await discoverReachableModels(client, 'zh', {
      concurrency: 3,
      secondaryTargetLanguage: 'en',
    });
    expect(result.reachable.map((entry) => entry.model.id)).toEqual(['bilingual/m']);
    expect(result.records['oneway/m']?.status).toBe('invalid');
    expect(result.records['oneway/m']?.detail).toContain('双向复核未通过');
  });

  it('skips non-chat models (embeddings, audio, image, guard) before probing', async () => {
    const probed: string[] = [];
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) {
        return modelsResponse([
          'baai/bge-m3-embed',
          'openai/whisper-large-v3',
          'black-forest-labs/flux.1-dev',
          'nvidia/nemoguard-content-safety',
          'qwen/qwen2.5-32b-instruct',
        ]);
      }
      const body = JSON.parse(String(init.body)) as { model: string };
      probed.push(body.model);
      return chatResponse('今天天气很好。');
    });

    expect(isLikelyNonChatModel('baai/bge-m3-embed')).toBe(true);
    expect(isLikelyNonChatModel('qwen/qwen2.5-32b-instruct')).toBe(false);

    const result = await discoverReachableModels(client, 'zh', { concurrency: 4 });
    expect(probed).toEqual(['qwen/qwen2.5-32b-instruct']);
    expect(result.skippedNonChatCount).toBe(4);
    expect(result.reachable.map((e) => e.model.id)).toEqual(['qwen/qwen2.5-32b-instruct']);
  });

  it('prioritizes mainstream chat families when capping candidates and penalizes tiny models on auto-pick', async () => {
    const probed: string[] = [];
    const client = makeClient(async (url, init) => {
      if (url.endsWith('/models')) {
        return modelsResponse([
          'acme/obscure-a',
          'acme/obscure-b',
          'meta/llama-3.2-1b-instruct',
          'qwen/qwen2.5-32b-instruct',
          'deepseek-ai/deepseek-v3',
        ]);
      }
      const body = JSON.parse(String(init.body)) as { model: string };
      probed.push(body.model);
      if (body.model === 'qwen/qwen2.5-32b-instruct') {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return chatResponse('今天天气很好。');
    });

    const capped = await discoverReachableModels(client, 'zh', { maxCandidates: 3, concurrency: 3 });
    expect(capped.cappedCount).toBe(2);
    expect(probed).toContain('qwen/qwen2.5-32b-instruct');
    expect(probed).toContain('deepseek-ai/deepseek-v3');
    // Capable 32B/flagship models should rank ahead of a slightly faster 1B tiny model
    expect(capped.reachable[0]?.model.id).not.toBe('meta/llama-3.2-1b-instruct');
  });
});