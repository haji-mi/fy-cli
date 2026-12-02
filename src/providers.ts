import { input, password, select } from '@inquirer/prompts';
import { FyError } from './errors.js';
import { dim, heading, info, success, type IO } from './ui.js';

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  envKey: string;
  requiresKey: boolean;
  docsUrl: string;
  description: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'nvidia',
    name: 'NVIDIA Build / NIM（默认推荐）',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKey: 'NVIDIA_API_KEY',
    requiresKey: true,
    docsUrl: 'https://build.nvidia.com',
    description: '默认推荐：免费注册领取个人 NVIDIA_API_KEY，提供多款开源大模型',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
    requiresKey: true,
    docsUrl: 'https://platform.deepseek.com',
    description: '中文与中英互译质量优秀，OpenAI 兼容接口',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    requiresKey: true,
    docsUrl: 'https://platform.openai.com/api-keys',
    description: 'OpenAI 官方接口',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    envKey: 'SILICONFLOW_API_KEY',
    requiresKey: true,
    docsUrl: 'https://cloud.siliconflow.cn',
    description: '国内直连稳定，支持多款 Qwen / DeepSeek 模型',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
    requiresKey: true,
    docsUrl: 'https://openrouter.ai/keys',
    description: '聚合全球主流模型，统一 OpenAI 兼容接口',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio（本地 HY-MT / GGUF 模型）',
    baseUrl: 'http://127.0.0.1:1234/v1',
    envKey: 'LMSTUDIO_API_KEY',
    requiresKey: false,
    docsUrl: 'https://lmstudio.ai',
    description: '自动桥接本地 LM Studio 与 HY-MT 翻译模型，免 Key 离线毫秒级响应',
  },
  {
    id: 'ollama',
    name: 'Ollama（本地模型）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    envKey: 'OLLAMA_API_KEY',
    requiresKey: false,
    docsUrl: 'https://ollama.com',
    description: '本地运行，无需 API Key，离线可用',
  },
  {
    id: 'custom',
    name: '自定义供应商（OpenAI 兼容）',
    baseUrl: '',
    envKey: 'FY_API_KEY',
    requiresKey: false,
    docsUrl: '',
    description: '填写任意 OpenAI 兼容 API 基地址（Base URL）与密钥',
  },
];

export interface ResolvedProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  requiresKey: boolean;
  envKey: string;
}

export interface ProviderResolveOptions {
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
}

const PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  lms: 'lmstudio',
  'lm-studio': 'lmstudio',
  hy: 'lmstudio',
  hymt: 'lmstudio',
  'hy-mt': 'lmstudio',
  hunyuan: 'lmstudio',
  local: 'lmstudio',
};

