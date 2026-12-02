import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function readJson<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeTextAtomic(file: string, value: string): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, value, { encoding: 'utf8', mode: 0o600 });
  try {
    await rename(tmp, file);
  } catch (error) {
    await writeFile(file, value, { encoding: 'utf8', mode: 0o600 });
    await rmQuiet(tmp);
    if (process.env.FY_CLI_DEBUG) throw error;
  }
}

export interface WriteJsonOptions {
  compact?: boolean;
}

export async function writeJsonAtomic(
  file: string,
  value: unknown,
  options: WriteJsonOptions = {},
): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  const serialized = options.compact ? `${JSON.stringify(value)}\n` : `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
  try {
    await rename(tmp, file);
  } catch (error) {
    await writeFile(file, serialized, { encoding: 'utf8', mode: 0o600 });
    await rmQuiet(tmp);
    if (process.env.FY_CLI_DEBUG) throw error;
  }
}

async function rmQuiet(file: string): Promise<void> {
  const { rm } = await import('node:fs/promises');
  await rm(file, { force: true }).catch(() => {});
}