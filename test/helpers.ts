import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import type { SleepFn } from '../src/nvidia.js';
import type { FyError } from '../src/errors.js';

export async function expectFyError(promise: Promise<unknown>): Promise<FyError> {
  try {
    await promise;
  } catch (error) {
    return error as FyError;
  }
  throw new Error('expected the promise to reject with a FyError');
}

export interface MemoryStream extends Writable {
  text: () => string;
}

export function memoryStream(): MemoryStream {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  }) as MemoryStream;
  stream.text = () => Buffer.concat(chunks).toString('utf8');
  return stream;
}

export interface FakeStdin extends PassThrough {
  isTTY: boolean;
}

export function fakeStdin(isTTY = false): FakeStdin {
  const stream = new PassThrough() as FakeStdin;
  stream.isTTY = isTTY;
  return stream;
}

export async function makeTmpDir(prefix = 'fy-cli-test-'): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function chatResponse(text: string, finishReason = 'stop', model = 'test/model'): Response {
  return jsonResponse({ model, choices: [{ message: { role: 'assistant', content: text }, finish_reason: finishReason }] });
}

export function sseChatResponse(deltas: string[], finishReason = 'stop', model = 'test/model'): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < deltas.length; i += 1) {
        const isLast = i === deltas.length - 1;
        const payload = {
          model,
          choices: [{ delta: { content: deltas[i] }, finish_reason: isLast ? finishReason : null }],
        };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

export function modelsResponse(ids: string[]): Response {
  return jsonResponse({ object: 'list', data: ids.map((id) => ({ id, object: 'model', owned_by: id.split('/')[0] ?? 'nvidia' })) });
}

export function recordingSleep(): { sleep: SleepFn; delays: number[] } {
  const delays: number[] = [];
  const sleep: SleepFn = async (ms) => {
    delays.push(ms);
  };
  return { sleep, delays };
}

export function collectingWriter(): { write: (chunk: string) => boolean; text: () => string; chunks: string[] } {
  const chunks: string[] = [];
  return {
    chunks,
    write: (chunk: string) => {
      chunks.push(String(chunk));
      return true;
    },
    text: () => chunks.join(''),
  };
}