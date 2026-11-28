import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LEVEL_CALIBRATION_PROFILES,
  pickPressureFollowUp,
} from '@crossexam/shared/calibration.ts';
import { evaluateDiscreteRubric } from '@crossexam/shared/discreteRubric.ts';
import type {
  DimensionEvaluation,
  DiscreteRubricResult,
} from '@crossexam/shared/discreteRubric.ts';
import type { CareerLevel, RubricStatus } from '@crossexam/shared/catalog/schema.ts';
import { submitPractice } from '../../api.ts';
import type { PracticeLevel, PracticeResult } from '../../api.ts';
import type { ClaimView } from '../../state.ts';
import { Icon } from '../Icon.tsx';

export interface PracticeStudioPageProps {
  sessionId: string | null;
  claims: ClaimView[];
}

interface PresetQuestion {
  id: string;
  tag: string;
  title: string;
  prompt: string;
  focus: string[];
}

interface PracticeRecord {
  id: string;
  sourceLabel: string;
  question: string;
  level: CareerLevel;
  pressureMode: boolean;
  durationSec: number;
  usedSec: number;
  answer: string;
  result: PracticeResult;
  rubric: DiscreteRubricResult;
  viaServer: boolean;
  timestamp: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string } | undefined;
    } | undefined;
  };
}

type SpeechCtor = new () => SpeechRecognitionLike;

const PRESET_QUESTIONS: PresetQuestion[] = [
  {
    id: 'preset-1',
    tag: '性能口径',
    title: '你写延迟降低了 60%，基线、峰值和归因怎么证明？',
    prompt: '请说明优化前的 P95/P99 基线、样本时间窗、你个人改动的核心链路，以及如何排除流量波动干扰。',
    focus: ['基线指标', '样本窗口', '核心改动', '归因验证'],
  },
  {
    id: 'preset-2',
    tag: '边界归属',
    title: '这个项目 5 个人做，如果把你抽走，哪一块会立刻停摆？',
    prompt: '避开「我们团队一起」，明确交代你独立设计的代码模块、拍板的权衡点与交付边界。',
    focus: ['个人模块', '关键决策', '协作边界'],
  },
  {
    id: 'preset-3',
    tag: '故障复盘',
    title: '讲一次你亲手引发或排查的最痛线上故障，事后改了什么机制？',
    prompt: '按发现告警、止损降级、根因定位、长效防呆四步讲清，不要只说「重启好了」。',
    focus: ['告警发现', '止损动作', '根因定位', '防呆机制'],
  },
  {
    id: 'preset-4',
    tag: '架构取舍',
    title: '为什么选这套方案而不是业界更常见的替代方案？代价是什么？',
    prompt: '面试官想听的是 trade-off：列出至少 2 个备选方案，讲清放弃理由与当前方案的已知短板。',
    focus: ['备选对比', '取舍依据', '已知短板'],
  },
  {
    id: 'preset-5',
    tag: '高并发压测',
    title: '如果明天流量暴涨 10 倍，你负责的链路第一个被打挂的点在哪里？',
    prompt: '指出具体瓶颈（连接池、热点 Key、慢查询、下游超时），给出限流与降级方案。',
    focus: ['瓶颈定位', '容量估算', '限流降级'],
  },
  {
    id: 'preset-6',
    tag: '跨组推进',
    title: '当产品或上游团队不同意你的方案且排期冲突时，你怎么推进落地的？',
    prompt: '不要讲空泛的「积极沟通」，说出你拿了什么数据、做了哪次妥协、最终怎么验收。',
    focus: ['冲突背景', '数据说服', '落地结果'],
  },
  {
    id: 'preset-7',
    tag: '技术债治理',
    title: '业务需求排得满满当当，你怎么争取到重构窗口并验证重构值回票价？',
    prompt: '说明痛点量化（如故障率、开发耗时）、灰度切换策略与重构后的可核查收益。',
    focus: ['痛点量化', '灰度策略', '收益验证'],
  },
  {
    id: 'preset-8',
    tag: '低资源破局',
    title: '给你两周和极少预算从零搭一个可验证原型，你会怎么砍需求保主线？',
    prompt: '展示优先级排序能力：哪些必须做实、哪些先降级、上线后看什么指标决定下一步。',
    focus: ['主线取舍', 'MVP 边界', '验收指标'],
  },
];

