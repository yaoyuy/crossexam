import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  acceptRevisions,
  ApiError,
  applyTemplate,
  createSession,
  deleteSession,
  discardRevisions,
  fetchCompare,
  fetchContracts,
  fetchGrowth,
  fetchDemo,
  fetchHealth,
  fetchInterviewers,
  fetchModels,
  fetchRevisions,
  fetchStats,
  fetchTailor,
  fetchTemplates,
  fetchOverview,
  getSession,
  importResumeFile,
  listSessions,
  deleteSupplement,
  reportDocxUrl,
  bundleUrl,
  ledgerUrl,
  reportHtmlUrl,
  reportUrl,
  saveSupplement,
  precheckPathOf,
  precheckRun,
  precheckSupported,
  streamRun,
  synthesizedCount,
} from './api.ts';
import type {
  Anchor,
  AppliedTemplate,
  CompareView,
  ContractView,
  DemoInfo,
  GrowthView,
  HealthInfo,
  HistoryOverview,
  InterviewerLibrary,
  JobDescription,
  LlmMode,
  Requirement,
  SessionSupplement,
  PrecheckResult,
  SessionSummary,
  SseEvent,
  TailorView,
  TemplateLibrary,
} from './api.ts';
import { DEFAULT_DIFFICULTY, DEFAULT_STYLE, nextPanel, PANEL_ORDER } from './contract.ts';
import { MODEL_NOTE_PENDING, modelNoteOf } from './runmode.ts';
import { personaBlurbOf, personaLabelOf } from './labels.ts';
import { markHelpSeen, markWizardSeen, shouldAutoOpenWizard } from './help.ts';
import { applyTheme, nextTheme, readStoredTheme, saveTheme, THEME_LABEL } from './theme.ts';
import type { Theme } from './theme.ts';
import { allAnchors, anchorsOfJd, initialSandbox, sandboxReducer, stateFromHistory, totalProbes } from './state.ts';
import { emptyDraftList, importJdFiles, jdImportNote, jdPayload, materialJds, previewJds } from './jds.ts';
import type { JdFileDraft } from './jds.ts';
import { acceptAll, choosableClaimIds, skippedReason as skippedReasonOf, toggleAccepted } from './revisions.ts';
import type { RevisedResume } from './revisions.ts';
import { RevisionBar } from './components/RevisionBar.tsx';
import { ErrorNotes } from './components/Bits.tsx';
import type { RunErrorLike } from './components/Bits.tsx';
import { ModeBanner, PrecheckGate } from './components/RunGuard.tsx';
import { ClaimBoard } from './components/ClaimBoard.tsx';
import { CompareBar } from './components/CompareBar.tsx';
import { GrowthPanel } from './components/GrowthPanel.tsx';
import { HelpPanel } from './components/HelpPanel.tsx';
import { IntakePanel } from './components/IntakePanel.tsx';
import { InterviewerStudio } from './components/InterviewerStudio.tsx';
import type { ImportNote, IntakeDraft } from './components/IntakePanel.tsx';
import { JdPane } from './components/JdPane.tsx';
import { CounterBoard } from './components/CounterBoard.tsx';
import { RequirementBoard } from './components/RequirementBoard.tsx';
import { ResumePane } from './components/ResumePane.tsx';
import { StageRail } from './components/StageRail.tsx';
import { TailorBar } from './components/TailorBar.tsx';
import { TemplatePicker } from './components/TemplatePicker.tsx';
import { HistoryPanel } from './components/HistoryPanel.tsx';
import { HomePage } from './components/HomePage.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { ReportPage } from './components/ReportPage.tsx';
import { SettingsPage } from './components/SettingsPage.tsx';
import { SideNav, TOOL_ITEMS, toolOf } from './components/SideNav.tsx';
import type { ToolId } from './components/SideNav.tsx';
import { Icon } from './components/Icon.tsx';

const PracticeStudioPage = lazy(() => import('./components/tools/PracticeStudioPage.tsx'));
const ResumeScannerPage = lazy(() => import('./components/tools/ResumeScannerPage.tsx'));
const JdRadarPage = lazy(() => import('./components/tools/JdRadarPage.tsx'));
const CompanyBoardPage = lazy(() => import('./components/tools/CompanyBoardPage.tsx'));
const WeaknessBookPage = lazy(() => import('./components/tools/WeaknessBookPage.tsx'));
const GateLabPage = lazy(() => import('./components/tools/GateLabPage.tsx'));
const PlaybooksPage = lazy(() => import('./components/tools/PlaybooksPage.tsx'));
import { CommandPalette } from './components/CommandPalette.tsx';
import type { CommandItem } from './components/CommandPalette.tsx';
import { DEFAULT_PAGE, PAGE_ITEMS, pageOf } from './pages.ts';
import type { PageId } from './pages.ts';

/** 初始投料：一份空简历、一行空 JD。JD 列表先摆一行，让人知道这里可以贴。 */
const emptyIntake = (): IntakeDraft => ({ resumeText: '', jds: emptyDraftList(), jobTitle: '' });
const DEFAULT_PANEL: string[] = ['tech', 'hr', 'hiring_manager'];
// 慢放模式下分片的节拍：40 ms 吐 3 片，约合每秒 75 片。
// 比阶段事件（220 ms）快得多，所以字是连着出来的，而阶段仍在慢慢推进。
const STREAM_TICK_MS = 40;
const STREAM_BATCH = 3;

/** 从地址栏的 #/xxx 读页名。读不出来就是首页（没有 hash 也是首页）。 */
function readPageFromHash(): PageId {
  if (typeof location === 'undefined') return DEFAULT_PAGE;
  return pageOf(location.hash.replace(/^#\/?/, ''));
}

/** 从地址栏的 #/tool/<id>?role=<roleId> 读独立工具页 id（兼容 query 参数透传）。 */
function readToolFromHash(): ToolId | null {
  if (typeof location === 'undefined') return null;
  const raw = location.hash.replace(/^#\/?/, '');
  if (!raw.startsWith('tool/')) return null;
  const pathPart = raw.slice(5).split('?')[0] ?? '';
  return toolOf(pathPart);
}

interface CheatsheetEntry {
  title: string;
  detail?: string;
}

interface CheatsheetSnapshot {
  generatedAt: string;
  favoriteRoles: CheatsheetEntry[];
  favoriteScripts: CheatsheetEntry[];
  sessionTitle: string | null;
  weakClaims: { id: string; text: string; suggestion?: string }[];
  counterQuestions: { id: string; question: string; why: string }[];
}

function readFavoriteListFromStorage(keys: string[]): CheatsheetEntry[] {
  if (typeof localStorage === 'undefined') return [];
  const results: CheatsheetEntry[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null || raw.trim().length === 0) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim().length > 0) {
          const t = item.trim();
          if (!seen.has(t)) {
            seen.add(t);
            results.push({ title: t });
          }
        } else if (typeof item === 'object' && item !== null) {
          const rec = item as Record<string, unknown>;
          const title =
            typeof rec['roleName'] === 'string'
              ? rec['roleName']
              : typeof rec['question'] === 'string'
                ? rec['question']
                : typeof rec['title'] === 'string'
                  ? rec['title']
                  : typeof rec['label'] === 'string'
                    ? rec['label']
                    : typeof rec['id'] === 'string'
                      ? rec['id']
                      : '';
          if (title.length === 0 || seen.has(title)) continue;
          seen.add(title);
          const detailParts = [
            typeof rec['industryName'] === 'string' ? rec['industryName'] : '',
            typeof rec['summary'] === 'string' ? rec['summary'] : '',
            typeof rec['intent'] === 'string' ? rec['intent'] : '',
            typeof rec['signal'] === 'string' ? rec['signal'] : '',
            typeof rec['rubricHint'] === 'string' ? rec['rubricHint'] : '',
          ].filter((s) => s.length > 0);
          results.push({
            title,
            ...(detailParts.length > 0 ? { detail: detailParts.join(' · ') } : {}),
          });
        }
      }
    } catch {
      // 忽略格式不兼容的本地存储项
    }
  }
  return results;
}

function buildCheatsheetMarkdown(snap: CheatsheetSnapshot): string {
  const lines: string[] = [
    '# CrossExam 考前速查单',
    '',
    `> 生成时间：${snap.generatedAt}`,
    '',
  ];

  lines.push('## 一、已收藏岗位');
  if (snap.favoriteRoles.length === 0) {
    lines.push('- 暂无已收藏岗位。可在「160 岗位与剧本库」中收藏目标岗位，导出时将自动汇总到此处。');
  } else {
    for (const item of snap.favoriteRoles) {
      lines.push(item.detail ? `- **${item.title}**：${item.detail}` : `- **${item.title}**`);
    }
  }
  lines.push('');

  lines.push('## 二、已收藏话术与反问剧本');
  if (snap.favoriteScripts.length === 0) {
    lines.push('- 暂无已收藏话术。可在「160 岗位与剧本库」中勾选或收藏高频追问与反问剧本。');
  } else {
    for (const item of snap.favoriteScripts) {
      lines.push(item.detail ? `- **${item.title}**\n  - 要点：${item.detail}` : `- ${item.title}`);
    }
  }
  lines.push('');

  if (snap.sessionTitle !== null || snap.weakClaims.length > 0 || snap.counterQuestions.length > 0) {
    lines.push(`## 三、当前质询场次重点${snap.sessionTitle ? `（${snap.sessionTitle}）` : ''}`);
    if (snap.weakClaims.length > 0) {
      lines.push('### 待补强简历主张');
      for (const claim of snap.weakClaims) {
        lines.push(`- **${claim.id}**：${claim.text}`);
        if (claim.suggestion) lines.push(`  - 改写建议：${claim.suggestion}`);
      }
      lines.push('');
    }
    if (snap.counterQuestions.length > 0) {
      lines.push('### 面试反问清单');
      for (const q of snap.counterQuestions) {
        lines.push(`- **${q.id}**：${q.question}`);
        if (q.why) lines.push(`  - 为什么值得问：${q.why}`);
      }
      lines.push('');
    }
  }

  lines.push('---', '_由 CrossExam 质询室本地生成，全程不上传第三方。_', '');
  return lines.join('\n');
}

/** 投料台上的运行模式三选一。文案与新手教程里的模式对照表同一套口径。 */
const MODE_CHOICES: { value: LlmMode; label: string; hint: string }[] = [
  {
    value: 'replay',
    label: '离线回放',
    hint: '读仓库里已经录好的卡带，全程不联网、不需要 API Key：克隆后即可本地零配置运行，结果可复现。',
  },
  {
    value: 'live',
    label: '联网直连',
    hint: '真调模型，什么都不落盘：需要后端配好 LLM_BASE_URL 与 LLM_API_KEY。',
  },
  {
    value: 'record',
    label: '联网录制',
    hint: '真调模型，并把这一场的提示词与回复存成新卡带：下次就能用回放模式原样重演。',
  },
];

function numberText(value: number): string {
  return value.toLocaleString('zh-CN');
}

/**
 * 跑一场需要的全部输入。抽成类型是因为闸门上的「仍然按这份材料跑一次」要原样重放一次，
 * 而它拿不到当初那次点击的参数。
 */
