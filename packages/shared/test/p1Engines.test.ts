import { describe, expect, it } from 'vitest';
import {
  CUSTOM_BANK_JSON_TEMPLATE,
  CUSTOM_BANK_MD_TEMPLATE,
  buildDrillQueue,
  checkBranchesBehind,
  computeDrillPriority,
  computeResumeHash,
  createResumeDag,
  evaluateCompanyJob,
  evaluateDiscreteRubric,
  extractJdKeywords,
  parseBulkJdInput,
  parseMarkdownBank,
  serializeBankToMarkdown,
  syncBranchToMaster,
  upsertWeaknessFromRubric,
  validateCustomBankJson,
  type CustomBankRole,
  type ResumeDagState,
  type WeaknessRecord,
} from '../src/index.ts';

describe('bankCodec — 自定义题库 JSON / Markdown 双向编解码', () => {
  it('1. 完整解析标准 Markdown 样板且零告警', () => {
    const res = parseMarkdownBank(CUSTOM_BANK_MD_TEMPLATE);
    expect(res.warnings).toEqual([]);
    expect(res.roles).toHaveLength(2);
    expect(res.roles[0]?.roleName).toBe('后端开发工程师（Go）');
    expect(res.roles[0]?.scripts.map((s) => s.tier)).toEqual([
      'basic',
      'basic',
      'deep',
      'deep',
      'pressure',
    ]);
    expect(res.roles[1]?.roleName).toBe('AI 应用工程师');
    expect(res.roles[1]?.scripts).toHaveLength(3);
  });

  it('2. Markdown 序列化与反序列化双向往返一致（含缩进追问）', () => {
    const original: CustomBankRole[] = [
      {
        id: 'custom-role-01',
        roleName: '前端架构师',
        scripts: [
          {
            id: 'custom-role-01-basic-01',
            tier: 'basic',
            question: '请说明你在微前端改造中独立负责的模块边界？',
            followUps: ['基座与应用间状态隔离如何处理？'],
          },
          {
            id: 'custom-role-01-deep-01',
            tier: 'deep',
            question: '为什么选择 Qiankun 而不是 Module Federation？',
          },
          {
            id: 'custom-role-01-pressure-01',
            tier: 'pressure',
            question: '首屏性能提升是否只是因为移除了旧版埋点 SDK？',
          },
        ],
      },
    ];

    const md = serializeBankToMarkdown(original);
    const reparsed = parseMarkdownBank(md);
    expect(reparsed.warnings).toEqual([]);
    expect(reparsed.roles).toHaveLength(1);
    expect(reparsed.roles[0]?.roleName).toBe('前端架构师');
    expect(reparsed.roles[0]?.scripts).toHaveLength(3);
    expect(reparsed.roles[0]?.scripts[0]?.followUps).toEqual(['基座与应用间状态隔离如何处理？']);
    expect(reparsed.roles[0]?.scripts[2]?.tier).toBe('pressure');
  });

  it('3. 空 Markdown 输入返回空数组与告警', () => {
    const res = parseMarkdownBank('   \n\t  ');
    expect(res.roles).toEqual([]);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('4. 话术或层级出现在 ## 岗位名 之前时产生告警并跳过', () => {
    const md = `### 基础必问\n- 无归属岗位的孤立话术\n\n## 测试开发\n### 基础必问\n- 有效问题`;
    const res = parseMarkdownBank(md);
    expect(res.roles).toHaveLength(1);
    expect(res.roles[0]?.scripts).toHaveLength(1);
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('5. 未声明 ### 层级直接写话术时告警并默认归入 basic', () => {
    const md = `## 数据分析师\n- 请说明你搭建指标体系的统计口径？`;
    const res = parseMarkdownBank(md);
    expect(res.roles).toHaveLength(1);
    expect(res.roles[0]?.scripts[0]?.tier).toBe('basic');
    expect(res.warnings.some((w) => w.includes('默认归入'))).toBe(true);
  });

  it('6. 无法识别的 ### 层级标题告警并回退为 basic', () => {
    const md = `## 产品经理\n### 随堂加试\n- 如何衡量新功能的净留存增量？`;
    const res = parseMarkdownBank(md);
    expect(res.roles[0]?.scripts[0]?.tier).toBe('basic');
    expect(res.warnings.some((w) => w.includes('无法识别的层级标题'))).toBe(true);
  });

  it('7. 重复岗位自动合并，重复话术自动去重并告警', () => {
    const md = `## Java 后端\n### 基础必问\n- GC 调优参数怎么定？\n- GC 调优参数怎么定？\n## Java 后端\n### 深挖追问\n- 线程池拒绝策略如何选型？`;
    const res = parseMarkdownBank(md);
    expect(res.roles).toHaveLength(1);
    expect(res.roles[0]?.scripts).toHaveLength(2);
    expect(res.warnings.some((w) => w.includes('重复岗位'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('去重'))).toBe(true);
  });

  it('8. 空话术岗位被过滤并输出告警', () => {
    const md = `## 空壳岗位\n### 基础必问\n\n## 有效岗位\n### 压力质询\n- 为什么离职？`;
    const res = parseMarkdownBank(md);
    expect(res.roles).toHaveLength(1);
    expect(res.roles[0]?.roleName).toBe('有效岗位');
    expect(res.warnings.some((w) => w.includes('空壳岗位'))).toBe(true);
  });

  it('9. validateCustomBankJson 校验标准 JSON 样板字符串通过', () => {
    const res = validateCustomBankJson(CUSTOM_BANK_JSON_TEMPLATE);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.roles).toHaveLength(1);
      expect(res.roles[0]?.scripts).toHaveLength(3);
      expect(res.warnings).toEqual([]);
    }
  });

  it('10. validateCustomBankJson 支持纯数组、中文层级归一化与确定性 ID 补全', () => {
    const res = validateCustomBankJson([
      {
        roleName: '算法工程师',
        scripts: [
          { tier: '深挖追问', question: '特征穿越问题如何在线下排查？' },
          { tier: '压力质询', question: 'AUC 提升 0.3% 线上转化为什么没涨？' },
        ],
      },
    ]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.roles[0]?.id).toBe('custom-role-01');
      expect(res.roles[0]?.scripts[0]?.tier).toBe('deep');
      expect(res.roles[0]?.scripts[1]?.tier).toBe('pressure');
      expect(res.warnings).toHaveLength(2);
    }
  });

  it('11. validateCustomBankJson 拒绝非法 JSON、空数组与缺字段结构', () => {
    expect(validateCustomBankJson('{bad json').ok).toBe(false);
    expect(validateCustomBankJson([]).ok).toBe(false);
    expect(validateCustomBankJson({ foo: 'bar' }).ok).toBe(false);
    const badField = validateCustomBankJson([
      { roleName: '', scripts: [{ tier: 'invalid', question: '' }] },
    ]);
    expect(badField.ok).toBe(false);
    if (!badField.ok) {
      expect(badField.errors.length).toBeGreaterThan(0);
    }
  });
});

describe('resumeDag — DAG 主干与一岗一版落后同步', () => {
  it('12. computeResumeHash 返回确定性 16 位十六进制 FNV-1a 64-bit 哈希', () => {
    const h1 = computeResumeHash('负责高并发订单网关重构，P99 降低 40%');
    const h2 = computeResumeHash('负责高并发订单网关重构，P99 降低 40%');
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
  });

  it('13. computeResumeHash 归一化空白字符与换行符，不影响语义一致文本', () => {
    const a = '项目经历\n我独立设计了缓存层。\n\n结果：P99 降至 25ms。';
    const b = '  项目经历  \r\n我独立设计了缓存层。\t\r\n\r\n\r\n结果：P99　降至   25ms。  ';
    expect(computeResumeHash(a)).toBe(computeResumeHash(b));
  });

  it('14. computeResumeHash 对语义微小变更敏感', () => {
    const h1 = computeResumeHash('P99 从 120ms 降至 35ms');
    const h2 = computeResumeHash('P99 从 120ms 降至 36ms');
    expect(h1).not.toBe(h2);
  });

  it('15. 所有分支与主干哈希一致时 behindCount 为 0', () => {
    const master = '个人简介：全栈工程师\n项目A：订单系统重构';
    const dag = createResumeDag(master, '2026-05-01T00:00:00Z');
    dag.branches.push({
      id: 'br-1',
      companyName: '字节跳动',
      roleTitle: '后端开发',
      baseMasterHash: dag.masterHash,
      branchText: master,
      updatedAt: '2026-05-01T01:00:00Z',
    });

    const report = checkBranchesBehind(dag);
    expect(report.behindCount).toBe(0);
    expect(report.branches[0]?.behind).toBe(false);
    expect(report.branches[0]?.diff.summaryText).toBe('已与主干同步');
  });

  it('16. 主干更新后精准识别落后分支总数与状态', () => {
    const v1 = '个人简介：Go 后端工程师\n项目A：高并发网关，QPS 1万';
    const v1Hash = computeResumeHash(v1);
    const v2 = '个人简介：Go 后端工程师\n项目A：高并发网关，QPS 提升至 3万\n项目B：新增 AI RAG 检索服务';
    const v2Hash = computeResumeHash(v2);

    const dag: ResumeDagState = {
      masterText: v2,
      masterHash: v2Hash,
      masterUpdatedAt: '2026-05-02T00:00:00Z',
      branches: [
        {
          id: 'br-old',
          companyName: '腾讯',
          roleTitle: '后台开发',
          baseMasterHash: v1Hash,
          branchText: v1,
          updatedAt: '2026-05-01T00:00:00Z',
        },
        {
          id: 'br-new',
          companyName: '阿里',
          roleTitle: '基础架构',
          baseMasterHash: v2Hash,
          branchText: v2,
          updatedAt: '2026-05-02T01:00:00Z',
        },
      ],
    };

    const report = checkBranchesBehind(dag);
    expect(report.totalBranches).toBe(2);
    expect(report.behindCount).toBe(1);
    expect(report.branches[0]?.behind).toBe(true);
    expect(report.branches[1]?.behind).toBe(false);
  });

  it('17. 落后分支准确生成新增段落与变更段落摘要', () => {
    const oldMaster = '核心技能：TypeScript、Node.js\n项目一：搭建企业级工单系统，日处理 5000 单';
    const newMaster =
      '核心技能：TypeScript、Node.js\n项目一：搭建企业级工单系统，日处理 15000 单，P99 降低 60%\n项目二：主导多智能体面试沙盘底座研发';

    const dag: ResumeDagState = {
      masterText: newMaster,
      masterHash: computeResumeHash(newMaster),
      masterUpdatedAt: '2026-05-03T00:00:00Z',
      branches: [
        {
          id: 'br-1',
          companyName: '美团',
          roleTitle: '全栈开发',
          baseMasterHash: computeResumeHash(oldMaster),
          branchText: `${oldMaster}\n针对美团定制：强调本地生活履约经验`,
          updatedAt: '2026-05-01T00:00:00Z',
        },
      ],
    };

    const report = checkBranchesBehind(dag);
    const diff = report.branches[0]!.diff;
    expect(diff.addedParagraphs).toContain('项目二：主导多智能体面试沙盘底座研发');
    expect(diff.changedParagraphs.some((p) => p.includes('15000 单'))).toBe(true);
    expect(diff.removedParagraphs.some((p) => p.includes('针对美团定制'))).toBe(true);
    expect(diff.summaryText).toContain('主干新增 1 段');
    expect(diff.summaryText).toContain('主干变更 1 段');
  });

  it('18. syncBranchToMaster 默认 merge 模式保留分支定制并同步最新主干哈希', () => {
    const v1 = '技能：Go、Redis';
    const v2 = '技能：Go、Redis\n新增：独立搭建 Kafka 削峰链路';
    const dag: ResumeDagState = {
      masterText: v2,
      masterHash: computeResumeHash(v2),
      masterUpdatedAt: '2026-05-02T00:00:00Z',
      branches: [
        {
          id: 'br-a',
          companyName: '快手',
          roleTitle: 'Go 开发',
          baseMasterHash: computeResumeHash(v1),
          branchText: `${v1}\n快手定制：熟悉短视频推荐链路`,
          updatedAt: '2026-05-01T00:00:00Z',
        },
      ],
    };

    const synced = syncBranchToMaster(dag, 'br-a', { now: '2026-05-03T08:00:00Z' });
    expect(checkBranchesBehind(synced).behindCount).toBe(0);
    expect(synced.branches[0]?.branchText).toContain('快手定制：熟悉短视频推荐链路');
    expect(synced.branches[0]?.branchText).toContain('独立搭建 Kafka 削峰链路');
    expect(synced.branches[0]?.updatedAt).toBe('2026-05-03T08:00:00Z');
  });

  it('19. syncBranchToMaster overwrite 模式用主干全文覆盖且保持不可变性', () => {
    const v1 = '旧版本';
    const v2 = '全新主干版本';
    const dag: ResumeDagState = {
      masterText: v2,
      masterHash: computeResumeHash(v2),
      masterUpdatedAt: '2026-05-02T00:00:00Z',
      branches: [
        {
          id: 'br-a',
          companyName: '小红书',
          roleTitle: '前端开发',
          baseMasterHash: computeResumeHash(v1),
          branchText: '旧分支自定义',
          updatedAt: '2026-05-01T00:00:00Z',
        },
      ],
    };

    const synced = syncBranchToMaster(dag, 'br-a', { mode: 'overwrite' });
    expect(synced.branches[0]?.branchText).toBe(v2);
    expect(dag.branches[0]?.branchText).toBe('旧分支自定义');
  });

  it('20. syncBranchToMaster 传入不存在的 branchId 时安全无副作用', () => {
    const dag = createResumeDag('主干内容', '2026-05-01T00:00:00Z');
    const synced = syncBranchToMaster(dag, 'non-existent');
    expect(synced.branches).toEqual([]);
    expect(synced.masterHash).toBe(dag.masterHash);
  });
});

describe('companyBoard — 批量 JD 解析与目标公司岗位评估', () => {
  it('21. parseBulkJdInput 自动识别 JSON 数组格式', () => {
    const json = JSON.stringify([
      { title: '后端工程师', jdText: '熟悉 Go、Redis、微服务架构设计' },
      { roleTitle: '前端工程师', jd: '精通 React、TypeScript、前端工程化' },
    ]);
    const list = parseBulkJdInput(json);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({ title: '后端工程师', jdText: '熟悉 Go、Redis、微服务架构设计' });
    expect(list[1]).toEqual({ title: '前端工程师', jdText: '精通 React、TypeScript、前端工程化' });
  });

  it('22. parseBulkJdInput 自动识别包含 jobs 字段的 JSON 对象', () => {
    const json = JSON.stringify({
      jobs: [{ name: 'AI 工程师', description: '负责 LLM 与 RAG 检索增强系统落地' }],
    });
    const list = parseBulkJdInput(json);
    expect(list).toHaveLength(1);
    expect(list[0]?.title).toBe('AI 工程师');
  });

  it('23. parseBulkJdInput 自动识别简易 CSV（含表头跳过与引号内逗号转义）', () => {
    const csv = `岗位名,JD内容\n高级前端,"熟悉 React, TypeScript, 前端工程化"\n后端开发,"精通 Go, Kafka, 高并发架构"`;
    const list = parseBulkJdInput(csv);
    expect(list).toHaveLength(2);
    expect(list[0]?.title).toBe('高级前端');
    expect(list[0]?.jdText).toContain('React, TypeScript');
    expect(list[1]?.title).toBe('后端开发');
  });

  it('24. parseBulkJdInput 自动识别 ## 岗位名 分隔的多份纯文本 JD', () => {
    const md = `## 算法工程师\n负责推荐系统与深度学习排序模型优化。\n\n## 数据开发\n精通 SQL、数据仓库建模与分布式计算。`;
    const list = parseBulkJdInput(md);
    expect(list).toHaveLength(2);
    expect(list[0]?.title).toBe('算法工程师');
    expect(list[1]?.title).toBe('数据开发');
    expect(list[1]?.jdText).toContain('数据仓库');
  });

  it('25. parseBulkJdInput 自动识别 --- 分隔的多份纯文本 JD', () => {
    const text = `岗位：测试开发工程师\n熟悉自动化测试、Python、CI/CD。\n---\n运维工程师\n熟悉 Docker、Kubernetes、云原生架构。`;
    const list = parseBulkJdInput(text);
    expect(list).toHaveLength(2);
    expect(list[0]?.title).toBe('测试开发工程师');
    expect(list[1]?.title).toBe('运维工程师');
  });

  it('26. parseBulkJdInput 对空输入返回空数组，对单份纯文本兜底解析', () => {
    expect(parseBulkJdInput('   ')).toEqual([]);
    const single = parseBulkJdInput('熟悉 React、TypeScript 与 Node.js，有 3 年以上全栈经验。');
    expect(single).toHaveLength(1);
    expect(single[0]?.title).toBe('未命名岗位');
  });

  it('27. evaluateCompanyJob 串联 analyzeJdRisks 统计总风险数与高危风险数', () => {
    const jd = '熟悉 Go 与 Redis，弹性工作制，抗压能力强，薪酬面议，接受大小周。';
    const item = evaluateCompanyJob('Go 后端', jd, '精通 Go 和 Redis 高并发开发');
    expect(item.riskCount).toBeGreaterThanOrEqual(4);
    expect(item.highRiskCount).toBeGreaterThanOrEqual(4);
  });

  it('28. evaluateCompanyJob 正确识别否定豁免（不鼓励加班/严禁996不计风险）', () => {
    const jd = '熟悉 TypeScript、React，团队不鼓励加班、严禁996、拒绝末位淘汰，双休足额缴纳五险一金。';
    const item = evaluateCompanyJob('前端开发', jd, '熟练掌握 TypeScript 和 React');
    expect(item.riskCount).toBe(0);
    expect(item.highRiskCount).toBe(0);
    expect(item.matchScore).toBe(100);
  });

  it('29. evaluateCompanyJob 计算中英双语关键词命中与缺失评分', () => {
    const jd = '要求精通 TypeScript、React、Kubernetes、高并发、微服务架构设计。';
    const resume = '个人技能：熟练使用 TypeScript 和 React，负责过高并发网关性能优化。';
    const item = evaluateCompanyJob('全栈开发', jd, resume);
    expect(item.matchedKeywords).toEqual(expect.arrayContaining(['TypeScript', 'React', '高并发']));
    expect(item.missingKeywords).toEqual(expect.arrayContaining(['Kubernetes', '微服务']));
    expect(item.matchScore).toBeGreaterThan(0);
    expect(item.matchScore).toBeLessThan(100);
  });

  it('30. evaluateCompanyJob 在无主干简历时返回 matchScore=0 且保留全部缺失关键词与短词边界保护', () => {
    const jd = '熟悉 Go、Redis 与高并发设计';
    const noResume = evaluateCompanyJob('后端', jd);
    expect(noResume.matchScore).toBe(0);
    expect(noResume.matchedKeywords).toEqual([]);
    expect(noResume.missingKeywords).toEqual(expect.arrayContaining(['Go', 'Redis', '高并发']));

    // 简历仅含 Google/MongoDB，不应误命中 Go
    const boundaryCheck = evaluateCompanyJob('后端', jd, '曾在 Google 实习，使用 MongoDB 与 Redis');
    expect(boundaryCheck.matchedKeywords).toContain('Redis');
    expect(boundaryCheck.matchedKeywords).not.toContain('Go');
    expect(extractJdKeywords(jd)).toContain('Go');
  });

  it('31. evaluateCompanyJob 输出确定性 ID 并透传 branchId / createdAt', () => {
    const a = evaluateCompanyJob('产品经理', '负责需求分析与商业化', '', {
      branchId: 'br-pm-1',
      createdAt: '2026-05-01T10:00:00Z',
    });
    const b = evaluateCompanyJob('产品经理', '负责需求分析与商业化', '', {
      branchId: 'br-pm-1',
      createdAt: '2026-05-01T10:00:00Z',
    });
    expect(a.id).toBe(b.id);
    expect(a.branchId).toBe('br-pm-1');
    expect(a.createdAt).toBe('2026-05-01T10:00:00Z');
  });
});

describe('weaknessBook — 错题本与薄弱主张闯关聚合', () => {
  const strongAnswer =
    '我独立设计并重构了订单结算引擎，前端同学负责页面展示。经过连续 14 天线上 A/B 对照观测，P99 延迟从 420ms 降至 85ms。对比了 Redis 异步队列与本地批处理两种方案，考虑到强一致性约束放弃了异步队列，代价是峰值内存占用上升约 15%。';
  const weakUnknownAnswer =
    '我主导了整个项目，系统性能显著提升，过程中也做了技术选型。';
  const nullAnswer = '当时大家一起协助推进，顺利上线通过了验收。';

  it('32. 首次评估未达标时自动写入 pending 错题记录并统计 unknown/null', () => {
    const rubric = evaluateDiscreteRubric(weakUnknownAnswer, '订单网关重构', 'ic');
    const list = upsertWeaknessFromRubric([], {
      claimText: '订单网关重构',
      roleTitle: 'Go 后端开发',
      rubric,
      now: '2026-05-01T10:00:00Z',
    });

    expect(list).toHaveLength(1);
    expect(list[0]?.status).toBe('pending');
    expect(list[0]?.masteredStreak).toBe(0);
    expect(list[0]?.unknownCount).toBe(3);
    expect(list[0]?.failedDimensions).toEqual(['ownershipD', 'evidenceE', 'tradeoffL']);
    expect(list[0]?.suggestion.length).toBeGreaterThan(0);
  });

  it('33. 首次即完全达标且无薄弱维度时不录入错题本', () => {
    const rubric = evaluateDiscreteRubric(strongAnswer, '订单结算重构', 'ic');
    expect(rubric.passed).toBe(true);
    const list = upsertWeaknessFromRubric([], {
      claimText: '订单结算重构',
      roleTitle: 'Go 后端开发',
      rubric,
    });
    expect(list).toEqual([]);
  });

  it('34. 已有错题第 1 次达标时 masteredStreak 增至 1，状态仍为 pending', () => {
    const failRubric = evaluateDiscreteRubric(weakUnknownAnswer, '订单网关重构', 'ic');
    const passRubric = evaluateDiscreteRubric(strongAnswer, '订单网关重构', 'ic');

    const step1 = upsertWeaknessFromRubric([], {
      claimText: '订单网关重构',
      roleTitle: 'Go 后端开发',
      rubric: failRubric,
      now: '2026-05-01T10:00:00Z',
    });
    const step2 = upsertWeaknessFromRubric(step1, {
      claimText: '订单网关重构',
      roleTitle: 'Go 后端开发',
      rubric: passRubric,
      now: '2026-05-02T10:00:00Z',
    });

    expect(step2).toHaveLength(1);
    expect(step2[0]?.masteredStreak).toBe(1);
    expect(step2[0]?.status).toBe('pending');
    expect(step2[0]?.lastScore).toBe(100);
  });

  it('35. 连续 2 次达标（masteredStreak >= 2）自动转入 mastered 状态', () => {
    const failRubric = evaluateDiscreteRubric(weakUnknownAnswer, '缓存一致性', 'ic');
    const passRubric = evaluateDiscreteRubric(strongAnswer, '缓存一致性', 'ic');

    let list = upsertWeaknessFromRubric([], {
      claimText: '缓存一致性',
      roleTitle: '后端开发',
      rubric: failRubric,
    });
    list = upsertWeaknessFromRubric(list, {
      claimText: '缓存一致性',
      roleTitle: '后端开发',
      rubric: passRubric,
    });
    list = upsertWeaknessFromRubric(list, {
      claimText: '缓存一致性',
      roleTitle: '后端开发',
      rubric: passRubric,
    });

    expect(list[0]?.masteredStreak).toBe(2);
    expect(list[0]?.status).toBe('mastered');
    expect(list[0]?.failedDimensions).toEqual([]);
  });

  it('36. 已 mastered 记录再次翻车时重置 masteredStreak=0 并回退为 pending', () => {
    const failRubric = evaluateDiscreteRubric(nullAnswer, '高可用改造', 'ic');
    const passRubric = evaluateDiscreteRubric(strongAnswer, '高可用改造', 'ic');

    let list = upsertWeaknessFromRubric([], {
      claimText: '高可用改造',
      roleTitle: '后端开发',
      rubric: failRubric,
    });
    list = upsertWeaknessFromRubric(list, {
      claimText: '高可用改造',
      roleTitle: '后端开发',
      rubric: passRubric,
    });
    list = upsertWeaknessFromRubric(list, {
      claimText: '高可用改造',
      roleTitle: '后端开发',
      rubric: passRubric,
    });
    expect(list[0]?.status).toBe('mastered');

    const reopened = upsertWeaknessFromRubric(list, {
      claimText: '高可用改造',
      roleTitle: '后端开发',
      rubric: failRubric,
    });
    expect(reopened[0]?.masteredStreak).toBe(0);
    expect(reopened[0]?.status).toBe('pending');
    expect(reopened[0]?.nullCount).toBeGreaterThanOrEqual(2);
  });

  it('37. 多次未达标持续累加 unknownCount/nullCount 且不修改原数组', () => {
    const r1 = evaluateDiscreteRubric(weakUnknownAnswer, '检索优化', 'ic');
    const step1 = upsertWeaknessFromRubric([], {
      claimText: '检索优化',
      roleTitle: 'AI 工程师',
      rubric: r1,
    });
    const prevUnknown = step1[0]!.unknownCount;
    const step2 = upsertWeaknessFromRubric(step1, {
      claimText: '检索优化',
      roleTitle: 'AI 工程师',
      rubric: r1,
    });

    expect(step1[0]?.unknownCount).toBe(prevUnknown);
    expect(step2[0]?.unknownCount).toBe(prevUnknown * 2);
  });

  it('38. buildDrillQueue 保证 pending 永远排在 mastered 之前', () => {
    const records: WeaknessRecord[] = [
      {
        id: 'w-mastered',
        claimText: '已掌握主张',
        roleTitle: '后端',
        failedDimensions: ['ownershipD', 'evidenceE', 'tradeoffL'],
        unknownCount: 5,
        nullCount: 5,
        lastScore: 20,
        masteredStreak: 2,
        status: 'mastered',
        suggestion: 'ok',
        updatedAt: '2026-05-03T00:00:00Z',
      },
      {
        id: 'w-pending',
        claimText: '待攻克主张',
        roleTitle: '后端',
        failedDimensions: ['tradeoffL'],
        unknownCount: 0,
        nullCount: 1,
        lastScore: 60,
        masteredStreak: 0,
        status: 'pending',
        suggestion: '补齐取舍',
        updatedAt: '2026-05-01T00:00:00Z',
      },
    ];

    const queue = buildDrillQueue(records);
    expect(queue[0]?.id).toBe('w-pending');
    expect(queue[1]?.id).toBe('w-mastered');
  });

  it('39. buildDrillQueue 按薄弱维度权重（ownershipD > evidenceE > tradeoffL）排序', () => {
    const base = {
      roleTitle: '后端',
      unknownCount: 0,
      nullCount: 1,
      lastScore: 50,
      masteredStreak: 0,
      status: 'pending' as const,
      suggestion: 'fix',
      updatedAt: '2026-05-01T00:00:00Z',
    };

    const records: WeaknessRecord[] = [
      { ...base, id: 'w-l', claimText: '缺取舍', failedDimensions: ['tradeoffL'] },
      { ...base, id: 'w-d', claimText: '缺归属', failedDimensions: ['ownershipD'] },
      { ...base, id: 'w-e', claimText: '缺证据', failedDimensions: ['evidenceE'] },
      {
        ...base,
        id: 'w-all',
        claimText: '三维全缺',
        failedDimensions: ['ownershipD', 'evidenceE', 'tradeoffL'],
      },
    ];

    const queue = buildDrillQueue(records);
    expect(queue.map((r) => r.id)).toEqual(['w-all', 'w-d', 'w-e', 'w-l']);
    expect(computeDrillPriority(queue[0]!)).toBeGreaterThan(computeDrillPriority(queue[1]!));
  });

  it('40. buildDrillQueue 支持按 roleTitle、dimension、status、includeMastered 与 limit 过滤', () => {
    const records: WeaknessRecord[] = [
      {
        id: 'w-1',
        claimText: 'A',
        roleTitle: 'Go 后端开发',
        failedDimensions: ['ownershipD'],
        unknownCount: 1,
        nullCount: 0,
        lastScore: 40,
        masteredStreak: 0,
        status: 'pending',
        suggestion: 's1',
        updatedAt: '2026-05-01T00:00:00Z',
      },
      {
        id: 'w-2',
        claimText: 'B',
        roleTitle: '前端开发',
        failedDimensions: ['evidenceE'],
        unknownCount: 0,
        nullCount: 1,
        lastScore: 45,
        masteredStreak: 0,
        status: 'pending',
        suggestion: 's2',
        updatedAt: '2026-05-02T00:00:00Z',
      },
      {
        id: 'w-3',
        claimText: 'C',
        roleTitle: 'Go 后端开发',
        failedDimensions: ['ownershipD'],
        unknownCount: 0,
        nullCount: 0,
        lastScore: 95,
        masteredStreak: 2,
        status: 'mastered',
        suggestion: 's3',
        updatedAt: '2026-05-03T00:00:00Z',
      },
    ];

    expect(buildDrillQueue(records, { roleTitle: 'go 后端' }).map((r) => r.id)).toEqual([
      'w-1',
      'w-3',
    ]);
    expect(buildDrillQueue(records, { includeMastered: false }).map((r) => r.id)).toEqual([
      'w-1',
      'w-2',
    ]);
    expect(buildDrillQueue(records, { dimension: 'evidenceE' }).map((r) => r.id)).toEqual(['w-2']);
    expect(buildDrillQueue(records, { status: 'mastered' }).map((r) => r.id)).toEqual(['w-3']);
    expect(buildDrillQueue(records, { limit: 1 })).toHaveLength(1);
  });

  it('41. upsertWeaknessFromRubric 对空白 claimText 安全返回原列表副本', () => {
    const rubric = evaluateDiscreteRubric(weakUnknownAnswer, '', 'ic');
    const res = upsertWeaknessFromRubric([], {
      claimText: '   ',
      roleTitle: '后端',
      rubric,
    });
    expect(res).toEqual([]);
  });
});
