# progress.md — 会话日志

> 每完成一段工作追加一条。只写「做了什么、为什么、结果如何」，不写流水账。

## Session 1 · 2026-10-26 · P0 奠基

**目标**：先把「过程证据」自动化，再开始写业务代码。

- [x] 读取赛题详情（boxuegu id=10039），提取时间线 / 提交物 / 评分权重 / 红线
- [x] 拆解参照物 ResumeForge（形态、护城河、体量）
- [x] 与用户确认方向：选 A（多 Agent 对抗式面试沙盘）
- [x] 环境探测：Node 24 / npm 11.9 / git 2.56 / node:sqlite 可用 / 无 LLM Key
- [x] 实测 DSH 会话导出可行性（key finding F3）
- [x] 装载 `gitignore-before-git` 技能并安装**已验证**的 .gitignore（19 条 block 探针全过）
- [x] 建立规划文件 task_plan.md / findings.md / progress.md
- [x] AGENTS.md 工程约定
- [x] 仓库骨架 + package.json（npm workspaces）
- [x] `tools/dsh-export`：DSH 会话 → Prompt 链 Markdown 导出器
- [x] 第一批细粒度提交

**环境阻塞**：Hindsight 记忆服务 ECONNREFUSED（127.0.0.1:9077），已跳过。

### 本节的关键判断

赛题 25% 的权重压在「过程可复现性与演进链路」上，提交物 #2 又硬性要求
「≥3 个核心功能迭代的完整 Prompt 链」。**这件事如果靠事后回忆补写，既不可信也一定会漏掉纠偏过程。**
所以 P0 的第一件事不是写业务代码，而是把过程证据的采集自动化。

### tools/dsh-export：把 Prompt 链变成过程副产品

DSH 把每次提问、回复、思考、工具调用都落在本地会话文件里。导出器把它读出来直接生成 Markdown，
于是 `docs/prompt-chain/` 下的每一份快照都是**当时**产生的，而不是事后作文。

实现过程中踩到两个坑，都写进了工具 README：

1. 会话文件是**多帧拼接**的 zstd。`zlib.zstdDecompressSync` 只解第一帧，
   必须自己扫魔数 `28 B5 2F FD` 逐帧解压（本次会话 45 帧）。测试用
   `zlib.zstdCompressSync` 造真实多帧数据，不手写字节。
2. `user/message` 里混着真人输入和系统注入（`runtime-context` / `skill-catalog` /
   `plugin:hindsight` / `time-context` / `agent-instructions`）。只有
   `source.kind === "user"` 才是真人提问，其余默认丢弃。

顺带把「过程分」的另外两项也一起满足了：

- run_code 内部的 `tool/ptc-dispatch` 子调用会挂在父调用下折叠展示——这是**真实的操作链路**，
  比截图有说服力。
- 落盘前统一扫描并替换疑似密钥（OpenAI / Anthropic / GitHub / AWS / Bearer / `KEY=value`），
  因为导出物要进公开仓库。

**一次真实的自我纠错**：首版在解析层和渲染层各截断一次，输出里出现
「…已省略 11044 字符（原始长度…）」的套娃。已改为**只在渲染层截断**，
并补了回归测试断言 `此处省略` 只出现一次。这条正好是提交物 #2 想要的
「发现 Bug → 引导修复」素材。

实测：2 个会话 → 328 KB Markdown，4 个测试文件 29 条断言全绿。

### 未完成 / 下一步

- `npm run verify` 目前只剩 `test` 能跑：`typecheck` 与 `build` 需要 P1 的 TS 包落地。
  **这一点如实记录，不假装门禁是绿的。**
- 本机没有 LLM API Key → P1 起就必须把离线 replay 模式当一等公民做，而不是兜底。

### 待用户确认

- 赛事缴费是否已完成（作品提交入口的前置条件）。
- LLM API Key（不提供则全程走 replay 模式，功能演示不受影响）。

## Session 2 · 2026-10-26 · P1 内核（上半）：shared 确定性内核

**目标**：把「确定性」的部分先从 LLM 手里拆出来——凡是能用纯代码保证正确的事，
绝不交给模型。shared 里每个模块都对应技术文档的一个论点。

### 落盘的六个模块（packages/shared/src/）

| 模块 | 一句话 | 对应论点 |
| --- | --- | --- |
| domain.ts | 领域模型与联合类型 | 类型即文档 |
| anchor.ts | 证据锚定：quote 回原文重新定位 | 创新点 1 |
| segment.ts | 简历确定性切分 | 给锚定提供稳定坐标系 |
| budget.ts | 追问预算账本 | 创新点 2 |
| contract.ts | 结构化意图契约 + 确定性渲染 | 创新点 3 |
| schemas.ts | zod 单一入口 | 模型输出不落库 |

两处刻意设计，直接进技术文档：

1. **resolveAnchor 不信任模型给的坐标。** 模型经常把 start/end 算错、却把 quote 抄对，
   所以坐标一律以 quote 回原文重新定位为准，模型给的坐标只当提示。
   全角标点先归一化再匹配，但归一化命中会被标成 exact=false，不冒充逐字命中。
2. **追问预算是记账，不是建议。** prompt 里写「最多追问 3 次」模型可以不听；
   这里把「每主张轮数 / 每面试官额度 / 全场总次数」做成 canProbe 的强制闸门，
   再加「连续 2 次答不上来自动关停该主张」，死循环在设计上不成立。

### 门禁

npm run verify **第一次全绿**：typecheck（tsc --noEmit）+ 9 个测试文件 78 条断言 + build。
build 改为 npm run build --workspaces --if-present，P2 落地 server/web 后会自动纳入。

### 踩到的三个坑

1. **通用 .gitignore 模板误挡源码目录**（详见 findings F6）：模板 .NET 段的 packages/
   与本仓库 npm workspaces 的 packages/ 同名，整个 shared 包被静默忽略，git add 直接拒绝。
2. **run_code 一次性写多个大文件会解析失败**（详见 findings F7）：改用 String.raw 承载文件内容。
3. **一处测试断言写错了**：误以为「每主张 3 轮」会先于「每面试官 2 次」触发，实际先撞额度。
   已拆成两条断言，分别锁死「轮数上限」和「额度上限」两条拒绝路径。

### 提交

本轮 9 个细粒度提交（含上一会话遗留的 2 个），工作区干净，git status --porcelain 为空。

### 下一步

P1 下半：llm/ 适配层（流式 + 回放 fixture，无 Key 也能跑）与 node:sqlite 存储层。


## Session 3 — 2026-10-26（P1 下半：LLM 适配层与存储层）

### 做了什么

**LLM 适配层（packages/server/src/llm/）**

- live.ts：OpenAI 兼容 /chat/completions 客户端，SSE 自己按行解析。
  超时用 AbortController 且定时器挂在响应上（流读完才清，避免误杀正在读的流）；
  400/422 归为 bad-request，其余非 2xx 归为 http-error 且信息里带响应体前 400 字符。
  缺配置时抛 not-configured，**点名缺哪几个环境变量**，并提示可以切 replay——
  报错信息要能直接指导评委下一步动作，而不是只说"配置错误"。
- reasoning（思考过程）从 SSE 一直到卡带、到流式事件、到回放全层打通。
  赛题 UX 维度点名要「流式、思考可视化」；如果只有联网时才看得到思考过程，
  离线复现的评委就看不到这一层，等于把 15% 的 UX 分让出去。
- index.ts：按 CROSSEXAM_MODE 装配客户端，**默认 replay**。
  record 模式的输出目录默认就是卡带目录，录完立刻能用同一个目录回放验证。

**存储层（packages/server/src/store/）**

- db.ts / schema.ts / repo.ts 三个文件，五张表：session / claim / probe / event / llm_call。
- 外键在每个连接上单独打开；版本比代码新时拒绝启动；事务显式拒绝嵌套。
- 仓储只搬数据不做判定，且**每个函数只发一条语句**，原子性交给调用方组合。

### 三个值得写进技术文档的判断

1. **为什么自己解析 SSE，不用 SDK。** 这层会被评委读到，也决定了 record 模式
   录下来的分片与当时推给前端的完全一致。SDK 恰恰把分片粒度藏起来。
2. **为什么默认 replay。** 默认值就是产品对外的第一印象。默认 live 意味着评委
   没有 API Key 时第一步就报错；默认 replay 意味着没有 Key 也能完整跑一遍全流程。
3. **为什么 llm_call 只存指纹和用量、不存提示词正文。** 于是"这次演示到底联网没有、
   花了多少 token"变成一条 SQL 就能验证的事实，而简历不会因此多存一份副本。

### 门禁

npm run verify **exit 0**：typecheck + **13 个测试文件 117 条断言** + build。
llm-live.test.ts 全程假 fetch（零网络）；store.test.ts 全程内存库（零磁盘）。

### 踩到的三个坑

1. tools.edit 的 old_string 必须与实际缩进逐字符一致，按记忆里的缩进写会报
   old_string was not found；改用短且唯一的锚点即可。
