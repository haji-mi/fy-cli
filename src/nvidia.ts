import { FyError, errorCodeForStatus, hintForStatus, isFyError } from './errors.js';
import { DEFAULT_RETRY_POLICY, backoffDelay, parseRetryAfter, type RetryPolicy } from './backoff.js';
import { redact, truncate } from './redact.js';

export const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  targetLanguage?: string;
  tone?: string;
}

export interface ChatResult {
  text: string;
  finishReason: string | null;
  model: string | null;
}

export interface ModelInfo {
  id: string;
  ownedBy: string | null;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface ChatClient {
  chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatResult>;
}

export interface ModelClient extends ChatClient {
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
}

export interface RetryEvent {
  attempt: number;
  delayMs: number;
  reason: string;
}

export interface NvidiaClientOptions {
  apiKey: string;
  baseUrl?: string;
  providerName?: string;
  envKey?: string;
  allowEmptyKey?: boolean;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  retry?: Partial<RetryPolicy>;
  sleep?: SleepFn;
  random?: () => number;
  onRetry?: (event: RetryEvent) => void;
}

const DEFAULT_TIMEOUT_MS = 120_000;

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FyError('aborted', '请求已取消'));
    };
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(new FyError('aborted', '请求已取消'));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combineSignals(outer: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; timedOut: () => boolean } {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!outer) return { signal: timeoutSignal, timedOut: () => timeoutSignal.aborted };
  return {
    signal: AbortSignal.any([outer, timeoutSignal]),
    timedOut: () => timeoutSignal.aborted && !outer.aborted,
  };
}

export function extractContent(payload: unknown): { text: string; finishReason: string | null } {
  const root = payload as { choices?: unknown };
  const choices = Array.isArray(root?.choices) ? root.choices : [];
  const first = choices[0] as
    | { message?: { content?: unknown }; text?: unknown; finish_reason?: unknown }
    | undefined;
  const content = first?.message?.content ?? first?.text;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        const typed = part as { text?: unknown };
        return typeof typed?.text === 'string' ? typed.text : '';
      })
      .join('');
  }
  const finishReason = typeof first?.finish_reason === 'string' ? first.finish_reason : null;
  return { text, finishReason };
}

export class NvidiaClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly providerName: string;
  private readonly envKey: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly retry: RetryPolicy;
  private readonly sleep: SleepFn;
  private readonly random: () => number;
  private readonly onRetry?: (event: RetryEvent) => void;

  constructor(options: NvidiaClientOptions) {
    const trimmedKey = (options.apiKey ?? '').trim();
    if (!options.allowEmptyKey && !trimmedKey) {
      throw new FyError('config', '缺少 API Key', {
        hint: '请设置对应供应商的 API Key 环境变量（如 NVIDIA_API_KEY / DEEPSEEK_API_KEY / FY_API_KEY），或直接运行 fy 交互配置。',
      });
    }
    this.apiKey = trimmedKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.providerName = options.providerName?.trim() || 'API';
    this.envKey =
      options.envKey?.trim() || (this.baseUrl === DEFAULT_BASE_URL ? 'NVIDIA_API_KEY' : 'FY_API_KEY');
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retry = { ...DEFAULT_RETRY_POLICY, ...options.retry };
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;
    this.onRetry = options.onRetry;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const payload = await this.requestJson('GET', '/models', undefined, signal);
    const data = (payload as { data?: unknown }).data;
    if (!Array.isArray(data)) {
      throw new FyError('api', '模型目录返回格式异常（缺少 data 数组）');
    }
    const models: ModelInfo[] = [];
    for (const entry of data) {
      const item = entry as { id?: unknown; owned_by?: unknown };
      if (typeof item?.id === 'string' && item.id.trim()) {
        models.push({ id: item.id.trim(), ownedBy: typeof item.owned_by === 'string' ? item.owned_by : null });
      }
    }
    return models;
  }

  async chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
    const payload = await this.requestJson('POST', '/chat/completions', {
      model: request.model,
      messages: request.messages,
      temperature: request.temperature,
      top_p: request.top_p,
      max_tokens: request.max_tokens,
      stream: false,
    }, signal);
    const { text, finishReason } = extractContent(payload);
    const model = (payload as { model?: unknown }).model;
    if (!text.trim()) {
      throw new FyError('empty_response', '模型返回了空响应', {
        hint: '该模型可能不适合翻译任务，可用 /model 换一个模型重试。',
      });
    }
    return { text, finishReason, model: typeof model === 'string' ? model : request.model };
  }

  private async requestJson(
    method: 'GET' | 'POST',
    route: string,
    body: unknown,
    outerSignal?: AbortSignal,
  ): Promise<unknown> {
    const url = `${this.baseUrl}${route}`;
    let lastError: FyError | null = null;

    for (let attempt = 0; attempt <= this.retry.maxRetries; attempt += 1) {
      if (outerSignal?.aborted) throw new FyError('aborted', '请求已取消');
      const { signal, timedOut } = combineSignals(outerSignal, this.timeoutMs);
      let retryAfterMs: number | undefined;
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

        const response = await this.fetchImpl(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        });

        if (!response.ok) {
          const rawBody = await response.text().catch(() => '');
          retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
          const code = errorCodeForStatus(response.status);
          const secrets = this.apiKey ? [this.apiKey] : [];
          const detail = truncate(redact(rawBody, secrets));
          throw new FyError(code, `${this.providerName} 接口返回 ${response.status}${detail ? `：${detail}` : ''}`, {
            status: response.status,
            hint: hintForStatus(response.status, { providerName: this.providerName, envKey: this.envKey }),
            retryable: response.status === 429 || response.status >= 500,
          });
        }

        const rawText = await response.text();
        try {
          return JSON.parse(rawText) as unknown;
        } catch {
          throw new FyError('api', `${this.providerName} 接口返回的内容不是有效 JSON`, {
            hint: '可能是代理或网关拦截了请求，请检查网络与 API 基地址（--base-url / FY_BASE_URL）。',
          });
        }
      } catch (error) {
        const fyError = this.toFyError(error, timedOut(), outerSignal);
        if (!fyError.retryable || attempt === this.retry.maxRetries) throw fyError;
        lastError = fyError;
        const delayMs = backoffDelay(attempt, this.retry, { retryAfterMs, random: this.random });
        this.onRetry?.({ attempt: attempt + 1, delayMs, reason: fyError.message });
        await this.sleep(delayMs, outerSignal);
      }
    }

    throw lastError ?? new FyError('api', '请求失败');
  }

  private toFyError(error: unknown, timedOut: boolean, outerSignal?: AbortSignal): FyError {
    if (outerSignal?.aborted) return new FyError('aborted', '请求已取消', { cause: error });
    if (isFyError(error)) return error;
    if (timedOut) {
      return new FyError('timeout', `请求超时（${Math.round(this.timeoutMs / 1000)}s）`, {
        hint: '可用 --timeout 调大超时，或换更快的模型。',
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    const secrets = this.apiKey ? [this.apiKey] : [];
    return new FyError('network', `网络请求失败：${redact(message, secrets)}`, {
      hint: '检查网络连接、代理设置，或稍后重试。',
      cause: error,
    });
  }
}