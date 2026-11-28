import { describe, expect, it } from 'vitest';
import { evaluateDiscreteRubric, splitSentences } from '../src/discreteRubric.ts';

describe('离散三维 Rubric 评估引擎（discreteRubric）', () => {
  it('splitSentences 按中文标点与换行切句，且不误切小数点与版本号', () => {
    const text = '我独立重构了 v2.0 订单服务，耗时从 0.5s 降到 0.12s！随后上线灰度 7 天；效果稳定。';
    const spans = splitSentences(text);
    expect(spans).toHaveLength(3);
    expect(spans[0]!.text).toBe('我独立重构了 v2.0 订单服务，耗时从 0.5s 降到 0.12s！');
    expect(spans[1]!.text).toBe('随后上线灰度 7 天；');
    expect(spans[2]!.text).toBe('效果稳定。');

    for (const s of spans) {
      expect(text.slice(s.start, s.end)).toBe(s.text);
    }
  });

  it('空回答三维均为 null，evidenceSpan 为 null，得分为 0', () => {
    const res = evaluateDiscreteRubric('   ', '负责核心支付网关重构');
    expect(res.sentences).toHaveLength(0);
    expect(res.ownershipD.status).toBeNull();
    expect(res.evidenceE.status).toBeNull();
    expect(res.tradeoffL.status).toBeNull();
    expect(res.ownershipD.evidenceSpan).toBeNull();
    expect(res.evidenceE.evidenceSpan).toBeNull();
    expect(res.tradeoffL.evidenceSpan).toBeNull();
    expect(res.weightedScore).toBe(0);
    expect(res.passed).toBe(false);
    expect(res.ownershipD.suggestion).toContain('负责核心支付网关重构');
  });

  it('严格区分完全未提及(null)与提了模糊结论但缺口径(unknown)', () => {
    const noMention = evaluateDiscreteRubric('这个模块用的是 Redis 缓存和消息队列。');
    expect(noMention.evidenceE.status).toBeNull();
    expect(noMention.tradeoffL.status).toBeNull();

    const vagueClaim = evaluateDiscreteRubric(
      '我主导了整个项目。上线后性能显著提升，获得了业务方一致好评。过程中我们也做了技术选型和复盘。',
    );
    expect(vagueClaim.ownershipD.status).toBe('unknown');
    expect(vagueClaim.evidenceE.status).toBe('unknown');
    expect(vagueClaim.tradeoffL.status).toBe('unknown');
    expect(vagueClaim.evidenceE.evidenceSpan).not.toBeNull();
    expect(vagueClaim.evidenceE.evidenceSpan!.quote).toContain('显著提升');
  });

  it('集体归属/协助表述判为 weak，个人独立边界表述判为 strong', () => {
    const teamOnly = evaluateDiscreteRubric('我们团队一起协助完成了后台重构，按时上线了。');
    expect(teamOnly.ownershipD.status).toBe('weak');
    expect(teamOnly.evidenceE.status).toBe('weak');

    const strongSelf = evaluateDiscreteRubric(
      '我独立设计并实现了异步落盘模块，另外两位同事负责前端页面联调。',
    );
    expect(strongSelf.ownershipD.status).toBe('strong');
    expect(strongSelf.ownershipD.evidenceSpan).not.toBeNull();
    expect(strongSelf.ownershipD.evidenceSpan!.sentenceIndex).toBe(0);
  });

  it('有量化数字但缺基线/对照组判为 partial，有基线与验证口径判为 strong', () => {
    const partialE = evaluateDiscreteRubric('我独立编写了缓存预热脚本，接口响应提升 30%。');
    expect(partialE.evidenceE.status).toBe('partial');
    expect(partialE.evidenceE.suggestion).toContain('基线');

    const strongE = evaluateDiscreteRubric(
      '我独立编写了缓存预热脚本，通过全量压测与连续 14 天埋点观测，P99 耗时从 480ms 降到 140ms。',
    );
    expect(strongE.evidenceE.status).toBe('strong');
    expect(strongE.evidenceE.evidenceSpan!.quote).toContain('480ms');
  });

  it('取舍维度：空泛断言判 weak，单边理由判 partial，完整对比+约束+代价判 strong', () => {
    const weakL = evaluateDiscreteRubric('这个架构就是最优方案，没有明显缺点。');
    expect(weakL.tradeoffL.status).toBe('weak');

    const partialL = evaluateDiscreteRubric('因为排期紧张，所以没有做复杂的异步拆分。');
    expect(partialL.tradeoffL.status).toBe('partial');

    const strongL = evaluateDiscreteRubric(
      '我们对比了方案 A（本地缓存）和方案 B（集中式 Redis），考虑到内存成本与跨节点一致性约束选择了方案 B，但也接受了多一次网络 RTT 的代价，若后续 QPS 超过 5 万需要引入二级缓存。',
    );
    expect(strongL.tradeoffL.status).toBe('strong');
    expect(strongL.tradeoffL.evidenceSpan).not.toBeNull();
  });

  it('完整高质量回答三维均达 strong，三档职级均可 100 分通过', () => {
    const answer = [
      '我独立设计并落地了订单防重与幂等校验链路，团队其他同事负责上游网关接入。',
      '通过上线前压测与上线后连续 30 天埋点对比，重复扣款率从 0.8% 降到 0.02%，P99 耗时从 420ms 压到 160ms。',
      '当时对比了数据库唯一索引和分布式锁两种备选方案，因为高并发锁竞争成本高而选择了状态机加唯一索引，但也接受了写放大代价，如果后续单表超过 2 亿行需要按用户分库分表。',
    ].join('');

    for (const level of ['campus', 'ic', 'senior'] as const) {
      const res = evaluateDiscreteRubric(answer, '主导订单幂等重构', level);
      expect(res.ownershipD.status).toBe('strong');
      expect(res.evidenceE.status).toBe('strong');
      expect(res.tradeoffL.status).toBe('strong');
      expect(res.weightedScore).toBe(100);
      expect(res.passed).toBe(true);
    }
  });

  it('不同职级标尺对同一临界回答产生差异化的加权分与通过判定', () => {
    // 归属 strong (100)，证据 partial (65)，取舍 null (0)
    // campus: 100*0.40 + 65*0.35 + 0*0.25 = 62.75 -> 63 (<65)
    // 如果取舍为 partial (65):
    // campus: 100*0.40 + 65*0.35 + 65*0.25 = 79 >= 65 (pass)
    // senior: 100*0.25 + 65*0.35 + 65*0.40 = 73.75 -> 74 (<80 fail)
    const borderlineAnswer =
      '我独立开发了报表导出引擎，导出耗时减少 40%。因为排期紧所以先做了同步流式导出。';
    const campusRes = evaluateDiscreteRubric(borderlineAnswer, undefined, 'campus');
    const seniorRes = evaluateDiscreteRubric(borderlineAnswer, undefined, 'senior');

    expect(campusRes.ownershipD.status).toBe('strong');
    expect(campusRes.evidenceE.status).toBe('partial');
    expect(campusRes.tradeoffL.status).toBe('partial');
    expect(campusRes.weightedScore).toBeGreaterThan(seniorRes.weightedScore);
    expect(campusRes.passed).toBe(true);
    expect(seniorRes.passed).toBe(false);
  });

  it('evidenceSpan 偏移量严格对应原文本中的切分句子', () => {
    const answer = '背景略过。我参与了核心推荐接口开发，转化率提升 15%。未来如果流量继续增长会遇到单机瓶颈。';
    const res = evaluateDiscreteRubric(answer);
    for (const dim of [res.ownershipD, res.evidenceE, res.tradeoffL]) {
      if (dim.evidenceSpan) {
        expect(answer.slice(dim.evidenceSpan.start, dim.evidenceSpan.end)).toBe(
          dim.evidenceSpan.quote,
        );
      }
    }
  });

  it('跨句凑齐备选对比 + 约束理由 + 边界代价时 tradeoffL 同样晋升为 strong', () => {
    const answer = [
      '我独立重构了检索排序模块。',
      '当时调研了 ES 和自研倒排索引两种方案。',
      '因为机器内存预算受限，最终选择了自研倒排索引。',
      '代价是运维复杂度上升，若索引规模超过 5000 万条需再拆片。',
    ].join('');
    const res = evaluateDiscreteRubric(answer);
    expect(res.tradeoffL.status).toBe('strong');
    expect(res.tradeoffL.evidenceSpan).not.toBeNull();
  });

  it('splitSentences 支持多行换行与连续感叹号/问号而不产生空句', () => {
    const text = '第一句在这里！！\n\n第二句呢？？\r\n第三句收尾';
    const spans = splitSentences(text);
    expect(spans).toHaveLength(3);
    expect(spans[0]!.text).toBe('第一句在这里！！');
    expect(spans[1]!.text).toBe('第二句呢？？');
    expect(spans[2]!.text).toBe('第三句收尾');
  });
});
