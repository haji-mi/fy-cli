import { FyError, errorCodeForStatus, hintForStatus } from './errors.js';
import { extractContent, type ChatRequest, type ChatResult, type FetchLike, type ModelInfo } from './nvidia.js';

export const PROJECT_API_URL = 'https://fy-translator-rotsdrhw6bt.qoder.zone/functions/v1/app/api/cli/chat';
export const PROJECT_ORIGIN = 'https://fy-translator-rotsdrhw6bt.qoder.zone';
export const PROJECT_MODEL = 'project/managed';

export interface ProjectClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export class ProjectClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: ProjectClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? PROJECT_API_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? 120_000;
  }

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: PROJECT_MODEL, ownedBy: 'fy-project' }];
  }

  async chat(request: ChatRequest, signal?: AbortSignal): Promise<ChatResult> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: PROJECT_ORIGIN,
        },
        body: JSON.stringify(request),
        signal: requestSignal,
      });
    } catch (error) {
      if (signal?.aborted) throw new FyError('aborted', '请求已取消', { cause: error });
      if (timeoutSignal.aborted) {
        throw new FyError('timeout', `请求超时（${Math.round(this.timeoutMs / 1000)}s）`, {
          hint: '可用 --timeout 调大超时，或把文本拆短后重试。',
          cause: error,
        });
      }
      throw new FyError('network', `项目翻译 API 连接失败：${error instanceof Error ? error.message : String(error)}`, {
        hint: '检查网络连接，或稍后重试。',
        cause: error,
      });
    }

    if (!response.ok) {
      const rawBody = await response.text().catch(() => '');
      throw new FyError(errorCodeForStatus(response.status), `项目翻译 API 返回 ${response.status}${rawBody ? `：${rawBody}` : ''}`, {
        status: response.status,
        hint: hintForStatus(response.status),
        retryable: response.status === 429 || response.status >= 500,
      });
    }

    const rawText = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(rawText) as unknown;
    } catch {
      throw new FyError('api', '项目翻译 API 返回的内容不是有效 JSON', {
        hint: '请检查 FY_CLI_PROJECT_API_URL 或稍后重试。',
      });
    }

    const { text, finishReason } = extractContent(payload);
    if (!text.trim()) {
      throw new FyError('empty_response', '项目翻译 API 返回了空响应', {
        hint: '请稍后重试，或缩短输入文本。',
      });
    }
    const model = (payload as { model?: unknown }).model;
    return { text, finishReason, model: typeof model === 'string' ? model : PROJECT_MODEL };
  }
}
