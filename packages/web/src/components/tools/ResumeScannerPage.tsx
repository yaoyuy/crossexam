import { useMemo, useState } from 'react';
import { auditResumeFacts } from '@crossexam/shared/factGuard.ts';
import type { FactViolationKind, SubjectScope } from '@crossexam/shared/factGuard.ts';
import { Icon } from '../Icon.tsx';

export interface ResumeScannerPageProps {
  initialResume?: string;
  onSendToIntake: (resumeText: string) => void;
}

type ScannerMode = 'dehydrate' | 'fact-guard';

interface FluffRule {
  term: string;
  category: '空洞修饰' | '模糊归属' | '无口径夸大';
  reason: string;
  rewrite: string;
}

interface ScanFinding {
  id: string;
  kind: 'fluff' | 'orphan-number';
  token: string;
  lineIndex: number;
  lineText: string;
  category: string;
  reason: string;
  rewrite: string;
}

interface DimensionScore {
  key: string;
  label: string;
  score: number;
  summary: string;
}

interface FactGuardSample {
  id: string;
  label: string;
  badge: string;
  source: string;
  target: string;
}

const FACT_GUARD_SAMPLES: FactGuardSample[] = [
  {
    id: 'escalation-inflation',
    label: '主语越权 + 量级夸大',
    badge: '触发拦截',
    source: '作为团队成员参与电商检索服务优化，协助完成缓存改造，将接口延迟稳定在 500ms，支撑日活 1.2万 用户。',
    target: '我独立主导电商检索服务重构，将接口延迟压低至 50ms，支撑日活 12万 用户，整体吞吐量提升 300%。',
  },
  {
    id: 'equivalent-pass',
    label: '等价单位换算',
    badge: '等价放行',
    source: '我独立负责风控网关性能调优，核心接口耗时降至 0.5s，日均拦截 1.2万 次异常请求，拦截转化率达到 35%。',
    target: '我独立负责风控网关性能调优，核心接口耗时降至 500ms，日均拦截 12k 次异常请求，拦截转化率达到 0.35。',
  },
  {
    id: 'unit-mutation',
    label: '单位偷换（% → 倍）',
    badge: '触发拦截',
    source: '我独立设计优惠券投放策略，使大促复购率提升 12%，单日节省成本 ¥5万。',
    target: '我独立设计优惠券投放策略，使大促复购率提升 12倍，单日节省成本 ¥50k。',
  },
];

const SCOPE_META: Record<SubjectScope, { label: string; badgeClass: string }> = {
  self: { label: '个人主导 (self)', badgeClass: 'badge-ember' },
  team: { label: '团队协作 (team)', badgeClass: 'badge-sky' },
  org: { label: '组织大盘 (org)', badgeClass: 'badge-violet' },
  unknown: { label: '未明示归属 (unknown)', badgeClass: 'badge-muted' },
};

const VIOLATION_META: Record<FactViolationKind, { label: string; hint: string }> = {
  'scope-escalation': { label: '主语越权（团队→个人）', hint: '请将主语回退为真实协作角色，明确个人负责模块边界。' },
  'magnitude-inflation': { label: '量级夸大 / 数值失真', hint: '请核对原始基线与量级，严禁扩大 10 倍或虚构降幅。' },
  'unit-mutation': { label: '单位偷换', hint: '百分比与倍数、毫秒与秒不可混淆，请恢复原始度量单位。' },
  'ungrounded-metric': { label: '无来源新增指标', hint: '改写稿中出现了原文不存在的新数字，面试官追问口径极易露馅。' },
};

