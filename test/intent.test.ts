import { describe, expect, it } from 'vitest';
import { mergeStyle, parseSlashIntent, routeIntent } from '../src/intent.js';
import { DEFAULT_STYLE } from '../src/config.js';

describe('routeIntent · zero collision for non-slash text', () => {
  it('treats all non-slash input verbatim as translation text, even directive-like words', () => {
    for (const text of [
      'Hello, how are you?',
      '今天天气很好，我想喝一杯茶。',
      '汉译英',
      '英译汉',
      '中英互译',
      '翻译成日语',
      '改成英文',
      '再正式一点',
      '润色一下',
      '重新翻译',
      '保留代码和变量名不翻译',
      '反过来',
      'Chinese to English',
    ]) {
      expect(routeIntent(text), text).toEqual({ kind: 'translate', text });
    }
  });

  it('keeps multi-line text intact', () => {
    const text = 'line one\nline two\n\nline three';
    expect(routeIntent(text)).toEqual({ kind: 'translate', text });
  });

  it('returns empty translation for blank input', () => {
    expect(routeIntent('   ')).toEqual({ kind: 'translate', text: '' });
  });
});

describe('routeIntent / parseSlashIntent · slash inline translation', () => {
  it('supports inline instruction plus payload with leading slash', () => {
    expect(routeIntent('/翻译成日语：Hello world')).toEqual({
      kind: 'translate',
      text: 'Hello world',
      targetLanguage: 'ja',
    });
    expect(routeIntent('/translate to Japanese: Hello')).toEqual({
      kind: 'translate',
      text: 'Hello',
      targetLanguage: 'ja',
    });
    expect(routeIntent('/汉译英：今天天气真好')).toEqual({
      kind: 'translate',
      text: '今天天气真好',
      sourceLanguage: 'zh',
      targetLanguage: 'en',
    });
    expect(routeIntent('/英译汉: Hello world')).toEqual({
      kind: 'translate',
      text: 'Hello world',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
  });
});

describe('routeIntent / parseSlashIntent · language switching', () => {
  it('switches session target language via slash commands', () => {
    expect(routeIntent('/翻译成日语')).toMatchObject({ kind: 'set_target', persist: false, language: { code: 'ja' } });
    expect(routeIntent('/改成英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
    expect(routeIntent('/用中文')).toMatchObject({ kind: 'set_target', language: { code: 'zh' } });
    expect(routeIntent('/英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
    expect(routeIntent('/中文')).toMatchObject({ kind: 'set_target', language: { code: 'zh' } });
    expect(routeIntent('/ja')).toMatchObject({ kind: 'set_target', language: { code: 'ja' } });
    expect(routeIntent('/切到英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
    expect(routeIntent('/切回中文')).toMatchObject({ kind: 'set_target', language: { code: 'zh' } });
  });

  it('recognizes /汉译英, /英译汉, /zh-en and other pair switches', () => {
    for (const phrase of [
      '/汉译英',
      '/中译英',
      '/汉翻英',
      '/中翻英',
      '/中转英',
      '/中->英',
      '/zh-en',
      '/zh->en',
      '/Chinese to English',
      '/切换汉译英',
      '/把中文翻译成英文',
    ]) {
      expect(routeIntent(phrase), phrase).toMatchObject({
        kind: 'set_target',
        persist: false,
        source: { code: 'zh' },
        language: { code: 'en' },
      });
    }

    for (const phrase of [
      '/英译汉',
      '/英译中',
      '/英翻汉',
      '/英翻中',
      '/en-zh',
      '/en->zh',
      '/English to Chinese',
      '/切回英译汉',
      '/把英文翻译成中文',
    ]) {
      expect(routeIntent(phrase), phrase).toMatchObject({
        kind: 'set_target',
        persist: false,
        source: { code: 'en' },
        language: { code: 'zh' },
      });
    }

    expect(routeIntent('/从日语翻译成中文')).toMatchObject({
      kind: 'set_target',
      language: { code: 'zh' },
      source: { code: 'ja' },
    });
  });

  it('recognizes bidirectional auto-pair and swap slash directives', () => {
    for (const phrase of ['/中英互译', '/自动互译', '/自动', '/auto', '/zh<->en']) {
      expect(routeIntent(phrase), phrase).toMatchObject({
        kind: 'set_auto_pair',
        pair: [{ code: 'zh' }, { code: 'en' }],
      });
    }
    expect(routeIntent('/中日互译')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'ja' }],
    });

    for (const phrase of ['/反过来', '/对调', '/互换语言', '/切换方向', '/swap']) {
      expect(routeIntent(phrase), phrase).toEqual({ kind: 'swap_languages' });
    }
  });

  it('parses default-language and source-language slash directives', () => {
    expect(routeIntent('/以后默认翻译成英文')).toMatchObject({
      kind: 'set_target',
      persist: true,
      language: { code: 'en' },
    });
    expect(routeIntent('/源语言是日语')).toMatchObject({ kind: 'set_source', language: { code: 'ja' } });
    expect(routeIntent('/源语言设为自动')).toMatchObject({ kind: 'set_source', language: null });
    expect(routeIntent('/source language is English')).toMatchObject({ kind: 'set_source', language: { code: 'en' } });
  });
});

describe('routeIntent / parseSlashIntent · style, revision and preservation', () => {
  it('detects style and revision directives with leading slash', () => {
    expect(routeIntent('/再正式一点')).toEqual({
      kind: 'set_style',
      patch: { register: 'formal' },
      label: '正式',
    });
    expect(routeIntent('/正式')).toMatchObject({ kind: 'set_style', patch: { register: 'formal' } });
    expect(routeIntent('/更口语化一些')).toMatchObject({ kind: 'set_style', patch: { register: 'casual' } });
    expect(routeIntent('/直译一点')).toMatchObject({ kind: 'set_style', patch: { literalness: 'literal' } });
    expect(routeIntent('/意译一点')).toMatchObject({ kind: 'set_style', patch: { literalness: 'free' } });
    expect(routeIntent('/简洁一点')).toMatchObject({ kind: 'set_style', patch: { extra: ['译文尽量简洁'] } });
    expect(routeIntent('/润色一下')).toEqual({ kind: 'revise', instruction: '润色一下' });
    expect(routeIntent('/换个说法')).toEqual({ kind: 'revise', instruction: '换个说法' });
    expect(routeIntent('/重译')).toEqual({ kind: 'retranslate' });
    expect(routeIntent('/重新翻译成英文')).toEqual({ kind: 'retranslate', targetLanguage: 'en' });
  });

  it('captures preservation rules with leading slash', () => {
    expect(routeIntent('/保留代码和变量名不翻译')).toEqual({
      kind: 'add_preserve',
      rule: '保留代码和变量名不翻译',
    });
    expect(routeIntent('/请保留 {{name}} 占位符')).toEqual({
      kind: 'add_preserve',
      rule: '保留 {{name}} 占位符',
    });
  });

  it('returns null from parseSlashIntent for unknown commands', () => {
    expect(parseSlashIntent('nope')).toBeNull();
    expect(parseSlashIntent('foobar')).toBeNull();
  });
});

describe('mergeStyle', () => {
  it('merges patches and de-duplicates extra rules', () => {
    const merged = mergeStyle(
      { ...DEFAULT_STYLE, extra: ['译文尽量简洁'] },
      { register: 'formal', extra: ['译文尽量简洁'] },
    );
    expect(merged.register).toBe('formal');
    expect(merged.extra).toEqual(['译文尽量简洁']);
    expect(merged.literalness).toBe('balanced');
  });
});
