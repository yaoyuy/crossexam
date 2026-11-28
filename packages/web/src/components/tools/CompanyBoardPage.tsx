import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateCompanyJob,
  parseBulkJdInput,
} from '@crossexam/shared/companyBoard.ts';
import type { CompanyBoardItem, CompanyJobItem } from '@crossexam/shared/companyBoard.ts';
import {
  checkBranchesBehind,
  computeResumeHash,
  createResumeDag,
  syncBranchToMaster,
} from '@crossexam/shared/resumeDag.ts';
import type {
  BranchBehindStatus,
  ResumeBranchNode,
  ResumeDagState,
} from '@crossexam/shared/resumeDag.ts';
import { Icon } from '../Icon.tsx';

export interface CompanyBoardPageProps {
  onOpenPage?: (p: string) => void;
}

const STORAGE_KEY = 'crossexam.workspace.companies.v1';

const DEMO_MASTER_RESUME = `张明远 · 后端与 AI 应用开发工程师（3 年经验）
核心技术栈：TypeScript、Node.js、Go、PostgreSQL、Redis、Docker、Kubernetes、RAG 检索增强、性能优化。

【核心经历 1 · 星云订单履约重构】
独立设计与实现订单履约核心网关与缓存预热模块，通过 Redis 多级缓存与降级开关，将高峰期 P99 延迟从 420ms 降至 165ms，日均稳定承载 80 万请求。

【核心经历 2 · 企业知识库 RAG 问答引擎】
从 0 到 1 搭建文档切分与混合检索链路，采用 BM25 + 向量重排方案，将 40 条业务黄金评测集 Recall@5 从 68% 提升至 92%，并建立确定性事实核查防幻觉闸门。

【新增成果 · 2026 Q3 全链路压测与成本治理】
独立主导双十一前全链路压测与连接池调优，排查慢查询 14 处，峰值吞吐提升 2.1 倍，同时减少 28% 无效计算节点开销。`;

const DEMO_OLD_MASTER_RESUME = `张明远 · 后端与 AI 应用开发工程师（3 年经验）
核心技术栈：TypeScript、Node.js、Go、PostgreSQL、Redis、Docker、Kubernetes、RAG 检索增强、性能优化。

【核心经历 1 · 星云订单履约重构】
独立设计与实现订单履约核心网关与缓存预热模块，通过 Redis 多级缓存与降级开关，将高峰期 P99 延迟从 420ms 降至 165ms，日均稳定承载 80 万请求。

【核心经历 2 · 企业知识库 RAG 问答引擎】
从 0 到 1 搭建文档切分与混合检索链路，采用 BM25 + 向量重排方案，将 40 条业务黄金评测集 Recall@5 从 68% 提升至 92%。`;

const DEMO_BULK_JDS = `## 后端开发工程师（高并发架构）
职责：负责核心交易与订单履约微服务开发，熟悉 Go / Node.js、Redis、PostgreSQL、Kubernetes、分布式缓存与高并发性能优化，参与全链路压测与稳定性治理。
要求：具备扎实的数据库调优与消息队列实战经验，抗压能力强，接受大小周与弹性加班，偶尔 996 冲刺上线，薪资面议，回报上不封顶。

## AI 应用工程师（RAG / Agent）
职责：负责企业级大模型应用与 RAG 检索增强系统研发，熟练使用 TypeScript / Python、向量数据库、提示词工程、模型微调与评测体系搭建，持续优化召回率与延迟。
要求：具备端到端落地经验，能够把控大模型幻觉治理与确定性校验，具备良好的跨部门协作能力。

## 全栈产品工程师（前端工程化）
职责：负责 Web 工作台与组件库架构演进，精通 TypeScript、React、Vite、状态管理、响应式布局与浏览器原理，配合完成自动化测试与 CI/CD 流水线。
要求：有 3 年以上复杂 B 端工作台开发经验，能独立推进需求分析与性能优化，扁平管理、狼性文化、自带电脑优先。`;

interface PersistedWorkspaceState {
  companies: CompanyBoardItem[];
  branches: ResumeBranchNode[];
  masterText: string;
  masterUpdatedAt: string;
  activeCompanyId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePersistedState(raw: unknown): PersistedWorkspaceState | null {
  if (!isRecord(raw)) return null;
  const companies = Array.isArray(raw['companies'])
    ? (raw['companies'] as CompanyBoardItem[]).filter(
        (c) => isRecord(c) && typeof c.id === 'string' && typeof c.name === 'string',
      )
    : [];
  const branches = Array.isArray(raw['branches'])
    ? (raw['branches'] as ResumeBranchNode[]).filter(
        (b) => isRecord(b) && typeof b.id === 'string' && typeof b.roleTitle === 'string',
      )
    : [];
  const masterText = typeof raw['masterText'] === 'string' ? raw['masterText'] : '';
  const masterUpdatedAt =
    typeof raw['masterUpdatedAt'] === 'string' ? raw['masterUpdatedAt'] : new Date().toISOString();
  const activeCompanyId =
    typeof raw['activeCompanyId'] === 'string'
      ? raw['activeCompanyId']
      : companies[0]?.id ?? null;
  return {
    companies,
    branches,
    masterText,
    masterUpdatedAt,
    activeCompanyId,
  };
}

function readLocalFallback(): PersistedWorkspaceState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parsePersistedState(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function writeLocalFallback(state: PersistedWorkspaceState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略隐私模式或配额限制
  }
}

function matchScoreTone(score: number): { badgeClass: string; barColor: string; label: string } {
  if (score >= 70) {
    return {
      badgeClass: 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]',
      barColor: 'bg-mint-500',
      label: '高匹配',
    };
  }
  if (score >= 40) {
    return {
      badgeClass: 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]',
      barColor: 'bg-[var(--cx-warn-fg)]',
      label: '中匹配',
    };
  }
  return {
    badgeClass: 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]',
    barColor: 'bg-rose-ink',
    label: '待补强',
  };
}

