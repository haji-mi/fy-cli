const captured = {};
let mode = 'success';
let modelCalls = 0;

globalThis.Deno = {
  env: { get: (name) => (name === 'NVIDIA_API_KEY' ? 'nvapi-local-check' : undefined) },
  serve: (handler) => {
    captured.handler = handler;
    return {};
  },
};

globalThis.fetch = async (url, init) => {
  modelCalls += 1;
  if (!String(url).endsWith('/chat/completions')) throw new Error(`unexpected URL: ${url}`);
  if (mode === 'fallback' && modelCalls === 1) {
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  }
  if (mode === 'auth') return new Response('{}', { status: 401 });
  if (mode === 'rate') return new Response('{}', { status: 429 });
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content: '你好，世界' }, finish_reason: 'stop' }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

await import('../functions/index.ts');

const handler = captured.handler;
if (typeof handler !== 'function') throw new Error('Deno.serve did not receive a handler');

async function call(path, init) {
  const response = await handler(new Request(`http://127.0.0.1/functions/v1/app${path}`, init));
  return { status: response.status, body: await response.json() };
}

const health = await call('/api/health');
console.log('health', health.status, health.body);

const success = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Hello world', targetLanguage: 'zh', tone: 'formal' }),
});
console.log('translate', success.status, success.body);
if (!success.body.ok || success.body.translation !== '你好，世界') throw new Error('translation check failed');

const cliChat = await call('/api/cli/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    messages: [
      { role: 'system', content: 'translate to Chinese' },
      { role: 'user', content: '<source_text>\nHello world\n</source_text>' },
    ],
    targetLanguage: 'zh',
    tone: 'formal',
  }),
});
console.log('cli chat', cliChat.status, cliChat.body);
if (cliChat.body.choices?.[0]?.message?.content !== '你好，世界') throw new Error('CLI chat check failed');

const cliInvalid = await call('/api/cli/chat', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: 'general chat' }] }),
});
console.log('cli invalid', cliInvalid.status, cliInvalid.body);
if (cliInvalid.status !== 400) throw new Error('CLI translation-only check failed');

const empty = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: '   ' }),
});
console.log('empty', empty.status, empty.body);

const wrongMethod = await call('/api/translate', { method: 'GET' });
console.log('method', wrongMethod.status, wrongMethod.body);

mode = 'fallback';
modelCalls = 0;
const fallback = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'en', tone: 'neutral' }),
});
console.log('fallback', fallback.status, fallback.body);

mode = 'auth';
const auth = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'zh', tone: 'neutral' }),
});
console.log('auth', auth.status, auth.body);

mode = 'rate';
const rate = await call('/api/translate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ text: 'Hello', targetLanguage: 'zh', tone: 'neutral' }),
});
console.log('rate', rate.status, rate.body);

console.log('function checks passed');
