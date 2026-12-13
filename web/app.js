/**
 * 前端单页逻辑：SSE 流式对话 + 轻量 Markdown 渲染。
 * 不引入任何框架与构建步骤——课程设计要的是"能跑、能讲清楚"，
 * 而不是一堆需要 npm install 才能打开的依赖。
 */

const logEl = document.getElementById('log');
const inputEl = document.getElementById('input');
const formEl = document.getElementById('composer');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const clearBtn = document.getElementById('clearBtn');
const samplesEl = document.getElementById('samples');
const modeDot = document.getElementById('modeDot');
const modeText = document.getElementById('modeText');

let sessionId = null;
let controller = null;
let busy = false;

/* ---------- Markdown 轻量渲染 ---------- */

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);

function renderInline(raw) {
  return escapeHtml(raw)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function renderCodeBlock(lang, body) {
  const label = lang ? lang.toUpperCase() : 'CODE';
  return (
    '<div class="code-block">' +
    `<div class="code-head"><span>${escapeHtml(label)}</span>` +
    '<button type="button" data-copy="1">复制</button></div>' +
    `<pre><code>${escapeHtml(body)}</code></pre>` +
    '</div>'
  );
}

/** 支持：代码围栏、## 标题、有序/无序列表、行内代码、加粗 */
function renderMarkdown(text) {
  const lines = String(text).split('\n');
  const out = [];
  let code = null;
  let list = null;

  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };

  for (const line of lines) {
    const fence = /^```(\w*)\s*$/.exec(line);

    if (fence) {
      if (code) {
        out.push(renderCodeBlock(code.lang, code.body.join('\n')));
        code = null;
      } else {
        closeList();
        code = { lang: fence[1], body: [] };
      }
      continue;
    }

    if (code) {
      code.body.push(line);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      closeList();
      out.push(`<h2>${renderInline(heading[1])}</h2>`);
      continue;
    }

    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push(`<li>${renderInline(bullet[1])}</li>`);
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered) {
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push(`<li>${renderInline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    out.push(`<p>${renderInline(line)}</p>`);
  }

  if (code) out.push(renderCodeBlock(code.lang, code.body.join('\n')));
  closeList();
  return out.join('');
}

/* ---------- 消息气泡 ---------- */

function scrollToBottom() {
  logEl.scrollTop = logEl.scrollHeight;
}

function addUserMessage(text) {
  const node = document.createElement('article');
  node.className = 'msg user';
  node.innerHTML = '<div class="avatar">我</div><div class="bubble"></div>';
  node.querySelector('.bubble').textContent = text;
  logEl.appendChild(node);
  scrollToBottom();
}

function addAssistantMessage() {
  const node = document.createElement('article');
  node.className = 'msg assistant';
  node.innerHTML = '<div class="avatar">AI</div><div class="bubble typing"></div>';
  logEl.appendChild(node);
  scrollToBottom();
  return node.querySelector('.bubble');
}

/* ---------- SSE ---------- */

async function readStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      for (const line of block.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          onEvent(JSON.parse(payload));
        } catch {
          /* 忽略无法解析的心跳行 */
        }
      }
    }
  }
}

function setBusy(next) {
  busy = next;
  sendBtn.disabled = next;
  stopBtn.classList.toggle('hidden', !next);
}

async function ask(question) {
  if (busy || !question.trim()) return;

  setBusy(true);
  addUserMessage(question);

  const bubble = addAssistantMessage();
  let raw = '';
  let frame = 0;

  const paint = () => {
    frame = 0;
    bubble.innerHTML = renderMarkdown(raw);
    scrollToBottom();
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };

  controller = new AbortController();

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: question }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || `服务返回 ${response.status}`);
    }

    await readStream(response, (event) => {
      if (event.type === 'start' && event.sessionId) {
        sessionId = event.sessionId;
        return;
      }
      if (event.type === 'delta') {
        raw += event.text;
        schedule();
        return;
      }
      if (event.type === 'error') {
        raw += (raw ? '\n\n' : '') + '**生成中断**：' + event.message;
        schedule();
      }
    });

    if (frame) cancelAnimationFrame(frame);
    paint();
  } catch (error) {
    if (frame) cancelAnimationFrame(frame);
    if (error.name === 'AbortError') {
      bubble.innerHTML = raw ? renderMarkdown(raw) : '<p class="muted">已停止生成。</p>';
    } else {
      bubble.innerHTML =
        (raw ? renderMarkdown(raw) : '') +
        `<p class="error">请求失败：${escapeHtml(error.message)}</p>`;
    }
  } finally {
    bubble.classList.remove('typing');
    controller = null;
    setBusy(false);
    inputEl.focus();
    scrollToBottom();
  }
}

/* ---------- 事件绑定 ---------- */

formEl.addEventListener('submit', (event) => {
  event.preventDefault();
  const question = inputEl.value.trim();
  if (!question) return;
  inputEl.value = '';
  inputEl.style.height = 'auto';
  ask(question);
});

inputEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    formEl.requestSubmit();
  }
});

inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto';
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 180)}px`;
});

stopBtn.addEventListener('click', () => controller?.abort());

clearBtn.addEventListener('click', async () => {
  if (sessionId) {
    await fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }).catch(() => {});
  }
  sessionId = null;
  logEl.querySelectorAll('.msg.user, .msg.assistant:not(:first-child)').forEach((node) => node.remove());
  inputEl.focus();
});

// 代码块复制（事件委托，避免每帧重渲染后重复绑定）
logEl.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-copy]');
  if (!button) return;

  const code = button.closest('.code-block')?.querySelector('code')?.textContent ?? '';
  try {
    await navigator.clipboard.writeText(code);
    button.textContent = '已复制';
  } catch {
    button.textContent = '复制失败';
  }
  setTimeout(() => {
    button.textContent = '复制';
  }, 1500);
});

/* ---------- 初始化 ---------- */

async function bootstrap() {
  try {
    const response = await fetch('/api/config');
    const cfg = await response.json();

    if (cfg.mode === 'mock') {
      modeDot.className = 'dot warn';
      modeText.textContent = '离线演示模式 · 内置规则回答';
    } else {
      modeDot.className = 'dot ok';
      modeText.textContent = `已连接 ${cfg.model}`;
    }
  } catch {
    modeDot.className = 'dot err';
    modeText.textContent = '后端未连接';
  }

  try {
    const samples = await (await fetch('/api/samples')).json();
    samplesEl.innerHTML = '';
    for (const sample of samples) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'sample';
      button.textContent = sample.label;
      button.title = sample.question;
      button.addEventListener('click', () => {
        inputEl.value = sample.question;
        formEl.requestSubmit();
      });
      samplesEl.appendChild(button);
    }
  } catch {
    samplesEl.innerHTML = '<p class="muted">示例问题加载失败</p>';
  }
}

bootstrap();
inputEl.focus();
