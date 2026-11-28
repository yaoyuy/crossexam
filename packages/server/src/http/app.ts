/**
 * HTTP 层：一个会话从创建、开跑到读结果的全部接口，追问过程用 SSE 直播。
 *
 * 三条刻意的取舍：
 *   1. 跑沙盘是 POST + SSE 而不是 WebSocket：单向推送用不上双向，
 *      而且 SSE 自带 last-event-id 语义，重连按 seq 续传是协议里写好的。
 *   2. 同一份提示词与预算在三种模式下完全一致——HTTP 层不参与决策，
 *      它只负责把事件搬给前端，把结果交给报告渲染。
 *   3. 每个事件都先落库再推送：前端崩了、刷新了，过程也还在，
 *      这正是"过程可复现"这个评分维度要的东西。
 */

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  DEFAULT_BUDGET,
  DEFAULT_DIFFICULTY,
  DEFAULT_REWRITE_STYLE,
  DIFFICULTIES,
  JOB_TEMPLATES,
  REWRITE_STYLES,
  TEMPLATE_INDUSTRIES,
  TEMPLATE_LIMITS,
  analyzeJdRisks,
  auditResumeFacts,
  budgetOf,
  contractDigest,
  customInterviewerId,
  difficultyOf,
  difficultyViews,
  evaluateDiscreteRubric,
  getCalibrationProfile,
  interviewerDraftSchema,
  isDifficulty,
  isRewriteStyle,
  jdDigest,
  jdIdOf,
  jdProblems,
  jdTitleOf,
  normalizeJdText,
  rewriteStyleOf,
  rewriteStyleViews,
  renderSystemPrompt,
  shortHash,
  templateById,
  templateDigest,
} from '@crossexam/shared';
import type { Difficulty, IntentContract, InterviewerDraft, JobDescription, RewriteStyle } from '@crossexam/shared';
import { getCatalogIndex, getIndustryShard, getRoleById } from '../catalog/loader.ts';
import { DEMO_JD, DEMO_RESUME, DEMO_TITLE } from '../demo-content.ts';
import {
  PROVIDER_PRESETS,
  clearRuntimeLlmConfig,
  createLlmClient,
  createReplayClient,
  defaultCassetteDir,
  describeClient,
  effectiveLlmConfig,
  isValidHttpUrl,
  listLiveModels,
  LlmError,
  LLM_MODES,
  MODE_LABEL,
  providerPresetById,
  publicLlmConfigStatus,
  resolveLiveConfig,
  setRuntimeLlmConfig,
} from '../llm/index.ts';
import type { ProviderId } from '../llm/index.ts';
import { evaluatePracticeAnswer } from '../practice.ts';
import { createSynthesizingClient, syntheticTallyOf } from '../llm/synth-demo.ts';
import type { SyntheticTally } from '../llm/synth-demo.ts';
import type { LlmClient, LlmMode } from '../llm/types.ts';
import { assembleSession, metaPanelIds, runAndPersist, viewsOfContracts } from '../pipeline.ts';
import type { SessionView } from '../pipeline.ts';
import { extractResumeFromFile, ImportError, IMPORT_ACCEPT } from '../import/index.ts';
import type { ImportErrorCode } from '../import/index.ts';
import { compareSessions } from '../compare.ts';
import { overviewSessions } from '../overview.ts';
import { growthChainOf } from '../growth.ts';
import { tailorFor } from '../tailor.ts';
import { renderReport, reportFileName } from '../report.ts';
import { renderReportHtml, reportDocxFileName, reportHtmlFileName } from '../report-html.ts';
import { bundleFileName, renderBundleHtml } from '../bundle.ts';
import { ledgerFileName, ledgerSheets } from '../ledger.ts';
import { markdownParagraphs, writeDocx } from '../docx.ts';
import { writeXlsx } from '../xlsx.ts';
import {
  renderResumeDocx,
  renderResumeHtml,
  resumeDocxFileName,
  resumeHtmlFileName,
  resumeTextFileName,
  tailoredDocxFileName,
  tailoredHtmlFileName,
  tailoredTextFileName,
} from '../resume-export.ts';
import { acceptRevisions, discardRevisions, removeSupplementFor, revisedOf, saveSupplementFor } from '../revisions.ts';
import {
  deleteInterviewer,
  deleteSession,
  getFavorites,
  getInterviewer,
  getKvValue,
  getSession,
  insertJds,
  insertSession,
  listEvents,
  listInterviewers,
  listSessions,
  llmStats,
  saveFavorites,
  saveInterviewer,
  setKvValue,
  withTransaction,
} from '../store/index.ts';
import type { Db, InterviewerRow } from '../store/index.ts';
import { runSession } from '../orchestrator/run.ts';
import type { RunSessionResult } from '../orchestrator/run.ts';
import { PRESET_ROLES, budgetView, isPresetRole, normalizePanelIds, presetContracts, resolvePanel } from '../orchestrator/panel.ts';
import { bundleOf, localOutcome, optimizeDraft } from '../orchestrator/optimize.ts';
import type { DraftOutcome } from '../orchestrator/optimize.ts';

/** 简历短于这个长度就没法抽出可被追问的主张，与其跑一盘空的不如直接说清楚 */
const MIN_RESUME_CHARS = 30;
/** 简历超过这个长度容易撑爆提示词与内存，直接拒绝并提示精简 */
export const MAX_RESUME_CHARS = 50_000;
/** 请求体大小保护：文件导入 9 MB，其余 JSON 写入接口 1 MB */
const MAX_IMPORT_BODY_BYTES = 9 * 1024 * 1024;
const MAX_JSON_BODY_BYTES = 1 * 1024 * 1024;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** 进程内并发运行互斥锁：同一 sessionId 同一时间只允许跑一场 */
const runningSessions = new Set<string>();

function isAllowedLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' || url.origin !== origin) return false;
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * 离线卡带不够用时，给用户的两条出路。
 * 为什么写成常量：预检、运行失败、报告三处必须说同一句话，散着写迟早有一处还留着上一版的说法。
 * 开发者那条路（重新录卡带）放进括号里——它不是用户该做的第一步。
 */
const OFFLINE_EXITS =
  '这台机器现在是离线回放模式（不联网）：可以改用演示简历跑一遍（仓库里的卡带就是按它录的），或者配上 API Key 走真实模型。';

/**
 * 建档输入的规范化结果：POST /api/sessions 与 POST /api/preflight 用的是同一份。
 * 两个接口共用它，才会出现「预检说能跑、建档却被打回」以外的第三种情况——没有。
 */
interface Intake {
  useDemo: boolean;
  resumeText: string;
  jobTitle: string;
  jds: JobDescription[];
  mode: LlmMode;
  wantedModel: string;
  difficulty: Difficulty;
  style: RewriteStyle;
  resolved: ReturnType<typeof resolvePanel>;
  parentSessionId: string | null;
}
const IMPORT_FIELD = 'file';

/** 导入失败时给哪个状态码：太大是 413，格式不收是 415，内容是空的/认不出来是 422。 */
function importStatus(code: ImportErrorCode): 413 | 415 | 422 {
  if (code === 'too-large') return 413;
  if (code === 'unsupported' || code === 'legacy-doc') return 415;
  return 422;
}
/** 自定义面试官 id 前缀，与 shared 里的 CUSTOM_ID_PREFIX 同口径（这里是路由层的兜底判断） */
const CUSTOM_PREFIX = 'custom-';
/** 保存到库里的自定义面试官上限：再多也不方便在一屏里挑 */
const MAX_INTERVIEWERS = 40;

export interface AppOptions {
  db: Db;
  /** 不传就按 CROSSEXAM_MODE 现造一个；测试与离线演示都靠这个注入 */
  client?: LlmClient;
  model?: string;
  cassetteDir?: string;
  /** 阶段 → 模型 的路由；原样透给 /api/health，让界面能说明「谁在思考」 */
  reasoning?: Record<string, string>;
  /**
   * 同时上场的面试官数量上限（PANEL_SIZE）。只做截断，不负责挑选：
   * 面板组成仍由请求的 ?panel= 或 DEFAULT_PANEL 决定。不传则不设上限。
   */
  panelSize?: number;
  /**
   * 按「这一场选的模式与模型」现造客户端。会话行是单一事实来源：
   * 同一份库里可以既有回放跑过的老会话、又有联网跑的新会话，重跑谁的都按它自己记的模式来。
   */
  clientFactory?: (mode: LlmMode, model: string) => LlmClient;
  /** 工程评测脚本路径（默认指向仓库根目录下 tools/eval/run-eval.mjs），测试可注入覆盖 */
  evalScriptPath?: string;
}

const execFileAsync = promisify(execFile);
const DEFAULT_EVAL_SCRIPT_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../tools/eval/run-eval.mjs',
);
const EVAL_CACHE_TTL_MS = 5 * 60 * 1000;
const WORKSPACE_NAMESPACE = 'workspace';

type WorkspacePayload = Record<string, unknown>;

