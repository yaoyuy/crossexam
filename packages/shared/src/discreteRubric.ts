/**
 * 离散三维 Rubric 确定性评估引擎（P0 确定性规则引擎 #2）。
 *
 * 严格区分五种离散状态：
 * - strong : 结论明确且有可审计口径/动作/取舍闭环
 * - partial: 有局部有效信息，但仍缺关键边界或对照口径
 * - weak   : 仅有模糊、集体归属或过程性流水账
 * - unknown: 抛出了宏大结论或归属声称，但缺少证据、口径或具体动作支撑
 * - null   : 回答中完全未提及该维度
 */

import { getCalibrationProfile } from './calibration.ts';
import type { CareerLevel, RubricStatus } from './catalog/schema.ts';

export interface SentenceSpan {
  index: number;
  text: string;
  start: number;
  end: number;
}

export interface EvidenceSpan {
  sentenceIndex: number;
  quote: string;
  start: number;
  end: number;
}

export type RubricDimensionKey = 'ownershipD' | 'evidenceE' | 'tradeoffL';

export interface DimensionEvaluation {
  dimension: RubricDimensionKey;
  status: RubricStatus;
  evidenceSpan: EvidenceSpan | null;
  reason: string;
  suggestion: string;
}

export interface DiscreteRubricResult {
  level: CareerLevel;
  sentences: SentenceSpan[];
  ownershipD: DimensionEvaluation;
  evidenceE: DimensionEvaluation;
  tradeoffL: DimensionEvaluation;
  weightedScore: number;
  passed: boolean;
  summary: string;
}

const STATUS_SCORE_MAP: Record<Exclude<RubricStatus, null>, number> = {
  strong: 100,
  partial: 65,
  weak: 30,
  unknown: 20,
};

function isDecimalOrVersionDot(text: string, dotIdx: number): boolean {
  const prev = text[dotIdx - 1];
  const next = text[dotIdx + 1];
  if (prev !== undefined && next !== undefined && /\d/.test(prev) && /\d/.test(next)) {
    return true;
  }
  return false;
}

/**
 * 按中文标点（。！？；）及换行、英文句末标点切句，保留原文精确 [start, end) 偏移。
 * 自动跳过小数点与版本号中的点号（如 1.2、0.5s、v2.0）。
 */
export function splitSentences(text: string): SentenceSpan[] {
  if (!text) return [];
  const spans: SentenceSpan[] = [];
  let segStart = 0;

  const pushSegment = (rawStart: number, rawEnd: number) => {
    const raw = text.slice(rawStart, rawEnd);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const leading = raw.length - raw.trimStart().length;
    const start = rawStart + leading;
    const end = start + trimmed.length;
    spans.push({ index: spans.length, text: trimmed, start, end });
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const isCnBreak = ch === '。' || ch === '！' || ch === '？' || ch === '；';
    const isLineBreak = ch === '\n' || ch === '\r';
    const isEnBreak =
      ch === '!' ||
      ch === '?' ||
      ch === ';' ||
      (ch === '.' && !isDecimalOrVersionDot(text, i));

    if (isCnBreak || isEnBreak) {
      // 将连续紧邻的句末标点归入当前句
      let endIdx = i + 1;
      while (
        endIdx < text.length &&
        (text[endIdx] === '。' ||
          text[endIdx] === '！' ||
          text[endIdx] === '？' ||
          text[endIdx] === '!' ||
          text[endIdx] === '?')
      ) {
        endIdx++;
      }
      pushSegment(segStart, endIdx);
      segStart = endIdx;
      i = endIdx - 1;
    } else if (isLineBreak) {
      pushSegment(segStart, i);
      segStart = i + 1;
    }
  }

  if (segStart < text.length) {
    pushSegment(segStart, text.length);
  }

  return spans;
}

function toEvidenceSpan(sentence: SentenceSpan | null): EvidenceSpan | null {
  if (!sentence) return null;
  return {
    sentenceIndex: sentence.index,
    quote: sentence.text,
    start: sentence.start,
    end: sentence.end,
  };
}

function claimAnchor(claimText?: string): string {
  if (!claimText) return '';
  const cleaned = claimText.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned.length > 26 ? `「${cleaned.slice(0, 26)}…」` : `「${cleaned}」`;
}

