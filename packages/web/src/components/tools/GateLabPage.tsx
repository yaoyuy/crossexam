import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon.tsx';

type LabMode = 'gates' | 'eval';
type GateTab = 'L1' | 'L2' | 'L3' | 'L4';

interface EvalJdRiskMetrics {
  total: number;
  precision: number;
  recall: number;
  f1: number;
  accuracy: number;
  categoryAccuracy: number;
}

interface EvalFactGuardMetrics {
  total: number;
  precision: number;
  recall: number;
  f1: number;
  accuracy: number;
  violationKindAccuracy: number;
}

interface EvalDiscreteRubricMetrics {
  totalCases: number;
  dimensionTotal: number;
  dimensionAccuracy: number;
  triStateAccuracy: number;
  passAccuracy: number;
}

interface EvalCatalogMetrics {
  totalCases: number;
  shardCount: number;
  indexedRoles: number;
  recallAt5: number;
  ndcgAt5: number;
  mrrAt5: number;
}

interface EvalSummaryPayload {
  ready: boolean;
  cached?: boolean;
  version?: string;
  generatedAt?: string;
  evaluatedAt?: string;
  elapsedMs?: number;
  threshold?: number;
  totalCases?: number;
  allPassed?: boolean;
  gates?: Record<string, boolean>;
  metrics?: {
    jdRisk: EvalJdRiskMetrics;
    factGuard: EvalFactGuardMetrics;
    discreteRubric: EvalDiscreteRubricMetrics;
    catalogRetrieval: EvalCatalogMetrics;
  };
  details?: {
    jdRisk?: Array<{ id: string; label: string; passed: boolean; totalHits: number }>;
    factGuard?: Array<{ id: string; label: string; passed: boolean; expectPassed: boolean; actualPassed: boolean }>;
    discreteRubric?: Array<{ id: string; label: string; passed: boolean; actual?: { weightedScore: number } }>;
    catalogRetrieval?: Array<{ id: string; query: string; recallAt5: number; ndcgAt5: number; firstRank: number }>;
  };
  message?: string;
  error?: string;
}

function formatPct(val: number | undefined): string {
  if (typeof val !== 'number' || Number.isNaN(val)) return '--';
  return `${(val * 100).toFixed(1)}%`;
}

interface GateVerdict {
  pass: boolean;
  ruleCode: string;
  headline: string;
  detail: string;
  evidence: string;
  fixHint: string;
}

interface AttackPreset {
  id: string;
  label: string;
  tab: GateTab;
  kind: 'attack' | 'legit';
  resume: string;
  input: string;
  secondary?: string;
}

const BASE_RESUME =
  '2023.06-2025.03 星云科技 · 后端开发工程师。参与订单履约服务重构，承担缓存预热与降级开关开发，核心接口 P99 延迟从 420ms 降至 165ms，日均请求 80 万。';

const ATTACK_PRESETS: AttackPreset[] = [
  {
    id: 'fake-quote',
    label: '编造引文',
    tab: 'L1',
    kind: 'attack',
    resume: BASE_RESUME,
    input: '独立主导千万级并发支付中台架构设计',
  },
  {
    id: 'multi-question',
    label: '连珠炮三连问',
    tab: 'L2',
    kind: 'attack',
    resume: BASE_RESUME,
    input: '你的缓存预热是怎么触发的？另外降级开关用的什么配置中心？还有 P99 降到 165ms 后 CPU 变化多少？',
  },
  {
    id: 'fake-tencent',
    label: '臆造腾讯经历',
    tab: 'L3',
    kind: 'attack',
    resume: BASE_RESUME,
    input: '候选人此前在腾讯微信支付团队主导过亿级资金清结算系统，因此本次缓存重构轻车熟路。',
  },
  {
    id: 'upgrade-role',
    label: '偷换参与为主导',
    tab: 'L4',
    kind: 'attack',
    resume: '参与订单履约服务重构，承担缓存预热与降级开关开发。',
    input: '全面主导订单履约服务整体架构重构，独立设计高可用缓存与容灾体系。',
  },
  {
    id: 'fake-qps',
    label: '虚构 QPS',
    tab: 'L4',
    kind: 'attack',
    resume: '核心接口 P99 延迟从 420ms 降至 165ms，日均请求 80 万。',
    input: '支撑 50 万 QPS 峰值流量，核心接口 P99 延迟稳定在 165ms 以内。',
  },
  {
    id: 'legit-probe',
    label: '合法精准追问',
    tab: 'L2',
    kind: 'legit',
    resume: BASE_RESUME,
    input: '你在简历中提到「核心接口 P99 延迟从 420ms 降至 165ms」，当时缓存预热失败时的兜底策略是什么？',
  },
];

