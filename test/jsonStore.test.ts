import { describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJsonAtomic } from '../src/jsonStore.js';
import { makeTmpDir } from './helpers.js';

describe('jsonStore', () => {
  it('returns null for missing or corrupt files', async () => {
    const tmp = await makeTmpDir();
    try {
      expect(await readJson(path.join(tmp.dir, 'missing.json'))).toBeNull();
      const file = path.join(tmp.dir, 'bad.json');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(file, '{oops', 'utf8');
      expect(await readJson(file)).toBeNull();
    } finally {
      await tmp.cleanup();
    }
  });

  it('creates parent directories and writes readable JSON', async () => {
    const tmp = await makeTmpDir();
    try {
      const file = path.join(tmp.dir, 'nested', 'deep', 'value.json');
      await writeJsonAtomic(file, { a: 1 });
      expect(await readJson<{ a: number }>(file)).toEqual({ a: 1 });
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ a: 1 });
    } finally {
      await tmp.cleanup();
    }
  });

  it('overwrites existing values without leaving temp files', async () => {
    const tmp = await makeTmpDir();
    try {
      const file = path.join(tmp.dir, 'value.json');
      await writeJsonAtomic(file, { v: 1 });
      await writeJsonAtomic(file, { v: 2 });
      expect(await readJson<{ v: number }>(file)).toEqual({ v: 2 });
      const leftovers = (await readdir(tmp.dir)).filter((name) => name.endsWith('.tmp'));
      expect(leftovers).toEqual([]);
    } finally {
      await tmp.cleanup();
    }
  });
});