// ---------- Ownership (D) 规则 ----------
const SELF_STRONG_CUE = /(?:我|本人)(?:独立|从0到1|从零|全权|亲自)?(?:设计|搭建|实现|编写|开发|构建|优化|改造|重构|定位|排查|落地|拍板|制定|撰写|推导|建模|谈判|交付)/;
const SELF_BOUNDARY_CUE = /(?:另外|其余|其他同事|前端|后端|测试|运营|产品|团队其他成员).{0,10}(?:负责|承担|配合)|(?:个人|我)负责.{2,18}(?:模块|链路|接口|算法|页面|部分|核心)/;
const SELF_VAGUE_CLAIM = /(?:我|本人)?(?:主导|负责|牵头|推进|统筹)(?:了)?(?:整个|整体|该|这个|核心)?(?:项目|系统|业务|工作|方案|上线)/;
const SELF_ACTION_DETAIL = /(?:设计|编写|实现|搭建|重构|排查|优化|拆分|压测|对接|制定|落地|上线|改造|开发|调优|梳理|评审)/;
const SELF_PARTIAL_CUE = /(?:我|本人)(?:参与|主要负责|负责|完成|写了|做了|处理了)/;
const TEAM_ONLY_CUE = /(?:我们|团队|小组|组内|大家|公司|部门|项目组|协助|配合|协同|一起|共同|辅助)/;

function evaluateOwnership(
  sentences: SentenceSpan[],
  claimRef: string,
  level: CareerLevel,
): DimensionEvaluation {
  let strongSent: SentenceSpan | null = null;
  let partialSent: SentenceSpan | null = null;
  let unknownSent: SentenceSpan | null = null;
  let weakSent: SentenceSpan | null = null;

  for (const s of sentences) {
    const t = s.text;
    const hasSelfStrong = SELF_STRONG_CUE.test(t);
    const hasBoundary = SELF_BOUNDARY_CUE.test(t);
    const hasSelfVague = SELF_VAGUE_CLAIM.test(t);
    const hasActionDetail = SELF_ACTION_DETAIL.test(t);
    const hasSelfPartial = SELF_PARTIAL_CUE.test(t);
    const hasTeam = TEAM_ONLY_CUE.test(t);

    if ((hasSelfStrong && (hasBoundary || /独立|从0到1|从零|亲自|全权/.test(t))) || (hasSelfStrong && !hasTeam)) {
      if (!strongSent) strongSent = s;
    } else if (hasSelfStrong || (hasSelfPartial && hasActionDetail && !/(?:协助|配合|辅助)/.test(t))) {
      if (!partialSent) partialSent = s;
    } else if (hasSelfVague && !hasActionDetail) {
      if (!unknownSent) unknownSent = s;
    } else if (hasSelfPartial) {
      if (!partialSent) partialSent = s;
    } else if (hasTeam) {
      if (!weakSent) weakSent = s;
    }
  }

  const levelHint =
    level === 'senior'
      ? '资深/管理档还需明确你拍板了哪项关键决策以及团队分工边界。'
      : level === 'campus'
        ? '校招档建议精确到你独立编写的模块、文件或实验步骤。'
        : '建议补充你独立端到端交付的模块边界，并与协作方职责切分清楚。';

  if (strongSent) {
    return {
      dimension: 'ownershipD',
      status: 'strong',
      evidenceSpan: toEvidenceSpan(strongSent),
      reason: '明确界定了个人主导或独立完成的具体动作与职责边界。',
      suggestion: '归属清晰，可继续保持“我做了什么 + 协作方做了什么”的切分方式。',
    };
  }
  if (partialSent) {
    return {
      dimension: 'ownershipD',
      status: 'partial',
      evidenceSpan: toEvidenceSpan(partialSent),
      reason: '提到了个人参与或局部动作，但未彻底划清个人与团队的职责边界。',
      suggestion: `针对${claimRef || '该经历'}，请将“我参与/负责了……”改写为“我独立设计并实现了 X 模块，同事负责 Y 环节”。${levelHint}`,
    };
  }
  if (unknownSent) {
    return {
      dimension: 'ownershipD',
      status: 'unknown',
      evidenceSpan: toEvidenceSpan(unknownSent),
      reason: '声称主导或负责了整体项目，但缺少具体个人动作与分工细节，归属真实性无法核实。',
      suggestion: `避免只说“我主导/负责了整个项目”，请补出具体交付物与关键动作（如架构拆分、核心代码或方案拍板）。${levelHint}`,
    };
  }
  if (weakSent) {
    return {
      dimension: 'ownershipD',
      status: 'weak',
      evidenceSpan: toEvidenceSpan(weakSent),
      reason: '全程以“我们/团队/协助”等集体或从属表述为主，无法识别个人不可替代的贡献。',
      suggestion: `请把${claimRef || '回答'}中的“我们/协助”替换为第一人称具体动作，说清哪一块由你个人兜底交付。${levelHint}`,
    };
  }
  return {
    dimension: 'ownershipD',
    status: null,
    evidenceSpan: null,
    reason: '回答中完全未提及个人角色、分工或归属主语。',
    suggestion: `请先明确你在${claimRef || '该事项'}中的具体角色：哪些环节是你独立完成，哪些由他人协作。${levelHint}`,
  };
}

