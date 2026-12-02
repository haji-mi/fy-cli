import {
  extractMarkdownMarkers,
  extractNumbers,
  extractPlaceholders,
  extractUrls,
} from './protect.js';

export interface ChunkMetric {
  index: number;
  sourceChars: number;
  outputChars: number;
  latencyMs: number;
  resumed: boolean;
  warnings: string[];
}

export interface QualityReport {
  createdAt: string;
  sourceChars: number;
  outputChars: number;
  chunks: number;
  resumedChunks: number;
  concurrency: number;
  targetLanguage: string;
  model: string;
  durationMs: number;
  successRate: number;
  reviewed: boolean;
  checks: {
    protectedContent: { expected: number; preserved: number; missing: string[] };
    numbers: { expected: number; preserved: number; missing: string[] };
    urls: { expected: number; preserved: number; missing: string[] };
    placeholders: { expected: number; preserved: number; missing: string[] };
    markdown: { expected: number; preserved: number; missing: string[] };
    lineCount: { source: number; output: number; preserved: boolean };
    paragraphCount: { source: number; output: number; preserved: boolean };
  };
  chunkMetrics: ChunkMetric[];
  warnings: string[];
}

function countOccurrences(text: string, value: string): number {
  if (!value) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(value, pos)) !== -1) {
    count += 1;
    pos += value.length;
  }
  return count;
}

function compareMultiset(sourceValues: string[], output: string): { expected: number; preserved: number; missing: string[] } {
  const counts = new Map<string, number>();
  for (const value of sourceValues) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const missing: string[] = [];
  let preserved = 0;
  for (const [value, expected] of counts) {
    const actual = countOccurrences(output, value);
    const found = Math.min(expected, actual);
    preserved += found;
    if (actual < expected) missing.push(`${value} (${expected - actual})`);
  }
  return { expected: sourceValues.length, preserved, missing };
}

export function buildQualityReport(options: {
  source: string;
  output: string;
  protectedSpans: string[];
  chunkMetrics: ChunkMetric[];
  concurrency: number;
  targetLanguage: string;
  model: string;
  durationMs: number;
  reviewed: boolean;
}): QualityReport {
  const sourceLines = options.source.split('\n').length;
  const outputLines = options.output.split('\n').length;
  const sourceParagraphs = options.source.split(/\n[ \t]*\n+/).filter((part) => part.trim().length > 0).length;
  const outputParagraphs = options.output.split(/\n[ \t]*\n+/).filter((part) => part.trim().length > 0).length;
  const warnings: string[] = [];

  const checks: QualityReport['checks'] = {
    protectedContent: compareMultiset(options.protectedSpans, options.output),
    numbers: compareMultiset(extractNumbers(options.source), options.output),
    urls: compareMultiset(extractUrls(options.source), options.output),
    placeholders: compareMultiset(extractPlaceholders(options.source), options.output),
    markdown: compareMultiset(extractMarkdownMarkers(options.source), options.output),
    lineCount: { source: sourceLines, output: outputLines, preserved: sourceLines === outputLines },
    paragraphCount: { source: sourceParagraphs, output: outputParagraphs, preserved: sourceParagraphs === outputParagraphs },
  };

  for (const [name, check] of Object.entries(checks)) {
    if ('missing' in check && check.missing.length > 0) warnings.push(`${name} 有 ${check.missing.length} 项未保留`);
  }
  if (!checks.lineCount.preserved) warnings.push('行数发生变化');
  if (!checks.paragraphCount.preserved) warnings.push('段落数发生变化');
  if (!options.output.trim()) warnings.push('输出为空');

  return {
    createdAt: new Date().toISOString(),
    sourceChars: options.source.length,
    outputChars: options.output.length,
    chunks: options.chunkMetrics.length,
    resumedChunks: options.chunkMetrics.filter((metric) => metric.resumed).length,
    concurrency: options.concurrency,
    targetLanguage: options.targetLanguage,
    model: options.model,
    durationMs: options.durationMs,
    successRate: options.chunkMetrics.length === 0 ? 0 : 1,
    reviewed: options.reviewed,
    checks,
    chunkMetrics: options.chunkMetrics,
    warnings,
  };
}

export function formatQualitySummary(report: QualityReport): string {
  const parts = [
    `${report.chunks} 个分片`,
    `${report.resumedChunks} 个续跑`,
    `${(report.durationMs / 1000).toFixed(1)}s`,
    `成功率 ${(report.successRate * 100).toFixed(0)}%`,
  ];
  if (report.reviewed) parts.push('已二次审校');
  if (report.warnings.length > 0) parts.push(`${report.warnings.length} 条质量提示`);
  return parts.join(' · ');
}
