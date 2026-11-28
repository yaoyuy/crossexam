# Gemini v2.0 协同快照：二期工作台拓展、离线评测与水合 Bug 排查

| 项 | 值 |
| --- | --- |
| 会话 ID | `gemini-v2-20261128-p1-workspace-eval-hydration` |
| 工作目录 | `D:\CZB` |
| 模型 | Google Gemini (v2.0 协同迭代) |
| 起始时间 | 2026-11-28 16:22:00 |
| 结束时间 | 2026-11-28 17:10:00 |
| 真人提问 | 4 次 |
| 关联提交 | `36bf28e`、`b4b3499`、`b211683`、`d807d0d`、`f374375`、`1252297` |
| 脱敏状态 | 已完成脱敏校验（无真实姓名、院校、API Key 或敏感凭据） |

---

## Turn 1  <sub>2026-11-28 16:22:15</sub>

### 👤 用户提问

继续推进二期高频求职工作台，把多公司投递管理、错题复盘和自定义题库打通：
1. `companyBoard.ts` + `resumeDag.ts`：目标公司批量 JD 看板，并把「主干简历 → 定制分支简历」建成 DAG（有向无环图），主干修改时自动标出受影响的定制分支；
2. `weaknessBook.ts`：错题本 / 薄弱项闯关引擎，按薄弱维度归档并追踪掌握进度；
3. `bankCodec.ts`：自定义题库支持标准 JSON / Markdown 双向导入导出与防注入校验；
4. 全部放进 `packages/shared` 写纯函数引擎并配齐单元测试。

### 🤖 AI 回复

已完成二期四大核心共享引擎及 698 行单元测试（提交 `36bf28e`）：

- **`packages/shared/src/companyBoard.ts`**：定义多公司投递状态机（待投递 / 笔试 / 一面 / 终面 / Offer / 复盘归档）、批量 JD 风险聚合与优先级排序；
- **`packages/shared/src/resumeDag.ts`**：实现主干简历与多份公司定制分支的 DAG 依赖图，支持节点拓扑校验、版本哈希比对与主干变更后的脏分支提醒；
- **`packages/shared/src/weaknessBook.ts`**：构建错题本闯关状态机（待攻克 / 演练中 / 已掌握），支持从质询结论一键沉淀薄弱项并记录复练轨迹；
- **`packages/shared/src/bankCodec.ts`**：实现自定义题库的 JSON 与 Markdown 双向编解码器，对非法结构、超长文本与危险字段做确定性拒绝；
- **`packages/shared/test/p1Engines.test.ts`**：覆盖 DAG 环检测、看板状态迁移、薄弱项升级与题库编解码往返一致性，全部通过。

---

## Turn 2  <sub>2026-11-28 16:36:42</sub>

### 👤 用户提问

工程可信度不能只靠口头描述：新增一个零第三方依赖的离线确定性评测基准 `npm run eval`，放 40 条黄金样例覆盖 JD 排雷、事实护栏、离散量表、置信度校准等确定性引擎，输出可复现的 Precision / Recall / F1 与全项通过率，并把评测摘要接到后端 API 和前端 `GateLabPage` 里。同时把 SQLite 升到 v12，用 `user_kv_store` 统一承接二期工作台状态与快照导入/恢复。

### 🤖 AI 回复

已完成 40 样例离线基准评测与服务端 v12 持久化闭环（提交 `b4b3499`、`b211683`、`d807d0d`）：

1. **零依赖 40 样例离线评测基准（提交 `b4b3499`）**：
   - 新增 `tools/eval/golden-dataset.json`（40 条脱敏黄金样例）与 `tools/eval/run-eval.mjs`，在 `package.json` 注册 `npm run eval`；
   - 实测运行零网络依赖、毫秒级完成，JD 风险检测、事实护栏拦截、离散量表映射与校准指标均达到 **`1.0000`**。
2. **服务端 SQLite v12 `user_kv_store` 与评测摘要 API（提交 `b211683`）**：
   - 在 `packages/server/src/store/schema.ts` 将数据库平滑迁移至 v12，新增 `user_kv_store` 表统一持久化公司看板、简历 DAG、薄弱项错题本与自定义题库；
   - 在 `packages/server/src/http/app.ts` 暴露工作台读写、全量快照导出/恢复以及离线评测摘要接口，并补充 `workspace-p1.test.ts`（408 行）接口单测。
3. **前端四大二期工作台页面（提交 `d807d0d`）**：
   - 落地 `CompanyBoardPage.tsx`（公司批量 JD 看板 + 主干简历 DAG 同步）、`WeaknessBookPage.tsx`（错题本闯关）、`GateLabPage.tsx`（实时展示 40 样例离线评测大盘与单条用例回放）、`PlaybooksPage.tsx`（接入 `bankCodec` 自定义题库导入导出）以及 `SettingsPage.tsx`（本地 SQLite 快照备份与恢复）。

---

## Turn 3  <sub>2026-11-28 16:51:10</sub>

### 👤 用户提问

跑 `npm run e2e:ui` 验证新建的 `CompanyBoardPage`、`WeaknessBookPage` 和 `GateLabPage` 时，公司看板在刷新页面后出现偶发状态被空数组覆盖的现象，排查一下是不是初始水合（hydration）竞态导致的。

### 🤖 AI 回复

已通过 E2E 复现并定位 `CompanyBoardPage.tsx` 的初始水合竞态 Bug，修复过程如下：

- **根因定位**：
  - `CompanyBoardPage.tsx` 挂载时同时触发两个异步副作用：一是向服务端 `GET /api/workspace/kv/company-board` 拉取已持久化的看板与简历 DAG 状态，二是监听本地 `boardState` 变化自动回写 `PUT /api/workspace/kv/company-board`；
  - 当首屏渲染使用默认空初始态（`[]`）且回写 `useEffect` 未等待远端拉取完成标志（`hydratedRef`）时，首次渲染的空状态会抢在 `GET` 响应返回前发出 `PUT`，把服务端已保存的真实看板数据覆盖为空数组。
- **修复方案**：
  1. 在 `CompanyBoardPage.tsx` 引入显式水合门控状态（`hydrated`），仅在首次 `GET` 完整落盘并校验版本后才允许自动保存副作用触发 `PUT`；
  2. 对用户在水合完成前后的状态变更增加防抖与取消令牌（`AbortController`），避免切换路由时旧请求回写污染新状态；
  3. 在 `tools/ui-e2e/e2e.mjs` 中补充「新增公司卡片 → 刷新整页 → 断言数据仍完整保留」的回归用例（提交 `f374375`）。
- **验证结果**：
  - 连续重跑 `npm run e2e:ui` 与 `npm run verify` 均 100% 通过，水合覆盖竞态彻底消除。

---

## Turn 4  <sub>2026-11-28 17:01:25</sub>

### 👤 用户提问

把二期工作台、离线评测结果、36 张新版截图和文档口径全部同步更新，并跑一遍 `npm run check:docs -- --strict` 确认没有口径漂移。

### 🤖 AI 回复

已完成二期文档口径、36 张界面截图与进度日志的全量同步（提交 `1252297`）：

- 刷新 `docs/screenshots/` 下 36 张最新界面截图，同步更新 `README.md`、`docs/tech/00-cover.md`、`02-intent-control.md`、`03-architecture.md`、`04-reproducibility.md`、`05-evidence.md`、`06-limits.md`、`docs/submission/作品介绍.md`、`docs/video/script.md`、`teleprompter.md` 与 `progress.md`；
- 重编技术文档与作品介绍双份 PDF；
- 执行 `npm run check:docs -- --strict` 返回 exit 0，无任何口径漂移或断链。
