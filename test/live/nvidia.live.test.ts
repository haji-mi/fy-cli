import { describe, expect, it } from 'vitest';
import { NvidiaClient } from '../../src/nvidia.js';
import { ModelCatalog, probeModel } from '../../src/models.js';
import { TranslationService } from '../../src/translate.js';
import { DEFAULT_PREFERENCES } from '../../src/config.js';

const enabled = process.env.FY_LIVE_TEST === '1' && Boolean(process.env.NVIDIA_API_KEY);

describe.skipIf(!enabled)('live NVIDIA API', () => {
  const makeClient = () => new NvidiaClient({ apiKey: process.env.NVIDIA_API_KEY ?? '' });

  it('lists a non-empty dynamic catalog', async () => {
    const models = await makeClient().listModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((model) => typeof model.id === 'string')).toBe(true);
  }, 60_000);

  it('probes and translates with the configured model', async () => {
    const client = makeClient();
    const catalog = new ModelCatalog(client);
    const snapshot = await catalog.load();
    const model = process.env.FY_LIVE_MODEL ?? snapshot.models[0]?.id;
    expect(model).toBeTruthy();

    const record = await probeModel(client, model as string, 'zh');
    expect(['verified', 'invalid', 'unavailable']).toContain(record.status);

    if (record.status === 'verified') {
      const service = new TranslationService(client);
      const outcome = await service.translate('Hello, how are you?', {
        ...DEFAULT_PREFERENCES,
        model: model as string,
        targetLanguage: 'zh',
      });
      expect(outcome.text.length).toBeGreaterThan(0);
      expect(/[一-鿿]/.test(outcome.text)).toBe(true);
    }
  }, 120_000);
});