import { describe, expect, it, vi } from 'vitest';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_PREFERENCES } from '../src/config.js';
import { defaultOutputPath, formatBilingualDocument, translateFile } from '../src/filePipeline.js';
import { chunkText } from '../src/chunk.js';
import { protectContent } from '../src/protect.js';
import type { TranslationService } from '../src/translate.js';
import { createIO } from '../src/ui.js';
import { makeTmpDir, memoryStream } from './helpers.js';

function makeService() {
  const translate = vi.fn(async (text: string) => ({ text: `译:${text}`, warnings: [], finishReason: 'stop' }));
  const review = vi.fn(async (_source: string, translated: string) => ({
    text: `审校:${translated}`,
    warnings: [],
    finishReason: 'stop',
  }));
  return { service: { translate, review } as unknown as TranslationService, translate, review };
}

function makeIo() {
  const stdout = memoryStream();
  const stderr = memoryStream();
  return { io: createIO(stdout, stderr, false), stdout, stderr };
}

async function makeInput(tmpDir: string, source: string, name = 'input.txt') {
  const inputPath = path.join(tmpDir, name);
  await writeFile(inputPath, source, 'utf8');
  return inputPath;
}

describe('defaultOutputPath', () => {
  it('keeps the extension and adds the target language', () => {
    expect(defaultOutputPath(path.join('tmp', 'doc.md'), 'ja')).toBe(path.join('tmp', 'doc.ja.md'));
    expect(defaultOutputPath(path.join('tmp', 'readme'), 'en')).toBe(path.join('tmp', 'readme.en'));
  });
});

