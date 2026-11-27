const LANGUAGES = {
  zh: '中文',
  en: '英文',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
};

const LANGUAGE_ALIASES = {
  中文: 'zh',
  汉语: 'zh',
  简体中文: 'zh',
  英文: 'en',
  英语: 'en',
  日语: 'ja',
  日文: 'ja',
  韩语: 'ko',
  韩文: 'ko',
  法语: 'fr',
  德语: 'de',
  西班牙语: 'es',
  chinese: 'zh',
  english: 'en',
  japanese: 'ja',
  korean: 'ko',
  french: 'fr',
  german: 'de',
  spanish: 'es',
};

const TONES = {
  neutral: '中性',
  formal: '正式书面',
  casual: '自然口语',
  literal: '贴近直译',
  free: '自然意译',
};

const STORAGE_KEY = 'fy-demo-default-target';

const log = document.querySelector('#terminal-log');
const form = document.querySelector('#terminal-form');
const input = document.querySelector('#command-input');
const sendButton = document.querySelector('#send-button');
const quickActions = document.querySelector('#quick-actions');
const settingsTarget = document.querySelector('#settings-target');
const settingsTone = document.querySelector('#settings-tone');
const settingsModel = document.querySelector('#settings-model');
const settingsTurns = document.querySelector('#settings-turns');

const state = {
  target: readStoredTarget(),
  tone: 'neutral',
  model: 'NVIDIA NIM',
  turns: 0,
  last: null,
  busy: false,
  ended: false,
};

const history = [];
let historyIndex = 0;

function readStoredTarget() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && LANGUAGES[stored] ? stored : 'zh';
  } catch {
    return 'zh';
  }
}

function languageLabel(code) {
  return LANGUAGES[code] || code;
}

function toneLabel(code) {
  return TONES[code] || code;
}

function appendLine(kind, text, options = {}) {
  const line = document.createElement('div');
  line.className = `line line-${kind}`;
  line.textContent = text;
  if (options.title) line.title = options.title;
  log.append(line);
  log.scrollTop = log.scrollHeight;
  return line;
}

function appendBlock(text, kind = 'system') {
  const line = document.createElement('div');
  line.className = `line line-${kind}`;
  line.textContent = text;
  log.append(line);
  log.scrollTop = log.scrollHeight;
  return line;
}

function updateSettings() {
  settingsTarget.textContent = languageLabel(state.target);
  settingsTone.textContent = toneLabel(state.tone);
  settingsModel.textContent = state.model;
  settingsTurns.textContent = String(state.turns);
}

function setBusy(busy) {
  state.busy = busy;
  sendButton.disabled = busy;
  sendButton.textContent = busy ? '…' : '发送';
}

function boot() {
  log.replaceChildren();
  appendBlock('fy · NVIDIA AI 翻译', 'banner');
  appendBlock(`模型：NVIDIA NIM · 默认翻译成${languageLabel(state.target)}`, 'system');
  appendBlock('输入 /help 查看帮助，或直接粘贴要翻译的文本。', 'meta');
  appendBlock('', 'meta');
  updateSettings();
}

function helpText() {
  return [
    '直接输入文本即可翻译。也可以这样说：',
    '',
    '  翻译成日语                 切换本次会话目标语言',
    '  从日语翻译成中文           同时指定源语言和目标语言',
    '  再正式一点 / 更口语化一些   调整文体并重译上一段',
    '  直译一点 / 意译一点        调整直译程度',
    '  润色一下 / 换个说法        按当前文体重译上一段',
    '  重新翻译 / 重新翻译成英文   重译上一段原文',
    '  以后默认翻译成英文         记住默认目标语言',
    '',
    '斜杠命令：',
    '  /status   查看模型、语言、文体与会话轮数',
    '  /clear    清空当前会话上下文',
    '  /model    查看当前模型',
    '  /help     显示本帮助',
    '  /exit     结束会话',
  ].join('\n');
}

function statusText() {
  return [
    `模型：${state.model}`,
    `目标语言：${languageLabel(state.target)}`,
    `文体：${toneLabel(state.tone)}`,
    `会话上下文：${state.turns} 轮`,
    'API Key：由 Qoder Sites 服务端 Secret 管理',
  ].join('\n');
}

function resolveLanguage(token) {
  const value = token.trim();
  if (LANGUAGES[value]) return value;
  return LANGUAGE_ALIASES[value.toLowerCase()] || null;
}

function languageAlternation() {
  const tokens = [...Object.keys(LANGUAGES), ...Object.keys(LANGUAGE_ALIASES)].sort(
    (a, b) => b.length - a.length,
  );
  return tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}

const LANG_PATTERN = languageAlternation();

