import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { evaluateDiscreteRubric } from '@crossexam/shared/discreteRubric.ts';
import type {
  DiscreteRubricResult,
  RubricDimensionKey,
} from '@crossexam/shared/discreteRubric.ts';
import {
  buildDrillQueue,
  computeDrillPriority,
  upsertWeaknessFromRubric,
} from '@crossexam/shared/weaknessBook.ts';
import type { WeaknessRecord, WeaknessStatus } from '@crossexam/shared/weaknessBook.ts';
import type { CareerLevel, RubricStatus } from '@crossexam/shared/catalog/schema.ts';
import { Icon } from '../Icon.tsx';

export interface WeaknessBookPageProps {
  onOpenPage?: (p: string) => void;
}

type StatusTab = WeaknessStatus | 'all';
type DimensionFilter = 'all' | RubricDimensionKey;

const STORAGE_KEY = 'crossexam.workspace.weaknesses.v1';

const DIMENSION_META: Record<
  RubricDimensionKey,
  { code: string; label: string; shortLabel: string; badgeClass: string }
> = {
  ownershipD: {
    code: 'D',
    label: '个人归属 (D)',
    shortLabel: '缺归属 D',
    badgeClass: 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]',
  },
  evidenceE: {
    code: 'E',
    label: '量化证据 (E)',
    shortLabel: '缺证据 E',
    badgeClass: 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]',
  },
  tradeoffL: {
    code: 'L',
    label: '取舍边界 (L)',
    shortLabel: '缺取舍 L',
    badgeClass: 'bg-[var(--cx-info-bg)] text-[var(--cx-info-fg)]',
  },
};

const RUBRIC_STATUS_META: Record<
  Exclude<RubricStatus, null> | 'null',
  { label: string; className: string }
> = {
  strong: { label: 'Strong · 扎实闭环', className: 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]' },
  partial: { label: 'Partial · 局部支撑', className: 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]' },
  weak: { label: 'Weak · 模糊流水账', className: 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]' },
  unknown: { label: 'Unknown · 结论无证', className: 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]' },
  null: { label: 'Null · 完全未提', className: 'bg-[var(--cx-surface-2)] text-ink-300' },
};

const LEVEL_OPTIONS: readonly { value: CareerLevel; label: string }[] = [
  { value: 'campus', label: '初级/校招' },
  { value: 'ic', label: '中级/社招' },
  { value: 'senior', label: '高级/资深' },
];

const DEMO_SEED_ENTRIES: readonly {
  roleTitle: string;
  claimText: string;
  weakAnswer: string;
  level: CareerLevel;
}[] = [
  {
    roleTitle: '后端开发工程师',
    claimText: '重构订单履约缓存架构，高峰期核心接口延迟大幅下降',
    weakAnswer: '我们团队一起参与了订单缓存重构，按时上线运行，性能得到了显著提升，选择了最优方案。',
    level: 'ic',
  },
  {
    roleTitle: 'AI 应用工程师',
    claimText: '负责企业知识库 RAG 检索优化，回答准确率明显改善',
    weakAnswer: '我负责了整个 RAG 项目，效果很好，用户反响热烈，也做了充分的技术选型。',
    level: 'ic',
  },
  {
    roleTitle: '前端架构工程师',
    claimText: '优化大型表格渲染性能，首屏加载速度显著加快',
    weakAnswer: '我独立重构了虚拟滚动模块，首屏渲染时间缩短到 480ms，同事负责接口联调。',
    level: 'ic',
  },
  {
    roleTitle: '产品经理（增长方向）',
    claimText: '策划新客首单转化漏斗改版，带来可观增长',
    weakAnswer: '协助运营和研发完成了落地页改版并顺利上线，转化率有提升。',
    level: 'campus',
  },
];