export function CompanyBoardPage(props?: CompanyBoardPageProps) {
  const [hydrated, setHydrated] = useState(false);
  const [syncBadge, setSyncBadge] = useState<'idle' | 'saving' | 'synced' | 'offline'>('idle');

  const [masterText, setMasterText] = useState<string>('');
  const [masterUpdatedAt, setMasterUpdatedAt] = useState<string>(() => new Date().toISOString());
  const [masterExpanded, setMasterExpanded] = useState<boolean>(false);

  const [companies, setCompanies] = useState<CompanyBoardItem[]>([]);
  const [branches, setBranches] = useState<ResumeBranchNode[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string | null>(null);

  // 新建公司表单
  const [newCompanyName, setNewCompanyName] = useState('');
  const [newCompanyIndustry, setNewCompanyIndustry] = useState('互联网 / 人工智能');
  const [newCompanyNote, setNewCompanyNote] = useState('');
  const [showNewCompanyForm, setShowNewCompanyForm] = useState(false);

  // 批量 JD 导入区
  const [bulkJdText, setBulkJdText] = useState('');
  const [importConfirmed, setImportConfirmed] = useState<string | null>(null);

  // DAG 分支详情展开与原位确认
  const [inspectedBranchId, setInspectedBranchId] = useState<string | null>(null);
  const [confirmedActions, setConfirmedActions] = useState<Record<string, string>>({});

  const saveTimerRef = useRef<number | null>(null);
  const userMutatedRef = useRef(false);

  const markConfirmed = useCallback((key: string, label: string) => {
    setConfirmedActions((prev) => ({ ...prev, [key]: label }));
    window.setTimeout(() => {
      setConfirmedActions((prev) => {
        if (prev[key] !== label) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 2600);
  }, []);

  // 启动时从 GET /api/workspace/companies 读取，失败降级 localStorage
  useEffect(() => {
    let cancelled = false;
    async function load() {
      let loaded: PersistedWorkspaceState | null = null;
      let fromServer = false;
      try {
        const res = await fetch('/api/workspace/companies');
        if (res.ok) {
          const data = (await res.json()) as unknown;
          const parsed = parsePersistedState(data);
          if (parsed) {
            loaded = parsed;
            fromServer = true;
          }
        }
      } catch {
        // 降级读取 localStorage
      }

      const local = readLocalFallback();
      const chosen =
        loaded && (loaded.companies.length > 0 || loaded.masterText.trim().length > 0 || !local)
          ? loaded
          : local;

      if (!cancelled) {
        if (chosen && !userMutatedRef.current) {
          setCompanies(chosen.companies);
          setBranches(chosen.branches);
          setMasterText(chosen.masterText);
          setMasterUpdatedAt(chosen.masterUpdatedAt);
          setActiveCompanyId(chosen.activeCompanyId ?? chosen.companies[0]?.id ?? null);
        }
        setSyncBadge(fromServer ? 'synced' : 'offline');
        setHydrated(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const masterHash = useMemo(() => computeResumeHash(masterText), [masterText]);

  const dagState = useMemo<ResumeDagState>(
    () => ({
      masterText,
      masterHash,
      masterUpdatedAt,
      branches,
    }),
    [masterText, masterHash, masterUpdatedAt, branches],
  );

  const behindReport = useMemo(() => checkBranchesBehind(dagState), [dagState]);

  const branchStatusById = useMemo(() => {
    const map = new Map<string, BranchBehindStatus>();
    for (const item of behindReport.branches) {
      map.set(item.branchId, item);
    }
    return map;
  }, [behindReport]);

  const branchNodeById = useMemo(() => {
    const map = new Map<string, ResumeBranchNode>();
    for (const b of branches) {
      map.set(b.id, b);
    }
    return map;
  }, [branches]);

  // 变更时防抖双写 localStorage 与 PUT /api/workspace/companies
  useEffect(() => {
    if (!hydrated) return;
    const payload: PersistedWorkspaceState = {
      companies,
      branches,
      masterText,
      masterUpdatedAt,
      activeCompanyId,
    };
    writeLocalFallback(payload);

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    setSyncBadge('saving');
    saveTimerRef.current = window.setTimeout(() => {
      void fetch('/api/workspace/companies', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          masterHash,
        }),
      })
        .then((res) => {
          setSyncBadge(res.ok ? 'synced' : 'offline');
        })
        .catch(() => {
          setSyncBadge('offline');
        });
    }, 450);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [hydrated, companies, branches, masterText, masterUpdatedAt, activeCompanyId, masterHash]);

  // 当主干简历变化时，实时重算所有岗位的匹配分与关键词缺口
  const activeCompany = useMemo(
    () => companies.find((c) => c.id === activeCompanyId) ?? companies[0] ?? null,
    [companies, activeCompanyId],
  );

  const rankedJobs = useMemo<CompanyJobItem[]>(() => {
    if (!activeCompany) return [];
    return activeCompany.jobs
      .map((job) =>
        evaluateCompanyJob(job.title, job.jdText, masterText, {
          id: job.id,
          branchId: job.branchId,
          createdAt: job.createdAt,
        }),
      )
      .sort((a, b) => b.matchScore - a.matchScore || a.riskCount - b.riskCount);
  }, [activeCompany, masterText]);

  const parsedBulkPreview = useMemo(() => parseBulkJdInput(bulkJdText), [bulkJdText]);

  const handleMasterChange = (nextText: string) => {
    setMasterText(nextText);
    setMasterUpdatedAt(new Date().toISOString());
  };

  const handleCreateCompany = () => {
    const cleanName = newCompanyName.trim();
    if (!cleanName) return;
    const now = new Date().toISOString();
    const id = `co-${computeResumeHash(`${cleanName}-${now}`).slice(0, 8)}`;
    const nextCompany: CompanyBoardItem = {
      id,
      name: cleanName,
      industry: newCompanyIndustry.trim() || '通用行业',
      note: newCompanyNote.trim() || undefined,
      jobs: [],
      updatedAt: now,
    };
    setCompanies((prev) => [nextCompany, ...prev]);
    setActiveCompanyId(id);
    setNewCompanyName('');
    setNewCompanyNote('');
    setShowNewCompanyForm(false);
    markConfirmed('create-company', `✓ 已创建「${cleanName}」`);
  };

  const handleDeleteCompany = (companyId: string) => {
    const target = companies.find((c) => c.id === companyId);
    const branchIdsToRemove = new Set(
      (target?.jobs ?? []).map((j) => j.branchId).filter((id): id is string => Boolean(id)),
    );
    setCompanies((prev) => {
      const remaining = prev.filter((c) => c.id !== companyId);
      if (activeCompanyId === companyId) {
        setActiveCompanyId(remaining[0]?.id ?? null);
      }
      return remaining;
    });
    if (branchIdsToRemove.size > 0) {
      setBranches((prev) => prev.filter((b) => !branchIdsToRemove.has(b.id)));
      if (inspectedBranchId && branchIdsToRemove.has(inspectedBranchId)) {
        setInspectedBranchId(null);
      }
    }
  };

  const handleImportBulkJds = () => {
    if (parsedBulkPreview.length === 0) return;
    const now = new Date().toISOString();

    let targetCompanyId = activeCompany?.id ?? null;
    if (!targetCompanyId) {
      const fallbackName = newCompanyName.trim() || '目标投递公司';
      const createdId = `co-${computeResumeHash(`${fallbackName}-${now}`).slice(0, 8)}`;
      const created: CompanyBoardItem = {
        id: createdId,
        name: fallbackName,
        industry: newCompanyIndustry.trim() || '互联网 / 人工智能',
        jobs: [],
        updatedAt: now,
      };
      setCompanies((prev) => [created, ...prev]);
      setActiveCompanyId(createdId);
      targetCompanyId = createdId;
    }

    const evaluatedJobs = parsedBulkPreview.map((entry, idx) =>
      evaluateCompanyJob(entry.title, entry.jdText, masterText, {
        id: `job-${computeResumeHash(`${targetCompanyId}-${entry.title}-${idx}-${now}`).slice(0, 10)}`,
        createdAt: now,
      }),
    );

    setCompanies((prev) =>
      prev.map((co) => {
        if (co.id !== targetCompanyId) return co;
        return {
          ...co,
          jobs: [...evaluatedJobs, ...co.jobs],
          updatedAt: now,
        };
      }),
    );
    setBulkJdText('');
    setImportConfirmed(`✓ 已导入 ${evaluatedJobs.length} 份 JD 并完成风险与匹配度评估`);
    window.setTimeout(() => {
      setImportConfirmed(null);
    }, 3200);
  };

  const handleLoadDemo = () => {
    userMutatedRef.current = true;
    const now = new Date().toISOString();
    const effectiveMaster = masterText.trim().length > 0 ? masterText : DEMO_MASTER_RESUME;
    const nextDag = createResumeDag(effectiveMaster, now);
    const oldHash = computeResumeHash(DEMO_OLD_MASTER_RESUME);

    const parsed = parseBulkJdInput(DEMO_BULK_JDS);
    const companyId = 'co-demo-xingyun';

    const branch1Id = 'br-demo-backend';
    const branch2Id = 'br-demo-ai';

    const jobs: CompanyJobItem[] = parsed.map((entry, idx) =>
      evaluateCompanyJob(entry.title, entry.jdText, effectiveMaster, {
        id: `job-demo-${idx + 1}`,
        branchId: idx === 0 ? branch1Id : idx === 1 ? branch2Id : undefined,
        createdAt: now,
      }),
    );

    const demoCompany: CompanyBoardItem = {
      id: companyId,
      name: '星云智算科技（示例）',
      industry: '互联网 / 大模型应用',
      note: '2026 秋招主投目标公司 · 已含 3 份不同匹配度与风险密度 JD',
      jobs,
      updatedAt: now,
    };

    const demoBranches: ResumeBranchNode[] = [
      {
        id: branch1Id,
        companyName: demoCompany.name,
        roleTitle: jobs[0]?.title ?? '后端开发工程师（高并发架构）',
        baseMasterHash: oldHash,
        branchText:
          DEMO_OLD_MASTER_RESUME +
          '\n\n【岗位定制补充】突出 Go / Redis 多级缓存与高并发订单网关容灾经验。',
        updatedAt: now,
      },
      {
        id: branch2Id,
        companyName: demoCompany.name,
        roleTitle: jobs[1]?.title ?? 'AI 应用工程师（RAG / Agent）',
        baseMasterHash: nextDag.masterHash,
        branchText:
          effectiveMaster +
          '\n\n【岗位定制补充】强化 BM25 + 向量重排检索评测口径与确定性防幻觉闸门。',
        updatedAt: now,
      },
    ];

    setMasterText(effectiveMaster);
    setMasterUpdatedAt(now);
    setCompanies((prev) => [demoCompany, ...prev.filter((c) => c.id !== companyId)]);
    setBranches((prev) => [
      ...demoBranches,
      ...prev.filter((b) => b.id !== branch1Id && b.id !== branch2Id),
    ]);
    setActiveCompanyId(companyId);
    setInspectedBranchId(branch1Id);
    markConfirmed('load-demo', '✓ 已载入示例公司、3 份 JD 与 2 份定制分支');
  };

  const handleUpsertBranchForJob = (company: CompanyBoardItem, job: CompanyJobItem) => {
    const now = new Date().toISOString();
    const existingId = job.branchId;
    const existingBranch = existingId ? branchNodeById.get(existingId) : undefined;

    if (existingBranch) {
      const synced = syncBranchToMaster(dagState, existingBranch.id, { mode: 'merge', now });
      setBranches(synced.branches);
      setInspectedBranchId(existingBranch.id);
      markConfirmed(`job-branch:${job.id}`, '✓ 已同步主干更新');
      return;
    }

    const newBranchId = `br-${computeResumeHash(`${company.id}-${job.id}-${now}`).slice(0, 10)}`;
    const keywordNote =
      job.missingKeywords.length > 0
        ? `【一岗一版定制要点 · ${job.title}】建议优先补齐关键词证据：${job.missingKeywords.slice(0, 6).join('、')}。`
        : `【一岗一版定制要点 · ${job.title}】主干已覆盖全部核心关键词，重点突出量化结果。`;
    const baseText = masterText.trim()
      ? `${masterText.trim()}\n\n${keywordNote}`
      : keywordNote;

    const newBranch: ResumeBranchNode = {
      id: newBranchId,
      companyName: company.name,
      roleTitle: job.title,
      baseMasterHash: masterHash,
      branchText: baseText,
      updatedAt: now,
    };

    setBranches((prev) => [newBranch, ...prev]);
    setCompanies((prev) =>
      prev.map((co) => {
        if (co.id !== company.id) return co;
        return {
          ...co,
          jobs: co.jobs.map((j) => (j.id === job.id ? { ...j, branchId: newBranchId } : j)),
          updatedAt: now,
        };
      }),
    );
    setInspectedBranchId(newBranchId);
    markConfirmed(`job-branch:${job.id}`, '✓ 已生成一岗一版分支');
  };

  const handleSyncBranch = (branchId: string, mode: 'merge' | 'overwrite' = 'merge') => {
    const nextDag = syncBranchToMaster(dagState, branchId, { mode });
    setBranches(nextDag.branches);
    markConfirmed(`sync:${branchId}`, mode === 'overwrite' ? '✓ 已主干覆盖同步' : '✓ 已合并同步主干');
  };

  const handleSyncAllBehind = () => {
    let working = dagState;
    for (const st of behindReport.branches) {
      if (st.behind) {
        working = syncBranchToMaster(working, st.branchId, { mode: 'merge' });
      }
    }
    setBranches(working.branches);
    markConfirmed('sync-all', `✓ 已全部同步 ${behindReport.behindCount} 份落后分支`);
  };

  const handleUpdateBranchText = (branchId: string, nextText: string) => {
    const now = new Date().toISOString();
    setBranches((prev) =>
      prev.map((b) => (b.id === branchId ? { ...b, branchText: nextText, updatedAt: now } : b)),
    );
  };

  const handleRemoveJob = (companyId: string, jobId: string) => {
    const targetCompany = companies.find((c) => c.id === companyId);
    const targetJob = targetCompany?.jobs.find((j) => j.id === jobId);
    setCompanies((prev) =>
      prev.map((co) =>
        co.id === companyId
          ? { ...co, jobs: co.jobs.filter((j) => j.id !== jobId), updatedAt: new Date().toISOString() }
          : co,
      ),
    );
    if (targetJob?.branchId) {
      setBranches((prev) => prev.filter((b) => b.id !== targetJob.branchId));
      if (inspectedBranchId === targetJob.branchId) {
        setInspectedBranchId(null);
      }
    }
  };

  const behindBranches = useMemo(
    () => behindReport.branches.filter((b) => b.behind),
    [behindReport],
  );

  const inspectedBranch = inspectedBranchId ? branchNodeById.get(inspectedBranchId) ?? null : null;
  const inspectedStatus = inspectedBranchId ? branchStatusById.get(inspectedBranchId) ?? null : null;

  return (
    <div
      className="mx-auto flex w-full max-w-[1360px] flex-col gap-5"
      data-shot="company-board-page"
      data-tool-page="company-board"
    >
      {/* 顶部标题卡 */}
      <header
        className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] px-5 py-4"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="layers" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                目标公司与批量 JD 看板
              </h1>
              <span className="badge badge-ember">DAG 主干 · 一岗一版</span>
              <span className="badge bg-[var(--cx-surface-2)] text-ink-300 tabular-nums">
                {syncBadge === 'saving'
                  ? '保存中…'
                  : syncBadge === 'synced'
                    ? '✓ 已持久化'
                    : '离线本地存储'}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              批量导入目标公司多份 JD 自动评估匹配分与 8 类黑话风险；主干简历更新后实时追踪所有「一岗一版」定制分支落后状态。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadDemo}
            className="btn btn-primary text-[12.5px]"
          >
            <Icon name={confirmedActions['load-demo'] ? 'check' : 'sparkles'} size={14} />
            {confirmedActions['load-demo'] ?? '一键填入示例公司与 3 份 JD'}
          </button>
          {props?.onOpenPage ? (
            <button
              type="button"
              onClick={() => props.onOpenPage?.('jd-radar')}
              className="btn btn-quiet text-[12.5px]"
            >
              <Icon name="target" size={14} />
              前往 JD 雷达
            </button>
          ) : null}
        </div>
      </header>

      {/* 主干简历与 DAG 落后提醒区 */}
      <section
        className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-[15px] font-semibold text-ink-100">主干简历（Master）与 DAG 状态</h2>
            <span className="rounded-full bg-[var(--cx-surface-2)] px-2.5 py-0.5 font-mono text-[11.5px] text-ink-300 tabular-nums">
              Hash: {masterHash.slice(0, 12)}
            </span>
            <span className="rounded-full bg-[var(--cx-surface-2)] px-2.5 py-0.5 text-[11.5px] text-ink-300 tabular-nums">
              分支总数 {behindReport.totalBranches} · 落后 {behindReport.behindCount}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setMasterExpanded((v) => !v)}
            className="btn btn-quiet py-1.5 text-[12px]"
            aria-expanded={masterExpanded}
          >
            <Icon name={masterExpanded ? 'chevron-down' : 'chevron-right'} size={14} />
            {masterExpanded ? '收起主干简历编辑器' : '展开编辑主干简历'}
          </button>
        </div>

        {/* 柔和琥珀色 DAG 落后内联横幅 */}
        {behindReport.behindCount > 0 ? (
          <div
            role="status"
            className="flex flex-col gap-3 rounded-[14px] border border-[var(--cx-warn-fg)]/25 bg-[var(--cx-warn-bg)] p-4 text-[var(--cx-warn-fg)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Icon name="alert" size={18} className="mt-0.5 shrink-0" />
                <div>
                  <p className="text-[13.5px] font-semibold">
                    主干已更新，有 {behindReport.behindCount} 份一岗一版定制简历落后
                  </p>
                  <p className="mt-0.5 text-[12px] opacity-90">
                    点击任意落后分支可核查主干新增/变更段落，并一键合并同步，保留岗位定制内容。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSyncAllBehind}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-[var(--cx-surface)] px-3.5 py-1.5 text-[12px] font-semibold text-ink-100 shadow-xs transition-colors hover:bg-[var(--cx-surface-subtle)]"
              >
                <Icon name={confirmedActions['sync-all'] ? 'check' : 'zap'} size={13} />
                {confirmedActions['sync-all'] ?? '全部同步主干'}
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {behindBranches.map((st) => {
                const isInspected = inspectedBranchId === st.branchId;
                return (
                  <div
                    key={st.branchId}
                    className="flex flex-wrap items-center gap-2 rounded-[11px] bg-[var(--cx-surface)] px-3 py-2 text-[12px] text-ink-100"
                    style={{ border: '1px solid rgba(45,40,34,0.08)' }}
                  >
                    <span className="font-semibold">{st.roleTitle}</span>
                    <span className="text-ink-400">· {st.diff.summaryText}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setInspectedBranchId(isInspected ? null : st.branchId)
                      }
                      className="cursor-pointer rounded-full bg-[var(--cx-surface-2)] px-2.5 py-0.5 text-[11.5px] font-medium text-ink-200 hover:bg-[var(--cx-nav-active)]"
                    >
                      {isInspected ? '收起变更' : '查看变更段落'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSyncBranch(st.branchId, 'merge')}
                      className="cursor-pointer rounded-full bg-ember-500 px-2.5 py-0.5 text-[11.5px] font-medium text-white hover:bg-ember-400"
                    >
                      {confirmedActions[`sync:${st.branchId}`] ?? '同步主干'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : behindReport.totalBranches > 0 ? (
          <div className="flex items-center gap-2 rounded-[12px] bg-[var(--cx-ok-bg)] px-3.5 py-2.5 text-[12.5px] font-medium text-[var(--cx-ok-fg)]">
            <Icon name="check" size={15} />
            所有 {behindReport.totalBranches} 份一岗一版定制分支均已与主干简历保持同步。
          </div>
        ) : (
          <p className="text-[12.5px] text-ink-400">
            暂未创建一岗一版分支。在下方岗位卡片点击「生成一岗一版分支」后，主干任何改动都会自动触发落后追踪。
          </p>
        )}

        {/* 可折叠主干简历编辑器 */}
        {masterExpanded ? (
          <div className="flex flex-col gap-2 border-t border-[var(--cx-hair)] pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-400">
              <span>编辑主干简历文本（修改后自动重算哈希、匹配分与落后分支）</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleMasterChange(DEMO_MASTER_RESUME)}
                  className="cursor-pointer text-ember-500 hover:underline"
                >
                  填入示例主干简历
                </button>
                <span className="tabular-nums">{masterText.length} 字</span>
              </div>
            </div>
            <textarea
              aria-label="主干简历内容"
              className="field min-h-[160px] resize-y text-[13px] leading-relaxed"
              placeholder="粘贴你的通用主干简历全文（包含核心技术栈、项目量化指标与职责边界）…"
              value={masterText}
              onChange={(e) => handleMasterChange(e.target.value)}
            />
          </div>
        ) : null}
      </section>

      {/* 主体两栏：左侧目标公司列表 + 批量 JD 导入；右侧岗位排行卡片 + 分支变更检查器 */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,0.88fr)_minmax(0,1.42fr)]">
        {/* 左栏：目标公司管理 + 批量 JD 导入 */}
        <div className="flex flex-col gap-5">
          {/* 目标公司列表卡片 */}
          <section
            className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
            style={{
              border: '1px solid rgba(45,40,34,0.08)',
              boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink-100">
                目标公司（{companies.length}）
              </h2>
              <button
                type="button"
                onClick={() => setShowNewCompanyForm((v) => !v)}
                className="btn btn-quiet py-1 text-[12px]"
              >
                <Icon name="plus" size={13} />
                新建公司
              </button>
            </div>

            {showNewCompanyForm ? (
              <div className="flex flex-col gap-2.5 rounded-[14px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                <input
                  type="text"
                  className="field text-[13px]"
                  placeholder="公司名称（例如：字节跳动 / 宇树科技）"
                  value={newCompanyName}
                  onChange={(e) => setNewCompanyName(e.target.value)}
                />
                <input
                  type="text"
                  className="field text-[13px]"
                  placeholder="所属行业（例如：互联网 / 具身智能）"
                  value={newCompanyIndustry}
                  onChange={(e) => setNewCompanyIndustry(e.target.value)}
                />
                <input
                  type="text"
                  className="field text-[13px]"
                  placeholder="备注（可选，如投递批次/内推渠道）"
                  value={newCompanyNote}
                  onChange={(e) => setNewCompanyNote(e.target.value)}
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewCompanyForm(false)}
                    className="btn btn-quiet py-1 text-[12px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={newCompanyName.trim().length === 0}
                    onClick={handleCreateCompany}
                    className="btn btn-primary py-1 text-[12px]"
                  >
                    确认新建
                  </button>
                </div>
              </div>
            ) : null}

            {confirmedActions['create-company'] ? (
              <p className="text-[12px] font-medium text-[var(--cx-ok-fg)]">
                {confirmedActions['create-company']}
              </p>
            ) : null}

            {companies.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[var(--cx-hair-strong)] bg-[var(--cx-surface-subtle)] px-4 py-7 text-center">
                <p className="text-[13px] font-medium text-ink-200">还没有目标公司</p>
                <p className="mt-1 text-[12px] text-ink-400">
                  点击右上角「一键填入示例公司与 3 份 JD」快速体验，或点击「新建公司」。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {companies.map((co) => {
                  const selected = activeCompany?.id === co.id;
                  const coBehind = co.jobs.filter(
                    (j) => j.branchId && branchStatusById.get(j.branchId)?.behind,
                  ).length;
                  return (
                    <div
                      key={co.id}
                      onClick={() => setActiveCompanyId(co.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveCompanyId(co.id);
                        }
                      }}
                      className={
                        'flex cursor-pointer items-start justify-between gap-2 rounded-[14px] border p-3.5 transition-colors ' +
                        (selected
                          ? 'border-ember-500 bg-[var(--cx-ember-bg)]'
                          : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] hover:bg-[var(--cx-surface-subtle)]')
                      }
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[14px] font-semibold text-ink-100">
                            {co.name}
                          </span>
                          {coBehind > 0 ? (
                            <span className="rounded-full bg-[var(--cx-warn-bg)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--cx-warn-fg)] tabular-nums">
                              {coBehind} 落后
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                          {co.industry} · {co.jobs.length} 份 JD
                        </p>
                        {co.note ? (
                          <p className="mt-1 line-clamp-1 text-[11.5px] text-ink-400">{co.note}</p>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label={`删除公司 ${co.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteCompany(co.id);
                        }}
                        className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)] hover:text-rose-ink"
                        title="删除该公司"
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 批量 JD 导入区 */}
          <section
            className="flex flex-col gap-3 rounded-[18px] bg-[var(--cx-surface)] p-5"
            style={{
              border: '1px solid rgba(45,40,34,0.08)',
              boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink-100">批量粘贴导入多份 JD</h2>
              <span className="text-[11.5px] text-ink-400">
                自动识别 JSON / CSV / ## 岗位名 / ---
              </span>
            </div>

            <textarea
              aria-label="批量 JD 文本输入"
              className="field min-h-[150px] resize-y font-mono text-[12px] leading-relaxed"
              placeholder={'支持格式：\n## 岗位名 A\n职责与要求...\n\n## 岗位名 B\n职责与要求...\n\n或 JSON 数组 / CSV（岗位名,JD内容）/ --- 分隔'}
              value={bulkJdText}
              onChange={(e) => setBulkJdText(e.target.value)}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-ink-400 tabular-nums">
                {bulkJdText.trim().length > 0
                  ? `已实时识别 ${parsedBulkPreview.length} 份 JD`
                  : '粘贴后自动识别多份 JD 并计算匹配分与黑话风险'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBulkJdText(DEMO_BULK_JDS)}
                  className="btn btn-quiet py-1 text-[12px]"
                >
                  填入 3 份示例 JD
                </button>
                <button
                  type="button"
                  disabled={parsedBulkPreview.length === 0}
                  onClick={handleImportBulkJds}
                  className="btn btn-primary py-1.5 text-[12.5px]"
                >
                  <Icon name="plus" size={13} />
                  导入至{activeCompany ? `「${activeCompany.name}」` : '新公司'}
                </button>
              </div>
            </div>

            {importConfirmed ? (
              <p className="rounded-[10px] bg-[var(--cx-ok-bg)] px-3 py-2 text-[12px] font-medium text-[var(--cx-ok-fg)]">
                {importConfirmed}
              </p>
            ) : null}
          </section>
        </div>

        {/* 右栏：公司岗位排行卡片 + 分支 diff 检查器 */}
        <div className="flex flex-col gap-5">
          <section
            className="flex flex-col gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
            style={{
              border: '1px solid rgba(45,40,34,0.08)',
              boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[15.5px] font-semibold text-ink-100">
                  {activeCompany ? `${activeCompany.name} · 岗位匹配排行` : '岗位匹配排行'}
                </h2>
                <p className="mt-0.5 text-[12px] text-ink-400">
                  按与主干简历的关键词匹配分降序排列，同时标注 8 类 JD 黑话风险计数与缺失关键词。
                </p>
              </div>
              {activeCompany ? (
                <span className="badge bg-[var(--cx-surface-2)] text-ink-200 tabular-nums">
                  共 {rankedJobs.length} 岗
                </span>
              ) : null}
            </div>

            {!activeCompany || rankedJobs.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--cx-hair-strong)] bg-[var(--cx-surface-subtle)] px-6 py-12 text-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--cx-ember-bg)] text-ember-500">
                  <Icon name="layers" size={20} />
                </span>
                <p className="text-[14px] font-semibold text-ink-100">当前公司尚未导入 JD</p>
                <p className="max-w-[380px] text-[12.5px] text-ink-400">
                  在左侧批量粘贴多份 JD，或点击顶部「一键填入示例公司与 3 份 JD」立即查看匹配排行与 DAG 追踪效果。
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                {rankedJobs.map((job, idx) => {
                  const tone = matchScoreTone(job.matchScore);
                  const branchStatus = job.branchId ? branchStatusById.get(job.branchId) : undefined;
                  const isBehind = Boolean(branchStatus?.behind);
                  const hasBranch = Boolean(job.branchId && branchNodeById.has(job.branchId));
                  const confirmLabel = confirmedActions[`job-branch:${job.id}`];

                  return (
                    <article
                      key={job.id}
                      className="flex flex-col gap-3 rounded-[16px] border border-[var(--cx-hair)] bg-[var(--cx-surface)] p-4"
                      style={{ boxShadow: '0 1px 4px rgba(45,40,34,0.03)' }}
                    >
                      {/* 顶部行：排名 + 岗位名 + 匹配分 + 风险计数 */}
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--cx-surface-2)] font-mono text-[11.5px] font-semibold text-ink-200 tabular-nums">
                            {idx + 1}
                          </span>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-[15px] font-semibold text-ink-100">
                                {job.title}
                              </h3>
                              {hasBranch ? (
                                isBehind ? (
                                  <button
                                    type="button"
                                    onClick={() => setInspectedBranchId(job.branchId ?? null)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--cx-warn-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-warn-fg)]"
                                  >
                                    <Icon name="alert" size={11} />
                                    分支落后于主干
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setInspectedBranchId(job.branchId ?? null)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]"
                                  >
                                    <Icon name="check" size={11} />
                                    已同步一岗一版
                                  </button>
                                )
                              ) : null}
                            </div>

                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] tabular-nums">
                              <span className={'rounded-full px-2.5 py-0.5 font-semibold ' + tone.badgeClass}>
                                匹配分 {job.matchScore}% · {tone.label}
                              </span>
                              <span
                                className={
                                  'rounded-full px-2.5 py-0.5 font-medium ' +
                                  (job.riskCount > 0
                                    ? 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]'
                                    : 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]')
                                }
                              >
                                JD 黑话风险 {job.riskCount} 处
                                {job.highRiskCount > 0 ? `（高危 ${job.highRiskCount}）` : ''}
                              </span>
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          aria-label={`移除岗位 ${job.title}`}
                          onClick={() => handleRemoveJob(activeCompany.id, job.id)}
                          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)] hover:text-rose-ink"
                          title="移除该岗位"
                        >
                          <Icon name="x" size={13} />
                        </button>
                      </div>

                      {/* 匹配度进度条 */}
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                        <div
                          className={'h-full rounded-full transition-all ' + tone.barColor}
                          style={{ width: `${Math.max(4, Math.min(100, job.matchScore))}%` }}
                        />
                      </div>

                      {/* 关键词覆盖与缺失 */}
                      <div className="flex flex-col gap-1.5 text-[12px]">
                        {job.matchedKeywords.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink-400">已命中：</span>
                            {job.matchedKeywords.slice(0, 8).map((kw) => (
                              <span
                                key={kw}
                                className="rounded-full bg-[var(--cx-ok-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--cx-ok-fg)]"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {job.missingKeywords.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink-400">缺失关键词：</span>
                            {job.missingKeywords.slice(0, 8).map((kw) => (
                              <span
                                key={kw}
                                className="rounded-full bg-[var(--cx-surface-2)] px-2 py-0.5 text-[11px] font-medium text-ink-200"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[11.5px] text-[var(--cx-ok-fg)]">
                            主干简历已覆盖该 JD 全部提取关键词。
                          </p>
                        )}
                      </div>

                      {/* 底部操作行 */}
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cx-hair)] pt-2.5">
                        <span className="line-clamp-1 max-w-[360px] text-[11.5px] text-ink-400">
                          {job.jdText.slice(0, 72)}
                          {job.jdText.length > 72 ? '…' : ''}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {hasBranch && job.branchId ? (
                            <button
                              type="button"
                              onClick={() =>
                                setInspectedBranchId(
                                  inspectedBranchId === job.branchId ? null : job.branchId ?? null,
                                )
                              }
                              className="btn btn-quiet py-1 text-[12px]"
                            >
                              {inspectedBranchId === job.branchId ? '收起分支详情' : '查看分支/变更'}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => handleUpsertBranchForJob(activeCompany, job)}
                            className={
                              'btn py-1 text-[12px] ' +
                              (confirmLabel
                                ? 'btn-quiet text-[var(--cx-ok-fg)]'
                                : 'btn-primary')
                            }
                          >
                            <Icon name={confirmLabel ? 'check' : 'layers'} size={13} />
                            {confirmLabel ??
                              (hasBranch
                                ? isBehind
                                  ? '同步主干更新分支'
                                  : '更新该岗一岗一版分支'
                                : '生成该岗一岗一版分支')}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* 选中分支的变更段落检查与编辑卡 */}
          {inspectedBranch && inspectedStatus ? (
            <section
              className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
              style={{
                border: inspectedStatus.behind
                  ? '1px solid rgba(160,107,20,0.32)'
                  : '1px solid rgba(45,40,34,0.08)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      一岗一版分支：{inspectedBranch.roleTitle}
                    </h3>
                    <span
                      className={
                        'rounded-full px-2.5 py-0.5 text-[11px] font-semibold ' +
                        (inspectedStatus.behind
                          ? 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]'
                          : 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]')
                      }
                    >
                      {inspectedStatus.behind ? '落后于主干' : '已与主干同步'}
                    </span>
                  </div>
                  <p className="mt-0.5 font-mono text-[11.5px] text-ink-400">
                    分支基线 {inspectedBranch.baseMasterHash.slice(0, 10)} → 当前主干{' '}
                    {masterHash.slice(0, 10)} · {inspectedStatus.diff.summaryText}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {inspectedStatus.behind ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleSyncBranch(inspectedBranch.id, 'merge')}
                        className="btn btn-primary py-1 text-[12px]"
                      >
                        {confirmedActions[`sync:${inspectedBranch.id}`] ?? '合并同步主干'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSyncBranch(inspectedBranch.id, 'overwrite')}
                        className="btn btn-quiet py-1 text-[12px]"
                      >
                        用主干全文覆盖
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setInspectedBranchId(null)}
                    aria-label="关闭分支详情"
                    className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)]"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              </div>

              {inspectedStatus.behind ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {inspectedStatus.diff.addedParagraphs.length > 0 ? (
                    <div className="rounded-[12px] bg-[var(--cx-ok-bg)] p-3 text-[12px] text-[var(--cx-ok-fg)]">
                      <p className="font-semibold">
                        主干新增段落（{inspectedStatus.diff.addedParagraphs.length}）
                      </p>
                      <ul className="mt-1.5 flex flex-col gap-1">
                        {inspectedStatus.diff.addedParagraphs.map((p, i) => (
                          <li key={i}>+ {p}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {inspectedStatus.diff.changedParagraphs.length > 0 ? (
                    <div className="rounded-[12px] bg-[var(--cx-warn-bg)] p-3 text-[12px] text-[var(--cx-warn-fg)]">
                      <p className="font-semibold">
                        主干变更段落（{inspectedStatus.diff.changedParagraphs.length}）
                      </p>
                      <ul className="mt-1.5 flex flex-col gap-1">
                        {inspectedStatus.diff.changedParagraphs.map((p, i) => (
                          <li key={i}>~ {p}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-ink-400">
                  定制分支简历正文（可直接微调，合并同步时保留分支特有段落）
                </label>
                <textarea
                  className="field min-h-[140px] resize-y text-[12.5px] leading-relaxed"
                  value={inspectedBranch.branchText}
                  onChange={(e) => handleUpdateBranchText(inspectedBranch.id, e.target.value)}
                />
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default CompanyBoardPage;
