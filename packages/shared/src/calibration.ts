/**
 * 三档职级校准标尺（P0 确定性规则引擎 #1）。
 *
 * 将「校招/初级」「社招进阶」「资深管理」的答题时限、压力限时、及格线、
 * 三维 Rubric 权重与高压追问模板固化为可复现的确定性配置。
 */

import { isCareerLevel } from './catalog/schema.ts';
import type { CareerLevel } from './catalog/schema.ts';

export interface RubricWeights {
  /** 个人归属清晰度权重 */
  ownershipD: number;
  /** 量化结果与口径闭环权重 */
  evidenceE: number;
  /** 方案取舍与边界反思权重 */
  tradeoffL: number;
}

export interface LevelCalibrationProfile {
  level: CareerLevel;
  label: string;
  shortLabel: string;
  description: string;
  /** 常规单题答题时限（秒） */
  timeLimitSec: number;
  /** 压力追问环节单题限时（秒） */
  pressureTimeLimitSec: number;
  /** 校准通过分数线（0-100） */
  passScore: number;
  /** 三维 Rubric 权重，三项之和固定为 1 */
  rubricWeights: RubricWeights;
  /** 面向该职级的确定性压力追问库 */
  pressureFollowUps: readonly string[];
}

export const DEFAULT_CAREER_LEVEL: CareerLevel = 'ic';

export const LEVEL_CALIBRATION_PROFILES: Record<CareerLevel, LevelCalibrationProfile> = {
  campus: {
    level: 'campus',
    label: '校招 / 初级',
    shortLabel: '校招初级',
    description: '重点核查个人动手实操边界、基础验证闭环与踩坑复盘诚实度，避免把课程小组或导师课题包装为个人主导。',
    timeLimitSec: 120,
    pressureTimeLimitSec: 60,
    passScore: 65,
    rubricWeights: {
      ownershipD: 0.4,
      evidenceE: 0.35,
      tradeoffL: 0.25,
    },
    pressureFollowUps: [
      '请把刚才提到的“我们”全部拆开：具体哪一段代码、哪一份文档或哪一次实验是你一个人独立从零写完的？',
      '如果明天让你脱稿复现这个项目的核心模块，你第一步会先写什么，最可能卡在哪里？',
      '你说结果有明显提升，这个结论是你自己跑测试量出来的，还是凭感觉估计的？测试样本和基线分别是多少？',
      '当时有没有另一种更简单的实现方案？你为什么没选它，是因为没想到还是对比后放弃了？',
      '如果这个项目重新做一次，给你同样的时间，你会砍掉哪个最没价值的设计？',
    ],
  },
  ic: {
    level: 'ic',
    label: '社招进阶（IC）',
    shortLabel: '社招进阶',
    description: '重点核查端到端交付归属、可审计的量化前后对比口径，以及在性能、成本、排期约束下的工程或业务权衡。',
    timeLimitSec: 105,
    pressureTimeLimitSec: 50,
    passScore: 72,
    rubricWeights: {
      ownershipD: 0.35,
      evidenceE: 0.4,
      tradeoffL: 0.25,
    },
    pressureFollowUps: [
      '这个指标的统计口径、观测窗口和对照组是什么？如何排除大盘自然增长或同期其他活动的干扰？',
      '上线过程中出现过最棘手的线上异常或返工是什么？当时止损用了多久，事后改了哪条机制？',
      '如果你负责的这一环突然拿掉，项目会立刻崩掉还是只是慢一点？请给出不可替代性的直接证据。',
      '你选的方案带来了什么副作用或隐性成本？当初为什么愿意接受这个代价？',
      '跨团队协作时需求方或上游不同意你的排期或技术方案，你具体拿什么数据说服了对方？',
    ],
  },
  senior: {
    level: 'senior',
    label: '资深 / 管理',
    shortLabel: '资深管理',
    description: '重点核查复杂约束下的战略取舍、ROI 与风险边界判断、跨部门资源博弈，以及可复制的机制沉淀。',
    timeLimitSec: 90,
    pressureTimeLimitSec: 45,
    passScore: 80,
    rubricWeights: {
      ownershipD: 0.25,
      evidenceE: 0.35,
      tradeoffL: 0.4,
    },
    pressureFollowUps: [
      '站在事后视角，这个项目投入的人力和预算是否真的跑赢了机会成本？如果预算砍半，你会保哪一块、弃哪一块？',
      '当团队内部或平级部门对目标口径存在根本分歧时，你是怎么拍板的？有没有一次你拍板后被证明错了？',
      '这份成绩里，有多少来自公司平台红利，有多少来自你搭建的机制？如果换一家资源减半的公司，哪部分还能复现？',
      '这个架构或组织方案的上限边界在哪里？业务规模再涨三倍时，最先击穿的会是哪一环？',
      '你为这个方向主动否决过哪些听起来很诱人的需求？否决的硬指标门槛是什么？',
    ],
  },
};

/** 获取职级校准标尺；传入非法或空值时安全回落至社招进阶（ic） */
export function getCalibrationProfile(level?: CareerLevel | string | null): LevelCalibrationProfile {
  if (isCareerLevel(level)) {
    return LEVEL_CALIBRATION_PROFILES[level];
  }
  return LEVEL_CALIBRATION_PROFILES[DEFAULT_CAREER_LEVEL];
}

function hashSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) return 0;
    return Math.abs(Math.trunc(seed));
  }
  // 确定性 FNV-1a 32-bit 哈希
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 根据职级与确定性种子抽取一条高压追问，保证相同输入永远返回相同追问 */
export function pickPressureFollowUp(level: CareerLevel, seed: number | string = 0): string {
  const profile = getCalibrationProfile(level);
  const list = profile.pressureFollowUps;
  const idx = hashSeed(seed) % list.length;
  return list[idx] ?? list[0] ?? '';
}
