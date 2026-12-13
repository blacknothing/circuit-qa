# 智能电路学习答疑系统

《人工智能导论》课程设计配套源码 —— 报告题目：《基于大模型的智能电路学习答疑系统设计与实现》。

学生用自然语言描述电路/单片机现象（例如"六位数码管只有最后两位亮，显示全是 8"），系统调用大语言模型，
按固定的五节结构返回**现象复述 → 根因清单 → 修正方案 → 验证方法 → 待核实**，并给出可直接编译的 Keil C51 代码。

- 零依赖：只用 Node.js 内置模块，克隆下来 `node server/index.js` 就能跑，不需要 `npm install`。
- 双模式：配置 API Key 即调用真实大模型；不配置则以**离线演示模式**运行（内置规则，便于答辩现场无网演示）。
- 流式输出：SSE 逐字返回，前端边收边渲染。

## 与报告的对应关系

| 报告章节 | 对应实现 |
| --- | --- |
| 4.1 系统总体架构 | 浏览器 → `server/index.js`（REST）→ `server/llm.js`（适配层）→ 模型 API |
| 4.2 模块划分与数据流 | `server/sessions.js` 会话与上下文裁剪、`server/prompt.js` 提示组装、`web/app.js` 展示 |
| 4.3 提示词设计（三段式） | `server/prompt.js` 的 `ROLE` / `DOMAIN_CONTEXT` / `STYLE` + `OUTPUT_FORMAT` |
| 4.4 关键实现片段 | `server/index.js` 的 `handleChat()`、`server/llm.js` 的 SSE 解析 |
| 5.2 提示词三轮迭代 | `PROMPTS.md`（v1/v2/v3 全文与判断依据） |
| 6.1 测试用例设计 | `server/knowledge.js` 的 `SAMPLE_QUESTIONS`、`test/smoke.mjs` |
| 7.1 领域知识覆盖不足 | `server/knowledge.js` 独立成文件，便于改为"命中条目再注入"的检索增强 |
| 7.3 上下文裁剪 | `config.historyTurns` + `sessions.appendTurn()` 的滑动窗口 |

## 快速开始

前置：Node.js ≥ 18（本项目在 Node 24 下开发与验证）。

```bash
# 1. 进入项目
cd circuit-qa

# 2. 直接以离线演示模式启动（无需任何配置）
node server/index.js
# 或 npm start

# 3. 浏览器打开
#    http://127.0.0.1:3000
```

接入真实大模型：

```bash
# 复制配置模板
copy .env.example .env        # Windows
cp .env.example .env          # macOS / Linux

# 编辑 .env，填入自己的 Key
#   LLM_MODE=api
#   LLM_API_KEY=sk-xxxxxxxx
#   LLM_BASE_URL=https://api.deepseek.com/v1
#   LLM_MODEL=deepseek-chat

node server/index.js
```

启动后终端会打印当前模式；页面顶部也会显示"已连接 <模型名>"或"离线演示模式"。

### 配置项

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；改成 `0.0.0.0` 可供局域网访问 |
| `LLM_MODE` | 自动 | `api` 调真实模型；`mock` 离线演示。留空时按是否配置 Key 自动选择 |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | 任意 OpenAI 兼容地址（DeepSeek / 通义 / 智谱 / 硅基流动 / OpenAI） |
| `LLM_MODEL` | `deepseek-chat` | 模型名 |
| `LLM_API_KEY` | 空 | 接口密钥，**不要提交到仓库** |
| `LLM_TEMPERATURE` | `0.3` | 降低随机性，排错类回答需要稳定 |
| `LLM_MAX_TOKENS` | `1200` | 单次回答上限 |
| `HISTORY_TURNS` | `6` | 多轮对话保留的问答轮数 |

## 目录结构

```
circuit-qa/
├── server/
│   ├── index.js       HTTP 服务、路由、SSE 输出
│   ├── config.js      配置汇聚（换模型只改环境变量）
│   ├── env.js         极简 .env 读取（不依赖 dotenv）
│   ├── llm.js         模型适配层（api / mock 两种实现）
│   ├── prompt.js      三段式提示词 + 五节输出约束
│   ├── knowledge.js   领域上下文与示例问题
│   ├── sessions.js    会话、多轮上下文、轮数裁剪
│   └── mock.js        离线演示规则（6 类高频问题）
├── web/
│   ├── index.html     单页界面
│   ├── style.css
│   └── app.js         SSE 读取、Markdown 轻渲染、复制代码
├── test/
│   └── smoke.mjs      端到端冒烟测试（29 项断言）
├── PROMPTS.md         提示词 v1/v2/v3 迭代记录
├── .env.example
└── package.json
```

## 接口

所有接口均为 JSON，`/api/chat` 例外，它返回 SSE。

### `POST /api/chat`

请求体：

```json
{ "sessionId": "可选，省略则由服务端生成", "message": "提问内容" }
```

