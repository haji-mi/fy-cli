import { describe, expect, it } from 'vitest';
import {
  extractMarkdownMarkers,
  extractNumbers,
  extractPlaceholders,
  extractUrls,
  protectContent,
} from '../src/protect.js';

describe('protectContent', () => {
  it('protects and restores fenced code blocks', () => {
    const source = 'before\n```ts\nconst x = "{name}";\n```\nafter';
    const protectedContent = protectContent(source);
    expect(protectedContent.text).not.toContain('const x');
    expect(protectedContent.spans).toContain('```ts\nconst x = "{name}";\n```');
    expect(protectedContent.restore(protectedContent.text)).toBe(source);
  });

  it('protects inline code, HTML, URLs and placeholders', () => {
    const source = 'Use `foo()` with <div class="x">Hi</div> at https://example.com/a?b=1 for {{name}} %s $1 {user}';
    const protectedContent = protectContent(source);
    expect(protectedContent.spans).toEqual(
      expect.arrayContaining(['`foo()`', '<div class="x">', '</div>', 'https://example.com/a?b=1', '{{name}}', '%s', '$1', '{user}']),
    );
    expect(protectedContent.restore(protectedContent.text)).toBe(source);
  });

  it('reports missing tokens without restoring them', () => {
    const protectedContent = protectContent('Hello https://example.com {{name}}');
    const missing = protectedContent.missingTokens('Hello only one token');
    expect(missing.length).toBe(2);
  });

  it('scopes missingTokens checks to tokens present in a specific chunk', () => {
    const source = 'Chunk1 https://a.example.com\n\nChunk2 `code()`';
    const protectedContent = protectContent(source);
    const [chunk1, chunk2] = protectedContent.text.split('\n\n') as [string, string];
    expect(protectedContent.missingTokens(`译:${chunk1}`, chunk1)).toEqual([]);
    expect(protectedContent.missingTokens(`译:${chunk2}`, chunk2)).toEqual([]);
    expect(protectedContent.missingTokens('译:dropped', chunk1)).toEqual(['https://a.example.com']);
  });

  it('avoids token collisions with user content', () => {
    const source = 'FYPROTECTABCX0Y and https://example.com';
    const protectedContent = protectContent(source);
    expect(protectedContent.text).not.toBe(source);
    expect(protectedContent.restore(protectedContent.text)).toBe(source);
  });

  it('leaves plain text unchanged', () => {
    const source = '普通文本 without protected spans';
    const protectedContent = protectContent(source);
    expect(protectedContent.text).toBe(source);
    expect(protectedContent.spans).toEqual([]);
  });

  it('protects LaTeX display/inline formulas and YAML frontmatter without mangling currency', () => {
    const source = [
      '---',
      'title: Paper Notes',
      'tags: [nlp, ml]',
      '---',
      '',
      'Given $E = mc^2$, $\\alpha + \\beta$, $x_i$, and \\(f(x)\\):',
      '',
      '$$',
      '\\sum_{i=1}^{n} x_i = \\mu',
      '$$',
      '',
      'And \\[a^2 + b^2 = c^2\\].',
      '',
      'Budget is $100-$200 or $50 per seat ($60 max), not $five or $ten.',
    ].join('\n');

    const protectedContent = protectContent(source);
    expect(protectedContent.spans).toContain('---\ntitle: Paper Notes\ntags: [nlp, ml]\n---');
    expect(protectedContent.spans).toContain('$E = mc^2$');
    expect(protectedContent.spans).toContain('$\\alpha + \\beta$');
    expect(protectedContent.spans).toContain('$x_i$');
    expect(protectedContent.spans).toContain('\\(f(x)\\)');
    expect(protectedContent.spans).toContain('$$\n\\sum_{i=1}^{n} x_i = \\mu\n$$');
    expect(protectedContent.spans).toContain('\\[a^2 + b^2 = c^2\\]');
    // Prose between dollar signs must never be swallowed as a LaTeX formula
    expect(protectedContent.text).toContain('per seat (');
    expect(protectedContent.text).toContain('not $five or $ten.');
    expect(protectedContent.spans.some((span) => span.includes('per seat') || span.includes('five'))).toBe(false);
    expect(protectedContent.restore(protectedContent.text)).toBe(source);
  });

  it('does not treat horizontal rules in the body as YAML frontmatter', () => {
    const source = 'Section 1\n\n---\n\nSection 2\n\n---\n\nSection 3';
    const protectedContent = protectContent(source);
    expect(protectedContent.spans).toEqual([]);
    expect(protectedContent.text).toBe(source);
    expect(protectedContent.restore(source)).toBe(source);
    expect(protectedContent.missingTokens(source)).toEqual([]);
  });

  it('restores spans containing dollar replacement sequences literally and ignores out-of-range fake tokens', () => {
    const source = 'Use `$1`, `$$`, `$&` and https://example.com/?a=$1';
    const protectedContent = protectContent(source);
    const fakeToken = protectedContent.text.replace(/X0Y/, 'X0Y') + ' FYPROTECTFAKE999X999Y';
    const prefixMatch = /FYPROTECT[A-Z0-9]+X/.exec(protectedContent.text)?.[0] ?? 'FYPROTECT0X';
    const withOutOfRange = `${protectedContent.text} ${prefixMatch}99999Y`;
    expect(protectedContent.restore(withOutOfRange)).toBe(`${source} ${prefixMatch}99999Y`);
    expect(protectedContent.missingTokens(fakeToken)).toEqual([]);
  });
});

describe('extractors', () => {
  it('extracts quality-check values', () => {
    const text = 'Version 1.2.3 at https://example.com with {{name}} %s $2 {user}';
    expect(extractNumbers(text)).toEqual(['1.2.3']);
    expect(extractUrls(text)).toEqual(['https://example.com']);
    expect(extractPlaceholders(text)).toEqual(['{{name}}', '%s', '$2', '{user}']);
    expect(extractMarkdownMarkers('# Title\n- item\n`code`')).toEqual(['# ', '- ', '`code`']);
  });
});