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

  it('recognizes natural Chinese/English pair switching without translating the instruction', () => {
    for (const phrase of [
      '汉译英',
      '中译英',
      '汉翻英',
      '中翻英',
      '中转英',
      '中->英',
      'zh->en',
      'Chinese to English',
      '切换汉译英',
      '切换成中译英',
      '我想汉译英',
      '现在帮我切换成汉译英',
      '把中文翻译成英文',
      '中文翻英文',
      '汉译英模式',
      '可以帮我切到汉译英吗',
    ]) {
      expect(routeIntent(phrase), phrase).toMatchObject({
        kind: 'set_target',
        persist: false,
        source: { code: 'zh' },
        language: { code: 'en' },
      });
    }

    for (const phrase of [
      '英译汉',
      '英译中',
      '英翻汉',
      '英翻中',
      '英转中',
      'en->zh',
      'English to Chinese',
      '切回英译汉',
      '我要英译汉',
      '改成英译汉吧',
      '把英文翻译成中文',
      '英文翻中文',
    ]) {
      expect(routeIntent(phrase), phrase).toMatchObject({
        kind: 'set_target',
        persist: false,
        source: { code: 'en' },
        language: { code: 'zh' },
      });
    }
  });

  it('recognizes flexible single-target switch phrases', () => {
    expect(routeIntent('切到英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
    expect(routeIntent('切回中文')).toMatchObject({ kind: 'set_target', language: { code: 'zh' } });
    expect(routeIntent('现在切换成日语')).toMatchObject({ kind: 'set_target', language: { code: 'ja' } });
    expect(routeIntent('我要英文')).toMatchObject({ kind: 'set_target', language: { code: 'en' } });
  });

  it('supports inline pair direction with payload', () => {
    expect(routeIntent('汉译英：今天天气真好')).toEqual({
      kind: 'translate',
      text: '今天天气真好',
      sourceLanguage: 'zh',
      targetLanguage: 'en',
    });
    expect(routeIntent('英译汉: Hello world')).toEqual({
      kind: 'translate',
      text: 'Hello world',
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
  });

  it('recognizes bidirectional auto-translation and swap commands', () => {
    expect(routeIntent('中英互译')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'en' }],
    });
    expect(routeIntent('开启自动互译')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'en' }],
    });
    expect(routeIntent('切回自动')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'en' }],
    });
    expect(routeIntent('中日互译')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'ja' }],
    });
    expect(routeIntent('zh<->en')).toMatchObject({
      kind: 'set_auto_pair',
      pair: [{ code: 'zh' }, { code: 'en' }],
    });

    for (const phrase of ['反过来', '对调', '互换语言', '切换方向', '换个方向', 'swap']) {
      expect(routeIntent(phrase), phrase).toEqual({ kind: 'swap_languages' });
    }
  });

  it('does not hijack ordinary sentences mentioning languages or auto', () => {
    for (const text of [
      '自动',
      '智能',
      '这本书主要讲了汉译英的常见技巧，适合大学生阅读。',
      'This course covers Chinese to English translation techniques.',
      '中国的冬天非常冷。',
      '我想学习英语。',
    ]) {
      expect(routeIntent(text).kind, text).toBe('translate');
    }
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