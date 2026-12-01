import { describe, expect, it } from 'vitest';
import { extractFileReferences, stripFileReferences } from '../src/fileRef.js';

describe('file references', () => {
  it('extracts plain and quoted paths', () => {
    expect(extractFileReferences('translate @doc.md')).toEqual([{ raw: '@doc.md', path: 'doc.md' }]);
    expect(extractFileReferences('@"my docs/a b.md"')).toEqual([{ raw: '@"my docs/a b.md"', path: 'my docs/a b.md' }]);
    expect(extractFileReferences("@'a b.txt'")).toEqual([{ raw: "@'a b.txt'", path: 'a b.txt' }]);
  });

  it('does not treat email addresses as file references', () => {
    expect(extractFileReferences('contact me@example.com')).toEqual([]);
  });

  it('strips references while keeping the instruction', () => {
    expect(stripFileReferences('翻译 @doc.md 成日语')).toBe('翻译 成日语');
    expect(stripFileReferences('@doc.md')).toBe('');
  });

  it('removes trailing sentence punctuation from paths', () => {
    expect(extractFileReferences('请看@doc.md。')).toEqual([{ raw: '@doc.md。', path: 'doc.md' }]);
  });

  it('ignores social mentions, decorators, scoped npm packages and version tags', () => {
    expect(extractFileReferences('Hello @alice and @bob_123')).toEqual([]);
    expect(extractFileReferences('npm install -g @haji-mi/fy-ai-cli @types/node')).toEqual([]);
    expect(extractFileReferences('@Component @Injectable() @staticmethod')).toEqual([]);
    expect(extractFileReferences('Release @v1.2 is live')).toEqual([]);
    expect(stripFileReferences('Hello @alice')).toBe('Hello @alice');
  });

  it('still recognizes explicit relative or absolute paths without extension', () => {
    expect(extractFileReferences('@./Makefile')).toEqual([{ raw: '@./Makefile', path: './Makefile' }]);
    expect(extractFileReferences('@/tmp/LICENSE')).toEqual([{ raw: '@/tmp/LICENSE', path: '/tmp/LICENSE' }]);
  });
});