const DURATIONS = [60, 90, 120] as const;
const PRESSURE_DURATION_SEC = 45;

const CAREER_LEVEL_TABS: { level: CareerLevel; label: string }[] = [
  { level: 'campus', label: '校招/初级' },
  { level: 'ic', label: '社招进阶' },
  { level: 'senior', label: '资深管理' },
];

const RUBRIC_DIM_TITLES: Record<DimensionEvaluation['dimension'], { code: string; name: string }> = {
  ownershipD: { code: 'D', name: '归属清晰度' },
  evidenceE: { code: 'E', name: '量化证据' },
  tradeoffL: { code: 'L', name: '取舍边界' },
};

function rubricStatusMeta(status: RubricStatus): { label: string; code: string; badgeClass: string } {
  if (status === 'strong') {
    return { label: '扎实过关', code: 'strong', badgeClass: 'badge-solid' };
  }
  if (status === 'partial') {
    return { label: '部分成立', code: 'partial', badgeClass: 'badge-sky' };
  }
  if (status === 'weak') {
    return { label: '支撑偏弱', code: 'weak', badgeClass: 'badge-warn' };
  }
  if (status === 'unknown') {
    return { label: '缺证据 (unknown)', code: 'unknown', badgeClass: 'badge-danger' };
  }
  return { label: '未提及 (null)', code: 'null', badgeClass: 'badge-muted' };
}

function detectStar(answer: string): { s: boolean; t: boolean; a: boolean; r: boolean } {
  const text = answer.trim();
  return {
    s: /(当时|背景|场景|面临|痛点|线上|大促|高峰|原本|旧版|起初|出现)/.test(text),
    t: /(目标|需要|要求|负责|任务|指标|SLA|延迟|QPS|为了解决|核心问题)/.test(text),
    a: /(我通过|我设计|我实现|独立|重构|引入|排查|拆分|缓存|索引|限流|降级|灰度|压测|方案|改造)/.test(text),
    r: /(\d+(?:\.\d+)?(?:%|ms|倍|万|次|小时|分钟|天)|降至|提升|下降|减少|零故障|稳定|验收|上线)/.test(text),
  };
}

