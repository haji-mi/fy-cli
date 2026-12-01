import { rm } from 'node:fs/promises';
import { catalogCachePath, configPath, probeCachePath } from './paths.js';
import { readJson, writeJsonAtomic } from './jsonStore.js';
import { findLanguage } from './languages.js';

export type Register = 'neutral' | 'formal' | 'casual';
export type Literalness = 'balanced' | 'literal' | 'free';

export interface Style {
  register: Register;
  literalness: Literalness;
  extra: string[];
}

export interface Preferences {
  model: string | null;
  targetLanguage: string;
  sourceLanguage: string;
  autoPair?: [string, string] | null;
  style: Style;
  preserve: string[];
  onboarded: boolean;
  glossary?: Record<string, string>;
  presets?: Record<string, Style>;
  review?: boolean;
  contextWindow?: boolean;
}

export const DEFAULT_STYLE: Style = { register: 'neutral', literalness: 'balanced', extra: [] };

export const STYLE_PRESETS: Record<string, Style> = {
  formal: { register: 'formal', literalness: 'balanced', extra: [] },
  casual: { register: 'casual', literalness: 'balanced', extra: [] },
  literal: { register: 'neutral', literalness: 'literal', extra: [] },
  natural: { register: 'neutral', literalness: 'free', extra: [] },
  concise: { register: 'neutral', literalness: 'balanced', extra: ['译文尽量简洁'] },
};

export const DEFAULT_PREFERENCES: Preferences = {
  model: null,
  targetLanguage: 'zh',
  sourceLanguage: 'auto',
  autoPair: null,
  style: DEFAULT_STYLE,
  preserve: [],
  onboarded: false,
  glossary: {},
  presets: {},
  review: false,
  contextWindow: true,
};

const MAX_EXTRA_RULES = 8;
const MAX_PRESERVE_RULES = 12;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeLanguage(value: unknown, fallback: string): string {
  const raw = asString(value);
  if (!raw) return fallback;
  if (raw.toLowerCase() === 'auto') return 'auto';
  return findLanguage(raw)?.code ?? fallback;
}

function normalizeStringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = asString(item);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

function normalizeStyle(raw: unknown): Style {
  const styleRaw = (raw ?? {}) as Record<string, unknown>;
  const register = styleRaw.register;
  const literalness = styleRaw.literalness;
  return {
    register: register === 'formal' || register === 'casual' ? register : 'neutral',
    literalness: literalness === 'literal' || literalness === 'free' ? literalness : 'balanced',
    extra: normalizeStringList(styleRaw.extra, MAX_EXTRA_RULES),
  };
}

function normalizeStringMap(value: unknown, limit: number): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const text = asString(item);
    if (key.trim() && text) out[key.trim()] = text;
    if (Object.keys(out).length >= limit) break;
  }
  return out;
}

function normalizePresets(value: unknown): Record<string, Style> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, Style> = {};
  for (const [name, style] of Object.entries(value as Record<string, unknown>)) {
    if (name.trim()) out[name.trim()] = normalizeStyle(style);
    if (Object.keys(out).length >= 20) break;
  }
  return out;
}

function normalizeAutoPair(value: unknown): [string, string] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const first = findLanguage(String(value[0] ?? ''))?.code;
  const second = findLanguage(String(value[1] ?? ''))?.code;
  if (!first || !second || first === second) return null;
  return [first, second];
}

export function normalizePreferences(raw: unknown): Preferences {
  const source = (raw ?? {}) as Record<string, unknown>;
  return {
    model: asString(source.model),
    targetLanguage: normalizeLanguage(source.targetLanguage, DEFAULT_PREFERENCES.targetLanguage),
    sourceLanguage: normalizeLanguage(source.sourceLanguage, 'auto'),
    autoPair: normalizeAutoPair(source.autoPair),
    style: normalizeStyle(source.style),
    preserve: normalizeStringList(source.preserve, MAX_PRESERVE_RULES),
    onboarded: source.onboarded === true,
    glossary: normalizeStringMap(source.glossary, 500),
    presets: normalizePresets(source.presets),
    review: source.review === true,
    contextWindow: source.contextWindow !== false,
  };
}

export function resolveStylePreset(prefs: Preferences, name: string): Style | null {
  const custom = prefs.presets?.[name];
  if (custom) return { ...custom, extra: [...custom.extra] };
  const builtin = STYLE_PRESETS[name];
  return builtin ? { ...builtin, extra: [...builtin.extra] } : null;
}

export function createFreshPreferences(): Preferences {
  return {
    model: null,
    targetLanguage: DEFAULT_PREFERENCES.targetLanguage,
    sourceLanguage: DEFAULT_PREFERENCES.sourceLanguage,
    autoPair: null,
    style: {
      register: DEFAULT_STYLE.register,
      literalness: DEFAULT_STYLE.literalness,
      extra: [...DEFAULT_STYLE.extra],
    },
    preserve: [],
    onboarded: false,
    glossary: {},
    presets: {},
    review: false,
    contextWindow: true,
  };
}

export async function clearPersistedState(): Promise<void> {
  await Promise.all([
    rm(configPath(), { force: true }).catch(() => {}),
    rm(catalogCachePath(), { force: true }).catch(() => {}),
    rm(probeCachePath(), { force: true }).catch(() => {}),
  ]);
}

export async function loadPreferences(file: string = configPath()): Promise<Preferences> {
  return normalizePreferences(await readJson<unknown>(file));
}

export async function savePreferences(prefs: Preferences, file: string = configPath()): Promise<void> {
  await writeJsonAtomic(file, normalizePreferences(prefs));
}

export function describeStyle(style: Style): string {
  const parts: string[] = [];
  parts.push(style.register === 'formal' ? '正式' : style.register === 'casual' ? '口语' : '中性');
  if (style.literalness === 'literal') parts.push('偏直译');
  if (style.literalness === 'free') parts.push('偏意译');
  parts.push(...style.extra);
  return parts.join(' · ');
}