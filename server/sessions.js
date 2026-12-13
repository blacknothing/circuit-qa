/**
 * 会话管理（对应报告 4.2 的"对话上下文维护"）。
 *
 * 课程设计场景下不引入数据库：进程内 Map + TTL 足够，
 * 重启即清空，反而避免了学生在公用电脑上留下对话记录。
 */
import { randomUUID } from 'node:crypto';
import { config } from './config.js';

const sessions = new Map();
const MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 小时无活动即回收

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function isValidSessionId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

export function createSessionId() {
  return randomUUID().replace(/-/g, '');
}

function now() {
  return Date.now();
}

/** 取会话；不存在或已过期则新建 */
export function ensureSession(id) {
  const sessionId = isValidSessionId(id) ? id : createSessionId();
  const existing = sessions.get(sessionId);

  if (existing && now() - existing.updatedAt < MAX_AGE_MS) {
    return existing;
  }

  const fresh = { id: sessionId, messages: [], createdAt: now(), updatedAt: now() };
  sessions.set(sessionId, fresh);
  return fresh;
}

/** 已保存的历史消息（不含本轮提问） */
export function historyOf(session) {
  return session.messages.slice();
}

/** 一轮问答结束后写入，并按轮数裁剪，避免 prompt 无限增长 */
export function appendTurn(session, question, answer) {
  session.messages.push({ role: 'user', content: question });
  session.messages.push({ role: 'assistant', content: answer });

  const maxMessages = Math.max(1, config.historyTurns) * 2;
  if (session.messages.length > maxMessages) {
    session.messages = session.messages.slice(-maxMessages);
  }
  session.updatedAt = now();
  return session;
}

export function resetSession(id) {
  if (isValidSessionId(id)) sessions.delete(id);
}

export function sessionCount() {
  return sessions.size;
}

// 定期清理过期会话，避免长期运行时内存缓慢增长
const sweeper = setInterval(() => {
  const deadline = now() - MAX_AGE_MS;
  for (const [id, session] of sessions) {
    if (session.updatedAt < deadline) sessions.delete(id);
  }
}, 10 * 60 * 1000);
sweeper.unref?.();