2. 用 String.raw 写文件时，SQL 里的空对象字面量会与外层引号打架，
   TS1005: ',' expected；把那一行改成双引号包裹即可。
3. npx tsc --noEmit 接 | head 时，退出码是 head 的，不是 tsc 的——
   判断成败不能只看 exit code。

### 提交

本轮 7 个细粒度提交，工作区干净（git status --porcelain 为空）。

### 下一步

P2：http 层（Hono + SSE 端点 + 事件续传）与 orchestrator（抽取主张 → 并发追问 → 判定 → 反推建议）。
---

## Session 3（2026-10-26）P2 收口：把沙盘变成一个能跑的服务

### 这一段做了什么

1. **五阶段流水线落库**（pipeline.ts）：抽取 → 组庭 → 并发追问 → 逐条判定 → 反推建议，
   每一步都往事件表追加一行，事件序号即前端续传游标；跑完能拿到完整 SessionView。
2. **HTTP 层**（http/app.ts，Hono）：健康检查、示例简历、建档、会话详情、事件续传、
   报告下载、统计，以及最关键的 `POST /api/sessions/:id/run` —— 默认 SSE 直播。
3. **本地服务入口**（bin/serve.ts）：`npm run dev` 起一个能直接打开的服务，
   启动横幅直接告诉使用者当前是回放还是联网、数据库在哪、卡带在哪。
4. **Markdown 报告**（report.ts）：把一次质询导出成可下载、可贴进简历工作流的报告。
5. **一键体验的示例简历**（demo-content.ts）：不需要准备任何材料就能把全流程跑一遍。
6. **真进程冒烟**（tools/smoke/smoke.mjs）并纳入提交门禁。

### 六个模块各自对应哪条论点

| 模块 | 对应 |
| --- | --- |
| pipeline 事件流 | 评分「过程可复现性」：过程本身就是数据，不是事后补的说明 |
| SSE 续传 | 用户体验 15% 里点名的「流式、思考可视化」 |
| 报告导出 | 解题有效性 25%：结论要能带走、能落到简历上 |
| 示例简历 | 10 分钟复现：评审不需要准备素材 |
| 真进程冒烟 | 工程质量 15%：承诺「能跑」就要有证据 |
| 事件表只追加 | 可复现回放：任何一次演示都能从库里重放 |

### 门禁

`npm run verify` **exit 0**：typecheck + **21 个测试文件 / 200 条断言** + 冒烟 9 项 + build。

### 这一段抓到的两个真 Bug

1. **表没建**：`openDatabase` 只发 PRAGMA，建表靠调用方记得调 `migrate`。
   单测里每个 rig 都顺手调了，所以从没暴露；真起服务第一次写入就 `no such table: session`。
   已改为连接即建表（只读连接跳过），并补了一条回归测试「不额外调用 migrate 也能直接写会话」。见 F11。
2. **源码被忽略规则挡掉**：模板 .gitignore 的 `bin/` 段把 `packages/*/src/bin/` 与 `tools/*/bin/`
   一起忽略了 —— P0 那次提交因此漏掉了导出器 CLI（package.json 声明了 bin 却不在仓库里）。
   已追加两条取回规则并逐条 `git check-ignore -v` 确认。见 F10。

为什么这两个 bug 值得写进日志：它们都不是「代码写错了」，而是**验证方式有盲区**。
第一个的盲区是进程边界，第二个的盲区是只验证了「密钥被挡住」而没验证「源码没被挡住」。
提交物 #2 要的是 AI 协同的真实过程，而真实过程里本来就包含这类返工。

### 提交

本轮 12 个细粒度提交（feat 7 / fix 2 / refactor 1 / chore 1 / test 1），工作区干净。

### 下一步

离线演示卡带（seed:demo）：让 `CROSSEXAM_MODE=replay` 下示例简历能完整跑完，
使「没有 API Key 也能 10 分钟复现」从一句承诺变成一条可执行的命令。之后进 P3 前端。

---

## Session 4（2026-10-26）P2 收尾：离线演示卡带

### 这一段做了什么

把「没有 API Key 也能 10 分钟复现」从一句承诺变成一条命令：「npm run seed:demo」
铺好 29 盘卡带，之后 CROSSEXAM_MODE=replay（默认值）下点一次示例简历就能跑完
一整场质询——抽取、三位面试官的并发追问、逐条判定、反推建议，全程零网络。

四件事：

1. **确定性演示剧本**（scripted-demo.ts）：写死谁问什么、候选人怎么答、每条主张怎么判、
   建议怎么改；它按**真实提示词**渲染回答，所以录下来的卡带与将来回放时的提示词逐字节对应。
2. **边跑边录的客户端**：按 digestFor(request) 写盘，录完立刻用只读回放客户端在另一个内存库里
   重跑一遍，**两遍结果签名必须完全一致**（否则退出码 1）。
3. **seed:demo 命令**（bin/seed-demo.ts）：打印卡带目录、各阶段条数、两遍摘要、自检结论；
   自检不过就失败退出，避免残缺卡带被提交。
4. **漂移门禁**（demo-cassette.test.ts）：用仓库里已提交的卡带走真实 HTTP 跑一遍完整沙盘。
   提示词改一个字，指纹就变，这条测试立刻红——它比人肉回归可靠，因为指纹是算出来的。

### 剧本刻意覆盖的四种判定与两类代码级收敛

| 主张 | 剧本走向 | 想证明什么 |
| --- | --- | --- |
| C1 首屏 2.4s→0.8s | 答得出，且给出指标口径 | 站得住：模型想放过时，代码不额外加戏 |
| C2 QPS 800→5000 | 承认前后口径不一致 | 表述过度：判定要落到具体口径差异上 |
| C3 RBAC 覆盖 12 个业务线 | 连续两次答不上来 | 代码强制「无法回答」，不靠模型自觉 |
| C4 熟悉 TypeScript / Node.js | 同上 | 同上，验证收敛与主张类型无关 |
| C5 年度技术突破奖 | 模型想判站得住，却给不出证据引文 | 证据缺失：缺证据自动降级，模型说了不算 |

另有一条**故意锚不到**的主张（引文「精通分布式事务与高并发架构」不在简历里），
用来演示锚定机制会把幻觉式主张直接拦在门外，而不是把它摆上台去问。

### 这一段抓到的两个真 Bug

1. **标题行取值取到空字符串，整段回答阶段静默失败**（见 F12）。
   合成的第一版「成功」退出，磁盘上却只有 16/27 盘卡带——10 条回答与 1 条建议全缺，
   stderr 干干净净。直到回放才报「找不到这一条记录」。
   根因不在录制器，而在**编排层的逐项容错**：单个阶段失败被吞掉，整体照样算跑完。
   修法两条：修 lineAfter 的取行逻辑；生成器自己点名五个阶段是否都录到。
2. **insertSession 的 llmMode 是 StoredLlmMode 不是 string**（packages/server/src/store/repo.ts:28）：
   tsc --noEmit 直接报 TS2322。这条没什么可讲的，但它证明了门禁里 typecheck 不是摆设——
   同一个提交如果只跑 vitest，类型错误会一路进仓库。

### 门禁

npm run verify **exit 0**：typecheck + **22 个测试文件 / 203 条断言** + 冒烟 9 项 + build。
npm run seed:demo 自检通过：3 轮 · 5 条主张 · 10 次追问 · 判定 站得住 1 / 表述过度 1 /
无法回答 2 / 证据缺失 1 · 4 条改写建议 · 拦下 1 条 · 估算 token 23533。

### 提交

本轮 4 个细粒度提交（feat 3 / test 1），工作区干净。

### 下一步

P3 前端：Vite + React + Tailwind，质询舞台做流式可视化与思考过程展示，
判定视图与报告下载。这批卡带同时是 P4 演示视频的素材。
## Session 5（2026-10-26）P3 前端：三栏质询界面 + 单端口演示

### 做了什么

1. **前端独立成包**（packages/web）：Vite 8 + React 19 + Tailwind v4，自己的 tsconfig（含 .tsx 与
   vite/client 类型），根 typecheck 改成再串一遍各包的 typecheck。
2. **线上契约与 SSE**：api.ts 重新声明 HTTP 类型（前端消费 JSON，不引 shared——shared 经 util.ts
   依赖 node:crypto，进浏览器包即崩）；跑沙盘是 POST，所以用 fetch + ReadableStream 手切 SSE。
3. **纯函数折叠器** state.ts：把事件流折成界面状态，直播（SSE）与翻历史（事件表）共用一条路径；
   highlight.ts 负责把简历原文切成「普通 / 被引用 / 当前聚焦」三种片段。
4. **三栏界面**：左栏投料台与面试官面板、中栏主张卡片与追问链、右栏简历原文联动高亮；
   判定被代码收敛时用琥珀色写明「这条判定不是模型直接给的」。
5. **单端口演示**（server/src/http/static.ts）：/api 放行，其余走静态资源并对前端路由回退 index.html；
   npm run preview = 构建 + 起服，评审打开 http://127.0.0.1:8787 就是完整产品。

