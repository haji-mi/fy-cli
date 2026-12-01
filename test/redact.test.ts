import { describe, expect, it } from 'vitest';
import { redact, truncate } from '../src/redact.js';

describe('redact', () => {
  it('masks NVIDIA key patterns', () => {
    expect(redact('failed with nvapi-abc123DEF456_-x')).toBe('failed with nvapi-***');
  });

  it('masks generic sk- API key patterns from OpenAI/DeepSeek/OpenRouter', () => {
    expect(redact('error with sk-proj_abc123DEF456xyz')).toBe('error with sk-***');
    expect(redact('failed sk-or-v1-1234567890abcdef')).toBe('failed sk-***');
  });

  it('masks explicit secrets anywhere in the text', () => {
    const secret = 'super-secret-value';
    expect(redact(`key=${secret} and again ${secret}`, [secret])).toBe('key=*** and again ***');
  });

  it('masks bearer tokens and authorization headers', () => {
    expect(redact('Authorization: Bearer abc.def.ghi')).toBe('Authorization: ***');
    expect(redact('Bearer abc.def.ghi')).toBe('Bearer ***');
    expect(redact('{"authorization":"abc123"}')).toBe('{"authorization":***}');
  });

  it('leaves ordinary text untouched', () => {
    expect(redact('你好，世界')).toBe('你好，世界');
  });

  it('ignores too-short secrets to avoid mangling text', () => {
    expect(redact('a b c', ['a'])).toBe('a b c');
  });
});

describe('truncate', () => {
  it('collapses whitespace and caps length', () => {
    expect(truncate('  a   b  ')).toBe('a b');
    expect(truncate('x'.repeat(700), 10)).toBe('xxxxxxxxxx…');
  });
});