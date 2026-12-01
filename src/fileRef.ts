export interface FileReference {
  raw: string;
  path: string;
}

const FILE_REFERENCE_PATTERN = /(?<![\w])@(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;
const EXPLICIT_PATH_PREFIX = /^(?:\.{1,2}[\\/]|[\\/~]|[A-Za-z]:[\\/])/;
const FILE_EXTENSION_PATTERN = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;

function isLikelyFilePath(rawPath: string, quoted: boolean): boolean {
  if (!rawPath) return false;
  if (quoted) return true;
  if (/[()]/.test(rawPath)) return false;
  if (EXPLICIT_PATH_PREFIX.test(rawPath)) return true;
  if (rawPath.includes('\\')) return true;
  return FILE_EXTENSION_PATTERN.test(rawPath);
}

export function extractFileReferences(input: string): FileReference[] {
  const refs: FileReference[] = [];
  for (const match of input.matchAll(FILE_REFERENCE_PATTERN)) {
    const quoted = match[1] !== undefined || match[2] !== undefined;
    const rawPath = (match[1] ?? match[2] ?? match[3] ?? '').replace(/[，,。；;]+$/, '');
    if (isLikelyFilePath(rawPath, quoted)) {
      refs.push({ raw: match[0], path: rawPath });
    }
  }
  return refs;
}

export function stripFileReferences(input: string): string {
  const stripped = input.replace(FILE_REFERENCE_PATTERN, (full, q1?: string, q2?: string, bare?: string) => {
    const quoted = q1 !== undefined || q2 !== undefined;
    const rawPath = (q1 ?? q2 ?? bare ?? '').replace(/[，,。；;]+$/, '');
    return isLikelyFilePath(rawPath, quoted) ? ' ' : full;
  });
  return stripped.replace(/\s+/g, ' ').trim();
}
