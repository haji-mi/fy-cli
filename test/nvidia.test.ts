import { describe, expect, it } from 'vitest';
import { FyError } from '../src/errors.js';
import { NvidiaClient, OpenAICompatClient } from '../src/nvidia.js';
import { chatResponse, expectFyError, jsonResponse, modelsResponse, recordingSleep, sseChatResponse } from './helpers.js';

const KEY = 'nvapi-unit-test-key-123456';

function client(fetchImpl: ConstructorParameters<typeof NvidiaClient>[0]['fetchImpl'], extra: Record<string, unknown> = {}) {
  const { sleep, delays } = recordingSleep();
  return {
    delays,
    client: new NvidiaClient({
      apiKey: KEY,
      fetchImpl,
      sleep,
      random: () => 0.5,
      retry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 },
      ...extra,
    }),
  };
}

describe('NvidiaClient.chat', () => {
  it('returns text, finish reason and model', async () => {
    const { client: c } = client(async () => chatResponse('你好', 'stop', 'qwen/test'));
    const result = await c.chat({ model: 'qwen/test', messages: [{ role: 'user', content: 'Hello' }] });
    expect(result).toEqual({ text: '你好', finishReason: 'stop', model: 'qwen/test' });
  });

  it('sends bearer auth and disables streaming', async () => {
    let seen: RequestInit | undefined;
    const { client: c } = client(async (_url, init) => {
      seen = init;
      return chatResponse('ok');
    });
    await c.chat({ model: 'm', messages: [] });
    const headers = seen?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(seen?.body)).stream).toBe(false);
  });

  it('accepts content part arrays', async () => {
    const { client: c } = client(async () =>
      jsonResponse({ choices: [{ message: { content: [{ type: 'text', text: '你' }, { type: 'text', text: '好' }] }, finish_reason: 'stop' }] }),
    );
    expect((await c.chat({ model: 'm', messages: [] })).text).toBe('你好');
  });

  it('raises empty_response for blank content', async () => {
    const { client: c } = client(async () => chatResponse('   '));
    await expect(c.chat({ model: 'm', messages: [] })).rejects.toMatchObject({ code: 'empty_response' });
  });

  it('raises api error for malformed JSON without retrying', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      return new Response('<html>gateway</html>', { status: 200 });
    });
    await expect(c.chat({ model: 'm', messages: [] })).rejects.toMatchObject({ code: 'api' });
    expect(calls).toBe(1);
  });
});

describe('NvidiaClient · HTTP contract', () => {
  it('does not retry 401 and gives an actionable hint', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      return jsonResponse({ error: 'unauthorized' }, 401);
    });
    const error = await expectFyError(c.chat({ model: 'm', messages: [] }));
    expect(error).toBeInstanceOf(FyError);
    expect(error.code).toBe('auth');
    expect(error.exitCode).toBe(3);
    expect(error.hint).toContain('NVIDIA_API_KEY');
    expect(calls).toBe(1);
  });

  it('tailors 401/403/5xx hints to custom provider name and envKey', async () => {
    const { client: c401 } = client(async () => jsonResponse({ error: 'bad key' }, 401), {
      providerName: 'DeepSeek',
      envKey: 'DEEPSEEK_API_KEY',
      baseUrl: 'https://api.deepseek.com/v1',
    });
    const err401 = await expectFyError(c401.chat({ model: 'deepseek-chat', messages: [] }));
    expect(err401.hint).toContain('DEEPSEEK_API_KEY');
    expect(err401.hint).not.toContain('NVIDIA_API_KEY');

    const { client: c500 } = client(async () => jsonResponse({}, 502), {
      providerName: 'DeepSeek',
      envKey: 'DEEPSEEK_API_KEY',
      retry: { maxRetries: 0 },
    });
    const err500 = await expectFyError(c500.chat({ model: 'deepseek-chat', messages: [] }));
    expect(err500.hint).toContain('DeepSeek');
    expect(err500.hint).not.toContain('NVIDIA');
  });

  it('maps 403 / 404 to forbidden / not_found', async () => {
    const { client: forbidden } = client(async () => jsonResponse({}, 403));
    expect((await expectFyError(forbidden.chat({ model: 'm', messages: [] }))).code).toBe('forbidden');
    const { client: missing } = client(async () => jsonResponse({}, 404));
    expect((await expectFyError(missing.chat({ model: 'm', messages: [] }))).code).toBe('not_found');
  });

  it('does not retry 400', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      return jsonResponse({ error: 'bad request' }, 400);
    });
    await expect(c.chat({ model: 'm', messages: [] })).rejects.toMatchObject({ code: 'api', status: 400 });
    expect(calls).toBe(1);
  });

  it('retries 429 and respects Retry-After', async () => {
    let calls = 0;
    const { client: c, delays } = client(async () => {
      calls += 1;
      return calls === 1 ? jsonResponse({}, 429, { 'retry-after': '3' }) : chatResponse('你好');
    });
    const result = await c.chat({ model: 'm', messages: [] });
    expect(result.text).toBe('你好');
    expect(calls).toBe(2);
    expect(delays[0]).toBeGreaterThanOrEqual(3000);
  });

  it('retries 5xx until the budget is exhausted', async () => {
    let calls = 0;
    const { client: c, delays } = client(async () => {
      calls += 1;
      return jsonResponse({}, 503);
    });
    await expect(c.chat({ model: 'm', messages: [] })).rejects.toMatchObject({ code: 'api', status: 503 });
    expect(calls).toBe(3);
    expect(delays).toHaveLength(2);
    expect(delays[1]).toBeGreaterThan(delays[0] as number);
  });

  it('retries network failures', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return chatResponse('ok');
    });
    expect((await c.chat({ model: 'm', messages: [] })).text).toBe('ok');
    expect(calls).toBe(2);
  });

  it('redacts the API key from error bodies', async () => {
    const { client: c } = client(async () => new Response(`invalid key ${KEY}`, { status: 401 }));
    const error = await expectFyError(c.chat({ model: 'm', messages: [] }));
    expect(error.message).not.toContain(KEY);
    expect(error.message).toContain('***');
  });
});

