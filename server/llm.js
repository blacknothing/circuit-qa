/**
 * 模型适配层（对应报告 4.1 的"可替换适配层"）。
 *
 * 对外只暴露一个统一接口：
 *   provider.stream(messages, { onDelta, signal }) -> Promise<{ text, usage }>
 * 上层（index.js）不知道、也不需要知道背后是 DeepSeek、OpenAI 还是内置规则。
 */
import { config } from './config.js';
import { mockAnswer } from './mock.js';

export class LLMError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 把长文本切成适合"边生成边显示"的小块 */
function toChunks(text, size = 14) {
  const chunks = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function createMockProvider() {
  return {
    name: 'mock',
    async stream(messages, { onDelta, signal } = {}) {
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const text = mockAnswer(lastUser?.content ?? '');

      for (const chunk of toChunks(text)) {
        if (signal?.aborted) break;
        onDelta?.(chunk);
        await sleep(12);
      }
      return { text, usage: null };
    },
  };
}

function createApiProvider(cfg) {
  const endpoint = `${cfg.baseUrl}/chat/completions`;

  return {
    name: cfg.model,
    async stream(messages, { onDelta, signal } = {}) {
      const timeout = AbortSignal.timeout(cfg.timeoutMs);
      const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

      let response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            messages,
            temperature: cfg.temperature,
            max_tokens: cfg.maxTokens,
            stream: true,
          }),
          signal: composed,
        });
      } catch (error) {
        if (timeout.aborted) throw new LLMError('模型响应超时，请稍后重试', 504);
        throw new LLMError(`无法连接模型服务：${error.message}`, 502);
      }

      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 300);
        const hint =
          response.status === 401
            ? 'API Key 无效或已过期'
            : response.status === 402
              ? '账户余额不足'
              : response.status === 429
                ? '请求过于频繁，已触发限流'
                : '模型服务返回错误';
        throw new LLMError(`${hint}（HTTP ${response.status}）${detail ? `：${detail}` : ''}`, 502);
      }

      if (!response.body) throw new LLMError('模型服务未返回数据流', 502);

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let text = '';
      let usage = null;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split('\n\n');
          buffer = events.pop() ?? '';

          for (const event of events) {
            for (const line of event.split('\n')) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) continue;

              const payload = trimmed.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;

              let parsed;
              try {
                parsed = JSON.parse(payload);
              } catch {
                continue; // 心跳/注释等非 JSON 数据直接跳过
              }

              if (parsed.usage) usage = parsed.usage;

              const delta = parsed.choices?.[0]?.delta?.content ?? '';
              if (delta) {
                text += delta;
                onDelta?.(delta);
              }
            }
          }
        }
      } catch (error) {
        if (composed.aborted) throw new LLMError('生成被中断或超时', 504);
        throw new LLMError(`读取模型输出失败：${error.message}`, 502);
      } finally {
        reader.releaseLock?.();
      }

      if (!text.trim()) throw new LLMError('模型返回了空内容，请重试', 502);
      return { text, usage };
    },
  };
}

/** 工厂：根据配置选择适配器 */
export function createProvider(cfg = config) {
  if (cfg.mode === 'mock') return createMockProvider();
  if (!cfg.apiKey) throw new LLMError('运行在 api 模式但未配置 LLM_API_KEY', 500);
  return createApiProvider(cfg);
}
