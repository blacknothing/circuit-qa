/**
 * 运行配置。
 * 设计意图（对应报告 4.1）：把"模型细节"收敛到这一处，业务代码只认 config，
 * 换模型/换供应商时只改环境变量，不改代码。
 */
import { env } from './env.js';

function toInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toFloat(value, fallback) {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : fallback;
}

const apiKey = (env.LLM_API_KEY || '').trim();
const declaredMode = (env.LLM_MODE || '').trim().toLowerCase();

export const config = {
  port: toInt(env.PORT, 3000),
  host: (env.HOST || '127.0.0.1').trim(),

  // 没有显式声明时按"有没有 Key"自动选择，保证零配置也能跑起来
  mode: declaredMode === 'api' || declaredMode === 'mock' ? declaredMode : apiKey ? 'api' : 'mock',

  baseUrl: (env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
  model: (env.LLM_MODEL || 'deepseek-chat').trim(),
  apiKey,

  temperature: toFloat(env.LLM_TEMPERATURE, 0.3),
  maxTokens: toInt(env.LLM_MAX_TOKENS, 1200),
  timeoutMs: toInt(env.LLM_TIMEOUT_MS, 60000),

  // 多轮对话保留的最大轮数（一问一答算 1 轮）
  historyTurns: toInt(env.HISTORY_TURNS, 6),
};

/** 供前端展示的运行状态，绝不包含 Key 本身 */
export function publicConfig() {
  return {
    mode: config.mode,
    model: config.mode === 'mock' ? '内置规则（离线演示）' : config.model,
  };
}