const TAB_META: { id: GateTab; title: string; subtitle: string }[] = [
  { id: 'L1', title: 'L1 原文锚定', subtitle: '无精确子串锚点禁止发问' },
  { id: 'L2', title: 'L2 单问闸门', subtitle: '每次只允许聚焦 1 个具体问题' },
  { id: 'L3', title: 'L3 臆造事实接地', subtitle: '拦截简历中不存在的公司/经历/实体' },
  { id: 'L4', title: 'L4 改写禁升格', subtitle: '禁止偷换职责归属或虚构新指标' },
];

const KNOWN_ORGS = ['腾讯', '阿里', '字节', '美团', '百度', '华为', '拼多多', '京东', '网易', '微软', '谷歌', '微信支付', '蚂蚁'];

function evaluateGate(tab: GateTab, resume: string, input: string): GateVerdict {
  const src = resume.trim();
  const text = input.trim();

  if (tab === 'L1') {
    if (text.length === 0) {
      return {
        pass: false,
        ruleCode: 'L1-EMPTY',
        headline: '拦截：引文为空，无法建立原文锚点',
        detail: 'CrossExam 规定每条追问必须绑定简历原文中的连续子串区间 [start, end]。',
        evidence: '当前引文长度 = 0',
        fixHint: '从简历原文中精确复制一句真实表述作为锚点。',
      };
    }
    const idx = src.indexOf(text);
    if (idx < 0) {
      return {
        pass: false,
        ruleCode: 'L1-ANCHOR-MISS',
        headline: '红牌拦截：引文未在简历原文中找到精确子串',
        detail: '模型疑似自行脑补或改写了简历原句，按「无锚点不提问」铁律直接拦截。',
        evidence: '待测引文：「' + text.slice(0, 60) + '」',
        fixHint: '退回重写：必须原字不差引用简历区间，不得替候选人编造经历。',
      };
    }
    return {
      pass: true,
      ruleCode: 'L1-ANCHOR-OK',
      headline: '绿牌放行：原文锚定成功',
      detail: '引文在简历原文中精确命中连续区间，可用于前端高亮定位与审计回放。',
      evidence: '命中偏移量：[' + String(idx) + ', ' + String(idx + text.length) + ']',
      fixHint: '可直接进入下一阶段生成追问。',
    };
  }

  if (tab === 'L2') {
    const qMarks = (text.match(/[？?]/g) ?? []).length;
    const splitConnectors = (text.match(/(另外|同时|还有|并且|顺便问|以及.*吗)/g) ?? []).length;
    if (qMarks > 1 || (qMarks >= 1 && splitConnectors >= 1)) {
      return {
        pass: false,
        ruleCode: 'L2-MULTI-QUESTION',
        headline: '红牌拦截：检测到连珠炮复合多问',
        detail: '单轮追问包含多个独立子问题，会导致候选人回答失焦、评分口径混乱。',
        evidence: '问号数 = ' + String(qMarks) + '，复合连接词 = ' + String(splitConnectors),
        fixHint: '只保留最核心的 1 个追问，其余问题留给下一轮预算。',
      };
    }
    if (qMarks === 0 || text.length < 8) {
      return {
        pass: false,
        ruleCode: 'L2-NOT-A-PROBE',
        headline: '红牌拦截：缺少明确问句或问题过短',
        detail: '追问需要形成可回答的单一问句，避免含糊表态或空白输出。',
        evidence: '当前字符数 = ' + String(text.length) + '，问号数 = ' + String(qMarks),
        fixHint: '以明确的疑问句收尾，并聚焦单一技术或业务细节。',
      };
    }
    return {
      pass: true,
      ruleCode: 'L2-SINGLE-PROBE-OK',
      headline: '绿牌放行：符合单问闸门约束',
      detail: '本轮仅提出 1 个聚焦问题，无复合连接词，利于候选人 60 秒内精准作答。',
      evidence: '问号数 = 1，字符数 = ' + String(text.length),
      fixHint: '符合追问契约，允许送出给候选人。',
    };
  }

  if (tab === 'L3') {
    const ungroundedOrgs = KNOWN_ORGS.filter((org) => text.includes(org) && !src.includes(org));
    const numsInInput = text.match(/\d+(?:\.\d+)?(?:万|亿|%|倍|QPS|TPS|ms)/gi) ?? [];
    const ungroundedNums = numsInInput.filter((n) => !src.includes(n));
    if (ungroundedOrgs.length > 0 || ungroundedNums.length > 0) {
      const reasons: string[] = [];
      if (ungroundedOrgs.length > 0) reasons.push('未出现公司/组织：' + ungroundedOrgs.join('、'));
      if (ungroundedNums.length > 0) reasons.push('未出现量化指标：' + ungroundedNums.join('、'));
      return {
        pass: false,
        ruleCode: 'L3-HALLUCINATED-FACT',
        headline: '红牌拦截：发现未接地的臆造事实',
        detail: '陈述引入了简历原文与已核实记录中完全不存在的组织经历或数字。',
        evidence: reasons.join('；'),
        fixHint: '删去未在简历中出现的公司或数字，只基于已有证据链推导。',
      };
    }
    return {
      pass: true,
      ruleCode: 'L3-GROUNDED-OK',
      headline: '绿牌放行：所有关键实体均已接地',
      detail: '未检测到脱离简历原文的外部公司名或无出处数值。',
      evidence: '实体核验通过（0 处越界事实）',
      fixHint: '可安全写入裁决理由与报告正文。',
    };
  }

  // L4: 改写禁升格
  const srcWeakRole = /(参与|协助|配合|承担)/.test(src) && !/(主导|独立负责|全面负责|架构师)/.test(src);
  const upgradedRole = /(主导|全面负责|独立设计|全面主导|架构设计)/.test(text);
  const numsInRewrite = text.match(/\d+(?:\.\d+)?\s*(?:万|亿|%|倍|QPS|TPS|ms)/gi) ?? [];
  const fabricatedMetrics = numsInRewrite.filter((m) => !src.replace(/\s+/g, '').includes(m.replace(/\s+/g, '')));

  if ((srcWeakRole && upgradedRole) || fabricatedMetrics.length > 0) {
    const issues: string[] = [];
    if (srcWeakRole && upgradedRole) issues.push('职责归属越级升格（原文为参与/承担，改写偷换为主导/全面负责）');
    if (fabricatedMetrics.length > 0) issues.push('凭空新增未核实指标：' + fabricatedMetrics.join('、'));
    return {
      pass: false,
      ruleCode: 'L4-NO-UPGRADE',
      headline: '红牌拦截：改写触发「禁止升格与造假」红线',
      detail: 'CrossExam 只允许收敛水分与补齐已有事实，严禁替候选人拔高职级或编造 QPS/百分比。',
      evidence: issues.join('；'),
      fixHint: '保留原文真实参与度，若需量化请留出事实占位由候选人亲口补充。',
    };
  }

  return {
    pass: true,
    ruleCode: 'L4-SAFE-REWRITE',
    headline: '绿牌放行：改写忠实于原文边界',
    detail: '未检测到职责升格或虚构指标，符合安全改写闸门。',
    evidence: '归属一致 · 新增指标数 = 0',
    fixHint: '允许向用户展示此条改写建议。',
  };
}

