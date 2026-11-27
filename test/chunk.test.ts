import { describe, expect, it } from 'vitest';
import { chunkText, DEFAULT_CHUNK_CHARS } from '../src/chunk.js';

describe('chunkText', () => {
  it('returns short text as one chunk', () => {
    expect(chunkText('Hello world')).toEqual(['Hello world']);
    expect(chunkText('')).toEqual(['']);
  });

  it('splits long paragraphs losslessly within the budget', () => {
    const source = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} ${'x'.repeat(120)}`).join('\n\n');
    const chunks = chunkText(source, { maxChars: 300 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join('')).toBe(source);
    expect(chunks.every((chunk) => chunk.length <= 300)).toBe(true);
  });

  it('splits oversized sentences and hard-splits unbroken text', () => {
    const sentenceSource = `${'First sentence. '.repeat(100)}${'Second sentence! '.repeat(100)}`;
    const sentenceChunks = chunkText(sentenceSource, { maxChars: 250 });
    expect(sentenceChunks.join('')).toBe(sentenceSource);
    expect(sentenceChunks.every((chunk) => chunk.length <= 250)).toBe(true);

    const hardSource = 'x'.repeat(1000);
    const hardChunks = chunkText(hardSource, { maxChars: 250 });
    expect(hardChunks).toEqual(['x'.repeat(250), 'x'.repeat(250), 'x'.repeat(250), 'x'.repeat(250)]);
  });

  it('preserves newlines and blank lines', () => {
    const source = `a\n\n\nb\n\n${'c'.repeat(500)}`;
    const chunks = chunkText(source, { maxChars: 200 });
    expect(chunks.join('')).toBe(source);
  });

  it('enforces a minimum budget', () => {
    const source = 'x'.repeat(500);
    const chunks = chunkText(source, { maxChars: 1 });
    expect(chunks.every((chunk) => chunk.length <= 200)).toBe(true);
    expect(DEFAULT_CHUNK_CHARS).toBe(4000);
  });
});