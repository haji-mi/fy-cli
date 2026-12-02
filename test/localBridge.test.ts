import { describe, expect, it, vi } from 'vitest';
import {
  buildLlamaServerArgs,
  discoverRunningLocalServers,
  ensureLmStudioBridge,
  ensureLocalBridge,
  extractModelIdsFromPayload,
  isHyMtModel,
  isSpecializedMtModel,
  launchManagedLlamaServer,
  parseLmsListedLlms,
  parseLmsLoadedModels,
  parseLmsServerPort,
  pickPreferredLocalModel,
  probeEndpointModels,
  resolveLlamaVramConfig,
  type RunLmsCommand,
} from '../src/localBridge.js';
import { createIO } from '../src/ui.js';
import { jsonResponse, memoryStream, modelsResponse } from './helpers.js';

function makeIo() {
  const stdout = memoryStream();
  const stderr = memoryStream();
  return { io: createIO(stdout, stderr, false), stdout, stderr };
}

describe('localBridge parsers & helpers', () => {
  it('recognizes HY-MT and specialized MT model identifiers including Windows GGUF paths', () => {
    expect(isHyMtModel('hy-mt3-1.8b')).toBe(true);
    expect(isHyMtModel('tencent/Hy-MT3-1.8B-GGUF')).toBe(true);
    expect(isHyMtModel('D:\\Model\\tencent\\Hy-MT3-1.8B-GGUF\\Hy-MT3-1.8B-Q8_0.gguf')).toBe(true);
    expect(isHyMtModel('hunyuan-mt-7b')).toBe(true);
    expect(isHyMtModel('qwen2.5-7b-instruct')).toBe(false);
    expect(isHyMtModel(null)).toBe(false);

    expect(isSpecializedMtModel('translategemma-12b-it-q4.gguf')).toBe(true);
    expect(isSpecializedMtModel('TowerInstruct-7B-v0.2')).toBe(true);
    expect(isSpecializedMtModel('alma-13b-r')).toBe(true);
    expect(isSpecializedMtModel('aya-expanse-8b')).toBe(true);
    expect(isSpecializedMtModel('llama-3.1-8b-instruct')).toBe(false);
  });

  it('extracts port from LM Studio CLI outputs', () => {
    expect(parseLmsServerPort('Success! Server is now running on port 1235')).toBe(1235);
    expect(parseLmsServerPort('Server: ON (port: 1234)')).toBe(1234);
    expect(parseLmsServerPort('Listening at http://127.0.0.1:8080/v1')).toBe(8080);
    expect(parseLmsServerPort('The server is not running.')).toBeNull();
  });

  it('parses only LLM entries from lms ls output and ignores embedding models', () => {
    const sample = [
      'You have 2 models, taking up 1.99 GB of disk space.',
      '',
      'LLM            PARAMS    ARCH             SIZE       DEVICE',
      'hy-mt3-1.8b    1.8B      hunyuan-dense    1.91 GB    Local',
      '',
      'EMBEDDING                               PARAMS    ARCH          SIZE        DEVICE',
      'text-embedding-nomic-embed-text-v1.5              Nomic BERT    84.11 MB    Local',
    ].join('\n');
    expect(parseLmsListedLlms(sample)).toEqual(['hy-mt3-1.8b']);
  });

  it('parses loaded models from lms ps output', () => {
    expect(parseLmsLoadedModels('No models are currently loaded.')).toEqual([]);
    const loaded = [
      'IDENTIFIER     MODEL          STATUS    SIZE',
      'hy-mt3-1.8b    hy-mt3-1.8b    IDLE      1.91 GB',
    ].join('\n');
    expect(parseLmsLoadedModels(loaded)).toEqual(['hy-mt3-1.8b']);
  });

  it('prefers explicit model, then HY-MT models, skipping embeddings', () => {
    expect(pickPreferredLocalModel(['text-embedding-nomic-embed-text-v1.5', 'llama-3', 'hy-mt3-1.8b'])).toBe(
      'hy-mt3-1.8b',
    );
    expect(pickPreferredLocalModel(['llama-3', 'hy-mt3-1.8b'], 'llama-3')).toBe('llama-3');
  });
});

