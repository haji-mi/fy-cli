import { describe, expect, it } from 'vitest';
import { PROJECT_MODEL, ProjectClient } from '../src/project.js';
import { chatResponse, jsonResponse } from './helpers.js';

describe('ProjectClient', () => {
  it('exposes the managed project model', async () => {
    const client = new ProjectClient();
    await expect(client.listModels()).resolves.toEqual([{ id: PROJECT_MODEL, ownedBy: 'fy-project' }]);
  });

  it('sends translation messages to the project API with the site origin', async () => {
    let requestUrl = '';
    let requestBody: unknown;
    let requestOrigin = '';
    const client = new ProjectClient({
      fetchImpl: async (url, init) => {
        requestUrl = url;
        requestBody = JSON.parse(String(init.body));
        requestOrigin = new Headers(init.headers).get('origin') ?? '';
        return chatResponse('你好', 'stop', PROJECT_MODEL);
      },
    });

    const result = await client.chat({
      model: PROJECT_MODEL,
      messages: [
        { role: 'system', content: 'translate' },
        { role: 'user', content: '<source_text>\nHello\n</source_text>' },
      ],
      targetLanguage: 'zh',
      tone: 'formal',
    });

    expect(requestUrl).toContain('/api/cli/chat');
    expect(requestOrigin).toBe('https://fy-translator-rotsdrhw6bt.qoder.zone');
    expect(requestBody).toMatchObject({ model: PROJECT_MODEL, targetLanguage: 'zh', tone: 'formal' });
    expect(result).toEqual({ text: '你好', finishReason: 'stop', model: PROJECT_MODEL });
  });

  it('maps project API failures to CLI errors', async () => {
    const client = new ProjectClient({
      fetchImpl: async () => jsonResponse({ ok: false, error: { code: 'rate_limited', message: 'too many requests' } }, 429),
    });

    await expect(client.chat({ model: PROJECT_MODEL, messages: [] })).rejects.toMatchObject({
      code: 'rate_limit',
      status: 429,
    });
  });
});