interface RunInput {
  resumeText: string;
  /** 交给服务端的 JD；空白行已经被剔掉了 */
  jds: { title: string; text: string }[];
  /** 投料台里那几份原始草稿：用来把服务端回的编号与正文对上 */
  draftJds: IntakeDraft['jds'];
  jobTitle: string;
  /** 从哪一场改完再跑出来的；普通的一场是 null */
  parentSessionId: string | null;
  /** 跳过开跑前的离线预检：预检判错了，人得能强行跑 */
  skipPrecheck?: boolean;
}

/**
 * 把一条 SSE 错误事件读成界面口径。
 * 为什么要在 App 里单独截一道：state.ts 的 sandbox.errors 只留 message + fatal（旧约定，
 * 那一层不归本次改动），而「说人话 + 下一步动作」恰恰要靠 code 与 hint，所以在这里留一份原件。
 * 认不出来就退回 null——宁可少一条人话提示，也不要瞎猜一个错误类型。
 */
function asRunError(event: SseEvent): RunErrorLike | null {
  if (event.event !== 'error' && event.event !== 'fatal') return null;
  const data = event.data;
  if (typeof data !== 'object' || data === null) return null;
  const raw = data as { message?: unknown; fatal?: unknown; code?: unknown; hint?: unknown };
  return {
    message: typeof raw.message === 'string' ? raw.message : '质询没能开始',
    // fatal 这个事件名本身就是在说「这一场断了」，不看 data 里那个字段
    fatal: event.event === 'fatal' ? true : raw.fatal !== false,
    code: typeof raw.code === 'string' ? raw.code : null,
    hint: typeof raw.hint === 'string' ? raw.hint : null,
  };
}

/**
 * 服务端推的「这一场合成过多少条」。
 * 只在真的合成过时才推（没推就是 0 条合成），所以这里认不出来就返回 null，
 * 而不是替服务端断言一个 0——横幅上「0 条」和「没说」是两句不同的话。
 */
function asSyntheticCount(event: SseEvent): number | null {
  if (event.event !== 'synthetic') return null;
  const data = event.data;
  if (typeof data !== 'object' || data === null) return null;
  const count = (data as { count?: unknown }).count;
  return typeof count === 'number' && Number.isFinite(count) ? count : null;
}

