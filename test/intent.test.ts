import { describe, expect, it } from 'vitest';
import { mergeStyle, routeIntent } from '../src/intent.js';
import { DEFAULT_STYLE } from '../src/config.js';

describe('routeIntent · translation', () => {
  it('treats plain text as translation input', () => {
    expect(routeIntent('Hello, how are you?')).toEqual({ kind: 'translate', text: 'Hello, how are you?' });
    expect(routeIntent('今天天气很好，我想喝一杯茶。')).toEqual({
      kind: 'translate',
      text: '今天天气很好，我想喝一杯茶。',
    });
  });

  it('keeps multi-line text intact', () => {
    const text = 'line one\nline two\n\nline three';
    expect(routeIntent(text)).toEqual({ kind: 'translate', text });
  });

  it('supports inline instruction plus payload', () => {
    expect(routeIntent('翻译成日语：Hello world')).toEqual({
      kind: 'translate',
      text: 'Hello world',
      targetLanguage: 'ja',
    });
    expect(routeIntent('translate to Japanese: Hello')).toEqual({
      kind: 'translate',
      text: 'Hello',
      targetLanguage: 'ja',
    });
  });

  it('returns empty translation for blank input', () => {
    expect(routeIntent('   ')).toEqual({ kind: 'translate', text: '' });
  });
});

describe('routeIntent · language switching', () => {
  it('switches session target language', () => {
    expect(routeIntent('翻译成日语')).toMatchObject({ kind: 'set_target', persist: false });
    expect(routeIntent('翻译成日语')).toMatchObject({ language: { code: 'ja' } });
    expect(routeIntent('改成英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
    expect(routeIntent('用中文')).toMatchObject({ kind: 'set_target', language: { code: 'zh' } });
  });

  it('persists default language only when asked', () => {
    expect(routeIntent('以后默认翻译成英文')).toMatchObject({
      kind: 'set_target',
      persist: true,
      language: { code: 'en' },
    });
    expect(routeIntent('默认翻译成日语')).toMatchObject({ kind: 'set_target', persist: true });
    expect(routeIntent('把默认语言改成英语')).toMatchObject({ kind: 'set_target', persist: true });
    expect(routeIntent('always translate to Japanese')).toMatchObject({ kind: 'set_target', persist: true });
  });

  it('handles source and target together', () => {
    expect(routeIntent('从日语翻译成中文')).toMatchObject({
      kind: 'set_target',
      language: { code: 'zh' },
      source: { code: 'ja' },
    });
  });

  it('sets source language', () => {
    expect(routeIntent('源语言是日语')).toMatchObject({ kind: 'set_source', language: { code: 'ja' } });
    expect(routeIntent('源语言设为自动')).toMatchObject({ kind: 'set_source', language: null });
    expect(routeIntent('source language is English')).toMatchObject({ kind: 'set_source', language: { code: 'en' } });
  });
});

describe('routeIntent · style and revision', () => {
  it('detects register changes', () => {
    expect(routeIntent('再正式一点')).toEqual({
      kind: 'set_style',
      patch: { register: 'formal' },
      label: '正式',
    });
    expect(routeIntent('更口语化一些')).toMatchObject({ kind: 'set_style', patch: { register: 'casual' } });
    expect(routeIntent('make it more formal')).toMatchObject({ kind: 'set_style', patch: { register: 'formal' } });
  });

  it('detects literalness changes', () => {
    expect(routeIntent('直译一点')).toMatchObject({ kind: 'set_style', patch: { literalness: 'literal' } });
    expect(routeIntent('意译一点')).toMatchObject({ kind: 'set_style', patch: { literalness: 'free' } });
  });

  it('detects extra style rules', () => {
    expect(routeIntent('简洁一点')).toMatchObject({ kind: 'set_style', patch: { extra: ['译文尽量简洁'] } });
  });

  it('detects polish and retranslation', () => {
    expect(routeIntent('润色一下')).toEqual({ kind: 'revise', instruction: '润色一下' });
    expect(routeIntent('换个说法')).toEqual({ kind: 'revise', instruction: '换个说法' });
    expect(routeIntent('重新翻译')).toEqual({ kind: 'retranslate' });
    expect(routeIntent('重新翻译成英文')).toEqual({ kind: 'retranslate', targetLanguage: 'en' });
  });

  it('does not hijack long sentences that mention style words', () => {
    const text = '这篇文章讨论了正式场合中的礼仪规范，以及口语表达的差异，内容相当详细，值得仔细阅读。';
    expect(routeIntent(text).kind).toBe('translate');
  });
});

describe('routeIntent · preservation rules', () => {
  it('captures keep-untranslated instructions', () => {
    expect(routeIntent('保留代码和变量名不翻译')).toEqual({
      kind: 'add_preserve',
      rule: '保留代码和变量名不翻译',
    });
    expect(routeIntent('请保留 {{name}} 占位符')).toEqual({ kind: 'add_preserve', rule: '保留 {{name}} 占位符' });
    expect(routeIntent('keep code unchanged')).toMatchObject({ kind: 'add_preserve' });
  });
});

describe('mergeStyle', () => {
  it('merges patches and de-duplicates extra rules', () => {
    const merged = mergeStyle({ ...DEFAULT_STYLE, extra: ['译文尽量简洁'] }, { register: 'formal', extra: ['译文尽量简洁'] });
    expect(merged.register).toBe('formal');
    expect(merged.extra).toEqual(['译文尽量简洁']);
    expect(merged.literalness).toBe('balanced');
  });
});