import { describe, expect, it } from 'vitest';
import { buildOralCard } from '../src/oralCard.ts';
import type { ClaimView } from '../src/state.ts';

const baseItem: ClaimView = {
  claim: {
    id: 'C1',
    text: '主导订单中心分库分表改造，峰值 QPS 提升 3 倍',
    category: 'metric',
    weight: 4,
    anchor: { start: 0, end: 24, quote: '主导订单中心分库分表改造，峰值 QPS 提升 3 倍', exact: true },
  },
  probes: [
    {
      probe: {
        id: 'P1',
        claimId: 'C1',
        interviewerId: 'tech',
        round: 1,
        parentProbeId: null,
        question: '分库分表前后的基线 QPS 和压测条件分别是什么？',
        rationale: '缺少基线数值与压测口径',
        anchor: { start: 0, end: 24, quote: '主导订单中心分库分表改造，峰值 QPS 提升 3 倍', exact: true },
      },
      answer: {
        answered: true,
        answer: {
          probeId: 'P1',
          text: '改造前单库峰值约 1200 QPS，按用户 ID 哈希拆成 8 库后压测稳定在 3600 QPS。',
          mode: 'simulated',
          citedAnchors: [],
        },
        droppedCitations: [],
      },
      answerError: null,
    },
  ],
  verdict: {
    verdict: {
      claimId: 'C1',
      kind: 'overstated',
      confidence: 0.78,
      rationale: '简历未写清改造前基线与压测口径，口述需补齐真实基线。',
      probeIds: ['P1'],
      evidence: [],
    },
    adjusted: false,
    adjustmentReason: null,
    droppedEvidence: [],
  },
  suggestion: {
    claimId: 'C1',
    status: 'suggested',
    reason: null,
    suggestion: {
      claimId: 'C1',
      problem: '缺少基线数值',
      before: '主导订单中心分库分表改造，峰值 QPS 提升 3 倍',
      after: '主导订单中心 8 库拆分改造，压测峰值 QPS 由 1200 提升至 3600',
      why: '给出基线与压测口径更容易经受技术追问',
      anchor: { start: 0, end: 24, quote: '主导订单中心分库分表改造，峰值 QPS 提升 3 倍', exact: true },
    },
  },
  closed: false,
};

describe('buildOralCard', () => {
  it('确定性派生定调句、核心动作、量化边界，并按 220 字/分估算秒数', () => {
    const card = buildOralCard(baseItem);
    expect(card.opening).toContain('主导订单中心 8 库拆分改造');
    expect(card.action).toContain('1200 QPS');
    expect(card.boundary).toContain('简历未写清改造前基线');
    expect(card.chars).toBeGreaterThan(40);
    expect(card.estimatedSeconds).toBe(Math.max(10, Math.round((card.chars / 220) * 60)));
  });

  it('在没有改写建议与已答追问时仍能稳定生成离线口述卡', () => {
    const minimal: ClaimView = {
      ...baseItem,
      probes: [],
      suggestion: null,
      verdict: {
        ...baseItem.verdict!,
        verdict: { ...baseItem.verdict!.verdict, kind: 'solid', rationale: '证据充分且口径一致' },
      },
    };
    const card = buildOralCard(minimal);
    expect(card.opening).toContain(minimal.claim.text);
    expect(card.action.length).toBeGreaterThan(10);
    expect(card.boundary).toContain('证据充分且口径一致');
    expect(card.estimatedSeconds).toBeGreaterThanOrEqual(10);
  });
});
