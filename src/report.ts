import { isFyError } from './errors.js';
import { redact } from './redact.js';
import { dim, errorLine, type IO } from './ui.js';

export function reportError(io: IO, error: unknown, secrets: readonly string[] = []): void {
  const fy = isFyError(error) ? error : null;
  const message = fy ? fy.message : error instanceof Error ? error.message : String(error);
  errorLine(io, `错误：${redact(message, secrets)}`);
  if (fy?.hint) dim(io, `提示：${fy.hint}`);
  if (fy && (fy.code === 'model' || fy.code === 'not_found' || fy.code === 'forbidden')) {
    dim(io, '可运行 /model 重新选择模型，或 /model test 重新测试当前模型。');
  }
}