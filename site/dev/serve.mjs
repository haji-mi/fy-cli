import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4175);
const hasRealKey = Boolean(process.env.NVIDIA_API_KEY);
process.env.NVIDIA_API_KEY ||= 'nvapi-local-mock';

const realFetch = globalThis.fetch;
if (!hasRealKey) {
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('integrate.api.nvidia.com')) return realFetch(url, init);
    await new Promise((resolve) => setTimeout(resolve, 250));
    let source = '';
    let targetLanguage = 'zh';
    let tone = 'neutral';
    try {
      const body = JSON.parse(String(init?.body));
      const system = String(body.messages?.[0]?.content ?? '');
      const user = body.messages?.[1]?.content ?? '';
      source = String(user).replace(/^<source_text>\n?/, '').replace(/\n?<\/source_text>$/, '').slice(0, 120);
      if (system.includes('日语')) targetLanguage = 'ja';
      else if (system.includes('英文')) targetLanguage = 'en';
      else if (system.includes('韩语')) targetLanguage = 'ko';
      else if (system.includes('法语')) targetLanguage = 'fr';
      else if (system.includes('德语')) targetLanguage = 'de';
      else if (system.includes('西班牙语')) targetLanguage = 'es';
      if (system.includes('正式书面')) tone = 'formal';
      else if (system.includes('自然口语')) tone = 'casual';
      else if (system.includes('贴近直译')) tone = 'literal';
      else if (system.includes('自然意译')) tone = 'free';
    } catch {
      source = '';
    }
    const known = {
      'Hello, how are you?': {
        zh: tone === 'formal' ? '您好，请问您近况如何？' : '你好，最近怎么样？',
        ja: tone === 'formal' ? 'こんにちは、ご機嫌いかがですか。' : 'こんにちは、お元気ですか？',
        en: 'Hello, how have you been?',
      },
      '今天天气很好，我想喝一杯茶。': {
        zh: '今天天气很好，我想喝一杯茶。',
        ja: '今日はとてもいい天気ですね。お茶を一杯飲みたいです。',
        en: 'The weather is lovely today; I would like a cup of tea.',
      },
    };
    const entry = known[source];
    const content = entry?.[targetLanguage] || `[本地模拟 ${targetLanguage}/${tone}] ${source}`;
    return new Response(
      JSON.stringify({
        model: 'meta/llama-3.1-8b-instruct (local mock)',
        choices: [
          {
            message: { role: 'assistant', content },
            finish_reason: 'stop',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  console.log('NVIDIA_API_KEY missing: using local mock translations');
}

const captured = {};
globalThis.Deno = {
  env: { get: (name) => process.env[name] },
  serve: (handler) => {
    captured.handler = handler;
    return {};
  },
};

await import('../functions/index.ts');

if (typeof captured.handler !== 'function') {
  throw new Error('Function handler was not registered');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

async function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(root, relative);
  if (!file.startsWith(root)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
  if (url.pathname.startsWith('/functions/v1/app')) {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
    });
    try {
      const response = await captured.handler(request);
      const body = await response.text();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    } catch (error) {
      console.error(error);
      res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: { code: 'local_error', message: 'local function error' } }));
    }
    return;
  }
  await serveStatic(req, res, url.pathname);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`fy demo: http://127.0.0.1:${port}/`);
});