const FLUFF_RULES: FluffRule[] = [
  {
    term: '精通',
    category: '无口径夸大',
    reason: '「精通」是面试官最爱深挖的词，若答不出底层源码或极端故障排查会被直接判夸大。',
    rewrite: '改为具体能力边界：如「在 20 万 QPS 场景下独立完成 Redis 集群分片与热点 Key 治理」。',
  },
  {
    term: '熟练',
    category: '空洞修饰',
    reason: '「熟练」缺少产出门槛，无法区分看过文档与上线过生产系统的差异。',
    rewrite: '改为可验证产出：如「使用 TypeScript + React 交付 3 个核心模块，单测覆盖率 82%」。',
  },
  {
    term: '大幅提升',
    category: '无口径夸大',
    reason: '没有基线、终值和时间窗口的「大幅提升」，在质询环节几乎必被追问原始数据。',
    rewrite: '补齐口径：如「接口 P99 延迟从 480ms 降至 145ms（7 日均值，日均请求 120 万）」。',
  },
  {
    term: '显著优化',
    category: '无口径夸大',
    reason: '形容词替代指标会让简历失真，面试官会怀疑是否真的做过压测与监控对比。',
    rewrite: '量化前后对比：如「慢查询占比从 6.4% 降至 0.8%，CPU 峰值下降 28%」。',
  },
  {
    term: '负责多个',
    category: '模糊归属',
    reason: '「多个」模糊了范围与个人职责边界，容易被质疑只是打杂或并行浅参与。',
    rewrite: '挑 1–2 个最核心项目写实：如「作为 3 人小组核心开发，独立负责订单履约与对账链路」。',
  },
  {
    term: '深入理解',
    category: '空洞修饰',
    reason: '「深入理解」属于自我评价而非事实，容易引来连环底层原理追问。',
    rewrite: '用排障或调优案例佐证：如「定位并修复 2 次 GC 停顿导致的超时抖动，Full GC 降为 0」。',
  },
  {
    term: '全面负责',
    category: '模糊归属',
    reason: '若团队规模或上下游协作未交代，「全面负责」容易在归属核验中被拆穿。',
    rewrite: '界定权限边界：如「负责核心交易服务架构设计与上线，协同 2 名后端与 1 名测试交付」。',
  },
  {
    term: '极大改善',
    category: '无口径夸大',
    reason: '情绪化程度副词缺乏度量标准，经不起追问「改善前后的对照指标是什么」。',
    rewrite: '给出可核查结果：如「客服工单中支付失败投诉周环比下降 41%（820 → 484 单）」。',
  },
  {
    term: '参与过',
    category: '模糊归属',
    reason: '「参与过」隐藏了你到底写了几行代码、做了哪一步决策，权重会被打折。',
    rewrite: '拆解个人动作：如「承担缓存预热脚本与降级开关开发，覆盖 14 个核心接口」。',
  },
  {
    term: '表现优异',
    category: '空洞修饰',
    reason: '主观结论没有第三方证据（绩效、排名、复购或线上稳定性）支撑。',
    rewrite: '改为客观事实：如「连续两个季度绩效 A，核心链路全年 SLA 99.98%」。',
  },
];

const SAMPLE_FLUFFY_RESUME = `林屿 · 后端开发工程师（3 年经验）
手机：138-0000-1234 | 邮箱：linyu@example.com

专业技能
- 精通 Java、Go、MySQL、Redis、Kafka 及微服务架构，深入理解分布式系统原理。
- 熟练使用 Docker、Kubernetes、Linux 性能排查工具。

工作经历
星云科技 · 后端开发工程师（2023.06 - 至今）
- 全面负责电商交易与营销中台架构升级，负责多个高并发核心模块开发。
- 通过缓存与异步重构，系统吞吐量大幅提升，响应速度显著优化，性能提升 300%。
- 参与过双十一大促压测与容灾演练，极大改善系统稳定性，表现优异。

项目经历
实时风控引擎重构（2024.02 - 2024.09）
- 引入规则引擎与多级缓存，日处理 5000 万请求，延迟下降 60%。
- 负责多个核心策略上线，显著优化拦截准确率，获得团队好评。`;

const CONTEXT_UNIT_RE =
  /(从|降至|降到|升至|提升至|减少到|基线|对比|环比|同比|日均|峰值|均值|P99|P95|QPS|TPS|SLA|人团队|个模块|个接口|周|月|天|ms|毫秒|秒)/i;