// ---------- Evidence (E) 规则 ----------
const QUANT_METRIC_RE = /(?:\d+(?:\.\d+)?\s*(?:%|‰|倍|x|X|ms|毫秒|s|秒|min|分钟|h|小时|万|亿|千|k|K|M|元|万元|人|单|条|次|个百分点|QPS|TPS|PV|UV|DAU|MAU|GMV|ROI|转化率|留存率|成功率|准确率|召回率|良率))|(?:P(?:50|90|95|99)\s*[:：]?\s*\d+)/i;
const BASELINE_OR_METHOD_RE = /(?:从\s*\d+(?:\.\d+)?[^\s，。；]*\s*(?:降到|降至|降为|提升到|提升至|提高到|升至|增长到|缩短到|缩短至|压缩到|优化到|到|->|→)\s*\d+)|(?:同比|环比|对比|对照组|A\/B|AB实验|上线前|上线后|基线|压测|埋点|统计口径|观测|连续\s*\d+\s*(?:天|周|月)|样本(?:量)?\s*\d+|全量|灰度)/i;
const VAGUE_RESULT_CLAIM_RE = /(?:显著|大幅|明显|极大|有效|成功|全面|显著地|大幅度|极大地)(?:提升|提高|降低|下降|优化|改善|增长|缩短|节省|加快)|(?:效果很好|反响热烈|获得好评|深受喜爱|表现优异|大幅改善|性能飞跃|效率翻倍)/;
const WEAK_PROCESS_OUTCOME_RE = /(?:按时上线|顺利上线|如期交付|完成了需求|跑通了流程|功能可用|正常交付|上线运行|完成了开发|通过了验收|解决了问题)/;

function evaluateEvidence(
  sentences: SentenceSpan[],
  claimRef: string,
  level: CareerLevel,
): DimensionEvaluation {
  let strongSent: SentenceSpan | null = null;
  let partialSent: SentenceSpan | null = null;
  let unknownSent: SentenceSpan | null = null;
  let weakSent: SentenceSpan | null = null;

  const fullText = sentences.map((s) => s.text).join(' ');
  const globalHasBaseline = BASELINE_OR_METHOD_RE.test(fullText);

  for (const s of sentences) {
    const t = s.text;
    const hasQuant = QUANT_METRIC_RE.test(t);
    const hasBaseline = BASELINE_OR_METHOD_RE.test(t);
    const hasVagueClaim = VAGUE_RESULT_CLAIM_RE.test(t);
    const hasWeakOutcome = WEAK_PROCESS_OUTCOME_RE.test(t);

    if (hasQuant && hasBaseline) {
      if (!strongSent) strongSent = s;
    } else if (hasQuant && globalHasBaseline) {
      if (!strongSent) strongSent = s;
    } else if (hasQuant) {
      if (!partialSent) partialSent = s;
    } else if (hasVagueClaim) {
      if (!unknownSent) unknownSent = s;
    } else if (hasWeakOutcome) {
      if (!weakSent) weakSent = s;
    }
  }

  const levelHint =
    level === 'senior'
      ? '资深档需补齐业务 ROI、净收益口径及排除大盘自然增长的归因方式。'
      : '建议采用“基线值 → 优化后值（统计周期/验证口径）”格式补齐证据。';

  if (strongSent) {
    return {
      dimension: 'evidenceE',
      status: 'strong',
      evidenceSpan: toEvidenceSpan(strongSent),
      reason: '提供了量化指标，并具备基线对比或统计验证口径。',
      suggestion: '量化闭环完整，面试时可顺带说明指标采集方式以应对深挖。',
    };
  }
  if (partialSent) {
    return {
      dimension: 'evidenceE',
      status: 'partial',
      evidenceSpan: toEvidenceSpan(partialSent),
      reason: '给出了具体数字，但缺少优化前基线、对照组或统计时间窗口口径。',
      suggestion: `请在${claimRef || '该数据'}旁补充“优化前基线是多少、观测了多长时间、如何验证归因”。${levelHint}`,
    };
  }
  if (unknownSent) {
    return {
      dimension: 'evidenceE',
      status: 'unknown',
      evidenceSpan: toEvidenceSpan(unknownSent),
      reason: '给出了“显著提升/大幅优化”等正向结论，但完全缺少量化数值与统计口径支撑。',
      suggestion: `请将模糊结论（如“${unknownSent.text.slice(0, 18)}”）替换为真实前后对比数字与验证方法。${levelHint}`,
    };
  }
  if (weakSent) {
    return {
      dimension: 'evidenceE',
      status: 'weak',
      evidenceSpan: toEvidenceSpan(weakSent),
      reason: '仅交代了“按时上线/完成需求”等过程性交付，缺少业务或技术层面的可验证结果。',
      suggestion: `请补充上线后的实际观测指标（如耗时、错误率、转化率或人工节省时长），避免停留在“做完了”。${levelHint}`,
    };
  }
  return {
    dimension: 'evidenceE',
    status: null,
    evidenceSpan: null,
    reason: '回答中完全未提及任何结果指标、产出或验证证据。',
    suggestion: `请为${claimRef || '该经历'}补充至少一项可核验的量化结果与前后基线。${levelHint}`,
  };
}

