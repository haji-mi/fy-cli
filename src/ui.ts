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

export function emitTranslation(io: IO, text: string): void {
  io.stdout.write(`${text}\n`);
}