import { describe, expect, it } from 'vitest';
import {
  findLanguage,
  findPairLanguage,
  formatDirectionBadge,
  formatDirectionDescription,
  languageAlternation,
  languageLabel,
  matchesScript,
  resolveAutoPairDirection,
  scriptOf,
} from '../src/languages.js';

describe('findLanguage', () => {
  it('accepts Chinese names, English names and codes', () => {
    expect(findLanguage('日语')?.code).toBe('ja');
    expect(findLanguage('Japanese')?.code).toBe('ja');
    expect(findLanguage('ja')?.code).toBe('ja');
    expect(findLanguage('英文')?.code).toBe('en');
    expect(findLanguage('EN')?.code).toBe('en');
    expect(findLanguage('繁体中文')?.code).toBe('zh-TW');
    expect(findLanguage('zh-Hant')?.code).toBe('zh-TW');
    expect(findLanguage('简体中文')?.code).toBe('zh');
  });

  it('tolerates whitespace and case', () => {
    expect(findLanguage('  Traditional   Chinese ')?.code).toBe('zh-TW');
    expect(findLanguage('KOREAN')?.code).toBe('ko');
  });

  it('returns null for unknown input', () => {
    expect(findLanguage('klingon')).toBeNull();
    expect(findLanguage('')).toBeNull();
  });
});

describe('languageLabel', () => {
  it('labels auto and known codes', () => {
    expect(languageLabel('auto')).toBe('自动识别');
    expect(languageLabel('ja')).toBe('日语');
    expect(languageLabel('xx')).toBe('xx');
  });
});

describe('script detection', () => {
  it('maps languages to scripts', () => {
    expect(scriptOf('zh')).toBe('cjk');
    expect(scriptOf('ja')).toBe('kana');
    expect(scriptOf('ko')).toBe('hangul');
    expect(scriptOf('ru')).toBe('cyrillic');
    expect(scriptOf('en')).toBe('latin');
    expect(scriptOf('nope')).toBeNull();
  });

  it('matches text against scripts', () => {
    expect(matchesScript('你好', 'cjk')).toBe(true);
    expect(matchesScript('こんにちは', 'kana')).toBe(true);
    expect(matchesScript('안녕하세요', 'hangul')).toBe(true);
    expect(matchesScript('Привет', 'cyrillic')).toBe(true);
    expect(matchesScript('Hello', 'latin')).toBe(true);
    expect(matchesScript('Hello', 'cjk')).toBe(false);
  });
});

describe('languageAlternation', () => {
  it('is a usable regex alternation sorted by length', () => {
    const alternation = languageAlternation();
    const re = new RegExp(`^(${alternation})$`, 'i');
    expect(re.test('繁体中文')).toBe(true);
    expect(re.test('ja')).toBe(true);
    const tokens = alternation.split('|');
    expect(tokens.indexOf('繁体中文')).toBeLessThan(tokens.indexOf('中文'));
    expect(tokens.indexOf('traditional chinese')).toBeLessThan(tokens.indexOf('chinese'));
  });
});

describe('bidirectional auto-pair & direction helpers', () => {
  it('resolves single-character pair shorthands without polluting findLanguage', () => {
    expect(findPairLanguage('汉')?.code).toBe('zh');
    expect(findPairLanguage('中')?.code).toBe('zh');
    expect(findPairLanguage('英')?.code).toBe('en');
    expect(findPairLanguage('日')?.code).toBe('ja');
    expect(findLanguage('汉')).toBeNull();
  });

  it('auto-detects Chinese vs English direction including mixed technical terms', () => {
    expect(resolveAutoPairDirection('Hello, how are you?', ['zh', 'en'])).toEqual({
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
    expect(resolveAutoPairDirection('今天天气很好，我想喝一杯茶。', ['zh', 'en'])).toEqual({
      sourceLanguage: 'zh',
      targetLanguage: 'en',
    });
    expect(resolveAutoPairDirection('请帮我把 API 超时时间改成 10 秒', ['zh', 'en'])).toEqual({
      sourceLanguage: 'zh',
      targetLanguage: 'en',
    });
    expect(resolveAutoPairDirection('Check the 配置文件 before deploying to prod', ['zh', 'en'])).toEqual({
      sourceLanguage: 'en',
      targetLanguage: 'zh',
    });
  });

  it('distinguishes Japanese kana from pure Chinese kanji in zh/ja auto-pair', () => {
    expect(resolveAutoPairDirection('こんにちは、お元気ですか？', ['zh', 'ja'])).toEqual({
      sourceLanguage: 'ja',
      targetLanguage: 'zh',
    });
    expect(resolveAutoPairDirection('今天天气很好', ['zh', 'ja'])).toEqual({
      sourceLanguage: 'zh',
      targetLanguage: 'ja',
    });
  });

  it('formats direction badges and descriptions cleanly', () => {
    expect(formatDirectionBadge('auto', 'zh', ['zh', 'en'])).toBe('中⇄英');
    expect(formatDirectionDescription('auto', 'zh', ['zh', 'en'])).toBe('中英自动互译（中⇄英）');
    expect(formatDirectionBadge('zh', 'en', null)).toBe('中→英');
    expect(formatDirectionDescription('zh', 'en', null)).toBe('中文 → 英文');
    expect(formatDirectionBadge('auto', 'ja', null)).toBe('自动→日');
  });
});