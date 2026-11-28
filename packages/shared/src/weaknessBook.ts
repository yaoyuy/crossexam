/**
 * 错题本与薄弱主张闯关聚合引擎（P1 共享内核模块 #4）。
 *
 * 基于 `evaluateDiscreteRubric` 输出自动沉淀薄弱主张、追踪 `unknown`/`null` 频次、
 * 执行连续 2 次达标自动转入 `mastered` 状态机，并按薄弱维度权重生成闯关队列。
 */

import type { DiscreteRubricResult, RubricDimensionKey } from './discreteRubric.ts';
import { computeResumeHash } from './resumeDag.ts';

export type WeaknessStatus = 'pending' | 'mastered';

export interface WeaknessRecord {
  id: string;
  claimText: string;
  roleTitle: string;
  failedDimensions: Array<'ownershipD' | 'evidenceE' | 'tradeoffL'>;
  unknownCount: number;
  nullCount: number;
  lastScore: number;
  masteredStreak: number;
  status: WeaknessStatus;
  suggestion: string;
  updatedAt: string;
}

export interface UpsertWeaknessInput {
  id?: string;
  claimText: string;
  roleTitle: string;
  rubric: DiscreteRubricResult;
  now?: string;
}

export interface DrillQueueFilter {
  roleTitle?: string;
  dimension?: RubricDimensionKey;
  status?: WeaknessStatus | 'all';
  includeMastered?: boolean;
  limit?: number;
}

export const DIMENSION_PRIORITY_WEIGHTS: Record<RubricDimensionKey, number> = {
  ownershipD: 3.0,
  evidenceE: 2.5,
  tradeoffL: 2.0,
};

const ALL_DIMENSIONS: readonly RubricDimensionKey[] = ['ownershipD', 'evidenceE', 'tradeoffL'];

function makeWeaknessId(roleTitle: string, claimText: string): string {
  const key = `${roleTitle.trim().toLowerCase()}::${claimText.trim().replace(/\s+/g, ' ')}`;
  return `weak-${computeResumeHash(key).slice(0, 10)}`;
}

function extractFailedDimensions(rubric: DiscreteRubricResult): RubricDimensionKey[] {
  const hardFailed: RubricDimensionKey[] = [];
  for (const dim of ALL_DIMENSIONS) {
    const status = rubric[dim].status;
    if (status === null || status === 'unknown' || status === 'weak') {
      hardFailed.push(dim);
    }
  }
  if (hardFailed.length > 0 || rubric.passed) {
    return hardFailed;
  }
  // 整体未达标但无 hardFailed（例如三项均为 partial）时，将 partial 维度列入待强化项
  return ALL_DIMENSIONS.filter((dim) => rubric[dim].status === 'partial');
}

function buildSuggestion(rubric: DiscreteRubricResult, failedDims: readonly RubricDimensionKey[]): string {
  if (failedDims.length === 0) {
    return rubric.summary;
  }
  const suggestions = failedDims
    .map((dim) => rubric[dim].suggestion.trim())
    .filter((s) => s.length > 0);
  return suggestions.length > 0 ? suggestions.join(' ') : rubric.summary;
}

/**
 * 根据单次 `evaluateDiscreteRubric` 评估结果，不可变地新增或更新薄弱主张记录。
 * 规则：
 * - 连续 2 次达标（`masteredStreak >= 2`）自动转入 `'mastered'`；
 * - 任一次未达标重置 `masteredStreak = 0` 并保持/回退为 `'pending'`；
 * - 首次评估即完全达标且无薄弱维度时，不记入错题本。
 */
