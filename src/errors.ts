export type ErrorCode =
  | 'usage'
  | 'config'
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'rate_limit'
  | 'network'
  | 'timeout'
  | 'api'
  | 'model'
  | 'empty_response'
  | 'aborted';

const EXIT_CODES: Record<ErrorCode, number> = {
  usage: 2,
  config: 2,
  auth: 3,
  forbidden: 3,
  rate_limit: 4,
  network: 5,
  timeout: 5,
  not_found: 6,
  model: 6,
  api: 7,
  empty_response: 7,
  aborted: 130,
};

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['rate_limit', 'network', 'timeout']);

export interface FyErrorOptions {
  hint?: string;
  status?: number;
  retryable?: boolean;
  cause?: unknown;
}

export class FyError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, options: FyErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'FyError';
    this.code = code;
    this.hint = options.hint;
    this.status = options.status;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
  }

  get exitCode(): number {
    return EXIT_CODES[this.code];
  }
}

export function isFyError(error: unknown): error is FyError {
  return error instanceof FyError;
}

export function exitCodeFor(error: unknown): number {
  if (isFyError(error)) return error.exitCode;
  return 1;
}

export function errorCodeForStatus(status: number): ErrorCode {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'api';
  return 'api';
}

export interface StatusHintContext {
  providerName?: string;
  envKey?: string;
}

export function hintForStatus(status: number, context: StatusHintContext = {}): string | undefined {
  const provider = context.providerName?.trim() || 'NVIDIA';
  const envKey = context.envKey?.trim() || 'NVIDIA_API_KEY';
  switch (status) {
    case 400:
    case 422:
      return '请求被接口拒绝，可能是模型不支持该参数或输入过长；可用 /model 换一个模型。';
    case 401:
      return `API Key 无效或已过期。请检查并重新设置环境变量 ${envKey}，或用 /provider 切换供应商。`;
    case 403:
      return `当前账号无权调用该模型。请在 ${provider} 确认权限，或用 /model 换模型。`;
    case 404:
      return '模型不存在或已下线。请运行 /model 重新选择。';
    case 429:
      return '触发限流。稍后重试，或减少并发/更换模型。';
    default:
      if (status >= 500) return `${provider} 服务端异常，已自动重试；稍后再试或更换模型。`;
      return undefined;
  }
}