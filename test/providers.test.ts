import { describe, expect, it } from 'vitest';
import {
  PROVIDER_PRESETS,
  discoverReadyProviders,
  findProviderPreset,
  formatEnvSetupHints,
  normalizeBaseUrl,
  resolveProviderConfig,
  resolveQuickProvider,
} from '../src/providers.js';
import { uninstallLines } from '../src/uninstall.js';

describe('resolveProviderConfig', () => {
  it('returns null when no provider, baseUrl or API key is configured', () => {
    expect(resolveProviderConfig({}, {})).toBeNull();
  });

  it('auto-detects built-in provider from its environment variable', () => {
    const deepseek = resolveProviderConfig({}, { DEEPSEEK_API_KEY: 'sk-ds-123' });
    expect(deepseek).toMatchObject({
      id: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds-123',
    });

    const openai = resolveProviderConfig({}, { OPENAI_API_KEY: 'sk-oa-456' });
    expect(openai).toMatchObject({
      id: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-oa-456',
    });
  });

  it('supports custom OpenAI-compatible provider with FY_BASE_URL and FY_API_KEY', () => {
    const custom = resolveProviderConfig(
      {},
      { FY_BASE_URL: 'https://my-gateway.example.com/v1/', FY_API_KEY: 'sk-custom' },
    );
    expect(custom).toMatchObject({
      id: 'custom',
      baseUrl: 'https://my-gateway.example.com/v1',
      apiKey: 'sk-custom',
    });
  });

  it('allows Ollama local provider without an API key', () => {
    const ollama = resolveProviderConfig({ provider: 'ollama' }, {});
    expect(ollama).toMatchObject({
      id: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: '',
      requiresKey: false,
    });

    const hy = resolveProviderConfig({ provider: 'hy' }, {});
    expect(hy).toMatchObject({
      id: 'local',
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: '',
      requiresKey: false,
    });
    expect(findProviderPreset('lms')?.id).toBe('lmstudio');
    expect(findProviderPreset('llama.cpp')?.id).toBe('llamacpp');
  });

  it('rejects unknown provider names and invalid base URLs', () => {
    expect(() => resolveProviderConfig({ provider: 'unknown-vendor' }, {})).toThrowError(/未知模型供应商/);
    expect(() => normalizeBaseUrl('ftp://bad.example.com')).toThrowError(/不支持的协议/);
    expect(() => normalizeBaseUrl('not-a-url')).toThrowError(/无效的 API 基地址/);
  });

  it('provides env setup hints and uninstall instructions for both Windows and Unix', () => {
    const preset = findProviderPreset('deepseek');
    expect(preset).not.toBeNull();
    expect(PROVIDER_PRESETS.some((p) => p.id === 'custom')).toBe(true);
    const hints = formatEnvSetupHints({
      id: 'custom',
      name: '自定义供应商',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      requiresKey: false,
      envKey: 'FY_API_KEY',
    });
    expect(hints.join('\n')).toContain('FY_BASE_URL');
    expect(uninstallLines('win32').join('\n')).toContain('npm uninstall -g @haji-mi/fy-ai-cli');
    expect(uninstallLines('darwin').join('\n')).toContain('rm -rf ~/.fy-cli');
  });

  it('discovers local runtimes and env/session cloud providers for one-step selection', () => {
    const ready = discoverReadyProviders(
      { NVIDIA_API_KEY: 'nvapi-123456' },
      { hasLocalLmStudio: true, localModelHint: 'hy-mt3-1.8b', sessionKeys: { deepseek: 'sk-ds-999' } },
    );
    expect(ready.map((c) => c.provider.id)).toEqual(['local', 'nvidia', 'deepseek']);
    expect(ready[0]?.badge).toContain('hy-mt3-1.8b');
    expect(ready[1]?.summary).toContain('NVIDIA_API_KEY');
  });

  it('resolves quick provider switching by alias without re-prompting when credentials exist', () => {
    const hy = resolveQuickProvider('hy', {});
    expect(hy.resolved).toMatchObject({ id: 'local', requiresKey: false });

    const nv = resolveQuickProvider('nvidia', { NVIDIA_API_KEY: 'nvapi-ok' });
    expect(nv.resolved).toMatchObject({ id: 'nvidia', apiKey: 'nvapi-ok' });

    const dsMissing = resolveQuickProvider('deepseek', {});
    expect(dsMissing.preset.id).toBe('deepseek');
    expect(dsMissing.resolved).toBeNull();
  });
});