export function findProviderPreset(id: string | undefined): ProviderPreset | null {
  if (!id) return null;
  const normalized = id.trim().toLowerCase();
  if (!normalized) return null;
  const resolvedId = PROVIDER_ALIASES[normalized] ?? normalized;
  return PROVIDER_PRESETS.find((preset) => preset.id === resolvedId) ?? null;
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new FyError('usage', 'API 基地址（Base URL）不能为空', {
      hint: '请输入以 http:// 或 https:// 开头的 OpenAI 兼容接口地址，例如 https://api.deepseek.com/v1。',
    });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FyError('usage', `无效的 API 基地址：${raw}`, {
      hint: '请输入完整 URL，例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1。',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new FyError('usage', `不支持的协议：${parsed.protocol}`, {
      hint: 'API 基地址必须以 http:// 或 https:// 开头。',
    });
  }
  return trimmed;
}

function firstNonEmpty(...values: (string | undefined)[]): string {
  for (const value of values) {
    const trimmed = (value ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Resolves provider configuration from CLI flags and environment variables.
 * Returns null if no provider/key/baseUrl is configured so interactive mode can guide the user.
 */
export function resolveProviderConfig(
  options: ProviderResolveOptions,
  env: NodeJS.ProcessEnv,
): ResolvedProvider | null {
  const rawProvider = firstNonEmpty(options.provider, env.FY_PROVIDER);
  const rawBaseUrl = firstNonEmpty(options.baseUrl, env.FY_BASE_URL, env.FY_CLI_BASE_URL);
  const explicitKey = firstNonEmpty(options.apiKey, env.FY_API_KEY);

  // Case 1: Explicit --provider or FY_PROVIDER
  if (rawProvider) {
    const preset = findProviderPreset(rawProvider);
    if (!preset) {
      const validIds = PROVIDER_PRESETS.map((p) => p.id).join(' / ');
      throw new FyError('usage', `未知模型供应商：${rawProvider}`, {
        hint: `可选供应商：${validIds}；如需接入其他 OpenAI 兼容服务请用 --provider custom --base-url <URL>。`,
      });
    }
    const baseUrlRaw = rawBaseUrl || preset.baseUrl;
    if (!baseUrlRaw) {
      return null;
    }
    const baseUrl = normalizeBaseUrl(baseUrlRaw);
    const apiKey = firstNonEmpty(explicitKey, env[preset.envKey]);
    if (preset.requiresKey && !apiKey) {
      return null;
    }
    return {
      id: preset.id,
      name: preset.name,
      baseUrl,
      apiKey,
      requiresKey: preset.requiresKey,
      envKey: preset.envKey,
    };
  }

  // Case 2: Explicit --base-url / FY_BASE_URL / FY_CLI_BASE_URL without --provider
  if (rawBaseUrl) {
    const baseUrl = normalizeBaseUrl(rawBaseUrl);
    const matchedPreset = PROVIDER_PRESETS.find((p) => p.baseUrl && p.baseUrl === baseUrl);
    const apiKey = firstNonEmpty(
      explicitKey,
      matchedPreset ? env[matchedPreset.envKey] : undefined,
      env.NVIDIA_API_KEY,
      env.DEEPSEEK_API_KEY,
      env.OPENAI_API_KEY,
      env.SILICONFLOW_API_KEY,
      env.OPENROUTER_API_KEY,
    );
    if (matchedPreset) {
      if (matchedPreset.requiresKey && !apiKey) return null;
      return {
        id: matchedPreset.id,
        name: matchedPreset.name,
        baseUrl,
        apiKey,
        requiresKey: matchedPreset.requiresKey,
        envKey: matchedPreset.envKey,
      };
    }
    return {
      id: 'custom',
      name: '自定义供应商',
      baseUrl,
      apiKey,
      requiresKey: false,
      envKey: 'FY_API_KEY',
    };
  }

  // Case 3: Auto-detect from known provider environment variables
  if (explicitKey) {
    const nvidia = PROVIDER_PRESETS[0] as ProviderPreset;
    return {
      id: nvidia.id,
      name: nvidia.name,
      baseUrl: nvidia.baseUrl,
      apiKey: explicitKey,
      requiresKey: true,
      envKey: 'FY_API_KEY',
    };
  }

  for (const preset of PROVIDER_PRESETS) {
    if (!preset.baseUrl || !preset.requiresKey) continue;
    const key = firstNonEmpty(env[preset.envKey]);
    if (key) {
      return {
        id: preset.id,
        name: preset.name,
        baseUrl: preset.baseUrl,
        apiKey: key,
        requiresKey: preset.requiresKey,
        envKey: preset.envKey,
      };
    }
  }

  return null;
}

export function formatEnvSetupHints(provider: ResolvedProvider): string[] {
  const lines: string[] = [];
  if (provider.id === 'custom') {
    lines.push(`PowerShell（永久生效）：setx FY_PROVIDER "custom"; setx FY_BASE_URL "${provider.baseUrl}"; setx FY_API_KEY "<你的密钥>"`);
    lines.push(`macOS / Linux（写入 ~/.zshrc）：export FY_PROVIDER="custom" FY_BASE_URL="${provider.baseUrl}" FY_API_KEY="<你的密钥>"`);
  } else if (provider.id === 'lmstudio') {
    lines.push(`PowerShell（永久生效）：setx FY_PROVIDER "lmstudio"（或随时直接运行 fy --hy）`);
    lines.push(`macOS / Linux（写入 ~/.zshrc）：export FY_PROVIDER="lmstudio"`);
  } else if (provider.id === 'ollama') {
    lines.push(`PowerShell（永久生效）：setx FY_PROVIDER "ollama"; setx FY_BASE_URL "${provider.baseUrl}"`);
    lines.push(`macOS / Linux（写入 ~/.zshrc）：export FY_PROVIDER="ollama" FY_BASE_URL="${provider.baseUrl}"`);
  } else {
    lines.push(`PowerShell（永久生效）：setx ${provider.envKey} "<你的密钥>"`);
    lines.push(`macOS / Linux（写入 ~/.zshrc）：export ${provider.envKey}="<你的密钥>"`);
  }
  return lines;
}

export interface ReadyProviderCandidate {
  provider: ResolvedProvider;
  badge: string;
  summary: string;
}

/**
 * Discovers all immediately usable providers on this machine without prompting for secrets:
 * - Local LM Studio (when detected as installed/available)
 * - Every built-in cloud provider whose environment variable (or in-session key) is already set
 */
export function discoverReadyProviders(
  env: NodeJS.ProcessEnv,
  options: {
    hasLocalLmStudio?: boolean;
    localModelHint?: string | null;
    sessionKeys?: Readonly<Record<string, string>>;
  } = {},
): ReadyProviderCandidate[] {
  const ready: ReadyProviderCandidate[] = [];

  if (options.hasLocalLmStudio) {
    const lmsPreset = findProviderPreset('lmstudio') as ProviderPreset;
    const modelLabel = options.localModelHint?.trim() || 'HY-MT / 本地 GGUF';
    ready.push({
      provider: {
        id: lmsPreset.id,
        name: lmsPreset.name,
        baseUrl: lmsPreset.baseUrl,
        apiKey: '',
        requiresKey: false,
        envKey: lmsPreset.envKey,
      },
      badge: `⚡ 本地离线 · ${modelLabel}`,
      summary: 'LM Studio 自动桥接，免 Key 离线毫秒级响应',
    });
  }

  for (const preset of PROVIDER_PRESETS) {
    if (!preset.baseUrl || !preset.requiresKey) continue;
    const key = firstNonEmpty(options.sessionKeys?.[preset.id], env[preset.envKey]);
    if (!key) continue;
    ready.push({
      provider: {
        id: preset.id,
        name: preset.name,
        baseUrl: preset.baseUrl,
        apiKey: key,
        requiresKey: true,
        envKey: preset.envKey,
      },
      badge: `☁️ 云端 · ${preset.name.replace(/（默认推荐）/, '')}`,
      summary: `已就绪（自动复用 ${preset.envKey}）`,
    });
  }

  return ready;
}

/**
 * Resolves a provider by name/alias using existing env/session credentials when available.
 * Returns null if the provider requires a key that is not yet available (caller can then prompt).
 */
export function resolveQuickProvider(
  name: string,
  env: NodeJS.ProcessEnv,
  sessionKeys: Readonly<Record<string, string>> = {},
): { preset: ProviderPreset; resolved: ResolvedProvider | null } {
  const preset = findProviderPreset(name);
  if (!preset) {
    const validIds = PROVIDER_PRESETS.map((p) => p.id).join(' / ');
    throw new FyError('usage', `未知模型供应商：${name}`, {
      hint: `可选供应商：${validIds}（本地 HY-MT 可用 hy / lmstudio）。`,
    });
  }
  if (!preset.baseUrl) return { preset, resolved: null };
  const apiKey = firstNonEmpty(sessionKeys[preset.id], env[preset.envKey], env.FY_API_KEY);
  if (preset.requiresKey && !apiKey) {
    return { preset, resolved: null };
  }
  return {
    preset,
    resolved: {
      id: preset.id,
      name: preset.name,
      baseUrl: preset.baseUrl,
      apiKey: preset.requiresKey ? apiKey : '',
      requiresKey: preset.requiresKey,
      envKey: preset.envKey,
    },
  };
}

export async function promptQuickLaunch(
  io: IO,
  candidates: readonly ReadyProviderCandidate[],
  options: {
    env?: NodeJS.ProcessEnv;
    sessionKeys?: Readonly<Record<string, string>>;
  } = {},
): Promise<ResolvedProvider | null> {
  heading(io, 'fy · 选择翻译引擎');
  dim(io, '直接回车默认选第 1 项；会话中随时可用 /model 或 /hy 一键切换。');

  const OTHER_VALUE = '__other__';
  let picked: string;
  try {
    picked = await select<string>({
      message: '选择本次使用的翻译引擎（↑↓ 选择，回车确认）',
      default: candidates[0]?.provider.id ?? OTHER_VALUE,
      pageSize: 10,
      choices: [
        ...candidates.map((item) => ({
          name: `${item.badge}（${item.summary}）`,
          value: item.provider.id,
        })),
        {
          name: '⚙ 其他内置 / 自定义 OpenAI 兼容供应商…',
          value: OTHER_VALUE,
          description: 'DeepSeek / OpenAI / 硅基流动 / OpenRouter / Ollama / 自定义 Base URL',
        },
      ],
    });
  } catch {
    return null;
  }

  if (picked === OTHER_VALUE) {
    return await promptProviderConfig(io, {
      headingText: 'fy · 选择或自定义其他供应商',
      env: options.env,
      sessionKeys: options.sessionKeys,
    });
  }

  const matched = candidates.find((item) => item.provider.id === picked);
  return matched ? matched.provider : null;
}

export async function promptProviderConfig(
  io: IO,
  options: {
    headingText?: string;
    env?: NodeJS.ProcessEnv;
    sessionKeys?: Readonly<Record<string, string>>;
    preselectedId?: string;
    forcePromptKey?: boolean;
  } = {},
): Promise<ResolvedProvider | null> {
  const env = options.env ?? process.env;
  const sessionKeys = options.sessionKeys ?? {};

  heading(io, options.headingText ?? 'fy · 配置模型供应商（默认推荐 NVIDIA Build）');
  dim(io, '已配置环境变量或免 Key 的本地供应商会自动复用，无需重复输入密钥。');

  let presetId = options.preselectedId ?? '';
  if (!presetId) {
    try {
      presetId = await select<string>({
        message: '请选择模型供应商（↑↓ 选择，回车确认）',
        default: 'nvidia',
        pageSize: 10,
        choices: PROVIDER_PRESETS.map((preset) => {
          const hasExistingKey = Boolean(firstNonEmpty(sessionKeys[preset.id], env[preset.envKey]));
          const tag = !preset.requiresKey
            ? preset.id === 'custom'
              ? ''
              : ' · 免 Key'
            : hasExistingKey
              ? ` · 已就绪（复用 ${preset.envKey}）`
              : '';
          return {
            name: `${preset.name}${tag}`,
            value: preset.id,
            description: preset.description,
          };
        }),
      });
    } catch {
      return null;
    }
  }

  const preset = findProviderPreset(presetId) as ProviderPreset;
  let baseUrl = preset.baseUrl;

  if (preset.id === 'custom' || preset.id === 'ollama') {
    try {
      const entered = await input({
        message: '请输入 OpenAI 兼容 API 基地址（Base URL，需包含 /v1）',
        default: preset.baseUrl || 'https://api.example.com/v1',
        validate: (value) => {
          try {
            normalizeBaseUrl(value);
            return true;
          } catch (error) {
            return error instanceof Error ? error.message : '无效的 URL';
          }
        },
      });
      baseUrl = normalizeBaseUrl(entered);
    } catch {
      return null;
    }
  }

  const existingKey = firstNonEmpty(sessionKeys[preset.id], env[preset.envKey]);
  let apiKey = '';
  let reusedKey = false;
  try {
    if (preset.requiresKey) {
      if (existingKey && !options.forcePromptKey) {
        apiKey = existingKey;
        reusedKey = true;
      } else {
        if (preset.docsUrl) dim(io, `获取 API Key：${preset.docsUrl}`);
        apiKey = (
          await password({
            message: `请输入 ${preset.name} API Key（输入内容已隐藏）`,
            mask: '*',
            validate: (value) => (value.trim() ? true : 'API Key 不能为空'),
          })
        ).trim();
      }
    } else if (preset.id === 'custom') {
      apiKey = (
        await password({
          message: '请输入 API Key（若自定义服务无需鉴权可直接回车跳过）',
          mask: '*',
        })
      ).trim();
    }
  } catch {
    return null;
  }

  const resolved: ResolvedProvider = {
    id: preset.id,
    name: preset.name,
    baseUrl,
    apiKey,
    requiresKey: preset.requiresKey,
    envKey: preset.envKey,
  };

  if (reusedKey) {
    success(io, `已切换到 ${resolved.name}（自动复用 ${resolved.envKey}）`);
  } else {
    success(io, `已配置本次会话供应商：${resolved.name}（${resolved.baseUrl}）`);
    if (preset.requiresKey || preset.id === 'custom') {
      dim(io, '提示：如需下次打开免手动输入，可将其配置为系统环境变量：');
      for (const hint of formatEnvSetupHints(resolved)) dim(io, `  ${hint}`);
    }
  }
  info(io, '');
  return resolved;
}