// ---------- Tradeoff (L) 规则 ----------
const ALTERNATIVE_RE = /(?:对比了?|比较了?|调研了?|备选|方案\s*[AB12一二]|两种方案|三种方案|而不是|而非|放弃了|没有采用|没选|舍弃了|排除了)/i;
const RATIONALE_RE = /(?:因为|由于|考虑到|权衡|取舍|trade-?off|约束|成本|延迟|一致性|复杂度|排期|吞吐|可维护性|风险|性价比|ROI|资源限制)/i;
const BOUNDARY_REFLECTION_RE = /(?:代价|副作用|局限|边界|短板|隐患|瓶颈|上限|不足|踩坑|返工|如果重来|如果再做|后续需要|规模超过|当.{1,12}超过|牺牲了|换取了|存在.{0,4}缺点|缺点(?:是|在于))/;
const VAGUE_TRADEOFF_RE = /(?:做了(?:技术)?选型|进行了(?:方案)?对比|做了(?:充分)?权衡|经过(?:多方)?评估|做了复盘|总结了经验)/;
const WEAK_TRADEOFF_RE = /(?:最优方案|最佳方案|完美解决|以后会更注意|下次提前沟通|没有(?:明显)?缺点|一步到位)/;

function evaluateTradeoff(
  sentences: SentenceSpan[],
  claimRef: string,
  level: CareerLevel,
): DimensionEvaluation {
  let strongSent: SentenceSpan | null = null;
  let partialSent: SentenceSpan | null = null;
  let unknownSent: SentenceSpan | null = null;
  let weakSent: SentenceSpan | null = null;

  const fullText = sentences.map((s) => s.text).join(' ');
  const globalAlt = ALTERNATIVE_RE.test(fullText);
  const globalRationale = RATIONALE_RE.test(fullText);
  const globalBoundary = BOUNDARY_REFLECTION_RE.test(fullText);

  for (const s of sentences) {
    const t = s.text;
    const hasAlt = ALTERNATIVE_RE.test(t);
    const hasRationale = RATIONALE_RE.test(t);
    const hasBoundary = BOUNDARY_REFLECTION_RE.test(t);
    const hasVague = VAGUE_TRADEOFF_RE.test(t);
    const hasWeak = WEAK_TRADEOFF_RE.test(t);

    if (hasWeak && !hasAlt && !hasRationale) {
      if (!weakSent) weakSent = s;
      continue;
    }

    const hitCount = (hasAlt ? 1 : 0) + (hasRationale ? 1 : 0) + (hasBoundary ? 1 : 0);
    if (hitCount >= 2 && (hasBoundary || globalBoundary) && (hasAlt || globalAlt)) {
      if (!strongSent) strongSent = s;
    } else if (hitCount >= 1) {
      if (!partialSent) partialSent = s;
    } else if (hasVague) {
      if (!unknownSent) unknownSent = s;
    } else if (hasWeak) {
      if (!weakSent) weakSent = s;
    }
  }

  // 如果分散在多句中凑齐了“备选对比 + 约束理由 + 边界代价”，也升级为 strong
  if (!strongSent && globalAlt && globalRationale && globalBoundary && partialSent) {
    strongSent = partialSent;
  }

  const levelHint =
    level === 'senior'
      ? '资深/管理档请重点展开机会成本、组织阻力与方案规模上限边界。'
      : '建议按“备选方案对比 → 当前约束下的取舍理由 → 接受的代价与失效边界”三步补充。';

  if (strongSent) {
    return {
      dimension: 'tradeoffL',
      status: 'strong',
      evidenceSpan: toEvidenceSpan(strongSent),
      reason: '清晰呈现了备选方案对比、约束取舍依据以及方案代价或适用边界。',
      suggestion: '取舍逻辑扎实，可进一步准备“业务量再涨 3 倍时最先击穿哪一环”的延伸回答。',
    };
  }
  if (partialSent) {
    return {
      dimension: 'tradeoffL',
      status: 'partial',
      evidenceSpan: toEvidenceSpan(partialSent),
      reason: '提到了部分选型理由或局限性，但未形成“对比备选—取舍依据—代价边界”的完整闭环。',
      suggestion: `请针对${claimRef || '该方案'}补齐被放弃的备选方案以及当前方案牺牲了什么代价。${levelHint}`,
    };
  }
  if (unknownSent) {
    return {
      dimension: 'tradeoffL',
      status: 'unknown',
      evidenceSpan: toEvidenceSpan(unknownSent),
      reason: '声称做了技术选型、权衡或复盘，但未说明具体对比了哪些方案、依据和边界结论。',
      suggestion: `不要只说“做了方案对比/复盘”，请具体写出方案 A 与方案 B 的核心差异及你放弃 B 的硬约束。${levelHint}`,
    };
  }
  if (weakSent) {
    return {
      dimension: 'tradeoffL',
      status: 'weak',
      evidenceSpan: toEvidenceSpan(weakSent),
      reason: '仅给出单向断言或空泛表态（如“最优方案/以后注意沟通”），缺乏实质权衡与反思。',
      suggestion: `请用具体约束与代价替代空泛表态，说明在${claimRef || '当时场景'}下为何无法两全。${levelHint}`,
    };
  }
  return {
    dimension: 'tradeoffL',
    status: null,
    evidenceSpan: null,
    reason: '回答中完全未提及方案对比、取舍权衡、局限性或复盘反思。',
    suggestion: `请补充你在${claimRef || '该项目'}中放弃过什么备选方案，以及现方案的代价与边界。${levelHint}`,
  };
}

