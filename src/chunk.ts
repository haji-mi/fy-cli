export const DEFAULT_CHUNK_CHARS = 4000;

export interface ChunkOptions {
  maxChars?: number;
}

const PROTECT_TOKEN_PATTERN = /FYPROTECT[A-Z0-9]+X\d+Y/g;

function hardSplit(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const tokenRanges: [number, number][] = [];
  for (const match of text.matchAll(PROTECT_TOKEN_PATTERN)) {
    if (match.index !== undefined) tokenRanges.push([match.index, match.index + match[0].length]);
  }
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + maxChars);
    if (end < text.length) {
      // Never split inside a FYPROTECT...Y token.
      const spanning = tokenRanges.find(([start, stop]) => start < end && end < stop);
      if (spanning) {
        end = spanning[0] > i ? spanning[0] : spanning[1];
      } else {
        // Prefer cutting after whitespace so words / tags are not sliced mid-token.
        const minBreak = i + Math.floor(maxChars * 0.5);
        for (let pos = end; pos > minBreak; pos -= 1) {
          if (/\s/.test(text[pos - 1] as string)) {
            end = pos;
            break;
          }
        }
      }
    }
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks;
}

function packUnits(units: string[], maxChars: number): string[] {
  const chunks: string[] = [];
  let current = '';
  const flush = () => {
    if (current.length > 0) chunks.push(current);
    current = '';
  };

  for (const unit of units) {
    if (/^\s+$/.test(unit)) {
      current += unit;
      continue;
    }
    if (current.length + unit.length > maxChars && current.trim().length > 0) flush();
    if (unit.length > maxChars) {
      const pieces = hardSplit(unit, maxChars);
      for (let i = 0; i < pieces.length; i += 1) {
        current += pieces[i] as string;
        if (i < pieces.length - 1) flush();
      }
    } else {
      current += unit;
    }
  }
  flush();
  return chunks.length > 0 ? chunks : [''];
}

function splitOversized(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentenceUnits = text.split(/(?<=[。！？])|(?<=[.!?])(\s+)/).filter((unit) => unit !== undefined && unit !== '');
  if (sentenceUnits.length > 1) return packUnits(sentenceUnits, maxChars);
  return hardSplit(text, maxChars);
}

export function chunkText(text: string, options: ChunkOptions = {}): string[] {
  const maxChars = Math.max(200, Math.floor(options.maxChars ?? DEFAULT_CHUNK_CHARS));
  if (text.length <= maxChars) return [text];

  const paragraphUnits = text.split(/(\n[ \t]*\n+)/);
  const expanded: string[] = [];
  for (const unit of paragraphUnits) {
    if (/^\s+$/.test(unit) || unit.length <= maxChars) expanded.push(unit);
    else expanded.push(...splitOversized(unit, maxChars));
  }
  const chunks = packUnits(expanded, maxChars);
  if (chunks.join('') !== text) {
    throw new Error('文本切分失败：分片无法无损还原');
  }
  return chunks;
}
