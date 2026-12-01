export interface ProtectedContent {
  text: string;
  spans: string[];
  restore: (translated: string) => string;
  missingTokens: (translated: string, expectedSource?: string) => string[];
}

const PROTECTED_PATTERN =
  /```[\s\S]*?```|~~~[\s\S]*?~~~|<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|`[^`\n]+`|https?:\/\/[^\s<>"']+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|\{\{[\s\S]*?\}\}|\$\{[^}\n]+\}|\[\[[^\]\n]+\]|%[0-9]*\$?[sdif]|\$[0-9]+|\{[A-Za-z_][\w.-]*\}/gi;

function hashText(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function protectContent(input: string): ProtectedContent {
  let nonce = hashText(input).toString(36).toUpperCase();
  while (input.includes(`FYPROTECT${nonce}`)) nonce = `${nonce}X`;
  const spans: string[] = [];
  const tokens: string[] = [];
  const text = input.replace(PROTECTED_PATTERN, (match) => {
    const index = spans.length;
    spans.push(match);
    const token = `FYPROTECT${nonce}X${index}Y`;
    tokens.push(token);
    return token;
  });

  const restore = (translated: string): string => {
    let out = translated;
    for (let i = 0; i < tokens.length; i += 1) {
      out = out.split(tokens[i] as string).join(spans[i] as string);
    }
    return out;
  };

  const missingTokens = (translated: string, expectedSource?: string): string[] => {
    const missing: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] as string;
      if (expectedSource !== undefined && !expectedSource.includes(token)) continue;
      if (!translated.includes(token)) missing.push(spans[i] as string);
    }
    return missing;
  };

  return { text, spans, restore, missingTokens };
}

export function countPattern(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

export function extractNumbers(text: string): string[] {
  return text.match(/(?<![\w$])-?\d+(?:[.,]\d+)*%?/g) ?? [];
}

export function extractUrls(text: string): string[] {
  return text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
}

export function extractPlaceholders(text: string): string[] {
  return (
    text.match(/\{\{[\s\S]*?\}\}|\$\{[^}\n]+\}|\[\[[^\]\n]+\]|%[0-9]*\$?[sdif]|\$[0-9]+|\{[A-Za-z_][\w.-]*\}/g) ?? []
  );
}

export function extractMarkdownMarkers(text: string): string[] {
  return text.match(/^\s{0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s)|`[^`\n]+`|```|~~~/gm) ?? [];
}