function analyzeResume(text: string): {
  overall: number;
  dimensions: DimensionScore[];
  findings: ScanFinding[];
  lines: string[];
  wordCount: number;
} {
  const trimmed = text.trim();
  const lines = text.split(/\r?\n/);
  const wordCount = trimmed.replace(/\s+/g, '').length;

  if (wordCount === 0) {
    return {
      overall: 0,
      dimensions: [
        { key: 'quant', label: '量化密度', score: 0, summary: '等待粘贴简历内容' },
        { key: 'owner', label: '归属清晰度', score: 0, summary: '等待粘贴简历内容' },
        { key: 'fluff', label: '去空话度', score: 0, summary: '等待粘贴简历内容' },
        { key: 'struct', label: '结构完整度', score: 0, summary: '等待粘贴简历内容' },
        { key: 'pace', label: '篇幅节奏', score: 0, summary: '等待粘贴简历内容' },
      ],
      findings: [],
      lines,
      wordCount: 0,
    };
  }

  const findings: ScanFinding[] = [];
  let fluffCount = 0;
  let orphanNumCount = 0;
  let groundedNumCount = 0;
  let ownershipHits = 0;

  const ownerRe = /(独立|主导|承担|拆解|设计并实现|协同\s*\d+|带领\s*\d+|个人负责|核心开发)/g;
  const numRe = /\d+(?:\.\d+)?(?:%|倍|万|亿|千|ms|s|次|个)?/g;

  lines.forEach((line, lineIndex) => {
    const clean = line.trim();
    if (clean.length === 0) return;

    const ownerMatches = clean.match(ownerRe);
    if (ownerMatches !== null) ownershipHits += ownerMatches.length;

    for (const rule of FLUFF_RULES) {
      if (clean.includes(rule.term)) {
        fluffCount += 1;
        findings.push({
          id: 'fluff-' + String(lineIndex) + '-' + rule.term,
          kind: 'fluff',
          token: rule.term,
          lineIndex,
          lineText: clean,
          category: rule.category,
          reason: rule.reason,
          rewrite: rule.rewrite,
        });
      }
    }

    const isMetaLine = /(手机|电话|邮箱|@|20\d{2}\.\d{2}|20\d{2}\s*[-~—])/.test(clean);
    if (!isMetaLine) {
      const nums = clean.match(numRe);
      if (nums !== null) {
        const hasContext = CONTEXT_UNIT_RE.test(clean);
        for (const token of nums) {
          if (/(%|倍|万|亿)/.test(token)) {
            if (hasContext && /(从|降至|降到|升至|对比|基线|→|->|日均|P99|P95|QPS|SLA)/.test(clean)) {
              groundedNumCount += 1;
            } else {
              orphanNumCount += 1;
              findings.push({
                id: 'num-' + String(lineIndex) + '-' + token + '-' + String(orphanNumCount),
                kind: 'orphan-number',
                token,
                lineIndex,
                lineText: clean,
                category: '缺口径孤立数字',
                reason: '单独给出「' + token + '」却缺少基线值、样本范围或观测窗口，面试官会追问怎么算出来的。',
                rewrite: '补全「基线 → 终值 + 口径」：例如「在日均 50 万请求下，P99 从 420ms 降至 160ms（降幅 62%）」。',
              });
            }
          } else {
            groundedNumCount += 1;
          }
        }
      }
    }
  });

  const quantRaw = groundedNumCount * 16 + Math.max(0, 3 - orphanNumCount) * 8;
  const quantScore = Math.max(15, Math.min(100, quantRaw - orphanNumCount * 10));

  const vagueOwnerCount = findings.filter((f) => f.category === '模糊归属').length;
  const ownerScore = Math.max(18, Math.min(100, 52 + ownershipHits * 14 - vagueOwnerCount * 16));

  const fluffScore = Math.max(10, Math.min(100, 100 - fluffCount * 11));

  const hasSkill = /(技能|技术栈|专业能力)/.test(trimmed);
  const hasWork = /(工作经历|实习经历|履历)/.test(trimmed);
  const hasProject = /(项目经历|核心项目|代表项目)/.test(trimmed);
  const hasEduOrContact = /(教育|本科|硕士|邮箱|@|手机|GitHub)/i.test(trimmed);
  const structParts = [hasSkill, hasWork, hasProject, hasEduOrContact].filter(Boolean).length;
  const structScore = Math.min(100, structParts * 25);

  let paceScore = 88;
  let paceSummary = '字数处于一页黄金区间，信息密度适中。';
  if (wordCount < 180) {
    paceScore = Math.max(25, Math.round((wordCount / 180) * 70));
    paceSummary = '内容偏薄（' + String(wordCount) + ' 字），缺少支撑追问的项目细节。';
  } else if (wordCount > 1400) {
    paceScore = Math.max(45, 92 - Math.round((wordCount - 1400) / 80));
    paceSummary = '篇幅偏长（' + String(wordCount) + ' 字），建议压缩非核心经历突出主线。';
  } else {
    paceSummary = '当前 ' + String(wordCount) + ' 字，结构节奏适合面试官 30 秒速览。';
  }

  const dimensions: DimensionScore[] = [
    {
      key: 'quant',
      label: '量化密度',
      score: quantScore,
      summary:
        orphanNumCount > 0
          ? '检测到 ' + String(orphanNumCount) + ' 处缺口径孤立数字，补齐基线可显著提分。'
          : '有口径数据 ' + String(groundedNumCount) + ' 处，量化证据较扎实。',
    },
    {
      key: 'owner',
      label: '归属清晰度',
      score: ownerScore,
      summary:
        vagueOwnerCount > 0
          ? '存在 ' + String(vagueOwnerCount) + ' 处模糊归属表述，建议明确个人负责模块。'
          : '个人动作与团队分工较清晰（命中 ' + String(ownershipHits) + ' 处归属词）。',
    },
    {
      key: 'fluff',
      label: '去空话度',
      score: fluffScore,
      summary:
        fluffCount > 0
          ? '发现 ' + String(fluffCount) + ' 处空洞水分词，极易成为面试官深挖雷点。'
          : '未发现典型水分形容词，表述克制扎实。',
    },
    {
      key: 'struct',
      label: '结构完整度',
      score: structScore,
      summary:
        structParts === 4
          ? '技能、经历、项目与基础信息齐全。'
          : '命中 ' + String(structParts) + '/4 核心板块，建议补齐缺失章节标题。',
    },
    {
      key: 'pace',
      label: '篇幅节奏',
      score: paceScore,
      summary: paceSummary,
    },
  ];

  const overall = Math.round(
    quantScore * 0.25 + ownerScore * 0.22 + fluffScore * 0.25 + structScore * 0.14 + paceScore * 0.14,
  );

  return { overall, dimensions, findings, lines, wordCount };
}

