# 第三章　架构设计

## 3.1 一条约束决定了整个架构：服务端不设构建步骤

工程交付的核心底线是「过程可复现性与演进链路」。对一份要交给任何人在全新机器上复现的项目来说，**每一个「先做 A 才能做 B」的步骤都是一个失败点**：

| 常见步骤 | 失败方式 |
| --- | --- |
| 先装编译器 / 编译原生依赖 | Windows 上 node-gyp 失败、Python 版本不对 |
| 先 build 后端再 run | 忘了 build、build 产物过期、build 报 TS 错误 |
| 先装 Docker | 目标机器没装或没权限 |
| 先申请 API Key | 没有卡、没有额度、区域不支持 |
| 先建数据库 | 忘了迁移、路径没权限 |

本项目把上表里能消灭的全部消灭了，得到一个极短的复现路径：

```
git clone  →  npm install  →  npm run preview  →  打开浏览器  →  点两下
```

其中最关键的一条决策是 **ADR-0001：服务端不设构建步骤，直接用 Node 原生 TypeScript 运行**。

### 3.1.1 为什么这条能成立

Node 22.6+ 提供类型剥离（type stripping），可以直接运行 `.ts` 文件。但有一条众所周知的限制：
**类型剥离默认不作用于 node_modules 内的文件**。npm workspaces 的包在 `node_modules/` 下是符号链接，
因此理论上 `import '@crossexam/shared'` 会被当作「node_modules 内的模块」而拒绝剥离。

这个假设在 P1 阶段用一条最小验证钉死了（`.tmp/node-smoke.mjs`，纯 `node` 运行）：

| 验证项 | 结果 |
| --- | --- |
| `import '@crossexam/shared'` 拿到 46 个导出 | 成功 |
| 直接 import `replay.ts` / `cassette.ts` | 成功 |
| 跨包调用 `buildContracts(['tech','hr'], ...)` | 返回 2 条契约 |
| `chunkText` 分片后拼接 | 与原文逐字相等 |

原因是 Node 会先 realpath：符号链接解析后文件真实位置在 `node_modules` 之外，于是类型剥离正常生效。
**这条假设不是查文档查来的，是实测出来的**——这也是本文档反复强调的方法：凡是架构依赖的前提，都要有一条可复跑的最小验证。

### 3.1.2 代价与边界

| 代价 | 处置 |
| --- | --- |
| 不能用 TS 的装饰器 / enum 等需要转译的语法 | 代码里本来也不用 |
| 类型检查与运行分离（运行时不做类型检查） | `npm run typecheck` 单独跑 `tsc --noEmit`，纳入提交门禁 |
| 生产部署不适合 | 本项目是本地优先的桌面级工具，不做服务端部署 |
| 前端仍需构建 | 前端是浏览器代码，必须 Vite 构建；但只有一条 `npm run build` |

## 3.2 模块划分