const DRILL_SAMPLE_STRONG_ANSWER =
  '我独立设计并实现了核心缓存预热与降级模块，同事负责上游配置中心对接。通过压测对比上线前后 7 天观测数据，P99 延迟从 420ms 降至 165ms。方案选型上我对比了本地 LRU 缓存与分布式 Redis 集群，放弃了纯本地缓存是因为多节点一致性难以保证，当前方案的代价是增加了 12ms 网络开销，当单分片 QPS 超过 5 万时需要做读写分离扩容。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWeaknessItems(raw: unknown): WeaknessRecord[] | null {
  if (!isRecord(raw)) return null;
  const candidate = Array.isArray(raw['items'])
    ? raw['items']
    : Array.isArray(raw['weaknesses'])
      ? raw['weaknesses']
      : null;
  if (!candidate) return null;
  return (candidate as WeaknessRecord[]).filter(
    (item) => isRecord(item) && typeof item.id === 'string' && typeof item.claimText === 'string',
  );
}

function readLocalWeaknesses(): WeaknessRecord[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed as WeaknessRecord[];
    return parseWeaknessItems(parsed);
  } catch {
    return null;
  }
}

function writeLocalWeaknesses(items: WeaknessRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ items }));
  } catch {
    // 忽略配额限制
  }
}

function formatStatusBadge(status: RubricStatus) {
  return RUBRIC_STATUS_META[status === null ? 'null' : status];
}

