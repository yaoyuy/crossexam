import type { ClaimView } from './state.ts';

export interface OralCard {
  /** 定调句：先给结论与背景定位 */
  opening: string;
  /** 核心动作：围绕追问焦点的具体拆解与做法 */
  action: string;
  /** 量化边界：坦诚交代口径、职责范围或待补数据，不编造数字 */
  boundary: string;
  /** 估算口述总字数（仅计有效文字） */
  chars: number;
  /** 按 220 字/分估算的口述秒数 */
  estimatedSeconds: number;
}

const CHARS_PER_MINUTE = 220;

function trimText(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + '…';
}

/**
 * 纯前端确定性派生 60 秒面试口述答题卡（零 API 费用、离线可用）。
 * 严格基于已有主张、追问、判定理由与改写建议，不编造任何未出现的数据。
 */
export function buildOralCard(item: ClaimView): OralCard {
  const suggestion = item.suggestion?.suggestion ?? null;
  const verdict = item.verdict?.verdict ?? null;
  const firstProbe = item.probes[0] ?? null;
  const answeredProbe = item.probes.find((pv) => pv.answer !== null && pv.answer.answered) ?? null;

  const openingCore = suggestion !== null ? trimText(suggestion.after, 90) : trimText(item.claim.text, 90);
  const opening = '先说结论：' + openingCore;

  let action: string;
  if (answeredProbe !== null && answeredProbe.answer !== null) {
    action =
      '针对「' +
      trimText(answeredProbe.probe.question, 42) +
      '」，我会这样展开：' +
      trimText(answeredProbe.answer.answer.text, 110);
  } else if (firstProbe !== null) {
    action =
      '面试官大概率会追问「' +
      trimText(firstProbe.probe.question, 48) +
      '」，重点讲清我的具体拆解步骤、关键取舍以及我个人亲手落地的部分。';
  } else if (suggestion !== null) {
    action = '展开动作时围绕「' + trimText(suggestion.why, 90) + '」讲清背景、方案选择与落地过程。';
  } else {
    action = '按「背景痛点 → 我的具体动作 → 关键权衡」三步口述，确保每一步都对应简历原话。';
  }

  let boundary: string;
  if (verdict !== null) {
    const rationale = trimText(verdict.rationale, 96);
    boundary =
      verdict.kind === 'solid'
        ? '口径边界：' + rationale + '（口述时主动说明时间范围与团队协作边界，避免被误解为夸大）。'
        : '口径与边界（务必坦诚）：' + rationale + '；未写进简历的指标只报真实口径，不现场拍脑袋造数。';
  } else {
    boundary = '口径边界：明确区分个人主导与团队协同部分，只陈述可核验的真实结果。';
  }

  const combined = opening + action + boundary;
  const chars = combined.replace(/\s+/g, '').length;
  const estimatedSeconds = Math.max(10, Math.round((chars / CHARS_PER_MINUTE) * 60));

  return { opening, action, boundary, chars, estimatedSeconds };
}
