const LANGUAGES = {
  auto: '中⇄英自动互译',
  zh: '中文',
  en: '英文',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
};

const SHORT_LABELS = {
  auto: '中⇄英',
  zh: '中',
  en: '英',
  ja: '日',
  ko: '韩',
  fr: '法',
  de: '德',
  es: '西',
};

const LANGUAGE_ALIASES = {
  自动: 'auto',
  自动互译: 'auto',
  中英互译: 'auto',
  英汉互译: 'auto',
  auto: 'auto',
  中文: 'zh',
  汉语: 'zh',
  汉: 'zh',
  中: 'zh',
  简体中文: 'zh',
  英文: 'en',
  英语: 'en',
  英: 'en',
  日语: 'ja',
  日文: 'ja',
  日: 'ja',
  韩语: 'ko',
  韩文: 'ko',
  韩: 'ko',
  法语: 'fr',
  法: 'fr',
  德语: 'de',
  德: 'de',
  西班牙语: 'es',
  西: 'es',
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
const promptEl = document.querySelector('.prompt');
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
  recentTurns: [],
  last: null,
  busy: false,
  ended: false,
};

const history = [];
let historyIndex = 0;

function readStoredTarget() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && LANGUAGES[stored] ? stored : 'auto';
  } catch {
    return 'auto';
  }
}

function languageLabel(code) {
  return LANGUAGES[code] || code;
}

function toneLabel(code) {
  return TONES[code] || code;
}