function parseIntent(raw) {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };

  if (text.startsWith('/')) {
    const [command] = text.split(/\s+/);
    return { kind: 'slash', command: command.toLowerCase() };
  }

  const inline = new RegExp(
    `^(?:请|帮我|麻烦)?(?:把|将)?(?:这段|下面|以下)?(?:话|文本|内容)?(?:翻译成|译成|翻成|翻译为|译为|用|改成|换成)\\s*(${LANG_PATTERN})\\s*[:：]\\s*([\\s\\S]+)$`,
    'i',
  ).exec(text);
  if (inline?.[1] && inline[2]) {
    const language = resolveLanguage(inline[1]);
    if (language) return { kind: 'translate', text: inline[2].trim(), target: language };
  }

  const fromTo = new RegExp(
    `^从\\s*(${LANG_PATTERN})\\s*(?:翻译成|译成|翻成|翻译为|译为)\\s*(${LANG_PATTERN})\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (fromTo?.[1] && fromTo[2]) {
    const target = resolveLanguage(fromTo[2]);
    if (target) return { kind: 'set-target', target, persist: false };
  }

  const persist = /^(?:以后|今后|之后|下次|默认|以后都|以后都默认)\s*(?:都)?\s*(?:默认)?\s*(?:翻译成|译成|改成|换成|用)\s*(.+?)\s*[。.!！]?$/i.exec(
    text,
  );
  if (persist?.[1]) {
    const target = resolveLanguage(persist[1]);
    if (target) return { kind: 'set-target', target, persist: true };
  }

  const retranslateLang = new RegExp(
    `^重新(?:翻译|译|翻)(?:成|为|到)?\\s*(${LANG_PATTERN})\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (retranslateLang?.[1]) {
    const target = resolveLanguage(retranslateLang[1]);
    if (target) return { kind: 'retranslate', target };
  }

  if (/^重新翻译|^重译|^再翻译一遍|^再译一次|^润色一下|^润色|^换个说法|^换一种说法/.test(text)) {
    return { kind: 'retranslate' };
  }

  if (/^再?.{0,4}(正式|庄重|书面|礼貌)/.test(text) || /^更?(正式|庄重|书面|礼貌)/.test(text)) {
    return { kind: 'set-tone', tone: 'formal', label: '正式书面' };
  }
  if (/^再?.{0,4}(口语|随意|轻松|通俗|日常)/.test(text) || /^更?(口语|随意|轻松|通俗)/.test(text)) {
    return { kind: 'set-tone', tone: 'casual', label: '自然口语' };
  }
  if (/^再?.{0,4}(直译|逐字|字面)/.test(text) || /^更?(直译|逐字)/.test(text)) {
    return { kind: 'set-tone', tone: 'literal', label: '贴近直译' };
  }
  if (/^再?.{0,4}(意译|地道|自然|流畅)/.test(text) || /^更?(意译|地道|流畅)/.test(text)) {
    return { kind: 'set-tone', tone: 'free', label: '自然意译' };
  }

  const sessionTarget = new RegExp(
    `^(?:请|帮我|麻烦)?(?:把|将)?(?:它|这段|这句话|文本|内容)?\\s*(?:翻译成|译成|翻成|翻译为|译为|改成|换成|用)\\s*(${LANG_PATTERN})(?:版本|版|的)?\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (sessionTarget?.[1]) {
    const target = resolveLanguage(sessionTarget[1]);
    if (target) return { kind: 'set-target', target, persist: false };
  }

  return { kind: 'translate', text };
}

async function requestTranslation(text, targetLanguage, tone) {
  const response = await fetch('/functions/v1/app/api/translate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      targetLanguage,
      tone,
    }),
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error('翻译服务暂时不可用，请稍后再试。');
  }

  const data = await response.json();
  if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
    throw new Error('翻译服务返回了未知结果，请稍后再试。');
  }
  if (!data.ok) {
    const message = data.error && typeof data.error.message === 'string' ? data.error.message : '翻译失败，请稍后再试。';
    throw new Error(message);
  }
  if (typeof data.translation !== 'string' || !data.translation.trim()) {
    throw new Error('翻译结果为空，请换一段文本或稍后再试。');
  }
  return data;
}

async function translate(text, options = {}) {
  if (state.busy) {
    appendBlock('上一条翻译还在进行，请稍等。', 'warn');
    return;
  }
  if (!text.trim()) {
    appendBlock('请输入要翻译的文本，或输入 /help 查看用法。', 'warn');
    return;
  }

  setBusy(true);
  const loading = appendLine('loading', '正在请求 NVIDIA NIM…');
  try {
    const data = await requestTranslation(text, options.target || state.target, options.tone || state.tone);
    loading.remove();
    appendBlock(data.translation, 'translation');
    const latency = typeof data.latencyMs === 'number' ? ` · ${Math.round(data.latencyMs)}ms` : '';
    appendBlock(
      `— ${data.model || 'NVIDIA NIM'}${latency} · ${languageLabel(options.target || state.target)} · ${toneLabel(options.tone || state.tone)}`,
      'meta',
    );
    if (data.truncated) appendBlock('译文达到长度上限，建议分段翻译。', 'warn');

    state.model = typeof data.model === 'string' ? data.model : state.model;
    state.turns += 1;
    state.last = {
      source: text,
      translation: data.translation,
      target: options.target || state.target,
      tone: options.tone || state.tone,
    };
    updateSettings();
  } catch (error) {
    loading.remove();
    const message = error instanceof Error ? error.message : '翻译失败，请稍后再试。';
    appendBlock(message, 'error');
    appendBlock('可输入 /status 检查会话状态，或稍后再试。', 'meta');
  } finally {
    setBusy(false);
    input.focus();
  }
}

async function retranslateLast() {
  if (!state.last) {
    appendBlock('当前会话还没有可重译的原文。', 'warn');
    return;
  }
  appendBlock(`正在按当前设置重译上一段（${languageLabel(state.target)} · ${toneLabel(state.tone)}）…`, 'system');
  await translate(state.last.source);
}

async function handleCommand(raw) {
  const inputText = raw.trim();
  if (!inputText) return;

  if (inputText.startsWith('/') && ['/clear', '/exit'].includes(inputText.split(/\s+/)[0])) {
    // Slash commands that manage the session are not echoed as translation input.
  } else {
    appendBlock(inputText, 'user');
  }

  const intent = parseIntent(inputText);

  switch (intent.kind) {
    case 'empty':
      return;

    case 'slash':
      switch (intent.command) {
        case '/help':
          appendBlock(helpText(), 'system');
          return;
        case '/status':
          appendBlock(statusText(), 'system');
          return;
        case '/clear':
          log.replaceChildren();
          state.last = null;
          state.turns = 0;
          appendBlock('已清空当前会话上下文（目标语言与文体保留）。', 'system');
          updateSettings();
          return;
        case '/model':
          appendBlock(
            `当前模型：${state.model}\n网页演示由服务端选择 NVIDIA NIM 模型；CLI 版支持 /model 搜索、探测与切换。`,
            'system',
          );
          return;
        case '/exit':
          state.ended = true;
          input.disabled = true;
          sendButton.disabled = true;
          appendBlock('会话已结束。刷新页面可重新开始。', 'system');
          return;
        default:
          appendBlock(`未知命令 ${intent.command}，输入 /help 查看可用命令。`, 'warn');
          return;
      }

    case 'set-target': {
      state.target = intent.target;
      if (intent.persist) {
        try {
          localStorage.setItem(STORAGE_KEY, intent.target);
        } catch {
          // Storage unavailable: keep the session target only.
        }
        appendBlock(`已将默认目标语言设为${languageLabel(intent.target)}（此浏览器后续会话生效）。`, 'system');
        updateSettings();
        return;
      }
      appendBlock(`本次会话目标语言：${languageLabel(intent.target)}`, 'system');
      updateSettings();
      await retranslateLast();
      return;
    }

    case 'set-tone': {
      state.tone = intent.tone;
      appendBlock(`文体已调整为${intent.label}。`, 'system');
      updateSettings();
      await retranslateLast();
      return;
    }

    case 'retranslate': {
      if (intent.target) {
        state.target = intent.target;
        updateSettings();
        appendBlock(`本次会话目标语言：${languageLabel(intent.target)}`, 'system');
      }
      await retranslateLast();
      return;
    }

    case 'translate':
      await translate(intent.text, { target: intent.target || state.target });
      return;

    default:
      return;
  }
}

function submit() {
  if (state.ended) {
    appendBlock('会话已结束。刷新页面可重新开始。', 'warn');
    return;
  }
  const raw = input.value;
  if (!raw.trim()) return;
  if (!state.busy) {
    history.push(raw);
    historyIndex = history.length;
  }
  input.value = '';
  autoGrow();
  handleCommand(raw);
}

function autoGrow() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  submit();
});

input.addEventListener('input', autoGrow);

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit();
    return;
  }
  if (event.key === 'ArrowUp' && !input.value.includes('\n') && history.length > 0) {
    event.preventDefault();
    historyIndex = Math.max(0, historyIndex - 1);
    input.value = history[historyIndex] || '';
    autoGrow();
    input.setSelectionRange(input.value.length, input.value.length);
    return;
  }
  if (event.key === 'ArrowDown' && !input.value.includes('\n') && history.length > 0) {
    event.preventDefault();
    historyIndex = Math.min(history.length, historyIndex + 1);
    input.value = history[historyIndex] || '';
    autoGrow();
    input.setSelectionRange(input.value.length, input.value.length);
  }
});

quickActions.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-run]');
  if (!button) return;
  const command = button.getAttribute('data-run') || '';
  if (state.busy || state.ended) return;
  input.value = command;
  autoGrow();
  input.focus();
  submit();
});

async function checkHealth() {
  try {
    const response = await fetch('/functions/v1/app/api/health', { headers: { accept: 'application/json' } });
    if (!response.ok) return;
    const data = await response.json();
    if (data && data.ok === true) appendBlock('服务在线。', 'meta');
    else appendBlock('演示服务未就绪。', 'warn');
  } catch {
    appendBlock('无法连接演示服务，请检查网络。', 'warn');
  }
}

boot();
updateSettings();
autoGrow();
input.focus();
checkHealth();