### 真浏览器实测（不是只看编译过不过）

Playwright 没装（npx 也不会自动装），于是用系统 Edge 无头 + CDP 零依赖驱动（Node 自带全局 WebSocket）：
点「一键示例」→ 点「开始质询」→ 等跑完 → 截图。结果：**控制台 0 条报错/警告**，
整场跑完 3 轮、5 条主张、10 次追问，界面显示「调用 29 次 · 回放 29 · token 23533」「事件 18」「追问 10」，
判定分布与建议、被拦下的追问、被锚定机制拦下的主张都在页面上。

### 两个坑

1. **TS6133 未使用的 import**：web 的 typecheck 第一次报 highlight.ts(7,1) 里 Anchor 声明未使用。
   低级错误，但正好说明 web 包的 typecheck 确实进了门禁。
2. **漂移测试先红了一次，红得有价值**：我照印象把 PERSONA_PRESETS 当成 { name, blurb } 来断言，
   实际形状是 { persona: { name, blurb }, goal, tactics }。测试当场报「expected 技术面试官 to be undefined」，
   打印真实结构后改正。这条测试的存在意义被它自己证明了。

### 门禁

npm run verify **exit 0**：typecheck（根 + 各包）+ **25 个测试文件 / 234 条断言** + 冒烟 9 项 + build。
前端产物：CSS 20.41 kB、JS 257.24 kB（gzip 80.47 kB）。

### 提交

本轮 7 个细粒度提交（chore 2 / feat 4 / test 1），工作区干净。

### 下一步

P4 打磨：把「开跑时的流式观感」做细（慢放节奏、阶段高亮、思考过程的呈现），
并把无头浏览器截图固化成一条可复跑的命令（演示视频与 README 都要用）。
## Session 6（2026-10-26）P4 打磨第一步：界面截图变成一条命令

### 做了什么

1. **给界面加自动化锚点**：Pane 支持 dataShot，投料台/质询过程/主张与追问/简历原文四栏
   以及「一键示例 / 开始质询 / 即时 / 慢放」四个按钮都带上了 `data-shot`。
   这些属性在界面上不可见，作用是把「自动化怎么找到这个元素」从脆弱的文案匹配变成显式契约。
2. **tools/ui-shots（零依赖）**：自己起服务（临时 DB、replay 模式）+ 自己起系统 Edge/Chrome（CDP），
   按锚点走完整流程并截 7 张图，顺便把 `Runtime.exceptionThrown` 与 console 的 error/warning 当失败。
   也就是说「编译过」不算数，「在真浏览器里点一遍、控制台干净」才算数。
3. **npm run shots** 落地，输出 docs/screenshots/（已提交）：README 配图、技术文档插图、视频封面全从这里出。

### 两个坑（都写进 findings）

1. **F17**：CDP 的 Runtime.evaluate 共用一个全局作用域，两段表达式都写 `const pane = ...`，
   第二段直接抛 `Identifier 'pane' has already been declared`。表达式改成不含声明后才好。
2. **F18**：`finally` 里的 `rmSync` 撞上 Windows 文件占用抛 EPERM，**截图全成功、命令却报失败**，
   日志最后一行还是「Permission denied」，完全看不出图其实都出好了。改成带重试的清理，失败只提示不上抛。
   教训：收尾动作失败不该改变主流程的结论。

### 附带确认的事实

播放节奏（即时 / 慢放）不复用任何服务端逻辑，只是把 SSE 排成队列按间隔放出去——
慢放不改变任何判定结果，只是让人眼跟得上；这一点在代码注释里写明了，避免被误读成「演示模式会改结果」。

### 门禁

npm run verify **exit 0**（typecheck + 25 文件 / 234 断言 + 冒烟 9 项 + build）；
npm run shots 控制台 0 报错，7 张图全部生成。

### 下一步

P4 剩余：思考过程的呈现（把「问这个是因为…」之外的模型推理也摊开）、空状态与错误态的细节打磨；
然后进 P5：README 十分钟复现指南、技术文档 PDF、5–8 分钟演示视频。

## Session 7（2026-10-26）P4：把意图契约摊到台面上

### 这一段的动机

评分表里 20% 是「方法创新性与意图控制」，但意图契约（人设 / 目标 / 手法 / 禁区 / 预算）原先只活在服务端内存里，
界面上一个字都看不到——评委只能相信我们的说法，没法验证。这一段把它变成可看、可核对的东西。

### 做了什么

1. **服务端契约视图**（pipeline.ts）：新增 `contractViews(roles, budget, stored)`，读侧按同样输入重算契约全文与指纹；
   `SessionView` 增加 `contracts`。库里只存 `{id, version, digest}`，界面拿到的是「重算结果 + 对账结论」。
2. **`GET /api/contracts`**（http/app.ts）：纯确定性接口，不调模型、不读库，支持 `?panel=`，开跑前就能看；
   未知角色明确 400 并列出可选值。
3. **前端摊开契约**（web/src/contract.ts + StageRail.tsx + App.tsx）：每个面试官一张卡，展开看六行
   （人设/目标/手法/禁区/共同约束/追问预算），再点一下能看到他实际拿到的 System Prompt 原文；
   徽章显示对账状态——「与运行时一致 · 指纹 b2171c82」或「契约已漂移 · 运行时 xxxx → 现在 yyyy」。
4. **测试**：server 3 条（默认面板、非法角色 400、跑完后 storedDigest 与 digest 一致）、web 4 条（六行文案、预算文案、指纹截断、三种对账状态）。
5. **截图器补两张图**：08-contracts.png（契约摊开）、09-system-prompt.png（该面试官的 System Prompt 原文）。

### 一个有意的取舍

契约**不做落库副本**，只落指纹，读时重算。存副本能让界面少算一次，但会让「界面显示的就是真正在跑的那份」
变成一句无法验证的断言——改了契约，老会话仍然展示旧副本，且没有任何信号。
重算 + 对账把这件事变成可判定的状态，也和赛题「意图控制」的要求对齐：意图是声明式的、可解释、可版本化的。见 F19。

另外，`/api/contracts` 对未知角色报 400，而 `/run?panel=` 仍然宽容过滤。这不是疏忽：
契约接口的返回值就是它的全部内容，静默丢弃等于把错误伪装成成功；run 接口滤掉未知角色后仍是一场合法演出。见 F20。

### 门禁

npm run verify **exit 0**：typecheck（根 + web）+ **26 个测试文件 / 241 条断言** + 冒烟 9 项 + build
（vite 8.3.5，27 modules，CSS 20.90 kB、JS 261.08 kB gzip 81.59 kB）。
npm run shots 控制台 0 报错，9 张图全部重新生成（01-intake 变大是因为契约区块在开跑前就可见——三条 pending）。

### 下一步

P4 剩余：模型推理过程的呈现、空状态与错误态细节；然后进 P5（README 10 分钟复现、技术文档 PDF、演示视频脚本）。
## Session 8（2026-10-26）P5 起步：把「10 分钟复现」从一句话变成一条命令

### 这一段的动机

评分表 25% 是「过程可复现性与演进链路」，而 README 里「10 分钟能跑起来」原先只是**一句承诺**。
承诺要能被复核才算证据，于是这一段做了三件事：写复现预演、按预演暴露的问题修代码、补齐 README。

### 做了什么

1. **tools/repro/repro-check.mjs**（`npm run repro`）：把仓库当成评委第一次见到它的样子——
   干净临时目录里 clone → npm install → npm run verify → 起服 → 建档 → 跑完一场 → 取报告，逐步计时，
   超过 10 分钟就退出码 1。上游工作区脏时直接拒绝（`--allow-dirty` 仅供调试脚本用）。
2. **干净目录实测**：clone 2.5 s + install 14.0 s + verify 14.9 s + 起服跑完一场 0.8 s = **约 35 秒**，
   「10 分钟极速复现」这条承诺有据可查；数字写进 README 与 tools/repro/README.md。
3. **修掉一个复现级 bug**：README 一直让评委 `cp .env.example .env`，但后端从来没有载入过 `.env`——
   配置静默不生效（`CROSSEXAM_MODE=live` 写了也还是回放）。新增 env.ts 用 Node 自带的 process.loadEnvFile，
   启动横幅打印实际载入了哪个文件，补 3 条测试。见 F21。
4. **README 重写**：十分钟复现步骤、为什么不需要 Key、实测耗时表、命令表、复现 FAQ、四个技术支点、架构图、文档索引。

### 两个坑

1. **Windows 上 npm.cmd 不能无 shell 地 spawn**：Node 从 20.12 起直接拒绝，而带 shell 又触发 DEP0190（参数不转义）。
   最后改成「node + 本机自带的 npm-cli.js」，比 shell 拼接更干净，行为也与评委敲 npm 一致。
2. **summary.verdicts 是数组不是数字**：第一版预演把判定数打印成了 `[object Object],[object Object]…`，
   顺手补上判定分布（solid / overstated / unanswerable / unanswerable / unsupported），反而更有说服力。

