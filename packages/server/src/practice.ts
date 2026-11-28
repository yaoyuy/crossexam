/**
 * 零费用真人单题口述演练评分器（纯确定性启发式分析，不调用任何 LLM API）。
 *
 * 评估四个面试官最关注的信号：
 *   1. 量化指标：是否给出具体数字、单位或前后对比；
 *   2. 具体动作：是否说明实际做了什么方法、排查或工程落地步骤；
 *   3. 归属边界：是否厘清个人负责范围与团队协作边界；
 *   4. 追问回应：是否正面覆盖本主张与面试官追问的核心关键词。
 *
 * 同时从用户口述中抽取可验证的新增事实（verifiedFacts），方便用户直接沉淀为补充说明。
 */

import type { ClaimRow, ProbeRow } from './store/index.ts';

export type PracticeLevel = 'solid' | 'partial' | 'weak';

export interface PracticeResult {
  claimId: string;
  score: number;
  level: PracticeLevel;
  feedback: string;
  missingPoints: string[];
  verifiedFacts: string[];
  mode: 'offline-heuristic';
}

const METRIC_PATTERN =
  /\d+(?:\.\d+)?\s*(?:%|倍|ms|毫秒|s|秒|分钟|小时|天|周|月|年|万|千|亿|qps|tps|rps|gb|mb|kb|并发|人|条|次|台|个|核|分|元|w|k|m|x)/gi;
const COMPARISON_PATTERN =
  /(?:从|由)\s*\d+(?:\.\d+)?\s*[a-zA-Z%万千亿秒天月毫秒]*\s*(?:降到|降至|降低到|提升到|提高到|优化到|压缩到|缩短到|增长到|涨到|变为|变成|→|->|到)\s*\d+(?:\.\d+)?/i;
const ACTION_PATTERN =
  /(?:通过|采用|使用|基于|利用|重构|优化|排查|定位|压测|监控|拆分|缓存|索引|限流|降级|异步|批处理|灰度|回滚|对比|实验|采样|日志|埋点|脚本|分析|设计|落地|实施|搭建|引入|改造|测量|基准|复盘|验证|冷启动|热启动|分片|分库|队列|指标)/g;
const OWNERSHIP_PATTERN =
  /(?:我负责|我主导|我独立|我本人|由我|我设计|我实现|我编写|我排查|我推动|我完成|我主要|核心.*由我|团队共|小组|配合|协作|分工|边界|个人负责|后端由我|前端由我)/g;
const VERIFIABLE_SIGNAL_PATTERN =
  /(?:\d+(?:\.\d+)?\s*(?:%|倍|ms|毫秒|s|秒|分钟|小时|天|周|月|年|万|千|亿|qps|tps|rps|gb|mb|kb|人|条|次|台|个)|chrome|lighthouse|jmeter|wrk|redis|mysql|kafka|docker|k8s|sql|压测|冷启动|灰度|基准|监控|日志|采样|对比|独立负责|主导|排查|定位|拆分|缓存|索引|限流)/i;

const STOP_WORDS = new Set([
  '什么', '怎么', '如何', '为什么', '是否', '能否', '可以', '这个', '那个', '这些', '那些',
  '简历', '项目', '工作', '经历', '时候', '问题', '方式', '情况', '具体', '一下', '里面',
  '主要', '相关', '以及', '或者', '但是', '因为', '所以', '如果', '已经', '通过', '进行',
  '我们', '你们', '他们', '自己', '这里', '那里', '没有', '不是', '就是', '还是', '当时',
  '怎么测', '测出来', '说清楚', '举例', '说明',
]);

function extractKeywords(claim: ClaimRow, probes: readonly ProbeRow[]): string[] {
  const corpus = [
    claim.text,
    claim.anchor.quote,
    ...probes.map((probe) => probe.question),
    ...probes.map((probe) => probe.rationale),
  ].join(' ');

  const found = new Set<string>();

  // 英文/数字技术词（如 QPS、Redis、2.4s、Chrome）
  const latinMatches = corpus.match(/[A-Za-z][A-Za-z0-9._+-]{1,20}|\d+(?:\.\d+)?(?:ms|s|%|万|千|亿|倍|qps|tps)/gi) ?? [];
  for (const token of latinMatches) {
    const clean = token.trim();
    if (clean.length >= 2) found.add(clean);
  }

  // 中文实词片段（按标点和常见虚词切分，取 2~6 字核心词）
  const zhSegments = corpus
    .split(/[\s，。！？；：、“”‘’（）()【】\[\]《》<>—\-/,.:;!?的了是在和与及把将被对给从到用让向往很更最也都很]+/)
    .map((part) => part.trim())
    .filter((part) => /[\u4e00-\u9fa5]/.test(part));

  for (const seg of zhSegments) {
    if (seg.length >= 2 && seg.length <= 6 && !STOP_WORDS.has(seg)) {
      found.add(seg);
    } else if (seg.length > 6) {
      const head = seg.slice(0, 4);
      const tail = seg.slice(-4);
      if (!STOP_WORDS.has(head)) found.add(head);
      if (!STOP_WORDS.has(tail)) found.add(tail);
    }
  }

  return [...found].slice(0, 16);
}

