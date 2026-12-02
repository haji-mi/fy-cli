import { describe, expect, it } from 'vitest';
import { createFreshPreferences } from '../src/config.js';
import { ModelCatalog, ProbeStore } from '../src/models.js';
import { NvidiaClient, type FetchLike, type ModelInfo } from '../src/nvidia.js';
import { probeAndFilterModels, retestCurrentModel, selectModel, type SelectorDeps } from '../src/selector.js';
import { createIO } from '../src/ui.js';
import { chatResponse, jsonResponse, memoryStream, modelsResponse, recordingSleep } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';

function makeDeps(fetchImpl: FetchLike, extra: Partial<SelectorDeps> = {}) {
  const stdout = memoryStream();
  const stderr = memoryStream();
  const io = createIO(stdout, stderr, false);
  const client = new NvidiaClient({ apiKey: KEY, fetchImpl, sleep: recordingSleep().sleep, retry: { maxRetries: 0 } });
  const catalog = new ModelCatalog(client, { persist: false });
  const probes = new ProbeStore({ persist: false });
  const prefs = createFreshPreferences();
  const deps: SelectorDeps = {
    io,
    client,
    probeClient: client,
    catalog,
    probes,
    prefs,
    savePrefs: async () => {},
    interactive: true,
    probeConcurrency: 4,
    probeTimeoutMs: 5_000,
    ...extra,
  };
  return { deps, stdout, stderr, catalog, probes, prefs };
}

describe('probeAndFilterModels & selectModel', () => {
  it('retains only reachable models in catalog and probe store sorted by latency', async () => {
    const { deps, catalog, probes } = makeDeps(async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['slow/m', 'dead/m', 'fast/m']);
      const body = JSON.parse(String(init.body)) as { model: string };
      if (body.model === 'slow/m') {
        await new Promise((resolve) => setTimeout(resolve, 45));
        return chatResponse('今天天气很好。');
      }
      if (body.model === 'fast/m') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return chatResponse('今天天气很好。');
      }
      return jsonResponse({}, 404);
    });

    const result = await probeAndFilterModels(deps);
    expect(result.total).toBe(3);
    expect(result.reachable.map((entry) => entry.model.id)).toEqual(['fast/m', 'slow/m']);
    expect(catalog.current().map((m) => m.id)).toEqual(['fast/m', 'slow/m']);
    expect(Object.keys(await probes.all())).toEqual(['fast/m', 'slow/m']);
  });

  it('lists only retained reachable models in /model ordered by latency', async () => {
    let presented: readonly ModelInfo[] = [];
    const { deps, prefs } = makeDeps(
      async (url, init) => {
        if (url.endsWith('/models')) return modelsResponse(['slow/m', 'dead/m', 'fast/m']);
        const body = JSON.parse(String(init.body)) as { model: string };
        if (body.model === 'slow/m') {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return chatResponse('今天天气很好。');
        }
        if (body.model === 'fast/m') return chatResponse('今天天气很好。');
        return jsonResponse({}, 403);
      },
      {
        promptSearch: async (models) => {
          presented = models;
          return models[1]?.id ?? null;
        },
      },
    );

    await probeAndFilterModels(deps);
    const chosen = await selectModel(deps);
    expect(presented.map((m) => m.id)).toEqual(['fast/m', 'slow/m']);
    expect(chosen).toBe('slow/m');
    expect(prefs.model).toBe('slow/m');
  });

  it('re-probes and filters on /model refresh', async () => {
    let phase = 1;
    let presented: readonly ModelInfo[] = [];
    const { deps } = makeDeps(
      async (url, init) => {
        if (url.endsWith('/models')) {
          return modelsResponse(phase === 1 ? ['m/one', 'm/two'] : ['m/one', 'm/two', 'm/three']);
        }
        const body = JSON.parse(String(init.body)) as { model: string };
        if (phase === 1) {
          return body.model === 'm/one' ? chatResponse('你好') : jsonResponse({}, 404);
        }
        return body.model === 'm/three' ? chatResponse('你好') : jsonResponse({}, 404);
      },
      {
        promptSearch: async (models) => {
          presented = models;
          return models[0]?.id ?? null;
        },
      },
    );

    await probeAndFilterModels(deps);
    expect(deps.catalog.current().map((m) => m.id)).toEqual(['m/one']);

    phase = 2;
    const chosen = await selectModel(deps, { refresh: true });
    expect(presented.map((m) => m.id)).toEqual(['m/three']);
    expect(chosen).toBe('m/three');
    expect(deps.catalog.current().map((m) => m.id)).toEqual(['m/three']);
  });

  it('removes a model from the reachable pool if /model test fails', async () => {
    let failNow = false;
    const { deps, catalog, probes, prefs, stderr } = makeDeps(async (url, init) => {
      if (url.endsWith('/models')) return modelsResponse(['m/a', 'm/b']);
      const body = JSON.parse(String(init.body)) as { model: string };
      if (failNow && body.model === 'm/a') return jsonResponse({}, 404);
      return chatResponse('今天天气很好。');
    });

    await probeAndFilterModels(deps);
    prefs.model = 'm/a';
    expect(catalog.current().map((m) => m.id)).toContain('m/a');

    failNow = true;
    const record = await retestCurrentModel(deps);
    expect(record?.status).toBe('invalid');
    expect(catalog.current().map((m) => m.id)).toEqual(['m/b']);
    expect(await probes.get('m/a')).toBeNull();
    expect(stderr.text()).toContain('已从本次可连通列表移除');
  });

  it('switches immediately on unique /model <query> match and delegates cross-source /model hy', async () => {
    const switchedTo: (string | undefined)[] = [];
    const { deps, prefs } = makeDeps(
      async (url) => {
        if (url.endsWith('/models')) return modelsResponse(['qwen/qwen2.5-32b', 'deepseek/deepseek-v3']);
        return chatResponse('今天天气很好。');
      },
      {
        getQuickSwitchTargets: () => [
          {
            provider: {
              id: 'lmstudio',
              name: 'LM Studio',
              baseUrl: 'http://127.0.0.1:1235/v1',
              apiKey: '',
              requiresKey: false,
              envKey: 'LMSTUDIO_API_KEY',
            },
            badge: '⚡ 本地离线 · hy-mt3-1.8b',
            summary: 'LM Studio',
          },
        ],
        onSwitchProvider: async (targetId) => {
          switchedTo.push(targetId);
          prefs.model = 'hy-mt3-1.8b';
          return true;
        },
      },
    );

    await probeAndFilterModels(deps);
    const chosen = await selectModel(deps, { query: 'qwen' });
    expect(chosen).toBe('qwen/qwen2.5-32b');
    expect(prefs.model).toBe('qwen/qwen2.5-32b');

    const hyChosen = await selectModel(deps, { query: 'hy' });
    expect(switchedTo).toEqual(['lmstudio']);
    expect(hyChosen).toBe('hy-mt3-1.8b');
  });
});