function localHeuristicScore(claimId: string, answer: string, focusHints: string[]): PracticeResult {
  const clean = answer.trim();
  const star = detectStar(clean);
  const starCount = [star.s, star.t, star.a, star.r].filter(Boolean).length;

  let score = 24;
  if (clean.length >= 60) score += 12;
  if (clean.length >= 130) score += 10;
  score += starCount * 11;

  const numbers = clean.match(/\d+(?:\.\d+)?(?:%|ms|s|倍|万|亿|QPS|TPS|P99|P95|次|个|天|周)?/gi) ?? [];
  const hasOwnership = /(我独立|我主导|我负责|我设计|我实现|个人承担)/.test(clean);
  const hasTradeoff = /(权衡|取舍|对比|方案|兜底|降级|回滚|复盘)/.test(clean);

  if (numbers.length >= 2) score += 10;
  else if (numbers.length === 1) score += 5;
  if (hasOwnership) score += 6;
  if (hasTradeoff) score += 6;

  score = Math.max(15, Math.min(98, score));
  const level: PracticeLevel = score >= 78 ? 'solid' : score >= 55 ? 'partial' : 'weak';

  const missingPoints: string[] = [];
  if (!star.s) missingPoints.push('缺少情境背景（S）：建议用一句话交代业务规模、旧架构痛点或故障触发条件。');
  if (!star.t) missingPoints.push('缺少明确目标（T）：未说明这次任务要攻克的核心约束或验收红线。');
  if (!star.a) missingPoints.push('缺少个人动作（A）：建议具体点出你亲手做的技术选型、排障步骤或代码改造。');
  if (!star.r) missingPoints.push('缺少量化结果（R）：补齐「基线 → 终值」的对比数据与观测时间窗口。');
  if (!hasOwnership) missingPoints.push('个人归属偏弱：避免只说「我们」，明确指出哪一环由你独立拍板。');
  if (missingPoints.length === 0 && focusHints.length > 0) {
    missingPoints.push('可进一步补充边界细节：' + focusHints.slice(0, 2).join('、') + '。');
  }

  const verifiedFacts: string[] = [];
  if (star.s) verifiedFacts.push('已交代背景/触发场景（S）');
  if (star.t) verifiedFacts.push('已明确任务与约束目标（T）');
  if (star.a) verifiedFacts.push('已说明具体执行动作与手段（A）');
  if (star.r) verifiedFacts.push('包含可核查结果或量化指标（R）');
  if (numbers.length > 0) verifiedFacts.push('提及关键数据：' + numbers.slice(0, 4).join('、'));
  if (hasTradeoff) verifiedFacts.push('体现了方案权衡 / 兜底思维');

  const feedback =
    level === 'solid'
      ? '口述结构完整，STAR 要素齐备且有事实抓手，已达到大厂高压追问的过关水准。'
      : level === 'partial'
        ? '主线清晰但证据密度还不够：面试官很容易顺着缺失的基线口径或个人边界继续深挖。'
        : '回答偏简略或缺少关键证据：建议按「背景 → 目标 → 个人动作 → 量化结果」重新压缩到 60 秒讲实。';

  return {
    claimId,
    score,
    level,
    feedback,
    missingPoints,
    verifiedFacts,
    mode: 'offline-heuristic',
  };
}

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export default function PracticeStudioPage(props: PracticeStudioPageProps) {
  const hasClaims = props.claims.length > 0;
  const [sourceMode, setSourceMode] = useState<'claims' | 'presets'>(() => (hasClaims ? 'claims' : 'presets'));
  const [selectedId, setSelectedId] = useState<string>(() =>
    hasClaims ? (props.claims[0]?.claim.id ?? PRESET_QUESTIONS[0]!.id) : PRESET_QUESTIONS[0]!.id,
  );

  // 三档职级校准 + 压力面试模式
  const [careerLevel, setCareerLevel] = useState<CareerLevel>('ic');
  const [pressureMode, setPressureMode] = useState<boolean>(false);
  const [pressurePrompt, setPressurePrompt] = useState<string | null>(null);
  const [pressureSeed, setPressureSeed] = useState<number>(0);

  const [durationSec, setDurationSec] = useState<number>(60);
  const [remainingSec, setRemainingSec] = useState<number>(60);
  const [running, setRunning] = useState<boolean>(false);

  const [answer, setAnswer] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [latestResult, setLatestResult] = useState<{
    result: PracticeResult;
    rubric: DiscreteRubricResult;
    answerSnapshot: string;
    viaServer: boolean;
  } | null>(null);
  const [focusedDim, setFocusedDim] = useState<DimensionEvaluation['dimension'] | null>(null);
  const [records, setRecords] = useState<PracticeRecord[]>([]);

  const speechCtor = useMemo(() => getSpeechCtor(), []);
  const [listening, setListening] = useState<boolean>(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const profile = LEVEL_CALIBRATION_PROFILES[careerLevel];

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setRemainingSec((prev) => {
        if (prev <= 1) {
          setRunning(false);
          if (pressureMode) {
            setPressureSeed((s) => {
              const next = s + 1;
              setPressurePrompt(pickPressureFollowUp(careerLevel, `${selectedId}-timeout-${next}`));
              return next;
            });
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running, pressureMode, careerLevel, selectedId]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const activeClaim = useMemo(
    () => (sourceMode === 'claims' ? props.claims.find((c) => c.claim.id === selectedId) ?? props.claims[0] ?? null : null),
    [sourceMode, props.claims, selectedId],
  );

  const activePreset = useMemo(
    () =>
      sourceMode === 'presets'
        ? PRESET_QUESTIONS.find((q) => q.id === selectedId) ?? PRESET_QUESTIONS[0]!
        : null,
    [sourceMode, selectedId],
  );

  const star = useMemo(() => detectStar(answer), [answer]);

  const handleTogglePressureMode = () => {
    setPressureMode((prev) => {
      const next = !prev;
      setRunning(false);
      setPressurePrompt(null);
      if (next) {
        setDurationSec(PRESSURE_DURATION_SEC);
        setRemainingSec(PRESSURE_DURATION_SEC);
      } else {
        setDurationSec(60);
        setRemainingSec(60);
      }
      return next;
    });
  };

  const handleSelectDuration = (sec: 60 | 90 | 120) => {
    setRunning(false);
    setPressureMode(false);
    setDurationSec(sec);
    setRemainingSec(sec);
  };

  const handleResetTimer = () => {
    setRunning(false);
    setRemainingSec(durationSec);
  };

  const handleToggleSpeech = () => {
    if (speechCtor === null) return;
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    try {
      const rec = new speechCtor();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (event) => {
        let chunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          if (res !== undefined && res.isFinal) {
            const alt = res[0];
            if (alt !== undefined) chunk += alt.transcript;
          }
        }
        if (chunk.trim().length > 0) {
          setAnswer((prev) => (prev.trim().length > 0 ? prev + ' ' + chunk.trim() : chunk.trim()));
        }
      };
      rec.onerror = () => setListening(false);
      rec.onend = () => setListening(false);
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  };

  const handleSubmit = async () => {
    const clean = answer.trim();
    if (clean.length < 10) {
      setSubmitError('请至少输入 10 个字的口述内容后再提交评分。');
      return;
    }
    setRunning(false);
    setSubmitError(null);
    setSubmitting(true);

    const usedSec = Math.max(1, durationSec - remainingSec);
    try {
      let result: PracticeResult;
      let viaServer = false;
      const questionTitle =
        activeClaim !== null
          ? activeClaim.claim.text
          : activePreset !== null
            ? activePreset.title
            : '口述演练';

      if (activeClaim !== null && props.sessionId !== null) {
        result = await submitPractice(props.sessionId, activeClaim.claim.id, clean);
        viaServer = true;
      } else {
        const id = activeClaim?.claim.id ?? activePreset?.id ?? 'local';
        const hints = activePreset?.focus ?? [];
        result = localHeuristicScore(id, clean, hints);
      }

      const rubric = evaluateDiscreteRubric(clean, questionTitle, careerLevel);

      setLatestResult({ result, rubric, answerSnapshot: clean, viaServer });
      setFocusedDim(null);

      if (pressureMode) {
        const nextSeed = pressureSeed + 1;
        setPressureSeed(nextSeed);
        setPressurePrompt(pickPressureFollowUp(careerLevel, `${selectedId}-submit-${nextSeed}`));
      }

      setRecords((prev) => [
        {
          id: 'rec-' + String(Date.now()),
          sourceLabel: activeClaim !== null ? '会话主张 ' + activeClaim.claim.id : activePreset?.tag ?? '内置题',
          question: questionTitle,
          level: careerLevel,
          pressureMode,
          durationSec,
          usedSec,
          answer: clean,
          result,
          rubric,
          viaServer,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        },
        ...prev,
      ]);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '提交评分时出错，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const progress = durationSec > 0 ? remainingSec / durationSec : 0;
  const dashOffset = circumference * (1 - progress);
  const urgent = remainingSec <= 15 && remainingSec > 0;

  const rubricDims: DimensionEvaluation[] = latestResult
    ? [latestResult.rubric.ownershipD, latestResult.rubric.evidenceE, latestResult.rubric.tradeoffL]
    : [];

  const highlightedSentenceIndices = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!latestResult) return map;
    for (const dim of [latestResult.rubric.ownershipD, latestResult.rubric.evidenceE, latestResult.rubric.tradeoffL]) {
      if (focusedDim !== null && dim.dimension !== focusedDim) continue;
      if (dim.evidenceSpan) {
        const list = map.get(dim.evidenceSpan.sentenceIndex) ?? [];
        list.push(RUBRIC_DIM_TITLES[dim.dimension].code);
        map.set(dim.evidenceSpan.sentenceIndex, list);
      }
    }
    return map;
  }, [latestResult, focusedDim]);

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5" data-tool-page="practice">
      {/* 顶栏：标题 + 三档职级分段切换 + 压力面试模式开关 */}
      <header className="card flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
              <Icon name="play" size={20} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                  口述演练室 · 离散三维 Rubric
                </h1>
                <span className="badge badge-solid">三档职级校准 · 压力面试 · 零费用</span>
              </div>
              <p className="mt-1 text-[13px] text-ink-400">
                {profile.description}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 rounded-[12px] bg-[var(--cx-surface-2)] p-1">
            <button
              type="button"
              disabled={!hasClaims}
              onClick={() => {
                if (!hasClaims) return;
                setSourceMode('claims');
                setSelectedId(props.claims[0]!.claim.id);
                setLatestResult(null);
                setPressurePrompt(null);
              }}
              className={
                'cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ' +
                (sourceMode === 'claims' ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs' : 'text-ink-400')
              }
            >
              当前会话主张 ({props.claims.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceMode('presets');
                setSelectedId(PRESET_QUESTIONS[0]!.id);
                setLatestResult(null);
                setPressurePrompt(null);
              }}
              className={
                'cursor-pointer rounded-[9px] px-3 py-1.5 text-[12.5px] font-medium transition-colors ' +
                (sourceMode === 'presets' ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs' : 'text-ink-400')
              }
            >
              内置 8 道高频大厂题
            </button>
          </div>
        </div>

        {/* 职级校准控制条 + 压力面试模式开关 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cx-hair)] pt-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="radiogroup"
              aria-label="三档职级校准"
              className="inline-flex items-center rounded-[11px] bg-[var(--cx-surface-2)] p-1"
            >
              {CAREER_LEVEL_TABS.map((tab) => {
                const active = careerLevel === tab.level;
                return (
                  <button
                    key={tab.level}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setCareerLevel(tab.level);
                      setPressurePrompt(null);
                    }}
                    className={
                      'cursor-pointer rounded-[8px] px-3 py-1 text-[12.5px] font-medium transition-all ' +
                      (active
                        ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                        : 'text-ink-400 hover:text-ink-100')
                    }
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <span className="font-mono text-[11.5px] text-ink-400 tabular-nums">
              及格线 {profile.passScore} 分 · 权重 D {Math.round(profile.rubricWeights.ownershipD * 100)}% / E{' '}
              {Math.round(profile.rubricWeights.evidenceE * 100)}% / L{' '}
              {Math.round(profile.rubricWeights.tradeoffL * 100)}%
            </span>
          </div>

          {/* 压力面试模式开关 */}
          <button
            type="button"
            role="switch"
            aria-checked={pressureMode}
            onClick={handleTogglePressureMode}
            className={
              'inline-flex cursor-pointer items-center gap-2.5 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ' +
              (pressureMode
                ? 'border-rose-ink/40 bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]'
                : 'border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] text-ink-200 hover:bg-[var(--cx-surface-2)]')
            }
          >
            <span
              className={
                'relative inline-flex h-4 w-7 items-center rounded-full transition-colors ' +
                (pressureMode ? 'bg-rose-ink' : 'bg-[var(--cx-hair-strong)]')
              }
            >
              <span
                className={
                  'inline-block h-3 w-3 rounded-full bg-white transition-transform ' +
                  (pressureMode ? 'translate-x-3.5' : 'translate-x-0.5')
                }
              />
            </span>
            <span>压力面试模式（45s · 隐藏提示 · 高压补刀）</span>
          </button>
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
        {/* 左栏：题目列表 */}
        <aside className="card flex flex-col gap-2.5 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[13.5px] font-semibold text-ink-100">
              {sourceMode === 'claims' ? '本场质询主张' : '高频大厂犀利题'}
            </h2>
            <span className="font-mono text-[11px] text-ink-400 tabular-nums">
              {sourceMode === 'claims' ? props.claims.length : PRESET_QUESTIONS.length} 题
            </span>
          </div>

          <div className="flex max-h-[560px] flex-col gap-2 overflow-y-auto pr-1">
            {sourceMode === 'claims'
              ? props.claims.map((item) => {
                  const selected = activeClaim?.claim.id === item.claim.id;
                  return (
                    <button
                      key={item.claim.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(item.claim.id);
                        setLatestResult(null);
                        setPressurePrompt(null);
                      }}
                      className={
                        'cursor-pointer rounded-[12px] border p-3 text-left transition-all ' +
                        (selected
                          ? 'border-ember-500 bg-[var(--cx-ember-bg)]'
                          : 'border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] hover:bg-[var(--cx-surface-2)]')
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-ember-500">{item.claim.id}</span>
                        <span className="badge badge-muted">{item.claim.category}</span>
                      </div>
                      <p className="mt-1.5 line-clamp-3 text-[12.5px] leading-relaxed text-ink-100">
                        {item.claim.text}
                      </p>
                    </button>
                  );
                })
              : PRESET_QUESTIONS.map((q) => {
                  const selected = activePreset?.id === q.id;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(q.id);
                        setLatestResult(null);
                        setPressurePrompt(null);
                      }}
                      className={
                        'cursor-pointer rounded-[12px] border p-3 text-left transition-all ' +
                        (selected
                          ? 'border-ember-500 bg-[var(--cx-ember-bg)]'
                          : 'border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] hover:bg-[var(--cx-surface-2)]')
                      }
                    >
                      <span className="badge badge-ember">{q.tag}</span>
                      <p className="mt-1.5 text-[12.5px] font-medium leading-snug text-ink-100">{q.title}</p>
                    </button>
                  );
                })}
          </div>
        </aside>

        {/* 右栏：倒计时 + 答题 + 高压补刀 + 离散三维 Rubric 评分卡 + 历史记录 */}
        <section className="flex flex-col gap-4">
          <div className="card flex flex-col gap-4 p-5">
            {/* 当前题目 + SVG 圆形倒计时器 */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--cx-hair)] pb-4">
              <div className="min-w-[220px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="badge badge-sky">
                    {activeClaim !== null
                      ? '会话主张 · ' + activeClaim.claim.id
                      : '高频题 · ' + (activePreset?.tag ?? '')}
                  </span>
                  <span className="badge badge-muted">{profile.label}</span>
                  {pressureMode ? (
                    <span className="badge badge-danger">压力模式 · 45s 隐藏提示</span>
                  ) : null}
                </div>
                <h2 className="mt-2 text-[16px] font-semibold leading-snug text-ink-100">
                  {activeClaim !== null ? activeClaim.claim.text : activePreset?.title}
                </h2>
                {pressureMode ? (
                  <p className="mt-1.5 text-[12px] text-[var(--cx-err-fg)]">
                    压力面试模式已隐藏答题提示词与聚焦要点，请在 45 秒内直接脱稿作答。
                  </p>
                ) : (
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-400">
                    {activeClaim !== null
                      ? activeClaim.probes[0]?.probe.question ?? '请用 STAR 结构在规定时间内讲清背景、个人贡献与可核查数据。'
                      : activePreset?.prompt}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-4">
                <div className="relative flex h-[104px] w-[104px] shrink-0 items-center justify-center">
                  <svg width="104" height="104" viewBox="0 0 104 104" className="-rotate-90">
                    <circle
                      cx="52"
                      cy="52"
                      r={radius}
                      fill="none"
                      stroke="var(--cx-hair-strong)"
                      strokeWidth="7"
                    />
                    <circle
                      cx="52"
                      cy="52"
                      r={radius}
                      fill="none"
                      stroke={urgent || pressureMode ? 'var(--color-rose-ink)' : 'var(--color-ember-500)'}
                      strokeWidth="7"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={dashOffset}
                      className="transition-all duration-300"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span
                      className={
                        'font-mono text-[22px] font-bold leading-none tabular-nums ' +
                        (urgent ? 'text-rose-ink' : 'text-ink-100')
                      }
                    >
                      {remainingSec}s
                    </span>
                    <span className="mt-1 text-[10px] text-ink-400">{running ? '计时中' : '就绪'}</span>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex gap-1">
                    {pressureMode ? (
                      <span className="rounded-[8px] border border-rose-ink bg-[var(--cx-err-bg)] px-2.5 py-1 font-mono text-[11.5px] font-semibold text-[var(--cx-err-fg)]">
                        45s 压力限时
                      </span>
                    ) : (
                      DURATIONS.map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => handleSelectDuration(sec)}
                          className={
                            'cursor-pointer rounded-[8px] border px-2 py-1 font-mono text-[11.5px] ' +
                            (durationSec === sec
                              ? 'border-ember-500 bg-[var(--cx-ember-bg)] font-semibold text-ember-500'
                              : 'border-[var(--cx-hair)] text-ink-400 hover:text-ink-100')
                          }
                        >
                          {sec}s
                        </button>
                      ))
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      className="btn btn-primary py-1 text-[12px]"
                      onClick={() => {
                        if (remainingSec === 0) setRemainingSec(durationSec);
                        setRunning((prev) => !prev);
                      }}
                    >
                      {running ? '暂停' : '开始计时'}
                    </button>
                    <button type="button" className="btn btn-quiet py-1 text-[12px]" onClick={handleResetTimer}>
                      重置
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* 压力面试模式：超时或提交后弹出的高压补刀追问 */}
            {pressurePrompt !== null ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-[14px] border border-rose-ink/35 bg-[var(--cx-err-bg)] p-4 text-[13px] text-[var(--cx-err-fg)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <Icon name="zap" size={14} />
                    面试官高压补刀追问（{profile.shortLabel}）
                  </span>
                  <button
                    type="button"
                    className="btn btn-quiet bg-[var(--cx-surface)] py-0.5 text-[11.5px]"
                    onClick={() => {
                      const nextSeed = pressureSeed + 1;
                      setPressureSeed(nextSeed);
                      setPressurePrompt(pickPressureFollowUp(careerLevel, `${selectedId}-next-${nextSeed}`));
                    }}
                  >
                    换一条补刀追问
                  </button>
                </div>
                <p className="font-medium leading-relaxed text-ink-100">{pressurePrompt}</p>
              </div>
            ) : null}

            {/* STAR 四要素实时检测徽章（压力模式下隐藏提示） */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {pressureMode ? (
                <span className="text-[12px] text-ink-400">
                  压力模式：已关闭实时 STAR 提示灯，提交后统一输出三维离散 Rubric 诊断。
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-medium text-ink-400">STAR 实时检测：</span>
                  {(
                    [
                      ['S', '情境背景', star.s],
                      ['T', '任务目标', star.t],
                      ['A', '个人行动', star.a],
                      ['R', '量化结果', star.r],
                    ] as const
                  ).map(([letter, label, hit]) => (
                    <span
                      key={letter}
                      className={
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors ' +
                        (hit
                          ? 'bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                          : 'bg-[var(--cx-surface-2)] text-ink-400')
                      }
                    >
                      <span className="font-mono font-bold">{letter}</span>
                      <span>{label}</span>
                    </span>
                  ))}
                </div>
              )}

              {speechCtor !== null ? (
                <button
                  type="button"
                  onClick={handleToggleSpeech}
                  className={
                    'btn py-1 text-[12px] ' +
                    (listening ? 'border-rose-ink bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]' : 'btn-quiet')
                  }
                >
                  <Icon name={listening ? 'alert' : 'chat'} size={13} />
                  {listening ? '停止语音转写' : '语音转写'}
                </button>
              ) : null}
            </div>

            <textarea
              className="field min-h-[145px] resize-y text-[13.5px] leading-relaxed"
              placeholder={
                pressureMode
                  ? '计时开始后直接口述或输入你的核心事实与数据…'
                  : '在此输入或口述你的回答… 提示：交代个人分工边界（D）、前后对比基线与口径（E）、备选方案取舍与代价（L）。'
              }
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />

            {submitError !== null ? (
              <p className="rounded-[10px] bg-[var(--cx-err-bg)] px-3 py-2 text-[12.5px] text-[var(--cx-err-fg)]">
                {submitError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[12px] text-ink-400 tabular-nums">
                已写 {answer.trim().length} 字 ·{' '}
                {activeClaim !== null && props.sessionId !== null ? '服务端 + 离散三维 Rubric' : '离散三维 Rubric 实时评分'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    setAnswer('');
                    setSubmitError(null);
                  }}
                >
                  清空重答
                </button>
                <button
                  type="button"
                  disabled={submitting || answer.trim().length === 0}
                  className="btn btn-primary"
                  onClick={() => void handleSubmit()}
                >
                  <Icon name="check" size={14} />
                  {submitting ? '评分中…' : '提交评分'}
                </button>
              </div>
            </div>
          </div>

          {/* 升级后的离散三维 Rubric 评分结果卡 */}
          {latestResult !== null ? (
            <div className="card flex flex-col gap-4 p-5" data-shot="discrete-rubric-card">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--cx-hair)] pb-3.5">
                <div className="flex items-center gap-3.5">
                  <span className="font-mono text-[34px] font-bold leading-none text-ink-100 tabular-nums">
                    {latestResult.rubric.weightedScore}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={
                          'badge ' + (latestResult.rubric.passed ? 'badge-solid' : 'badge-danger')
                        }
                      >
                        {latestResult.rubric.passed
                          ? `${profile.shortLabel} 达标（≥${profile.passScore}）`
                          : `${profile.shortLabel} 未达标（需 ≥${profile.passScore}）`}
                      </span>
                      <span className="badge badge-muted">
                        {latestResult.viaServer ? '服务端 + 离散 Rubric' : '离线离散 Rubric'}
                      </span>
                    </div>
                    <p className="mt-1 text-[13px] text-ink-200">{latestResult.rubric.summary}</p>
                  </div>
                </div>
              </div>

              {/* 三维离散 Rubric 卡片（D / E / L），显式区分 未提及 (null) 与 缺证据 (unknown) */}
              <div className="grid gap-3 md:grid-cols-3">
                {rubricDims.map((dim) => {
                  const title = RUBRIC_DIM_TITLES[dim.dimension];
                  const st = rubricStatusMeta(dim.status);
                  const isFocused = focusedDim === dim.dimension;
                  return (
                    <article
                      key={dim.dimension}
                      onClick={() => setFocusedDim(isFocused ? null : dim.dimension)}
                      className={
                        'flex cursor-pointer flex-col justify-between gap-2.5 rounded-[14px] border p-3.5 text-[12px] transition-all ' +
                        (isFocused
                          ? 'border-ember-500 bg-[var(--cx-ember-bg)]/45'
                          : 'border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] hover:border-ember-500/40')
                      }
                    >
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold text-ink-100">
                            <span className="mr-1 font-mono text-ember-500">{title.code}</span>
                            {title.name}
                          </span>
                          <span className={'badge ' + st.badgeClass}>{st.label}</span>
                        </div>
                        <p className="leading-relaxed text-ink-200">{dim.reason}</p>
                        {dim.evidenceSpan ? (
                          <blockquote className="rounded-[8px] border-l-2 border-ember-500 bg-[var(--cx-surface)] px-2.5 py-1.5 text-[11.5px] text-ink-200">
                            锚定原句：「{dim.evidenceSpan.quote}」
                          </blockquote>
                        ) : (
                          <p className="rounded-[8px] bg-[var(--cx-surface-2)] px-2.5 py-1.5 text-[11.5px] text-ink-400">
                            {dim.status === null
                              ? '状态：未提及 (null) — 回答中未出现该维度语句'
                              : '状态：缺证据 (unknown) — 缺少可核查锚定语句'}
                          </p>
                        )}
                      </div>
                      <div className="rounded-[9px] bg-[var(--cx-warn-bg)]/75 p-2.5 text-[11.5px] leading-relaxed text-[var(--cx-warn-fg)]">
                        <strong className="font-semibold">补证据建议：</strong>
                        {dim.suggestion}
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* 口述原句高亮锚定视图 */}
              {latestResult.rubric.sentences.length > 0 ? (
                <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-400">
                    <span className="font-semibold text-ink-100">口述原句锚定高亮</span>
                    <span>点击上方 D / E / L 卡片可单独高亮对应证据句</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[12.5px] leading-relaxed">
                    {latestResult.rubric.sentences.map((sent) => {
                      const tags = highlightedSentenceIndices.get(sent.index) ?? [];
                      const anchored = tags.length > 0;
                      return (
                        <span
                          key={sent.index}
                          className={
                            'rounded-[7px] px-2 py-0.5 transition-colors ' +
                            (anchored
                              ? 'bg-[var(--cx-ember-bg)] text-ink-100 ring-1 ring-ember-500/40'
                              : 'text-ink-300')
                          }
                        >
                          {anchored ? (
                            <span className="mr-1 font-mono text-[10.5px] font-bold text-ember-500">
                              [{tags.join('/')}]
                            </span>
                          ) : null}
                          {sent.text}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 本次演练记录 */}
          {records.length > 0 ? (
            <div className="card flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-[13.5px] font-semibold text-ink-100">本次演练记录</h3>
                <span className="font-mono text-[11.5px] text-ink-400 tabular-nums">共 {records.length} 轮</span>
              </div>
              <div className="flex flex-col gap-2">
                {records.map((rec) => (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] px-3.5 py-2.5 text-[12.5px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="badge badge-muted">{rec.sourceLabel}</span>
                        <span className="badge badge-sky">{LEVEL_CALIBRATION_PROFILES[rec.level].shortLabel}</span>
                        {rec.pressureMode ? <span className="badge badge-danger">压力</span> : null}
                        <span className="truncate font-medium text-ink-100">{rec.question}</span>
                      </div>
                      <p className="mt-1 truncate text-[11.5px] text-ink-400">{rec.answer}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5 font-mono text-[12px] tabular-nums">
                      <span className="text-ink-400">
                        用时 {rec.usedSec}s/{rec.durationSec}s
                      </span>
                      <span className="font-bold text-ink-100">{rec.rubric.weightedScore} 分</span>
                      <span className="text-ink-500">{rec.timestamp}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
