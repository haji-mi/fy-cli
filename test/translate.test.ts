import { describe, expect, it } from 'vitest';
import { FyError } from '../src/errors.js';
import { DEFAULT_PREFERENCES } from '../src/config.js';
import { NvidiaClient } from '../src/nvidia.js';
import { TranslationService, cleanTranslation, stripTranslationDecorations } from '../src/translate.js';
import { SOURCE_OPEN } from '../src/prompts.js';
import { chatResponse, recordingSleep } from './helpers.js';

describe('stripTranslationDecorations', () => {
  it('removes a wrapping code fence', () => {
    const result = stripTranslationDecorations('```text\n你好\n```');
    expect(result.text).toBe('你好');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('removes label prefixes', () => {
    expect(stripTranslationDecorations('译文：你好').text).toBe('你好');
    expect(stripTranslationDecorations('以下是中文翻译结果：你好').text).toBe('你好');
    expect(stripTranslationDecorations('Translation: Hello').text).toBe('Hello');
  });

  it('removes courtesy prefixes', () => {
    expect(stripTranslationDecorations('当然，你好').text).toBe('你好');
    expect(stripTranslationDecorations('Sure, here you go').text).toBe('here you go');
  });

  it('removes wrapping quotes but keeps inner quotes', () => {
    expect(stripTranslationDecorations('“你好”').text).toBe('你好');
    expect(stripTranslationDecorations('他说“你好”').text).toBe('他说“你好”');
  });

  it('leaves clean text untouched', () => {
    const result = stripTranslationDecorations('你好，世界');
    expect(result.text).toBe('你好，世界');
    expect(result.warnings).toEqual([]);
  });
});

describe('cleanTranslation', () => {
  it('throws on empty output', () => {
    expect(() => cleanTranslation('   ', 'Hello', 'stop')).toThrowError(FyError);
    try {
      cleanTranslation('', 'Hello', 'stop');
    } catch (error) {
      expect((error as FyError).code).toBe('empty_response');
    }
  });

  it('warns about truncation', () => {
    const result = cleanTranslation('你好', 'Hello world', 'length');
    expect(result.warnings.join()).toContain('截断');
  });

  it('warns about suspiciously verbose output', () => {
    const result = cleanTranslation('x'.repeat(900), 'Hi', 'stop');
    expect(result.warnings.join()).toContain('冗长');
  });

  it('keeps legitimate long translations without warnings', () => {
    const source = 'a'.repeat(200);
    const result = cleanTranslation('b'.repeat(400), source, 'stop');
    expect(result.warnings).toEqual([]);
  });
});

describe('TranslationService', () => {
  it('sends the configured model and wrapped source', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const client = new NvidiaClient({
      apiKey: 'nvapi-test-key',
      fetchImpl: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return chatResponse('你好');
      },
      sleep: recordingSleep().sleep,
    });
    const service = new TranslationService(client);
    const outcome = await service.translate('Hello', { ...DEFAULT_PREFERENCES, model: 'qwen/test' });
    expect(outcome.text).toBe('你好');
    expect(calls[0]?.url).toContain('/chat/completions');
    expect(calls[0]?.body.model).toBe('qwen/test');
    expect(calls[0]?.body.temperature).toBe(0.2);
    const messages = calls[0]?.body.messages as { content: string }[];
    expect(messages[1]?.content).toContain(`${SOURCE_OPEN}\nHello`);
  });

  it('cleans model decorations before returning', async () => {
    const client = new NvidiaClient({
      apiKey: 'nvapi-test-key',
      fetchImpl: async () => chatResponse('```\n你好\n```'),
    });
    const outcome = await new TranslationService(client).translate('Hello', { ...DEFAULT_PREFERENCES, model: 'm' });
    expect(outcome.text).toBe('你好');
    expect(outcome.warnings.length).toBeGreaterThan(0);
  });

  it('sends previous translation and instruction for revisions', async () => {
    let body: Record<string, unknown> = {};
    const client = new NvidiaClient({
      apiKey: 'nvapi-test-key',
      fetchImpl: async (_url, init) => {
        body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return chatResponse('您好');
      },
    });
    const outcome = await new TranslationService(client).revise(
      { source: 'Hello', translation: '你好' },
      '再正式一点',
      { ...DEFAULT_PREFERENCES, model: 'm' },
    );
    expect(outcome.text).toBe('您好');
    const messages = body.messages as { content: string }[];
    expect(messages[1]?.content).toContain('<instruction>\n再正式一点\n</instruction>');
    expect(messages[1]?.content).toContain('<previous_translation>\n你好\n</previous_translation>');
  });
});