function extractVerifiedFacts(answer: string, claimQuote: string): string[] {
  const clauses = answer
    .split(/[。！？；\n!?]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8);

  const normalizedQuote = claimQuote.trim().toLowerCase();
  const facts: string[] = [];
  const seen = new Set<string>();

  for (const clause of clauses) {
    if (!VERIFIABLE_SIGNAL_PATTERN.test(clause)) continue;
    const key = clause.toLowerCase();
    if (seen.has(key)) continue;
    if (normalizedQuote !== '' && key === normalizedQuote) continue;
    seen.add(key);
    facts.push(clause.length > 120 ? clause.slice(0, 120) + '…' : clause);
    if (facts.length >= 5) break;
  }

  return facts;
}

export function evaluatePracticeAnswer(
  claim: ClaimRow,
  probes: readonly ProbeRow[],
  rawAnswer: string,
): PracticeResult {
  const answer = rawAnswer.trim();
  const lowerAnswer = answer.toLowerCase();
  const missingPoints: string[] = [];
  const strengths: string[] = [];

  // 1. 量化指标（最高 28 分）
  const metrics = answer.match(METRIC_PATTERN) ?? [];
  const hasComparison = COMPARISON_PATTERN.test(answer);
  let metricScore = 0;
  if (metrics.length >= 2 || hasComparison) {
    metricScore = 28;
    strengths.push('给出了可核验的量化指标与对比数据');
  } else if (metrics.length === 1) {
    metricScore = 18;
    strengths.push('包含了基础量化数据');
    missingPoints.push('建议补充优化前后的基线对比或样本规模，让量化结果更有说服力');
  } else {
    missingPoints.push('缺少可验证的量化指标（如前后对比数据、并发规模、耗时或提升幅度）');
  }

  // 2. 具体动作与实现细节（最高 28 分）
  const actions = new Set((answer.match(ACTION_PATTERN) ?? []).map((item) => item));
  let actionScore = 0;
  if (actions.size >= 3 && answer.length >= 40) {
    actionScore = 28;
    strengths.push('清晰拆解了具体执行动作与验证方法');
  } else if (actions.size >= 1 && answer.length >= 20) {
    actionScore = 18;
    strengths.push('说明了部分执行动作');
    missingPoints.push('可以进一步补充具体的技术方案、排查工具或线上验证步骤');
  } else {
    missingPoints.push('缺少具体的执行动作、技术细节或验证步骤，回答偏泛');
  }

  // 3. 归属边界（最高 22 分）
  const ownershipHits = answer.match(OWNERSHIP_PATTERN) ?? [];
  let ownershipScore = 0;
  if (ownershipHits.length >= 2) {
    ownershipScore = 22;
    strengths.push('明确界定了个人职责与协作边界');
  } else if (ownershipHits.length === 1) {
    ownershipScore = 15;
    strengths.push('提到了个人参与角色');
  } else {
    missingPoints.push('未明确个人归属边界（建议说明团队分工中你独立负责的模块与核心决策）');
  }

  // 4. 回应本主张与追问关键词（最高 22 分）
  const keywords = extractKeywords(claim, probes);
  const matchedKeywords = keywords.filter((kw) => lowerAnswer.includes(kw.toLowerCase()));
  let keywordScore = 0;
  if (keywords.length === 0) {
    keywordScore = answer.length >= 30 ? 16 : 8;
  } else {
    const ratio = matchedKeywords.length / Math.min(keywords.length, 6);
    if (matchedKeywords.length >= 3 || ratio >= 0.5) {
      keywordScore = 22;
      strengths.push('紧扣了本条主张与面试官追问的关键点');
    } else if (matchedKeywords.length >= 1) {
      keywordScore = 13;
      missingPoints.push('仅部分覆盖追问焦点，建议直接回应面试官关于测量方法、边界条件或业务背景的追问');
    } else {
      missingPoints.push('未直接回应本条主张及追问的核心关键词，容易被判定为答非所问');
    }
  }

  const score = Math.min(100, Math.max(0, metricScore + actionScore + ownershipScore + keywordScore));
  const level: PracticeLevel = score >= 80 ? 'solid' : score >= 55 ? 'partial' : 'weak';
  const verifiedFacts = extractVerifiedFacts(answer, claim.anchor.quote);

  const levelSummary =
    level === 'solid'
      ? '整体作答扎实，具备面试现场直接过关的证据密度。'
      : level === 'partial'
        ? '回答已具备基本框架，但仍有容易被面试官继续深挖的薄弱点。'
        : '当前口述偏概括，面对高压追问时容易失分，建议按下方缺失点逐项补齐。';

  const strengthText = strengths.length > 0 ? '亮点：' + strengths.join('；') + '。' : '';
  const factText =
    verifiedFacts.length > 0
      ? '已从你的口述中提取 ' + String(verifiedFacts.length) + ' 条可验证事实，可直接作为补充说明沉淀到简历。'
      : '暂未提取到明确的可验证新增事实，建议补上具体工具、时间或数据口径。';

  const feedback = [levelSummary, strengthText, factText].filter((part) => part !== '').join(' ');

  return {
    claimId: claim.id,
    score,
    level,
    feedback,
    missingPoints,
    verifiedFacts,
    mode: 'offline-heuristic',
  };
}