响应（`text/event-stream`），每个事件一行 `data: {...}`：

```
data: {"type":"start","sessionId":"3f2c...","mode":"api"}
data: {"type":"delta","text":"## 现象复述\n"}
data: {"type":"delta","text":"你说的……"}
data: {"type":"done","text":"<完整回答>","usage":{"prompt_tokens":812,"completion_tokens":603}}
data: {"type":"error","message":"模型响应超时，请稍后重试"}
```

`delta` 拼接结果与 `done.text` 完全一致；`error` 事件后不再有 `delta`。
客户端断开连接时，服务端会中止上游请求，避免继续消耗 token。

### 其他

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查，返回模式、模型名、活跃会话数、运行时长 |
| `GET /api/config` | 前端需要的运行状态（**不含 Key**） |
| `GET /api/samples` | 6 条示例问题 |
| `POST /api/reset` | 清空指定会话，请求体 `{ "sessionId": "..." }` |

错误统一为 `{ "error": "说明" }`，状态码：`400` 参数错误、`404` 静态资源不存在、`405` 方法不允许、`413` 请求体过大、`502/504` 上游模型异常。

## 提示词设计

三段式（`server/prompt.js`）：

1. **角色**：熟悉 8051 与常见 51 开发板的嵌入式助教，面向刚学单片机、能看懂 C 但缺调试经验的学生。
2. **领域上下文**（`server/knowledge.js`）：共阳/共阴段码方向、138 位选与使能、跳线帽与端口冲突、烧录时序、六类高频错误的典型现象。
3. **约束**：五节输出结构；代码必须可编译；不确定的引脚/跳线编号写"以丝印为准"；**信息不足时先给最小可判别测试、再按分支给方案**，不得断言硬件接法。

第 3 条约束来自一次真实翻车：v2 提示词下，模型对"只亮两位"的现象断言"位选一定是 138 译码器"，
而实际板子上两种接法都存在。完整演进见 [`PROMPTS.md`](./PROMPTS.md)。

## 测试

```bash
# 终端 1
node server/index.js

# 终端 2
node test/smoke.mjs
```

当前结果：**29 项断言全部通过**，覆盖：

- 静态页面与三个只读接口；
- SSE 首轮问答：`start` / 多段 `delta` / `done`，且 `delta` 拼接与 `done.text` 一致；
- 回答结构：五节标题齐全、含 ```c 代码块、命中领域关键词；
- 边界：空提问 400、非法 JSON 400、`GET /api/chat` 405、目录穿越被拦截；
- 多轮：同一 `sessionId` 第二轮正常返回，`/api/reset` 生效。

指定其他地址：`BASE_URL=http://127.0.0.1:3100 node test/smoke.mjs`。

## 已知限制

- **离线演示模式只覆盖 6 类问题**，其余提问返回通用排查框架。它存在的意义是"没有 Key 也能演示交互"，不是替代模型。
- 领域上下文是静态文本，板型差异靠"以丝印为准"兜底；按报告 7.1 的方向，下一步应改为条目化知识库 + 命中注入。
- 会话存于内存，重启即清空；单机演示足够，多实例部署需要换成外部存储。
- 未做用户体系与限流，属于课程设计范围内的有意取舍。

## 上传到 GitHub

`.env` 已在 `.gitignore` 中，**不要提交**；`LLM_API_KEY` 只存在于本地。

方式一（未装 Git，网页上传）：

1. 打开 <https://github.com/new>，仓库名填 `circuit-qa`，可见性选 Public，不要勾选任何初始化文件；
2. 进入新仓库，点 **Add file → Upload files**；
3. 把 `circuit-qa` 文件夹内的 `server/`、`web/`、`test/`、`PROMPTS.md`、`README.md`、`package.json`、`.env.example`、`.gitignore` 拖进去（**不要拖 `.env`**）；
4. 提交信息填 `feat: 智能电路学习答疑系统（课程设计）`，点 Commit changes。

方式二（已装 Git）：

```bash
cd circuit-qa
git init
git add .
git commit -m "feat: 基于大模型的智能电路学习答疑系统（课程设计）"
git branch -M main
git remote add origin https://github.com/<你的用户名>/circuit-qa.git
git push -u origin main
```

提交前自查：`git status` 里不应出现 `.env`；`README.md` 中的启动命令与实际一致。

## 学术诚信说明

- 本项目的需求、提示词迭代、人工判断与测试结论以课程设计报告第 5 章记录为准；代码骨架在 AI 辅助下完成，本人逐段审查并重构（如把提示组装与模型调用拆分为适配层）。
- 系统中的领域知识均为教材级事实（共阳段码表、74HC138 地址组合、C51 语法），不包含虚构的引脚映射；不确定项一律标注"以开发板丝印/原理图为准"。
- 本系统定位为学习辅助：回答可能出错，最终判断须由使用者结合硬件实测完成。

## License

MIT
