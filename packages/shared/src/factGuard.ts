/**
 * 指标主语防偷换 + 双语数值/单位等价换算护栏（P0 确定性规则引擎 #4）。
 *
 * 用于校验简历改写或回答润色前后是否发生：
 * 1. 主语向上越权（team / org -> self）
 * 2. 单位偷换或量级夸大（如 500ms -> 50ms、12% -> 12倍、1.2万 -> 12万）
 * 同时精准放行等价单位换算（如 1.2万 ↔ 12,000 ↔ 12k、0.5s ↔ 500ms、35% ↔ 0.35、100万 ↔ 1M）。
 */

export type CanonicalUnit =
  | 'count'
  | 'ms'
  | 'ratio'
  | 'multiplier'
  | 'currency_cny'
  | 'currency_usd'
  | 'bytes'
  | 'qps';

export interface NormalizedMetric {
  raw: string;
  rawNumber: number;
  value: number;
  canonicalUnit: CanonicalUnit;
  start: number;
  end: number;
}

export type SubjectScope = 'self' | 'team' | 'org' | 'unknown';

export interface SubjectScopeResult {
  scope: SubjectScope;
  matchedCue: string | null;
  confidence: 'high' | 'medium' | 'low';
}

export type FactViolationKind =
  | 'scope-escalation'
  | 'magnitude-inflation'
  | 'unit-mutation'
  | 'ungrounded-metric';

export interface FactViolation {
  kind: FactViolationKind;
  severity: 'high' | 'medium';
  message: string;
  sourceExcerpt?: string;
  targetExcerpt?: string;
}

export interface EquivalentMetricRewrite {
  source: string;
  target: string;
  canonicalUnit: CanonicalUnit;
  value: number;
}

export interface FactAuditResult {
  passed: boolean;
  sourceScope: SubjectScopeResult;
  targetScope: SubjectScopeResult;
  sourceMetrics: NormalizedMetric[];
  targetMetrics: NormalizedMetric[];
  equivalentRewrites: EquivalentMetricRewrite[];
  violations: FactViolation[];
}

function roundSig(val: number): number {
  return Number(val.toPrecision(12));
}

/**
 * 将单个中英文数值/单位表达式归一化为标准数值与规范单位。
 * 示例：
 * - 1.2万 / 12,000 / 12k -> { value: 12000, canonicalUnit: 'count' }
 * - 0.5s / 500ms -> { value: 500, canonicalUnit: 'ms' }
 * - 35% / 0.35 -> { value: 0.35, canonicalUnit: 'ratio' }
 * - 100万 / 1M -> { value: 1000000, canonicalUnit: 'count' }
 */
