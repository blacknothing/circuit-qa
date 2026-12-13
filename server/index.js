/**
 * 服务入口：静态页面 + REST 接口 + SSE 流式输出。
 *
 * 路由：
 *   GET  /                前端单页
 *   GET  /api/health      健康检查
 *   GET  /api/config      运行模式（前端据此显示"离线演示"横幅）
 *   GET  /api/samples     示例问题清单
 *   POST /api/chat        提问，SSE 流式返回
 *   POST /api/reset       清空指定会话
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

import { config, publicConfig } from './config.js';
import { projectRoot } from './env.js';
import { SAMPLE_QUESTIONS } from './knowledge.js';
import { createProvider, LLMError } from './llm.js';
import { buildMessages } from './prompt.js';
import {
  appendTurn,
  ensureSession,
  historyOf,
  resetSession,
  sessionCount,
} from './sessions.js';

const WEB_ROOT = resolve(projectRoot, 'web');
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_QUESTION_CHARS = 4000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// 适配器在启动时构建一次；配置了 api 却没有 Key 时，明确告警并回退到离线演示，
// 避免学生忘记填 .env 就直接白屏崩溃。
let provider;
try {
  provider = createProvider(config);
} catch (error) {
  console.warn(`[warn] ${error.message}，已回退到离线演示模式（mock）`);
  config.mode = 'mock';
  provider = createProvider(config);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new LLMError('请求体过大', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(new LLMError('请求体不是合法 JSON', 400));
      }
    });

    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const target = normalize(join(WEB_ROOT, relative));

  // 目录穿越防护：解析后的绝对路径必须仍在 web/ 之内
  if (target !== WEB_ROOT && !target.startsWith(WEB_ROOT + sep)) {
    sendJson(res, 403, { error: '非法路径' });
    return;
  }

  let stats;
  try {
    stats = statSync(target);
  } catch {
    sendJson(res, 404, { error: '页面不存在' });
    return;
  }

  if (!stats.isFile()) {
    sendJson(res, 404, { error: '页面不存在' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stats.size,
    'Cache-Control': 'no-store',
  });
  createReadStream(target).pipe(res);
}

async function handleChat(req, res) {
  const payload = await readJsonBody(req);
  const question = typeof payload.message === 'string' ? payload.message.trim() : '';

  if (!question) {
    sendJson(res, 400, { error: '提问内容不能为空' });
    return;
  }
  if (question.length > MAX_QUESTION_CHARS) {
    sendJson(res, 400, { error: `提问过长（上限 ${MAX_QUESTION_CHARS} 字）` });
    return;
  }

  const session = ensureSession(payload.sessionId);
  const messages = buildMessages(historyOf(session), question);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const writeEvent = (data) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // 客户端断开时中止上游请求，避免白烧 token
  const abort = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abort.abort();
  };
  req.on('close', onClose);

  writeEvent({ type: 'start', sessionId: session.id, mode: config.mode });

  try {
    const { text, usage } = await provider.stream(messages, {
      signal: abort.signal,
      onDelta: (delta) => writeEvent({ type: 'delta', text: delta }),
    });

    appendTurn(session, question, text);
    writeEvent({ type: 'done', text, usage });
  } catch (error) {
    const message =
      error instanceof LLMError ? error.message : `生成失败：${error?.message ?? '未知错误'}`;
    writeEvent({ type: 'error', message });
  } finally {
    req.off('close', onClose);
    if (!res.writableEnded) res.end();
  }
}

const server = createServer(async (req, res) => {
  const start = Date.now();
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const { pathname } = url;

  res.on('finish', () => {
    const cost = Date.now() - start;
    if (pathname.startsWith('/api/')) {
      console.log(`[api] ${req.method} ${pathname} ${res.statusCode} ${cost}ms`);
    }
  });

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      const { mode, model } = publicConfig();
      sendJson(res, 200, { ok: true, mode, model, sessions: sessionCount(), uptime: process.uptime() });
      return;
    }

    if (pathname === '/api/config' && req.method === 'GET') {
      sendJson(res, 200, publicConfig());
      return;
    }

    if (pathname === '/api/samples' && req.method === 'GET') {
      sendJson(res, 200, SAMPLE_QUESTIONS);
      return;
    }

    if (pathname === '/api/chat' && req.method === 'POST') {
      await handleChat(req, res);
      return;
    }

    if (pathname === '/api/reset' && req.method === 'POST') {
      const body = await readJsonBody(req);
      resetSession(body.sessionId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 已知路径 + 错误方法：明确回 405，而不是落到静态资源的 404
    if (pathname.startsWith('/api/')) {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    serveStatic(req, res, pathname);
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = error instanceof LLMError ? error.status : 500;
    sendJson(res, status, { error: error?.message ?? '服务器内部错误' });
  }
});

server.listen(config.port, config.host, () => {
  const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
  console.log('智能电路学习答疑系统已启动');
  console.log(`  地址：http://${shown}:${config.port}`);
  console.log(`  模式：${config.mode === 'mock' ? 'mock（离线演示，未调用真实模型）' : `api（${config.model}）`}`);
  if (config.mode === 'api') {
    console.log(`  上游：${config.baseUrl}/chat/completions`);
  } else {
    console.log('  提示：在 .env 中填入 LLM_API_KEY 并把 LLM_MODE 改为 api，即可切换为真实模型。');
  }
});

const shutdown = (signal) => {
  console.log(`\n收到 ${signal}，正在关闭服务…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