### 门禁

npm run verify **exit 0**：typecheck + **27 个测试文件 / 244 条断言** + 冒烟 9 项 + build。
npm run repro **exit 0**：干净目录 34.5 s 跑通全流程。

### 下一步

P5：技术文档 PDF、演示视频脚本（含 ≥2 分钟 AI 协同过程复现）、Prompt 链快照刷新、发布清单（建远端仓库 + 逐项核对提交物）。

## Session 9（2026-10-26）P4：live 模式也逐字吐字（不只是回放）+ 一次测量事故

### 起因：用户给了 DeepSeek Key，要求真跑一遍、核一遍代码

核代码时发现了三件事，这一节处理的是第三件（前两件见 Session 8 之后的两个 fix 提交）：

1. suggestionDraftSchema 要 claimId、而提示词从没让模型给 → live 实测 9 条建议全炸，离线却全绿（F23）；
2. claim/probe 表用全局主键，同进程第二场会话必撞 UNIQUE（已改会话内复合主键，SCHEMA_VERSION=2）；
3. **live 模式下界面上看不到流式吐字**：五个阶段全走 client.complete()，live.ts 的 stream() 没有任何业务调用方。
   而「流式、思考可视化」是赛题明写的评分项，且只有 live 才是真实使用场景。

### 做法：流式做成客户端包装，不改五个阶段

- 新增 packages/server/src/llm/streaming.ts：withStreaming(inner, sink) 把 complete() 变成
  「for await inner.stream()，按 channel 外推分片，最终结果取 done」；没有 done 直接抛 bad-request。
- LlmRequest 增加 channel；stageRequest 增加第四参；五个阶段分别传
  extract / probe:面试官 / answer:追问编号 / verdict:主张编号 / suggest:主张编号。
- SSE 新增不带 id 的 event: stream。**分片不进事件表、不落库、不参与卡带指纹**——写成 ADR-0004，
  理由是分片是观感而不是结论，断线续传的语义只落在阶段边界上。
- 前端：api.asStreamChunk 逐字段校验 → state 里 applyStreamChunk / streamText / liveChannels /
  readableStreamText（模型吐的是 JSON，界面只取它正在写的那句人话：text / question / rationale / after / why / problem）；
  StageRail 新增「实时输出」栏，ClaimBoard 在作答与判定处显示 LiveLine；
  分片走独立快队列（40 ms 3 片），所以慢放模式下也能看见字一个个出来，而主队列节奏不变。

### 测试与产物

- 新增 server test/llm-streaming.test.ts（5 条）与 web test/stream.test.ts（17 条）；
  http.test.ts 补断言：SSE 里出现 event: stream 与各路 channel，且**事件表仍是 16 条**（分片不进日志的回归门禁）。
- 门禁 npm run verify exit 0：**29 个测试文件 / 271 条断言** + 冒烟 9 项 + build。
- 截图器新增 04-live-output.png（等实况栏真的有字再按快门），其余顺延为 05–10；
  旧的 6 张已删除，README 与截图清单同步改名。npm run shots：10 张图、控制台 0 报错。

### 一次测量事故（F22）

第一次 live 实测报「收到流式分片 0 片」，我差点把它当产品缺陷去改代码。真因是 8796 端口上还挂着
**流式功能落地之前**启动的旧服务：脚本自己 spawn 的新服务抢不到端口就退了，探测打到旧进程，
于是「没有流式」只是旧代码的正常表现——数据库路径（.tmp/live2 vs .tmp/live3）才是铁证。

换成「起服务前先自检端口为空、跑完核对写的是自己的库」的脚本后：**5814 片 / 29 路 channel /
0 片进事件表 / 21 条阶段事件 / 7 主张 7 判定，17 项全 PASS**。

### 关键判断

分片给眼睛看，事件日志才是可回放的真相。两者分开之后，演示里可以放心开着流式跑，
而不必担心「为了好看把日志搅浑」——这也正是技术文档里「过程可复现性」那 25% 想看到的东西。

### 下一步

P5：技术文档 PDF、演示视频脚本（含 ≥2 分钟 AI 协同过程复现）、Prompt 链快照刷新、
发布清单（建远端仓库 + 逐项核对提交物）。
---

## Session 10（2026-10-26）P4：核代码核出来的两个潜伏缺陷

### 这一段做了什么

继续执行「用真 Key 整体过一遍、测每个功能、核代码」这条指令。上一节修的是能看见的失败（建议全炸），
这一节修的是**看不见的失败**：两个缺陷在离线演示、单元测试、真浏览器验收里全都不会红，
只有换个输入形状才会炸。

### 缺陷一：追问表「一轮一条」的唯一约束（见 F24）

schema v2 给 probe 表加了 `UNIQUE (session_id, claim_id, round, interviewer_id)`，
而编排器允许同一位面试官在一轮里对同一条主张问两条（MAX_PROBES_PER_TURN = 2）。
两条同时出现时 insertProbe 撞约束，整场事务回滚、接口 500。

为什么一直没暴露：合成卡带里每位面试官每轮对每条主张恰好只问一条，真实模型跑的两场也恰好没撞上。
这是**潜伏缺陷**——评委只要点一次就可能撞到，且撞到时的现象是「服务端 500」，最没有解释力的一种失败。

处置：SCHEMA_VERSION 提到 3，走正式迁移去掉那条约束（不是直接改 DDL——改 DDL 不动版本号会让已有库
静默停在旧结构）。迁移步骤冻结在自己时点：新增 DDL_V2 保留旧约束，DDL 才是当前形态。
顺带把作答援引的原文锚点存进 answer_cites_json：历史会话重开时「求职者援引了哪几句原文」
是判定可读性的一部分，丢了就只剩一段孤零零的话。

### 缺陷二：PANEL_SIZE 是一行没人读的配置（见 F25）

.env.example 从 P0 起就写着 `PANEL_SIZE=4`（注释「并发质询的面试官数量上限（1-6）」），
全仓库没有任何一处读它。评委照说明书填了也不起作用——这是与 F21（.env 从未被载入）同一类问题，
但更隐蔽：.env 至少还有一层「文件被读了」的假象，这一行是纯粹的空气。

处置：接上。createApp 收 panelSize，按请求的 ?panel= 或默认面板取到面板后截断；
只截断不补齐（默认面板本来 3 位，这个变量只在点名更多面试官时起作用）；
非法值当没设（一个手滑的字符串不该把面板压成 1 位）；启动横幅新增一行「面板上限」，让配置是否生效一眼可见。

### 测试

- store.test.ts 补 v2→v3 迁移（老数据照旧读得回、追问表能塞进同轮第二条）与「援引原文也落盘」；
- session-pipeline.test.ts 补「一位面试官一轮问同一主张两条也落得进库」——这条是唯一约束的正面回归，
  注意轮数上限必须 >1，否则第二条先被轮数闸门拦下，测的就不是约束了；
- env.test.ts 补 parsePanelSize 的三种情形（空值、1-6、非法值）；
- http.test.ts 补「上限只截断不补齐」与「上限对开跑同样生效」两条。

### 门禁

npm run verify **exit 0**：typecheck + **30 个测试文件 / 292 条断言** + 冒烟 9 项 + build。
真进程复核：PANEL_SIZE=2 起服，横幅打「面板上限 2 位（PANEL_SIZE）」，/api/contracts 默认面板被压成 tech,hr。
复现预演复测（本机同一天第二次）：clone 7.6 s + install 15.5 s + verify 13.8 s + 起服跑完 0.5 s = **40.1 s**，
与 README 原写的 35 s 差在 clone 冷热缓存；两份 README 已按新实测更新，并注明「量级才是重点」。

### 教训

「所有测试都绿」证明的是**被测的那条路径**对。这两个缺陷都长在测试与演示从不走的分支上：
一个需要「同一轮问两条」这种真实模型偶发、合成剧本从不出现的形状；
一个根本不在代码路径上（配置文件里的一行）。核代码的价值就在这类地方——它不是跑测试，而是问「哪条路径没人走」。

### 下一步

P5：技术文档 PDF、演示视频脚本（含 ≥2 分钟 AI 协同过程复现）、Prompt 链快照刷新、
发布清单（建远端仓库 + 逐项核对提交物）。
---

## Session 11（2026-10-26）P5：技术文档 PDF 也做成一条命令

### 交付物形态

docs/tech/ 七份 Markdown（封面 + 六章，35185 字符）→ npm run docs:pdf → docs/CrossExam-技术文档.pdf（26 页）。
章节按评分表组织：问题定义（25% 解题有效性）· 意图控制策略（20% 方法创新性）· 架构设计（15% 工程质量）
· 可复现性论证（25% 过程可复现）· 实测证据 · 局限与取舍。每个数字旁边都标着它的来源命令。

### 为什么整条渲染链路自己写（F26）

