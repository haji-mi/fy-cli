import { readFile } from 'node:fs/promises';
import { FyError } from './errors.js';

export type Glossary = Record<string, string>;

export async function loadGlossary(file: string): Promise<Glossary> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    throw new FyError('config', `无法读取术语表：${file}`, {
      hint: '确认文件存在且为 UTF-8 JSON。',
      cause: error,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new FyError('config', `术语表不是有效 JSON：${file}`, { cause: error });
  }

  const entries: [string, string][] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const row = item as { source?: unknown; target?: unknown; term?: unknown; translation?: unknown };
      const source = row?.source ?? row?.term;
      const target = row?.target ?? row?.translation;
      if (typeof source === 'string' && typeof target === 'string' && source.trim() && target.trim()) {
        entries.push([source.trim(), target.trim()]);
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    for (const [source, target] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof target === 'string' && source.trim() && target.trim()) entries.push([source.trim(), target.trim()]);
    }
  }

  if (entries.length === 0) {
    throw new FyError('config', `术语表没有可用条目：${file}`, {
      hint: '支持 {"原文":"译文"} 或 [{"source":"原文","target":"译文"}]。',
    });
  }

  return Object.fromEntries(entries);
}

export function mergeGlossary(base: Glossary, extra: Glossary): Glossary {
  return { ...base, ...extra };
}