export function upsertWeaknessFromRubric(
  list: readonly WeaknessRecord[],
  input: UpsertWeaknessInput,
): WeaknessRecord[] {
  const claimText = (input.claimText ?? '').trim();
  const roleTitle = (input.roleTitle ?? '').trim() || '通用岗位';
  if (!claimText) {
    return [...list];
  }

  const { rubric } = input;
  const now = input.now ?? new Date().toISOString();
  const targetId = input.id?.trim() || makeWeaknessId(roleTitle, claimText);
  const failedDimensions = extractFailedDimensions(rubric);

  let turnUnknown = 0;
  let turnNull = 0;
  for (const dim of ALL_DIMENSIONS) {
    const st = rubric[dim].status;
    if (st === 'unknown') turnUnknown += 1;
    else if (st === null) turnNull += 1;
  }

  const existingIdx = list.findIndex(
    (item) =>
      item.id === targetId ||
      (item.roleTitle.trim().toLowerCase() === roleTitle.toLowerCase() &&
        item.claimText.trim().replace(/\s+/g, ' ') === claimText.replace(/\s+/g, ' ')),
  );

  if (existingIdx < 0) {
    // 首次即达标且无薄弱维度，无需录入错题本
    if (rubric.passed && failedDimensions.length === 0) {
      return [...list];
    }

    const newRecord: WeaknessRecord = {
      id: targetId,
      claimText,
      roleTitle,
      failedDimensions,
      unknownCount: turnUnknown,
      nullCount: turnNull,
      lastScore: rubric.weightedScore,
      masteredStreak: rubric.passed ? 1 : 0,
      status: 'pending',
      suggestion: buildSuggestion(rubric, failedDimensions),
      updatedAt: now,
    };
    return [...list, newRecord];
  }

  const existing = list[existingIdx]!;
  const nextStreak = rubric.passed ? existing.masteredStreak + 1 : 0;
  const nextStatus: WeaknessStatus = nextStreak >= 2 ? 'mastered' : 'pending';

  const updated: WeaknessRecord = {
    ...existing,
    claimText,
    roleTitle,
    failedDimensions,
    unknownCount: existing.unknownCount + turnUnknown,
    nullCount: existing.nullCount + turnNull,
    lastScore: rubric.weightedScore,
    masteredStreak: nextStreak,
    status: nextStatus,
    suggestion: buildSuggestion(rubric, failedDimensions),
    updatedAt: now,
  };

  return list.map((item, idx) => (idx === existingIdx ? updated : item));
}

/**
 * 计算单条薄弱主张的闯关优先级分数（分数越高越应优先重练）。
 */
export function computeDrillPriority(record: WeaknessRecord): number {
  const dimWeight = record.failedDimensions.reduce(
    (sum, dim) => sum + DIMENSION_PRIORITY_WEIGHTS[dim],
    0,
  );
  const gapWeight = record.nullCount * 2.0 + record.unknownCount * 1.5;
  const scoreDeficit = Math.max(0, 100 - record.lastScore) * 0.1;
  return Number((dimWeight * 10 + gapWeight * 5 + scoreDeficit).toFixed(3));
}

/**
 * 按「待攻克（pending）优先 → 薄弱维度加权优先级降序 → 最近得分升序」生成闯关队列。
 */
export function buildDrillQueue(
  list: readonly WeaknessRecord[],
  filter?: DrillQueueFilter,
): WeaknessRecord[] {
  let filtered = [...list];

  if (filter?.roleTitle && filter.roleTitle.trim()) {
    const kw = filter.roleTitle.trim().toLowerCase();
    filtered = filtered.filter((r) => r.roleTitle.toLowerCase().includes(kw));
  }

  if (filter?.dimension) {
    const dim = filter.dimension;
    filtered = filtered.filter((r) => r.failedDimensions.includes(dim));
  }

  if (filter?.status && filter.status !== 'all') {
    filtered = filtered.filter((r) => r.status === filter.status);
  } else if (filter?.includeMastered === false) {
    filtered = filtered.filter((r) => r.status === 'pending');
  }

  filtered.sort((a, b) => {
    // 1. pending 永远排在 mastered 之前
    if (a.status !== b.status) {
      return a.status === 'pending' ? -1 : 1;
    }
    // 2. 薄弱维度权重 + 缺口频次 + 低分惩罚 降序
    const prioDiff = computeDrillPriority(b) - computeDrillPriority(a);
    if (Math.abs(prioDiff) > 1e-6) return prioDiff;
    // 3. 最近得分低者优先
    if (a.lastScore !== b.lastScore) return a.lastScore - b.lastScore;
    // 4. 最近更新者优先
    const timeDiff = b.updatedAt.localeCompare(a.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });

  if (filter?.limit !== undefined && filter.limit >= 0) {
    return filtered.slice(0, filter.limit);
  }

  return filtered;
}