describe('ensureLmStudioBridge', () => {
  it('auto-starts LM Studio server on its actual port and auto-loads hy-mt3-1.8b', async () => {
    const { io, stderr } = makeIo();
    const calls: string[][] = [];
    const runLms: RunLmsCommand = vi.fn(async (_bin, args) => {
      calls.push(args);
      if (args[0] === 'server' && args[1] === 'status') {
        return { code: 0, stdout: 'The server is not running.\n', stderr: '' };
      }
      if (args[0] === 'server' && args[1] === 'start') {
        return { code: 0, stdout: 'Success! Server is now running on port 1235\n', stderr: '' };
      }
      if (args[0] === 'ps') {
        return { code: 0, stdout: 'No models are currently loaded.\n', stderr: '' };
      }
      if (args[0] === 'ls') {
        return {
          code: 0,
          stdout: 'LLM            PARAMS\nhy-mt3-1.8b    1.8B\nEMBEDDING      PARAMS\nnomic-embed    100M\n',
          stderr: '',
        };
      }
      if (args[0] === 'load') {
        return { code: 0, stdout: 'Model loaded successfully\n', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    });

    let probedUrl = '';
    const result = await ensureLmStudioBridge({
      io,
      baseUrl: 'http://127.0.0.1:1234/v1',
      findLms: () => 'lms.exe',
      runLms,
      fetchImpl: async (url) => {
        probedUrl = url;
        return modelsResponse(['hy-mt3-1.8b', 'text-embedding-nomic-embed-text-v1.5']);
      },
    });

    expect(result).toMatchObject({
      baseUrl: 'http://127.0.0.1:1235/v1',
      modelId: 'hy-mt3-1.8b',
      kernel: 'lmstudio',
      kernelLabel: 'LM Studio',
      autoStarted: true,
      autoLoaded: true,
    });
    expect(probedUrl).toBe('http://127.0.0.1:1235/v1/models');
    expect(calls).toContainEqual(['server', 'start']);
    expect(calls).toContainEqual(['load', 'hy-mt3-1.8b', '--yes']);
    expect(stderr.text()).toContain('http://127.0.0.1:1235/v1');
    expect(stderr.text()).toContain('hy-mt3-1.8b');
  });

  it('falls back to probing localhost ports when lms CLI is absent', async () => {
    const { io } = makeIo();
    const result = await ensureLmStudioBridge({
      io,
      baseUrl: 'http://127.0.0.1:1234/v1',
      findLms: () => null,
      fetchImpl: async (url) => {
        if (url.includes(':1235/')) return modelsResponse(['hy-mt3-1.8b']);
        throw new TypeError('connect ECONNREFUSED');
      },
    });
    expect(result.baseUrl).toBe('http://127.0.0.1:1235/v1');
    expect(result.modelId).toBe('hy-mt3-1.8b');
    expect(result.autoStarted).toBe(false);
  });
});

describe('universal multi-kernel localBridge', () => {
  it('extracts model IDs from OpenAI data, llama.cpp/Ollama models, and string payloads', () => {
    expect(extractModelIdsFromPayload({ data: [{ id: 'hy-mt3-1.8b' }] })).toEqual(['hy-mt3-1.8b']);
    expect(
      extractModelIdsFromPayload({
        models: [{ model: 'qwen2.5:7b' }, { name: 'Hy-MT3-1.8B-Q8_0.gguf' }],
      }),
    ).toEqual(['qwen2.5:7b', 'Hy-MT3-1.8B-Q8_0.gguf']);
    expect(extractModelIdsFromPayload({ models: ['raw-model'] })).toEqual(['raw-model']);
  });

  it('falls back to older llama.cpp /props endpoint when /v1/models is unavailable', async () => {
    const models = await probeEndpointModels('http://127.0.0.1:8080/v1', async (url) => {
      if (url.endsWith('/v1/models')) return jsonResponse({}, 404);
      if (url.endsWith('/props')) {
        return jsonResponse({
          model_alias: 'Hy-MT3-1.8B-Q8_0.gguf',
        });
      }
      throw new TypeError('unexpected url');
    });
    expect(models).toEqual(['Hy-MT3-1.8B-Q8_0.gguf']);
  });

  it('discovers running llama.cpp, Ollama (respecting OLLAMA_HOST), vLLM, and SGLang servers in parallel', async () => {
    const servers = await discoverRunningLocalServers({
      env: { OLLAMA_HOST: '127.0.0.1:11435' },
      fetchImpl: async (url) => {
        if (url === 'http://127.0.0.1:8080/v1/models') return modelsResponse(['Hy-MT3-1.8B-Q8_0.gguf']);
        if (url === 'http://127.0.0.1:11435/v1/models') return jsonResponse({ models: [{ model: 'qwen2.5:7b' }] });
        if (url === 'http://127.0.0.1:8000/v1/models') return modelsResponse(['Qwen/Qwen2.5-14B-Instruct']);
        if (url === 'http://127.0.0.1:30000/v1/models') return modelsResponse(['deepseek-ai/DeepSeek-R1']);
        throw new TypeError('connect ECONNREFUSED');
      },
    });
    expect(servers.map((s) => `${s.kernel}@${s.baseUrl}`)).toEqual([
      'llamacpp@http://127.0.0.1:8080/v1',
      'ollama@http://127.0.0.1:11435/v1',
      'vllm@http://127.0.0.1:8000/v1',
      'sglang@http://127.0.0.1:30000/v1',
    ]);
  });

  it('launches managed llama-server, waits through 503 warmup, and cleans up process on exit', async () => {
    const { io } = makeIo();
    const kill = vi.fn();
    let healthCalls = 0;
    const handle = await launchManagedLlamaServer({
      io,
      ggufPath: 'D:\\Model\\tencent\\Hy-MT3-1.8B-GGUF\\Hy-MT3-1.8B-Q8_0.gguf',
      binary: 'llama-server.exe',
      preferredPort: 0,
      pollIntervalMs: 10,
      spawnServer: () => ({ pid: 4321, kill }),
      fetchImpl: async (url) => {
        if (url.endsWith('/health')) {
          healthCalls += 1;
          return healthCalls === 1 ? jsonResponse({ status: 'loading model' }, 503) : jsonResponse({ status: 'ok' }, 200);
        }
        if (url.endsWith('/v1/models')) {
          return modelsResponse(['Hy-MT3-1.8B-Q8_0.gguf']);
        }
        throw new TypeError('unexpected url');
      },
    });

    expect(healthCalls).toBe(2);
    expect(handle.modelId).toBe('Hy-MT3-1.8B-Q8_0.gguf');
    expect(handle.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(kill).not.toHaveBeenCalled();

    await handle.cleanup();
    expect(kill).toHaveBeenCalledOnce();
  });

  it('auto-selects the best running local kernel in universal local mode (preferring HY-MT on llama.cpp over generic Ollama)', async () => {
    const { io } = makeIo();
    const result = await ensureLocalBridge({
      io,
      kernel: 'local',
      baseUrl: 'http://127.0.0.1:8080/v1',
      findLms: () => null,
      findLlamaServer: () => null,
      fetchImpl: async (url) => {
        if (url === 'http://127.0.0.1:11434/v1/models') return modelsResponse(['llama3.1:8b']);
        if (url === 'http://127.0.0.1:8080/v1/models') return modelsResponse(['Hy-MT3-1.8B-Q8_0.gguf']);
        throw new TypeError('ECONNREFUSED');
      },
    });

    expect(result).toMatchObject({
      kernel: 'llamacpp',
      kernelLabel: 'llama.cpp',
      baseUrl: 'http://127.0.0.1:8080/v1',
      modelId: 'Hy-MT3-1.8B-Q8_0.gguf',
      autoStarted: false,
    });
  });

  it('auto-launches standalone llama-server with discovered GGUF when no local server or LM Studio is present', async () => {
    const { io } = makeIo();
    const kill = vi.fn();
    const result = await ensureLocalBridge({
      io,
      kernel: 'local',
      baseUrl: 'http://127.0.0.1:8080/v1',
      env: { FY_LOCAL_PORT: '0' },
      findLms: () => null,
      findLlamaServer: () => 'llama-server.exe',
      discoverGguf: () => ['D:\\Model\\tencent\\Hy-MT3-1.8B-GGUF\\Hy-MT3-1.8B-Q8_0.gguf'],
      spawnLlamaServer: () => ({ pid: 9001, kill }),
      fetchImpl: async (url) => {
        if (url.endsWith('/health')) return jsonResponse({ status: 'ok' }, 200);
        if (url.includes('/v1/models') && !url.includes(':8080/') && !url.includes(':8081/') && !url.includes(':1234/') && !url.includes(':1235/') && !url.includes(':11434/') && !url.includes(':8000/') && !url.includes(':30000/') && !url.includes(':1337/') && !url.includes(':5000/') && !url.includes(':9997/')) {
          return modelsResponse(['Hy-MT3-1.8B-Q8_0.gguf']);
        }
        throw new TypeError('ECONNREFUSED');
      },
    });

    expect(result).toMatchObject({
      kernel: 'llamacpp',
      kernelLabel: 'llama.cpp',
      modelId: 'Hy-MT3-1.8B-Q8_0.gguf',
      autoStarted: true,
      autoLoaded: true,
    });
    expect(result.cleanup).toBeTypeOf('function');
    await result.cleanup?.();
    expect(kill).toHaveBeenCalledOnce();
  });

  it('connects explicit vllm and sglang kernels to their respective ports', async () => {
    const { io } = makeIo();
    const sglang = await ensureLocalBridge({
      io,
      kernel: 'sglang',
      baseUrl: 'http://127.0.0.1:30000/v1',
      fetchImpl: async (url) => {
        if (url === 'http://127.0.0.1:30000/v1/models') return modelsResponse(['Qwen/Qwen2.5-7B-Instruct']);
        throw new TypeError('ECONNREFUSED');
      },
    });
    expect(sglang).toMatchObject({
      kernel: 'sglang',
      kernelLabel: 'SGLang',
      baseUrl: 'http://127.0.0.1:30000/v1',
      modelId: 'Qwen/Qwen2.5-7B-Instruct',
    });
  });

  it('parses FY_LLAMA_* VRAM tuning env vars and passes them to llama-server', async () => {
    const cfg = resolveLlamaVramConfig({
      FY_LLAMA_CTX: '4096',
      FY_LLAMA_NGL: '24',
      FY_LLAMA_PARALLEL: '1',
      FY_LLAMA_KV_TYPE: 'q8_0',
      FY_LLAMA_FLASH_ATTN: 'on',
    });
    expect(cfg).toEqual({
      ctxSize: 4096,
      gpuLayers: '24',
      parallel: 1,
      kvCacheType: 'q8_0',
      flashAttn: 'on',
    });
    expect(
      buildLlamaServerArgs({
        ggufPath: 'model.gguf',
        port: 8080,
        ...cfg,
      }),
    ).toEqual([
      '-m',
      'model.gguf',
      '--host',
      '127.0.0.1',
      '--port',
      '8080',
      '-ngl',
      '24',
      '-c',
      '4096',
      '-np',
      '1',
      '-ctk',
      'q8_0',
      '-ctv',
      'q8_0',
      '-fa',
      'on',
    ]);

    expect(resolveLlamaVramConfig({ FY_LLAMA_CTX: '10', FY_LLAMA_NGL: 'bad;cmd', FY_LLAMA_KV_TYPE: 'invalid' })).toEqual({
      ctxSize: 8192,
      gpuLayers: 'auto',
      parallel: undefined,
      kvCacheType: undefined,
      flashAttn: undefined,
    });
  });

  it('returns an unload cleanup hook for auto-loaded LM Studio models when FY_LOCAL_UNLOAD_ON_EXIT=1', async () => {
    const { io } = makeIo();
    const calls: string[][] = [];
    const runLms: RunLmsCommand = vi.fn(async (_bin, args) => {
      calls.push(args);
      if (args[0] === 'server' && args[1] === 'status') return { code: 0, stdout: 'port 1235\n', stderr: '' };
      if (args[0] === 'ps') return { code: 0, stdout: 'No models are currently loaded.\n', stderr: '' };
      if (args[0] === 'ls') return { code: 0, stdout: 'LLM            PARAMS\nhy-mt3-1.8b    1.8B\n', stderr: '' };
      if (args[0] === 'load') return { code: 0, stdout: 'ok\n', stderr: '' };
      if (args[0] === 'unload') return { code: 0, stdout: 'unloaded\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });

    const result = await ensureLmStudioBridge({
      io,
      baseUrl: 'http://127.0.0.1:1234/v1',
      env: { FY_LOCAL_UNLOAD_ON_EXIT: '1' },
      findLms: () => 'lms.exe',
      runLms,
      fetchImpl: async () => modelsResponse(['hy-mt3-1.8b']),
    });
    expect(result.autoLoaded).toBe(true);
    expect(result.cleanup).toBeTypeOf('function');
    await result.cleanup?.();
    expect(calls).toContainEqual(['unload', 'hy-mt3-1.8b']);
  });
});
