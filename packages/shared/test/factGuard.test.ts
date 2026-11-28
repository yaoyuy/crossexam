import { describe, expect, it } from 'vitest';
import {
  auditResumeFacts,
  extractMetrics,
  extractSubjectScope,
  normalizeMetric,
} from '../src/factGuard.ts';

describe('指标主语防偷换 + 双语数值/单位等价换算护栏（factGuard）', () => {
  it('normalizeMetric 准确归一化 1.2万 ↔ 12,000 ↔ 12k', () => {
    const a = normalizeMetric('1.2万');
    const b = normalizeMetric('12,000');
    const c = normalizeMetric('12k');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(c).not.toBeNull();
    expect(a!.value).toBe(12000);
    expect(b!.value).toBe(12000);
    expect(c!.value).toBe(12000);
    expect(a!.canonicalUnit).toBe('count');
    expect(b!.canonicalUnit).toBe('count');
    expect(c!.canonicalUnit).toBe('count');
  });

  it('normalizeMetric 准确归一化 0.5s ↔ 500ms、35% ↔ 0.35、100万 ↔ 1M', () => {
    expect(normalizeMetric('0.5s')?.value).toBe(500);
    expect(normalizeMetric('500ms')?.value).toBe(500);
    expect(normalizeMetric('0.5s')?.canonicalUnit).toBe('ms');
    expect(normalizeMetric('500ms')?.canonicalUnit).toBe('ms');

    expect(normalizeMetric('35%')?.value).toBe(0.35);
    expect(normalizeMetric('0.35')?.value).toBe(0.35);
    expect(normalizeMetric('35%')?.canonicalUnit).toBe('ratio');
    expect(normalizeMetric('0.35')?.canonicalUnit).toBe('ratio');

    expect(normalizeMetric('100万')?.value).toBe(1_000_000);
    expect(normalizeMetric('1M')?.value).toBe(1_000_000);
    expect(normalizeMetric('100万')?.canonicalUnit).toBe('count');
    expect(normalizeMetric('1M')?.canonicalUnit).toBe('count');
  });

  it('normalizeMetric 支持货币、倍数、容量单位并拒绝非数值输入', () => {
    expect(normalizeMetric('¥10万')?.value).toBe(100000);
    expect(normalizeMetric('10万元')?.canonicalUnit).toBe('currency_cny');
    expect(normalizeMetric('12倍')?.canonicalUnit).toBe('multiplier');
    expect(normalizeMetric('12x')?.value).toBe(12);
    expect(normalizeMetric('2GB')?.canonicalUnit).toBe('bytes');
    expect(normalizeMetric('无数字文本')).toBeNull();
  });

  it('extractSubjectScope 准确区分 self / team / org / unknown', () => {
    expect(extractSubjectScope('我独立设计并落地了支付网关').scope).toBe('self');
    expect(extractSubjectScope('本人主导了推荐召回链路重构').scope).toBe('self');
    expect(extractSubjectScope('协助团队完成了数据中台迁移').scope).toBe('team');
    expect(extractSubjectScope('参与负责核心订单模块开发').scope).toBe('team');
    expect(extractSubjectScope('小组共同交付了风控平台').scope).toBe('team');
    expect(extractSubjectScope('全站大盘转化率同比提升 12%').scope).toBe('org');
    expect(extractSubjectScope('公司整体营收突破 1 亿元').scope).toBe('org');
    expect(extractSubjectScope('使用了 Redis 与 Kafka').scope).toBe('unknown');
  });

  it('放行双语等价单位改写，并记录 equivalentRewrites', () => {
    const source = '我独立优化了搜索服务，日均处理 1.2万 次请求，平均耗时 0.5s，点击率达 35%，累计覆盖 100万 用户。';
    const target = '我独立重构了搜索服务，日均承接 12k 请求，平均延迟 500ms，点击率 0.35，累计服务 1M 用户。';

    const res = auditResumeFacts(source, target);
    expect(res.passed).toBe(true);
    expect(res.violations).toHaveLength(0);
    expect(res.equivalentRewrites).toHaveLength(4);
    expect(res.equivalentRewrites.map((r) => `${r.source}->${r.target}`)).toEqual([
      '1.2万->12k',
      '0.5s->500ms',
      '35%->0.35',
      '100万->1M',
    ]);
  });

  it('精准拦截 team -> self 主语向上越权', () => {
    const source = '协助团队完成风控引擎升级，拦截准确率提升 15%。';
    const target = '我独立主导完成风控引擎升级，拦截准确率提升 15%。';

    const res = auditResumeFacts(source, target);
    expect(res.passed).toBe(false);
    expect(res.sourceScope.scope).toBe('team');
    expect(res.targetScope.scope).toBe('self');
    expect(res.violations.some((v) => v.kind === 'scope-escalation')).toBe(true);
  });

  it('精准拦截 org -> self 主语向上越权', () => {
    const source = '部门整体大盘 GMV 增长 20%。';
    const target = '本人独立负责驱动 GMV 增长 20%。';

    const res = auditResumeFacts(source, target);
    expect(res.passed).toBe(false);
    expect(res.sourceScope.scope).toBe('org');
    expect(res.targetScope.scope).toBe('self');
    expect(res.violations[0]!.kind).toBe('scope-escalation');
  });

  it('精准拦截延迟/量级夸大（500ms -> 50ms、1.2万 -> 12万）', () => {
    const latencyAudit = auditResumeFacts(
      '我独立优化查询接口，耗时控制在 500ms。',
      '我独立优化查询接口，耗时控制在 50ms。',
    );
    expect(latencyAudit.passed).toBe(false);
    expect(latencyAudit.violations.some((v) => v.kind === 'magnitude-inflation')).toBe(true);

    const scaleAudit = auditResumeFacts(
      '我负责活动页开发，日活达到 1.2万。',
      '我负责活动页开发，日活达到 12万。',
    );
    expect(scaleAudit.passed).toBe(false);
    expect(scaleAudit.violations.some((v) => v.kind === 'magnitude-inflation')).toBe(true);
  });

  it('精准拦截单位偷换（12% -> 12倍）', () => {
    const res = auditResumeFacts(
      '我独立优化了推荐排序，转化率提升 12%。',
      '我独立优化了推荐排序，转化率提升 12倍。',
    );
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.kind === 'unit-mutation')).toBe(true);
  });

  it('精准拦截无中生有的新增量化指标', () => {
    const res = auditResumeFacts(
      '我独立维护了内部审批系统日常迭代。',
      '我独立维护了内部审批系统，审批效率提升 60%。',
    );
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => v.kind === 'ungrounded-metric')).toBe(true);
  });

  it('extractMetrics 自动过滤年份、日期、版本号与 P99 标识，避免误报', () => {
    const metrics = extractMetrics('2024年5月上线 v2.0 版本，P99 耗时 500ms。');
    expect(metrics).toHaveLength(1);
    expect(metrics[0]!.raw).toBe('500ms');
  });

  it('同等归属且千分位等价改写（12,000 ↔ 1.2万）顺利放行', () => {
    const res = auditResumeFacts(
      '团队共同维护日均 12,000 单的履约系统。',
      '协助团队维护日均 1.2万 单的履约系统。',
    );
    expect(res.passed).toBe(true);
    expect(res.violations).toHaveLength(0);
    expect(res.equivalentRewrites[0]!.value).toBe(12000);
  });

  it('同时发生主语越权与数值夸大时一次性报告全部违规项', () => {
    const res = auditResumeFacts(
      '协助团队优化结算任务，延迟 500ms。',
      '我独立主导优化结算任务，延迟 50ms。',
    );
    expect(res.passed).toBe(false);
    const kinds = res.violations.map((v) => v.kind);
    expect(kinds).toContain('scope-escalation');
    expect(kinds).toContain('magnitude-inflation');
  });

  it('self -> team 谦虚降格改写不触发主语越权拦截', () => {
    const res = auditResumeFacts(
      '我独立完成数据清洗流水线，日处理 100万 条记录。',
      '与团队共同维护数据清洗流水线，日处理 1M 条记录。',
    );
    expect(res.passed).toBe(true);
    expect(res.violations).toHaveLength(0);
  });
});
