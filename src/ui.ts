import type { Writable } from 'node:stream';

export interface IO {
  stdout: Writable;
  stderr: Writable;
  isTTY: boolean;
}

export function createIO(stdout: Writable, stderr: Writable, isTTY?: boolean): IO {
  const tty = isTTY ?? Boolean((stdout as { isTTY?: boolean }).isTTY);
  return { stdout, stderr, isTTY: tty };
}

export function colorEnabled(io: IO): boolean {
  if (!io.isTTY) return false;
  if (process.env.NO_COLOR) return false;
  if (process.env.TERM === 'dumb') return false;
  return true;
}

const ESC = String.fromCharCode(27);
const CODES: Record<string, string> = {
  dim: '2',
  bold: '1',
  red: '31',
  green: '32',
  yellow: '33',
  cyan: '36',
};

export type PaintKind = keyof typeof CODES;

export function paint(io: IO, kind: PaintKind, text: string): string {
  if (!colorEnabled(io)) return text;
  return `${ESC}[${CODES[kind]}m${text}${ESC}[0m`;
}

export function info(io: IO, text: string): void {
  io.stderr.write(`${text}\n`);
}

export function dim(io: IO, text: string): void {
  io.stderr.write(`${paint(io, 'dim', text)}\n`);
}

export function success(io: IO, text: string): void {
  io.stderr.write(`${paint(io, 'green', text)}\n`);
}

export function warn(io: IO, text: string): void {
  io.stderr.write(`${paint(io, 'yellow', text)}\n`);
}

export function errorLine(io: IO, text: string): void {
  io.stderr.write(`${paint(io, 'red', text)}\n`);
}

export function heading(io: IO, text: string): void {
  io.stderr.write(`${paint(io, 'bold', text)}\n`);
}

export function clearScreen(io: IO): void {
  if (!io.isTTY) return;
  io.stderr.write(`${ESC}[2J${ESC}[3J${ESC}[H`);
}

function dividerWidth(io: IO): number {
  const columns = (io.stderr as { columns?: number }).columns;
  if (typeof columns === 'number' && Number.isFinite(columns) && columns > 0) {
    return Math.min(64, Math.max(36, columns - 2));
  }
  return 48;
}

export function sessionDivider(io: IO): void {
  const line = '─'.repeat(dividerWidth(io));
  io.stderr.write(`${paint(io, 'dim', line)}\n`);
}

export function translationSection(
  io: IO,
  options: { directionLabel: string; sourcePreview?: string },
): void {
  const dashed = '┄'.repeat(dividerWidth(io));
  if (options.sourcePreview) {
    io.stderr.write(`${paint(io, 'dim', '▸ 原文')}\n`);
    for (const line of options.sourcePreview.split(/\r?\n/)) {
      io.stderr.write(`${paint(io, 'dim', `  ${line}`)}\n`);
    }
  }
  io.stderr.write(`${paint(io, 'dim', dashed)}\n`);
  io.stderr.write(`${paint(io, 'cyan', `▸ 译文（${options.directionLabel}）`)}\n`);
}

export function emitTranslation(io: IO, text: string): void {
  io.stdout.write(`${text}\n`);
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

export interface SpinnerHandle {
  stop: () => void;
}

export function startSpinner(io: IO, label: string): SpinnerHandle {
  if (!io.isTTY) return { stop: () => {} };
  const startedAt = Date.now();
  let frame = 0;
  let active = true;

  const render = (): void => {
    if (!active) return;
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length] as string;
    frame += 1;
    io.stderr.write(`\r\x1b[K${paint(io, 'dim', `${glyph} ${label}（${elapsed}s · Ctrl+C 取消）`)}`);
  };

  render();
  const timer = setInterval(render, 120);
  timer.unref?.();

  return {
    stop: () => {
      if (!active) return;
      active = false;
      clearInterval(timer);
      io.stderr.write('\r\x1b[K');
    },
  };
}