export function normalizeMetric(rawInput: string, start = 0, end?: number): NormalizedMetric | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const actualEnd = end ?? start + rawInput.length;

  // 1. 货币前缀：¥10万 / ￥12,000 / $50k / USD 1.2M
  const prefixCurrency = trimmed.match(
    /^(¥|￥|RMB|CNY|\$|USD)\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(亿|百万|万|千|[kKmMbB])?$/i,
  );
  if (prefixCurrency) {
    const sym = prefixCurrency[1] ?? '';
    const numStr = (prefixCurrency[2] ?? '').replace(/,/g, '');
    const scale = prefixCurrency[3] ?? '';
    const base = Number(numStr);
    if (!Number.isFinite(base)) return null;
    const factor = scaleFactor(scale);
    const canonicalUnit: CanonicalUnit = /\$|USD/i.test(sym) ? 'currency_usd' : 'currency_cny';
    return {
      raw: trimmed,
      rawNumber: base,
      value: roundSig(base * factor),
      canonicalUnit,
      start,
      end: actualEnd,
    };
  }

  // 2. 数值 + 后缀单位
  const bodyMatch = trimmed.match(
    /^(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(万元|亿元|千元|元|美元|美金|个百分点|%|‰|倍|毫秒|ms|分钟|min|小时|h|秒|s|QPS|TPS|GB|MB|KB|TB|亿|百万|万|千|[kKmMbBxX])?$/i,
  );
  if (!bodyMatch) return null;

  const numStr = (bodyMatch[1] ?? '').replace(/,/g, '');
  const rawUnit = bodyMatch[2] ?? '';
  const base = Number(numStr);
  if (!Number.isFinite(base)) return null;

  const lowerUnit = rawUnit.toLowerCase();

  // 货币后缀
  if (rawUnit === '元' || rawUnit === '万元' || rawUnit === '亿元' || rawUnit === '千元') {
    const factor =
      rawUnit === '亿元' ? 1e8 : rawUnit === '万元' ? 1e4 : rawUnit === '千元' ? 1e3 : 1;
    return { raw: trimmed, rawNumber: base, value: roundSig(base * factor), canonicalUnit: 'currency_cny', start, end: actualEnd };
  }
  if (rawUnit === '美元' || rawUnit === '美金') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'currency_usd', start, end: actualEnd };
  }

  // 比例与百分比
  if (rawUnit === '%' || rawUnit === '个百分点') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base / 100), canonicalUnit: 'ratio', start, end: actualEnd };
  }
  if (rawUnit === '‰') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base / 1000), canonicalUnit: 'ratio', start, end: actualEnd };
  }

  // 倍数
  if (rawUnit === '倍' || lowerUnit === 'x') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'multiplier', start, end: actualEnd };
  }

  // 时间统一到 ms
  if (lowerUnit === 'ms' || rawUnit === '毫秒') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'ms', start, end: actualEnd };
  }
  if (lowerUnit === 's' || rawUnit === '秒') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base * 1000), canonicalUnit: 'ms', start, end: actualEnd };
  }
  if (lowerUnit === 'min' || rawUnit === '分钟') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base * 60_000), canonicalUnit: 'ms', start, end: actualEnd };
  }
  if (lowerUnit === 'h' || rawUnit === '小时') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base * 3_600_000), canonicalUnit: 'ms', start, end: actualEnd };
  }

  // 吞吐量
  if (lowerUnit === 'qps' || lowerUnit === 'tps') {
    return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'qps', start, end: actualEnd };
  }

  // 存储容量统一到 bytes
  if (lowerUnit === 'kb' || lowerUnit === 'mb' || lowerUnit === 'gb' || lowerUnit === 'tb') {
    const exp = lowerUnit === 'kb' ? 1 : lowerUnit === 'mb' ? 2 : lowerUnit === 'gb' ? 3 : 4;
    return { raw: trimmed, rawNumber: base, value: roundSig(base * Math.pow(1024, exp)), canonicalUnit: 'bytes', start, end: actualEnd };
  }

  // 数量级缩写：万/千/亿/k/M/B
  if (rawUnit === '万' || rawUnit === '百万' || rawUnit === '亿' || rawUnit === '千' || lowerUnit === 'k' || lowerUnit === 'm' || lowerUnit === 'b') {
    const factor = scaleFactor(rawUnit);
    return { raw: trimmed, rawNumber: base, value: roundSig(base * factor), canonicalUnit: 'count', start, end: actualEnd };
  }

  // 无后缀裸数字：介于 (0, 1) 的小数默认归一为 ratio（支持 35% ↔ 0.35 等价比对），其余归一为 count
  if (base > 0 && base < 1) {
    return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'ratio', start, end: actualEnd };
  }
  return { raw: trimmed, rawNumber: base, value: roundSig(base), canonicalUnit: 'count', start, end: actualEnd };
}

function scaleFactor(scale: string): number {
  switch (scale.toLowerCase()) {
    case '千':
    case 'k':
      return 1e3;
    case '万':
      return 1e4;
    case '百万':
    case 'm':
      return 1e6;
    case '亿':
      return 1e8;
    case 'b':
      return 1e9;
    default:
      return 1;
  }
}