describe('NvidiaClient · cancellation and timeout', () => {
  it('aborts before sending when the caller signal is aborted', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      return chatResponse('ok');
    });
    const controller = new AbortController();
    controller.abort();
    await expect(c.chat({ model: 'm', messages: [] }, controller.signal)).rejects.toMatchObject({ code: 'aborted' });
    expect(calls).toBe(0);
  });

  it('reports a timeout when the request hangs', async () => {
    const { client: c } = client(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { timeoutMs: 30, retry: { maxRetries: 0 } },
    );
    await expect(c.chat({ model: 'm', messages: [] })).rejects.toMatchObject({ code: 'timeout' });
  });

  it('distinguishes caller cancellation from timeout', async () => {
    const controller = new AbortController();
    const { client: c } = client(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { timeoutMs: 5000, retry: { maxRetries: 0 } },
    );
    const pending = c.chat({ model: 'm', messages: [] }, controller.signal);
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('NvidiaClient.listModels', () => {
  it('parses the catalog and skips malformed entries', async () => {
    const { client: c } = client(async () =>
      jsonResponse({ data: [{ id: 'a/b', owned_by: 'a' }, { id: '  ' }, { nope: 1 }, { id: 'c/d' }] }),
    );
    expect(await c.listModels()).toEqual([
      { id: 'a/b', ownedBy: 'a' },
      { id: 'c/d', ownedBy: null },
    ]);
  });

  it('also accepts llama.cpp/Ollama-style models array responses', async () => {
    const { client: c } = client(async () =>
      jsonResponse({ models: [{ name: 'Hy-MT3-1.8B-Q8_0.gguf' }, { model: 'qwen2.5:7b' }] }),
    );
    expect(await c.listModels()).toEqual([
      { id: 'Hy-MT3-1.8B-Q8_0.gguf', ownedBy: null },
      { id: 'qwen2.5:7b', ownedBy: null },
    ]);
  });

  it('raises api error when data is missing', async () => {
    const { client: c } = client(async () => jsonResponse({ object: 'list' }));
    await expect(c.listModels()).rejects.toMatchObject({ code: 'api' });
  });

  it('requires an API key', () => {
    expect(() => new NvidiaClient({ apiKey: '  ' })).toThrowError(FyError);
  });
});

describe('OpenAICompatClient.chatStream', () => {
  it('streams SSE deltas incrementally and returns assembled result', async () => {
    expect(NvidiaClient).toBe(OpenAICompatClient);
    let sentStreamFlag: unknown;
    const { client: c } = client(async (_url, init) => {
      sentStreamFlag = JSON.parse(String(init.body)).stream;
      return sseChatResponse(['你好', '，', '世界'], 'stop', 'deepseek-chat');
    });
    const received: string[] = [];
    const result = await c.chatStream(
      { model: 'deepseek-chat', messages: [{ role: 'user', content: 'Hello world' }] },
      (delta) => received.push(delta),
    );
    expect(sentStreamFlag).toBe(true);
    expect(received).toEqual(['你好', '，', '世界']);
    expect(result).toEqual({ text: '你好，世界', finishReason: 'stop', model: 'deepseek-chat', streamed: true });
  });

  it('falls back cleanly when the server responds with non-streaming JSON', async () => {
    const { client: c } = client(async () => chatResponse('你好，回退'));
    const received: string[] = [];
    const result = await c.chatStream(
      { model: 'm', messages: [{ role: 'user', content: 'Hello' }] },
      (delta) => received.push(delta),
    );
    expect(received).toEqual([]);
    expect(result).toEqual({ text: '你好，回退', finishReason: 'stop', model: 'test/model', streamed: false });
  });

  it('retries 429 before any token is streamed', async () => {
    let calls = 0;
    const { client: c } = client(async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({}, 429, { 'retry-after': '0' });
      return sseChatResponse(['重', '试成功']);
    });
    const received: string[] = [];
    const result = await c.chatStream({ model: 'm', messages: [] }, (d) => received.push(d));
    expect(calls).toBe(2);
    expect(received).toEqual(['重', '试成功']);
    expect(result.text).toBe('重试成功');
  });
});