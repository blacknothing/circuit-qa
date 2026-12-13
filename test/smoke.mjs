/**
 * 端到端冒烟测试（只用 fetch，不需要测试框架）。
 *
 * 用法：
 *   1) 先启动服务：npm start
 *   2) 另开一个终端：node test/smoke.mjs
 *
 * 可通过 BASE_URL 指定地址，例如 BASE_URL=http://127.0.0.1:3100 node test/smoke.mjs
 */

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? `  -> ${detail}` : ''}`);
  }
}

async function readSse(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const events = [];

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
          events.push(JSON.parse(payload));
        } catch {
          /* 忽略非 JSON 行 */
        }
      }
    }
  }
  return events;
}

async function main() {
  console.log(`目标服务：${BASE}\n`);

  console.log('[1] 静态页面与基础接口');
  const home = await fetch(`${BASE}/`);
  const html = await home.text();
  check('GET / 返回 200', home.status === 200, `status=${home.status}`);
  check('页面包含输入框', html.includes('id="input"'));
  check('Content-Type 为 HTML', (home.headers.get('content-type') || '').includes('text/html'));

  const health = await fetch(`${BASE}/api/health`);
  const healthBody = await health.json();
  check('GET /api/health 正常', health.ok && healthBody.ok === true);
  check('健康检查带 mode 字段', typeof healthBody.mode === 'string', JSON.stringify(healthBody));

  const config = await (await fetch(`${BASE}/api/config`)).json();
  check('GET /api/config 只暴露模式与模型名', !('apiKey' in config) && !!config.mode);

  const samples = await (await fetch(`${BASE}/api/samples`)).json();
  check('示例问题不少于 6 条', Array.isArray(samples) && samples.length >= 6, `count=${samples.length}`);

  console.log('\n[2] 流式问答（首轮）');
  const question = '我的六位数码管只有最后两位亮，而且显示的都是 8，位选接在 74HC138 上。';
  const chat = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: question }),
  });
  check('POST /api/chat 返回 200', chat.status === 200, `status=${chat.status}`);
  check('响应为 SSE', (chat.headers.get('content-type') || '').includes('text/event-stream'));

  const events = await readSse(chat);
  const start = events.find((e) => e.type === 'start');
  const deltas = events.filter((e) => e.type === 'delta');
  const done = events.find((e) => e.type === 'done');
  const errorEvent = events.find((e) => e.type === 'error');

  check('收到 start 事件并下发 sessionId', !!start?.sessionId, JSON.stringify(start));
  check('收到多段 delta（流式生效）', deltas.length >= 5, `deltas=${deltas.length}`);
  check('收到 done 事件', !!done, errorEvent ? errorEvent.message : '无 done');
  check('没有 error 事件', !errorEvent, errorEvent?.message);

  const text = deltas.map((d) => d.text).join('');
  check('回答非空', text.length > 200, `len=${text.length}`);
  check('delta 拼接与 done 全文一致', done?.text === text);

  console.log('\n[3] 回答结构与领域相关性');
  for (const heading of ['现象复述', '根因清单', '修正方案', '验证方法', '待核实']) {
    check(`含"${heading}"小节`, text.includes(`## ${heading}`));
  }
  check('给出可编译代码块', text.includes('```c'));
  check('命中领域关键词（数码管/段码/138）', /数码管|段码|138/.test(text));

  console.log('\n[4] 异常与边界');
  const empty = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '   ' }),
  });
  check('空提问返回 400', empty.status === 400, `status=${empty.status}`);

  const badJson = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{oops',
  });
  check('非法 JSON 返回 400', badJson.status === 400, `status=${badJson.status}`);

  const missing = await fetch(`${BASE}/api/chat`);
  check('GET /api/chat 返回 405', missing.status === 405, `status=${missing.status}`);

  const traversal = await fetch(`${BASE}/../server/config.js`);
  check('目录穿越被拦截', traversal.status === 404 || traversal.status === 403, `status=${traversal.status}`);

  console.log('\n[5] 多轮上下文（同一 sessionId）');
  const second = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: start?.sessionId, message: '那么 138 的 A、B、C 分别接哪三个引脚？' }),
  });
  const secondEvents = await readSse(second);
  const secondDone = secondEvents.find((e) => e.type === 'done');
  check('第二轮返回答案', !!secondDone && secondDone.text.length > 100);
  check('第二轮沿用同一会话', secondEvents.find((e) => e.type === 'start')?.sessionId === start?.sessionId);

  const reset = await fetch(`${BASE}/api/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: start?.sessionId }),
  });
  check('POST /api/reset 正常', reset.ok);

  console.log(`\n结果：${passed} 通过，${failed} 失败`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('\n测试中断：', error.message);
  console.error('请确认服务已启动（npm start），或检查 BASE_URL 是否正确。');
  process.exit(1);
});