const METRIC_EXTRACT_RE =
  /(?:(?:¥|￥|RMB|CNY|\$|USD)\s*(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(?:亿|百万|万|千|[kKmMbB])?)|(?:(?<![\d.a-zA-Z])(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(?:万元|亿元|千元|元|美元|美金|个百分点|%|‰|倍|毫秒|ms|分钟|min|小时|h|秒|s|QPS|TPS|GB|MB|KB|TB|亿|百万|万|千|[kKmMbBxX])?)(?![\d.a-zA-Z])/gi;

/** 从文本中提取并归一化全部指标（自动过滤年份如 2024年、版本号如 v2.0） */
export function extractMetrics(text: string): NormalizedMetric[] {
  if (!text) return [];
  const results: NormalizedMetric[] = [];
  const regex = new RegExp(METRIC_EXTRACT_RE.source, 'gi');
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    if (!raw) {
      regex.lastIndex++;
      continue;
    }
    const start = match.index;
    const end = start + raw.length;
    const prevChar = text[start - 1] ?? '';
    const nextChar = text[end] ?? '';

    // 过滤版本号（v2.0 / V3）与年份/日期（2024年 / 2024-05 / 05月 / 12日）及分位标识（P99 / P95）
    if (/[vVpP]/.test(prevChar)) continue;
    if (/^\d{4}$/.test(raw.trim()) && (nextChar === '年' || nextChar === '-' || nextChar === '/' || nextChar === '.')) {
      continue;
    }
    if (/^\d{1,2}$/.test(raw.trim()) && (nextChar === '月' || nextChar === '日' || nextChar === '号' || prevChar === '-' || prevChar === '/')) {
      continue;
    }

    const normalized = normalizeMetric(raw, start, end);
    if (normalized) {
      results.push(normalized);
    }
  }
  return results;
}

const ORG_SCOPE_RE = /(?:全公司|全站|大盘|集团|事业部|公司整体|平台整体|部门整体|全平台|公司|部门)/;
const TEAM_SUBORDINATE_RE = /(?:参与|协助|配合|辅助|协同|共同|联合|一起|随队|支持团队)/;
const TEAM_GROUP_RE = /(?:团队|小组|组内|项目组|我们|大家)/;
const SELF_STRONG_RE = /(?:独立|主导|全权负责|本人负责|个人负责|亲自|从0到1独立|负责)/;

/**
 * 识别文本中指标/成果的主语归属层级：
 * - self: 个人独立/主导/负责
 * - team: 团队/小组/参与/协助/配合
 * - org : 部门/公司/全站/大盘
 * - unknown: 未显式出现归属线索
 */
export function extractSubjectScope(text: string): SubjectScopeResult {
  if (!text || !text.trim()) {
    return { scope: 'unknown', matchedCue: null, confidence: 'low' };
  }

  const subMatch = text.match(TEAM_SUBORDINATE_RE);
  const teamMatch = text.match(TEAM_GROUP_RE);
  const orgMatch = text.match(ORG_SCOPE_RE);
  const selfMatch = text.match(SELF_STRONG_RE);

  // 1. 显式“参与/协助/配合”永远优先判为 team，防止“参与负责”被误判为 self
  if (subMatch) {
    return { scope: 'team', matchedCue: subMatch[0], confidence: 'high' };
  }

  // 2. 出现“独立/主导/全权负责/本人负责/亲自”且无“参与/协助”，即使句中提到部门/团队名也优先判为 self
  if (selfMatch && /(?:独立|主导|全权|本人|个人|亲自)/.test(selfMatch[0])) {
    return { scope: 'self', matchedCue: selfMatch[0], confidence: 'high' };
  }

  // 3. 出现公司/部门/全站/大盘且无强个人独立词 -> org
  if (orgMatch) {
    return { scope: 'org', matchedCue: orgMatch[0], confidence: 'high' };
  }

  // 4. 出现团队/小组/我们且无强个人独立词 -> team
  if (teamMatch) {
    return { scope: 'team', matchedCue: teamMatch[0], confidence: 'high' };
  }

  // 5. 单独出现“负责” -> self（中置信度）
  if (selfMatch) {
    return { scope: 'self', matchedCue: selfMatch[0], confidence: 'medium' };
  }

  return { scope: 'unknown', matchedCue: null, confidence: 'low' };
}

function isEquivalentMetric(a: NormalizedMetric, b: NormalizedMetric): boolean {
  if (a.canonicalUnit !== b.canonicalUnit) return false;
  if (a.value === b.value) return true;
  const maxAbs = Math.max(Math.abs(a.value), Math.abs(b.value), 1e-12);
  return Math.abs(a.value - b.value) / maxAbs <= 1e-6;
}

/**
 * 审计改写前后（sourceText -> targetText）的事实一致性：
 * 拦截主语越权、单位偷换、量级夸大与无中生有指标，同时放行等价单位改写。
 */
export function auditResumeFacts(sourceText: string, targetText: string): FactAuditResult {
  const sourceScope = extractSubjectScope(sourceText);
  const targetScope = extractSubjectScope(targetText);
  const sourceMetrics = extractMetrics(sourceText);
  const targetMetrics = extractMetrics(targetText);
  const equivalentRewrites: EquivalentMetricRewrite[] = [];
  const violations: FactViolation[] = [];

  // 1. 主语向上越权检查（team/org -> self）
  if ((sourceScope.scope === 'team' || sourceScope.scope === 'org') && targetScope.scope === 'self') {
    violations.push({
      kind: 'scope-escalation',
      severity: 'high',
      message: `检测到指标主语越权：原文归属为「${sourceScope.scope}」（${sourceScope.matchedCue ?? '集体/组织'}），改写后被拔高为个人主导「self」（${targetScope.matchedCue ?? '个人'}）。`,
      sourceExcerpt: sourceScope.matchedCue ?? sourceText.slice(0, 30),
      targetExcerpt: targetScope.matchedCue ?? targetText.slice(0, 30),
    });
  }

  // 2. 数值与单位等价/篡改检查
  const matchedSourceIndices = new Set<number>();

  for (const tMetric of targetMetrics) {
    // 2a. 先查找完全等价的源指标（支持 1.2万 ↔ 12,000 ↔ 12k、0.5s ↔ 500ms、35% ↔ 0.35、100万 ↔ 1M）
    const eqIdx = sourceMetrics.findIndex(
      (sMetric, idx) => !matchedSourceIndices.has(idx) && isEquivalentMetric(sMetric, tMetric),
    );
    if (eqIdx >= 0) {
      matchedSourceIndices.add(eqIdx);
      const sMetric = sourceMetrics[eqIdx]!;
      if (sMetric.raw !== tMetric.raw) {
        equivalentRewrites.push({
          source: sMetric.raw,
          target: tMetric.raw,
          canonicalUnit: tMetric.canonicalUnit,
          value: tMetric.value,
        });
      }
      continue;
    }

    // 2b. 检查同数字不同单位的偷换（如 12% -> 12倍、500ms -> 500s）
    const unitMutIdx = sourceMetrics.findIndex(
      (sMetric, idx) =>
        !matchedSourceIndices.has(idx) &&
        sMetric.canonicalUnit !== tMetric.canonicalUnit &&
        Math.abs(sMetric.rawNumber - tMetric.rawNumber) <= 1e-6,
    );
    if (unitMutIdx >= 0) {
      matchedSourceIndices.add(unitMutIdx);
      const sMetric = sourceMetrics[unitMutIdx]!;
      violations.push({
        kind: 'unit-mutation',
        severity: 'high',
        message: `检测到单位偷换：原文「${sMetric.raw}」（${sMetric.canonicalUnit}）被改写为「${tMetric.raw}」（${tMetric.canonicalUnit}）。`,
        sourceExcerpt: sMetric.raw,
        targetExcerpt: tMetric.raw,
      });
      continue;
    }

    // 2c. 检查同单位量级篡改/夸大（如 500ms -> 50ms、1.2万 -> 12万、35% -> 70%）
    const sameUnitIdx = sourceMetrics.findIndex(
      (sMetric, idx) => !matchedSourceIndices.has(idx) && sMetric.canonicalUnit === tMetric.canonicalUnit,
    );
    if (sameUnitIdx >= 0) {
      matchedSourceIndices.add(sameUnitIdx);
      const sMetric = sourceMetrics[sameUnitIdx]!;
      violations.push({
        kind: 'magnitude-inflation',
        severity: 'high',
        message: `检测到数值量级失真：原文「${sMetric.raw}」（归一值 ${sMetric.value}）被改写为「${tMetric.raw}」（归一值 ${tMetric.value}）。`,
        sourceExcerpt: sMetric.raw,
        targetExcerpt: tMetric.raw,
      });
      continue;
    }

    // 2d. 源文本中无对应指标，属于无中生有新增数据
    violations.push({
      kind: 'ungrounded-metric',
      severity: 'medium',
      message: `检测到无来源支撑的新增量化指标「${tMetric.raw}」，原文中未出现对应数据。`,
      targetExcerpt: tMetric.raw,
    });
  }

  return {
    passed: violations.length === 0,
    sourceScope,
    targetScope,
    sourceMetrics,
    targetMetrics,
    equivalentRewrites,
    violations,
  };
}