const DEFAULT_COMPANIES_STATE: WorkspacePayload = {
  companies: [],
  branches: [],
  activeCompanyId: null,
};

const DEFAULT_WEAKNESSES_STATE: WorkspacePayload = {
  items: [],
};

const DEFAULT_CUSTOM_BANK_STATE: WorkspacePayload = {
  items: [],
  roles: [],
  scripts: [],
};

function stripUpdatedAt(record: WorkspacePayload): WorkspacePayload {
  const { updatedAt: _ignored, ...rest } = record;
  return rest;
}

function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * JD 标题的兜底：调用方没填标题时取正文第一行非空文本。
 * JD 正文的第一行通常就是岗位名，比界面上一律显示「岗位 1」有用得多。
 */
function firstLineOf(text: string): string {
  for (const line of text.split(String.fromCharCode(10))) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

/**
 * 请求里带的运行模式。写错的值明确拒绝（返回 null），不做「猜一个最接近的」——
 * 猜错的代价是用户以为在联网，实际跑的是回放。
 */
function modeField(value: unknown): LlmMode | null | undefined {
  const text = textField(value).toLowerCase();
  if (text === '') return undefined;
  return text === 'replay' || text === 'live' || text === 'record' ? (text as LlmMode) : null;
}

/**
 * 联网是否就绪：优先读取进程内存临时导入的模型配置，未设置时回退 .env 环境变量。
 * 本地免 Key 端点（如 Ollama / vLLM）不需要 API Key 也可就绪。
 */
function liveReadiness(): {
  ready: boolean;
  missing: string[];
  source: 'runtime' | 'env' | 'none';
  providerId: ProviderId | null;
  model: string;
} {
  const status = publicLlmConfigStatus();
  return {
    ready: status.ready,
    missing: status.missing,
    source: status.source,
    providerId: status.providerId,
    model: status.model,
  };
}

function numberField(value: unknown): number | undefined {
  const text = textField(value);
  if (text === '') return undefined;
  const num = Number(text);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * 把 ?panel=tech,hr 或请求体里的 interviewers 数组拆成 id 列表。
 * 这里**只拆不判**：认不认得出来由 resolvePanel 查库决定，
 * 否则自定义面试官（custom-xxx）会被这张白名单直接挡在门外。
 */
function idsOf(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string') return idsOf(value);
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
}

/** 可选值清单，给 400 的提示用 */
function knownPanelHint(): string {
  return '预设可选：' + PRESET_ROLES.join('、') + '；自定义面试官请先在「面试官工作室」里配好。';
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json();
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 失败时给用户看的错误体：{ error, code, hint? } 三件套。
 *
 * 为什么统一成三件套：界面要按 code 决定说什么话（离线缺卡带 vs 别的毛病），
 * 按 hint 给出路。只给一句 error，用户看到的是「离线回放找不到这一条记录」这种内部说法，
 * 得自己猜下一步——而下一步其实只有两条，写在这里界面就能直接显示。
 */
function errorBodyOf(err: unknown): { error: string; code: string; hint?: string } {
  const message = messageOf(err);
  const code = err instanceof LlmError ? err.code : 'internal';
  const hint = hintOf(code);
  return hint === '' ? { error: message, code } : { error: message, code, hint };
}

/** 「我该怎么办」的一句话。同一个 code 可能在预检、运行、报告三处冒头，文案只留这一份。 */
function hintOf(code: string): string {
  if (code === 'cassette-missing') return OFFLINE_EXITS;
  if (code === 'not-configured') {
    return '这台机器的模型配置不完整：请补上 .env 里的 LLM_BASE_URL 与 LLM_API_KEY，或者切回离线回放模式（CROSSEXAM_MODE=replay）。';
  }
  if (code === 'cassette-corrupt' || code === 'cassette-version') {
    return '卡带文件本身有问题：可以让开发者重新生成 fixtures/llm（npm run seed:demo），或者配上 API Key 走真实模型。';
  }
  return '';
}

/** SSE 的 fatal 载荷。字段名沿用事件流里的 message（前端按它显示），但把 code/hint 一并带上。 */
function fatalEvent(err: unknown): Record<string, unknown> {
  const body = errorBodyOf(err);
  return body.hint === undefined
    ? { fatal: true, message: body.error, code: body.code }
    : { fatal: true, message: body.error, code: body.code, hint: body.hint };
}

/**
 * 这一场的合成兜底记录。run.ts 只在真的发生过合成时才往事件流里写一条 kind='synthetic'，
 * 所以「没有这条事件」= 一条都没合成。字段必须始终存在：界面靠它决定挂不挂横幅，
 * 缺字段会被读成「不知道」，而「不知道」会让用户以为结果是真模型给的。
 */
function syntheticOf(events: readonly { kind: string; payload: Record<string, unknown> }[]): SyntheticTally {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || event.kind !== 'synthetic') continue;
    const rawCount = event.payload['count'];
    const rawStages = event.payload['stages'];
    return {
      count: typeof rawCount === 'number' ? rawCount : 0,
      stages: Array.isArray(rawStages) ? rawStages.filter((item): item is string => typeof item === 'string') : [],
    };
  }
  return { count: 0, stages: [] };
}

/**
 * 报告开头那段「这一场有多少是合成的」。放在正文最前面：
 * 它是读者判断后面每一条结论可信度的前提，塞在末尾等于没写。
 */
function syntheticIntro(tally: SyntheticTally): string {
  if (tally.count === 0) return '';
  return (
    '> **本次运行的合成说明**：这一场有 ' + String(tally.count) + ' 条响应没有录过卡带，' +
    '由离线兜底按提示词确定性合成（阶段：' + tally.stages.join('、') + '）。' +
    '它不是真实模型的判断，请勿当作评价结论；补录卡带或配上 API Key 后再跑，就能拿到真实结果。' +
    String.fromCharCode(10) + String.fromCharCode(10)
  );
}

/** 给前端的跑完小结。详细内容走 GET /api/sessions/:id，这里只给"跑完了、结果长这样" */
export interface RunSummary {
  rounds: number;
  claims: number;
  probes: number;
  verdicts: RunSessionResult['verdicts'];
  suggestions: number;
  rejectedClaims: number;
  counters: number;
  notices: string[];
  usage: RunSessionResult['usage'];
}

function summaryOf(result: RunSessionResult): RunSummary {
  return {
    rounds: result.rounds,
    claims: result.claims.length,
    probes: result.probes.length,
    verdicts: result.verdicts,
    suggestions: result.suggestions.length,
    rejectedClaims: result.rejectedClaims.length,
    counters: result.counters.length,
    notices: result.notices,
    usage: result.usage,
  };
}

/** zod 的 issues 压成一句人话：界面上要能直接显示给不懂代码的用户看 */
function describeZod(issues: readonly { path: readonly (string | number | symbol)[]; message: string }[]): string {
  return issues
    .map((issue) => {
      const where = issue.path.map((item) => String(item)).join('.');
      return where === '' ? issue.message : where + ' ' + issue.message;
    })
    .join('；');
}

/** 草稿结果 → 界面视图。notes 与 fallbackReason 一定原样带上：谁生成的必须让用户知道。 */
function viewOfOutcome(outcome: DraftOutcome): Record<string, unknown> {
  return {
    draft: outcome.draft,
    source: outcome.source,
    notes: outcome.notes,
    fallbackReason: outcome.fallbackReason,
    diff: outcome.diff,
    id: outcome.bundle.id,
    version: outcome.bundle.version,
    digest: outcome.bundle.digest,
    contract: outcome.bundle.contract,
    systemPrompt: outcome.bundle.systemPrompt,
    replayed: outcome.replayed,
    usage: outcome.usage,
  };
}

/** 库里的一行 → 界面视图（与 /api/contracts 的契约视图同形，前端不用写两套渲染） */
function viewOfRow(row: InterviewerRow | null): Record<string, unknown> | null {
  if (row === null) return null;
  const contract: IntentContract = { ...row.contract, budget: budgetView(DEFAULT_BUDGET) };
  return {
    id: row.id,
    version: row.version,
    digest: contractDigest(contract),
    storedDigest: row.digest,
    verified: row.digest === contractDigest(contract),
    domain: row.domain,
    source: row.source,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    contract,
    systemPrompt: renderSystemPrompt(contract),
  };
}

/**
 * 把请求里的 JD 收成一份清单。
 *
 * 三条刻意的设计：
 *   - 空文本是「还没粘」而不是错误：用户可能正在一份份往里贴，中途拦下来只会让人困惑；
 *   - 老字段 jdText 仍然认，等价于「只有一份 JD」——老会话、脚本与内置演示都不必改；
 *   - 份数与长度交给 shared 的 jdProblems 判，错误信息由它给中文说法。
 */
function jdsOf(raw: unknown, fallbackText: string): { list: JobDescription[]; problem: string | null } {
  const drafts: { title: string; text: string }[] = [];
  const items = Array.isArray(raw) ? raw : [];
  for (const item of items) {
    const record = item !== null && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const text = normalizeJdText(textField(record['text']));
    if (text === '') continue;
    drafts.push({ title: textField(record['title']) || firstLineOf(text), text });
  }
  if (drafts.length === 0) {
    const legacy = normalizeJdText(fallbackText);
    if (legacy !== '') drafts.push({ title: firstLineOf(legacy), text: legacy });
  }
  const problems = jdProblems(drafts);
  if (problems.length > 0) return { list: [], problem: problems.join(' ') };
  return {
    list: drafts.map((item, index) => ({
      id: jdIdOf(index + 1),
      ordinal: index + 1,
      title: jdTitleOf(item.title, index + 1),
      text: item.text,
    })),
    problem: null,
  };
}

export function createApp(opts: AppOptions): Hono {
  const db = opts.db;
  const cassetteDir = opts.cassetteDir ?? defaultCassetteDir();
  const client = opts.client ?? createLlmClient({ cassetteDir });
  const model = opts.model ?? process.env['LLM_MODEL'] ?? '';
  const reasoning = opts.reasoning ?? {};
  const panelLimit = opts.panelSize;
  const clientFor = (mode: LlmMode, wanted: string): LlmClient =>
    opts.clientFactory !== undefined
      ? opts.clientFactory(mode, wanted)
      : opts.client ??
        createLlmClient({
          cassetteDir,
          mode,
          model: wanted === '' ? undefined : wanted,
          stageModels: reasoning,
        });
  /**
   * 解析这一场的阵容。返回 contracts 与 missing 两件东西：
   * missing 非空时调用方必须拒绝（少一位面试官而界面显示五位是最难查的问题）。
   */
  const panelFrom = (ids: readonly string[], difficulty: Difficulty = DEFAULT_DIFFICULTY) => {
    const wanted = normalizePanelIds(ids, panelLimit);
    // 档位只影响预算，于是「换一档」= 换一组预算数字 = 换一个契约指纹。
    // 这也是为什么同一场会话必须把档位一起留档：不然跑完再对账就算不回来了。
    return { ids: wanted, resolved: resolvePanel(db, wanted, budgetOf(difficulty)) };
  };
  const app = new Hono();

  // 全站统一安全响应头
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
  });

  // 写入类路由的轻量 Origin 校验：仅放行本地回环来源，不带 Origin 的同进程测试/CLI 放行
  app.use('/api/*', async (c, next) => {
    if (WRITE_METHODS.has(c.req.method.toUpperCase())) {
      const origin = c.req.header('origin');
      if (origin !== undefined && origin !== '' && !isAllowedLocalOrigin(origin)) {
        return c.json({ error: '拒绝来自非本地来源的写入请求。' }, 403);
      }
    }
    await next();
  });

  // 请求体大小保护：/api/import 上限 9 MB，其余接口上限 1 MB
  const importBodyLimit = bodyLimit({
    maxSize: MAX_IMPORT_BODY_BYTES,
    onError: (c) => c.json({ error: '上传请求体超过 9 MB 上限，已拒绝处理。' }, 413),
  });
  const jsonBodyLimit = bodyLimit({
    maxSize: MAX_JSON_BODY_BYTES,
    onError: (c) => c.json({ error: '请求体超过 1 MB 上限，已拒绝处理。' }, 413),
  });
  app.use('/api/import', importBodyLimit);
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/import' || !WRITE_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }
    return jsonBodyLimit(c, next);
  });

  /**
   * 建档输入的读取与校验：POST /api/sessions 与 POST /api/preflight 共用同一份。
   *
   * 为什么必须共用：预检要回答的是「按这次建档的输入，离线卡带够不够跑完」，
   * 而卡带是按提示词指纹寻址的，指纹又是输入的纯函数。两边各读一遍 body，
   * 迟早会出现「预检说能跑、建档却被打回」这种自相矛盾的回答，用户只会更糊涂。
   * 返回 ok:false 只带一句人话：这些全是输入错误，状态码统一 400。
   */
  const intakeOf = (
    body: Record<string, unknown>,
  ): { ok: true; value: Intake } | { ok: false; error: string } => {
    const useDemo = body['useDemo'] === true;
    const given = textField(body['resumeText']);
    const resumeText = given === '' && useDemo ? DEMO_RESUME : given;
    if (resumeText.length < MIN_RESUME_CHARS) {
      return { ok: false, error: '简历太短了：至少 ' + String(MIN_RESUME_CHARS) + ' 个字符，才有东西可追问。' };
    }
    if (resumeText.length > MAX_RESUME_CHARS) {
      return {
        ok: false,
        error:
          '简历太长了：最多支持 ' +
          String(MAX_RESUME_CHARS) +
          ' 个字符（当前 ' +
          String(resumeText.length) +
          ' 字符），请精简后再试。',
      };
    }
    const jobTitle = textField(body['jobTitle']) || (useDemo ? DEMO_TITLE : '未填写岗位');
    const jds = jdsOf(body['jds'], textField(body['jdText']) || (useDemo ? DEMO_JD : ''));
    if (jds.problem !== null) return { ok: false, error: jds.problem };

    // 这一场用什么跑：默认沿用进程启动时的模式，页面上可以逐场改。
    const wantedMode = modeField(body['mode']);
    if (wantedMode === null) {
      return {
        ok: false,
        error: '运行模式只能是 ' + LLM_MODES.join(' / ') + '，收到「' + textField(body['mode']) + '」。',
      };
    }
    const mode = wantedMode ?? client.mode;
    const wantedModel = mode === 'replay' ? '' : textField(body['model']);
    if (wantedMode !== undefined && wantedMode !== 'replay') {
      // 用户显式选了联网，就先查配置：缺哪个环境变量当场说，而不是跑了一半才发现。
      // 没写 mode 时沿用进程启动时的客户端，那是部署者自己的配置，不在这里拦。
      try {
        resolveLiveConfig({ model: wantedModel === '' ? undefined : wantedModel });
      } catch (err) {
        return { ok: false, error: messageOf(err) };
      }
    }

    // 问多深要在建会话时就定下来，和阵容同理：重跑时必须还是那一档，
    // 否则同一场会话的契约指纹会随页面此刻的选择变化，对账就没意义了。
    // 写接口对档位**严格**：认不出的档位是打错字，静默当默认档会让人以为生效了。
    const rawDifficulty = body['difficulty'];
    if (rawDifficulty !== undefined && rawDifficulty !== null && !isDifficulty(rawDifficulty)) {
      return {
        ok: false,
        error: '追问强度只能是 ' + DIFFICULTIES.join(' / ') + '，收到「' + textField(rawDifficulty) + '」。',
      };
    }
    const difficulty = difficultyOf(rawDifficulty);
    // 改稿口径与追问强度分两件事：一个决定问多深，一个决定改多狠。同一条规矩——
    // 建会话时定下来写进 meta，跑的时候读它，页面此刻选了什么不算数。
    const rawStyle = body['style'];
    if (rawStyle !== undefined && rawStyle !== null && !isRewriteStyle(rawStyle)) {
      return {
        ok: false,
        error: '改写风格只能是 ' + REWRITE_STYLES.join(' / ') + '，收到「' + textField(rawStyle) + '」。',
      };
    }
    const style: RewriteStyle = rewriteStyleOf(rawStyle);

    // 阵容在建会话时就定下来：重跑同一场不会因为页面此刻勾了别人就换人。
    const { resolved } = panelFrom(stringList(body['interviewers']), difficulty);
    if (resolved.missing.length > 0) {
      return {
        ok: false,
        error: '找不到这几位面试官：' + resolved.missing.join('、') + '。' + knownPanelHint(),
      };
    }

    // 改完再跑一遍：链是显式的，页面点那个按钮时把上一场 id 带过来。
    // 刻意不按简历相似度自动认亲——改过之后的简历本来就不一样了，自动认亲会认错，
    // 而错认出来的「比上次」比没有对比更糟。
    const rawParent = body['parentSessionId'];
    let parentSessionId: string | null = null;
    if (rawParent !== undefined && rawParent !== null) {
      const wanted = textField(rawParent);
      if (wanted !== '') {
        if (getSession(db, wanted) === null) {
          return { ok: false, error: '找不到要对比的上一场会话：' + wanted + '。' };
        }
        parentSessionId = wanted;
      }
    }

    return {
      ok: true,
      value: { useDemo, resumeText, jobTitle, jds: jds.list, mode, wantedModel, difficulty, style, resolved, parentSessionId },
    };
  };

  app.get('/api/health', (c) => {
    const live = liveReadiness();
    return c.json({
      ok: true,
      mode: client.mode,
      runMode: describeClient(client, cassetteDir),
      model: live.model || model,
      reasoning,
      cassetteDir,
      modes: LLM_MODES,
      modeLabels: MODE_LABEL,
      live,
      // 明说「这台机器支持开跑前预检」：界面据此决定要不要先问一句，
      // 不声明的话它会盲探一次 POST /api/preflight，在门禁里留下一行 404。
      preflight: true,
      // 也想按「能力表」读的服务端（不同版本命名不一）一并给出，两条路径都指向同一个事实。
      capabilities: { preflight: true },
      // 档位清单由 shared 提供：界面按它渲染 chip，服务端按它算预算，两边不各写一份
      difficulties: difficultyViews(),
      defaultDifficulty: DEFAULT_DIFFICULTY,
      styles: rewriteStyleViews(),
      defaultStyle: DEFAULT_REWRITE_STYLE,
    });
  });

  /**
   * 多模型 OpenAI 兼容 Provider 预设清单 + 当前生效配置（严格脱敏，绝不回传明文 Key）。
   */
  app.get('/api/providers', (c) =>
    c.json({
      presets: PROVIDER_PRESETS,
      active: publicLlmConfigStatus(),
    }),
  );

  /**
   * 在进程内存中临时导入模型端点配置，无需重启服务即可让 /api/health 与后续真实调用生效。
   * 绝不写入磁盘或 SQLite；返回体仅含 hasApiKey 与脱敏前缀，绝不回传明文 Key。
   */
  app.post('/api/providers/config', async (c) => {
    const body = await readBody(c);
    const rawProviderId = textField(body['providerId']).toLowerCase();
    const preset = rawProviderId === '' ? null : providerPresetById(rawProviderId);
    if (rawProviderId !== '' && preset === null) {
      return c.json({ error: '不支持的模型商预设：' + rawProviderId + '。' }, 400);
    }

    const rawBaseUrl = textField(body['baseUrl']);
    const baseUrl = rawBaseUrl !== '' ? rawBaseUrl : (preset?.baseUrl ?? '');
    if (!isValidHttpUrl(baseUrl)) {
      return c.json({ error: 'baseUrl 必须是合法的 http:// 或 https:// 地址。' }, 400);
    }

    const rawModel = textField(body['model']);
    const targetModel = rawModel !== '' ? rawModel : (preset?.defaultModel ?? '');
    if (targetModel === '') {
      return c.json({ error: '请填写或选择一个模型名称（model）。' }, 400);
    }

    const apiKey = typeof body['apiKey'] === 'string' ? body['apiKey'].trim() : '';
    setRuntimeLlmConfig({
      providerId: preset?.id,
      baseUrl,
      model: targetModel,
      apiKey,
    });

    return c.json({
      ok: true,
      active: publicLlmConfigStatus(),
      live: liveReadiness(),
    });
  });

  /**
   * 清除进程内存中的临时模型配置，恢复 .env 环境变量默认值。
   */
  app.delete('/api/providers/config', (c) => {
    clearRuntimeLlmConfig();
    return c.json({
      ok: true,
      active: publicLlmConfigStatus(),
      live: liveReadiness(),
    });
  });

  /**
   * 真实端点上有哪些模型。**只在用户选了联网时前端才会调它**：
   * 默认的离线路径一个网络包都不发（没配好就直接返回 ready=false）。
   */
  app.get('/api/models', async (c) => {
    const listed = await listLiveModels();
    return c.json({
      ready: listed.ready,
      models: listed.models,
      defaultModel: listed.defaultModel === '' ? model : listed.defaultModel,
      error: listed.error,
      missing: liveReadiness().missing,
    });
  });

  app.get('/api/demo', (c) => c.json({ title: DEMO_TITLE, resume: DEMO_RESUME, jd: DEMO_JD }));
  /**
   * 意图契约是**声明式**的：给定角色与预算就能算出全文和指纹，不用跑沙盘、不调模型。
   * 所以界面在开跑之前就能把这场质询的规则摊开；跑完之后还能拿指纹和落库的那份对账。
   */
  app.get('/api/contracts', (c) => {
    // 界面在开跑之前就能把规则摊开：换档位时重算一遍，看到的就是这一场真正会用的那一份。
    const difficulty = difficultyOf(c.req.query('difficulty'));
    const { resolved } = panelFrom(idsOf(c.req.query('panel')), difficulty);
    if (resolved.missing.length > 0) {
      return c.json({ error: '找不到这几位面试官：' + resolved.missing.join('、') + '。' + knownPanelHint() }, 400);
    }
    return c.json({
      panel: resolved.ids,
      difficulty,
      budget: budgetOf(difficulty),
      contracts: viewsOfContracts(resolved.contracts),
    });
  });

  /**
   * 面试官库：五位预设（只读，契约在代码里）+ 用户自己配的（可改可删）。
   * 返回的是**契约视图**，所以自定义面试官在界面上的展示方式与预设完全一致。
   */
  app.get('/api/interviewers', (c) => {
    const budget = budgetView(DEFAULT_BUDGET);
    const presets = presetContracts(PRESET_ROLES, budget);
    const custom = listInterviewers(db);
    return c.json({
      presets: viewsOfContracts(presets),
      custom: custom.map((row) => {
        const contract: IntentContract = { ...row.contract, budget };
        return {
          id: row.id,
          version: row.version,
          digest: contractDigest(contract),
          storedDigest: row.digest,
          verified: row.digest === contractDigest(contract),
          domain: row.domain,
          source: row.source,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          contract,
          systemPrompt: renderSystemPrompt(contract),
        };
      }),
      limit: MAX_INTERVIEWERS,
      budget: DEFAULT_BUDGET,
    });
  });

  /**
   * 岗位模板库：12 个行业 × 3 个岗位的原创 JD 与示例简历，只读。
   *
   * 模板里那位自建面试官**不在这里落库**：翻一遍模板库不该往库里塞几十位面试官。
   * 真要用哪一套，走下面的 apply —— 那条路按模板 id 幂等。
   */
  app.get('/api/templates', (c) =>
    c.json({
      industries: TEMPLATE_INDUSTRIES,
      templates: JOB_TEMPLATES.map((item) => ({ ...item, digest: templateDigest(item) })),
      limits: TEMPLATE_LIMITS,
    }),
  );

  /* ---------------------------------------------- 20 行业题库分片、收藏夹与确定性工具 */

  const favoriteScriptSchema = z.object({
    id: z.string().trim().min(1),
    roleId: z.string().trim().min(1),
    roleTitle: z.string().trim().min(1),
    tier: z.string().trim().min(1),
    question: z.string().trim().min(1),
    note: z.string().optional(),
    tag: z.string().optional(),
    savedAt: z.string().trim().min(1),
  });

  const favoritesPayloadSchema = z.object({
    roleIds: z.array(z.string().trim().min(1)),
    scripts: z.array(favoriteScriptSchema),
  });

  const workspaceCompaniesSchema = z
    .object({
      companies: z.array(z.unknown()).optional(),
      branches: z.array(z.unknown()).optional(),
      nodes: z.array(z.unknown()).optional(),
      edges: z.array(z.unknown()).optional(),
      activeCompanyId: z.string().nullable().optional(),
    })
    .passthrough();

  const workspaceWeaknessesSchema = z
    .object({
      items: z.array(z.unknown()).optional(),
      weaknesses: z.array(z.unknown()).optional(),
    })
    .passthrough();

  const workspaceCustomBankSchema = z
    .object({
      items: z.array(z.unknown()).optional(),
      roles: z.array(z.unknown()).optional(),
      scripts: z.array(z.unknown()).optional(),
    })
    .passthrough();

  const backupRestoreSchema = z
    .object({
      version: z.number().int().positive().optional(),
      exportedAt: z.string().optional(),
      favorites: favoritesPayloadSchema.optional(),
      companies: workspaceCompaniesSchema.optional(),
      weaknesses: workspaceWeaknessesSchema.optional(),
      customBank: workspaceCustomBankSchema.optional(),
    })
    .refine(
      (data) =>
        data.favorites !== undefined ||
        data.companies !== undefined ||
        data.weaknesses !== undefined ||
        data.customBank !== undefined,
      {
        message: '备份快照至少需要包含 favorites、companies、weaknesses 或 customBank 之一。',
      },
    );

  const evalScriptPath = opts.evalScriptPath ?? DEFAULT_EVAL_SCRIPT_PATH;
  let evalCache: {
    mtimeMs: number;
    expiresAt: number;
    payload: Record<string, unknown>;
  } | null = null;

  app.get('/api/catalog/index', (c) => c.json(getCatalogIndex()));

  app.get('/api/catalog/industries/:industryId', (c) => {
    const industryId = c.req.param('industryId');
    const shard = getIndustryShard(industryId);
    if (shard === null) {
      return c.json({ error: '未找到指定行业分片：' + industryId }, 404);
    }
    return c.json(shard);
  });

  app.get('/api/catalog/roles/:roleId', (c) => {
    const roleId = c.req.param('roleId');
    const role = getRoleById(roleId);
    if (role === null) {
      return c.json({ error: '未找到指定岗位：' + roleId }, 404);
    }
    return c.json(role);
  });

  app.get('/api/favorites', (c) => c.json(getFavorites(db)));

  app.put('/api/favorites', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: '请求体必须是合法 JSON。' }, 400);
    }
    const parsed = favoritesPayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: '收藏夹数据格式不正确。',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const saved = saveFavorites(db, parsed.data);
    return c.json(saved);
  });

  app.get('/api/workspace/companies', (c) => {
    const record = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'companies', DEFAULT_COMPANIES_STATE);
    return c.json({ ...record.value, updatedAt: record.updatedAt });
  });

  app.put('/api/workspace/companies', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: '请求体必须是合法 JSON。' }, 400);
    }
    const parsed = workspaceCompaniesSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: '公司与岗位看板数据格式不正确。',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const saved = setKvValue(db, WORKSPACE_NAMESPACE, 'companies', stripUpdatedAt(parsed.data));
    return c.json({ ...saved.value, updatedAt: saved.updatedAt });
  });

  app.get('/api/workspace/weaknesses', (c) => {
    const record = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'weaknesses', DEFAULT_WEAKNESSES_STATE);
    return c.json({ ...record.value, updatedAt: record.updatedAt });
  });

  app.put('/api/workspace/weaknesses', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: '请求体必须是合法 JSON。' }, 400);
    }
    const parsed = workspaceWeaknessesSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: '错题本与薄弱主张数据格式不正确。',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const saved = setKvValue(db, WORKSPACE_NAMESPACE, 'weaknesses', stripUpdatedAt(parsed.data));
    return c.json({ ...saved.value, updatedAt: saved.updatedAt });
  });

  app.get('/api/workspace/custom-bank', (c) => {
    const record = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'custom-bank', DEFAULT_CUSTOM_BANK_STATE);
    return c.json({ ...record.value, updatedAt: record.updatedAt });
  });

  app.put('/api/workspace/custom-bank', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: '请求体必须是合法 JSON。' }, 400);
    }
    const parsed = workspaceCustomBankSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: '自定义题库数据格式不正确。',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const saved = setKvValue(db, WORKSPACE_NAMESPACE, 'custom-bank', stripUpdatedAt(parsed.data));
    return c.json({ ...saved.value, updatedAt: saved.updatedAt });
  });

  app.get('/api/backup/snapshot', (c) => {
    const limit = numberField(c.req.query('limit')) ?? 20;
    const favorites = getFavorites(db);
    const companies = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'companies', DEFAULT_COMPANIES_STATE).value;
    const weaknesses = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'weaknesses', DEFAULT_WEAKNESSES_STATE).value;
    const customBank = getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'custom-bank', DEFAULT_CUSTOM_BANK_STATE).value;
    const recentSessions = listSessions(db, limit).map((session) => ({
      id: session.id,
      jobTitle: session.jobTitle,
      status: session.status,
      llmMode: session.llmMode,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      parentSessionId: session.parentSessionId,
    }));
    return c.json({
      version: 1,
      exportedAt: new Date().toISOString(),
      favorites,
      companies,
      weaknesses,
      customBank,
      recentSessions,
    });
  });

  app.post('/api/backup/restore', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: '请求体必须是合法 JSON。' }, 400);
    }
    const parsed = backupRestoreSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: '备份恢复数据格式不正确。',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
        400,
      );
    }
    const restoredAt = new Date().toISOString();
    const data = parsed.data;
    withTransaction(db, () => {
      if (data.favorites !== undefined) {
        saveFavorites(db, data.favorites, undefined, restoredAt);
      }
      if (data.companies !== undefined) {
        setKvValue(db, WORKSPACE_NAMESPACE, 'companies', stripUpdatedAt(data.companies), restoredAt);
      }
      if (data.weaknesses !== undefined) {
        setKvValue(db, WORKSPACE_NAMESPACE, 'weaknesses', stripUpdatedAt(data.weaknesses), restoredAt);
      }
      if (data.customBank !== undefined) {
        setKvValue(db, WORKSPACE_NAMESPACE, 'custom-bank', stripUpdatedAt(data.customBank), restoredAt);
      }
    });
    return c.json({
      ok: true,
      restoredAt,
      restored: {
        favorites: data.favorites !== undefined,
        companies: data.companies !== undefined,
        weaknesses: data.weaknesses !== undefined,
        customBank: data.customBank !== undefined,
      },
      snapshot: {
        favorites: getFavorites(db),
        companies: getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'companies', DEFAULT_COMPANIES_STATE).value,
        weaknesses: getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'weaknesses', DEFAULT_WEAKNESSES_STATE).value,
        customBank: getKvValue<WorkspacePayload>(db, WORKSPACE_NAMESPACE, 'custom-bank', DEFAULT_CUSTOM_BANK_STATE).value,
      },
    });
  });

  app.get('/api/eval/summary', async (c) => {
    const forceRefresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    if (!existsSync(evalScriptPath)) {
      return c.json({
        ready: false,
        cached: false,
        generatedAt: new Date().toISOString(),
        suites: [],
        message: '评测脚本 tools/eval/run-eval.mjs 尚未就绪。',
      });
    }

    let mtimeMs = 0;
    try {
      mtimeMs = statSync(evalScriptPath).mtimeMs;
    } catch {
      return c.json({
        ready: false,
        cached: false,
        generatedAt: new Date().toISOString(),
        suites: [],
        message: '无法读取评测脚本状态。',
      });
    }

    const now = Date.now();
    if (!forceRefresh && evalCache !== null && evalCache.mtimeMs === mtimeMs && evalCache.expiresAt > now) {
      return c.json({ ...evalCache.payload, cached: true });
    }

    try {
      const { stdout } = await execFileAsync(process.execPath, [evalScriptPath, '--json'], {
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      const parsed = JSON.parse(stdout) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return c.json({
          ready: false,
          cached: false,
          generatedAt: new Date().toISOString(),
          suites: [],
          error: '评测脚本输出不是合法的 JSON 对象。',
        });
      }
      const record = parsed as Record<string, unknown>;
      const payload: Record<string, unknown> = {
        ...record,
        ready: true,
        cached: false,
        generatedAt: typeof record['generatedAt'] === 'string' ? record['generatedAt'] : new Date().toISOString(),
        suites: Array.isArray(record['suites']) ? record['suites'] : [],
      };
      evalCache = {
        mtimeMs,
        expiresAt: Date.now() + EVAL_CACHE_TTL_MS,
        payload,
      };
      return c.json(payload);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({
        ready: false,
        cached: false,
        generatedAt: new Date().toISOString(),
        suites: [],
        error: '评测脚本执行失败：' + message,
      });
    }
  });

  app.post('/api/tools/jd-risk', async (c) => {
    const body = await readBody(c);
    if (typeof body['jdText'] !== 'string') {
      return c.json({ error: '请提供 jdText 字符串字段。' }, 400);
    }
    return c.json(analyzeJdRisks(body['jdText']));
  });

  app.post('/api/tools/fact-guard', async (c) => {
    const body = await readBody(c);
    if (typeof body['sourceText'] !== 'string' || typeof body['targetText'] !== 'string') {
      return c.json({ error: '请提供 sourceText 与 targetText 字符串字段。' }, 400);
    }
    return c.json(auditResumeFacts(body['sourceText'], body['targetText']));
  });

  app.post('/api/tools/rubric', async (c) => {
    const body = await readBody(c);
    if (typeof body['answerText'] !== 'string') {
      return c.json({ error: '请提供 answerText 字符串字段。' }, 400);
    }
    const claimText = typeof body['claimText'] === 'string' ? body['claimText'] : undefined;
    const levelInput = typeof body['level'] === 'string' ? body['level'] : undefined;
    const calibration = getCalibrationProfile(levelInput);
    const rubric = evaluateDiscreteRubric(body['answerText'], claimText, calibration.level);
    return c.json({ ...rubric, calibration });
  });

  /**
   * 一键采用一套模板：返回 JD、示例简历与推荐阵容，并把那位自建面试官存进库。
   *
   * 面试官 id 由**模板 id** 决定（customInterviewerId 的 salt），不是随机数：
   * 同一套模板点十次也只会有一位面试官，也不会把 40 位上限撞爆。
   * source 记 local —— 这个字段的意思是「不是模型现编的」，模板自带正属于此。
   */
  app.post('/api/templates/:id/apply', (c) => {
    const wanted = c.req.param('id');
    const template = templateById(wanted);
    if (template === null) return c.json({ error: '没有这套模板：' + wanted }, 404);
    const budget = budgetView(DEFAULT_BUDGET);
    const interviewerId = customInterviewerId(template.custom.name, template.id);
    const existed = getInterviewer(db, interviewerId) !== null;
    if (!existed && listInterviewers(db).length >= MAX_INTERVIEWERS) {
      return c.json({ error: '自定义面试官最多 ' + String(MAX_INTERVIEWERS) + ' 位，先删掉几位再换模板。' }, 400);
    }
    const bundle = bundleOf(template.custom, { id: interviewerId, budget });
    saveInterviewer(db, {
      id: bundle.id,
      version: bundle.version,
      digest: bundle.digest,
      source: 'local',
      domain: template.custom.domain,
      contract: bundle.contract,
    });
    return c.json({
      ok: true,
      created: !existed,
      template: {
        id: template.id,
        industry: template.industry,
        title: template.title,
        jd: template.jd,
        resume: template.resume,
        hints: template.hints,
        digest: templateDigest(template),
      },
      panel: [...template.presets, bundle.id],
      interviewer: viewOfRow(getInterviewer(db, bundle.id)),
    });
  });

  /**
   * 把一句人话变成一份结构化草稿。**不落库**：用户得先看见 AI 写了什么、
   * 能改、改完再点保存，否则「AI 帮我配的面试官」就变成了一个黑箱。
   *
   * useModel=false 或没配联网时走本地规则——保证没有 Key 的评委也能走完这条链路。
   */
  app.post('/api/interviewers/draft', async (c) => {
    const body = await readBody(c);
    const description = textField(body['description']);
    if (description === '') {
      return c.json({ error: '先用一句话说清你要一位什么样的面试官。比如「想找一位懂医院药房流程、会追问细节的主管」。' }, 400);
    }
    const beforeRaw = body['before'];
    let before: InterviewerDraft | undefined;
    if (beforeRaw !== undefined && beforeRaw !== null) {
      const parsed = interviewerDraftSchema.safeParse(beforeRaw);
      if (!parsed.success) return c.json({ error: '传进来的旧草稿不合约，没法算「改了什么」。' }, 400);
      before = parsed.data;
    }
    const salt = textField(body['salt']);
    const shared = {
      description,
      jobTitle: textField(body['jobTitle']) || undefined,
      jdText: textField(body['jdText']) || undefined,
      resumeText: textField(body['resumeText']) || undefined,
      before,
      id: textField(body['id']) || undefined,
      salt,
      budget: budgetView(DEFAULT_BUDGET),
    };
    const useModel = body['useModel'] !== false;
    if (!useModel) return c.json(viewOfOutcome(localOutcome(shared)));

    // 模型这条路用什么跑：沿用页面选的模式（replay 时查卡带，缺了就退回本地规则）
    const wantedMode = modeField(body['mode']);
    if (wantedMode === null) {
      return c.json({ error: '运行模式只能是 ' + LLM_MODES.join(' / ') + '。' }, 400);
    }
    const mode = wantedMode ?? client.mode;
    const wantedModel = mode === 'replay' ? '' : textField(body['model']);
    const outcome = await optimizeDraft({ ...shared, client: clientFor(mode, wantedModel === '' ? model : wantedModel) });
    return c.json(viewOfOutcome(outcome));
  });

  /** 保存草稿。id 由草稿本身决定，所以同一份草稿保存两次不会多出一位面试官。 */
  app.post('/api/interviewers', async (c) => {
    const body = await readBody(c);
    const parsed = interviewerDraftSchema.safeParse(body['draft'] ?? body);
    if (!parsed.success) {
      return c.json({ error: '这份草稿还不合约：' + describeZod(parsed.error.issues) }, 400);
    }
    const draft = parsed.data;
    const existing = textField(body['id']);
    if (existing !== '' && !existing.startsWith(CUSTOM_PREFIX)) {
      return c.json({ error: '预设面试官不能改也不能存：它们的人设写在代码里。你可以另存一份自定义的。' }, 400);
    }
    const count = listInterviewers(db).length;
    const id = existing !== '' ? existing : bundleOf(draft, { budget: budgetView(DEFAULT_BUDGET) }).id;
    if (existing === '' && count >= MAX_INTERVIEWERS && getInterviewer(db, id) === null) {
      return c.json({ error: '自定义面试官最多 ' + String(MAX_INTERVIEWERS) + ' 位，先删掉几位再存。' }, 400);
    }
    const bundle = bundleOf(draft, { id, budget: budgetView(DEFAULT_BUDGET) });
    saveInterviewer(db, {
      id: bundle.id,
      version: bundle.version,
      digest: bundle.digest,
      source: body['source'] === 'llm' ? 'llm' : 'local',
      domain: draft.domain,
      contract: bundle.contract,
    });
    const row = getInterviewer(db, bundle.id);
    return c.json({ ok: true, interviewer: viewOfRow(row) }, 201);
  });

  app.delete('/api/interviewers/:id', (c) => {
    const id = c.req.param('id');
    if (isPresetRole(id)) {
      return c.json({ error: '预设面试官不能删：它们的人设写在代码里。' }, 400);
    }
    const removed = deleteInterviewer(db, id);
    if (!removed) return c.json({ error: '面试官库里没有这一位：' + id }, 404);
    return c.json({ ok: true, id });
  });

  /**
   * 简历导入：把用户手上的 PDF / Word / 文本变成一段可编辑的文字。
   * 上传的文件**不落库、不留盘**——解出文字直接返回给界面，用户看清了再决定要不要拿它开跑。
   */
  app.post('/api/import', async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.parseBody()) as Record<string, unknown>;
    } catch (err) {
      return c.json({ error: '这个上传请求读不出来：' + messageOf(err) }, 400);
    }
    const file = body[IMPORT_FIELD];
    if (!(file instanceof File)) {
      return c.json({ error: '没有收到文件。挑一份 ' + IMPORT_ACCEPT + ' 简历再试。' }, 400);
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const imported = await extractResumeFromFile({ name: file.name, bytes });
      return c.json(imported);
    } catch (err) {
      if (err instanceof ImportError) {
        return c.json({ error: err.message, code: err.code }, importStatus(err.code));
      }
      return c.json({ error: '导入失败：' + messageOf(err) }, 500);
    }
  });

  // 历史仪表盘。必须排在 /api/sessions/:id 前面：Hono 按注册顺序匹配，
  // 否则 overview 会被当成一个会话 id，得到一句「会话不存在」。
  app.get('/api/sessions/overview', (c) => {
    const limit = numberField(c.req.query('limit')) ?? undefined;
    return c.json(overviewSessions(db, limit));
  });

  app.get('/api/sessions', (c) => {
    const limit = numberField(c.req.query('limit')) ?? 50;
    return c.json({ sessions: listSessions(db, limit) });
  });

  app.post('/api/sessions', async (c) => {
    const body = await readBody(c);
    // 建档与预检共用同一份输入校验：预检能跑通的前提就是「按同一份输入算指纹」。
    const intake = intakeOf(body);
    if (!intake.ok) return c.json({ error: intake.error }, 400);
    const { useDemo, resumeText, jobTitle, jds, mode, wantedModel, difficulty, style, resolved, parentSessionId } =
      intake.value;
    const id = insertSession(db, {
      jobTitle,
      // 老字段只留第一份：它是给旧代码与报告头部看的投影，真正的清单在 jd 表里。
      jdText: jds.length > 0 ? (jds[0]?.text ?? '') : '',
      resumeText,
      resumeHash: shortHash(resumeText, 24),
      llmMode: mode,
      // 预算账本一建会话就按档位写好：跑的时候用它，读的时候也用它重算契约指纹。
      budget: { config: budgetOf(difficulty), totalProbes: 0, claims: {} },
      parentSessionId,
      meta: {
        source: useDemo ? 'demo' : 'user',
        model: wantedModel,
        difficulty,
        style,
        parentSessionId,
        panel: resolved.ids,
        // 指纹逐份留档：JD 原文是输入，日后想核对「当时贴的是不是这一版」只看指纹就够。
        jdDigests: jds.map((jd) => jdDigest(jd.text)),
      },
    });
    if (jds.length > 0) insertJds(db, id, jds);
    return c.json(
      {
        id,
        mode,
        model: wantedModel,
        jobTitle,
        difficulty,
        style,
        parentSessionId,
        panel: resolved.ids,
        // 只回编号与标题：原文界面本来就有，没必要再传一遍。
        jds: jds.map((jd) => ({ id: jd.id, ordinal: jd.ordinal, title: jd.title })),
      },
      201,
    );
  });

  /**
   * 只读预检：按与建档一致的输入在内存里空跑一场，回答「这份简历在离线回放下跑得完吗」。
   *
   * 为什么是「空跑」而不是逐条查指纹：后面阶段的提示词里含前面阶段的产出（主张、追问、回答），
   * 只有真的走一遍才算得出指纹。空跑不写库、不落卡带、不联网，合成出来的内容当场丢掉——
   * 它唯一的产出就是「有多少条响应没有卡带可回放」这个数字。
   *
   * coverable 只认「一条都不用合成」。靠兜底硬跑出来的一场不是卡带的证据：
   * 界面要能在开跑之前就告诉用户「这一场会被标注为合成」，而不是跑完才在报告里发现。
   */
  app.post('/api/preflight', async (c) => {
    const body = await readBody(c);
    const intake = intakeOf(body);
    if (!intake.ok) return c.json({ error: intake.error }, 400);
    const value = intake.value;
    if (value.mode !== 'replay') {
      return c.json({
        mode: value.mode,
        coverable: true,
        reason: MODE_LABEL[value.mode] + '：这一场会真的调用模型，不读卡带，所以什么简历都跑得完。',
      });
    }
    // 兜底开着跑：这样一趟能问出「缺哪些阶段」，而不是撞上第一处缺口就停。
    const probe = createSynthesizingClient(createReplayClient(cassetteDir));
    // 落库时 insertJds 存的 ordinal 是数组下标（store/repo.ts:891），run 读回来的就是这一份编号。
    // 预检不写库，必须在这里复刻同一份编号：否则提示词里「第 N 份 JD」对不上，
    // JD 之后的所有阶段都会被判成「没录过」——那是对着与真实运行不同的提示词算的指纹。
    const dryJds = value.jds.map((jd, index) => ({ ...jd, ordinal: index }));
    let failure = '';
    let claims = 0;
    let probes = 0;
    let verdicts = 0;
    try {
      const result = await runSession({
        client: probe,
        resumeText: value.resumeText,
        jdText: dryJds.length > 0 ? (dryJds[0]?.text ?? '') : '',
        jds: dryJds,
        style: value.style,
        contracts: value.resolved.contracts,
        budgetConfig: budgetOf(value.difficulty),
      });
      claims = result.claims.length;
      probes = result.probes.length;
      verdicts = result.verdicts.length;
    } catch (err) {
      failure = messageOf(err);
    }
    const tally = syntheticTallyOf(probe) ?? { count: 0, stages: [] };
    if (failure !== '') {
      return c.json({ mode: value.mode, coverable: false, reason: '这一场在离线回放下跑不完：' + failure + '。' + OFFLINE_EXITS });
    }
    if (tally.count > 0) {
      return c.json({
        mode: value.mode,
        coverable: false,
        reason:
          '离线卡带不够跑完这一场：' + tally.stages.join('、') + ' 这些阶段（共 ' + String(tally.count) + ' 条响应）没有录过，' +
          '跑起来会由离线兜底按提示词合成、并在会话详情与报告里如实标注「合成」。' + OFFLINE_EXITS,
      });
    }
    return c.json({
      mode: value.mode,
      coverable: true,
      reason:
        '离线卡带正好覆盖这一场：' + String(claims) + ' 条主张、' + String(probes) + ' 条追问、' + String(verdicts) + ' 条判定都能原样回放。',
    });
  });
  app.get('/api/sessions/:id', (c) => {
    const view = assembleSession(db, c.req.param('id'));
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    // synthetic 恒定出现（没兜底时 count=0、stages=[]）：界面据此决定挂不挂「这一场有合成」的横幅
    return c.json({ ...view, synthetic: syntheticOf(view.events) });
  });

  /**
   * 跟上一版比。没有父会话是正常状态（第一版），不是 404：
   * 界面要能明确地说「这是第一版」，而不是把「没得比」显示成「出错了」。
   */
  app.get('/api/sessions/:id/compare', (c) => {
    const view = compareSessions(db, c.req.param('id'));
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    return c.json(view);
  });

  /**
   * 成长档案：这一场所在那条版本链上，每一版的主张轨迹。
   * 只有一版时也是 200（那是正常状态），界面自己决定要不要展开。
   */
  app.get('/api/sessions/:id/growth', (c) => {
    const view = growthChainOf(db, c.req.param('id'));
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    return c.json(view);
  });

  app.get('/api/sessions/:id/events', (c) => {
    const id = c.req.param('id');
    if (getSession(db, id) === null) return c.json({ error: '会话不存在' }, 404);
    const from = numberField(c.req.query('from')) ?? 0;
    return c.json({ from, events: listEvents(db, id, from) });
  });

  app.delete('/api/sessions/:id', (c) => {
    const id = c.req.param('id');
    if (getSession(db, id) === null) return c.json({ error: '会话不存在' }, 404);
    deleteSession(db, id);
    return c.json({ ok: true, id });
  });

  app.get('/api/sessions/:id/report.md', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    // 对比一并交给渲染器：报告是被带走的产物，看不出「这一版比上一版怎么样」，它就只是单场记录。
    // 合成说明放在正文最前面：读者先知道哪些不是真模型的判断，再决定要不要信后面的结论。
    const markdown = syntheticIntro(syntheticOf(view.events)) + renderReport(view, revisedOf(db, id)?.applied ?? [], compareSessions(db, id));
    return c.body(markdown, 200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="' + reportFileName(view) + '"',
    });
  });

  /**
   * 可直接打印的 HTML 报告。不带 print 参数时是普通页面（浏览器里看），
   * 带 ?print=1 时页面加载完自己调 window.print()——「另存为 PDF」少点一次。
   * 服务端刻意不自己生成 PDF：那需要带上一个无头浏览器，会把「10 分钟复现」变成赌本机装了什么。
   */
  app.get('/api/sessions/:id/report.html', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    const print = c.req.query('print') === '1';
    return c.body(renderReportHtml(view, { print, applied: revisedOf(db, id)?.applied ?? [], compare: compareSessions(db, id) }), 200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'inline; filename="' + reportHtmlFileName(view) + '"',
    });
  });

  /**
   * Word 导出：真正的 .docx（Markdown 正文转成 Word 段落），见 ADR-0026。
   * 不再用「HTML 换 .doc 后缀」那一招——Word 能打开，但打开的是网页。
   */
  app.get('/api/sessions/:id/report.docx', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    const markdown = renderReport(view, revisedOf(db, id)?.applied ?? [], compareSessions(db, id));
    return c.body(new Uint8Array(writeDocx(markdownParagraphs(markdown))), 200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'content-disposition': 'attachment; filename="' + reportDocxFileName(view) + '"',
    });
  });

  /**
   * 整场打包成一个单文件 HTML：报告正文 + 简历原文与本版改动 + 事件时间线。
   * 硬规矩：输出里不许出现 http:// 或 https:// —— 这个文件要能断网双击打开，
   * 一旦混进外链（字体、统计、图片），收件人看到的就是半张白纸。
   */
  app.get('/api/sessions/:id/bundle.html', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    const html = renderBundleHtml(view, {
      applied: revisedOf(db, id)?.applied ?? [],
      compare: compareSessions(db, id),
      events: listEvents(db, id, 0),
    });
    return c.body(html, 200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'attachment; filename="' + bundleFileName(view) + '"',
    });
  });

  /** 判定台账：一个能被筛选和排序的表格，拿去逐条改简历用（界面上的「台账 Excel」） */
  app.get('/api/sessions/:id/ledger.xlsx', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在' }, 404);
    const book = writeXlsx(ledgerSheets(view));
    return c.body(new Uint8Array(book), 200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': 'attachment; filename="' + ledgerFileName(view) + '"',
    });
  });

  /* ------------------------------------------------- 采纳改写与简历导出 */

  /** 当前这一版改完的简历；没采纳过返回 null（而不是空串：没采纳过和改成了空是两件事） */
  app.get('/api/sessions/:id/revisions', (c) => {
    const id = c.req.param('id');
    if (getSession(db, id) === null) return c.json({ error: '会话不存在：' + id }, 404);
    return c.json({ revised: revisedOf(db, id) });
  });

  /**
   * 确认采纳。请求体里的 claims 是**本次确认的全部主张**，不是增量：
   * 取消勾选一条再提交，那条就该从改完的简历里消失。
   * 每次都从原文重算，所以「先采纳 C1 再采纳 C3」与「一次采纳 C1+C3」结果逐字节相同。
   */
  app.post('/api/sessions/:id/revisions', async (c) => {
    const id = c.req.param('id');
    const body = await readBody(c);
    const claims = stringList(body['claims']);
    const result = acceptRevisions(db, id, claims);
    if (!result.ok) return c.json({ error: result.error }, result.code);
    return c.json({ revised: result.view });
  });

  /** 撤销全部采纳，回到原文。改完的简历是一份可以被推翻的稿子，不是既成事实。 */
  app.delete('/api/sessions/:id/revisions', (c) => {
    const id = c.req.param('id');
    if (getSession(db, id) === null) return c.json({ error: '会话不存在：' + id }, 404);
    const cleared = discardRevisions(db, id);
    return c.json({ ok: true, cleared, revised: null });
  });

  /**
   * 记一句补充说明：面试官说「简历里没写」时，求职者当场补一句真话。
   *
   * 它不是改写——简历上没有原句可改——所以单独一张表；采纳时作为插入型改动
   * 落在该主张锚点所在那一行的行尾，与改写建议共用同一套重叠判定与位移重算。
   */
  app.post('/api/sessions/:id/supplements', async (c) => {
    const id = c.req.param('id');
    const body = await readBody(c);
    const claimId = textField(body['claimId']);
    if (claimId === '') return c.json({ error: '要指明这是哪一条主张的补充说明。' }, 400);
    const result = saveSupplementFor(db, id, claimId, textField(body['text']));
    if (!result.ok) return c.json({ error: result.error }, result.code);
    return c.json({ supplement: result.row }, 201);
  });

  /** 删掉一条补充说明：改主意是正常的；下次确认采纳时这一行就不再加进去 */
  app.delete('/api/sessions/:id/supplements/:claimId', (c) => {
    const id = c.req.param('id');
    const claimId = c.req.param('claimId');
    if (getSession(db, id) === null) return c.json({ error: '会话不存在：' + id }, 404);
    const removed = removeSupplementFor(db, id, claimId);
    if (!removed) return c.json({ error: '这条主张还没有补充说明：' + claimId }, 404);
    return c.json({ ok: true, removed });
  });

  /** 改完（或没改过）的简历纯文本：复制粘贴、再喂给别的工具都靠它 */
  app.get('/api/sessions/:id/resume.txt', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const revised = revisedOf(db, id);
    const text = revised === null ? view.session.resumeText : revised.text;
    return c.body(text, 200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="' + resumeTextFileName(view) + '"',
    });
  });

  /**
   * 简历 HTML：?print=1 打开即调打印（另存为 PDF），?marks=1 标出改过的段落并附改动清单。
   * 与报告一样不自己生成 PDF：见 ADR-0006。
   */
  app.get('/api/sessions/:id/resume.html', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const print = c.req.query('print') === '1';
    const marks = c.req.query('marks') === '1';
    const html = renderResumeHtml(view, revisedOf(db, id), { print, marks });
    return c.body(html, 200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'inline; filename="' + resumeHtmlFileName(view) + '"',
    });
  });

  /** 简历 Word（.docx）：真正的 OOXML，Word 打开后能继续编辑（见 ADR-0026） */
  app.get('/api/sessions/:id/resume.docx', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const marks = c.req.query('marks') === '1';
    const book = renderResumeDocx(view, revisedOf(db, id), { marks });
    return c.body(new Uint8Array(book), 200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'content-disposition': 'attachment; filename="' + resumeDocxFileName(view) + '"',
    });
  });


  /**
   * 一岗一版：按某一份 JD 把这份简历筛一版。
   *
   * 只读、只筛、不改：留下的每一行都能说清是因为对上了哪条要求，去掉的每一行也能说清为什么。
   * 不传 jd 就用第一份；这一场没有 JD 时明确拒绝，而不是悄悄返回原文冒充「这一版」。
   */
  app.get('/api/sessions/:id/tailor', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const asked = textField(c.req.query('jd'));
    const jdId = asked === '' ? view.jds[0]?.id ?? '' : asked;
    if (jdId === '') return c.json({ error: '这一场没有可对照的岗位要求，先在投料台填一份 JD。' }, 400);
    const tailored = tailorFor(db, view, jdId);
    if (tailored === null) return c.json({ error: '这一场里没有这份岗位要求：' + jdId }, 404);
    return c.json(tailored);
  });

  /** 按岗位筛出来的一版纯文本：复制去投，或者再喂给别的工具 */
  app.get('/api/sessions/:id/tailored.txt', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const asked = textField(c.req.query('jd'));
    const jdId = asked === '' ? view.jds[0]?.id ?? '' : asked;
    const tailored = jdId === '' ? null : tailorFor(db, view, jdId);
    if (tailored === null) return c.json({ error: '这份岗位要求不在这一场里：' + jdId }, 404);
    return c.body(tailored.text, 200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="' + tailoredTextFileName(view) + '"',
    });
  });

  /** 同一份 HTML 通道：?print=1 打开即调打印（另存为 PDF），与另外几份导出完全同源 */
  app.get('/api/sessions/:id/tailored.html', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const asked = textField(c.req.query('jd'));
    const jdId = asked === '' ? view.jds[0]?.id ?? '' : asked;
    const tailored = jdId === '' ? null : tailorFor(db, view, jdId);
    if (tailored === null) return c.json({ error: '这份岗位要求不在这一场里：' + jdId }, 404);
    const html = renderResumeHtml(view, revisedOf(db, id), {
      print: c.req.query('print') === '1',
      tailored: {
        text: tailored.text,
        jdTitle: tailored.jdTitle,
        keptSegments: tailored.keptSegments,
        droppedSegments: tailored.droppedSegments,
      },
    });
    return c.body(html, 200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': 'inline; filename="' + tailoredHtmlFileName(view) + '"',
    });
  });

  /** Word：真正的 .docx，与 txt / 可打印 HTML 用的是同一份筛过的文本 */
  app.get('/api/sessions/:id/tailored.docx', (c) => {
    const id = c.req.param('id');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const asked = textField(c.req.query('jd'));
    const jdId = asked === '' ? view.jds[0]?.id ?? '' : asked;
    const tailored = jdId === '' ? null : tailorFor(db, view, jdId);
    if (tailored === null) return c.json({ error: '这份岗位要求不在这一场里：' + jdId }, 404);
    const book = renderResumeDocx(view, revisedOf(db, id), {
      tailored: { text: tailored.text, jdTitle: tailored.jdTitle, keptSegments: tailored.keptSegments, droppedSegments: tailored.droppedSegments },
    });
    return c.body(new Uint8Array(book), 200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'content-disposition': 'attachment; filename="' + tailoredDocxFileName(view) + '"',
    });
  });

  /**
   * 真人单题口述演练评分接口（零费用离线启发式分析，不调任何外部 LLM API）。
   */
  app.post('/api/sessions/:id/claims/:claimId/practice', async (c) => {
    const id = c.req.param('id');
    const claimId = c.req.param('claimId');
    const view = assembleSession(db, id);
    if (view === null) return c.json({ error: '会话不存在：' + id }, 404);
    const claim = view.claims.find((item) => item.id === claimId);
    if (claim === undefined) return c.json({ error: '会话里找不到这条主张：' + claimId }, 404);

    const body = await readBody(c);
    const answer = textField(body['answer']);
    if (answer.length < 5) {
      return c.json({ error: '口述回答太短了，至少说 5 个字再提交演练评分。' }, 400);
    }

    const claimProbes = view.probes.filter((probe) => probe.claimId === claimId);
    return c.json(evaluatePracticeAnswer(claim, claimProbes, answer));
  });

  app.get('/api/stats', (c) => {
    const session = c.req.query('session');
    return c.json(llmStats(db, session === undefined || session === '' ? undefined : session));
  });

  app.post('/api/sessions/:id/run', async (c) => {
    const id = c.req.param('id');
    const session = getSession(db, id);
    if (session === null) return c.json({ error: '会话不存在：' + id }, 404);
    // 请求里点名了就用点名的，没点名就用会话行里记的那份（建会话时已经定好）。
    const asked = idsOf(c.req.query('panel'));
    const wantedIds = asked.length > 0 ? normalizePanelIds(asked, panelLimit) : metaPanelIds(session.meta);
    const maxClaims = numberField(c.req.query('maxClaims'));
    // 用会话行里记的模式与模型，而不是进程启动时的那一套：
    // 同一场会话重跑，必须和它当初跑的是同一种东西。
    const sessionModel = textField(session.meta['model']);
    const runModel = sessionModel === '' ? (effectiveLlmConfig().model || model) : sessionModel;
    const runClient = clientFor(session.llmMode, runModel);
    const runInput = {
      db,
      sessionId: id,
      client: runClient,
      model: runModel,
      panelIds: wantedIds.length > 0 ? wantedIds : undefined,
      maxClaims,
    };

    if (runningSessions.has(id)) {
      return c.json({ error: '该会话正在运行中，请等待当前质询完成。', code: 'session-running' }, 409);
    }
    runningSessions.add(id);

    if (c.req.query('stream') === '0') {
      try {
        const result = await runAndPersist(runInput);
        return c.json(summaryOf(result));
      } catch (err) {
        const message = messageOf(err);
        // 结构化错误体：界面按 code 说人话、按 hint 给出路
        return c.json(errorBodyOf(err), message.includes('已经跑过了') ? 409 : 500);
      } finally {
        runningSessions.delete(id);
      }
    }

    return streamSSE(c, async (stream) => {
      try {
        const result = await runAndPersist({
          ...runInput,
          onEvent: async (event, seq) => {
            await stream.writeSSE({ id: String(seq), event: event.type, data: JSON.stringify(event) });
          },
          // 分片走没有 id 的 stream 事件：它不属于事件日志，刷新页面就没了，
          // 因此不能占用断线续传的 seq 编号。
          onStream: async (chunk) => {
            await stream.writeSSE({ event: 'stream', data: JSON.stringify(chunk) });
          },
        });
        await stream.writeSSE({ event: 'result', data: JSON.stringify(summaryOf(result)) });
      } catch (err) {
        await stream.writeSSE({ event: 'fatal', data: JSON.stringify(fatalEvent(err)) });
      } finally {
        runningSessions.delete(id);
      }
    });
  });

  app.notFound((c) => c.json({ error: '没有这个接口：' + c.req.path }, 404));
  app.onError((err, c) => c.json(errorBodyOf(err), 500));

  return app;
}

export type { SessionView };