本机实测没有 pandoc、Python 的 markdown 包也不存在，而这份文档的读者是评委——
他们要在自己机器上一条命令重建它。多一个依赖就多一个复现失败点，于是写了 300 行的
tools/docs/md2html.mjs（只实现技术文档真正用到的十来种语法），再用系统自带的 Edge
打印成 PDF。顺带把「页数 ≤ 30」做成构建失败条件：正则读 PDF 的 /Count，超限即 exit 1。

自己写渲染器的代价是得自己承担它的 bug：测试写完立刻抓到一条——列表栈里只存了标签名，
判断写成 item.indent < 'ul'，永远是 false，于是嵌套列表被静默压平成同一层。
文档里当时没有嵌套列表，所以打印出来看不出来；这正是「测试先于排版发现」的例子。

### 排版收敛过程（34 页 → 26 页）

第一版 34 页超限，收敛路径：字号与行高（9.4pt / 1.55）· 表格 8.3pt 且只禁单行断行、不整表禁断
（break-inside: avoid 会把长表整体挪到下一页、前一页留一大片空白）· 表头 table-header-group 每页重复
· 封面单独渲染并占满第一页。

### 数字一致性（F27）

技术文档写「复现耗时 34.5 s」，README 写「约 40 秒」，两份都是实测、都对，但摆在一起就是矛盾。
重跑一次 npm run repro 拿到 33.9 s（clone 4.0 / install 14.4 / verify 13.1 / 跑完 0.4），
三处（README、tools/repro/README、技术文档 4.1.1 与 4.7）统一成同一个数，并注明同机多次实测落在 34–40 s。
教训：同一个事实写在两份文档里，就必须由同一次测量喂给两边，否则交付物自己会打自己的脸。

### 门禁

npm run verify exit 0：typecheck + 31 个测试文件 / 308 条断言 + 冒烟 9 项 + build。
npm run docs:pdf 26 页（上限 30）。PDF 逐页抽看：封面、第 3 页（流程图与判定表）、第 6 页（契约 JSON）、
第 17 页（第四章开头）、第 21 页（门禁与代码规模表）、第 26 页（结语）排版正常。

### 下一步

P5 剩余：演示视频脚本（含 ≥2 分钟 AI 协同过程复现）、Prompt 链快照刷新、发布清单。
---

## Session 12（2026-10-26）P5 收口：视频脚本、发布清单、Prompt 链刷新

### 交付物

| 产物 | 命令 / 位置 | 数字 |
| --- | --- | --- |
| 演示视频脚本 | `docs/video/script.md` | 七段分镜约 7 分 20 秒；AI 协同段 3:20–5:40 共 2 分 20 秒 |
| 发布清单 | `docs/release-checklist.md` | 五项提交物逐项对照；四项标为只有本人能决定 |
| Prompt 链快照 | `npm run export:prompt` | 11 份 / 4.9 MB；明文密钥 0 处，脱敏命中 5 类 |

### 视频脚本的关键取舍

赛题要求 5–8 分钟且 **≥2 分钟是 AI 协同过程复现**，所以脚本第四节（3:20–5:40）专门留给
四次真实迭代：证据锚定不信模型坐标（D7）· 用户给 Key 后真跑暴露的 claimId Bug（c8a6e90 / F23）·
并发追问撞出的唯一约束（schema v3 / D20）· 同进程测试全绿但真进程报 no such table（F11）。
第四节全部取材于 `docs/prompt-chain/` 的自动导出快照，不是事后补写的故事——这是「过程分」唯一可靠的做法。

另外在准备清单里写死一条：**录像时不要露出 API Key**（不要录 live 演示，必须录就先清屏、用 `.env` 而不是内联环境变量），
并且只用内置示例简历。这两个都是「录完才发现要重录」的类型。

### 交付物数字的一致性（F27 的落地）

技术文档里 292 条断言 / 20.90 kB CSS / 112 个提交都已经过期（现在是 308 / 21.75 kB / 120 余次）。
一次性把三份文档（README、技术文档、tools/repro/README）与代码规模表全部对齐到同一次测量；
提交数改成「120 余次」而不是精确值，因为每提交一次这个数字就过期一次。

### 门禁

npm run verify exit 0：typecheck + 31 个测试文件 / 308 条断言 + 冒烟 9 项 + build；
npm run docs:pdf 26 页（上限 30）；工作区干净，提交数 124。

### 仍然只能由本人完成的事

1. 建公开仓库并 push，把地址填回 README 的 `<仓库地址>` 占位；
2. 定 LICENSE 署名（README 已声明 MIT，但还缺文件）；
3. 按脚本录制 5–8 分钟演示视频；
4. 确认赛事缴费与参赛组别（选错组别无条件取消资格）。

---

## Session 13 · 界面点测：把每个功能真的点一遍（2026-10-26）

上一轮回答「测试是不是把每个功能都点过」时发现一个证据缺口：冒烟测试只打 HTTP 接口，
截图工具只出图，**没有一个东西真的在浏览器里点过按钮**。于是补了一个 `tools/ui-e2e/e2e.mjs`
（零依赖：Node 自带 fetch/WebSocket + 系统 Edge + CDP），自起服务与无头浏览器，
按十一个场景点完整条链路，最后打印 PASS/FAIL 与零控制台报错，红了退出码 1。

覆盖：空状态与灰按钮 · 浏览器里手打简历 · 回放模式缺卡带时的响亮报错 · 一键示例 ·
面试官面板增删与契约条数联动 · 跑完一场（卡片/判定/建议条数与服务端对齐）· 下载报告 ·
遥测与契约对账/展开 System Prompt · 清空 · 历史会话列出/载回/删除/清空 · 控制台零报错。
共 31 项断言，全部通过。`npm run e2e:ui` 可复跑；**故意不进 verify**（要浏览器、一两分钟）。

### 它抓到两个真缺陷（都改完了）

1. **面板顺序跟着点击历史走**（F28）：先取消 HR 再勾回来，面板数组就变成 `[tech, hiring_manager, hr]`，
   而追问编号、契约条数、提示词都按面板顺序生成——回放模式整盘卡带对不上。
   改为在 web 侧定义 `PANEL_ORDER` 并用 `nextPanel()` 归一化，集合语义不携带顺序。
2. **连点两次删除按钮**（F29）：第二次打在已删除的会话上，服务端如实回 404，控制台一行红。
   改为点下去先把那一行从本地列表摘掉，失败再拉回刷新。

两个都属于「接口是对的、界面没接上」，单元测试与冒烟测试都看不见。

### 门禁

npm run verify exit 0：typecheck + **31 个测试文件 / 310 条断言** + 冒烟 9 项 + build；
npm run e2e:ui 31/31 通过、控制台 0 报错；工作区干净。

### 教训

「每个功能都测过」这句话必须能被一条命令重放。补上这条命令之后，第一次跑就抓到两个缺陷——
说明此前的「测过」是接口层面的测过，不是产品层面的测过。
## Session 14 · P1-1 判定口径：把责任归属交回模型（2026-10-26）

用用户的真实简历（12 条主张 / 18 次追问）跑出来，判定几乎一边倒：修正前 5 条「无法回答」，
而模型的理由里写的却是「证据缺失」。核到根因是代码级收敛把「全体未答」一律改判，
吃掉了模型已经做对的判断（F31）。本轮的处置与验证：

### 改了什么

- verdict.ts：降级规则收窄为「模型判站得住、但整场没答上来 → 证据缺失」，理由文案同步改写；
- prompts.ts 的 VERDICT_SYSTEM：两档判据写成可判别的「责任在谁」——证据缺失 = 简历的错、
  无法回答 = 人的错，拿不准判证据缺失；
- scripted-demo.ts：演示里保留一个真·无法回答（自我评价那条，候选人明确承认举不出事例），
  其余走证据缺失，四种判定在离线演示里仍然齐全；
- demo-seed.ts：生成器清理旧指纹的孤儿卡带（F32），只删 model=scripted-demo 的那一批。

### 验证

- 真实简历 live A/B（同一份简历、同一个 JD、同机同日）：修正前 5 unanswerable / 5 unsupported / 2 solid，
  修正后 11 unsupported / 1 unanswerable，建议由 9 条变 12 条；
- 示例简历 live 重跑：10 条主张 / 18 次追问 / 20.0 s，判定 10 条证据缺失；
- 离线卡带重录：29 盘、两遍签名一致 df5664d4894c、判定 站得住 1 / 表述过度 1 / 证据缺失 2 / 无法回答 1；
- npm run verify exit 0：31 个测试文件 / 313 条断言 + 冒烟 9 项 + build。

### 代价（如实记录）

判定区分度下降：真实模型下这一场 10 条全是「证据缺失」。结构性的原因是求职者 Agent
只依据简历作答，说不出「我不会」。要恢复区分度，得先给它一个「承认不会」的表达方式（见 6.1 第 2 条）。

### 下一步

P1-2 思考可视化（接 deepseek-reasoner，把 reasoning 分片单独显示）✅ 见 Session 15、P1-3 报告导出 PDF/Word。
## Session 15 · P1-2 思考可视化：让界面真的多出一行斜体（2026-10-26）