```
D:\CZB
├── packages/
│   ├── shared/        领域模型与纯函数内核（零依赖、无 IO、100% 可单测）
│   │   ├── domain.ts      领域类型：Claim / Probe / Answer / Verdict / Suggestion
│   │   ├── anchor.ts      证据锚定：引文 → 字符区间
│   │   ├── segment.ts     简历确定性切分：小节 / 条目 / 段落
│   │   ├── budget.ts      追问预算账本（不可变）
│   │   ├── contract.ts    意图契约与确定性提示词渲染
│   │   ├── schemas.ts     模型输出的 zod 契约与解析
│   │   ├── catalog/       20 行业 × 8 岗位 = 160 岗位 × 1600 条三层话术（按行业 JSON 分片）
│   │   ├── calibration.ts / discreteRubric.ts / jdRiskEngine.ts / factGuard.ts  四大 P0 规则引擎
│   │   ├── companyBoard.ts / resumeDag.ts / weaknessBook.ts / bankCodec.ts      P1/P2 工具台内核
│   │   └── util.ts        确定性 id、稳定序列化、哈希
│   │
│   ├── server/        编排与 IO
│   │   ├── llm/           LLM 适配层：live / record / replay 三态 + 卡带 + 流式包装
│   │   ├── catalog/       按需行业 JSON 分片加载器与 `/api/catalog/*` 路由
│   │   ├── orchestrator/  九阶段：extract / jd-extract / jd-merge / jd-match /
│   │   │                 probe / answer / verdict / suggest / counter + run 编排
│   │   ├── store/         node:sqlite v12 建表、迁移、收藏夹/看板/错题本与备份恢复
│   │   ├── http/          Hono 路由 + SSE + 静态托管
│   │   ├── pipeline.ts    编排 → 落库 → 视图 的一体化入口
│   │   ├── report.ts      Markdown 报告渲染
│   │   └── bin/serve.ts   服务入口
│   │
│   └── web/           Vite + React 19 + Tailwind v4
│       ├── api.ts / catalogClient.ts  HTTP 契约、SSE 解析与按需分片客户端
│       ├── state.ts       事件流折叠成界面状态的纯函数
│       ├── labels.ts      文案（与 shared 的漂移由测试看守）
│       └── components/    Apple HIG 暖白一体工作台（六页导航 + 五大求职工具台 + 非模态 Inspector）
│
├── tools/
│   ├── eval/          零依赖离线确定性评测基准（40 样例，4 大任务均 1.0000）
│   ├── dsh-export/    DSH 会话日志 → Prompt 链快照（提交物 #2 的生成器）
│   ├── smoke/         真进程冒烟（起服务、打接口、等 SSE 收尾）
│   ├── ui-shots/      无头浏览器截图器，兼作控制台报错门禁
│   ├── repro/         干净目录复现预演
│   └── docs/          Markdown → HTML → PDF 技术文档构建
│
├── fixtures/llm/      149 盘离线卡带（按提示词指纹寻址）
├── docs/              ADR / 技术文档 / 截图 / Prompt 链快照
└── data/              运行时 SQLite（已 gitignore，含用户简历隐私）
```

### 3.2.1 划分原则：按「依赖方向」而不是按「技术层次」

| 包 | 允许依赖 | 禁止依赖 | 理由 |
| --- | --- | --- | --- |
| shared | 只有 Node 标准库（`node:crypto`） | 任何 IO、任何网络、任何数据库 | 纯函数才好测；937 行源码配 489 行测试 |
| server | shared + Hono + zod | 不依赖 web | 服务端不知道前端长什么样 |
| web | React + 自己的 api.ts | **不 import @crossexam/shared** | 见 3.4 |

shared 里唯一的 IO 痕迹是 `util.ts` 的 `node:crypto`（算哈希），
这一处恰好是 web 不能直接引 shared 的原因，也解释了为什么 web 要抄一份文案再用测试守住（3.4 节）。

## 3.3 LLM 适配层：一个接口，三种实现，一条卡带

### 3.3.1 接口

```ts
export type LlmMode = 'live' | 'record' | 'replay';

export interface LlmClient {
  readonly mode: LlmMode;
  complete(req: LlmRequest): Promise<LlmResult>;
  stream(req: LlmRequest): AsyncIterable<LlmStreamEvent>;
}
```

三个模式共用同一个请求结构，差别只在「结果从哪来」：

| 模式 | 结果来源 | 用途 |
| --- | --- | --- |
| live | 真实 HTTP 调用 | 联网跑，用户填了 Key 时 |
| record | 真实 HTTP 调用 + 落盘成卡带 | 录制演示素材 |
| replay | 从卡带读 | **默认模式**，零配置跑通全流程 |

### 3.3.2 卡带：用提示词指纹寻址

卡带（cassette）是一份 JSON 文件，文件名是提示词的指纹：

```ts
const digestFor = (req: LlmRequest) =>
  shortHash(stableStringify(shapeOf(req)), 24);

// shapeOf 只取这五项：
// { system, messages: [{role, content}], temperature, maxTokens, json }
```

**刻意不包含模型名与 purpose**。理由是换模型不该让整盘卡带失效——同一份提示词问出来的东西，
在演示意义上等价于同一段素材。这条决策也解释了为什么「加流式」不需要重录（channel 不在指纹里）。

回放客户端的失败方式是**响亮的**：

```
LlmError: 回放模式找不到这一条记录。用途「extract」的指纹是 b1206dc35699453a6dfbaa28，
请用 CROSSEXAM_MODE=record 联网跑一次把它录下来。
```

绝不静默降级到「跳过这一步」或「返回空结果」。这条选择在 `findings.md` F12 里有完整教训：
录制端第一版因为逐项容错，跑完 exit 0 但只写出 16/27 盘卡带，10 条回答全部缺失，stderr 干干净净。

### 3.3.3 记账包装：任何客户端都被套一层

```ts
withAccounting(inner, { db, sessionId, model })
```

它把每一次调用记进 `llm_call` 表：指纹、用途、模型、是否回放、四类 token、耗时。
界面顶部的「调用 29 次 · 回放 29 · token 23,533」就来自这里。
这层包装同时解决了两个问题：成本可见（live 模式知道花了多少）与**可复现性可见**（回放模式下「调用 N 次 / 回放 N 次」直接证明这一场没有联网）。

### 3.3.4 流式包装：只在需要直播时才套

```ts
const base = input.onStream === undefined
  ? input.client
  : withStreaming(input.client, input.onStream);
```

各阶段的编排代码完全不知道流式的存在（它们照旧 `await client.complete()`）。
好处是：JSON 路径（`?stream=0`）与 SSE 路径共用同一份编排逻辑，两条路径都被测试覆盖，且不会出现「流式版本和普通版本行为不一致」。

### 3.3.5 阶段路由：换模型是装配层的事

```ts
withStageModels(inner, { verdict: 'deepseek-reasoner' })
```

编排层只关心「问什么」，用哪个模型是装配层的事：`withStageModels` 按 `req.purpose` 在请求上带一个 `model` 字段，
各阶段的代码一行都不用改。默认只把**判定**交给思考模型（`CROSSEXAM_REASONING_STAGES` 可改），
理由见 ADR-0005：判定才需要「停下来想」，而追问一轮要十几次调用。
`LlmRequest.model` 与 `channel` 一样**刻意不参与卡带指纹**，所以换模型不必重录任何一盘离线卡带。

### 3.3.6 多模型兼容接入与真实调用韧性

真实调用客户端（`packages/server/src/llm/live.ts`）基于标准 OpenAI 兼容 `/chat/completions` 与 `/models` 协议自研（不引入重型官方 SDK 以便直接审查源码），兼容 DeepSeek、通义千问、智谱、OpenAI 及本地 Ollama 等多模型端点。为防止多面试官并发把上游打成限流或流式连接挂死，v2.0 版本加固了三道韧性边界：并发上限控制（`DEFAULT_MAX_CONCURRENCY = 4`）、429/502/503/504 及网络抖动指数退避重试（`DEFAULT_MAX_RETRIES = 2`，基数 400 ms），以及相邻分片 35 秒流式空闲超时自动中止（`DEFAULT_STREAM_IDLE_TIMEOUT_MS = 35_000`）。

## 3.4 前端形态：为什么 web 不 import shared

这是一个看起来违反直觉的决策（共享类型不是好事吗？），但有一条硬理由：

**shared 经 `util.ts` 依赖 `node:crypto`**，把它引进浏览器包会污染打包结果。
备选方案是把 shared 拆成一个零依赖的 core 包——这在架构上更干净，但会引入一次全仓库重构，
而本项目的时间预算要留给「意图控制」与「可复现性」。因此本项目选择：**类型与文案各抄一份，用测试守住漂移**。

### 3.4.1 漂移怎么守

| 会漂移的东西 | 守它的测试 | 断言方式 |
| --- | --- | --- |
| 五种判定的中文标签 | `packages/web/test/labels.test.ts` | `toBe`（同一个对象，不是相同内容） |
| 七种主张类别 | 同上 | 逐项对照 + 顺序不漏不重 |
| 五类人设的名字与简介 | 同上 | 逐字对照 `PERSONA_PRESETS[role].persona` |
| 高亮区间的切分逻辑 | `packages/web/test/highlight.test.ts` | 9 条边界用例 |
| 事件折叠成界面状态 | `packages/web/test/state.test.ts` | 同一串事件喂给直播路径与历史路径，断言结果完全一致 |

最后一条是整个前端设计里最关键的一条：

> **直播与历史共用同一个纯函数折叠器**（ADR-0003）。

直播是把 SSE 事件一条条喂进去，历史是把库里的事件按 seq 读出来再喂进去，
两条路径的结果必须逐字段相同（除了 `phase` 由来源决定）。
这条测试保证了一个常被忽略的产品承诺：**刷新页面之后看到的，和刚才实时看到的，是同一场**。

### 3.4.2 Apple HIG 浅色暖白一体工作台与按需分包

v2.0 版本严格对齐 **Apple HIG** 桌面工作台规范（ADR-0027 / ADR-0029）：浅暖灰导航层（`#F5F4F0`）配纯白全宽内容画布（`#FFFFFF`）与暖珊瑚橙强调色（`#E86F2C`），**Liquid Glass 材质严格限定在控制与导航层**，正文阅读区保持高对比纯净纸面（WCAG AA `≥4.5:1`），并保留深色模式一键切换。交互层面落地四项克制规范：① 浏览 160 岗位剧本采用**非模态右侧 Inspector 抽屉**，不打断主列表上下文；② 顶栏收口为**唯一导出 Popover**；③ 全局 `⌘K` 命令面板支持毫秒级检索 160 岗位与快捷跳转；④ **取消瞬逝 Toast**，改用原位确认反馈，避免信息一闪而过。

构建侧依托 Vite 拆包与服务端按行业 JSON 分片按需加载，160 岗位 1600 条话术数据**零进入前端 JS 包**：当前前端拆为 8 个 JS chunk，单 chunk 最大 gzip **77 KB**（预算 128 KB），全部 JS 合计 gzip **206 KB**（预算 220 KB），CSS gzip **13 KB**（预算 16 KB），配合无障碍键盘焦点管理与焦点陷阱（ADR-0034）保障桌面级精细度。

## 3.5 存储：node:sqlite，零原生依赖

选 `node:sqlite`（Node 24 内置）而不是 better-sqlite3，理由只有一个：**不引入需要本地编译的原生依赖**。
这条约束写进了 `AGENTS.md` 第 6 节：破坏「10 分钟复现」的依赖需要 ADR 才能进。

### 3.5.1 三个必须知道的差异（实测，记在 findings F8）

| 差异 | 后果 | 处置 |
| --- | --- | --- |
| 外键约束按连接生效 | 漏发 PRAGMA 会安静留下孤儿数据 | `openDatabase` 里固定发 `PRAGMA foreign_keys = ON` |
| `prepare().all()` 返回 `unknown[]` | 每处用法都要断言 | 仓储层用一个私有辅助函数收口（断言会绕过类型检查，收口不会） |
| `PRAGMA user_version` 现成可用 | 不需要自建版本表 | 迁移直接用它做版本位 |

### 3.5.2 迁移：三条教训变成三条规则

| 规则 | 来源 |
| --- | --- |
| 连接即建表（readonly 除外） | F11：同进程测试全绿，真起服务第一次写入报 `no such table: session` |
| 迁移步骤冻结在自己时点，不引用当前 DDL | F24：v1→v2 若用当前 DDL，会一步建成 v3 表却把 user_version 写成 2 |
| 库版本比代码新时拒绝启动 | 防止老代码写新库，把数据写坏 |

当前 `SCHEMA_VERSION = 12`（v10 会话核心表 + v11–v12 收藏夹、目标公司看板、错题本与一键备份恢复表），核心表结构：

```
session(id, createdAt, updatedAt, llmMode, jobTitle, jdText, resumeText,
        resumeHash, status, budget_json, meta_json)
jd(session_id, id, ordinal, title, text)   PRIMARY KEY (session_id, id)
claim(session_id, id, ordinal, text, start, end, quote, exact, category,
      weight, status, verdict)          PRIMARY KEY (session_id, id)
probe(session_id, id, claim_id, interviewer_id, round, question, rationale,
      quote, start, end, parent_probe_id, requirement_id, jd_quote, jd_start,
      jd_end, jd_exact, answer_text, answer_mode, answer_cites_json, verdict)
                                        PRIMARY KEY (session_id, id)
requirement(session_id, id, ordinal, kind, text, keywords_json, jd_id,
      sources_json, quote, start, end, exact)  PRIMARY KEY (session_id, id)
requirement_match(session_id, requirement_id, claim_id, status, reason)
                                        PRIMARY KEY (session_id, requirement_id)
interviewer(id, version, digest, source, domain, contract_json,
      created_at, updated_at)           PRIMARY KEY (id)
revision(session_id, ordinal, claim_id, start, end, before, after, created_at)
                                        PRIMARY KEY (session_id, ordinal)
revised_resume(session_id, text, digest, accepted_json, pending_json,
      skipped_json, created_at, updated_at)    PRIMARY KEY (session_id)
supplement(session_id, claim_id, text, digest, created_at, updated_at)
                                        PRIMARY KEY (session_id, claim_id)
counter(session_id, id, ordinal, text, kind, reason, reply, source, jd_id,
      quote, start, end, exact, created_at)    PRIMARY KEY (session_id, id)
event(session_id, seq, kind, payload_json, createdAt)
llm_call(id, session_id, digest, purpose, model, replayed, usage_json, elapsedMs, createdAt)
```

会话相关的表都挂着 `session_id` 外键并级联删除：删掉一场会话不会留下孤儿行。`interviewer` 是唯一的**全局表**——
它是一间面试官库，不属于任何一场会话；但一位面试官一旦被某场会话引用，它的 id、版本与指纹就冻结在那场会话的
`meta_json` 里，之后在库里改了或删了，旧会话的复现与对账仍然成立（第 3.6.3 节）。

复合主键（`session_id, id`）是 v2 迁移引入的。原因很具体：主张编号每场会话都从 `C1` 重新开始，
全局唯一主键会让同进程第二场会话直接撞 `UNIQUE constraint failed: claim.id`。

`revision` 的主键在 v8 从 `(session_id, claim_id)` 换成了 `(session_id, ordinal)`：P10 之后同一条主张可能同时落下两条改动——
一条替换（改写建议）加一条零宽插入（用户补的那句真话），旧主键会让第二条把第一条覆盖掉。
`counter`（反问）与 `supplement`（补充说明）都是 v9/v8 新增的表，前者整批替换、后者只存那句话本身。

## 3.6 HTTP 层：一个端口，两种响应

| 接口 | 用途 |
| --- | --- |
| `GET /api/health` | 模式、跑法、模型、卡带目录，以及可选运行模式清单与「联网是否配好」 |
| `GET /api/models` | 联网模式下可用的模型清单（配不全时**一个网络包都不发**，直接返回缺哪个环境变量） |
| `GET /api/demo` | 内置示例简历与 JD |
| `POST /api/import` | 上传 PDF / Word / 文本，解析成简历正文（字节不存留；413 太大 / 415 格式不支持 / 422 解析不出文字） |
| `GET /api/contracts?panel=` | 意图契约全文 + 指纹（纯确定性，不调模型、不读库） |
| `GET /api/interviewers` | 面试官库：五位预设（只读）+ 自建的那些（带 id / version / digest / 渲染出的 System Prompt） |
| `POST /api/interviewers/draft` | 把一句话描述补成契约草稿（**不落库**）：`useModel:false` 走本地规则，模型失败自动退回本地并说明原因 |
| `POST /api/interviewers` | 保存自建面试官（预设不可改、不可删） |
| `DELETE /api/interviewers/:id` | 删掉一位自建面试官（预设返回 400，不存在返回 404） |
| `GET /api/templates` | 岗位模板库：12 个行业 × 3 个岗位，每条含 JD、示例简历、可追问点与推荐的两位面试官（只读，**不写任何表**） |
| `POST /api/templates/:id/apply` | 一键采用：把 JD 与示例简历填进投料台，并把模板自带的那位面试官装进库里（按模板 id 派生 id，**幂等**；返回 `created` 说明是新建还是复用） |
| `POST /api/sessions` | 建档（useDemo 或 resumeText，可指定 `mode`、`model`、`interviewers`，以及 `jds`——1–8 份岗位 JD：这些选择都随会话落库） |
| `POST /api/sessions/:id/run` | 跑沙盘：默认 SSE 直播，`?stream=0` 走 JSON |
| `GET /api/sessions/:id/events?from=` | 事件续传 |
| `GET /api/sessions/:id/report.md` | 下载 Markdown 报告（采纳过改写就多一节「改前改后对照」） |
| `GET /api/sessions/:id/report.html?print=1` | 可打印 HTML 报告（`print=1` 时自动调 `window.print()`，PDF 由浏览器另存；采纳过才带并排对照表） |
| `GET /api/sessions/:id/report.docx` | Word 报告（真 OOXML：自写容器 + Word 内置样式，见 ADR-0026） |
| `POST /api/sessions/:id/supplements` | 记下某条主张的补充说明（一句真话）：只存那句话与指纹，**不存坐标**——插入点由主张的锚点现算 |
| `DELETE /api/sessions/:id/supplements/:claimId` | 删掉这条补充说明（没记过返回 404） |
| `GET /api/sessions/:id/revisions` | 当前采纳出来的那一版简历（没采纳过是 `null`） |
| `POST /api/sessions/:id/revisions` | 确认采纳：body 里的 `claims` 是**本次勾选的全部主张**，不是增量 |
| `DELETE /api/sessions/:id/revisions` | 撤销全部采纳，回到原文 |
| `GET /api/sessions/:id/resume.txt` | 改完的简历（纯文本，逐字就是要发出去的那一版） |
| `GET /api/sessions/:id/resume.html?print=1&marks=1` | 可打印简历（`marks=1` 把改动段标绿并附「本版改了什么」） |
| `GET /api/sessions/:id/resume.docx` | Word 简历（同一份 OOXML 写入器，改动段标高亮色） |
| `GET /api/stats?session=` | 调用账本统计 |

### 3.6.1 SSE 的收尾承诺

SSE 有三个终止事件，任何一个发生都意味着这一场结束了：

| 事件 | 含义 |
| --- | --- |
| `result` | 正常跑完，附小结 |
| `fatal` | 致命失败（例如回放模式缺卡带），附原因 |
| 连接关闭 | 客户端断开 |

「一定会以成功或明确失败收尾」这条承诺由真进程冒烟守着（`tools/smoke/smoke.mjs` 会等 SSE 收尾并断言收到了 `result` 或 `fatal`）。

### 3.6.2 单端口托管前端

`mountWebApp(app, distDir)` 在 `/api/*` 之外挂静态托管 + SPA 回退。
这样用户只需要打开一个地址，不需要记两个端口，也不会有跨域问题。
服务入口用 `new URL('../../../web/dist', import.meta.url)` 定位前端产物，**因此从任何工作目录启动都能找到**。
监听地址是同一类默认值：默认只绑 **127.0.0.1**，要听别的地址必须显式设 `CROSSEXAM_HOST`。
不传 hostname 时 `@hono/node-server` 会绑 `::`（所有网卡）——那等于把简历发给同一个局域网里的人，
3.6.3 里「简历没有离开这台机器」的隐私边界就不成立了。启动横幅打的是内核真正绑上的地址
（`info.address`）而不是写死的 `127.0.0.1`，所以真被覆盖时横幅不会替我们圆谎。

### 3.6.3 核心业务链路设计总览（14 项能力收敛）

为兼顾文档篇幅与设计可追溯性，HTTP 层承载的 14 项核心业务链路收敛如下表（完整取舍见对应 ADR）：

| 能力 | 核心机制与边界约束 | 依据 |
| --- | --- | --- |
| 报告三形态导出 | 同一 `SessionView` 渲染 Markdown / 无外链可打印 HTML（`?print=1` 才注入打印脚本，PDF 交浏览器）/ 自写 OOXML 真 `.docx`，服务端不引无头浏览器或原生 PDF 库 | ADR-0006 / 0026 |
| 简历与多 JD 导入 | `POST /api/import` 纯内存解析后丢弃字节不落盘；PDF 用纯 JS `unpdf`、`.docx` 用 `node:zlib` 解压、纯文本 UTF-8/GBK 回退、老 `.doc` 显式拒绝；多 JD 复用同一通道由前端循环追加（上限 8 份） | ADR-0007 |
| 运行模式与模型 | 离线回放 / 联网直连 / 联网录制逐场落库；`GET /api/models` 缺环境变量时不发网络包；`input + datalist` 支持手填，状态收口于 `runmode.ts` 纯函数 | D33 / D34 / F41 |
| 自定义面试官 | 产出标准 `IntentContract` 而非自由 Prompt；草稿接口支持本地规则兜底，保存进全局 `interviewer` 表（上限 40 位，预设不可改删），被会话引用后版本与指纹冻结进 `meta.panel` | ADR-0008 / F42 |
| 采纳改写 | 接口只收 `claimId` 集合（防文本注入），每次从原文重算保证幂等与无损撤销；锚不住的入 `skipped` 明说理由；改动坐标由 `movedSpans` 按累计位移重算；报告与简历分渲染器 | ADR-0009 / 0026 |
| 岗位模板库 | 12 行业 × 3 岗位（36 条原创数据，零爬虫）；`GET /api/templates` 只读不落库，`apply` 按模板 ID 派生面试官 ID 实现幂等复用；`templateProblems` 单一校验入口 | ADR-0011 |
| 岗位要求审阅 | 1–8 份 JD 走 `jd-extract` → `jd-merge` → `jd-match` 三段；复用 `resolveAnchor` 实现简历 + JD 双锚点（schema v7 补列落库）；「简历没写」单独成栏不追问，空 JD 合法 | ADR-0012 / F54 |
| 追问深化四项 | 按类别看短板（shared 单一排序口径）；追问强度三档仅换预算不换人设（2/3/4 轮，40/60/80 次）；补充说明作零宽插入复用采纳通道；反问 HR 必须锚回简历/JD 原文并标明沙盘模拟 | ADR-0013–0015 |
| 改前改后对照 | `sideBySide` 纯函数产出改动行 + 截断上下文行，Markdown/HTML 报告与界面共用；仅在采纳后展示，后续章节号自动顺延 | ADR-0016 |
| 版本对比 | `parent_session_id`（schema v10）串起版本链；`alignClaims` 用 bigram Jaccard（阈值 0.34）贪心配对主张，复用 `WEAKNESS_RANK` 判位移，`compareHeadline` 三处共用 | ADR-0018 |
| 历史仪表盘 | `overviewOf` 纯函数复用既有 `verdictCounts` / `categoryShortfalls` 聚合（上限 200 场）；缺失追问记 `null` 不猜 0，不足两场不画趋势柱 | ADR-0019 / 0024 |
| 单文件打包 | 嵌入 `renderReportHtml` 正文 + 改动标绿简历 + 中文事件时间线（约 22 KB）；测试强断言零 `http://`/`https://` 外链，断网双击可读 | ADR-0020 |
| 成长档案 | 仅在相邻两版间配对串联（防跨版累积漂移误判），上限 12 版；`persistent` 严格四条件；父会话被删时显式标出 `broken`/`brokenAt` 而非谎称仅 1 版 | ADR-0021 / F74 |
| 一岗一版 | 按要求对照结论只做行级留/去、不改一字；坐标按采纳位移推算，区分「未跑对照」与「全不匹配」拒绝筛，结果现算不落库 | ADR-0022 / F76 |

### 3.6.4 后端导入、并发与来源安全加固

围绕本地优先的隐私红线，v2.0 版本在服务端补齐了四项安全与稳定性护栏：

- **导入解析防炸弹与页数上限**：`.docx` 自研 ZIP 解压层校验条目压缩比与解压总大小上限，拦截 ZIP 炸弹与畸形 XML 实体；PDF 解析限制最大 **30 页**，超限立即返回可读中文提示而非阻塞事件循环。
- **会话级并发执行锁**：`POST /api/sessions/:id/run` 引入按 `sessionId` 粒度的互斥锁，同一会话在运行期间收到并发重复开跑请求时确定性返回 `409`，杜绝双写事件表与乱序状态覆盖。
- **请求来源与本机绑定校验**：默认仅监听 `127.0.0.1`（ADR-0031），并对写操作校验 `Origin`/`Host` 为本机回环来源，防范跨站网页利用本地端口发起 CSRF 请求或窃取本地简历数据。
- **单一数据源原则**：上述 14 项业务链路的排序、配对、聚合与坐标换算全部下沉至 `packages/shared` 纯函数，报告、界面与单文件打包共用同一份输出，从结构上杜绝多端口径分裂。

### 3.6.5 v2.0 架构扩展：20 行业按需分片与 P1/P2 工具台

- **20 行业 160 岗位按需分片（零前端 JS 膨胀）**：保留原有 12 行业 × 36 岗位模板以 100% 兼容 149 盘离线卡带，新增扩容至 **20 行业 × 8 岗位 = 160 岗位 × 1600 条三层话术**，按行业拆分为 20 份独立 JSON 分片（`packages/shared/src/catalog/shards/*.json`），由服务端 `catalog/loader.ts` 通过 `/api/catalog/index` 与 `/api/catalog/industries/:id` 按需读取并缓存，前端仅拉取轻量索引与当前选中行业，彻底避免前端 bundle 膨胀。
- **P1/P2 求职协同工具台与 SQLite v12**：基于纯函数内核扩展四大能力——目标公司与批量 JD 看板（`companyBoard.ts`）、DAG 主干-一岗一版落后提醒（`resumeDag.ts`，当主干简历更新时自动标出滞后的派生岗位版）、错题本闯关（`weaknessBook.ts`）以及自定义题库 JSON/Markdown 双向导入导出（`bankCodec.ts`），均通过 SQLite v12 持久化并支持一键备份与恢复。

## 3.7 工程质量：门禁五道

`npm run verify` 是提交前必须全绿的一道门，它由五件事组成：

| 顺序 | 命令 | 证明什么 | 当前规模 |
| --- | --- | --- | --- |
| 1 | `npm run typecheck` | 类型对（`tsc --noEmit`，含各包） | 全仓库 |
| 2 | `npm run test` | 逻辑对（vitest） | 87 个文件 / 947 条断言 |
| 3 | `npm run smoke` | **产品能跑**（真起进程、真打 HTTP、真等 SSE） | 9 项 |
| 4 | `npm run build` | 前端能构建 | vite 8.3.5（8 个 JS chunk，单 chunk 最大 gzip 77 KB，全部 JS 合计 206 KB，CSS gzip 13 KB） |
| 5 | `npm run budget` | **够快**（起服 / 整场回放 / 报告 / 打包 / 拆包体积上界） | 15 项 |

第 3 道是`findings.md` F11 的直接产物：同进程的 `app.request()` 测试全绿，真起服务却第一次写入就报没有表。
**单元测试证明「函数逻辑对」，冒烟证明「产品能跑」——两句话之间隔着一个进程边界，而事故恰好长在边界上。**

除 verify 之外还有三个可选门禁，都做成了命令：

| 命令 | 作用 | 什么时候跑 |
| --- | --- | --- |
| `npm run shots` | 无头浏览器按六页导航点一遍全流程，出 36 张截图，**控制台有报错即失败** | 改了界面之后 |
| `npm run repro` | 干净目录 clone → install → verify → 起服跑一场，逐步计时 | 改复现路径之后 |
| `npm run stats` | 量一遍代码规模与测试密度，下面 3.7.1 那张表就是它的输出 | 加了模块之后 |
| `npm run seed:demo` | 重新生成 149 盘离线卡带并自检 | 改了提示词之后 |
| `npm run eval` | **离线定量评测基准**：40 样例覆盖 JD 黑话、FactGuard、离散 Rubric 与 160 岗位检索（全项 1.0000，48 ms） | 改规则引擎或分片库后 |
| `npm run check:docs` | **文档口径门禁**：自动校验提交数 / ADR 篇数 / 卡带盘数 / Node 门槛 / 测试文件数与相对链接（`--strict` 有漂移即退出 1） | 改了文档或发布前 |

### 3.7.1 代码规模与测试密度

| 模块 | 源码行 | 测试行 | 说明 |
| --- | --- | --- | --- |
| packages/shared/src | 8732 | 3911 | 纯函数内核（锚定/预算/契约、四大 P0 规则引擎、四大 P1/P2 工具台引擎与 160 岗位分片 schema），测试密度最高 |
| packages/server/src | 15071 | 9480 | 九阶段编排 + IO + 按需行业分片 API + SQLite v12 持久化与备份恢复 + 报告/简历三形态 + 真 `.docx`/`.xlsx` 写入器 |
| packages/web/src | 18582 | 2216 | Apple HIG 浅色暖白一体工作台、非模态右侧 Inspector、五大求职工具台与 `⌘K` 命令面板（只计 `.ts/.tsx`，`index.css` 另 1230 行） |
| tools/ | 8085 | 662 | 离线评测基准 / 导出器 / 冒烟 / 截图 / 界面点测 / 复现 / 文档构建与口径校验 / 零门槛启动器 |
| **合计** | **50470** | **16269** | 测试/源码 ≈ 0.32 |

这张表不是手工量的：它是 `npm run stats`（`tools/stats/lines.mjs`）的输出，口径写在脚本注释里（只数行，按路径里的 `test` 目录分源码与测试）。

### 3.7.2 零门槛入口：双击就能用，判断逻辑可单测

「十分钟复现」是给会敲命令的人写的；第 7 条要求**完全没用过命令行的人也能装起来**。实现是三个入口脚本
（`启动.cmd` / `启动.sh` / `装个快捷方式.cmd`）+ 纯函数模块 `tools/launcher/src/plan.mjs`，**不打包成 exe**
（打包要本地编译，且我这台机器打包成功不代表别人机器上双击不被拦住，见 ADR-0010）。`launch.mjs` 只碰文件与起进程，判断全在纯函数里——
因为这类逻辑没法靠人肉点两遍验证：`launcherSteps(...)` 必须是五步、全装好只剩三步（17 条测试，F46）。
两个只有真跑才露出来的细节：快捷方式没给图标就绝不写 `IconLocation`（空串会让图标变白纸）；
启动前先探测 `/api/health`（命中就复用，不撞端口，F47）。实测首次约 20 秒、之后约 2 秒。
仓库里 **0 个 TODO / FIXME / HACK、0 处 `as any`、0 处 `@ts-ignore`**（全仓库 grep 实测）。
console.log 只出现在两个 CLI 入口（serve.ts 与 seed-demo.ts）。

### 3.7.3 CI：把「在别人机器上还成不成立」也管起来

`npm run verify` 证明的是「在这台机器上、以我的环境为准」是绿的，证明不了两件事：干净检出（Linux、没有本机 Edge、
没有 `D:/CZB` 这个路径）还能不能跑；提示词改过之后卡带是不是已经脱节——后者不红，它的红点出现在用户真正点击运行按钮的时候。
`.github/workflows/ci.yml` 因此让 ubuntu 跑同一套 `verify` 加一条**卡带漂移门禁**（重跑 `seed:demo` 后
`git diff --exit-code -- fixtures/llm`：seed 逐字节确定，diff 非空即「忘了重录」），让 windows 另跑构建与点测；
`e2e.mjs` 里写死的卡带目录与浏览器路径也改成按仓库根反推 + 候选列表（F77）。

- 服务端零构建是整条复现路径的地基，它成立的前提是被实测验证过的，不是查文档查来的。
- 模块按依赖方向切：shared 无 IO、server 不知前端、web 不引 shared（用测试守漂移）。
- LLM 适配层一个接口三种实现，卡带用提示词指纹寻址，缺卡带时响亮报错而不是静默降级。
- 直播与历史共用同一个折叠器，保证「刷新后看到的和刚才看到的是同一场」；门禁五道里真进程冒烟不可替代，性能预算管「够快」。