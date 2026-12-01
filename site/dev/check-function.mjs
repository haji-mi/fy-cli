const captured = {};
let mode = 'success';
let modelCalls = 0;
let lastSystemPrompt = '';
const envMap = {
  NVIDIA_API_KEY: 'nvapi-local-check',
  FY_SITE_RATE_LIMIT: '3',
};

globalThis.Deno = {
  env: { get: (name) => envMap[name] },
  serve: (handler) => {
    captured.handler = handler;
    return {};
  },
};

globalThis.fetch = async (url, init) => {
  modelCalls += 1;
  if (!String(url).endsWith('/chat/completions')) throw new Error(`unexpected URL: ${url}`);
  const body = JSON.parse(String(init.body));
  lastSystemPrompt = body.messages?.[0]?.content ?? '';
  if (mode === 'fallback' && modelCalls === 1) {
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  }
  if (mode === 'auth') return new Response('{}', { status: 401 });
  if (mode === 'rate') return new Response('{}', { status: 429 });
  const targetIsEn = lastSystemPrompt.includes('翻译成 英文');
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content: targetIsEn ? 'Hello, world' : '你好，世界' }, finish_reason: 'stop' }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

await import('../functions/index.ts');

const handler = captured.handler;
if (typeof handler !== 'function') throw new Error('Deno.serve did not receive a handler');

async function call(path, init = {}) {
  const response = await handler(new Request(`http://127.0.0.1/functions/v1/app${path}`, init));
  return { status: response.status, headers: response.headers, body: await response.json() };
}

const health = await call('/api/health');
console.log('health', health.status, health.body);
if (health.status !== 200 || !health.body.ok) throw new Error('health check failed');

// Auto bidirectional: English -> Chinese + recentTurns context injection
const enToZh = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
  body: JSON.stringify({
    text: 'Hello world',
    targetLanguage: 'auto',
    tone: 'formal',
    recentTurns: [{ source: 'Attention', translation: '注意力机制' }],
  }),
});
console.log('translate en->zh', enToZh.status, enToZh.body);
if (!enToZh.body.ok || enToZh.body.targetLanguage !== 'zh' || enToZh.body.translation !== '你好，世界') {
  throw new Error('auto en->zh check failed');
}
if (!lastSystemPrompt.includes('<recent_context>') || !lastSystemPrompt.includes('注意力机制')) {
  throw new Error('recentTurns context injection failed');
}

// Auto bidirectional: Chinese -> English
const zhToEn = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
  body: JSON.stringify({ text: '今天天气很好', targetLanguage: 'auto', tone: 'neutral' }),
});
console.log('translate zh->en', zhToEn.status, zhToEn.body);
if (!zhToEn.body.ok || zhToEn.body.targetLanguage !== 'en' || zhToEn.body.translation !== 'Hello, world') {
  throw new Error('auto zh->en check failed');
}

// Legacy /api/cli/chat proxy must be disabled (410 Gone)
const cliChat = await call('/api/cli/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    messages: [{ role: 'user', content: '<source_text>\nHello\n</source_text>' }],
  }),
});
console.log('cli chat disabled', cliChat.status, cliChat.body);
if (cliChat.status !== 410) throw new Error('expected /api/cli/chat to return 410');

// Rate limit enforcement: 3rd request for 10.0.0.1 succeeds, 4th returns 429 + retry-after
await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
  body: JSON.stringify({ text: 'Third call', targetLanguage: 'zh' }),
});
const rateLimited = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
  body: JSON.stringify({ text: 'Fourth call', targetLanguage: 'zh' }),
});
console.log('rate limit', rateLimited.status, rateLimited.body);
if (rateLimited.status !== 429 || !rateLimited.headers.get('retry-after')) {
  throw new Error('IP rate limit check failed');
}

// Different IP still works cleanly
const empty = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
  body: JSON.stringify({ text: '   ' }),
});
if (empty.status !== 400) throw new Error('empty check failed');

const wrongMethod = await call('/api/translate', { method: 'GET' });
if (wrongMethod.status !== 405) throw new Error('wrong method check failed');

mode = 'fallback';
modelCalls = 0;
const fallback = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'en', tone: 'neutral' }),
});
if (fallback.status !== 200 || modelCalls !== 2) throw new Error('fallback check failed');

mode = 'auth';
const auth = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.4' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'zh', tone: 'neutral' }),
});
if (auth.status !== 503) throw new Error('auth check failed');

mode = 'rate';
const rate = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.5' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'zh', tone: 'neutral' }),
});
if (rate.status !== 429) throw new Error('upstream rate check failed');

console.log('function checks passed');
