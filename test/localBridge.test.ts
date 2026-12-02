import { describe, expect, it, vi } from 'vitest';
import {
  ensureLmStudioBridge,
  isHyMtModel,
  parseLmsListedLlms,
  parseLmsLoadedModels,
  parseLmsServerPort,
  pickPreferredLocalModel,
  type RunLmsCommand,
} from '../src/localBridge.js';
import { createIO } from '../src/ui.js';
import { memoryStream, modelsResponse } from './helpers.js';

function makeIo() {
  const stdout = memoryStream();
  const stderr = memoryStream();
  return { io: createIO(stdout, stderr, false), stdout, stderr };
}

describe('localBridge parsers & helpers', () => {
  it('recognizes HY-MT model identifiers', () => {
    expect(isHyMtModel('hy-mt3-1.8b')).toBe(true);
    expect(isHyMtModel('tencent/Hy-MT3-1.8B-GGUF')).toBe(true);
    expect(isHyMtModel('hunyuan-mt-7b')).toBe(true);
    expect(isHyMtModel('qwen2.5-7b-instruct')).toBe(false);
    expect(isHyMtModel(null)).toBe(false);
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
