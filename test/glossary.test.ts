import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadGlossary, mergeGlossary } from '../src/glossary.js';
import { makeTmpDir } from './helpers.js';

describe('loadGlossary', () => {
  it('loads object maps', async () => {
    const tmp = await makeTmpDir();
    try {
      const file = path.join(tmp.dir, 'glossary.json');
      await writeFile(file, JSON.stringify({ API: '接口', cache: '缓存' }), 'utf8');
      expect(await loadGlossary(file)).toEqual({ API: '接口', cache: '缓存' });
    } finally {
      await tmp.cleanup();
    }
  });

  it('loads entry arrays', async () => {
    const tmp = await makeTmpDir();
    try {
      const file = path.join(tmp.dir, 'glossary.json');
      await writeFile(file, JSON.stringify([{ source: 'API', target: '接口' }, { term: 'cache', translation: '缓存' }]), 'utf8');
      expect(await loadGlossary(file)).toEqual({ API: '接口', cache: '缓存' });
    } finally {
      await tmp.cleanup();
    }
  });

  it('rejects missing, malformed and empty glossaries', async () => {
    const tmp = await makeTmpDir();
    try {
      await expect(loadGlossary(path.join(tmp.dir, 'missing.json'))).rejects.toThrow(/无法读取/);
      const bad = path.join(tmp.dir, 'bad.json');
      await writeFile(bad, '{oops', 'utf8');
      await expect(loadGlossary(bad)).rejects.toThrow(/不是有效 JSON/);
      const empty = path.join(tmp.dir, 'empty.json');
      await writeFile(empty, '{}', 'utf8');
      await expect(loadGlossary(empty)).rejects.toThrow(/没有可用条目/);
    } finally {
      await tmp.cleanup();
    }
  });

  it('merges glossaries with later entries winning', () => {
    expect(mergeGlossary({ a: '甲', b: '乙' }, { b: '丙', c: '丁' })).toEqual({ a: '甲', b: '丙', c: '丁' });
  });
});