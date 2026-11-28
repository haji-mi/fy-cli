import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_PREFERENCES,
  clearPersistedState,
  createFreshPreferences,
  describeStyle,
  loadPreferences,
  normalizePreferences,
  resolveStylePreset,
  savePreferences,
} from '../src/config.js';
import { catalogCachePath, configPath, probeCachePath } from '../src/paths.js';
import { makeTmpDir } from './helpers.js';

let tmp: { dir: string; cleanup: () => Promise<void> };
let previousHome: string | undefined;

beforeEach(async () => {
  tmp = await makeTmpDir();
  previousHome = process.env.FY_CLI_HOME;
  process.env.FY_CLI_HOME = tmp.dir;
});

afterEach(async () => {
  if (previousHome === undefined) delete process.env.FY_CLI_HOME;
  else process.env.FY_CLI_HOME = previousHome;
  await tmp.cleanup();
});

describe('normalizePreferences', () => {
  it('falls back to defaults for missing or invalid data', () => {
    expect(normalizePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(normalizePreferences({ targetLanguage: 'klingon', model: 42 })).toEqual(DEFAULT_PREFERENCES);
  });

  it('normalizes language names to codes', () => {
    expect(normalizePreferences({ targetLanguage: '日语', sourceLanguage: 'English' })).toMatchObject({
      targetLanguage: 'ja',
      sourceLanguage: 'en',
    });
  });

  it('keeps auto source language', () => {
    expect(normalizePreferences({ sourceLanguage: 'auto' }).sourceLanguage).toBe('auto');
  });

  it('drops invalid style values and de-duplicates rules', () => {
    const prefs = normalizePreferences({
      style: { register: 'shouty', literalness: 'literal', extra: ['a', 'a', 'b'] },
      preserve: ['x', 'x', 'y'],
    });
    expect(prefs.style.register).toBe('neutral');
    expect(prefs.style.literalness).toBe('literal');
    expect(prefs.style.extra).toEqual(['a', 'b']);
    expect(prefs.preserve).toEqual(['x', 'y']);
  });

  it('never keeps credential-like fields', () => {
    const prefs = normalizePreferences({ apiKey: 'nvapi-secret', model: 'm', token: 'abc' });
    expect(JSON.stringify(prefs)).not.toContain('nvapi-secret');
    expect(JSON.stringify(prefs)).not.toContain('abc');
  });
});

describe('preferences persistence', () => {
  it('returns defaults when no config exists', async () => {
    expect(await loadPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  it('round-trips through disk', async () => {
    const prefs = { ...DEFAULT_PREFERENCES, model: 'qwen/test', targetLanguage: 'ja', onboarded: true };
    await savePreferences(prefs);
    expect(await loadPreferences()).toEqual(prefs);
  });

  it('writes only non-sensitive fields', async () => {
    await savePreferences({ ...DEFAULT_PREFERENCES, model: 'm' });
    const raw = await readFile(configPath(), 'utf8');
    expect(raw).not.toContain('apiKey');
    expect(raw).not.toContain('NVIDIA_API_KEY');
    expect(JSON.parse(raw)).toMatchObject({ model: 'm' });
  });

  it('recovers from a corrupt config file', async () => {
    const { writeFile, mkdir } = await import('node:fs/promises');
    await mkdir(path.dirname(configPath()), { recursive: true });
    await writeFile(configPath(), '{ not json', 'utf8');
    expect(await loadPreferences()).toEqual(DEFAULT_PREFERENCES);
  });
});

describe('glossary, presets and review preferences', () => {
  it('normalizes glossary and custom presets', () => {
    const prefs = normalizePreferences({
      glossary: { API: '接口', cache: '缓存' },
      presets: { business: { register: 'formal', literalness: 'balanced', extra: ['商务'] } },
      review: true,
    });
    expect(prefs.glossary).toEqual({ API: '接口', cache: '缓存' });
    expect(prefs.presets?.business?.register).toBe('formal');
    expect(prefs.review).toBe(true);
  });

  it('resolves built-in and custom presets without exposing shared objects', () => {
    const prefs = normalizePreferences({ presets: { business: { register: 'formal', literalness: 'balanced', extra: ['商务'] } } });
    expect(resolveStylePreset(prefs, 'casual')?.register).toBe('casual');
    expect(resolveStylePreset(prefs, 'business')?.extra).toEqual(['商务']);
    expect(resolveStylePreset(prefs, 'missing')).toBeNull();
    const first = resolveStylePreset(prefs, 'business');
    first?.extra.push('mutated');
    expect(resolveStylePreset(prefs, 'business')?.extra).toEqual(['商务']);
  });
});

describe('describeStyle', () => {
  it('summarizes register, literalness and extra rules', () => {
    expect(describeStyle({ register: 'formal', literalness: 'literal', extra: ['简洁'] })).toBe('正式 · 偏直译 · 简洁');
    expect(describeStyle({ register: 'neutral', literalness: 'balanced', extra: [] })).toBe('中性');
  });
});

describe('fresh session state helpers', () => {
  it('creates isolated default preferences on each call', () => {
    const first = createFreshPreferences();
    first.targetLanguage = 'ja';
    first.style.extra.push('仅本次');
    first.preserve.push('变量名');
    if (first.glossary) first.glossary.API = '接口';

    const second = createFreshPreferences();
    expect(second).toEqual(DEFAULT_PREFERENCES);
    expect(second.style.extra).toEqual([]);
    expect(second.preserve).toEqual([]);
    expect(second.glossary).toEqual({});
  });

  it('clears persisted config, model catalog and probe caches safely', async () => {
    await savePreferences({ ...DEFAULT_PREFERENCES, model: 'old/model', targetLanguage: 'en', onboarded: true });
    await mkdir(path.dirname(catalogCachePath()), { recursive: true });
    await writeFile(catalogCachePath(), '{"fetchedAt":1,"models":[]}', 'utf8');
    await writeFile(probeCachePath(), '{"old/model":{"status":"verified","at":1}}', 'utf8');

    expect(existsSync(configPath())).toBe(true);
    expect(existsSync(catalogCachePath())).toBe(true);
    expect(existsSync(probeCachePath())).toBe(true);

    await clearPersistedState();

    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(catalogCachePath())).toBe(false);
    expect(existsSync(probeCachePath())).toBe(false);

    // Calling again when files do not exist succeeds silently.
    await expect(clearPersistedState()).resolves.toBeUndefined();
  });
});