export function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [demo, setDemo] = useState<DemoInfo | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [draft, setDraft] = useState<IntakeDraft>(emptyIntake);
  // 面板里存的是 id 字符串：预设是角色名，自定义是 custom-xxx，两者同一个数组
  const [panel, setPanel] = useState<string[]>(DEFAULT_PANEL);
  // 面试官库（预设 + 自建）。它决定面板上能挑谁，也决定「这一位是不是已经删了」
  const [library, setLibrary] = useState<InterviewerLibrary | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  // 岗位模板库（只读）+ 上一次「一键采用」的结果。结果留着是为了在界面上说清装了什么，
  // 而不是让用户自己回去核对 JD 换没换、面试官换成了谁。
  const [templateLib, setTemplateLib] = useState<TemplateLibrary | null>(null);
  const [appliedTemplate, setAppliedTemplate] = useState<AppliedTemplate | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [pace, setPace] = useState(0);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [importNote, setImportNote] = useState<ImportNote | null>(null);
  // 岗位要求那条导入通道自己一条提示：两个块各自说各自的事，不共用一行字
  const [jdNote, setJdNote] = useState<ImportNote | null>(null);
  // 右栏要看的两份原文：简历与岗位要求。jds 只在跑过一场之后才有服务端给的编号，
  // 没跑过时由投料台里的草稿现算（见 shownJds）。
  const [material, setMaterial] = useState<{ resumeText: string; title: string; jds: JobDescription[] }>({
    resumeText: '',
    title: '',
    jds: [],
  });
  // 右栏正在看哪一份 JD；多份时靠它切换
  const [activeJdId, setActiveJdId] = useState<string | null>(null);
  const [contracts, setContracts] = useState<ContractView[] | null>(null);
  // 这一场用什么跑：默认跟随服务端启动时的模式，页面上可以逐场改。
  const [runMode, setRunMode] = useState<LlmMode>('replay');
  const [runModel, setRunModel] = useState('');
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [modelNote, setModelNote] = useState<string | null>(null);
  // 这一场问多深：默认档由服务端决定，页面上可以逐场改。预算写在渲染出的提示词里，
  // 所以换档 = 换契约指纹，界面上的契约视图会跟着重算。
  const [difficulty, setDifficulty] = useState<string>(DEFAULT_DIFFICULTY);
  const [difficultyChoices, setDifficultyChoices] = useState<{ id: string; label: string; hint: string }[]>([]);
  // 这一场改写建议改多狠。与追问强度是两条独立的轴：问得多狠不决定改得多狠。
  // 它不进契约指纹（契约描述谁在问），但会写进改写阶段的提示词，所以换档 = 换卡带。
  const [style, setStyle] = useState<string>(DEFAULT_STYLE);
  const [styleChoices, setStyleChoices] = useState<{ id: string; label: string; hint: string }[]>([]);
  const [theme, setTheme] = useState<Theme>(readStoredTheme);
  // 第一次打开自动弹一次**向导**；点过「开始用」或「跳过」之后就不再打扰。
  // 教程改成手动打开（头部与设置页各有一个入口）：首开只弹一层，不然两层弹层会打架。
  const [helpOpen, setHelpOpen] = useState(false);
  const [sandbox, dispatch] = useReducer(sandboxReducer, initialSandbox);
  // 改完的简历（没采纳过是 null）。它与「原文」是同一份材料的两种视图，
  // 所以只存一份状态，显示哪一版由 viewing 决定，而不是缓存两段文本。
  const [revised, setRevised] = useState<RevisedResume | null>(null);
  // 这一批勾了哪些建议。刻意不预填上一次的结果：勾选是「本次确认的清单」，
  // 用户重新打开就从头挑，避免「以为自己没改，其实还挂着三条旧勾」。
  const [chosen, setChosen] = useState<string[]>([]);
  const [revisionNote, setRevisionNote] = useState<string | null>(null);
  const [revisionBusy, setRevisionBusy] = useState(false);
  // 右栏现在显示哪一版：'original' 原文 / 'revised' 改完的 / 'tailored' 按岗位筛出来的一版
  const [viewing, setViewing] = useState<'original' | 'revised' | 'tailored'>('original');
  // 一岗一版（P12 · ③）：按某一份 JD 现筛出来的一版。null = 还没筛过。
  // 它不落库、不进 session，换场次或重新筛就整块替换——它是一次现算的结果。
  const [tailored, setTailored] = useState<TailorView | null>(null);
  const [tailoring, setTailoring] = useState(false);
  // 用户当场给自己补的那几句真话（一条主张一句）。它和改写建议一样，
  // 只在点「确认采纳」时才进简历，所以没必要另开一条确认链路。
  const [supplements, setSupplements] = useState<SessionSupplement[]>([]);
  // 上一次存或删补充说明的结果，按主张显示在那张卡片上；换场次就清掉
  const [supplementNote, setSupplementNote] = useState<{ claimId: string; text: string } | null>(null);
  // 这一版比上一版怎么样（P11 · C1）。null = 还没取到；服务端的 CompareView 自带
  // 「第一版」「上一版被删了」两档，所以这里的 null 只表示「还没问过服务端」。
  const [compare, setCompare] = useState<CompareView | null>(null);
  // 历史栏顶上那块跨场次统计（P11 · C2）。它与 sessions 一起刷新：
  // 列表变了统计就变了，两处分别取会出现「列表有 3 场、统计说 2 场」。
  const [overview, setOverview] = useState<HistoryOverview | null>(null);
  // 成长档案（P12 · ②）：沿版本链往上走的那些版。open 与数据分开，
  // 因为「打开抽屉」是一次读库，「点了才取」比每次跑完都取省事也省流量。
  const [growth, setGrowth] = useState<GrowthView | null>(null);
  const [growthOpen, setGrowthOpen] = useState(false);
  // 左侧栏现在有六页（P15）。页名写进地址栏：刷新停原地，也能把某一页直接发给别人。
  const [page, setPage] = useState<PageId>(readPageFromHash);
  // 5 大独立专业工具台：支持 Hash #/tool/<id> 直达，切回 6 大主导航时自动清空
  const [activeTool, setActiveTool] = useState<ToolId | null>(readToolFromHash);
  // 多步新手向导：第一次打开自动走一遍，之后从首页或设置页手动重看
  const [wizardOpen, setWizardOpen] = useState(() => shouldAutoOpenWizard());
  // F05 全局命令面板（⌘K / Ctrl+K），默认关闭
  const [commandOpen, setCommandOpen] = useState(false);
  // 顶栏统一导出 Apple Popover 开关与锚定容器
  const [exportOpen, setExportOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  // F06 质询台 J/K 快捷键聚焦的主张 id
  const [activeClaimId, setActiveClaimId] = useState<string | null>(null);
  // 开跑前的离线预检结论：非 null 就表示「这一场离线跑不了，先别急着建会话」。
  // 它只影响提示与出不出闸门，不改跑场路径——预检接口没有时它是 null，一切照旧。
  const [runGate, setRunGate] = useState<PrecheckResult | null>(null);
  // 最近一条结构化错误（带 code/hint 的原件）：闸门之外的那条横幅靠它说人话
  const [runError, setRunError] = useState<RunErrorLike | null>(null);
  // 这一场里有几条是合成兜底数据。null = 服务端没标注，不是 0：把「没说」显示成 0
  // 等于替服务端保证「这一场全是模型真实产出」，那是造假。
  const [synthesized, setSynthesized] = useState<number | null>(null);
  // 上一次真正发出去的跑场输入：闸门上的「仍然跑一次」要原样重放它
  const lastRunRef = useRef<RunInput | null>(null);

  const queueRef = useRef<SseEvent[]>([]);
  const timerRef = useRef<number | null>(null);
  // 流式分片单独一条队列：它一秒可能来几十片，跟阶段事件同一个节拍会把人看睡
  const streamQueueRef = useRef<SseEvent[]>([]);
  const streamTimerRef = useRef<number | null>(null);
  const pollRef = useRef<number | null>(null);
  const streamingRef = useRef(false);
  // 正在删的会话 id：界面上先把行摘掉、请求还在路上，这段时间里再点同一行不再发第二次请求
  const deletingRef = useRef<Set<string>>(new Set());
  // 历史列表刷新的序号，用来丢掉乱序回来的旧结果（删两下就能撞上）
  const sessionsSeq = useRef(0);
  const paceRef = useRef(pace);

  useEffect(() => {
    paceRef.current = pace;
  }, [pace]);

  const refreshSessions = useCallback(async () => {
    // 这两份结果可能**乱序**回来：删掉 A 的刷新已经发出、删掉 B 的刷新后发先到，
    // 先发的那一份会把 A 那行塞回列表，界面上就多一条点不动的幽灵会话（点它只会得到 404）。
    // 用一个只增的序号当闸门：写入前对一次号，号变了就丢掉这一份。
    const seq = (sessionsSeq.current += 1);
    try {
      const list = await listSessions(20);
      if (sessionsSeq.current === seq) setSessions(list);
    } catch {
      // 历史列表拉不到不影响主流程，界面照样能跑新的质询
    }
    try {
      const view = await fetchOverview();
      if (sessionsSeq.current === seq) setOverview(view);
    } catch {
      // 统计取不到就把那块收起来（null），不影响别的功能
      if (sessionsSeq.current === seq) setOverview(null);
    }
  }, []);

  const refreshLibrary = useCallback(async () => {
    try {
      setLibrary(await fetchInterviewers());
    } catch {
      // 面试官库拉不到不影响预设阵容：面板照旧能用，只是少了自建的那几位
    }
  }, []);

  const refreshTemplates = useCallback(async () => {
    try {
      setTemplateLib(await fetchTemplates());
    } catch {
      // 模板库拉不到不影响主流程：自己贴简历、自己挑面试官照样能跑
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [loadedHealth, loadedDemo] = await Promise.all([fetchHealth(), fetchDemo()]);
        setHealth(loadedHealth);
        setDemo(loadedDemo);
        // 页面默认选中的模式 = 服务端当前的模式，先让两边说的是同一件事。
        setRunMode(loadedHealth.mode);
        // 档位清单与默认档都来自服务端：界面不自己编三档，也不自己决定默认哪一档。
        setDifficultyChoices(loadedHealth.difficulties ?? []);
        setDifficulty(loadedHealth.defaultDifficulty ?? DEFAULT_DIFFICULTY);
        setStyleChoices(loadedHealth.styles ?? []);
        setStyle(loadedHealth.defaultStyle ?? DEFAULT_STYLE);
      } catch (error) {
        setHint(error instanceof Error ? error.message : '连不上本地服务，请先 npm run dev');
      }
      await Promise.all([refreshSessions(), refreshLibrary(), refreshTemplates()]);
    })();
  }, [refreshSessions, refreshLibrary, refreshTemplates]);

  /**
   * 契约随面板变化重取：它是纯确定性接口，不调模型、不消耗预算。
   * 跑完一场之后再用会话里那份覆盖一次，就能看到「与运行时一致」的对账结论。
   */
  useEffect(() => {
    let alive = true;
    void fetchContracts(panel, difficulty)
      .then((data) => {
        if (alive) setContracts(data.contracts);
      })
      .catch(() => {
        if (alive) setContracts(null);
      });
    return () => {
      alive = false;
    };
  }, [panel, difficulty]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      if (streamTimerRef.current !== null) window.clearInterval(streamTimerRef.current);
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    },
    [],
  );

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /**
   * 事件泵：SSE 事件先排队，再按选定节奏放出去。
   * 「慢放」只是播放速度，不改变服务端算出来的任何结果；
   * 之所以需要它，是因为离线回放整场不到一秒，录演示视频时人眼跟不过来。
   */
  const drain = useCallback(() => {
    const next = queueRef.current.shift();
    if (next === undefined) {
      if (!streamingRef.current) stopTimer();
      return;
    }
    dispatch({ type: 'sse', name: next.event, data: next.data });
    if (paceRef.current === 0) drain();
  }, [stopTimer]);

  /** 每拍吐一小撮分片再排下一拍；队列空了就停表，不留空转的定时器 */
  const drainStream = useCallback(() => {
    const batch = streamQueueRef.current.splice(0, STREAM_BATCH);
    for (const chunk of batch) dispatch({ type: 'sse', name: chunk.event, data: chunk.data });
    if (streamQueueRef.current.length === 0 && streamTimerRef.current !== null) {
      window.clearInterval(streamTimerRef.current);
      streamTimerRef.current = null;
    }
  }, []);

  const pushEvent = useCallback(
    (event: SseEvent) => {
      // 结构化错误（code / hint）只在原始事件里有：先自己留一份，供横幅说人话
      const structured = asRunError(event);
      if (structured !== null) setRunError(structured);
      // 合成兜底的条数同理：不等跑完重新拉会话，跑到哪一条横幅就更新到哪，
      // 「这一场有多少不是真模型给的」必须当场看得见。
      const synthetic = asSyntheticCount(event);
      if (synthetic !== null) setSynthesized(synthetic);
      // 分片走自己那条更快的队列：即时模式下直接上屏，慢放模式下按小批次吐，
      // 这样离线回放也能看见字一个一个出来（整场回放本来不到一秒，人眼根本跟不上）。
      if (event.event === 'stream') {
        if (paceRef.current === 0) {
          dispatch({ type: 'sse', name: event.event, data: event.data });
          return;
        }
        streamQueueRef.current.push(event);
        if (streamTimerRef.current === null) {
          streamTimerRef.current = window.setInterval(drainStream, STREAM_TICK_MS);
        }
        return;
      }
      queueRef.current.push(event);
      if (paceRef.current === 0) {
        drain();
        return;
      }
      if (timerRef.current === null) timerRef.current = window.setInterval(drain, paceRef.current);
    },
    [drain],
  );

  /**
   * 跑一场。抽成独立函数是因为有两条入口：投料台点「开始质询」（简历是现在输入框里那份），
   * 以及「改完再跑一遍」（简历是改完的那一版，并且要把这一场记成上一场）。
   * 两条入口除这三处输入之外完全同一条路径，所以不能各写一份。
   */
  const runOnce = useCallback(
    async (input: RunInput) => {
      setBusy(true);
      let sessionId: string | null = null;
      // 新的一场开始前先把上一场的对比结论收起来：留着会让「比上次」说着另一场的事
      setCompare(null);

      try {
        const jobTitle = input.jobTitle.trim();
        const created = await createSession({
          resumeText: input.resumeText,
          jds: input.jds,
          ...(jobTitle.length > 0 ? { jobTitle } : {}),
          mode: runMode,
          ...(runMode === 'replay' || runModel.trim() === '' ? {} : { model: runModel.trim() }),
          // 阵容随会话落库：跑完之后再改面板，也不会把历史会话的面试官换掉
          interviewers: panel,
          // 档位同理：它决定这一场的预算与契约指纹，必须随会话固定下来
          difficulty,
          // 改写风格也随会话固定：跑完之后再改风格，不该把历史会话的建议换成另一档的说法
          style,
          // 版本链只在建档这一次写入，且父 id 由服务端校验存在，所以链在结构上不会成环
          ...(input.parentSessionId === null ? {} : { parentSessionId: input.parentSessionId }),
        });
        sessionId = created.id;
        // 服务端回的只有编号与标题，正文用刚提交的那几份对上——右栏立刻就能看 JD 原文
        setMaterial({
          resumeText: input.resumeText,
          title: created.jobTitle,
          jds: materialJds(created.jds, input.draftJds),
        });
        // 投料台也换成这一版：右栏与「历史会话」说的必须是同一份材料，
        // 否则用户点完「改完再跑一遍」回去改 JD，改的是上一版的草稿
        setDraft({ resumeText: input.resumeText, jds: input.draftJds, jobTitle: created.jobTitle });
        setActiveJdId(null);
        // 新的一场从零开始：上一场的改写与勾选不能跟过来
        setRevised(null);
        setChosen([]);
        setRevisionNote(null);
        setTailored(null);
        setViewing('original');
        setSupplements([]);
        setSupplementNote(null);
        // 新的一场还没跑完：合成条数退回「服务端没说」，别把上一场的数字挂在头上
        setSynthesized(null);
        queueRef.current = [];
        streamingRef.current = true;
        dispatch({ type: 'begin', sessionId: created.id });
        // 开跑就切到质询台：这一页是看过程的地方，留在投料台只会看到按钮变灰
        setPage('interview');
        void refreshSessions();

        const id = created.id;
        pollRef.current = window.setInterval(() => {
          void fetchStats(id)
            .then((stats) => dispatch({ type: 'telemetry', stats }))
            .catch(() => undefined);
        }, 800);

        await streamRun(id, { panel }, pushEvent);
      } catch (error) {
        const message =
          error instanceof ApiError || error instanceof Error ? error.message : '质询没能开始';
        dispatch({ type: 'sse', name: 'fatal', data: { message } });
        // 建档这一步就失败（比如选了联网却没配 Key）不会走 SSE，也得有人话出口：
        // 只丢给左栏那条 notice 的话，人站在投料台看不到，还得自己猜下一步
        setRunError({ message, fatal: true });
        if (error instanceof ApiError && error.status === 400) setPage('intake');
      } finally {
        streamingRef.current = false;
        if (paceRef.current === 0) drain();
        if (pollRef.current !== null) {
          window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
        setBusy(false);
        void refreshSessions();
        if (sessionId !== null) {
          void fetchStats(sessionId)
            .then((stats) => dispatch({ type: 'telemetry', stats }))
            .catch(() => undefined);
          void getSession(sessionId)
            .then((view) => {
              if (view.contracts.length > 0) setContracts(view.contracts);
              // 跑完这一场才问得到合成兜底条数：顶部横幅要常驻显示它
              setSynthesized(synthesizedCount(view));
            })
            .catch(() => undefined);
          // 跑完才问「比上次」：开跑时上一版是确定的，但这一版还没有判定，问了也是空
          void fetchCompare(sessionId)
            .then((view) => setCompare(view))
            .catch(() => setCompare(null));
        }
      }
    },
    [panel, runMode, runModel, difficulty, style, pushEvent, drain, refreshSessions],
  );

  /**
   * 跑一场的入口。抽成独立函数是因为有两条入口：投料台点「开始质询」（简历是现在输入框里那份），
   * 以及「改完再跑一遍」（简历是改完的那一版，并且要把这一场记成上一场）。
   * 两条入口除这三处输入之外完全同一条路径，所以不能各写一份。
   *
   * 它在建档之前先问一句预检：离线模式下这一场到底有没有卡带。
   * 服务端没有声明预检能力就根本不问（盲探会给控制台留 404），
   * 问了而失败（网络抖了 / 接口自己挂了）也一律当「不知道」放行——探测挡路比撞错更糟。
   */
  const startRun = useCallback(
    async (input: RunInput) => {
      if (busy) return;
      // 记下这一次的输入：闸门上那个「仍然按这份材料跑一次」要原样重放它
      lastRunRef.current = input;
      setHint(null);
      setRunError(null);
      setRunGate(null);
      // 服务端声明过预检就照它说的路由问；没声明则最多问一次，404 之后这一版页面不再问
      // （每场都盲探会在控制台留一片 404，截图与点测门禁都会因此变红）
      if (input.skipPrecheck !== true && precheckSupported(health)) {
        const verdict = await precheckRun(
          {
            resumeText: input.resumeText,
            jds: input.jds,
            ...(input.jobTitle.trim().length > 0 ? { jobTitle: input.jobTitle.trim() } : {}),
            mode: runMode,
            ...(runMode === 'replay' || runModel.trim() === '' ? {} : { model: runModel.trim() }),
            interviewers: panel,
            difficulty,
            style,
          },
          precheckPathOf(health),
        );
        if (verdict !== null && verdict.mode === 'replay' && verdict.coverable === false) {
          // 拦下来只是为了先说清「为什么跑不了」，而不是把路堵死：闸门上有三个出口
          setRunGate(verdict);
          setPage('intake');
          return;
        }
      }
      await runOnce(input);
    },
    [busy, runOnce, health, runMode, runModel, panel, difficulty, style],
  );

  /** 闸门第一个出口：换成内置演示简历并立刻跑一遍——它是唯一录过卡带的材料 */
  const handleRunDemo = useCallback(() => {
    if (demo === null) {
      setHint('示例简历还没加载好，稍等一下再点。');
      return;
    }
    setRunGate(null);
    void startRun({
      resumeText: demo.resume,
      jds: [{ title: '', text: demo.jd }],
      draftJds: [{ title: '', text: demo.jd }],
      jobTitle: demo.title,
      parentSessionId: null,
    });
  }, [demo, startRun]);

  /** 闸门第三个出口：预检只是一次快速判断，判错了不该把人锁在原地 */
  const handleRunAnyway = useCallback(() => {
    const last = lastRunRef.current;
    if (last === null) return;
    void startRun({ ...last, skipPrecheck: true });
  }, [startRun]);

  /** 预检说离线跑不了、而服务端其实已经配好 Key 时，一键切到联网直连（不自动开跑） */
  const handleSwitchLive = useCallback(() => {
    setRunMode('live');
    setRunGate(null);
  }, []);

  const handleRun = useCallback(() => {
    void startRun({
      resumeText: draft.resumeText,
      // 空白行不算一份 JD：粘错了留空，不该让服务端回一句「内容太短」
      jds: jdPayload(draft.jds),
      draftJds: draft.jds,
      jobTitle: draft.jobTitle,
      parentSessionId: null,
    });
  }, [startRun, draft]);

  /**
   * 改完再跑一遍：把改完的简历当成新简历，记下这一场是上一版，然后走同一条跑场路径。
   * 这才是「改得对不对」的闭环——只给建议不重跑，等于让人自己猜有没有用。
   */
  const handleRerun = useCallback(() => {
    if (revised === null || sandbox.sessionId === null) return;
    void startRun({
      resumeText: revised.text,
      jds: jdPayload(draft.jds),
      draftJds: draft.jds,
      jobTitle: draft.jobTitle,
      parentSessionId: sandbox.sessionId,
    });
  }, [startRun, revised, sandbox.sessionId, draft]);

  /**
   * 按这个岗位出一版（P12 · ③）。
   *
   * 与「改完再跑一遍」的分工：那个要跑模型、要落库、会产生新判定；这个不跑模型——
   * 只把原文里对不上这份 JD 的那几行去掉。点过一次之后右栏多出第三个视图。
   */
  const handleTailor = useCallback(
    (jdId: string) => {
      const id = sandbox.sessionId;
      if (id === null) return;
      setTailoring(true);
      // 筛哪一份，就把哪一份的原文切到当前：结论与输入必须同时看得见
      setActiveJdId(jdId);
      void fetchTailor(id, jdId)
        .then((view) => {
          setTailored(view);
          setViewing('tailored');
          setHint(view.ok ? view.headline : view.note);
        })
        .catch((error: unknown) => {
          setHint(error instanceof Error ? error.message : '这一版没能筛出来');
        })
        .finally(() => setTailoring(false));
    },
    [sandbox.sessionId],
  );

  const handleLoadSession = useCallback(async (id: string) => {
    setBusy(true);
    setHint(null);
    try {
      const view = await getSession(id);
      setMaterial({ resumeText: view.session.resumeText, title: view.session.jobTitle, jds: view.jds });
      setDraft({
        resumeText: view.session.resumeText,
        jds:
          view.jds.length > 0
            ? view.jds.map((jd) => ({ title: jd.title, text: jd.text }))
            : emptyDraftList(),
        jobTitle: view.session.jobTitle,
      });
      setActiveJdId(view.jds.length > 0 ? view.jds[0]!.id : null);
      const loaded = stateFromHistory(id, view.events, view.notices);
      dispatch({ type: 'load', state: loaded });
      if (view.contracts.length > 0) setContracts(view.contracts);
      // 历史会话可能早就采纳过改写：把那一版一起取回来，勾选状态照它回填
      const stored = await fetchRevisions(id).catch(() => null);
      setRevised(stored);
      setChosen(stored === null ? [] : [...stored.accepted]);
      setRevisionNote(null);
      setTailored(null);
      setViewing(stored === null ? 'original' : 'revised');
      setSupplements(view.supplements ?? []);
      setSupplementNote(null);
      // 历史会话也把「比上次」带回来：它是那一场的结论，不该只在刚跑完时看得见
      setCompare(await fetchCompare(id).catch(() => null));
      // 这两档是那一场的输入，跟著会话落过库：打开历史会话时把界面拨回当时的样子，
      // 否则用户会以为「我明明选的是敢改」——而报告与建议都是当年那一档产的。
      if (typeof view.difficulty === 'string' && view.difficulty !== '') setDifficulty(view.difficulty);
      if (typeof view.style === 'string' && view.style !== '') setStyle(view.style);
      // 这一场里有没有合成兜底数据：会话详情说了就照实显示；没说就是 null（不是 0）
      setSynthesized(synthesizedCount(view));
      // 打开历史会话时把上一场残留的闸门收起来：它说的是另一场的事
      setRunGate(null);
      // 但这一场自己炸过就得说：事件表重放出来的 errors 里留着当时那一条，
      // 只给左栏一句 notice 的话，人翻历史时不知道该干什么，所以照样走人话横幅。
      setRunError(loaded.errors.length > 0 ? loaded.errors[loaded.errors.length - 1]! : null);
      setHint('这是历史会话：过程由事件表重放，和当时直播看到的是同一条代码路径。');
      // 翻历史是为了看过程：直接把质询台摆出来，而不是让人回来再点一次
      setActiveTool(null);
      setPage('interview');
    } catch (error) {
      setHint(error instanceof Error ? error.message : '打不开这条会话');
    } finally {
      setBusy(false);
    }
  }, []);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      // 先从列表里摘掉，再发请求：这一行在请求回来之前就点了第二下的话，
      // 第二次会打到一个已经不存在的会话上（服务端如实回 404，控制台就留下一条报错）。
      // 但只把那一行从界面上抹掉还不够：DOM 要等下一次渲染才更新，同一帧里点到两下
      // 就会发出两个 DELETE。所以在路上就把这个 id 记下来，重入直接返回。
      if (deletingRef.current.has(id)) return;
      deletingRef.current.add(id);
      // 乐观摘掉这一行，同时把号一推：此刻还在路上的那一次刷新已经不认识这一版列表了，
      // 不能让它的结果把这一行又写回来。
      sessionsSeq.current += 1;
      setSessions((current) => current.filter((item) => item.id !== id));
      try {
        await deleteSession(id);
        if (sandbox.sessionId === id) dispatch({ type: 'reset' });
        await refreshSessions();
      } catch (error) {
        setHint(error instanceof Error ? error.message : '删不掉这条会话');
        await refreshSessions();
      } finally {
        deletingRef.current.delete(id);
      }
    },
    [sandbox.sessionId, refreshSessions],
  );

  const handleUseDemo = useCallback(() => {
    if (demo === null) {
      setHint('示例简历还没加载好，稍等一下再点。');
      return;
    }
    setDraft({ resumeText: demo.resume, jds: [{ title: '', text: demo.jd }], jobTitle: demo.title });
    setActiveJdId(null);
    // 从首页点进来时人还在首页：把材料摊开在投料台，下一步就是那颗「开始质询」
    setActiveTool(null);
    setPage('intake');
    setHint('已填入内置示例简历。这是合成素材，刻意留了两处「经不起追问」的表述给面试官抓。');
  }, [demo]);

  /**
   * 从 PDF / Word / 文本导入简历：服务端解出纯文字，直接填进输入框。
   * 这里刻意不自动开跑——导入的排版常有意外，先让人看一眼再决定。
   */
  const handleImportFile = useCallback((file: File) => {
    setImportNote({ tone: 'ok', text: '正在解析「' + file.name + '」…' });
    void importResumeFile(file)
      .then((imported) => {
        setDraft((current) => ({ ...current, resumeText: imported.text }));
        const kindLabel = imported.kind === 'pdf' ? 'PDF' : imported.kind === 'docx' ? 'Word' : '文本';
        setImportNote({
          tone: 'ok',
          text:
            '已从「' + imported.name + '」解析出 ' + String(imported.chars) + ' 字（' + kindLabel + '）。' +
            imported.notes.join(''),
        });
        setHint('导入的简历只写在这台机器上，随时可以改；确认无误再点「开始质询」。');
      })
      .catch((error: unknown) => {
        setImportNote({ tone: 'error', text: error instanceof Error ? error.message : '导入失败' });
      });
  }, []);

  /**
   * 从文件导入岗位要求：一次可以选多份，选中的顺序就是 J1..Jn 的顺序。
   * 服务端只负责把文件解成纯文字，标题取文件名——投料台上还能改。
   * 一个文件读不出来不影响其他几个：失败的单独说，成功的照样填进去。
   */
  const handleImportJds = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      setJdNote({ tone: 'ok', text: '正在解析 ' + String(files.length) + ' 个文件…' });
      void (async () => {
        const parsed: JdFileDraft[] = [];
        const failures: string[] = [];
        for (const file of files) {
          try {
            const imported = await importResumeFile(file);
            parsed.push({ name: imported.name, text: imported.text });
          } catch (error: unknown) {
            failures.push('「' + file.name + '」' + (error instanceof Error ? error.message : '解析失败'));
          }
        }
        const result = importJdFiles(draft.jds, parsed);
        setDraft((current) => ({ ...current, jds: result.jds }));
        const parts = [jdImportNote(result)];
        if (failures.length > 0) parts.push(failures.join(' '));
        setJdNote({
          tone: failures.length === files.length ? 'error' : 'ok',
          text: parts.join(''),
        });
        if (result.added > 0) {
          setHint('导入的岗位要求只写在这台机器上；标题默认取文件名，可以改。确认无误再点「开始质询」。');
        }
      })();
    },
    [draft.jds],
  );

  /**
   * 切到联网模式时才向后端要一次模型清单：默认的离线路径一个网络包都不发。
   * 后端没配好也照样给出下一步（缺哪个环境变量），而不是静默失败。
   */
  const handleRunModeChange = useCallback((mode: LlmMode) => {
    setRunMode(mode);
    // 换了模式，上一模式给出的离线预检结论就不再成立：闸门收回
    setRunGate(null);
    setModelOptions([]);
    setModelNote(null);
    if (mode === 'replay') return;
    setModelNote(MODEL_NOTE_PENDING);
    void fetchModels()
      .then((list) => {
        setModelOptions(list.models);
        setRunModel((current) => (current === '' ? list.defaultModel : current));
        // 提示文案与「是不是还在路上」都由 runmode.ts 决定：界面与点测看同一处判断。
        setModelNote(modelNoteOf(list));
      })
      .catch((error: unknown) => {
        setModelNote(error instanceof Error ? error.message : '模型清单没拉下来');
      });
  }, []);

  /**
   * 采纳改写。三条约束与 service 层一致：
   * 提交的是**本次勾选的全部**主张（不是增量）；每次服务端都从原文重算；
   * 改不动的会在「改完的简历」那份清单里带理由回来。
   */
  const handleAccept = useCallback(async () => {
    const id = sandbox.sessionId;
    if (id === null || revisionBusy) return;
    setRevisionBusy(true);
    setRevisionNote(null);
    try {
      const next = await acceptRevisions(id, chosen);
      setRevised(next);
      setViewing('revised');
      const skipped = next.skipped.length;
      setRevisionNote(
        '已按这次勾选改好简历：改成了 ' + String(next.applied.length) + ' 处' +
          (skipped > 0 ? '，有 ' + String(skipped) + ' 处改不动（下面写了原因）。' : '。') +
          '右栏现在是改完的版本，可以导出 PDF 或 Word。',
      );
    } catch (error) {
      setRevisionNote(error instanceof Error ? error.message : '采纳失败');
    } finally {
      setRevisionBusy(false);
    }
  }, [sandbox.sessionId, chosen, revisionBusy]);

  const handleDiscardRevisions = useCallback(async () => {
    const id = sandbox.sessionId;
    if (id === null || revisionBusy) return;
    setRevisionBusy(true);
    try {
      await discardRevisions(id);
      setRevised(null);
      setChosen([]);
      setViewing('original');
      setRevisionNote('已撤销全部采纳，右栏回到原文。');
    } catch (error) {
      setRevisionNote(error instanceof Error ? error.message : '撤销失败');
    } finally {
      setRevisionBusy(false);
    }
  }, [sandbox.sessionId, revisionBusy]);

  const handleToggleChoose = useCallback((claimId: string) => {
    setChosen((current) => toggleAccepted(current, claimId));
  }, []);

  /**
   * 存下用户自己补的那句真话。存下来只是记账，进不进简历由「确认采纳」决定——
   * 所以这里刻意不动 chosen：用户勾不勾是他的事，别替他做主。
   */
  const handleSaveSupplement = useCallback(
    async (claimId: string, text: string) => {
      const id = sandbox.sessionId;
      if (id === null) return;
      setSupplementNote(null);
      try {
        const row = await saveSupplement(id, claimId, text);
        setSupplements((current) => [
          ...current.filter((item) => item.claimId !== claimId),
          row,
        ]);
        setSupplementNote({
          claimId,
          text:
            '已记下 ' + claimId + ' 的补充说明。点「采纳」再确认，它才会进简历。',
        });
      } catch (error) {
        setSupplementNote({
          claimId,
          text: error instanceof Error ? error.message : '这句没能存下来',
        });
      }
    },
    [sandbox.sessionId],
  );

  const handleDeleteSupplement = useCallback(
    async (claimId: string) => {
      const id = sandbox.sessionId;
      if (id === null) return;
      setSupplementNote(null);
      try {
        await deleteSupplement(id, claimId);
        setSupplements((current) => current.filter((item) => item.claimId !== claimId));
        setSupplementNote({ claimId, text: '已删掉 ' + claimId + ' 的补充说明。' });
      } catch (error) {
        setSupplementNote({
          claimId,
          text: error instanceof Error ? error.message : '这句没能删掉',
        });
      }
    },
    [sandbox.sessionId],
  );

  const handleToggleRole = useCallback((id: string) => {
    setPanel((current) => nextPanel(current, id));
  }, []);

  const handleCloseStudio = useCallback(() => setStudioOpen(false), []);

  const handleClear = useCallback(() => {
    setDraft(emptyIntake());
    setMaterial({ resumeText: '', title: '', jds: [] });
    setActiveJdId(null);
    dispatch({ type: 'reset' });
    setHint(null);
    setImportNote(null);
    setJdNote(null);
    setRevised(null);
    setChosen([]);
    setRevisionNote(null);
    setViewing('original');
    setSupplements([]);
    setSupplementNote(null);
    setCompare(null);
  }, []);

  const handleCloseHelp = useCallback(() => {
    setHelpOpen(false);
    markHelpSeen();
  }, []);

  /**
   * 切页：同时把页名写进地址栏。这样刷新停在原地，也能把某一页直接发链接给别人。
   * 页名不另存状态——地址栏就是它唯一的事实来源。
   */
  const handlePickPage = useCallback((next: PageId) => {
    setActiveTool(null);
    setPage(next);
    if (typeof location !== 'undefined') location.hash = '/' + next;
  }, []);

  const handlePickTool = useCallback((tool: ToolId, roleId?: string) => {
    setActiveTool(tool);
    if (typeof location !== 'undefined') {
      location.hash =
        roleId !== undefined && roleId.trim().length > 0
          ? '/tool/' + tool + '?role=' + encodeURIComponent(roleId.trim())
          : '/tool/' + tool;
    }
  }, []);

  // 顶栏导出 Popover：点击外部或按 Esc 立即关闭
  useEffect(() => {
    if (!exportOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (exportMenuRef.current !== null && !exportMenuRef.current.contains(event.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [exportOpen]);

  // 同步精简文档标题（工具页标题严格控制在 15 字以内）
  const activeToolMeta = useMemo(
    () => (activeTool === null ? null : (TOOL_ITEMS.find((item) => item.id === activeTool) ?? null)),
    [activeTool],
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (activeToolMeta !== null) {
      document.title = activeToolMeta.label + ' · CrossExam';
    } else {
      const pageMeta = PAGE_ITEMS.find((item) => item.id === page);
      document.title = (pageMeta?.label ?? '首页') + ' · CrossExam 质询室';
    }
  }, [activeToolMeta, page]);

  // 浏览器前进/后退、手改地址栏都要跟着换页；否则「后退」只动地址栏不动界面
  useEffect(() => {
    const onHash = () => {
      const tool = readToolFromHash();
      if (tool !== null) {
        setActiveTool(tool);
      } else {
        setActiveTool(null);
        setPage(readPageFromHash());
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const handleCloseWizard = useCallback(() => {
    setWizardOpen(false);
    markWizardSeen();
  }, []);

  /**
   * 打开成长档案。点了才读库——它不像「比上次」每次跑完都得有，
   * 少一次后台请求也少一处要维护的时序；取不到就带着 null 打开，面板会说清为什么是空的。
   */
  const handleOpenGrowth = useCallback(() => {
    setGrowthOpen(true);
    const id = sandbox.sessionId;
    if (id === null) {
      setGrowth(null);
      return;
    }
    void fetchGrowth(id)
      .then((view) => setGrowth(view))
      .catch(() => setGrowth(null));
  }, [sandbox.sessionId]);

  const handleToggleTheme = useCallback(() => {
    // 只改 <html data-theme>，颜色全是 CSS 变量的事；顺手把选择记住
    setTheme((current) => {
      const next = nextTheme(current);
      applyTheme(next);
      saveTheme(next);
      return next;
    });
  }, []);

  /**
   * 面板上能挑谁：预设按固定顺序在前，自建按建库顺序在后。
   * 名字与简介一律从契约里取——自建面试官的中文名不在前端枚举里。
   */
  const interviewerChoices = useMemo(() => {
    // 库还没到（或者拉失败）时也要有预设可挑：面板不能因为一次请求而空掉。
    const byId = new Map<string, ContractView>();
    for (const view of library?.presets ?? []) byId.set(view.id, view);
    for (const view of library?.custom ?? []) byId.set(view.id, view);
    const presets = PANEL_ORDER.map((id) => {
      const view = byId.get(id);
      return {
        id,
        label: personaLabelOf(id, view?.contract.persona.name),
        blurb: personaBlurbOf(id, view?.contract.persona.blurb),
        custom: false,
      };
    });
    const custom = (library?.custom ?? []).map((view) => ({
      id: view.id,
      label: view.contract.persona.name,
      blurb: view.contract.persona.blurb,
      custom: true,
    }));
    return [...presets, ...custom];
  }, [library]);

  const missingInterviewers = useMemo(() => {
    if (library === null) return [];
    const known = interviewerChoices.map((item) => item.id);
    return panel.filter((id) => !known.includes(id));
  }, [library, interviewerChoices, panel]);

  /** 自建面试官的中文名：面板、追问列表、实时输出三处共用同一张表 */
  const interviewerName = useCallback(
    (id: string): string | undefined => {
      const found = interviewerChoices.find((item) => item.id === id);
      return found === undefined ? undefined : found.label;
    },
    [interviewerChoices],
  );
  /** 采用模板后那句提示里要用面试官的中文名；查不到就退回 id，不让提示出现空白 */
  const templateNameOf = useCallback(
    (id: string): string => interviewerName(id) ?? id,
    [interviewerName],
  );

  /**
   * 一键采用一套岗位模板：JD、示例简历、面试官阵容一起换。
   * 阵容由服务端算好（它顺手把模板自带的那位自建面试官存进库，按模板 id 幂等），
   * 界面只负责把结果填进去 —— 前端不引 shared 的聚合出口，算不了这件事。
   */
  const handleApplyTemplate = useCallback(
    async (id: string) => {
      setTemplateError(null);
      setTemplateBusy(true);
      try {
        const applied = await applyTemplate(id);
        setAppliedTemplate(applied);
        setDraft({
          resumeText: applied.template.resume,
          jds: [{ title: '', text: applied.template.jd }],
          jobTitle: applied.template.title,
        });
        setActiveJdId(null);
        setPanel(applied.panel);
        // 换了一份材料，上一次导入的提示（「已从 xx.pdf 解析出…」）就该消失
        setImportNote(null);
        await refreshLibrary();
      } catch (error) {
        setAppliedTemplate(null);
        setTemplateError(error instanceof Error ? error.message : '采用这套模板时出错了。');
      } finally {
        setTemplateBusy(false);
      }
    },
    [refreshLibrary],
  );

  /** 能勾选采纳的主张 id：有改写建议的，或自己补了一句真话的（判据在 revisions.ts 里） */
  const acceptCandidates = useMemo(
    () =>
      choosableClaimIds(
        sandbox.claims.map((item) => ({
          id: item.claim.id,
          hasSuggestion: item.suggestion !== null && item.suggestion.suggestion !== null,
        })),
        supplements.map((row) => row.claimId),
      ),
    [sandbox.claims, supplements],
  );

  /** 勾过却改不动的理由：只在「已经提交过一版」之后才查得到 */
  const skippedReason = useCallback((claimId: string): string | null => skippedReasonOf(revised, claimId), [revised]);

  /** 补充说明的存/删结果只显示在它自己那张卡片上，不抢「采纳改写」栏的位置 */
  const supplementNoteFor = useCallback(
    (claimId: string): string | null =>
      supplementNote !== null && supplementNote.claimId === claimId ? supplementNote.text : null,
    [supplementNote],
  );

  /** 右栏显示哪一版：没有改完的版本时，无论选哪个都只能是原文 */
  const shownRevised = viewing === 'revised' ? revised : null;
  /** 按岗位筛过的那一版：只在用户点过「按这个岗位出一版」之后才拿得出来 */
  const shownTailored = viewing === 'tailored' ? tailored : null;

  /** 右栏的 JD 原文：跑过就用服务端那份（带 J1..Jn 编号），没跑过就用投料台里的草稿现算 */
  const shownJds = useMemo(
    () => (material.jds.length > 0 ? material.jds : previewJds(draft.jds)),
    [material.jds, draft.jds],
  );
  const activeJd = shownJds.find((jd) => jd.id === activeJdId) ?? shownJds[0] ?? null;
  /** 这一份 JD 上被抽成要求的位置：JD 原文栏的高亮用它 */
  const jdHits = useMemo(() => (activeJd === null ? [] : anchorsOfJd(sandbox, activeJd.id)), [sandbox, activeJd]);
  /** 按编号取岗位要求：追问上那个「照 R1 问」的悬浮说明用它 */
  const requirementOf = useCallback(
    (id: string): Requirement | null => sandbox.requirements.find((item) => item.id === id) ?? null,
    [sandbox.requirements],
  );
  /** 按主张 id 取那句主张的话：要求对照里「对应主张 C1 · …」用它 */
  const claimTextOf = useCallback(
    (claimId: string): string | null => sandbox.claims.find((item) => item.claim.id === claimId)?.claim.text ?? null,
    [sandbox.claims],
  );
  const handleFocusJd = useCallback((anchor: Anchor | null) => dispatch({ type: 'focus-jd', anchor }), []);
  const handleFocusClaim = useCallback(
    (claimId: string) => {
      const found = sandbox.claims.find((item) => item.claim.id === claimId);
      if (found !== undefined) {
        setActiveClaimId(claimId);
        dispatch({ type: 'focus', anchor: found.claim.anchor });
      }
    },
    [sandbox.claims],
  );

  // F05 全局 ⌘K / Ctrl+K 命令面板 + F06 质询台 J/K 快捷键切换主张
  useEffect(() => {
    const isEditable = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }

      if (
        page !== 'interview' ||
        commandOpen ||
        wizardOpen ||
        helpOpen ||
        growthOpen ||
        studioOpen ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditable(event.target) ||
        sandbox.claims.length === 0
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key !== 'j' && key !== 'k') return;
      event.preventDefault();
      const claims = sandbox.claims;
      const currentIdx = activeClaimId === null ? -1 : claims.findIndex((c) => c.claim.id === activeClaimId);
      const nextIdx =
        key === 'j'
          ? currentIdx < 0
            ? 0
            : (currentIdx + 1) % claims.length
          : currentIdx <= 0
            ? claims.length - 1
            : currentIdx - 1;
      const next = claims[nextIdx];
      if (next === undefined) return;
      setActiveClaimId(next.claim.id);
      dispatch({ type: 'focus', anchor: next.claim.anchor });
      const card = document.querySelector('[data-claim-id="' + next.claim.id + '"]');
      if (card instanceof HTMLElement) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [page, commandOpen, wizardOpen, helpOpen, growthOpen, studioOpen, sandbox.claims, activeClaimId]);

  const handleOpenProvider = useCallback(() => {
    handlePickPage('intake');
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const toggle = document.querySelector('[data-shot="provider-toggle"]');
        if (toggle instanceof HTMLElement) {
          if (document.querySelector('[data-shot="provider-panel"]') === null) {
            toggle.click();
          }
          toggle.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
  }, [handlePickPage]);

  const buildCurrentCheatsheet = useCallback((): CheatsheetSnapshot => {
    const favoriteRoles = readFavoriteListFromStorage([
      'crossexam.playbooks.favorites',
      'crossexam.favorite-roles',
      'crossexam.saved-roles',
      'crossexam.bookmarks',
    ]);
    const favoriteScripts = readFavoriteListFromStorage([
      'crossexam.playbooks.scripts',
      'crossexam.favorite-scripts',
      'crossexam.saved-scripts',
      'crossexam.counter-scripts',
      'crossexam.playbook-bookmarks',
    ]);
    const weakClaims = sandbox.claims
      .filter((item) => item.verdict?.verdict !== null && item.verdict?.verdict !== undefined && item.verdict.verdict.kind !== 'solid')
      .map((item) => ({
        id: item.claim.id,
        text: item.claim.text,
        ...(item.suggestion?.suggestion?.after ? { suggestion: item.suggestion.suggestion.after } : {}),
      }));
    const counterQuestions = sandbox.counters.map((item) => ({
      id: item.id,
      question: item.text,
      why: item.reason,
    }));
    const now = new Date();
    const generatedAt = now.toLocaleString('zh-CN', { hour12: false });
    return {
      generatedAt,
      favoriteRoles,
      favoriteScripts,
      sessionTitle: material.title.trim().length > 0 ? material.title.trim() : null,
      weakClaims,
      counterQuestions,
    };
  }, [sandbox.claims, sandbox.counters, material.title]);

  const handleExportCheatsheetMd = useCallback(() => {
    const snap = buildCurrentCheatsheet();
    const md = buildCheatsheetMarkdown(snap);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    a.href = url;
    a.download = 'crossexam-cheatsheet-' + stamp + '.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportOpen(false);
  }, [buildCurrentCheatsheet]);

  const handlePrintCheatsheet = useCallback(() => {
    setExportOpen(false);
    window.requestAnimationFrame(() => {
      window.print();
    });
  }, []);

  const commandItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      ...PAGE_ITEMS.map((item) => ({
        id: 'nav-' + item.id,
        group: '跳转页面',
        label: '前往' + item.label,
        hint: item.blurb,
        keywords: item.id + ' page 导航',
        icon: item.icon,
        onRun: () => handlePickPage(item.id),
      })),
      ...TOOL_ITEMS.map((tool) => ({
        id: 'tool-' + tool.id,
        group: '专业工具箱',
        label: '打开' + tool.label,
        hint: tool.blurb,
        keywords: tool.keywords,
        icon: tool.icon,
        onRun: () => handlePickTool(tool.id),
      })),
      {
        id: 'toggle-theme',
        group: '快捷操作',
        label: '切换深色 / 浅色模式（当前：' + THEME_LABEL[theme] + '）',
        hint: '深浅两套配色共用语义变量，自动记忆',
        keywords: 'theme dark light 主题 配色 深色 浅色',
        icon: 'droplet',
        onRun: handleToggleTheme,
      },
      {
        id: 'run-demo',
        group: '快捷操作',
        label: '一键示例质询',
        hint: '装入演示简历与岗位并立刻体验完整流程',
        keywords: 'demo 示例 演示 质询',
        icon: 'rocket',
        onRun: handleUseDemo,
      },
      {
        id: 'open-studio',
        group: '工作台工具',
        label: '打开面试官工作室',
        hint: '自定义面试官人设、关注点与意图契约',
        keywords: 'studio interviewer 面试官 工作室 契约',
        icon: 'wand',
        onRun: () => setStudioOpen(true),
      },
      {
        id: 'open-growth',
        group: '工作台工具',
        label: '打开成长档案',
        hint: '查看跨版本改写轨迹与每条主张的演变结论',
        keywords: 'growth 成长 档案 版本链',
        icon: 'trending',
        onRun: handleOpenGrowth,
      },
      {
        id: 'open-help',
        group: '工作台工具',
        label: '打开新手教程与常见问题',
        hint: '四步上手、三种运行模式对照与隐私口径',
        keywords: 'help 教程 帮助 常见问题',
        icon: 'book',
        onRun: () => setHelpOpen(true),
      },
      {
        id: 'open-wizard',
        group: '工作台工具',
        label: '重看新手向导',
        hint: '快速走一遍六页结构与核心机制',
        keywords: 'wizard 向导 引导',
        icon: 'sparkles',
        onRun: () => setWizardOpen(true),
      },
    ];

    if (templateLib !== null) {
      for (const tpl of templateLib.templates) {
        items.push({
          id: 'tpl-' + tpl.id,
          group: '岗位模板',
          label: '套用模板：' + tpl.title,
          hint: tpl.industry + ' · 一键装入 JD、示例简历与面试官阵容',
          keywords: 'template 模板 ' + tpl.industry + ' ' + tpl.title,
          icon: 'clipboard',
          onRun: () => {
            handlePickPage('intake');
            void handleApplyTemplate(tpl.id);
          },
        });
      }
    }

    return items;
  }, [
    theme,
    templateLib,
    handlePickPage,
    handlePickTool,
    handleToggleTheme,
    handleUseDemo,
    handleOpenGrowth,
    handleApplyTemplate,
  ]);

  // 横幅上的下一步动作，只给现在这一步真能做的那几个：
  // 一场都没跑过时不给「重试」，服务端没配 Key 时不给「切到联网直连」。
  const errorActions: { label: string; onClick: () => void; primary?: boolean; dataShot?: string }[] = [];
  if (lastRunRef.current !== null) {
    errorActions.push({ label: '按现在这份材料重试一次', onClick: handleRunAnyway, primary: true, dataShot: 'error-retry' });
  }
  if (demo !== null) {
    errorActions.push({ label: '用演示简历跑一遍', onClick: handleRunDemo, dataShot: 'error-use-demo' });
  }
  if (health?.live?.ready === true) {
    errorActions.push({ label: '切到联网直连', onClick: handleSwitchLive, dataShot: 'error-switch-live' });
  }
  const hasReport = sandbox.sessionId !== null && sandbox.claims.length > 0;
  const reportHref = hasReport && sandbox.sessionId !== null ? reportUrl(sandbox.sessionId) : null;
  const reportPrintHref = hasReport && sandbox.sessionId !== null ? reportHtmlUrl(sandbox.sessionId, true) : null;
  const reportDocHref = hasReport && sandbox.sessionId !== null ? reportDocxUrl(sandbox.sessionId) : null;
  // 打包分享：一个文件带走整场。与上面三颗报告按钮同一个条件——没有主张就没有可打包的东西
  const bundleHref = hasReport && sandbox.sessionId !== null ? bundleUrl(sandbox.sessionId) : null;
  // 台账 Excel：把这一场的判断摊成能筛选的表，与打包分享同一个条件
  const ledgerHref = hasReport && sandbox.sessionId !== null ? ledgerUrl(sandbox.sessionId) : null;
  // 报告页里嵌的全文预览：用不打打印对话框的那一份（?print=1 那份会自己弹打印）
  const reportPreviewHref = sandbox.sessionId === null ? null : reportHtmlUrl(sandbox.sessionId, false);
  // 左侧栏角标：只标「有东西可看」的页，0 不显示（0 是个会让人以为坏了的信息）
  const navBadges: Partial<Record<PageId, string>> = {};
  if (sessions.length > 0) navBadges.history = String(sessions.length);
  if (sandbox.claims.length > 0) navBadges.interview = String(sandbox.claims.length) + ' 条主张';
  if (hasReport) navBadges.report = '可导出';
  const telemetry = sandbox.telemetry;

  const hasLiveStats = telemetry !== null || sandbox.eventCount > 0;
  const printCheatsheet = useMemo(() => buildCurrentCheatsheet(), [buildCurrentCheatsheet]);

  return (
    <div className="flex h-full flex-col bg-[var(--cx-bg)]">
      <header className="cx-topbar glass-toolbar sticky top-0 z-30 flex min-h-[48px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-5 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-ember-500 font-mono text-[10.5px] font-bold text-white"
          >
            CX
          </span>
          <span className="truncate text-[13.5px] font-semibold tracking-tight text-ink-100">
            CrossExam 质询室
          </span>
          {activeToolMeta === null ? null : (
            <span className="hidden items-center gap-1.5 truncate text-[12.5px] font-medium text-ink-400 sm:inline-flex">
              <span aria-hidden="true" className="text-ink-600">/</span>
              <span className="truncate text-ink-200" data-shot="topbar-tool-title">
                {activeToolMeta.label}
              </span>
            </span>
          )}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1">
          {hasLiveStats ? (
            <span
              className="mr-2 hidden font-mono text-[11px] text-ink-500 md:inline"
              title="本场运行遥测（回放模式下全部来自本地卡带）"
            >
              {telemetry === null
                ? '事件 ' + String(sandbox.eventCount) + ' · 追问 ' + String(totalProbes(sandbox))
                : '调用 ' +
                  String(telemetry.calls) +
                  ' · 回放 ' +
                  String(telemetry.replayedCalls) +
                  ' · 追问 ' +
                  String(totalProbes(sandbox)) +
                  ' · 事件 ' +
                  String(sandbox.eventCount) +
                  ' · token ' +
                  numberText(telemetry.inputTokens + telemetry.outputTokens)}
            </span>
          ) : null}

          <button
            type="button"
            className="topbar-btn"
            onClick={() => setCommandOpen(true)}
            title="打开全局命令与 160 岗位检索（⌘K / Ctrl+K）"
            data-shot="topbar-command"
          >
            <Icon name="search" size={13} />
            <span className="hidden sm:inline">检索</span>
            <kbd className="rounded border border-[var(--cx-hair-strong)] bg-[var(--cx-surface)] px-1 py-0.2 font-mono text-[10px] text-ink-400">
              ⌘K
            </kbd>
          </button>

          {/* 统一「导出」Apple Popover：收敛顶栏散落按钮，同时保持全部既有导出入口在 DOM 中可核验 */}
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              className={'topbar-btn ' + (exportOpen ? 'bg-[var(--cx-nav-active)] text-ink-100' : '')}
              aria-expanded={exportOpen}
              aria-haspopup="menu"
              onClick={() => setExportOpen((prev) => !prev)}
              title="导出考前速查单或本场质询报告"
              data-shot="topbar-export-trigger"
            >
              <Icon name="download" size={13} />
              <span>导出</span>
              <Icon name="chevron-down" size={11} className="opacity-70" />
            </button>

            <div
              role="menu"
              aria-label="导出菜单"
              data-shot="topbar-export-popover"
              className={
                'glass-popover absolute right-0 top-full z-40 mt-2 w-[272px] p-2 ' +
                (exportOpen ? 'block' : 'hidden')
              }
            >
              <div className="px-2.5 py-1.5">
                <p className="text-[11px] font-semibold tracking-wide text-ink-400">考前速查单</p>
                <p className="mt-0.5 text-[11px] text-ink-500">自动汇总已收藏岗位、话术与当前要点</p>
              </div>
              <div className="flex flex-col gap-0.5">
                <button
                  type="button"
                  role="menuitem"
                  data-shot="export-cheatsheet-md"
                  onClick={handleExportCheatsheetMd}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-100 transition-colors hover:bg-[var(--cx-nav-active)]"
                >
                  <Icon name="file" size={14} className="text-ember-500" />
                  <span className="min-w-0 flex-1 truncate">导出 Markdown 速查单</span>
                  <span className="font-mono text-[10.5px] text-ink-500">.md</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-shot="export-cheatsheet-print"
                  onClick={handlePrintCheatsheet}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[12.5px] font-medium text-ink-100 transition-colors hover:bg-[var(--cx-nav-active)]"
                >
                  <Icon name="report" size={14} className="text-ember-500" />
                  <span className="min-w-0 flex-1 truncate">打印 / 另存 A4 PDF</span>
                  <span className="font-mono text-[10.5px] text-ink-500">A4</span>
                </button>
              </div>

              <div className="my-2 border-t border-[var(--cx-hair)]" />

              <div className="px-2.5 py-1">
                <p className="text-[11px] font-semibold tracking-wide text-ink-400">本场质询报告</p>
              </div>
              {reportHref === null ? (
                <p className="px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-500">
                  完成一场质询后，可在此导出 Markdown、PDF、Word、离线分享包与 Excel 判定台账。
                </p>
              ) : (
                <div className="flex flex-col gap-0.5" role="group" aria-label="导出报告与台账">
                  <a
                    href={reportHref}
                    download
                    role="menuitem"
                    data-shot="report-md"
                    title="下载 Markdown 报告"
                    onClick={() => setExportOpen(false)}
                    className="flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink-100 no-underline transition-colors hover:bg-[var(--cx-nav-active)]"
                  >
                    <Icon name="file" size={14} className="text-ink-400" />
                    <span className="min-w-0 flex-1 truncate">Markdown 报告</span>
                    <span className="font-mono text-[10.5px] text-ink-500">.md</span>
                  </a>
                  <a
                    href={reportPrintHref ?? reportHref}
                    target="_blank"
                    rel="noreferrer"
                    role="menuitem"
                    title="打开可打印的报告页并调起打印对话框，选「另存为 PDF」即可"
                    data-shot="report-pdf"
                    onClick={() => setExportOpen(false)}
                    className="flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink-100 no-underline transition-colors hover:bg-[var(--cx-nav-active)]"
                  >
                    <Icon name="report" size={14} className="text-ink-400" />
                    <span className="min-w-0 flex-1 truncate">可打印 PDF 报告</span>
                    <span className="font-mono text-[10.5px] text-ink-500">PDF</span>
                  </a>
                  <a
                    href={reportDocHref ?? reportHref}
                    role="menuitem"
                    title="真正的 Word 文件（.docx）：打开就能继续编辑"
                    data-shot="report-docx"
                    onClick={() => setExportOpen(false)}
                    className="flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink-100 no-underline transition-colors hover:bg-[var(--cx-nav-active)]"
                  >
                    <Icon name="clipboard" size={14} className="text-ink-400" />
                    <span className="min-w-0 flex-1 truncate">Word 可编辑报告</span>
                    <span className="font-mono text-[10.5px] text-ink-500">.docx</span>
                  </a>
                  <a
                    href={bundleHref ?? reportHref}
                    download
                    role="menuitem"
                    title="把这整场打成一个文件：报告 + 简历原文 + 改动 + 事件时间线。没有外链，对方断网也能打开"
                    data-shot="bundle-html"
                    onClick={() => setExportOpen(false)}
                    className="flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink-100 no-underline transition-colors hover:bg-[var(--cx-nav-active)]"
                  >
                    <Icon name="rocket" size={14} className="text-ink-400" />
                    <span className="min-w-0 flex-1 truncate">离线分享包</span>
                    <span className="font-mono text-[10.5px] text-ink-500">.html</span>
                  </a>
                  <a
                    href={ledgerHref ?? reportHref}
                    download
                    role="menuitem"
                    title="判定台账 Excel：主张、追问、对照、被拦下的各一张表，拿去逐条改简历"
                    data-shot="ledger-xlsx"
                    onClick={() => setExportOpen(false)}
                    className="flex items-center gap-2.5 rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium text-ink-100 no-underline transition-colors hover:bg-[var(--cx-nav-active)]"
                  >
                    <Icon name="table" size={14} className="text-ink-400" />
                    <span className="min-w-0 flex-1 truncate">判定台账 Excel</span>
                    <span className="font-mono text-[10.5px] text-ink-500">.xlsx</span>
                  </a>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            className="topbar-btn"
            onClick={() => setHelpOpen(true)}
            title="四步上手、三种模式区别、隐私口径"
            data-shot="help-open"
          >
            新手教程
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={handleOpenGrowth}
            title="这一场所在的版本链：每条主张改了几回、现在什么结论"
            data-shot="growth-open"
          >
            成长档案
          </button>
          <button
            type="button"
            className="topbar-btn"
            onClick={handleToggleTheme}
            title="切换深色 / 浅色配色，选择会记住"
            data-shot="theme"
          >
            配色 {THEME_LABEL[theme]}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <SideNav
          page={page}
          activeTool={activeTool}
          onPick={handlePickPage}
          onPickTool={handlePickTool}
          sessions={sessions}
          activeSessionId={sandbox.sessionId}
          onLoadSession={(id) => void handleLoadSession(id)}
          onUseDemo={handleUseDemo}
          badges={navBadges}
        />

        <main
          className={
            'min-h-0 flex-1 overflow-auto bg-[var(--cx-bg)] ' +
            (activeTool === null && page === 'interview'
              ? 'px-4 py-3 sm:px-5'
              : 'scroll-edge-soft px-6 py-6 xl:px-8 xl:py-7')
          }
        >
          {/* 打印级 A4 考前速查单（仅 @media print 显示） */}
          <article className="print-only print-cheatsheet" aria-hidden="true">
            <h1>CrossExam 考前速查单</h1>
            <p style={{ fontSize: '10pt', color: '#59534b', margin: '0 0 12pt' }}>
              生成时间：{printCheatsheet.generatedAt}
              {printCheatsheet.sessionTitle ? ' · 当前场次：' + printCheatsheet.sessionTitle : ''}
            </p>
            <h2>一、已收藏岗位（{printCheatsheet.favoriteRoles.length}）</h2>
            {printCheatsheet.favoriteRoles.length === 0 ? (
              <p style={{ fontSize: '10.5pt', color: '#59534b' }}>
                暂无已收藏岗位。可在「160 岗位与剧本库」中收藏目标岗位。
              </p>
            ) : (
              printCheatsheet.favoriteRoles.map((item, idx) => (
                <div key={String(idx)} className="print-cheatsheet-card">
                  <strong>{item.title}</strong>
                  {item.detail ? <p style={{ margin: '3pt 0 0', fontSize: '10pt', color: '#59534b' }}>{item.detail}</p> : null}
                </div>
              ))
            )}
            <h2>二、已收藏话术与反问剧本（{printCheatsheet.favoriteScripts.length}）</h2>
            {printCheatsheet.favoriteScripts.length === 0 ? (
              <p style={{ fontSize: '10.5pt', color: '#59534b' }}>
                暂无已收藏话术。可在「160 岗位与剧本库」中收藏高频追问与反问剧本。
              </p>
            ) : (
              printCheatsheet.favoriteScripts.map((item, idx) => (
                <div key={String(idx)} className="print-cheatsheet-card">
                  <strong>{item.title}</strong>
                  {item.detail ? <p style={{ margin: '3pt 0 0', fontSize: '10pt', color: '#59534b' }}>{item.detail}</p> : null}
                </div>
              ))
            )}
            {printCheatsheet.weakClaims.length > 0 ? (
              <>
                <h2>三、待补强简历主张（{printCheatsheet.weakClaims.length}）</h2>
                {printCheatsheet.weakClaims.map((claim) => (
                  <div key={claim.id} className="print-cheatsheet-card">
                    <strong>{claim.id} · {claim.text}</strong>
                    {claim.suggestion ? (
                      <p style={{ margin: '3pt 0 0', fontSize: '10pt', color: '#59534b' }}>
                        改写建议：{claim.suggestion}
                      </p>
                    ) : null}
                  </div>
                ))}
              </>
            ) : null}
            {printCheatsheet.counterQuestions.length > 0 ? (
              <>
                <h2>四、面试反问清单（{printCheatsheet.counterQuestions.length}）</h2>
                {printCheatsheet.counterQuestions.map((q) => (
                  <div key={q.id} className="print-cheatsheet-card">
                    <strong>{q.id} · {q.question}</strong>
                    {q.why ? <p style={{ margin: '3pt 0 0', fontSize: '10pt', color: '#59534b' }}>理由：{q.why}</p> : null}
                  </div>
                ))}
              </>
            ) : null}
          </article>

          <div className={'print-hide-main ' + (activeTool === null && page === 'interview' ? 'h-full' : '')}>
          {activeTool !== null ? (
            <Suspense
              fallback={
                <div className="mx-auto flex w-full max-w-[1280px] items-center justify-center py-20 text-[13px] text-ink-400">
                  正在加载专业工具工作台…
                </div>
              }
            >
              {activeTool === 'practice' ? (
                <PracticeStudioPage sessionId={sandbox.sessionId} claims={sandbox.claims} />
              ) : activeTool === 'resume-scanner' ? (
                <ResumeScannerPage
                  initialResume={draft.resumeText}
                  onSendToIntake={(resumeText) => {
                    setDraft((prev) => ({ ...prev, resumeText }));
                    handlePickPage('intake');
                  }}
                />
              ) : activeTool === 'jd-radar' ? (
                <JdRadarPage
                  initialResume={draft.resumeText}
                  templateLib={templateLib}
                  onDrillForJd={(resumeText, jdTitle, jdText) => {
                    setDraft({
                      resumeText,
                      jds: [{ title: jdTitle, text: jdText }],
                      jobTitle: jdTitle,
                    });
                    setActiveJdId(null);
                    handlePickPage('intake');
                  }}
                />
              ) : activeTool === 'company-board' ? (
                <CompanyBoardPage />
              ) : activeTool === 'weakness-book' ? (
                <WeaknessBookPage />
              ) : activeTool === 'gate-lab' ? (
                <GateLabPage />
              ) : (
                <PlaybooksPage
                  templateLib={templateLib}
                  templateBusy={templateBusy}
                  onApplyTemplate={(id) => {
                    handlePickPage('intake');
                    void handleApplyTemplate(id);
                  }}
                />
              )}
            </Suspense>
          ) : (
            <>
          <ModeBanner
            mode={health === null ? null : runMode}
            synthesized={synthesized}
            cassetteDir={health === null ? '' : health.cassetteDir}
            {...(health?.live === undefined ? {} : { live: health.live })}
          />
          {runGate === null ? null : (
            <div className="mb-3">
              <PrecheckGate
                mode={runGate.mode}
                {...(runGate.reason === undefined && runGate.message === undefined
                  ? {}
                  : { message: runGate.reason ?? runGate.message })}
                demoReady={demo !== null}
                onUseDemo={handleRunDemo}
                onRunAnyway={handleRunAnyway}
                onSwitchLive={health?.live?.ready === true ? handleSwitchLive : null}
              />
            </div>
          )}
          {/*
            质询台左栏的 StageRail 也会把同一条错误说成人话，但那一条没有出口；
            这一条带「重试 / 换演示简历 / 切联网」，所以哪怕重复也要挂：
            出错的地方就是人站着的地方，不能让他跑到别的页面去找下一步。
          */}
          {runError === null ? null : (
            <div className="mb-3">
              <ErrorNotes errors={[runError]} actions={errorActions} />
            </div>
          )}
          {page === 'home' ? (
            <div className="w-full max-w-[1280px]">
              <HomePage
                health={health}
                overview={overview}
                sessions={sessions}
                busy={busy}
                onUseDemo={handleUseDemo}
                onOpenPage={handlePickPage}
                onOpenTool={handlePickTool}
                onLoadSession={(id) => void handleLoadSession(id)}
                onOpenWizard={() => setWizardOpen(true)}
              />
            </div>
          ) : null}

          {page === 'intake' ? (
            <div className="w-full max-w-[1280px]">
              <IntakePanel
            templatePicker={
              <TemplatePicker
                industries={templateLib?.industries ?? []}
                templates={templateLib?.templates ?? []}
                onApply={(id) => void handleApplyTemplate(id)}
                applied={appliedTemplate}
                nameOf={templateNameOf}
                busy={templateBusy || busy}
                error={templateError}
              />
            }
            draft={draft}
            onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
            panel={panel}
            onToggleRole={handleToggleRole}
            interviewerChoices={interviewerChoices}
            missingInterviewers={missingInterviewers}
            onOpenStudio={() => setStudioOpen(true)}
            pace={pace}
            onPaceChange={setPace}
            onUseDemo={handleUseDemo}
            onRun={() => void handleRun()}
            onClear={handleClear}
            busy={busy}
            hint={hint}
            onImportFile={handleImportFile}
            importNote={importNote}
            onImportJds={handleImportJds}
            jdImportNote={jdNote}
            runMode={runMode}
            onRunModeChange={handleRunModeChange}
            runModel={runModel}
            onRunModelChange={setRunModel}
            modeChoices={MODE_CHOICES}
            modelOptions={modelOptions}
            runModeNote={modelNote}
            difficulty={difficulty}
            difficultyChoices={difficultyChoices}
            onDifficultyChange={setDifficulty}
            style={style}
            styleChoices={styleChoices}
            onStyleChange={setStyle}
            contractView={contracts === null || contracts.length === 0 ? null : contracts[0]!}
              />
            </div>
          ) : null}

          {/*
            质询台：三列与以前一样（实时过程与阶段轨 / 三栏结论 / 两份原文与改写），
            区别只是「投料」不在这里了——贴材料属于投料台那一页。
            三列在 ≥1024px 时各占满一屏高、各自滚动（lg:h-full）：少了这个约束，
            三栏就会各自长到内容那么高，整页变成一个长条，左栏阶段轨、
            中栏主张、右栏原文会被整页一起卷走。
            断点从 xl 降到 lg 是因为 1024–1280 这一段正是笔记本与小屏演示的常见宽度：
            1024px 到 1536px 之间右栏只给 430px、左栏 210px，先把这一屏装下；
            如果这一段仍按 1600px 那套（左 300 / 右 660），中栏在 1280px 上只剩不到 100px，
            主张会一个字一行竖着排。真正宽到 1536px 以上才用回 300/660 那套原尺寸。
            真要窄到 <1024px 就退回上下堆叠（页本身能滚），宁可长一点也不横向溢出。
          */}
          {page === 'interview' ? (
            <div
              className="grid min-h-0 gap-3 lg:h-full lg:grid-cols-[230px_minmax(0,1fr)_minmax(0,420px)] 2xl:grid-cols-[290px_minmax(0,1fr)_minmax(0,620px)]"
              data-shot="interview-columns"
            >
              <aside className="flex min-h-0 flex-col" data-shot="col-rail">
                <StageRail
                  state={sandbox}
                  panel={panel}
                  health={health}
                  runMode={runMode}
                  contracts={contracts}
                  onFocusClaim={handleFocusClaim}
                />
              </aside>

              {/*
                中栏一体化垂直流式画布：彻底告别三层互相打架的小滚动条，
                以清爽分组标题 + 极细 1px hairline 分隔「主张与追问 / 岗位要求对照 / 轮到你了」。
              */}
              <div
                className="canvas-surface flex min-h-0 flex-col lg:overflow-y-auto"
                data-shot="col-boards"
              >
                <ClaimBoard
                  embedded
                  state={sandbox}
                  sessionId={sandbox.sessionId}
                  onFocus={(anchor) => dispatch({ type: 'focus', anchor })}
                  onFocusJd={handleFocusJd}
                  requirementOf={requirementOf}
                  interviewerName={interviewerName}
                  chosen={chosen}
                  onToggleChoose={handleToggleChoose}
                  skippedReason={skippedReason}
                  supplements={supplements}
                  onSaveSupplement={handleSaveSupplement}
                  onDeleteSupplement={handleDeleteSupplement}
                  supplementNoteFor={supplementNoteFor}
                  activeClaimId={activeClaimId}
                />
                <RequirementBoard
                  embedded
                  requirements={sandbox.requirements}
                  matches={sandbox.requirementMatches}
                  rejected={sandbox.requirementRejected}
                  summary={sandbox.requirementSummary}
                  jds={shownJds}
                  claimText={claimTextOf}
                  onFocusJd={handleFocusJd}
                  onFocusClaim={handleFocusClaim}
                />
                <CounterBoard
                  embedded
                  counters={sandbox.counters}
                  rejected={sandbox.counterRejected}
                  jds={shownJds}
                  onFocus={(anchor) => dispatch({ type: 'focus', anchor })}
                  onFocusJd={handleFocusJd}
                />
              </div>

              {/*
                右栏：安静优雅的文档阅读器（简历原文 + 岗位要求原文）与底部改写/版本闭环。
              */}
              <div className="flex min-h-0 flex-col gap-3 lg:overflow-y-auto" data-shot="col-material">
                <div className="grid min-h-[280px] flex-1 gap-3 2xl:grid-cols-2">
                  <ResumePane
                    text={material.resumeText}
                    title={material.title}
                    focus={sandbox.focus}
                    hits={allAnchors(sandbox)}
                    revised={shownRevised}
                    tailored={shownTailored}
                    onShowOriginal={() => setViewing('original')}
                    onShowRevised={() => setViewing('revised')}
                  />
                  <JdPane
                    jds={shownJds}
                    activeId={activeJdId}
                    onPick={setActiveJdId}
                    focus={sandbox.jdFocus}
                    hits={jdHits}
                    onTailor={sandbox.sessionId === null || busy ? null : handleTailor}
                    tailoring={tailoring}
                  />
                </div>
                {tailored === null || sandbox.sessionId === null ? null : (
                  <TailorBar
                    view={tailored}
                    sessionId={sandbox.sessionId}
                    showing={viewing === 'tailored'}
                    onShow={() => setViewing('tailored')}
                    onHide={() => setViewing(revised === null ? 'original' : 'revised')}
                  />
                )}
                <RevisionBar
                  sessionId={sandbox.sessionId}
                  revised={revised}
                  chosen={chosen}
                  candidates={acceptCandidates}
                  busy={revisionBusy}
                  note={revisionNote}
                  onToggle={handleToggleChoose}
                  onAcceptAll={() => setChosen(acceptAll(acceptCandidates))}
                  onClear={() => setChosen([])}
                  onSubmit={() => void handleAccept()}
                  onDiscard={() => void handleDiscardRevisions()}
                  onShowOriginal={() => setViewing('original')}
                  onRerun={revised === null || busy ? null : handleRerun}
                  rerunHint={
                    runMode === 'replay' && revised !== null
                      ? '离线回放只录了演示这一条路（一键示例 → 全部采纳那几条建议）。改过别处再点「改完再跑一遍」会找不到卡带，想试自己的改法就把模式切到「联网」。'
                      : null
                  }
                />
                <CompareBar view={compare} onOpenGrowth={handleOpenGrowth} />
              </div>
            </div>
          ) : null}

          {page === 'report' ? (
            <div className="w-full max-w-[1280px]">
              <ReportPage
                sessionId={sandbox.sessionId}
                jobTitle={material.title}
                hasReport={hasReport}
                hrefs={{
                  md: reportHref,
                  print: reportPrintHref,
                  docx: reportDocHref,
                  bundle: bundleHref,
                  ledger: ledgerHref,
                  html: reportPreviewHref,
                }}
                onOpenGrowth={handleOpenGrowth}
                onOpenPage={handlePickPage}
              />
            </div>
          ) : null}

          {page === 'history' ? (
            <div className="w-full max-w-[1280px]">
              <HistoryPanel
                sessions={sessions}
                overview={overview}
                activeSessionId={sandbox.sessionId}
                onLoadSession={(id) => void handleLoadSession(id)}
                onDeleteSession={(id) => void handleDeleteSession(id)}
              />
            </div>
          ) : null}

          {page === 'settings' ? (
            <div className="w-full max-w-[960px]">
              <SettingsPage
                theme={theme}
                onToggleTheme={handleToggleTheme}
                onOpenHelp={() => setHelpOpen(true)}
                onOpenWizard={() => setWizardOpen(true)}
                health={health}
                runMode={runMode}
                onOpenProvider={handleOpenProvider}
                onBackupRestored={() => void refreshSessions()}
              />
            </div>
          ) : null}
            </>
          )}
          </div>
        </main>
      </div>

      <OnboardingWizard open={wizardOpen} onClose={handleCloseWizard} onPage={handlePickPage} />

      <HelpPanel open={helpOpen} onClose={handleCloseHelp} />
      <GrowthPanel view={growth} open={growthOpen} onClose={() => setGrowthOpen(false)} />
      <InterviewerStudio
        open={studioOpen}
        onClose={handleCloseStudio}
        library={library}
        runMode={runMode}
        runModel={runModel}
        onChanged={() => void refreshLibrary()}
      />
      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        items={commandItems}
        onSelectRole={(roleId) => handlePickTool('playbooks', roleId)}
      />
    </div>
  );
}