function scoreTone(score: number): string {
  if (score >= 80) return 'text-mint-500';
  if (score >= 60) return 'text-amber-ink';
  return 'text-rose-ink';
}

function barBg(score: number): string {
  if (score >= 80) return 'bg-mint-500';
  if (score >= 60) return 'bg-ember-500';
  return 'bg-rose-ink';
}

export default function ResumeScannerPage(props: ResumeScannerPageProps) {
  const [mode, setMode] = useState<ScannerMode>('dehydrate');
  const [text, setText] = useState<string>(() =>
    props.initialResume && props.initialResume.trim().length > 0 ? props.initialResume : SAMPLE_FLUFFY_RESUME,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 防偷换护栏 (Fact Guard) 状态
  const [sourceText, setSourceText] = useState<string>(FACT_GUARD_SAMPLES[0]!.source);
  const [targetText, setTargetText] = useState<string>(FACT_GUARD_SAMPLES[0]!.target);

  const report = useMemo(() => analyzeResume(text), [text]);
  const activeFinding =
    report.findings.find((item) => item.id === selectedId) ?? report.findings[0] ?? null;

  const findingsByLine = useMemo(() => {
    const map = new Map<number, ScanFinding[]>();
    for (const item of report.findings) {
      const list = map.get(item.lineIndex) ?? [];
      list.push(item);
      map.set(item.lineIndex, list);
    }
    return map;
  }, [report.findings]);

  const factAudit = useMemo(
    () => auditResumeFacts(sourceText, targetText),
    [sourceText, targetText],
  );

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5" data-tool-page="scanner">
      <header className="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="shield" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                简历脱水体检 · 防偷换护栏
              </h1>
              <span className="badge badge-solid">毫秒级离线 · 确定性护栏</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              脱水体检扫描空洞水分词与孤立数字；防偷换护栏实时拦截主语越权与量级夸大，并精准放行等价单位换算。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Apple 分段切换：简历脱水体检 | 防偷换护栏 */}
          <div
            role="tablist"
            aria-label="简历体检模式切换"
            className="inline-flex items-center rounded-[11px] bg-[var(--cx-surface-2)] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'dehydrate'}
              onClick={() => setMode('dehydrate')}
              className={
                'cursor-pointer rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium transition-all ' +
                (mode === 'dehydrate'
                  ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                  : 'text-ink-400 hover:text-ink-100')
              }
            >
              简历脱水体检
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'fact-guard'}
              onClick={() => setMode('fact-guard')}
              className={
                'cursor-pointer rounded-[8px] px-3 py-1.5 text-[12.5px] font-medium transition-all ' +
                (mode === 'fact-guard'
                  ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                  : 'text-ink-400 hover:text-ink-100')
              }
            >
              防偷换护栏 (Fact Guard)
            </button>
          </div>

          {mode === 'dehydrate' ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={text.trim().length < 20}
              onClick={() => props.onSendToIntake(text)}
            >
              <Icon name="rocket" size={14} />
              去投料台深烤
            </button>
          ) : null}
        </div>
      </header>

      {mode === 'dehydrate' ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
          {/* 左栏：简历输入 + 高亮诊断视图 */}
          <section className="flex flex-col gap-4">
            <div className="card flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink-100">粘贴待体检简历</h2>
                <div className="flex items-center gap-2 text-[12px] text-ink-400">
                  <span className="font-mono tabular-nums">{report.wordCount} 字</span>
                  <button
                    type="button"
                    className="btn btn-quiet px-2 py-1 text-[12px]"
                    onClick={() => {
                      setText(SAMPLE_FLUFFY_RESUME);
                      setSelectedId(null);
                    }}
                  >
                    载入示例
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet px-2 py-1 text-[12px]"
                    onClick={() => {
                      setText('');
                      setSelectedId(null);
                    }}
                  >
                    清空
                  </button>
                </div>
              </div>
              <textarea
                className="field min-h-[210px] resize-y font-sans text-[13px] leading-relaxed"
                placeholder="在此粘贴你的简历纯文本，或点击右上角载入带水分示例简历…"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </div>

            <div className="card flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink-100">逐行水分与孤立数字高亮</h2>
                <span className="text-[12px] text-ink-400">点击高亮标签查看改法</span>
              </div>
              {report.wordCount === 0 ? (
                <p className="py-6 text-center text-[13px] text-ink-400">粘贴简历后，此处会实时标出高危词句。</p>
              ) : (
                <div className="flex max-h-[340px] flex-col gap-1.5 overflow-y-auto pr-1 text-[13px] leading-relaxed">
                  {report.lines.map((line, idx) => {
                    const hits = findingsByLine.get(idx) ?? [];
                    if (line.trim().length === 0) return <div key={idx} className="h-1.5" />;
                    return (
                      <div
                        key={idx}
                        className={
                          'rounded-[10px] border px-3 py-2 transition-colors ' +
                          (hits.length > 0
                            ? 'border-ember-500/25 bg-[var(--cx-surface-subtle)]'
                            : 'border-transparent bg-transparent')
                        }
                      >
                        <p className="text-ink-200">{line}</p>
                        {hits.length > 0 ? (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {hits.map((hit) => {
                              const isSelected = activeFinding?.id === hit.id;
                              return (
                                <button
                                  key={hit.id}
                                  type="button"
                                  onClick={() => setSelectedId(hit.id)}
                                  className={
                                    'inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-all ' +
                                    (hit.kind === 'fluff'
                                      ? isSelected
                                        ? 'bg-rose-ink text-white'
                                        : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)] hover:opacity-90'
                                      : isSelected
                                        ? 'bg-ember-500 text-white'
                                        : 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)] hover:opacity-90')
                                  }
                                >
                                  <span>{hit.token}</span>
                                  <span className="opacity-80">· {hit.category}</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* 右栏：5 维健康分 + 改法详情 */}
          <section className="flex flex-col gap-4">
            <div className="card flex flex-col gap-4 p-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-[12px] font-medium text-ink-400">综合健康分</p>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className={'font-mono text-[38px] font-bold leading-none tabular-nums ' + scoreTone(report.overall)}>
                      {report.overall}
                    </span>
                    <span className="text-[13px] text-ink-400">/ 100</span>
                  </div>
                  <p className="mt-1.5 text-[12.5px] text-ink-300 tabular-nums">
                    共检出 <strong className="text-ink-100">{report.findings.length}</strong> 处可优化雷点（
                    {report.findings.filter((f) => f.kind === 'fluff').length} 处水分词 /{' '}
                    {report.findings.filter((f) => f.kind === 'orphan-number').length} 处缺口径数字）
                  </p>
                </div>
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-4 border-[var(--cx-hair)] bg-[var(--cx-surface-2)] font-mono text-[16px] font-semibold text-ink-100">
                  {report.overall >= 80 ? 'A' : report.overall >= 65 ? 'B' : report.overall > 0 ? 'C' : '-'}
                </div>
              </div>

              <div className="flex flex-col gap-3 border-t border-[var(--cx-hair)] pt-4">
                {report.dimensions.map((dim) => (
                  <div key={dim.key} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="font-medium text-ink-100">{dim.label}</span>
                      <span className={'font-mono font-semibold tabular-nums ' + scoreTone(dim.score)}>
                        {dim.score} 分
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                      <div
                        className={'h-full rounded-full transition-all duration-300 ' + barBg(dim.score)}
                        style={{ width: String(dim.score) + '%' }}
                      />
                    </div>
                    <p className="text-[11.5px] text-ink-400">{dim.summary}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="card flex flex-col gap-3 p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink-100">脱水改写建议</h2>
                {activeFinding !== null ? (
                  <span className={'badge ' + (activeFinding.kind === 'fluff' ? 'badge-danger' : 'badge-warn')}>
                    {activeFinding.category} · 「{activeFinding.token}」
                  </span>
                ) : null}
              </div>

              {activeFinding === null ? (
                <div className="rounded-[12px] bg-[var(--cx-ok-bg)] p-4 text-[13px] text-[var(--cx-ok-fg)]">
                  未检测到明显水分词或缺口径孤立数字，可以直接带入投料台进行多 Agent 深度质询。
                </div>
              ) : (
                <div className="flex flex-col gap-3 text-[13px]">
                  <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3">
                    <p className="text-[11px] font-medium text-ink-400">命中原句（第 {activeFinding.lineIndex + 1} 行）</p>
                    <p className="mt-1 text-ink-100">{activeFinding.lineText}</p>
                  </div>
                  <div className="rounded-[12px] bg-[var(--cx-warn-bg)] p-3 text-[var(--cx-warn-fg)]">
                    <p className="text-[11px] font-semibold">为什么容易被面试官打穿</p>
                    <p className="mt-1 leading-relaxed">{activeFinding.reason}</p>
                  </div>
                  <div className="rounded-[12px] bg-[var(--cx-ok-bg)] p-3 text-[var(--cx-ok-fg)]">
                    <p className="text-[11px] font-semibold">推荐硬核改法</p>
                    <p className="mt-1 leading-relaxed">{activeFinding.rewrite}</p>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      ) : (
        /* 防偷换护栏 (Fact Guard) 视图 */
        <div className="flex flex-col gap-5" data-shot="fact-guard-panel">
          {/* 一键填入示例测试用例条 */}
          <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <span className="text-[12.5px] font-medium text-ink-200">
              一键填入示例测试用例：
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {FACT_GUARD_SAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => {
                    setSourceText(sample.source);
                    setTargetText(sample.target);
                  }}
                  className="btn btn-quiet py-1 text-[12px]"
                >
                  <span>{sample.label}</span>
                  <span
                    className={
                      'badge ' + (sample.badge === '等价放行' ? 'badge-solid' : 'badge-danger')
                    }
                  >
                    {sample.badge}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* 左右双栏：原版简历 vs 改写/口述稿 */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink-100">原版简历 / 事实原文</h2>
                <span className={'badge ' + SCOPE_META[factAudit.sourceScope.scope].badgeClass}>
                  {SCOPE_META[factAudit.sourceScope.scope].label}
                </span>
              </div>
              <textarea
                className="field min-h-[150px] resize-y text-[13px] leading-relaxed"
                placeholder="粘贴原版简历中的原始表述…"
                value={sourceText}
                onChange={(e) => setSourceText(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-400">
                <span>提取指标（{factAudit.sourceMetrics.length}）：</span>
                {factAudit.sourceMetrics.length === 0 ? (
                  <span>暂无数字指标</span>
                ) : (
                  factAudit.sourceMetrics.map((m, idx) => (
                    <span key={`${m.raw}-${idx}`} className="chip font-mono">
                      {m.raw}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="card flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink-100">改写稿 / 面试口述稿</h2>
                <span className={'badge ' + SCOPE_META[factAudit.targetScope.scope].badgeClass}>
                  {SCOPE_META[factAudit.targetScope.scope].label}
                </span>
              </div>
              <textarea
                className="field min-h-[150px] resize-y text-[13px] leading-relaxed"
                placeholder="粘贴 AI 润色后或准备口述的改写版本…"
                value={targetText}
                onChange={(e) => setTargetText(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-400">
                <span>提取指标（{factAudit.targetMetrics.length}）：</span>
                {factAudit.targetMetrics.length === 0 ? (
                  <span>暂无数字指标</span>
                ) : (
                  factAudit.targetMetrics.map((m, idx) => (
                    <span key={`${m.raw}-${idx}`} className="chip font-mono">
                      {m.raw}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* 护栏审计结果卡 */}
          <div className="card flex flex-col gap-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cx-hair)] pb-3.5">
              <div className="flex items-center gap-2.5">
                <span
                  className={
                    'flex h-9 w-9 items-center justify-center rounded-full ' +
                    (factAudit.passed
                      ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                      : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]')
                  }
                >
                  <Icon name={factAudit.passed ? 'check' : 'alert'} size={18} />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[15px] font-semibold text-ink-100">
                      {factAudit.passed
                        ? '护栏放行 · 主语与量化口径一致'
                        : `护栏拦截 · 检出 ${factAudit.violations.length} 处事实风险`}
                    </h3>
                    <span className={'badge ' + (factAudit.passed ? 'badge-solid' : 'badge-danger')}>
                      {factAudit.passed ? 'PASSED' : 'BLOCKED'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-ink-400">
                    主语核验：{SCOPE_META[factAudit.sourceScope.scope].label} →{' '}
                    {SCOPE_META[factAudit.targetScope.scope].label}
                    {' · '}等价单位放行 {factAudit.equivalentRewrites.length} 处
                  </p>
                </div>
              </div>
            </div>

            {/* 等价单位换算放行区 */}
            {factAudit.equivalentRewrites.length > 0 ? (
              <div className="rounded-[13px] bg-[var(--cx-ok-bg)] p-3.5 text-[12.5px] text-[var(--cx-ok-fg)]">
                <p className="font-semibold">
                  等价单位换算 · 已精准放行（{factAudit.equivalentRewrites.length} 处）
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {factAudit.equivalentRewrites.map((eq, idx) => (
                    <span
                      key={`${eq.source}-${eq.target}-${idx}`}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cx-ok-fg)]/25 bg-[var(--cx-surface)] px-3 py-1 font-mono text-[12px] text-[var(--cx-ok-fg)]"
                    >
                      <Icon name="check" size={12} />
                      <span>
                        {eq.source} ↔ {eq.target}
                      </span>
                      <span className="font-sans text-[11px] font-medium">等价放行</span>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {/* 违规拦截详情列表 */}
            {factAudit.violations.length > 0 ? (
              <div className="flex flex-col gap-2.5">
                {factAudit.violations.map((v, idx) => {
                  const meta = VIOLATION_META[v.kind];
                  return (
                    <article
                      key={`${v.kind}-${idx}`}
                      className="flex flex-col gap-1.5 rounded-[13px] border border-rose-ink/25 bg-[var(--cx-err-bg)]/55 p-3.5 text-[12.5px]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={'badge ' + (v.severity === 'high' ? 'badge-danger' : 'badge-warn')}
                        >
                          {meta.label}
                        </span>
                        {v.sourceExcerpt || v.targetExcerpt ? (
                          <span className="font-mono text-[12px] font-semibold text-[var(--cx-err-fg)]">
                            {v.sourceExcerpt ?? '（原文无）'} → {v.targetExcerpt ?? '（缺失）'}
                          </span>
                        ) : null}
                      </div>
                      <p className="leading-relaxed text-ink-100">{v.message}</p>
                      <p className="text-[11.5px] text-ink-300">建议：{meta.hint}</p>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5 text-[12.5px] text-ink-300">
                未发现主语越权、量级夸大、单位偷换或无来源新增数字，可放心用于简历定稿或面试口述。
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