function directionBadge() {
  if (state.target === 'auto') return '[中⇄英] >';
  return `[→${SHORT_LABELS[state.target] || state.target}] >`;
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

function appendTranslationBlock(text) {
  const wrapper = document.createElement('div');
  wrapper.className = 'line line-translation';

  const body = document.createElement('div');
  body.className = 'translation-text';
  body.textContent = text;

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'copy-btn';
  copyBtn.textContent = '复制';
  copyBtn.setAttribute('aria-label', '复制译文');
  copyBtn.addEventListener('click', async () => {
    const ok = await copyToClipboard(text);
    copyBtn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => {
      copyBtn.textContent = '复制';
    }, 1500);
  });

  wrapper.append(body, copyBtn);
  log.append(wrapper);
  log.scrollTop = log.scrollHeight;
  return wrapper;
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function updateSettings() {
  settingsTarget.textContent = languageLabel(state.target);
  settingsTone.textContent = toneLabel(state.tone);
  settingsModel.textContent = state.model;
  settingsTurns.textContent = String(state.turns);
  if (promptEl) promptEl.textContent = directionBadge();
}

function setBusy(busy) {
  state.busy = busy;
  sendButton.disabled = busy;
  sendButton.textContent = busy ? '…' : '发送';
}

function boot() {
  log.replaceChildren();
  appendBlock('fy · AI 翻译（在线演示）', 'banner');
  appendBlock(`模型：NVIDIA NIM · 当前方向：${languageLabel(state.target)}`, 'system');
  appendBlock('黄金规则：不带 / 直接翻译（绝不与正文冲突），加 / 下指令（如 /汉译英、/翻译成日语、/再正式一点、/copy、/help）。', 'meta');
  appendBlock('', 'meta');
  updateSettings();
}

function helpText() {
  return [
    '使用原则：不带 / 的所有输入一律直接翻译；以 / 开头表示给程序下指令。',
    '默认开启「中⇄英」自动互译（中文自动译英文，英文自动译中文）。',
    '',
    '方向与文体指令（均以 / 开头）：',
    '  /汉译英 /英译汉 /翻译成日语  切换目标语言',
    '  /中英互译 /自动             切回中⇄英自动互译',
    '  /再正式一点 /口语化          调整文体并重译上一段',
    '  /直译 /意译                 调整直译程度并重译上一段',
    '  /重译 /润色                 按当前设置重译上一段',
    '  /copy                      复制最新一条译文到剪贴板',
    '  /status                    查看模型、语言、文体与会话轮数',
    '  /clear                     清空当前会话上下文',
    '  /model                     查看当前模型',
    '  /help                      显示本帮助',
    '  /exit                      结束会话',
  ].join('\n');
}

function statusText() {
  return [
    `模型：${state.model}`,
    `翻译方向：${languageLabel(state.target)}`,
    `文体：${toneLabel(state.tone)}`,
    `会话上下文：${state.turns} 轮（自动携带最近 2 轮参考保持术语一致）`,
    'API Key：由 Qoder Sites 服务端 Secret 管理',
  ].join('\n');
}

function resolveLanguage(token) {
  const value = token.trim();
  if (LANGUAGES[value]) return value;
  return LANGUAGE_ALIASES[value.toLowerCase()] || LANGUAGE_ALIASES[value] || null;
}

function languageAlternation() {
  const tokens = [...Object.keys(LANGUAGES), ...Object.keys(LANGUAGE_ALIASES)].sort(
    (a, b) => b.length - a.length,
  );
  return tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}

const LANG_PATTERN = languageAlternation();

function parseSlashBody(body) {
  const text = body.trim();
  if (!text) return { kind: 'unknown', command: '/' };

  const [cmd, ...rest] = text.split(/\s+/);
  const lower = cmd.toLowerCase();
  if (['help', 'status', 'clear', 'model', 'exit', 'quit', 'copy', 'cp'].includes(lower)) {
    return { kind: 'slash', command: `/${lower}`, args: rest };
  }
  if (lower === 'to' || lower === 'lang') {
    const arg = rest.join(' ').trim();
    const target = resolveLanguage(arg);
    if (target) return { kind: 'set-target', target, persist: false };
    return { kind: 'unknown', command: `/${text}` };
  }

  const direct = resolveLanguage(text);
  if (direct) return { kind: 'set-target', target: direct, persist: false };

  const inline = new RegExp(
    `^(?:请|帮我|麻烦)?(?:把|将)?(?:这段|下面|以下)?(?:话|文本|内容)?(?:翻译成|译成|翻成|翻译为|译为|用|改成|换成)\\s*(${LANG_PATTERN})\\s*[:：]\\s*([\\s\\S]+)$`,
    'i',
  ).exec(text);
  if (inline?.[1] && inline[2]) {
    const language = resolveLanguage(inline[1]);
    if (language) return { kind: 'translate', text: inline[2].trim(), target: language };
  }

  const pair = new RegExp(
    `^(?:从|把|将)?\\s*(${LANG_PATTERN})\\s*(?:翻译成|译成|翻成|翻译为|译为|译|翻|->|→|-)\\s*(${LANG_PATTERN})\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (pair?.[1] && pair[2]) {
    const target = resolveLanguage(pair[2]);
    if (target && target !== 'auto') return { kind: 'set-target', target, persist: false };
  }

  const persist = /^(?:以后|今后|之后|下次|默认|以后都|以后都默认)\s*(?:都)?\s*(?:默认)?\s*(?:翻译成|译成|改成|换成|用)\s*(.+?)\s*[。.!！]?$/i.exec(
    text,
  );
  if (persist?.[1]) {
    const target = resolveLanguage(persist[1]);
    if (target) return { kind: 'set-target', target, persist: true };
  }

  const retranslateLang = new RegExp(
    `^(?:重新(?:翻译|译|翻)|重译)(?:成|为|到)?\\s*(${LANG_PATTERN})\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (retranslateLang?.[1]) {
    const target = resolveLanguage(retranslateLang[1]);
    if (target) return { kind: 'retranslate', target };
  }

  if (/^(?:重新翻译|重译|再翻译一遍|再译一次|润色一下|润色|换个说法|换一种说法)/.test(text)) {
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
    `^(?:请|帮我|麻烦)?(?:把|将)?(?:它|这段|这句话|文本|内容)?\\s*(?:翻译成|译成|翻成|翻译为|译为|改成|换成|切到|切换成|用)\\s*(${LANG_PATTERN})(?:版本|版|的)?\\s*[。.!！]?$`,
    'i',
  ).exec(text);
  if (sessionTarget?.[1]) {
    const target = resolveLanguage(sessionTarget[1]);
    if (target) return { kind: 'set-target', target, persist: false };
  }

  return { kind: 'unknown', command: `/${cmd}` };
}

function parseIntent(raw) {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('/')) {
    return parseSlashBody(text.slice(1));
  }
  // Golden rule aligned with fy-cli: non-slash input is ALWAYS translated verbatim.
  return { kind: 'translate', text };
}

async function requestTranslation(text, targetLanguage, tone, recentTurns) {
  const response = await fetch('/functions/v1/app/api/translate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      targetLanguage,
      tone,
      recentTurns,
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

  const target = options.target || state.target;
  const tone = options.tone || state.tone;
  const recent = options.isRetranslate ? [] : state.recentTurns.slice(-2);

  setBusy(true);
  const loading = appendLine('loading', '正在请求 NVIDIA NIM…');
  try {
    const data = await requestTranslation(text, target, tone, recent);
    loading.remove();
    appendTranslationBlock(data.translation);
    const resolvedTarget = data.targetLanguage || target;
    const latency = typeof data.latencyMs === 'number' ? ` · ${Math.round(data.latencyMs)}ms` : '';
    appendBlock(
      `— ${data.model || 'NVIDIA NIM'}${latency} · ${languageLabel(resolvedTarget)} · ${toneLabel(tone)}`,
      'meta',
    );
    if (data.truncated) appendBlock('译文达到长度上限，建议分段翻译。', 'warn');

    state.model = typeof data.model === 'string' ? data.model : state.model;
    state.turns += 1;
    state.last = {
      source: text,
      translation: data.translation,
      target: resolvedTarget,
      tone,
    };
    state.recentTurns = [...state.recentTurns, { source: text, translation: data.translation }].slice(-6);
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
  await translate(state.last.source, { isRetranslate: true });
}

async function handleCommand(raw) {
  const inputText = raw.trim();
  if (!inputText) return;

  if (inputText.startsWith('/') && ['/clear', '/exit', '/quit'].includes(inputText.split(/\s+/)[0].toLowerCase())) {
    // Session management commands are not echoed.
  } else {
    appendBlock(inputText, 'user');
  }

  const intent = parseIntent(inputText);

  switch (intent.kind) {
    case 'empty':
      return;

    case 'unknown':
      appendBlock(`未知命令 ${intent.command}，输入 /help 查看可用命令。`, 'warn');
      return;

    case 'slash':
      switch (intent.command) {
        case '/help':
          appendBlock(helpText(), 'system');
          return;
        case '/status':
          appendBlock(statusText(), 'system');
          return;
        case '/copy':
        case '/cp': {
          if (!state.last) {
            appendBlock('当前会话还没有可复制的译文。', 'warn');
            return;
          }
          const ok = await copyToClipboard(state.last.translation);
          appendBlock(ok ? `已复制最新译文到剪贴板（${state.last.translation.length} 字）。` : '复制失败，请手动选中复制。', ok ? 'system' : 'warn');
          return;
        }
        case '/clear':
          log.replaceChildren();
          state.last = null;
          state.recentTurns = [];
          state.turns = 0;
          appendBlock('已清空当前会话上下文（方向与文体保留）。', 'system');
          updateSettings();
          return;
        case '/model':
          appendBlock(
            `当前模型：${state.model}\n网页演示由服务端选择 NVIDIA NIM 模型；CLI 版支持多供应商切换与 /model 实时探测切换。`,
            'system',
          );
          return;
        case '/exit':
        case '/quit':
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
          // Ignore storage error
        }
        appendBlock(`已将默认方向设为${languageLabel(intent.target)}（此浏览器后续会话生效）。`, 'system');
        updateSettings();
        return;
      }
      appendBlock(`已切换翻译方向：${languageLabel(intent.target)}`, 'system');
      updateSettings();
      if (state.last) appendBlock('直接输入新文本即可翻译；如需按新方向重译上一段，请输入 /重译。', 'meta');
      return;
    }

    case 'set-tone': {
      state.tone = intent.tone;
      appendBlock(`文体已调整为${intent.label}。`, 'system');
      updateSettings();
      if (state.last) await retranslateLast();
      return;
    }

    case 'retranslate': {
      if (intent.target) {
        state.target = intent.target;
        updateSettings();
        appendBlock(`已切换翻译方向：${languageLabel(intent.target)}`, 'system');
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