赛题 UX 那条明写「流式、思考可视化」。流式在 Session 12 已经做完，思考这一半此前是空的：
`LlmClient.stream` 一直在解析 `reasoning_content`，但没有任何阶段用思考模型，界面上也就无思考可显示。

### 做了什么

- 装配层新增阶段路由 `withStageModels(inner, routes)`（packages/server/src/llm/routing.ts）：
  按 `req.purpose` 给请求带一个 `model`；默认只把 **verdict** 交给 `deepseek-reasoner`
  （`CROSSEXAM_REASONING_MODEL` / `CROSSEXAM_REASONING_STAGES` 可改）。五个阶段的编排代码一行没动。
- `LlmRequest.model` 与早先的 `channel` 一样**不参与卡带指纹**，所以换模型不必重录任何一盘离线卡带（ADR-0005）。
- 前端把分片按 `kind` 分成两路：`StreamBuffer` 里 `reasoning` 与 `text` 各自累加，
  左栏实时输出多一行斜体思考，徽章写「思考 + 输出」。
- 离线演示也要看得见：合成脚本（scripted-demo.ts）给 answer 与 verdict 写中文合成思考，
  写进卡带的 `response.reasoning`，回放客户端按 24 字软切吐成 reasoning 分片。
- 截图器新增 05-thinking.png（等 `[data-shot="live-reasoning"]` 有内容再拍），其余图整体改名到 06–11，共 11 张。

### 验证

- `npm run seed:demo`：29 盘卡带，15 个文件被改写（10 answer + 5 verdict），两遍自检签名一致 `428b82589a88`；
- 真机 live（`CROSSEXAM_REASONING_MODEL=deepseek-reasoner`，只路由 verdict）：10/10 项通过，
  **2355 片思考分片、8 路 `verdict:*` 通道、7412 片正文分片、`reasoningTokens`=2355、整场 22.7 s、无 fatal**；
- `npm run shots`：11 张截图、控制台 0 报错；
- `npm run verify` exit 0：32 个测试文件 / 323 条断言 + 冒烟 9 项 + build。

### 两条如实记录

- 模型给的思考文本通常是英文，界面上中英混排；**不翻译**（翻译等于我们替模型复述，思考就不再是它的思考）。
- 默认只路由 verdict 是刻意的：追问一轮要十几次调用，全交给思考模型会把一场从十几秒拉成几分钟。

### 下一步

P1-3 报告导出 PDF/Word；随后是真机可见浏览器逐功能点测（用用户的真实简历）、按方案 A 录演示视频、
补 LICENSE 与发布清单。

## Session 16（2026-10-26）P1-3：报告导出三种形态（P1 三项优化的第三项）

### 做了什么

- 新增 `packages/server/src/report-html.ts`：与 `report.ts` 吃同一个 `SessionView`，输出**自带打印样式**的 HTML
  （`@page A4`、判定徽章配色、`.claim/.probe/.advice` 不跨页断开、不引用任何外部资源）；`?print=1` 时注入 `window.print()`。
- 两条新接口：`GET /api/sessions/:id/report.html?print=1`（inline）与 `GET /api/sessions/:id/report.doc`（`application/msword` 附件）。
  服务端**不生成 PDF**：那要么带无头浏览器、要么引原生 PDF 库，都会破坏「十分钟复现」；PDF 由浏览器「另存为」得到（ADR-0006）。
- 界面头部原来的一个「下载报告」换成三个按钮：报告 .md / 报告 PDF（新窗口，自动弹打印）/ 报告 Word。
- 测试：server 新增 3 条（HTML 报告内容与 `window.print()` 的有无、`.doc` 的类型与附件名、未知会话 404），web 新增 3 条（三种网址形状与转义）。

### 验证

- `npm run verify` exit 0：typecheck + **33 个测试文件 / 329 条断言 / 4.2 s** + 冒烟 9 项 + build（vite 8.3.5 / 27 modules / CSS 21.86 kB / JS 266.60 kB gzip 83.17 kB）。
- 真机验收（`.tmp/report-check.mjs`，**12/12 PASS**）：服务端 HTML 经 Edge `--print-to-pdf` 得到 **438305 B / 6 页** PDF；
  真界面上三个按钮的 href 分别以 `/report.md`、`/report.html?print=1`、`/report.doc` 结尾；Markdown 仍含「一、主张与判定」。
- `npm run shots` 先补了一步拍报告页（`12-report.png`），**12 张截图、控制台 0 报错**。

### 三条如实记录

- Word 走的是「HTML + .doc 后缀 + application/msword」这条老路：可编辑、零依赖，但没有 `.docx` 的严格结构（复杂页眉页脚不会有）。
- PDF 的最终版式取决于浏览器（本机 Edge 打印为 6 页）；服务端负责的是内容与分页提示，不是像素级版式。
- 第一轮验收脚本报了 1 项 FAIL 与随后 1 项超时，查下去**两次都是脚本自己的错**（恒真的等待条件、从别的测试抄来的夹具问句），产品侧无缺陷；写进 findings F34。

### 下一步

真机可见浏览器逐功能点测（用用户的真实简历做样例）→ 方案 A 录演示视频 → 补 LICENSE 与发布清单。

## Session 17 · 2026-10-26 · 可见浏览器逐功能点测（真机，用真实简历）

**目标**：把「每个功能都点过一遍」从承诺变成可复核的记录——打开真实（可见）浏览器，用用户 2024 年的真实简历当样例，回放与联网各跑一遍。

### 做了什么

- 三个一次性脚本（在 .tmp，不入库）：`vis-lib.mjs`（找密钥 / 起服务 / 起可见 Edge / CDP 客户端 / PASS-FAIL 打点器）、`vis-part-a.mjs`（回放模式逐项）、`vis-part-b.mjs`（联网 + 真实简历）。
- **回放模式 46 项断言全过**：空状态四条机制、简历太短的中文报错（界面 + 接口 400）、一键示例（361 字 / 235 字）、五个面试官角色与人设、增删面试官时契约随之变化、慢放高亮、阶段时间线、实时输出逐字、思考行、五张主张卡片、判定条数与服务端一致、中文判定标签、代码收敛标注、改写建议、被锚定的主张被拦下、追问链与轮次、契约六行 + System Prompt + 「与运行时一致」、点引文右栏「聚焦 第 81–108 字」、遥测与「追问 10」、三种报告各真取一遍、重跑 409、未知接口 404、载回历史、删除、清空。**控制台 0 报错**。
- **联网 + 真实简历 18 项全过**：真实简历 1007 字（含 11 个 U+00A0）贴进界面即可跑；跑完 29–31 s；12 条主张全部锚定成功（11 条逐字 + 1 条归一化）；12 条判定；17–18 次追问 / 3 轮；12 条建议；界面思考行最长 221 字；报告 Markdown 16.4–17.7 K 字符。**控制台 0 报错**。
- 六个先前报 FAIL 的项全部查清是**脚本自己的时序问题**（拿「跑完没有」当判据太早、思考行只在运行中出现却被外部轮询、期望值从别的测试抄来），产品侧无缺陷；两条写进 findings F34/F35。

### 抓到的两个产品侧缺陷（都已修）

- **工具的跨进程等待没有超时**：可见浏览器下 `Page.captureScreenshot` 可以永不返回，连接与进程都还在，脚本永久卡住（第一遍 part A 真的挂了 11 分钟，只能按端口杀进程）。处置：截图器 `npm run shots` 与界面点测 `npm run e2e:ui` 的每条 CDP 命令加 20 秒超时——最坏情况是少一张图，而不是整轮没有结论。见 findings F35。
- **提示词里的编号重复**：VERDICT_SYSTEM 的纪律清单里有两个「4.」，而这段提示词正是界面上「System Prompt」按钮摊开给人看的内容。改成 4/5 之后，5 盘 verdict 卡带的指纹全变，必须重跑 `npm run seed:demo`（清理旧卡带 5 条，两遍签名仍是 `428b82589a88`）——漂移门禁按设计生效。见 findings F36。

### 验证

- `npm run verify` exit 0：typecheck + **33 个测试文件 / 329 条断言** + 冒烟 9 项 + build（vite 8.3.5 / 27 modules / CSS 21.86 kB / JS 266.60 kB gzip 83.17 kB）。
- `npm run e2e:ui` **33/33** 仍全过（加了 CDP 超时之后重跑）。
- 两轮真机点测：回放 46/46、联网 + 真实简历 18/18；两次都是控制台 0 报错。

### 下一步


## Session 47（2026-10-29）：CI 在 Ubuntu 上抓到 zstd 多帧解压的平台差异

**背景**：仓库推上 GitHub（https://github.com/yaoyuy/crossexam）后，Actions 的 gate job 在 `d0c65fc` 上红了一次，
失败点在 `tools/dsh-export/test/zstd-frames.test.mjs`。worker 的日志要鉴权，改用 check-run annotations 拿到断言原文。

