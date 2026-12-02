import { describe, expect, it } from 'vitest';
import { buildQualityReport, formatQualitySummary } from '../src/quality.js';

function report(source: string, output: string, protectedSpans: string[] = []) {
  return buildQualityReport({
    source,
    output,
    protectedSpans,
    chunkMetrics: [{ index: 0, sourceChars: source.length, outputChars: output.length, latencyMs: 12, resumed: false, warnings: [] }],
    concurrency: 2,
    targetLanguage: 'zh',
    model: 'test/model',
    durationMs: 100,
    reviewed: false,
  });
}

describe('buildQualityReport', () => {
  it('passes when protected values and structure are preserved', () => {
    const source = '# Title\n\nHello https://example.com {{name}} 123\n\n`code`';
    const output = '# 标题\n\n你好 https://example.com {{name}} 123\n\n`code`';
    const result = report(source, output, ['`code`']);
    expect(result.warnings).toEqual([]);
    expect(result.checks.protectedContent.preserved).toBe(1);
    expect(result.checks.lineCount.preserved).toBe(true);
    expect(result.checks.paragraphCount.preserved).toBe(true);
  });

  it('detects missing URLs, numbers, placeholders and protected spans', () => {
    const source = 'Go https://example.com order 123 {{name}} `code`';
    const output = '去 下单 `code`';
    const result = report(source, output, ['`code`']);
    expect(result.checks.urls.missing).toHaveLength(1);
    expect(result.checks.numbers.missing).toHaveLength(1);
    expect(result.checks.placeholders.missing).toHaveLength(1);
    expect(result.checks.protectedContent.missing).toHaveLength(0);
    expect(result.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('detects lost protected content and changed line counts', () => {
    const result = report('line1\nline2 https://example.com', 'line1', ['https://example.com']);
    expect(result.checks.protectedContent.missing).toHaveLength(1);
    expect(result.checks.lineCount.preserved).toBe(false);
    expect(result.warnings).toContain('行数发生变化');
  });

  it('counts repeated and overlapping occurrences accurately', () => {
    const result = report('Version 42, 42 and 42 at https://example.com https://example.com', '版本 42 与 42，位于 https://example.com');
    expect(result.checks.numbers).toEqual({ expected: 3, preserved: 2, missing: ['42 (1)'] });
    expect(result.checks.urls).toEqual({ expected: 2, preserved: 1, missing: ['https://example.com (1)'] });
  });

  it('summarizes chunks, resume, review and warnings', () => {
    const result = report('Hello', '你好');
    result.resumedChunks = 2;
    result.reviewed = true;
    result.warnings = ['示例'];
    expect(formatQualitySummary(result)).toContain('1 个分片');
    expect(formatQualitySummary(result)).toContain('2 个续跑');
    expect(formatQualitySummary(result)).toContain('已二次审校');
    expect(formatQualitySummary(result)).toContain('1 条质量提示');
  });
});