function statusScore(status: RubricStatus): number {
  return status === null ? 0 : STATUS_SCORE_MAP[status];
}

/**
 * 确定性评估单条面试回答的三维离散 Rubric。
 */
export function evaluateDiscreteRubric(
  answerText: string,
  claimText?: string,
  level: CareerLevel = 'ic',
): DiscreteRubricResult {
  const profile = getCalibrationProfile(level);
  const sentences = splitSentences(answerText);
  const claimRef = claimAnchor(claimText);

  const ownershipD = evaluateOwnership(sentences, claimRef, profile.level);
  const evidenceE = evaluateEvidence(sentences, claimRef, profile.level);
  const tradeoffL = evaluateTradeoff(sentences, claimRef, profile.level);

  const weightedScore = Math.round(
    statusScore(ownershipD.status) * profile.rubricWeights.ownershipD +
      statusScore(evidenceE.status) * profile.rubricWeights.evidenceE +
      statusScore(tradeoffL.status) * profile.rubricWeights.tradeoffL,
  );
  const passed = weightedScore >= profile.passScore;

  const missingDims: string[] = [];
  if (ownershipD.status === null || ownershipD.status === 'unknown') missingDims.push('个人归属(D)');
  if (evidenceE.status === null || evidenceE.status === 'unknown') missingDims.push('量化口径(E)');
  if (tradeoffL.status === null || tradeoffL.status === 'unknown') missingDims.push('取舍边界(L)');

  const summary =
    missingDims.length === 0
      ? `${profile.shortLabel}校准得分 ${weightedScore}（${passed ? '达标' : '未达标'}），三维均有有效支撑。`
      : `${profile.shortLabel}校准得分 ${weightedScore}（${passed ? '达标' : '未达标'}），需优先补齐：${missingDims.join('、')}。`;

  return {
    level: profile.level,
    sentences,
    ownershipD,
    evidenceE,
    tradeoffL,
    weightedScore,
    passed,
    summary,
  };
}