export function WeaknessBookPage(props?: WeaknessBookPageProps) {
  const [hydrated, setHydrated] = useState(false);
  const [syncBadge, setSyncBadge] = useState<'idle' | 'saving' | 'synced' | 'offline'>('idle');
  const [records, setRecords] = useState<WeaknessRecord[]>([]);

  // 顶部过滤状态
  const [statusTab, setStatusTab] = useState<StatusTab>('pending');
  const [dimensionFilter, setDimensionFilter] = useState<DimensionFilter>('all');
  const [roleQuery, setRoleQuery] = useState('');

  // 闯关模式状态
  const [drillActive, setDrillActive] = useState(false);
  const [drillQueueIds, setDrillQueueIds] = useState<string[]>([]);
  const [drillIndex, setDrillIndex] = useState(0);
  const [drillLevel, setDrillLevel] = useState<CareerLevel>('ic');
  const [drillDraft, setDrillDraft] = useState('');
  const [lastRubric, setLastRubric] = useState<DiscreteRubricResult | null>(null);
  const [lastPromotionNote, setLastPromotionNote] = useState<string | null>(null);

  // 原位确认标签
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  const flashNotice = useCallback((text: string) => {
    setInlineNotice(text);
    window.setTimeout(() => {
      setInlineNotice((curr) => (curr === text ? null : curr));
    }, 2800);
  }, []);

  // 启动时从 GET /api/workspace/weaknesses 读取（失败降级 localStorage）
  useEffect(() => {
    let cancelled = false;
    async function load() {
      let serverItems: WeaknessRecord[] | null = null;
      let fromServer = false;
      try {
        const res = await fetch('/api/workspace/weaknesses');
        if (res.ok) {
          const data = (await res.json()) as unknown;
          serverItems = parseWeaknessItems(data);
          fromServer = serverItems !== null;
        }
      } catch {
        // 降级 localStorage
      }

      const localItems = readLocalWeaknesses();
      const chosen =
        serverItems && (serverItems.length > 0 || !localItems || localItems.length === 0)
          ? serverItems
          : localItems ?? [];

      if (!cancelled) {
        setRecords(chosen);
        setSyncBadge(fromServer ? 'synced' : 'offline');
        setHydrated(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // 变更双写 localStorage 与 PUT /api/workspace/weaknesses
  useEffect(() => {
    if (!hydrated) return;
    writeLocalWeaknesses(records);

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    setSyncBadge('saving');
    saveTimerRef.current = window.setTimeout(() => {
      void fetch('/api/workspace/weaknesses', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: records }),
      })
        .then((res) => {
          setSyncBadge(res.ok ? 'synced' : 'offline');
        })
        .catch(() => {
          setSyncBadge('offline');
        });
    }, 400);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [hydrated, records]);

  const counts = useMemo(() => {
    let pending = 0;
    let mastered = 0;
    for (const r of records) {
      if (r.status === 'mastered') mastered += 1;
      else pending += 1;
    }
    return { pending, mastered, all: records.length };
  }, [records]);

  const visibleRecords = useMemo(() => {
    return buildDrillQueue(records, {
      status: statusTab,
      dimension: dimensionFilter === 'all' ? undefined : dimensionFilter,
      roleTitle: roleQuery.trim() || undefined,
    });
  }, [records, statusTab, dimensionFilter, roleQuery]);

  const recordMap = useMemo(() => {
    const map = new Map<string, WeaknessRecord>();
    for (const r of records) {
      map.set(r.id, r);
    }
    return map;
  }, [records]);

  const currentDrillRecord = useMemo(() => {
    if (!drillActive) return null;
    const id = drillQueueIds[drillIndex];
    return id ? recordMap.get(id) ?? null : null;
  }, [drillActive, drillQueueIds, drillIndex, recordMap]);

  const handleLoadDemoWeaknesses = () => {
    let next = [...records];
    const now = new Date().toISOString();
    for (const seed of DEMO_SEED_ENTRIES) {
      const rubric = evaluateDiscreteRubric(seed.weakAnswer, seed.claimText, seed.level);
      next = upsertWeaknessFromRubric(next, {
        claimText: seed.claimText,
        roleTitle: seed.roleTitle,
        rubric,
        now,
      });
    }
    setRecords(next);
    setStatusTab('pending');
    setDimensionFilter('all');
    flashNotice(`✓ 已载入 ${DEMO_SEED_ENTRIES.length} 条示例薄弱主张`);
  };

  const handleStartDrillQueue = (targetId?: string) => {
    const queue = buildDrillQueue(records, {
      status: targetId ? 'all' : 'pending',
      dimension: targetId || dimensionFilter === 'all' ? undefined : dimensionFilter,
      roleTitle: targetId ? undefined : roleQuery.trim() || undefined,
    });

    if (targetId) {
      const targetIdx = queue.findIndex((r) => r.id === targetId);
      const ids = queue.map((r) => r.id);
      if (targetIdx >= 0) {
        setDrillQueueIds(ids);
        setDrillIndex(targetIdx);
        setDrillActive(true);
        setDrillDraft('');
        setLastRubric(null);
        setLastPromotionNote(null);
        return;
      }
    }

    if (queue.length === 0) {
      flashNotice('当前筛选下暂无待攻克主张，可先载入示例错题或放宽筛选');
      return;
    }

    setDrillQueueIds(queue.map((r) => r.id));
    setDrillIndex(0);
    setDrillActive(true);
    setDrillDraft('');
    setLastRubric(null);
    setLastPromotionNote(null);
  };

  const handleSubmitDrillReview = () => {
    if (!currentDrillRecord || drillDraft.trim().length === 0) return;
    const rubric = evaluateDiscreteRubric(drillDraft, currentDrillRecord.claimText, drillLevel);
    const updatedList = upsertWeaknessFromRubric(records, {
      id: currentDrillRecord.id,
      claimText: currentDrillRecord.claimText,
      roleTitle: currentDrillRecord.roleTitle,
      rubric,
    });
    const updatedRecord = updatedList.find((r) => r.id === currentDrillRecord.id);

    setRecords(updatedList);
    setLastRubric(rubric);

    if (updatedRecord?.status === 'mastered') {
      setLastPromotionNote('连续 2 次达标，该薄弱主张已自动晋级「已掌握」');
    } else if (rubric.passed) {
      setLastPromotionNote(
        `本次复盘达标（${rubric.weightedScore} 分），当前连胜 ${updatedRecord?.masteredStreak ?? 1}/2，再达标 1 次即可自动晋级「已掌握」`,
      );
    } else {
      setLastPromotionNote(
        `本次得分 ${rubric.weightedScore} 分尚未达标，连胜进度已重置为 0/2，请对照下方缺失维度继续打磨`,
      );
    }
  };

  const handleNextDrill = () => {
    if (drillIndex + 1 < drillQueueIds.length) {
      setDrillIndex((i) => i + 1);
      setDrillDraft('');
      setLastRubric(null);
      setLastPromotionNote(null);
    } else {
      setDrillActive(false);
      flashNotice('✓ 本轮闯关队列已完成');
    }
  };

  const handleDeleteRecord = (id: string) => {
    setRecords((prev) => prev.filter((r) => r.id !== id));
    if (drillActive && drillQueueIds[drillIndex] === id) {
      setDrillActive(false);
    }
  };

  return (
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-5"
      data-shot="weakness-book-page"
      data-tool-page="weakness-book"
    >
      {/* 顶部标题与操作栏 */}
      <header
        className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] px-5 py-4"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="target" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                错题本与薄弱主张闯关
              </h1>
              <span className="badge badge-ember tabular-nums">
                待攻克 {counts.pending} · 已掌握 {counts.mastered}
              </span>
              <span className="badge bg-[var(--cx-surface-2)] text-ink-300">
                {syncBadge === 'saving'
                  ? '保存中…'
                  : syncBadge === 'synced'
                    ? '✓ 已持久化'
                    : '离线本地存储'}
              </span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              基于离散三维 Rubric（D 归属 / E 量化 / L 取舍）自动沉淀薄弱主张，按优先级队列重练，连续 2 次达标自动晋级「已掌握」。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadDemoWeaknesses}
            className="btn btn-quiet text-[12.5px]"
          >
            <Icon name="sparkles" size={14} />
            载入示例错题
          </button>
          <button
            type="button"
            onClick={() => (drillActive ? setDrillActive(false) : handleStartDrillQueue())}
            className="btn btn-primary text-[12.5px]"
          >
            <Icon name={drillActive ? 'x' : 'play'} size={14} />
            {drillActive ? '退出闯关队列' : '开始闯关队列'}
          </button>
          {props?.onOpenPage ? (
            <button
              type="button"
              onClick={() => props.onOpenPage?.('practice')}
              className="btn btn-quiet text-[12.5px]"
            >
              前往口述演练
            </button>
          ) : null}
        </div>
      </header>

      {/* 原位状态确认条 */}
      {inlineNotice ? (
        <div
          role="status"
          className="rounded-[14px] border border-[var(--cx-ok-fg)]/25 bg-[var(--cx-ok-bg)] px-4 py-2.5 text-[12.5px] font-medium text-[var(--cx-ok-fg)]"
        >
          {inlineNotice}
        </div>
      ) : null}

      {/* 顶部控制条：Apple Segmented Control + 维度过滤 + 岗位搜索 */}
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-[18px] bg-[var(--cx-surface)] px-4 py-3.5"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        {/* Apple Segmented Control: 待攻克 | 已掌握 | 全部 */}
        <div
          role="radiogroup"
          aria-label="错题掌握状态"
          className="inline-flex items-center rounded-[11px] bg-[var(--cx-surface-2)] p-1"
        >
          {(
            [
              ['pending', `待攻克 (${counts.pending})`],
              ['mastered', `已掌握 (${counts.mastered})`],
              ['all', `全部 (${counts.all})`],
            ] as const
          ).map(([val, label]) => {
            const active = statusTab === val;
            return (
              <button
                key={val}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setStatusTab(val)}
                className={
                  'cursor-pointer rounded-[8px] px-3.5 py-1 text-[12.5px] font-medium transition-all tabular-nums ' +
                  (active
                    ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                    : 'text-ink-400 hover:text-ink-100')
                }
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* 维度过滤胶囊：缺归属 D / 缺证据 E / 缺取舍 L */}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="薄弱维度过滤">
          <button
            type="button"
            onClick={() => setDimensionFilter('all')}
            className={
              'cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium transition-colors ' +
              (dimensionFilter === 'all'
                ? 'bg-ink-100 text-[var(--cx-surface)]'
                : 'bg-[var(--cx-surface-2)] text-ink-300 hover:bg-[var(--cx-nav-active)]')
            }
          >
            全部维度
          </button>
          {(['ownershipD', 'evidenceE', 'tradeoffL'] as const).map((dim) => {
            const meta = DIMENSION_META[dim];
            const active = dimensionFilter === dim;
            return (
              <button
                key={dim}
                type="button"
                onClick={() => setDimensionFilter(active ? 'all' : dim)}
                className={
                  'cursor-pointer rounded-full px-3 py-1 text-[12px] font-medium transition-colors ' +
                  (active
                    ? 'bg-ember-500 text-white'
                    : 'bg-[var(--cx-surface-2)] text-ink-300 hover:bg-[var(--cx-nav-active)]')
                }
              >
                {meta.shortLabel}
              </button>
            );
          })}

          <div className="relative ml-1">
            <Icon
              name="search"
              size={13}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-400"
            />
            <input
              type="search"
              aria-label="按岗位名筛选"
              className="field w-[170px] py-1 pr-3 pl-7 text-[12px]"
              placeholder="筛选岗位名…"
              value={roleQuery}
              onChange={(e) => setRoleQuery(e.target.value)}
            />
          </div>
        </div>
      </section>

      {/* 闯关模式卡片 */}
      {drillActive && currentDrillRecord ? (
        <section
          className="flex flex-col gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
          style={{
            border: '1px solid var(--color-ember-500)',
            boxShadow: '0 6px 22px rgba(180,83,9,0.08)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cx-hair)] pb-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="badge badge-ember tabular-nums">
                闯关进度 {drillIndex + 1} / {drillQueueIds.length}
              </span>
              <span className="badge bg-[var(--cx-surface-2)] text-ink-200">
                {currentDrillRecord.roleTitle}
              </span>
              <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11.5px] font-semibold text-[var(--cx-ok-fg)] tabular-nums">
                连胜 {currentDrillRecord.masteredStreak} / 2
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[12px] text-ink-400">校准职级：</span>
              <div className="inline-flex rounded-[9px] bg-[var(--cx-surface-2)] p-0.5">
                {LEVEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDrillLevel(opt.value)}
                    className={
                      'cursor-pointer rounded-[7px] px-2.5 py-0.5 text-[11.5px] font-medium ' +
                      (drillLevel === opt.value
                        ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                        : 'text-ink-400 hover:text-ink-100')
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-[14px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-4">
            <p className="text-[11.5px] font-semibold text-ink-400">待攻克简历主张</p>
            <p className="mt-1 text-[15px] font-semibold leading-relaxed text-ink-100">
              「{currentDrillRecord.claimText}」
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {currentDrillRecord.failedDimensions.map((dim) => (
                <span
                  key={dim}
                  className={'rounded-full px-2.5 py-0.5 text-[11px] font-semibold ' + DIMENSION_META[dim].badgeClass}
                >
                  {DIMENSION_META[dim].shortLabel}
                </span>
              ))}
            </div>
            <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-300">
              <strong className="text-ink-100">上次复盘建议：</strong>
              {currentDrillRecord.suggestion}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[13px] font-semibold text-ink-100">
                口述改写稿（补齐个人归属 D + 量化基线 E + 备选权衡代价 L）
              </label>
              <button
                type="button"
                onClick={() => setDrillDraft(DRILL_SAMPLE_STRONG_ANSWER)}
                className="cursor-pointer text-[12px] font-medium text-ember-500 hover:underline"
              >
                填入高分达标示范稿
              </button>
            </div>
            <textarea
              className="field min-h-[125px] resize-y text-[13px] leading-relaxed"
              placeholder="请用第一人称重新口述该经历：明确你独立交付的模块、前后对比量化指标及口径、对比过的备选方案与取舍代价…"
              value={drillDraft}
              onChange={(e) => setDrillDraft(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[12px] text-ink-400">
                实时离线评估，零 API 费用；连续 2 次达标自动转入「已掌握」。
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={drillDraft.trim().length === 0}
                  onClick={handleSubmitDrillReview}
                  className="btn btn-primary text-[12.5px]"
                >
                  <Icon name="check" size={14} />
                  提交复盘
                </button>
                <button
                  type="button"
                  onClick={handleNextDrill}
                  className="btn btn-quiet text-[12.5px]"
                >
                  {drillIndex + 1 < drillQueueIds.length ? '下一题' : '完成本轮'}
                  <Icon name="chevron-right" size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* 实时离散 Rubric 复盘反馈 */}
          {lastRubric ? (
            <div className="flex flex-col gap-3 border-t border-[var(--cx-hair)] pt-4">
              {lastPromotionNote ? (
                <div
                  className={
                    'flex items-center gap-2 rounded-[12px] px-3.5 py-2.5 text-[13px] font-semibold ' +
                    (lastRubric.passed
                      ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                      : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                  }
                >
                  <Icon name={lastRubric.passed ? 'check' : 'alert'} size={16} />
                  <span>{lastPromotionNote}</span>
                </div>
              ) : null}

              <div className="grid gap-3 md:grid-cols-3">
                {(['ownershipD', 'evidenceE', 'tradeoffL'] as const).map((dimKey) => {
                  const evalItem = lastRubric[dimKey];
                  const stMeta = formatStatusBadge(evalItem.status);
                  return (
                    <div
                      key={dimKey}
                      className="flex flex-col gap-1.5 rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-ink-100">
                          {DIMENSION_META[dimKey].label}
                        </span>
                        <span className={'rounded-full px-2 py-0.5 text-[10.5px] font-semibold ' + stMeta.className}>
                          {stMeta.label}
                        </span>
                      </div>
                      <p className="text-[12px] leading-relaxed text-ink-200">{evalItem.reason}</p>
                      <p className="text-[11.5px] leading-relaxed text-ink-400">{evalItem.suggestion}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 薄弱主张列表 */}
      {visibleRecords.length === 0 ? (
        <section
          className="flex flex-col items-center justify-center gap-3 rounded-[18px] bg-[var(--cx-surface)] px-6 py-14 text-center"
          style={{
            border: '1px solid rgba(45,40,34,0.08)',
            boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
          }}
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="target" size={22} />
          </span>
          <h2 className="text-[15px] font-semibold text-ink-100">
            {records.length === 0 ? '错题本目前为空' : '当前筛选条件下没有匹配记录'}
          </h2>
          <p className="max-w-[440px] text-[13px] text-ink-400">
            {records.length === 0
              ? '点击「载入示例错题」即可快速导入 4 条典型薄弱主张并体验三维离散 Rubric 闯关晋级流程。'
              : '可切换顶部状态分段或清除维度过滤查看全部薄弱主张。'}
          </p>
          <div className="mt-1 flex items-center gap-2">
            {records.length === 0 ? (
              <button
                type="button"
                onClick={handleLoadDemoWeaknesses}
                className="btn btn-primary text-[12.5px]"
              >
                <Icon name="sparkles" size={14} />
                载入示例错题
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setStatusTab('all');
                  setDimensionFilter('all');
                  setRoleQuery('');
                }}
                className="btn btn-quiet text-[12.5px]"
              >
                重置筛选
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleRecords.map((item) => {
            const priority = computeDrillPriority(item);
            const isMastered = item.status === 'mastered';
            return (
              <article
                key={item.id}
                className="flex flex-col justify-between gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-4.5"
                style={{
                  border: '1px solid rgba(45,40,34,0.08)',
                  boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
                }}
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="badge bg-[var(--cx-surface-2)] text-ink-200">
                        {item.roleTitle}
                      </span>
                      <span
                        className={
                          'rounded-full px-2.5 py-0.5 text-[11px] font-semibold ' +
                          (isMastered
                            ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                            : 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]')
                        }
                      >
                        {isMastered ? '✓ 已掌握' : `待攻克 · 连胜 ${item.masteredStreak}/2`}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label="删除该条错题"
                      onClick={() => handleDeleteRecord(item.id)}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)] hover:text-rose-ink"
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>

                  <h3 className="text-[14.5px] font-semibold leading-snug text-ink-100">
                    {item.claimText}
                  </h3>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.failedDimensions.length > 0 ? (
                      item.failedDimensions.map((dim) => (
                        <span
                          key={dim}
                          className={
                            'rounded-full px-2.5 py-0.5 text-[11px] font-semibold ' +
                            DIMENSION_META[dim].badgeClass
                          }
                        >
                          {DIMENSION_META[dim].shortLabel}
                        </span>
                      ))
                    ) : (
                      <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]">
                        三维均已达标
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-ink-400 tabular-nums">
                      最近得分 {item.lastScore} · 优先级 {priority.toFixed(1)}
                    </span>
                  </div>

                  <p className="line-clamp-2 text-[12px] leading-relaxed text-ink-400">
                    {item.suggestion}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[var(--cx-hair)] pt-3">
                  <span className="font-mono text-[11px] text-ink-400 tabular-nums">
                    Unknown {item.unknownCount} · Null {item.nullCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStartDrillQueue(item.id)}
                    className="btn btn-quiet py-1 text-[12px]"
                  >
                    <Icon name="play" size={12} />
                    {isMastered ? '巩固重练' : '立即闯关'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default WeaknessBookPage;
