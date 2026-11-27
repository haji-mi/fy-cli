export const DEFAULT_CHUNK_CHARS = 4000;

export interface ChunkOptions {
  maxChars?: number;
}

function hardSplit(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += maxChars) chunks.push(text.slice(i, i + maxChars));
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
  const sentenceUnits = text.split(/(?<=[.!?。！？])(\s+)/);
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