**根因**：`zlib.zstdDecompressSync` 的行为依平台而异——Windows 解到第一帧末尾就停，Linux 会把后面拼接的帧一起解出来。
旧实现「对每个魔数偏移解 `subarray(offset)` 到末尾」因此在 Ubuntu 上把文本重复拼了好几遍，属真 Bug 而非测试写错（F100）。

**处置**：`tools/dsh-export/src/zstd-frames.mjs` 新增 `frameLength(buf, offset)`，按 RFC 8878 解析帧头与块头算出精确帧长，
只把这一帧的字节喂给解压器；测试里那条「单帧调用只能拿到第一帧」改成断言我们自己算出的帧长。
复核：53.7 MB / 21529 个魔数偏移的真实会话文件，新旧实现输出逐字节相同（21484 帧、45 个假魔数跳过）；
`npx vitest run tools/dsh-export` 41 条断言全过。

## Session 48（2026-10-29）：Prompt 链隐私审计——删 6 份、补脱敏、重写历史

**背景**：用户发现 GitHub 上的 Prompt 链里有「别的会话」，要求把已经传上去的每个文件逐个核查（m01504）。

**核查**：66 份快照 = 13 场会话，cwd 全是 `D:\CZB`。其中 64 份属本项目（主开发会话 52 份分片、P16 四个子会话 6 份、
岗位模板库子会话 3 份、抢救会话 4 份）；4 份与作品无关（另一场比赛的报名咨询 064164e3、课程实验报告改写
4c3a1418 / 63549710 / 11702f2d）；2 份是 0 提问的空壳。另在 5 处快照里查到真实姓名 / 手机号 / QQ 邮箱 / 籍贯。

**处置**：导出器补 `--exclude-file` / `--redact-file` 两个参数、`phone` / `idcard` / `email` 三条规则与本地词表
逐字替换（`.redact-local.txt`，已 gitignore）；删 6 个文件后重导 → 64 份（58 份分片，约 26.5 MB）、9 场会话，
五个关键词 `git grep` 全部 CLEAN。视频 b6 段的「66 份」同步改成「64 份（58 份分片）」并重录该段
（710 帧 / 44.4 秒），成片重拼 45.7 MB / 7 分 22 秒。历史用 git plumbing 逐提交重写（两遍：第一遍只动 `docs/prompt-chain/` 下的 blob 与那 6 个路径；第二遍扫全仓库 blob 时发现 `findings.md` 的旧版本里也有 QQ 邮箱，又补了一遍——两遍合计 394 个提交、131 个 blob 重写，HEAD 的树逐字节不变），`v0.1.0` 的 tag 跟着挪到新 HEAD。强推后从远端 `git clone --bare` 复核：2393 个 blob、5 个关键词 0 命中、0 个被删路径。

**门禁**：`npm run verify` exit 0——73 个测试文件 / 765 条断言、9 项冒烟、56 modules、14 项性能预算全绿
（起服 392 ms、健康检查 4 ms、整场回放 88 ms、JS gzip 121 KB / 预算 128 KB）。

**教训**：整目录导出等于把工作目录里的一切都交出去。导入前逐一判定会话去留，比事后重写 160 多个提交便宜得多（F101）。

## Session 49（2026-11-08）：赛场第 6/7 栏——作品介绍文档成 PDF

**背景**：用户贴出赛场表单两栏（m02762）：第 6 栏「作品介绍文档」最多 1 个文件、单文件 100MB 以内，要求七项
（项目详情与使用方式 / 亮点 / AI 测试技术落地使用情况 / 关键技术 / 图片 / 是否发表或获奖 / 是否基于其他项目优化）；
第 7 栏「演示视频地址」必须传到 B 站、抖音等公开视频平台，**严禁百度网盘链接**。

**做法**：正文 `docs/submission/作品介绍.md`（8.4k 字符，七节序号与平台七条逐一对应，外加「要求对照表」与附录交付物链接），
六张图全部来自 `npm run shots` 自动生成的 `docs/screenshots/*.png`；构建器 `tools/docs/build-intro.mjs` 复用
`md2html.mjs`，自带 CSS、页脚文字与页数上限（18 页），用 `<!-- cover-end -->` 与 `<!-- toc-end -->` 两个注释标记
切出「封面 / 要求对照表 / 正文」三段。产物 9 页 / 1,538 KB，一条命令重建（`npm run docs:intro`）。

**踩坑**：① 生成 markdown 时给行内代码的反引号多写了一层反斜杠，PDF 里 54 处 `\`…\`` 直接印出来，用脚本批量替换掉；
② 浏览器候选路径按 Windows 习惯（单反斜杠）写进 JS 字符串，`\P` / `\M` / `\E` / `\A` 被当转义吞掉，构建报
「找不到 Edge/Chrome」，改成正斜杠；③ 封面只占半页、下面全空，把「本文件与评审要求的对照」表挪到封面页，
正文从第一节开始——评委第一眼就能对上号。

**门禁**：`npm run verify` exit 0——73 个测试文件 / 767 条断言、9 项冒烟、56 modules、CSS 48.26 kB（gzip 9.28）、
JS 416.59 kB（gzip 124.98）、14 项性能预算全绿（起服 432 ms、回放 119 ms、打包 22 KB、报告 7750 字符、JS gzip 121 KB）。
界面未改，未跑 `e2e:ui`（截图源文件也未动）。

**下一步（只有参赛者本人能做）**：第 6 栏上传该 PDF；第 7 栏把视频传到 B 站等公开平台后填链接。

## Session 50（2026-11-08）：演示视频重烧——逐句字幕、段长跟旁白走

**背景**：用户（m02954）看完成片只指出一件事：「你视频的字幕跟说的话没有对上」。准备上传 B 站，
还没有上传，所以还来得及换片。

**根因两条**：① 每段只有一个 `caption`，一段几十秒里字幕永远那句总结；② b6–b11 录制帧比旁白长，
`segment = max(span+0.5, audio+0.9)` 把段长撑长，尾巴纯静音（b6 尾段 36–44 s mean_volume −91.0 dB，
全片约 75 秒干等）。

**做法**：新增 `tools/video/subtitles.mjs`（切句 / 切显示条 / 算 ASS）与 `cues.mjs`（读逐片音频真实时长
→ 按字重分配 → 生成 `captions/<beat>.ass`，片数与切句数不符就抛错）；`build.mjs` 改用 `subtitles` 滤镜烧 ASS，
段长改成 `audioDur + 1.0`、帧按 `scale = min(1, (segment−0.35)/span)` 压快并封顶 1.3 倍速（`MIN_SCALE = 0.77`）。
字幕 141 条初稿 → **99 条**（b1 12 / b2 9 / b3 8 / b4 12 / b5 6 / b6 8 / b7 12 / b8 10 / b9 6 / b10 11 / b11 5），
最长 25 字、仅 1 条短于 1 秒。

**门禁与实测**：`npm run verify` 全绿（73 文件 / 767 条断言、9 冒烟、56 modules、CSS 48.26 kB gzip 9.28、
JS 416.59 kB gzip 124.98、14 项预算）；成片 **6:22.02 / 43,617,035 B（41.6 MB）/ 1920×1080 / 30 fps**，
sha256 `aea5bed80e16af33ac2b6bf1735bb3dce938a42d303ea77776cca3421b5a3f65`；AI 协同段（b6–b9）
35.2+38.6+33.7+25.9 = **133.4 s = 2 分 13 秒**；逐段 46.8 / 38.9 / 31.6 / 47.0 / 23.0 / 35.2 / 38.6 / 33.7 / 25.9 / 38.8 / 22.4 s；
`silencedetect` 只剩两段 3.4 s / 3.8 s（段间停顿），抽帧 200 / 240 / 300 / 375 s 目视核对字幕与旁白逐字一致。
文档数字按 F93 一次全改（README / task_plan / release-checklist / submission CHECKLIST / feature-candidates /
作品介绍 / tools/video/README / script.md / preflight.md），并重出作品介绍 PDF。

**踩坑**：ASCII 句号进断句符把「2.4 秒」切成「2.」+「4 秒」；硬切切出只含「，」的条；`ffmpeg -i` 抓逐片
Duration 在短片子上写 stdout 且 exit 1（改用 PCM 字节数 / 48000）。

## Session 51（2026-11-08）：评审团六方评审 + 验收脚本入库、文档数字收敛

**背景**：作品进入提交前最后一次自查。评审按赛题五个评分维度分开复查，结论是「功能与证据密度够，
但『证据在不在评委手里』这一栏有硬伤」。本轮先修不涉及产品行为的两类问题：验收脚本没入库、文档数字口径不一。