describe('translateFile', () => {
  it('writes a separate output file and a quality report', async () => {
    const tmp = await makeTmpDir();
    try {
      const inputPath = await makeInput(tmp.dir, 'Hello\n\nWorld');
      const { service } = makeService();
      const { io, stdout } = makeIo();
      const reportPath = path.join(tmp.dir, 'report.json');
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        reportPath,
        concurrency: 2,
      });
      expect(result.outputPath).toBe(defaultOutputPath(inputPath, 'zh'));
      expect(await readFile(result.outputPath, 'utf8')).toBe('译:Hello\n\nWorld');
      expect(result.report.chunks).toBe(1);
      expect(result.report.warnings).toEqual([]);
      expect(JSON.parse(await readFile(reportPath, 'utf8'))).toMatchObject({ model: 'test/model', chunks: 1 });
      expect(stdout.text()).toBe('');
    } finally {
      await tmp.cleanup();
    }
  });

  it('restores protected code, HTML, URLs and placeholders', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = 'Use `foo()` at https://example.com for {{name}}\n\n```ts\nconst x = 1;\n```\n\n<div>Hello</div>';
      const inputPath = await makeInput(tmp.dir, source, 'input.md');
      const { service } = makeService();
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
      });
      const output = await readFile(result.outputPath, 'utf8');
      expect(output).toContain('`foo()`');
      expect(output).toContain('https://example.com');
      expect(output).toContain('{{name}}');
      expect(output).toContain('```ts\nconst x = 1;\n```');
      expect(output).toContain('<div>Hello</div>');
      expect(result.report.checks.protectedContent.missing).toEqual([]);
    } finally {
      await tmp.cleanup();
    }
  });

  it('uses bounded concurrency and preserves chunk order', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = Array.from({ length: 8 }, (_, i) => `P${i} ${'x'.repeat(180)}`).join('\n\n');
      const inputPath = await makeInput(tmp.dir, source);
      let active = 0;
      let maxActive = 0;
      const translate = vi.fn(async (text: string) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return { text: `[${text}]`, warnings: [], finishReason: 'stop' };
      });
      const service = { translate, review: vi.fn() } as unknown as TranslationService;
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        concurrency: 2,
        chunkChars: 250,
      });
      const output = await readFile(result.outputPath, 'utf8');
      expect(maxActive).toBe(2);
      expect(result.report.chunks).toBeGreaterThan(1);
      let lastIndex = -1;
      for (let i = 0; i < 8; i += 1) {
        const index = output.indexOf(`P${i} `);
        expect(index).toBeGreaterThan(lastIndex);
        lastIndex = index;
      }
    } finally {
      await tmp.cleanup();
    }
  });

  it('resumes from a checkpoint and only translates missing chunks', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = ['A '.repeat(80), 'B '.repeat(80), 'C '.repeat(80)].join('\n\n');
      const inputPath = await makeInput(tmp.dir, source);
      const outputPath = path.join(tmp.dir, 'out.txt');
      const failing = vi.fn(async (text: string) => {
        if (text.includes('B ')) throw new Error('mock chunk failure');
        return { text: `译:${text}`, warnings: [], finishReason: 'stop' };
      });
      const firstService = { translate: failing, review: vi.fn() } as unknown as TranslationService;
      const { io } = makeIo();
      await expect(
        translateFile({
          inputPath,
          outputPath,
          prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
          service: firstService,
          io,
          concurrency: 1,
          chunkChars: 200,
        }),
      ).rejects.toThrow('mock chunk failure');
      expect((await stat(`${outputPath}.fy-state.json`)).isFile()).toBe(true);

      const succeeding = vi.fn(async (text: string) => ({ text: `译:${text}`, warnings: [], finishReason: 'stop' }));
      const secondService = { translate: succeeding, review: vi.fn() } as unknown as TranslationService;
      const result = await translateFile({
        inputPath,
        outputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service: secondService,
        io,
        concurrency: 1,
        chunkChars: 200,
        resume: true,
      });
      expect(succeeding).toHaveBeenCalledTimes(2);
      expect(result.report.resumedChunks).toBe(1);
      expect(await readFile(outputPath, 'utf8')).toContain('译:');
      await expect(stat(`${outputPath}.fy-state.json`)).rejects.toThrow();
    } finally {
      await tmp.cleanup();
    }
  });

  it('skips creating a checkpoint file on single-chunk failures', async () => {
    const tmp = await makeTmpDir();
    try {
      const inputPath = await makeInput(tmp.dir, 'Short single chunk');
      const outputPath = path.join(tmp.dir, 'single.zh.txt');
      const failing = vi.fn(async () => {
        throw new Error('single chunk error');
      });
      const service = { translate: failing, review: vi.fn() } as unknown as TranslationService;
      const { io } = makeIo();
      await expect(
        translateFile({
          inputPath,
          outputPath,
          prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
          service,
          io,
        }),
      ).rejects.toThrow('single chunk error');
      await expect(stat(`${outputPath}.fy-state.json`)).rejects.toThrow();
    } finally {
      await tmp.cleanup();
    }
  });

  it('refuses to overwrite an existing output unless explicitly confirmed', async () => {
    const tmp = await makeTmpDir();
    try {
      const inputPath = await makeInput(tmp.dir, 'Hello');
      const outputPath = path.join(tmp.dir, 'out.txt');
      await writeFile(outputPath, 'keep me', 'utf8');
      const { service } = makeService();
      const { io } = makeIo();
      await expect(
        translateFile({
          inputPath,
          outputPath,
          prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
          service,
          io,
        }),
      ).rejects.toThrow(/输出文件已存在/);
      expect(await readFile(outputPath, 'utf8')).toBe('keep me');

      await translateFile({
        inputPath,
        outputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        overwrite: true,
      });
      expect(await readFile(outputPath, 'utf8')).toBe('译:Hello');
    } finally {
      await tmp.cleanup();
    }
  });

  it('runs optional second-pass review', async () => {
    const tmp = await makeTmpDir();
    try {
      const inputPath = await makeInput(tmp.dir, 'Hello');
      const { service, review } = makeService();
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        review: true,
      });
      expect(review).toHaveBeenCalledOnce();
      expect(result.report.reviewed).toBe(true);
      expect(await readFile(result.outputPath, 'utf8')).toBe('审校:译:Hello');
    } finally {
      await tmp.cleanup();
    }
  });

  it('handles empty files without calling the model', async () => {
    const tmp = await makeTmpDir();
    try {
      const inputPath = await makeInput(tmp.dir, '');
      const { service, translate } = makeService();
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
      });
      expect(translate).not.toHaveBeenCalled();
      expect(await readFile(result.outputPath, 'utf8')).toBe('');
      expect(result.report.chunks).toBe(0);
    } finally {
      await tmp.cleanup();
    }
  });

  it('matches the chunker used by the pipeline', async () => {
    const source = Array.from({ length: 10 }, (_, i) => `Paragraph ${i} ${'y'.repeat(300)}`).join('\n\n');
    const chunks = chunkText(protectContent(source).text, { maxChars: 400 });
    expect(chunks.join('')).toBe(source);
  });

  it('handles multi-chunk files with protected content spread across chunks', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = [
        `First section ${'a'.repeat(180)} see https://a.example.com and \`foo()\`.`,
        `Second section ${'b'.repeat(180)} with {{token}} and:\n\`\`\`ts\nconst x = 1;\n\`\`\``,
        `Third section ${'c'.repeat(180)} with <span>ok</span>.`,
      ].join('\n\n');
      const inputPath = await makeInput(tmp.dir, source, 'multi.md');
      const { service } = makeService();
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        concurrency: 2,
        chunkChars: 220,
      });
      const output = await readFile(result.outputPath, 'utf8');
      expect(result.report.chunks).toBeGreaterThan(1);
      expect(output).toContain('https://a.example.com');
      expect(output).toContain('`foo()`');
      expect(output).toContain('{{token}}');
      expect(output).toContain('```ts\nconst x = 1;\n```');
      expect(output).toContain('<span>ok</span>');
      expect(result.report.checks.protectedContent.missing).toEqual([]);
    } finally {
      await tmp.cleanup();
    }
  });

  it('reviews multi-chunk files chunk-by-chunk and preserves protected spans if review drops them', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = [
        `First ${'a'.repeat(180)} https://a.example.com`,
        `Second ${'b'.repeat(180)} \`bar()\``,
      ].join('\n\n');
      const inputPath = await makeInput(tmp.dir, source, 'review-multi.md');
      const translate = vi.fn(async (text: string) => ({ text: `译:${text}`, warnings: [], finishReason: 'stop' }));
      const review = vi.fn(async (src: string, translated: string) => {
        // Simulate review accidentally dropping URL in chunk 1, while succeeding in chunk 2
        if (src.includes('https://a.example.com')) {
          return { text: '审校丢失链接', warnings: [], finishReason: 'stop' };
        }
        return { text: `审校:${translated}`, warnings: [], finishReason: 'stop' };
      });
      const service = { translate, review } as unknown as TranslationService;
      const { io, stderr } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        concurrency: 2,
        chunkChars: 220,
        review: true,
      });
      const output = await readFile(result.outputPath, 'utf8');
      expect(result.report.chunks).toBe(2);
      expect(review).toHaveBeenCalledTimes(2);
      expect(result.report.reviewed).toBe(true);
      // Chunk 1 fell back to initial translation keeping URL; Chunk 2 kept reviewed text with inline code
      expect(output).toContain('https://a.example.com');
      expect(output).toContain('审校:');
      expect(output).toContain('`bar()`');
      expect(stderr.text()).toContain('审校丢失受保护内容');
    } finally {
      await tmp.cleanup();
    }
  });

  it('exports alternating source/translation Markdown when bilingual mode is enabled', async () => {
    const tmp = await makeTmpDir();
    try {
      const source = 'First paragraph.\n\n```ts\nconst x = 1;\n```\n\nSecond paragraph.';
      const inputPath = await makeInput(tmp.dir, source, 'paper.md');
      const translate = vi.fn(async (text: string) => ({
        text: text.replace('First paragraph.', '第一段。').replace('Second paragraph.', '第二段。'),
        warnings: [],
        finishReason: 'stop',
      }));
      const service = { translate, review: vi.fn() } as unknown as TranslationService;
      const { io } = makeIo();
      const result = await translateFile({
        inputPath,
        prefs: { ...DEFAULT_PREFERENCES, model: 'test/model' },
        service,
        io,
        bilingual: true,
      });
      expect(result.outputPath).toBe(defaultOutputPath(inputPath, 'zh', true));
      const output = await readFile(result.outputPath, 'utf8');
      expect(output).toContain('> First paragraph.\n\n第一段。');
      expect(output).toContain('> Second paragraph.\n\n第二段。');
      // Identical code blocks should not be duplicated
      expect(output.match(/```ts/g)?.length).toBe(1);
      expect(formatBilingualDocument('A', '甲')).toBe('> A\n\n甲');
    } finally {
      await tmp.cleanup();
    }
  });
});