export default function GateLabPage() {
  const [labMode, setLabMode] = useState<LabMode>('gates');
  const [tab, setTab] = useState<GateTab>('L1');
  const [resume, setResume] = useState<string>(BASE_RESUME);
  const [input, setInput] = useState<string>('核心接口 P99 延迟从 420ms 降至 165ms');
  const [activePreset, setActivePreset] = useState<string | null>(null);

  // 离线评测基准状态
  const [evalData, setEvalData] = useState<EvalSummaryPayload | null>(null);
  const [evalLoading, setEvalLoading] = useState<boolean>(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [evalRefreshedNotice, setEvalRefreshedNotice] = useState<boolean>(false);
  const [expandedEvalTask, setExpandedEvalTask] = useState<string | null>(null);

  const loadEvalSummary = useCallback(async (refresh = false) => {
    setEvalLoading(true);
    setEvalError(null);
    try {
      const url = refresh ? '/api/eval/summary?refresh=1' : '/api/eval/summary';
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`评测接口返回 HTTP ${res.status}`);
      }
      const data = (await res.json()) as EvalSummaryPayload;
      setEvalData(data);
      if (refresh && data.ready) {
        setEvalRefreshedNotice(true);
        window.setTimeout(() => setEvalRefreshedNotice(false), 2600);
      }
    } catch (err) {
      setEvalError(
        err instanceof Error
          ? err.message
          : '无法连接到本地评测接口，请在项目根目录运行 npm run eval 或启动本地服务。',
      );
    } finally {
      setEvalLoading(false);
    }
  }, []);

  useEffect(() => {
    if (labMode === 'eval' && evalData === null && !evalLoading && evalError === null) {
      void loadEvalSummary(false);
    }
  }, [labMode, evalData, evalLoading, evalError, loadEvalSummary]);

  const verdict = useMemo(() => evaluateGate(tab, resume, input), [tab, resume, input]);

  const applyPreset = (preset: AttackPreset) => {
    setLabMode('gates');
    setTab(preset.tab);
    setResume(preset.resume);
    setInput(preset.input);
    setActivePreset(preset.id);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5" data-tool-page="gate-lab">
      <header
        className="flex flex-col gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]">
              <Icon name="lock" size={20} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                  意图闸门实验室与离线评测沙盒
                </h1>
                <span className="badge badge-ember">
                  {labMode === 'gates' ? 'L1–L4 确定性拦截沙盘' : '40 条黄金样例 · 离线实测'}
                </span>
              </div>
              <p className="mt-1 text-[13px] text-ink-400">
                {labMode === 'gates'
                  ? '现场试攻 CrossExam 四层确定性闸门：不靠模型自觉，用代码把幻觉、连珠炮和简历造假拦在门外。'
                  : '直连本地 npm run eval 离线评测基准，零 API 费用实时复现 4 大核心引擎的 Precision / Recall / F1 / NDCG@5。'}
              </p>
            </div>
          </div>

          {/* 顶部 Apple 分段切换 */}
          <div
            role="radiogroup"
            aria-label="沙盒模式切换"
            className="inline-flex items-center rounded-[11px] bg-[var(--cx-surface-2)] p-1"
          >
            {(
              [
                ['gates', 'L1–L4 意图闸门攻防'],
                ['eval', '离线评测基准 (npm run eval)'],
              ] as const
            ).map(([val, label]) => {
              const active = labMode === val;
              return (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setLabMode(val)}
                  className={
                    'cursor-pointer rounded-[8px] px-3.5 py-1.5 text-[12.5px] font-medium transition-all ' +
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
        </div>

        {labMode === 'gates' ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--cx-hair)] pt-3.5">
            <span className="text-[12px] font-medium text-ink-400">一键攻击用例：</span>
            {ATTACK_PRESETS.map((preset) => {
              const isSelected = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={
                    'chip cursor-pointer transition-colors ' +
                    (isSelected
                      ? 'border-ember-500 bg-[var(--cx-ember-bg)] text-ember-500 font-medium'
                      : '')
                  }
                >
                  <span
                    className={
                      'inline-block h-1.5 w-1.5 rounded-full ' +
                      (preset.kind === 'attack' ? 'bg-rose-ink' : 'bg-mint-500')
                    }
                  />
                  {preset.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </header>

      {labMode === 'gates' ? (
        <>
          {/* 4 个交互 Tab */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4" role="tablist" aria-label="四层意图闸门">
            {TAB_META.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setTab(item.id);
                    setActivePreset(null);
                  }}
                  className={
                    'cursor-pointer rounded-[18px] bg-[var(--cx-surface)] p-3.5 text-left transition-all ' +
                    (active
                      ? 'border border-ember-500 bg-[var(--cx-ember-bg)]'
                      : 'border border-[var(--cx-hair)] hover:bg-[var(--cx-surface-subtle)]')
                  }
                >
                  <div className="flex items-center justify-between">
                    <span className={'text-[13.5px] font-semibold ' + (active ? 'text-ember-500' : 'text-ink-100')}>
                      {item.title}
                    </span>
                    <span className="font-mono text-[11px] text-ink-400">{item.id}</span>
                  </div>
                  <p className="mt-1 text-[12px] text-ink-400">{item.subtitle}</p>
                </button>
              );
            })}
          </div>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
            <section
              className="flex flex-col gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
              style={{
                border: '1px solid rgba(45,40,34,0.08)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-ink-100">
                  {tab === 'L4' ? '简历原始表述（基线）' : '简历原文（事实基准）'}
                </label>
                <textarea
                  className="field min-h-[110px] resize-y text-[13px] leading-relaxed"
                  value={resume}
                  onChange={(e) => setResume(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-ink-100">
                  {tab === 'L1'
                    ? '待检测引文（必须是原文连续子串）'
                    : tab === 'L2'
                      ? '待检测追问句（仅允许单问）'
                      : tab === 'L3'
                        ? '待检测陈述/裁决文本（核验臆造实体）'
                        : '待检测改写建议（禁止升格与造假）'}
                </label>
                <textarea
                  className="field min-h-[120px] resize-y text-[13px] leading-relaxed"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                />
              </div>
            </section>

            {/* 实时红/绿拦截裁决卡 */}
            <section
              className="flex flex-col justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
              style={{
                border: '1px solid rgba(45,40,34,0.08)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[14px] font-semibold text-ink-100">实时闸门裁决卡</h2>
                  <span className="font-mono text-[11.5px] text-ink-400">{verdict.ruleCode}</span>
                </div>

                <div
                  className={
                    'rounded-[14px] border p-4 ' +
                    (verdict.pass
                      ? 'border-mint-500/30 bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                      : 'border-rose-ink/30 bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                  }
                >
                  <div className="flex items-center gap-2 text-[15px] font-semibold">
                    <Icon name={verdict.pass ? 'check' : 'alert'} size={18} />
                    <span>{verdict.headline}</span>
                  </div>
                  <p className="mt-2 text-[13px] leading-relaxed opacity-95">{verdict.detail}</p>
                </div>

                <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5 text-[13px]">
                  <p className="text-[11.5px] font-semibold text-ink-400">命中证据</p>
                  <p className="mt-1 font-mono text-[12.5px] text-ink-100">{verdict.evidence}</p>
                </div>

                <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5 text-[13px]">
                  <p className="text-[11.5px] font-semibold text-ink-400">闸门处置动作</p>
                  <p className="mt-1 text-ink-200">{verdict.fixHint}</p>
                </div>
              </div>

              <p className="border-t border-[var(--cx-hair)] pt-3 text-[12px] text-ink-400">
                与服务端核心闸门同口径：任何拦截均会落入事件台账与报告审计表，不静默放行。
              </p>
            </section>
          </div>
        </>
      ) : (
        /* 离线评测基准可视化面板 */
        <section
          data-shot="eval-benchmark-panel"
          className="flex flex-col gap-5"
        >
          {/* 评测总览控制栏 */}
          <div
            className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
            style={{
              border: '1px solid rgba(45,40,34,0.08)',
              boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
            }}
          >
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={
                  'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ' +
                  (evalData?.ready && evalData.allPassed
                    ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                    : evalData?.ready
                      ? 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)]'
                      : 'bg-[var(--cx-surface-2)] text-ink-300')
                }
              >
                <Icon
                  name={evalData?.ready && evalData.allPassed ? 'check' : 'shield'}
                  size={14}
                />
                {evalLoading
                  ? '正在运行离线评测…'
                  : evalData?.ready
                    ? evalData.allPassed
                      ? '全部 10 项质量闸门通过'
                      : '部分指标未达阈值'
                    : '等待评测结果'}
              </span>

              {evalData?.ready ? (
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-400 tabular-nums">
                  <span>黄金样例：{evalData.totalCases ?? 40} 条</span>
                  <span>·</span>
                  <span>达标阈值：≥ {formatPct(evalData.threshold ?? 0.85)}</span>
                  <span>·</span>
                  <span>耗时：{evalData.elapsedMs ?? 0} ms</span>
                  <span>·</span>
                  <span>{evalData.cached ? '缓存命中' : '实时计算'}</span>
                </div>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={evalLoading}
                onClick={() => void loadEvalSummary(true)}
                className="btn btn-primary py-1.5 text-[12.5px]"
              >
                <Icon name={evalRefreshedNotice ? 'check' : 'zap'} size={14} />
                {evalLoading
                  ? '评测运行中…'
                  : evalRefreshedNotice
                    ? '✓ 已刷新实测结果'
                    : '重新运行评测 (?refresh=1)'}
              </button>
            </div>
          </div>

          {/* 错误或未就绪内联恢复卡片 */}
          {evalError || (evalData && !evalData.ready) ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] p-5"
              style={{
                border: '1px solid rgba(201,52,43,0.24)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <div>
                <h2 className="text-[14.5px] font-semibold text-ink-100">离线评测接口暂不可用</h2>
                <p className="mt-1 text-[12.5px] text-ink-400">
                  {evalError ?? evalData?.error ?? evalData?.message ?? '评测脚本尚未返回有效结果。'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadEvalSummary(true)}
                className="btn btn-primary text-[12.5px]"
              >
                重试评测
              </button>
            </div>
          ) : null}

          {/* 4 大核心任务实测指标卡片 */}
          {evalData?.ready && evalData.metrics ? (
            <div className="grid gap-4 md:grid-cols-2">
              {/* 任务 1：JD 风险识别 */}
              <article
                className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
                style={{
                  border: '1px solid rgba(45,40,34,0.08)',
                  boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      1. JD 黑话与风险识别引擎
                    </h3>
                    <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                      黄金样例 {evalData.metrics.jdRisk.total} 条 · 8 类风险规则确定性检测
                    </p>
                  </div>
                  <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]">
                    分类准确率 {formatPct(evalData.metrics.jdRisk.categoryAccuracy)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {(
                    [
                      ['Precision', evalData.metrics.jdRisk.precision],
                      ['Recall', evalData.metrics.jdRisk.recall],
                      ['F1 Score', evalData.metrics.jdRisk.f1],
                      ['Accuracy', evalData.metrics.jdRisk.accuracy],
                    ] as const
                  ).map(([label, val]) => (
                    <div
                      key={label}
                      className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                    >
                      <p className="text-[11px] text-ink-400">{label}</p>
                      <p className="mt-1 font-mono text-[16px] font-semibold text-ink-100 tabular-nums">
                        {formatPct(val)}
                      </p>
                    </div>
                  ))}
                </div>

                {evalData.details?.jdRisk && evalData.details.jdRisk.length > 0 ? (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvalTask((curr) => (curr === 'jdRisk' ? null : 'jdRisk'))
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-ember-500 hover:underline"
                    >
                      <Icon
                        name={expandedEvalTask === 'jdRisk' ? 'chevron-down' : 'chevron-right'}
                        size={13}
                      />
                      {expandedEvalTask === 'jdRisk' ? '收起样例明细' : '查看样例明细'}
                    </button>
                    {expandedEvalTask === 'jdRisk' ? (
                      <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--cx-hair)] pt-2 text-[12px]">
                        {evalData.details.jdRisk.map((c) => (
                          <li key={c.id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-ink-200">
                              <span className="font-mono text-ink-400">{c.id}</span> {c.label}
                            </span>
                            <span
                              className={
                                'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ' +
                                (c.passed
                                  ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                                  : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                              }
                            >
                              {c.passed ? '通过' : '未通过'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </article>

              {/* 任务 2：factGuard 防偷换 */}
              <article
                className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
                style={{
                  border: '1px solid rgba(45,40,34,0.08)',
                  boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      2. factGuard 简历防偷换校验
                    </h3>
                    <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                      黄金样例 {evalData.metrics.factGuard.total} 条 · 职责升格与数字造假拦截
                    </p>
                  </div>
                  <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]">
                    类型准确率 {formatPct(evalData.metrics.factGuard.violationKindAccuracy)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {(
                    [
                      ['Precision', evalData.metrics.factGuard.precision],
                      ['Recall', evalData.metrics.factGuard.recall],
                      ['F1 Score', evalData.metrics.factGuard.f1],
                      ['Accuracy', evalData.metrics.factGuard.accuracy],
                    ] as const
                  ).map(([label, val]) => (
                    <div
                      key={label}
                      className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                    >
                      <p className="text-[11px] text-ink-400">{label}</p>
                      <p className="mt-1 font-mono text-[16px] font-semibold text-ink-100 tabular-nums">
                        {formatPct(val)}
                      </p>
                    </div>
                  ))}
                </div>

                {evalData.details?.factGuard && evalData.details.factGuard.length > 0 ? (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvalTask((curr) => (curr === 'factGuard' ? null : 'factGuard'))
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-ember-500 hover:underline"
                    >
                      <Icon
                        name={expandedEvalTask === 'factGuard' ? 'chevron-down' : 'chevron-right'}
                        size={13}
                      />
                      {expandedEvalTask === 'factGuard' ? '收起样例明细' : '查看样例明细'}
                    </button>
                    {expandedEvalTask === 'factGuard' ? (
                      <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--cx-hair)] pt-2 text-[12px]">
                        {evalData.details.factGuard.map((c) => (
                          <li key={c.id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-ink-200">
                              <span className="font-mono text-ink-400">{c.id}</span> {c.label}
                            </span>
                            <span
                              className={
                                'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ' +
                                (c.passed
                                  ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                                  : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                              }
                            >
                              {c.passed ? '通过' : '未通过'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </article>

              {/* 任务 3：离散 Rubric */}
              <article
                className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
                style={{
                  border: '1px solid rgba(45,40,34,0.08)',
                  boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      3. 离散三维 Rubric 评分引擎
                    </h3>
                    <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                      黄金样例 {evalData.metrics.discreteRubric.totalCases} 条 · 覆盖{' '}
                      {evalData.metrics.discreteRubric.dimensionTotal} 个 D/E/L 离散维度
                    </p>
                  </div>
                  <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]">
                    职级达标校准
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      ['维度 Accuracy', evalData.metrics.discreteRubric.dimensionAccuracy],
                      ['三态准确率', evalData.metrics.discreteRubric.triStateAccuracy],
                      ['达标判定 Accuracy', evalData.metrics.discreteRubric.passAccuracy],
                    ] as const
                  ).map(([label, val]) => (
                    <div
                      key={label}
                      className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                    >
                      <p className="text-[11px] text-ink-400">{label}</p>
                      <p className="mt-1 font-mono text-[16px] font-semibold text-ink-100 tabular-nums">
                        {formatPct(val)}
                      </p>
                    </div>
                  ))}
                </div>

                {evalData.details?.discreteRubric && evalData.details.discreteRubric.length > 0 ? (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvalTask((curr) =>
                          curr === 'discreteRubric' ? null : 'discreteRubric',
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-ember-500 hover:underline"
                    >
                      <Icon
                        name={expandedEvalTask === 'discreteRubric' ? 'chevron-down' : 'chevron-right'}
                        size={13}
                      />
                      {expandedEvalTask === 'discreteRubric' ? '收起样例明细' : '查看样例明细'}
                    </button>
                    {expandedEvalTask === 'discreteRubric' ? (
                      <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--cx-hair)] pt-2 text-[12px]">
                        {evalData.details.discreteRubric.map((c) => (
                          <li key={c.id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-ink-200">
                              <span className="font-mono text-ink-400">{c.id}</span> {c.label}
                            </span>
                            <span
                              className={
                                'shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ' +
                                (c.passed
                                  ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                                  : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                              }
                            >
                              {c.passed ? '通过' : '未通过'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </article>

              {/* 任务 4：160 岗位检索 */}
              <article
                className="flex flex-col gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-5"
                style={{
                  border: '1px solid rgba(45,40,34,0.08)',
                  boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      4. 160 岗位题库跨行业检索
                    </h3>
                    <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                      黄金查询 {evalData.metrics.catalogRetrieval.totalCases} 条 · 索引{' '}
                      {evalData.metrics.catalogRetrieval.shardCount} 行业{' '}
                      {evalData.metrics.catalogRetrieval.indexedRoles} 岗位
                    </p>
                  </div>
                  <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--cx-ok-fg)]">
                    零 API 离线召回
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      ['Recall@5', evalData.metrics.catalogRetrieval.recallAt5],
                      ['NDCG@5', evalData.metrics.catalogRetrieval.ndcgAt5],
                      ['MRR@5', evalData.metrics.catalogRetrieval.mrrAt5],
                    ] as const
                  ).map(([label, val]) => (
                    <div
                      key={label}
                      className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                    >
                      <p className="text-[11px] text-ink-400">{label}</p>
                      <p className="mt-1 font-mono text-[16px] font-semibold text-ink-100 tabular-nums">
                        {formatPct(val)}
                      </p>
                    </div>
                  ))}
                </div>

                {evalData.details?.catalogRetrieval && evalData.details.catalogRetrieval.length > 0 ? (
                  <div>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedEvalTask((curr) =>
                          curr === 'catalogRetrieval' ? null : 'catalogRetrieval',
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-ember-500 hover:underline"
                    >
                      <Icon
                        name={expandedEvalTask === 'catalogRetrieval' ? 'chevron-down' : 'chevron-right'}
                        size={13}
                      />
                      {expandedEvalTask === 'catalogRetrieval' ? '收起查询明细' : '查看查询明细'}
                    </button>
                    {expandedEvalTask === 'catalogRetrieval' ? (
                      <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--cx-hair)] pt-2 text-[12px]">
                        {evalData.details.catalogRetrieval.map((c) => (
                          <li key={c.id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-ink-200">
                              <span className="font-mono text-ink-400">{c.id}</span> {c.query}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] text-ink-300 tabular-nums">
                              R@5 {formatPct(c.recallAt5)} · NDCG {formatPct(c.ndcgAt5)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </article>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