**一、验收脚本入库（`.tmp` → `tools/accept/`）**：`docs/tech/05-evidence.md` 自述 122 项验收证据，
脚本却住在 `.tmp/`（`git ls-files .tmp` = 0 行），评委复不出来。搬成三个可移植脚本 + 两个共享库：
`lib/accept.mjs`（端口/临时目录/浏览器探测/进程回收/`Recorder` 记账/`startServer`）、`lib/cdp.mjs`（无头 CDP：
`evalJs`/`waitFor`/`shot`/`close`）、`api-matrix.mjs`（**78 项**）、`report-check.mjs`（**12 项**）、
`live-accept.mjs`（**32 项**）；`package.json` 追加 `accept` / `accept:api` / `accept:report` / `accept:live`。
去掉全部硬编码本机路径（端口默认现找空端口、临时库落 `os.tmpdir()`、浏览器按候选清单探测），Key 只从
`LLM_API_KEY` 读——顺带删掉旧联网脚本里从 DSH 会话日志正则捞 `sk-…` 的 `findKey()`（那是把本机密钥
搬进验收脚本，改完无 Key 时**整脚本打印 32 行 SKIPPED 并退出 0**，不许静默通过）。

**搬进来第一次跑就抓到 10 项过期断言**（详见 F104）：usage 2267 → 4120、事件 18 → 24、`?from=10` 续传
8 → 14、账本 29 → 33、报告 4 节 → 6 节、外加一条 JD 太短撞上 `REQUIREMENT_LIMITS.jdMinChars = 40` 的新校验。
改的是脚本里的期望值（当前值从接口读），产品代码一行没动。

**二、文档数字收敛**：断言 765 → **767**（`npm run verify` 实测 73 文件 / 767 条；历史批次记录与
`docs/prompt-chain/` 快照按 F93 的规矩不回填）；`docs/tech/05-evidence.md` 的 5.3 / 5.5.5 / 5.7 改写成
真实路径与真实命令（`.tmp/api-matrix.mjs` → `npm run accept:api`，附实测 78 PASS / 0 FAIL / 1.6 秒；
5.5.5 的真实简历路径改成 `CROSSEXAM_ACCEPT_RESUME`，隐私数据不进仓库）；`docs/tech/04-reproducibility.md`
的 token 行明确标注为**估算**并给出卡带按字符折半的口径，表后补一段说明哪一行不是实测；
`task_plan.md` 的交付物表「演示视频」⬜ → ✅（与 P18 一致）、P14 的「只剩演示视频」一并改掉。

**实测数字（本机真跑）**：`npm run accept:api` **78 PASS / 0 FAIL / 0 SKIP（real 1.556 s）**；
`npm run accept:report` **12 PASS / 0 FAIL / 0 SKIP（real 5.412 s）**；`npm run accept`（两条串联）
**90 项全绿（real 8.677 s）**；无浏览器时 report-check `PASS 8 / SKIP 4`（exit 0），
`CROSSEXAM_ACCEPT_STRICT=1` 时按失败退出 1；无 dist 时 api-matrix `PASS 73 / SKIP 5`（理由写明「先跑 npm run build」）；
`node tools/accept/live-accept.mjs` 无 Key → `SKIPPED：32 项整体跳过`（exit 0）。
`git rev-list --count HEAD` = **402**（文档里的「400 余次」与之一致，未改）。

**本轮没做**：联网 32 项没有 Key，只验证了「正确跳过」，真机结论仍是 2026-10-28 那次；
截图张数（30）与界面点测项数（177/178）等 T4 加完窄屏截图与断言后再统一（本轮刻意不动这两个数字）；
成片 b10 的旁白与画面里仍是「765」（`tools/video/lines.mjs` / `pages.mjs`），三份视频文档已注明「成片录于 765」。


## Session 52（2026-11-08）：评审团评审后的修复轮（P19）

六方只读评审给出加权 **83.75 ≈ 84/100**（红队独立判 78）与 P1/P2/P3 修复清单，用户一句「做，全部修复」后
全部执行完毕。六个工作流并行：Lead（门禁与全局清扫）+ 队友 `fix-gates` / `fix-replay` + 子智能体
`fix-a11y` / `fix-web` / `fix-accept` / `fix-intent`（Team 成员上限 8，四个只读评审占着名额，
所以四个工作流只能走 `subagent`——它们不在 `list_agents` 里，中途无法 `send_message` 追加约束）。

**交付**：Node 门槛 22.5 → **22.18.0** + 服务默认只绑 `127.0.0.1`（ADR-0031）；
`POST /api/preflight` 预检 + 兜底合成（默认 `synth`、`strict` 可关）且恒带 `synthetic` 计数（ADR-0032）；
契约③④ 与「禁止升格」升级为程序闸门（ADR-0033）；50 处小字换 `ink-400` + 四个弹层 Esc / 焦点管理（ADR-0034）；
三栏断点降到 1024；`.tmp` 三个验收脚本搬进 `tools/accept/` 并接 `npm run accept`。

**实测**（`npm run verify && npm run e2e:ui && npm run shots && npm run accept`，exit 0）：
77 个测试文件 / **820** 条断言 · 冒烟 9 项 · 构建 58 modules（CSS 48.97 kB / JS 430.39 kB，gzip 129.67）·
预算 14 项全绿（前端 JS gzip 126 KB / 预算 128 KB，**只剩 2 KB 余量**）· `e2e:ui` **187/187** ·
`shots` **36 张** · `accept` **90 项全绿**（78 + 12）· 复现 99.3 s（区间 34–157 s）。

**教训**：新功能要配断言（`run-error.test.ts` 9 例、意图闸门 45 例），
否则「说清楚了但没人量」——评审里两条最重的扣分点都是这么来的。

**没做 / 留给下一轮**：视频画面与旁白里的旧数字（765 断言 / 177 项点测 / 86.6 秒）不重录，三份视频文档已注明画面时点；
作者邮箱换 GitHub noreply 的历史重写按计划留到最后一步；提交包与两份 PDF 待重出。

**已知不完美**：1024 宽的中栏只有 336px（把右栏从 430 收窄到 520 会把中栏压到 ~340，取舍后保留 430）；
兜底判定的 verdict 一律 `unsupported`（只敢说证据不足）；兜底合成默认不落盘（保护简历隐私），
所以 `fixtures/llm` 仍是 149 盘、评委看到的默认演示与之前一致；既有的 400/404 参数校验错仍是 `{error}` 形态。

## Session 53（2026-11-28）：国赛二期全维度升级与全量文档同步（`feat/national-v2`）

**分支基线与演进链路**：完整保留省赛提交基线 `main`（412 提交）与只读标签 `v0.1.0-provincial-backup`，在 `feat/national-v2` 分支完成省赛→国赛二次演进（当前 HEAD 共 436 次提交）。

**核心能力落地**：

1. **内容库 20 行业扩容与按需分片**：保留原有 12 行业 × 36 岗位模板兼容 149 盘离线卡带，新增扩容至 **20 行业 × 8 岗位 = 160 岗位 × 1600 条三层话术**（`packages/shared/src/catalog/shards/*.json`），服务端通过 `/api/catalog/*` 按行业分片按需加载，前端 JS 零分片膨胀。
2. **四大 P0 确定性规则引擎**：在 `packages/shared/src/` 落地 `calibration.ts`（三档职级校招/社招/资深与压力模式校准）、`discreteRubric.ts`（离散三维 Rubric 评估，严格区分 `null` 未提及 / `unknown` 证据不足 / `strong` 证据充分）、`jdRiskEngine.ts`（8 类 64 条 JD 黑话风险三元组：黑话信号 + 风险解读 + 反问核验话术）与 `factGuard.ts`（指标主语防偷换与单位等价换算护栏，拦截偷换主语/虚增数量级）。
3. **四大 P1/P2 求职协同工具台与 SQLite v12**：新增 `companyBoard.ts`（目标公司与批量 JD 看板）、`resumeDag.ts`（DAG 主干-一岗一版落后提醒）、`weaknessBook.ts`（错题本闯关）与 `bankCodec.ts`（自定义题库 JSON/MD 双向导入导出）；存储层演进至 **SQLite v12**（收藏夹、看板、错题本与一键备份恢复）。
4. **Apple HIG 浅色暖白一体工作台重构**：严格对齐 Apple HIG 规范——Liquid Glass 仅限控制/导航层、非模态右侧 Inspector 抽屉浏览 160 岗位、顶栏唯一导出 Popover、`⌘K` 命令面板秒搜 160 岗位、WCAG AA `≥4.5:1`、取消瞬逝 Toast 改用原位确认。
5. **零依赖离线评测基准**：新增 `npm run eval`（`tools/eval/run-eval.mjs`），以 40 条黄金样例对 JD 黑话检测、FactGuard 防偷换、离散 Rubric 评估与 160 岗位分片检索 4 大任务进行离线定量评测，**全项指标均达 1.0000**（48 ms）。

**实测口径**：
- `npm run test`：**87 个测试文件 / 947 条断言**（shared 24 / server 35 / web 21 / tools 7）；
- `npm run smoke`：9/9；`npm run budget`：15/15；`npm run e2e:ui`：**192 项**（0 console error/warn）；
- `npm run eval`：40 样例 / 4 大任务全 1.0000（48 ms）；`npm run stats`：源码 50,470 行 / 测试 16,269 行（`index.css` 1,230 行）；
- 全量文档与双 PDF 同步更新并经 `npm run check:docs -- --strict` 校验通过。
