import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAREER_LEVEL,
  LEVEL_CALIBRATION_PROFILES,
  getCalibrationProfile,
  pickPressureFollowUp,
} from '../src/calibration.ts';
import { INDUSTRY_METAS, getIndustryMeta } from '../src/catalog/industries.ts';
import {
  CAREER_LEVELS,
  isCareerLevel,
  isRubricStatus,
  isScriptTier,
  summarizeRole,
  validateIndustryShard,
} from '../src/catalog/schema.ts';
import type { IndustryShard, RoleCatalogEntry } from '../src/catalog/schema.ts';

describe('职级校准标尺（calibration）与共享数据底座（catalog）', () => {
  it('三档职级标尺齐备且权重严格归一化为 1', () => {
    for (const level of CAREER_LEVELS) {
      const p = LEVEL_CALIBRATION_PROFILES[level];
      expect(p.level).toBe(level);
      const sum = p.rubricWeights.ownershipD + p.rubricWeights.evidenceE + p.rubricWeights.tradeoffL;
      expect(sum).toBeCloseTo(1, 10);
      expect(p.pressureFollowUps.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('职级越高时限越紧凑、及格线越严格，且压力限时严格小于常规限时', () => {
    const campus = getCalibrationProfile('campus');
    const ic = getCalibrationProfile('ic');
    const senior = getCalibrationProfile('senior');

    expect(campus.timeLimitSec).toBeGreaterThan(ic.timeLimitSec);
    expect(ic.timeLimitSec).toBeGreaterThan(senior.timeLimitSec);
    expect(campus.pressureTimeLimitSec).toBeGreaterThan(ic.pressureTimeLimitSec);
    expect(ic.pressureTimeLimitSec).toBeGreaterThan(senior.pressureTimeLimitSec);
    expect(campus.passScore).toBeLessThan(ic.passScore);
    expect(ic.passScore).toBeLessThan(senior.passScore);

    for (const p of [campus, ic, senior]) {
      expect(p.pressureTimeLimitSec).toBeLessThan(p.timeLimitSec);
    }
  });

  it('校招侧重归属(D)、社招侧重证据(E)、资深侧重取舍(L)', () => {
    const campus = getCalibrationProfile('campus').rubricWeights;
    const ic = getCalibrationProfile('ic').rubricWeights;
    const senior = getCalibrationProfile('senior').rubricWeights;

    expect(campus.ownershipD).toBeGreaterThan(senior.ownershipD);
    expect(ic.evidenceE).toBeGreaterThanOrEqual(campus.evidenceE);
    expect(senior.tradeoffL).toBeGreaterThan(ic.tradeoffL);
  });

  it('getCalibrationProfile 对非法或空值安全回落至默认档 ic', () => {
    expect(DEFAULT_CAREER_LEVEL).toBe('ic');
    expect(getCalibrationProfile(undefined).level).toBe('ic');
    expect(getCalibrationProfile(null).level).toBe('ic');
    expect(getCalibrationProfile('vp').level).toBe('ic');
    expect(getCalibrationProfile('').level).toBe('ic');
  });

  it('pickPressureFollowUp 在数字、负数、NaN 与字符串种子下均确定且稳定', () => {
    const a1 = pickPressureFollowUp('senior', 'claim-42');
    const a2 = pickPressureFollowUp('senior', 'claim-42');
    expect(a1).toBe(a2);
    expect(LEVEL_CALIBRATION_PROFILES.senior.pressureFollowUps).toContain(a1);

    expect(pickPressureFollowUp('campus', -7)).toBe(pickPressureFollowUp('campus', 7));
    expect(pickPressureFollowUp('ic', Number.NaN)).toBe(LEVEL_CALIBRATION_PROFILES.ic.pressureFollowUps[0]);

    const pickedSet = new Set(
      [0, 1, 2, 3, 4].map((seed) => pickPressureFollowUp('ic', seed)),
    );
    expect(pickedSet.size).toBe(LEVEL_CALIBRATION_PROFILES.ic.pressureFollowUps.length);
  });

  it('INDUSTRY_METAS 完整覆盖全部 20 个行业且无重复 ID', () => {
    const expectedIds = [
      'tech-internet',
      'ai-data',
      'healthcare',
      'education',
      'finance-accounting',
      'marketing',
      'hr',
      'manufacturing',
      'cross-border-trade',
      'admin-legal',
      'real-estate-property',
      'retail-service',
      'media-ops',
      'finance-ib',
      'supply-chain',
      'construction',
      'biopharma',
      'new-energy-auto',
      'consulting-ba',
      'gov-enterprise',
    ];
    expect(INDUSTRY_METAS).toHaveLength(20);
    expect(INDUSTRY_METAS.map((m) => m.industryId)).toEqual(expectedIds);
    expect(new Set(INDUSTRY_METAS.map((m) => m.industryId)).size).toBe(20);

    for (let i = 0; i < INDUSTRY_METAS.length; i++) {
      const meta = INDUSTRY_METAS[i]!;
      expect(meta.industryName.length).toBeGreaterThan(2);
      expect(meta.shortName.length).toBeGreaterThan(1);
      expect(meta.pitfallSummary.length).toBeGreaterThan(10);
      expect(getIndustryMeta(meta.industryId)).toBe(meta);
      if (i > 0) {
        expect(meta.sortWeight).toBeGreaterThan(INDUSTRY_METAS[i - 1]!.sortWeight);
      }
    }
  });

  it('类型守卫 isCareerLevel / isScriptTier / isRubricStatus 准确校验边界值', () => {
    expect(isCareerLevel('campus')).toBe(true);
    expect(isCareerLevel('manager')).toBe(false);
    expect(isScriptTier('pressure')).toBe(true);
    expect(isScriptTier('hard')).toBe(false);
    expect(isRubricStatus(null)).toBe(true);
    expect(isRubricStatus('unknown')).toBe(true);
    expect(isRubricStatus('medium')).toBe(false);
  });

  it('summarizeRole 正确压平岗位条目并生成小写 ⌘K 检索串', () => {
    const sampleRole: RoleCatalogEntry = {
      roleId: 'tech-backend-go',
      industryId: 'tech-internet',
      roleName: '后端开发工程师（Go）',
      aliases: ['Golang', '服务端研发'],
      summary: '负责高并发交易链路与微服务治理',
      tags: ['Go', '分布式', '高并发'],
      levels: ['campus', 'ic', 'senior'],
      corePitfalls: ['夸大 QPS 口径', '混淆个人与团队压测成果'],
      scripts: [
        {
          id: 'go-basic-01',
          tier: 'basic',
          question: '请拆解你独立负责的核心服务链路。',
          intent: '核查个人归属边界',
        },
        {
          id: 'go-pressure-01',
          tier: 'pressure',
          question: '流量翻三倍时哪一环先挂？',
          intent: '核查容量上限认知',
        },
      ],
    };

    const summary = summarizeRole(sampleRole);
    expect(summary.roleId).toBe('tech-backend-go');
    expect(summary.scriptCount).toBe(2);
    expect(summary.pitfallCount).toBe(2);
    expect(summary.aliases).toEqual(['Golang', '服务端研发']);
    expect(summary.searchText).toContain('golang');
    expect(summary.searchText).toContain('高并发');
  });

  it('validateIndustryShard 放行合法分片并精准拦截非法结构与跨行业错配', () => {
    const validShard: IndustryShard = {
      industryId: 'ai-data',
      industryName: '人工智能与数据科学',
      roles: [
        {
          roleId: 'ai-rag-engineer',
          industryId: 'ai-data',
          roleName: '大模型应用工程师',
          summary: '负责 RAG 检索与 Agent 编排落地',
          tags: ['LLM', 'RAG'],
          levels: ['ic', 'senior'],
          corePitfalls: ['只报离线评测不报线上延迟'],
          scripts: [
            {
              id: 'rag-01',
              tier: 'deep',
              question: '召回率提升后 P99 延迟增加了多少？',
              intent: '核查性能与效果权衡',
            },
          ],
        },
      ],
    };

    const okRes = validateIndustryShard(validShard);
    expect(okRes.ok).toBe(true);

    const badShard = {
      industryId: 'ai-data',
      industryName: '人工智能与数据科学',
      roles: [
        {
          roleId: 'dup-id',
          industryId: 'tech-internet', // 故意与分片不匹配
          roleName: '测试岗',
          summary: '摘要',
          tags: ['测试'],
          levels: ['invalid-level'],
          corePitfalls: ['雷点'],
          scripts: [
            { id: 's1', tier: 'invalid-tier', question: 'Q', intent: 'I' },
            { id: 's1', tier: 'basic', question: '', intent: 'I' },
          ],
        },
        {
          roleId: 'dup-id',
          industryId: 'ai-data',
          roleName: '重复岗位',
          summary: '摘要',
          tags: [],
          levels: ['ic'],
          corePitfalls: [],
          scripts: [],
        },
      ],
    };

    const badRes = validateIndustryShard(badShard);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.errors.some((e) => e.includes('does not match shard'))).toBe(true);
      expect(badRes.errors.some((e) => e.includes('CareerLevel'))).toBe(true);
      expect(badRes.errors.some((e) => e.includes('tier'))).toBe(true);
      expect(badRes.errors.some((e) => e.includes('duplicated'))).toBe(true);
    }
  });
});
