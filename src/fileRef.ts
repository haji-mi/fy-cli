export interface FileReference {
  raw: string;
  path: string;
}

const FILE_REFERENCE_PATTERN = /(?<![\w])@(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;

export function extractFileReferences(input: string): FileReference[] {
  const refs: FileReference[] = [];
  for (const match of input.matchAll(FILE_REFERENCE_PATTERN)) {
    const rawPath = (match[1] ?? match[2] ?? match[3] ?? '').replace(/[，,。；;]+$/, '');
    if (rawPath) refs.push({ raw: match[0], path: rawPath });
  }
  return refs;
}

export function stripFileReferences(input: string): string {
  return input.replace(FILE_REFERENCE_PATTERN, ' ').replace(/\s+/g, ' ').trim();
}
