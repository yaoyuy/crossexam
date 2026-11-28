import { describe, expect, it } from 'vitest';
import {
  JD_RISK_CATEGORIES,
  JD_RISK_RULES,
  analyzeJdRisks,
} from '../src/jdRiskEngine.ts';

describe('8 类 JD 黑话与风险词典引擎（jdRiskEngine）', () => {
  it('内置规则覆盖全部 8 大类且总规则数 >= 60，ruleId 全局唯一', () => {
    expect(JD_RISK_CATEGORIES).toHaveLength(8);
    expect(JD_RISK_RULES.length).toBeGreaterThanOrEqual(60);

    const ruleIds = new Set(JD_RISK_RULES.map((r) => r.ruleId));
    expect(ruleIds.size).toBe(JD_RISK_RULES.length);

    for (const cat of JD_RISK_CATEGORIES) {
      const catRules = JD_RISK_RULES.filter((r) => r.category === cat);
      expect(catRules.length).toBeGreaterThanOrEqual(6);
    }
  });

  it('空白或健康透明的 JD 不触发误报，风险等级为 low', () => {
    expect(analyzeJdRisks('').summary.totalHits).toBe(0);
    const cleanJd =
      '岗位职责：负责电商交易后端 Go 服务开发与接口维护。任职要求：3年以上后端经验，熟悉 MySQL 与 Redis。福利：月薪 25k-32k 全额缴纳五险一金，双休，不鼓励加班。';
    const report = analyzeJdRisks(cleanJd);
    expect(report.hits).toHaveLength(0);
    expect(report.summary.riskLevel).toBe('low');
    expect(report.summary.riskScore).toBe(0);
  });

  it('否定排除词精准防误报：不鼓励加班 / 严禁加班 / 拒绝996 / 杜绝末位淘汰 / 非外包', () => {
    const antiTrapJd = [
      '我们公司文化透明：不鼓励加班，严禁加班，坚决拒绝996和大小周。',
      '薪酬方面绝不画饼，无试用期且试用期薪资不打折，公司直签非外包。',
      '绩效管理透明，拒绝末位淘汰，全额缴纳五险一金。',
    ].join('');

    const report = analyzeJdRisks(antiTrapJd);
    expect(report.hits).toHaveLength(0);
    expect(report.summary.totalHits).toBe(0);
  });

  it('同一 JD 中混合否定句与真实风险句时，仅拦截真实风险', () => {
    const mixedJd =
      '公司不鼓励加班，但需要接受大小周，并且薪酬面议，还要完成领导交办的其他工作。';
    const report = analyzeJdRisks(mixedJd);
    const matchedTexts = report.hits.map((h) => h.matchedText);
    expect(matchedTexts).toContain('大小周');
    expect(matchedTexts).toContain('薪酬面议');
    expect(matchedTexts).toContain('完成领导交办的其他工作');
    expect(matchedTexts.some((t) => t.includes('加班'))).toBe(false);
  });

  it('精准命中第 1 类（薪资画饼）与第 2 类（隐性加班）', () => {
    const jd = '待遇富有竞争力，底薪+高额提成，提供期权激励。弹性工作制，抗压能力强，接受项目期加班，晚9点后打车报销。';
    const report = analyzeJdRisks(jd);
    expect(report.summary.categoryCounts['salary-pie']).toBeGreaterThanOrEqual(3);
    expect(report.summary.categoryCounts['hidden-overtime']).toBeGreaterThanOrEqual(3);
    expect(report.summary.highCount).toBeGreaterThanOrEqual(4);
  });

  it('精准命中第 3 类（职责无边界）与第 4 类（组织动荡）', () => {
    const jd = '急招全能型人才，打破岗位边界，兼顾前端和测试，能接受频繁出差。团队正在重组，需拥抱变化，扁平化管理。';
    const report = analyzeJdRisks(jd);
    expect(report.summary.categoryCounts['unbounded-scope']).toBeGreaterThanOrEqual(3);
    expect(report.summary.categoryCounts['org-turbulence']).toBeGreaterThanOrEqual(3);
  });

  it('精准命中第 5 类（试用期陷阱）与第 6 类（末位淘汰）', () => {
    const jd = '无薪试岗3天，试用期6个月且试用期80%，转正后再缴纳社保，签第三方人力劳务合同。实行末位淘汰与赛马机制，连续2个月不达标辞退。';
    const report = analyzeJdRisks(jd);
    expect(report.summary.categoryCounts['probation-trap']).toBeGreaterThanOrEqual(4);
    expect(report.summary.categoryCounts['forced-ranking']).toBeGreaterThanOrEqual(3);
    expect(report.summary.riskLevel).toBe('critical');
  });

  it('精准命中第 7 类（合规福利缩水）与第 8 类（工具人定位）', () => {
    const jd = '按最低基数缴纳社保，次月25日发薪，自备电脑办公，签署保密及竞业协议。要求强执行力、纯执行、按模板严格执行，不用懂业务。';
    const report = analyzeJdRisks(jd);
    expect(report.summary.categoryCounts['benefit-shrink']).toBeGreaterThanOrEqual(4);
    expect(report.summary.categoryCounts['tool-person']).toBeGreaterThanOrEqual(3);
  });

  it('每条命中的起止偏移严格对应原文切片，且包含大白话解释与反问话术', () => {
    const jd = '急招后端开发，大小周，试用期打8折，需要完成上级交办的其他任务。';
    const report = analyzeJdRisks(jd);
    expect(report.hits.length).toBeGreaterThanOrEqual(4);

    for (let i = 0; i < report.hits.length; i++) {
      const hit = report.hits[i]!;
      expect(jd.slice(hit.start, hit.end)).toBe(hit.matchedText);
      expect(hit.plainMeaning.length).toBeGreaterThan(8);
      expect(hit.counterQuestion.length).toBeGreaterThan(8);
      expect(['high', 'medium']).toContain(hit.severity);
      if (i > 0) {
        expect(hit.start).toBeGreaterThanOrEqual(report.hits[i - 1]!.start);
      }
    }
  });

  it('summary.topCategories 按命中频次降序排列', () => {
    const jd = '弹性工作，大小周，抗压能力强，狼性文化，薪酬面议。';
    const report = analyzeJdRisks(jd);
    expect(report.summary.topCategories[0]).toBe('hidden-overtime');
    expect(report.summary.topCategories).toContain('salary-pie');
  });

  it('重复命中同一规则词条时分别返回独立偏移区间，不漏检', () => {
    const jd = '岗位一：弹性工作制。岗位二：弹性工作制。';
    const report = analyzeJdRisks(jd);
    const ot01 = report.hits.filter((h) => h.ruleId === 'OT-01');
    expect(ot01).toHaveLength(2);
    expect(ot01[0]!.start).toBeLessThan(ot01[1]!.start);
  });

  it('仅命中 1 条中危条款时风险等级为 low，2 条高危达到 high', () => {
    const oneMed = analyzeJdRisks('团队氛围活泼，团建丰富。');
    expect(oneMed.summary.mediumCount).toBe(1);
    expect(oneMed.summary.riskLevel).toBe('low');

    const twoHigh = analyzeJdRisks('薪酬面议，实行大小周。');
    expect(twoHigh.summary.highCount).toBe(2);
    expect(twoHigh.summary.riskLevel).toBe('high');
  });
});
