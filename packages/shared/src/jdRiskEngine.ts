/**
 * 8 类 JD 黑话与风险词典三元组确定性引擎（P0 确定性规则引擎 #3）。
 *
 * 内置 8 大类 64 条精选中文职场 JD 风险正则规则，配套否定排除词窗口防误报，
 * 命中后直接输出「大白话翻译 + 反问面试官/HR话术 + 原文定位区间」。
 */

export const JD_RISK_CATEGORIES = [
  'salary-pie',
  'hidden-overtime',
  'unbounded-scope',
  'org-turbulence',
  'probation-trap',
  'forced-ranking',
  'benefit-shrink',
  'tool-person',
] as const;

export type JdRiskCategory = (typeof JD_RISK_CATEGORIES)[number];

export const JD_RISK_CATEGORY_LABELS: Record<JdRiskCategory, string> = {
  'salary-pie': '薪资画饼',
  'hidden-overtime': '隐性加班',
  'unbounded-scope': '职责无边界',
  'org-turbulence': '组织动荡',
  'probation-trap': '试用期陷阱',
  'forced-ranking': '末位淘汰',
  'benefit-shrink': '合规福利缩水',
  'tool-person': '工具人定位',
};

export type JdRiskSeverity = 'high' | 'medium';

export interface JdRiskRule {
  ruleId: string;
  category: JdRiskCategory;
  severity: JdRiskSeverity;
  pattern: RegExp;
  plainMeaning: string;
  counterQuestion: string;
  negationPatterns?: readonly RegExp[];
}

export interface JdRiskHit {
  ruleId: string;
  category: JdRiskCategory;
  severity: JdRiskSeverity;
  matchedText: string;
  start: number;
  end: number;
  plainMeaning: string;
  counterQuestion: string;
}

export interface JdRiskSummary {
  totalHits: number;
  highCount: number;
  mediumCount: number;
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  categoryCounts: Record<JdRiskCategory, number>;
  topCategories: JdRiskCategory[];
}

export interface JdRiskReport {
  hits: JdRiskHit[];
  summary: JdRiskSummary;
}

/** 通用前缀否定窗口：紧邻命中前出现的否定词直接豁免，避免“不鼓励加班”“严禁996”等误报 */
const GLOBAL_PREFIX_NEGATION = /(?:不鼓励|严禁|禁止|拒绝|杜绝|反对|不提倡|无需|不需要|没有|无|非|不是|绝不|告别|抵制)\s*$/;
const GLOBAL_SUFFIX_NEGATION = /^\s*(?:是不被允许的|一律禁止|零容忍)/;

export const JD_RISK_RULES: readonly JdRiskRule[] = [
  // ==================== 1. 薪资画饼 (salary-pie, 8条) ====================
  {
    ruleId: 'SAL-01',
    category: 'salary-pie',
    severity: 'high',
    pattern: /(?:薪酬|薪资|待遇)(?:面议|富有竞争力|具竞争力|行业领先|上不封顶)/g,
    plainMeaning: '大概率底薪偏低或压价空间极大，用“上不封顶/面议”掩盖固定薪资缺乏透明度。',
    counterQuestion: '请问该岗位固定月薪的明确预算区间是多少？过去一年同级新人的中位定薪落在哪一段？',
  },
  {
    ruleId: 'SAL-02',
    category: 'salary-pie',
    severity: 'high',
    pattern: /(?:无责)?底薪\s*[\+＋]\s*(?:高额)?(?:提成|绩效|奖金)/g,
    plainMeaning: '固定底薪往往只占小头，高比例薪资与难以达成的业绩或主观绩效挂钩。',
    counterQuestion: '请问固定底薪与浮动绩效/提成的占比分别是多少？团队近两个季度全额拿到浮动部分的比例是多少？',
  },
  {
    ruleId: 'SAL-03',
    category: 'salary-pie',
    severity: 'high',
    pattern: /(?:期权|股权|分红|原始股)(?:激励|池|分红|丰厚)|共享(?:公司)?(?:发展)?红利/g,
    plainMeaning: '以未变现的远期股权/分红替代当期现金薪资，退出路径与行权门槛往往不明。',
    counterQuestion: '请问股权/期权的授予周期、行权价、退出或回购机制是否写进正式协议？现金部分能否独立对标市场价？',
  },
  {
    ruleId: 'SAL-04',
    category: 'salary-pie',
    severity: 'medium',
    pattern: /(?:年薪|月薪)\s*\d+\s*[-~至]\s*\d+\s*[kKwW万]?(?:起|以上)?(?:（|\()?(?:含|综合)/g,
    plainMeaning: '标示薪资区间通常把年终奖、全勤奖、补贴甚至加班费全算进上限，实际到手月薪缩水。',
    counterQuestion: '请问招聘页写的综合薪资里，固定月薪、固定补贴和浮动年终奖各自拆分是多少？',
  },
  {
    ruleId: 'SAL-05',
    category: 'salary-pie',
    severity: 'medium',
    pattern: /(?:1[4-9]|2\d)\s*薪(?:起|以上)?|丰厚年终奖|年终奖\s*\d+\s*[-~至]\s*\d+\s*个月/g,
    plainMeaning: '高月数年终奖通常不写入劳动合同，公司业绩波动时可合法打折或取消。',
    counterQuestion: '请问多出的月薪是否属于合同约定的固定十三薪？去年同部门实际发放的平均年终奖月数是多少？',
  },
  {
    ruleId: 'SAL-06',
    category: 'salary-pie',
    severity: 'high',
    pattern: /能力决定薪资|薪资看能力|不看学历只看能力|只要你有能力.{0,8}不是问题/g,
    plainMeaning: '缺乏标准化职级与薪酬带宽，入职定薪与后续调薪高度依赖老板主观印象。',
    counterQuestion: '请问公司是否有成文的职级薪酬带宽表？入职后调薪周期和晋升评审标准是怎样的？',
  },
  {
    ruleId: 'SAL-07',
    category: 'salary-pie',
    severity: 'medium',
    pattern: /绩效(?:占比)?(?:高|弹性大)|高绩效高回报|结果导向(?:发薪|计酬)/g,
    plainMeaning: '绩效浮动占比过高，实操中容易通过提高 KPI 门槛变相降薪。',
    counterQuestion: '请问月度或季度绩效占月薪的百分比是多少？考核指标由谁制定，是否有明确量化阈值？',
  },
  {
    ruleId: 'SAL-08',
    category: 'salary-pie',
    severity: 'high',
    pattern: /(?:先)?(?:谈情怀|看长远|一起创业|共同成长|不计较眼前得失)|不要太看重(?:起薪|眼前薪资)/g,
    plainMeaning: '试图用愿景和情怀压低现金报价，把经营风险转嫁给普通员工。',
    counterQuestion: '我认同长期成长，但也需要清晰了解当期现金薪资结构和一年内的核心经营里程碑，方便说明吗？',
  },

  // ==================== 2. 隐性加班 (hidden-overtime, 8条) ====================
  {
    ruleId: 'OT-01',
    category: 'hidden-overtime',
    severity: 'high',
    pattern: /弹性工作(?:制)?|不打卡|弹性上下班/g,
    plainMeaning: '多数场景下是“上班可以稍晚、下班没有上限”，用弹性名义弱化加班费核算。',
    counterQuestion: '请问团队实际的常规工作时间段是几点到几点？弹性制下晚上和周末加班是否计调休或加班费？',
  },
  {
    ruleId: 'OT-02',
    category: 'hidden-overtime',
    severity: 'high',
    pattern: /抗压能力强|能承受(?:较大|高强度)?(?:工作)?压力|高压环境/g,
    plainMeaning: '排期紧、人力缺口大或返工频繁，常态化高强度加班的委婉说法。',
    counterQuestion: '请问您提到的“压力”主要来自业务高峰期冲刺、需求频繁变更，还是日常排期节奏本身就很满？',
  },
  {
    ruleId: 'OT-03',
    category: 'hidden-overtime',
    severity: 'high',
    pattern: /大小周|单休|单双休|月休\s*[2-6]\s*天|隔周双休|996|007/g,
    plainMeaning: '明确突破标准双休工时，长期消耗体力且往往未按法定两倍工资足额结算周末加班。',
    counterQuestion: '请问休息日安排的具体工时制度是什么？超出标准工时的周末出勤是折算两倍工资还是调休？',
  },
  {
    ruleId: 'OT-04',
    category: 'hidden-overtime',
    severity: 'high',
    pattern: /(?:接受|适应|配合)(?:适当|偶尔|阶段性|项目期)?加班|加班文化|自愿加班|奋斗者(?:精神|协议)/g,
    plainMeaning: '将高频加班常态化，甚至通过“自愿/奋斗者”字样规避法定加班补偿责任。',
    counterQuestion: '请问团队近三个月人均每周加班大约几小时？加班审批、调休或加班费结算规则如何执行？',
  },
  {
    ruleId: 'OT-05',
    category: 'hidden-overtime',
    severity: 'medium',
    pattern: /7\s*[*×xX]\s*24|24小时(?:待命|响应|在线|开机)|随时(?:响应|待命|在线)/g,
    plainMeaning: '私人时间与工作边界完全打通，下班与节假日需随时处理消息或线上告警。',
    counterQuestion: '请问值班（On-call）是否有明确轮班表、响应 SLA 以及对应的值班补贴或补休机制？',
  },
  {
    ruleId: 'OT-06',
    category: 'hidden-overtime',
    severity: 'medium',
    pattern: /免费(?:晚餐|夜宵)|晚\s*(?:8|9|10)\s*点后(?:打车报销|免费打车)|夜宵补贴/g,
    plainMeaning: '用晚餐与夜间打车福利作为隐性考勤锚点，侧面印证团队常态化晚走。',
    counterQuestion: '看到有晚餐和夜间打车福利，请问团队平时大概几点下班比较多？是否存在隐性晚走文化？',
  },
  {
    ruleId: 'OT-07',
    category: 'hidden-overtime',
    severity: 'medium',
    pattern: /创业(?:氛围|团队|精神)|节奏(?:非常)?快|高效快节奏|狼性(?:文化|团队)/g,
    plainMeaning: '流程尚未规范、人手吃紧，往往伴随着高强度加班与强竞争内部氛围。',
    counterQuestion: '请问快节奏具体体现在迭代周期上还是日常工作时长上？目前团队的核心人力配置是否到位？',
  },
  {
    ruleId: 'OT-08',
    category: 'hidden-overtime',
    severity: 'high',
    pattern: /以结果为导向不看过程|不看考勤只看结果|责任制(?:办公|工作)/g,
    plainMeaning: '目标往往设定在标准工时无法完成的水平，迫使员工自行延长工时达成指标。',
    counterQuestion: '请问该岗位当前季度的核心产出目标是多少？现有团队成员在标准 8 小时内能否稳定完成？',
  },

  // ==================== 3. 职责无边界 (unbounded-scope, 8条) ====================
  {
    ruleId: 'SCOPE-01',
    category: 'unbounded-scope',
    severity: 'high',
    pattern: /完成(?:上级|领导|公司)(?:交办|安排|临时分配)的(?:其他|各项)?(?:工作|任务)/g,
    plainMeaning: '兜底条款常被用来塞入与核心岗位无关的杂活、行政事务或跨部门救火任务。',
    counterQuestion: '请问日常工作中除核心职责外，“其他临时任务”大概占总工时的多少？通常涉及哪类事务？',
  },
  {
    ruleId: 'SCOPE-02',
    category: 'unbounded-scope',
    severity: 'high',
    pattern: /一专多能|全能型(?:人才)?|多面手|一人多岗|身兼数职|全栈(?:运营|营销|行政)/g,
    plainMeaning: '用一份薪水招两三个岗位的工作量，职责发散导致专业深度难以积累。',
    counterQuestion: '请问这个岗位最核心的 1-2 项考核产出是什么？其余兼顾方向是阶段性补位还是长期固定职责？',
  },
  {
    ruleId: 'SCOPE-03',
    category: 'unbounded-scope',
    severity: 'medium',
    pattern: /不设边界|打破(?:岗位)?边界|主动补位|哪里需要去哪里|服从(?:公司)?(?:工作)?调剂/g,
    plainMeaning: '岗位说明书形同虚设，随时可能被抽调去填其他团队或低价值业务的坑。',
    counterQuestion: '请问入职后前三个月的具体职责边界如何界定？如果跨模块支援，原有考核指标会同步调整吗？',
  },
  {
    ruleId: 'SCOPE-04',
    category: 'unbounded-scope',
    severity: 'medium',
    pattern: /从0到1(?:独立)?搭建.{0,12}(?:体系|团队|业务|平台)|全链路(?:独立)?负责/g,
    plainMeaning: '往往缺乏基础工具、数据与上游支持，既要画战略又要亲手做最琐碎的脏活累活。',
    counterQuestion: '请问目前这个方向已有哪些基础设施、预算和协作人员？所谓从 0 到 1 计划配备多少资源？',
  },
  {
    ruleId: 'SCOPE-05',
    category: 'unbounded-scope',
    severity: 'medium',
    pattern: /兼顾(?:前端|后端|测试|运维|设计|剪辑|客服|行政|财务|销售)/g,
    plainMeaning: '明确跨工种兼岗，容易陷入频繁上下文切换与多头汇报。',
    counterQuestion: '请问主职与兼顾职能的时间分配比例大概是多少？后续业务增长后是否会拆分为独立岗位？',
  },
  {
    ruleId: 'SCOPE-06',
    category: 'unbounded-scope',
    severity: 'medium',
    pattern: /需要(?:强)?(?:自我驱动|自驱力)|自主发现问题并解决|在模糊中前行/g,
    plainMeaning: '团队缺少清晰的产品规划、需求文档或导师带教，需要自己摸黑猜老板意图。',
    counterQuestion: '请问团队目前的需求来源和优先级决策机制是怎样的？入职后会有明确的一季度 OKR 吗？',
  },
  {
    ruleId: 'SCOPE-07',
    category: 'unbounded-scope',
    severity: 'high',
    pattern: /能接受(?:频繁)?出差|常驻(?:外地|客户现场|项目现场)|驻场(?:开发|运维|服务)/g,
    plainMeaning: '长期脱离本部且生活节奏被打乱，驻场人员往往话语权低、差旅补贴与调休易缩水。',
    counterQuestion: '请问出差或驻场的频率、单次周期、差旅补贴标准以及返程调休政策是怎样的？',
  },
  {
    ruleId: 'SCOPE-08',
    category: 'unbounded-scope',
    severity: 'medium',
    pattern: /汇报对象(?:为)?(?:老板|CEO|总经理|创始人)直接带|直接向(?:老板|创始人)汇报/g,
    plainMeaning: '看似扁平，实则可能缺乏中层缓冲，容易承受高频临时指令与朝令夕改。',
    counterQuestion: '请问直接向高层汇报时，日常需求评审和资源协调是否由高层亲自拍板，决策节奏大概怎样？',
  },

  // ==================== 4. 组织动荡 (org-turbulence, 8条) ====================
  {
    ruleId: 'ORG-01',
    category: 'org-turbulence',
    severity: 'high',
    pattern: /急招|急聘|立刻到岗|随时到岗|越快越好|本周入职/g,
    plainMeaning: '通常是前任突然离职或项目已经延期救火，交接大概率缺失，入职即背锅。',
    counterQuestion: '请问这个岗位是业务扩张新增 HC 还是人员替换？前任离职原因与目前的交接文档完整度如何？',
  },
  {
    ruleId: 'ORG-02',
    category: 'org-turbulence',
    severity: 'high',
    pattern: /(?:拥抱|适应)变化|快速试错|业务(?:方向)?(?:快速)?调整|敏捷转型/g,
    plainMeaning: '业务路线尚未跑通或高层频繁摇摆，项目做一半被砍、绩效归零的风险较高。',
    counterQuestion: '请问过去一年这个业务线经历过几次重大方向调整？当前商业模式是否已经验证正现金流？',
  },
  {
    ruleId: 'ORG-03',
    category: 'org-turbulence',
    severity: 'medium',
    pattern: /新业务(?:孵化|探索)|全新(?:事业部|项目组|赛道)|战略级新项目/g,
    plainMeaning: '孵化业务存活率不确定，一旦季度目标未达预期容易整体裁撤或转岗。',
    counterQuestion: '请问这个新业务目前的资金预算能支撑多久？管理层设定的阶段性止损线或验证指标是什么？',
  },
  {
    ruleId: 'ORG-04',
    category: 'org-turbulence',
    severity: 'high',
    pattern: /扁平化管理|去层级|无固定汇报线|矩阵式管理/g,
    plainMeaning: '可能是“扁平”掩盖晋升通道狭窄，或矩阵管理下多头汇报、权责不清、背锅容易拿功劳难。',
    counterQuestion: '请问该岗位的实线与虚线汇报人分别是谁？绩效评定和晋升提名最终由哪一位拍板？',
  },
  {
    ruleId: 'ORG-05',
    category: 'org-turbulence',
    severity: 'medium',
    pattern: /团队(?:正在)?(?:重组|整合|重构|升级)|组织架构(?:优化|调整)/g,
    plainMeaning: '组织正处于权力洗牌或收缩期，新人入职后汇报关系和业务归属可能很快变动。',
    counterQuestion: '请问当前组织调整是否已经落定？未来半年内本团队的汇报线和核心业务范围是否稳定？',
  },
  {
    ruleId: 'ORG-06',
    category: 'org-turbulence',
    severity: 'high',
    pattern: /核心骨干(?:空缺|急缺)|接手(?:存量|历史|遗留)(?:项目|系统|烂摊子)/g,
    plainMeaning: '历史技术债或业务烂尾严重，前人留下的坑需要新人顶着排期去填。',
    counterQuestion: '请问现有存量项目的文档、测试覆盖率和已知隐患情况如何？公司是否预留了治理窗口期？',
  },
  {
    ruleId: 'ORG-07',
    category: 'org-turbulence',
    severity: 'medium',
    pattern: /家文化|像家人一样|感恩文化|把公司当家/g,
    plainMeaning: '用情感绑架替代契约精神，谈付出时像家人，谈加班费和裁员补偿时按制度。',
    counterQuestion: '请问团队在绩效考核、调薪与加班补偿上是否都有书面透明的制度标准？',
  },
  {
    ruleId: 'ORG-08',
    category: 'org-turbulence',
    severity: 'high',
    pattern: /融资(?:进行中|冲刺期)|即将(?:上市|IPO|融资)|冲刺(?:上市|融资)/g,
    plainMeaning: '融资未落袋前现金流可能紧张，冲刺期常伴随突击压榨与上市延期后的裁员收缩。',
    counterQuestion: '请问公司目前的现金流跑道（Runway）大约多久？本岗位预算是否受下一轮融资进度影响？',
  },

  // ==================== 5. 试用期陷阱 (probation-trap, 8条) ====================
  {
    ruleId: 'PROB-01',
    category: 'probation-trap',
    severity: 'high',
    pattern: /试用期(?:薪资)?(?:打)?\s*[5-8]\s*折|试用期(?:薪资)?\s*[5-8]0%|试用期(?:不发|无)(?:绩效|提成|奖金)/g,
    plainMeaning: '试用期薪资打折且可能存在“用完即弃”的低成本白嫖风险（法定不得低于转正工资 80%）。',
    counterQuestion: '请问试用期薪资比例、试用期时长以及转正考核的量化书面标准是什么？过去一年团队转正率多少？',
  },
  {
    ruleId: 'PROB-02',
    category: 'probation-trap',
    severity: 'high',
    pattern: /试用期(?:长达)?\s*6\s*个月|试用期(?:可)?延长/g,
    plainMeaning: '拉长试用期意味着更长的低薪与低成本解约窗口（注：法定试用期不得约定延长，且 6 个月仅限 3 年以上合同）。',
    counterQuestion: '请问劳动合同签几年？试用期转正评估节点在第几个月，能否提前转正？',
  },
  {
    ruleId: 'PROB-03',
    category: 'probation-trap',
    severity: 'high',
    pattern: /转正后(?:再)?(?:缴纳|购买|上)(?:社保|五险|公积金)|试用期不(?:交|缴|买)(?:社保|五险|公积金)/g,
    plainMeaning: '明确违反劳动法规定，试用期内同样必须依法缴纳社会保险。',
    counterQuestion: '请问社保与公积金是否从入职当月起足额缴纳？若转正后再缴，是否不符合当地社保合规要求？',
  },
  {
    ruleId: 'PROB-04',
    category: 'probation-trap',
    severity: 'high',
    pattern: /试岗\s*\d+\s*天|无薪试岗|带薪试岗|培训期(?:无薪|不发工资|仅发补贴)/g,
    plainMeaning: '用“试岗/培训期”规避劳动关系建立与工资支付，属于典型招聘违规套路。',
    counterQuestion: '请问入职第一天是否即签署正式劳动合同并计薪？公司不存在任何形式的无薪试岗或培训期吧？',
  },
  {
    ruleId: 'PROB-05',
    category: 'probation-trap',
    severity: 'medium',
    pattern: /试用期(?:内)?需(?:独立)?完成.{0,12}(?:业绩|指标|签单|上线)/g,
    plainMeaning: '把不切实际的高业绩设为转正门槛，方便公司在试用期满前以“不符合录用条件”低成本劝退。',
    counterQuestion: '请问试用期考核指标会书面写入录用条件确认书吗？同期新人在试用期达成该指标的比例是多少？',
  },
  {
    ruleId: 'PROB-06',
    category: 'probation-trap',
    severity: 'medium',
    pattern: /先实习后转正|实习期\s*[3-9]\s*个月以上|转正名额有限/g,
    plainMeaning: '长期实习且转正名额不明，容易沦为廉价劳动力并在毕业季被淘汰。',
    counterQuestion: '请问本批实习生的明确转正比例（HC 数量）、答辩时间节点和评价标准是什么？',
  },
  {
    ruleId: 'PROB-07',
    category: 'probation-trap',
    severity: 'high',
    pattern: /劳务合同|外包合同|第三方(?:签约|代签|人力)|兼职协议|合作协议(?:代替)?/g,
    plainMeaning: '非直签正式劳动合同，在福利、晋升、年终奖和解约赔偿上与正式员工存在明显落差。',
    counterQuestion: '请问签约主体是公司本体还是第三方外包/人力公司？签的是正式劳动合同还是劳务/外包协议？',
  },
  {
    ruleId: 'PROB-08',
    category: 'probation-trap',
    severity: 'medium',
    pattern: /考核通过后(?:才|再)(?:调薪|补发|享受)/g,
    plainMeaning: '把本应按月足额发放的薪酬拆成后置考核，离职或未达标时容易被克扣。',
    counterQuestion: '请问该考核标准是否具备客观量化依据，且写入 Offer 或劳动合同附件？',
  },

  // ==================== 6. 末位淘汰 (forced-ranking, 8条) ====================
  {
    ruleId: 'RANK-01',
    category: 'forced-ranking',
    severity: 'high',
    pattern: /末位淘汰|强制分布|271|361|活力曲线|定期(?:优化|淘汰)(?:末位|后\s*\d+%)/g,
    plainMeaning: '无论团队整体表现好坏都强制划出低绩效比例，内卷严重且安全感极低。',
    counterQuestion: '请问团队绩效是否实行强制正态分布？拿到低绩效后是进入辅导改进（PIP）还是直接解除合同？',
  },
  {
    ruleId: 'RANK-02',
    category: 'forced-ranking',
    severity: 'high',
    pattern: /赛马机制|内部竞争|PK机制|淘汰制|能者上庸者下/g,
    plainMeaning: '多个团队做同一件事互相内耗，输的一方随时面临资源削减或裁撤。',
    counterQuestion: '请问内部是否存在多个团队并行做相似业务？考核胜负后落败方向的成员通常如何安置？',
  },
  {
    ruleId: 'RANK-03',
    category: 'forced-ranking',
    severity: 'medium',
    pattern: /高淘汰率|优胜劣汰|只留(?:顶尖|头部|最优秀)/g,
    plainMeaning: '人员流动率偏高，容错空间极小，新人稍有磨合波动即可能被快速清退。',
    counterQuestion: '请问本部门过去一年的主动与被动离职率大概是多少？新人的上手缓冲期有多长？',
  },
  {
    ruleId: 'RANK-04',
    category: 'forced-ranking',
    severity: 'medium',
    pattern: /每周(?:排名|公示|PK)|业绩(?:末位|垫底)(?:惩罚|扣款|乐捐)/g,
    plainMeaning: '高频公开排名与经济处罚不仅高压内耗，且“扣款/乐捐”涉嫌违法克扣工资。',
    counterQuestion: '请问团队业绩复盘以辅导支持为主还是公开排名惩戒为主？是否存在业绩不达标扣薪机制？',
  },
  {
    ruleId: 'RANK-05',
    category: 'forced-ranking',
    severity: 'high',
    pattern: /连续\s*[12]\s*(?:个)?(?:月|季度)(?:不达标|垫底)(?:自动离职|辞退|淘汰|降薪)/g,
    plainMeaning: '将单方面业绩考核直接与辞退或降薪挂钩，职场容错率极低且存在法律争议。',
    counterQuestion: '请问绩效不达标时的申诉机制和培训调岗流程是怎样的？目标值是否会根据市场淡旺季动态校准？',
  },
  {
    ruleId: 'RANK-06',
    category: 'forced-ranking',
    severity: 'medium',
    pattern: /军令状|生死状|对赌(?:业绩|目标|协议)/g,
    plainMeaning: '要求员工为公司经营指标承担过度个人风险，未完成时往往面临降薪或劝退。',
    counterQuestion: '请问目标设定前是否允许候选人先摸底历史数据与资源配置，还是入职即背负既定硬指标？',
  },
  {
    ruleId: 'RANK-07',
    category: 'forced-ranking',
    severity: 'medium',
    pattern: /不养闲人|拒绝躺平|高强度考核/g,
    plainMeaning: '管理风格偏高压怀疑论，容易把正常下班或休假视为“不够拼”。',
    counterQuestion: '请问团队如何区分“高效按时完成工作”与“加班时长”？绩效评定更看重产出质量还是工时投入？',
  },
  {
    ruleId: 'RANK-08',
    category: 'forced-ranking',
    severity: 'high',
    pattern: /PIP|绩效改进计划(?:淘汰)?|降级降薪/g,
    plainMeaning: '存在通过绩效改进流程变相逼退或单方面降薪的制度风险。',
    counterQuestion: '请问绩效改进计划的触发门槛、客观验收标准以及成功退出率大概是多少？',
  },

  // ==================== 7. 合规福利缩水 (benefit-shrink, 8条) ====================
  {
    ruleId: 'BEN-01',
    category: 'benefit-shrink',
    severity: 'high',
    pattern: /(?:最低基数|按最低标准|当地最低)(?:缴纳|交)(?:社保|五险|公积金)|五险(?:无一金|不含公积金)/g,
    plainMeaning: '压低社保基数或取消公积金，直接缩水隐性收入、影响落户买房与医保养老权益。',
    counterQuestion: '请问五险一金是按实际税前全额工资还是最低基数缴纳？公积金的个人与公司缴存比例各是多少？',
  },
  {
    ruleId: 'BEN-02',
    category: 'benefit-shrink',
    severity: 'medium',
    pattern: /入职(?:即享)?(?:五险一金|法定节假日|带薪年假|按时发薪|周末双休)/g,
    plainMeaning: '把法律强制底线包装成“核心福利亮点”，侧面说明公司缺乏额外竞争力福利。',
    counterQuestion: '除了法定五险一金和年假外，请问公司在补充医疗、体检、培训预算或年假天数上有哪些额外保障？',
  },
  {
    ruleId: 'BEN-03',
    category: 'benefit-shrink',
    severity: 'high',
    pattern: /(?:次月|隔月)\s*(?:2[0-9]|30|31)\s*(?:日|号)发薪|月底发上月工资/g,
    plainMeaning: '发薪周期拉长接近一个月，不仅占用现金流，也常是资金链偏紧的预警信号。',
    counterQuestion: '请问每月具体几号发薪？遇节假日是提前发放还是顺延，过去一年是否有过延迟发薪记录？',
  },
  {
    ruleId: 'BEN-04',
    category: 'benefit-shrink',
    severity: 'high',
    pattern: /(?:部分|工资)?(?:私账|微信|支付宝|现金|第三方)(?:发放|避税)|合理避税(?:拆分)?/g,
    plainMeaning: '拆分工资避税存在税务合规风险，且会直接拉低加班费、年终奖和裁员补偿基数。',
    counterQuestion: '请问全部税前薪资是否均通过公司对公账户如实代扣代缴个税，不涉及私账或拆分发放？',
  },
  {
    ruleId: 'BEN-05',
    category: 'benefit-shrink',
    severity: 'medium',
    pattern: /全勤奖|迟到(?:一分钟)?扣款|罚款制度|乐捐/g,
    plainMeaning: '把正常底薪拆成全勤奖并通过苛刻考勤扣款回收，管理偏微操控制。',
    counterQuestion: '请问全勤奖是额外补贴还是从约定月薪中拆分出来的？日常考勤与请假扣薪规则是怎样的？',
  },
  {
    ruleId: 'BEN-06',
    category: 'benefit-shrink',
    severity: 'high',
    pattern: /自备(?:电脑|笔记本|设备)|自带电脑(?:办公)?/g,
    plainMeaning: '连基础生产工具都不配备或仅给极低补贴，反映公司极度抠门或IT资产管理缺失。',
    counterQuestion: '请问公司是否统一配备办公电脑？如果要求自带设备，每月的设备折旧补贴和信息安全边界如何界定？',
  },
  {
    ruleId: 'BEN-07',
    category: 'benefit-shrink',
    severity: 'medium',
    pattern: /团建(?:丰富|多多|不定期)|周末团建|户外拓展/g,
    plainMeaning: '若团建占用周末休息时间且强制参加，本质上是无薪隐性加班。',
    counterQuestion: '请问公司团建通常安排在工作日还是周末？是否完全自愿参加？',
  },
  {
    ruleId: 'BEN-08',
    category: 'benefit-shrink',
    severity: 'high',
    pattern: /竞业(?:限制|协议)(?:全员)?|无补偿竞业|签(?:署)?保密及竞业/g,
    plainMeaning: '对普通岗位滥用竞业协议会大幅限制跳槽空间，需高度警惕补偿金比例与范围。',
    counterQuestion: '请问该岗位是否强制签署竞业限制协议？若触发竞业，离职后按月支付的补偿金标准和限制名单范围是什么？',
  },

  // ==================== 8. 工具人定位 (tool-person, 8条) ====================
  {
    ruleId: 'TOOL-01',
    category: 'tool-person',
    severity: 'medium',
    pattern: /执行力强|强执行力|坚决执行|无条件执行|听话照做/g,
    plainMeaning: '团队更需要不提异议的“手脚”，方案决策权高度集中，个人成长与话语权受限。',
    counterQuestion: '请问这个岗位在方案设计阶段有多大参与和反驳空间？平时是承接既定需求为主还是参与决策？',
  },
  {
    ruleId: 'TOOL-02',
    category: 'tool-person',
    severity: 'medium',
    pattern: /打杂|跑腿|端茶倒水|纯执行|基础录入|重复性(?:操作|工作)/g,
    plainMeaning: '核心工作内容偏向低壁垒事务性操作，长期从事难以沉淀可迁移的硬核履历。',
    counterQuestion: '请问日常事务性操作与可沉淀方法论/系统建设的工作占比分别是多少？',
  },
  {
    ruleId: 'TOOL-03',
    category: 'tool-person',
    severity: 'high',
    pattern: /驻场外包|人力外包|OD(?:岗|外包)?|劳务派遣/g,
    plainMeaning: '往往只负责边缘迭代或测试维护，难以接触核心架构与业务决策，且转正通道极窄。',
    counterQuestion: '请问该岗位负责的是核心主链路还是外围交付？是否有明确可量化的转正式编制通道与历史转正率？',
  },
  {
    ruleId: 'TOOL-04',
    category: 'tool-person',
    severity: 'medium',
    pattern: /协助(?:完成|处理|推进|整理)|配合(?:团队|领导|同事)完成日常/g,
    plainMeaning: '职责描述全以“协助/配合”开头，说明岗位缺少独立负责的闭环模块，容易沦为打下手角色。',
    counterQuestion: '请问入职半年后，这个岗位能否独立 Owner 一块核心模块或指标，还是长期以配合支持为主？',
  },
  {
    ruleId: 'TOOL-05',
    category: 'tool-person',
    severity: 'medium',
    pattern: /熟练使用(?:Office|Excel|PPT|Word)(?:即可)?|会做表格(?:和|、)PPT/g,
    plainMeaning: '岗位门槛停留在基础办公软件，可能沦为“表哥表姐/PPT 纺织工”，缺少业务核心技能成长。',
    counterQuestion: '请问这个岗位日常产出里，做汇报材料与实际推动业务/技术落地的时间比例各是多少？',
  },
  {
    ruleId: 'TOOL-06',
    category: 'tool-person',
    severity: 'medium',
    pattern: /按(?:照)?(?:模板|SOP|脚本)(?:严格)?(?:执行|操作|套用)/g,
    plainMeaning: '高度流水线化作业，创新与自主判断空间极小，可替代性高。',
    counterQuestion: '请问在现有 SOP 之外，岗位是否鼓励并考核流程优化或自动化提效的贡献？',
  },
  {
    ruleId: 'TOOL-07',
    category: 'tool-person',
    severity: 'high',
    pattern: /只需要(?:写代码|画图|切图|剪辑|发帖|打电话)|不用懂业务|按需求文档实现即可/g,
    plainMeaning: '将岗位彻底隔离在业务闭环之外，沦为纯代工角色，后续晋升与跳槽极度吃亏。',
    counterQuestion: '请问团队在需求评审阶段是否会同步业务目标和上线后的复盘数据，让执行成员看到最终效果？',
  },
  {
    ruleId: 'TOOL-08',
    category: 'tool-person',
    severity: 'medium',
    pattern: /形象气质佳|身高\s*\d+|限(?:男|女)性|年龄\s*\d+\s*岁以下|35\s*岁以下/g,
    plainMeaning: '出现与岗位专业能力无关的外貌、性别或年龄歧视门槛，往往伴随工具化与不规范用工文化。',
    counterQuestion: '请问这些非专业条件与岗位日常核心能力要求之间有什么直接关联？团队的晋升是否只看业绩与能力？',
  },
];

function extractClauseBounds(text: string, start: number, end: number): { clauseStart: number; clauseEnd: number } {
  const DELIM = /[，,。；;！？!\n\r]/;
  let clauseStart = start;
  while (clauseStart > 0 && !DELIM.test(text[clauseStart - 1] ?? '')) {
    clauseStart--;
  }
  let clauseEnd = end;
  while (clauseEnd < text.length && !DELIM.test(text[clauseEnd] ?? '')) {
    clauseEnd++;
  }
  return { clauseStart, clauseEnd };
}

function isNegated(text: string, start: number, end: number, rule: JdRiskRule): boolean {
  const { clauseStart, clauseEnd } = extractClauseBounds(text, start, end);
  const prefixWindow = text.slice(Math.max(clauseStart, start - 10), start);
  const suffixWindow = text.slice(end, Math.min(clauseEnd, end + 8));

  if (GLOBAL_PREFIX_NEGATION.test(prefixWindow)) return true;
  if (GLOBAL_SUFFIX_NEGATION.test(suffixWindow)) return true;

  // 仅在当前分句内部检查细粒度否定短语，避免跨逗号误豁免下一分句的真实风险
  const clauseContext = text.slice(Math.max(clauseStart, start - 12), Math.min(clauseEnd, end + 10));
  if (
    rule.category === 'hidden-overtime' &&
    /(?:不鼓励|严禁|禁止|拒绝|杜绝|不提倡|不搞|无|没有).{0,6}(?:加班|996|007|大小周|单休|内卷)/.test(clauseContext)
  ) {
    return true;
  }
  if (
    rule.category === 'salary-pie' &&
    /(?:不画饼|拒绝画饼|透明薪资|底薪写进合同)/.test(clauseContext)
  ) {
    return true;
  }
  if (
    rule.category === 'forced-ranking' &&
    /(?:不搞|拒绝|无|没有|取消).{0,6}(?:末位淘汰|强制分布|271|361|赛马)/.test(clauseContext)
  ) {
    return true;
  }
  if (
    rule.category === 'probation-trap' &&
    /(?:无试用期|免试用期|试用期薪资不打折|试用期100%|全额薪资|非外包|非劳务派遣)/.test(clauseContext)
  ) {
    return true;
  }
  if (
    rule.category === 'benefit-shrink' &&
    /(?:全额缴纳|足额缴纳|非最低基数|不扣款|绝不拖欠)/.test(clauseContext)
  ) {
    return true;
  }

  if (rule.negationPatterns) {
    for (const neg of rule.negationPatterns) {
      if (neg.test(clauseContext)) return true;
    }
  }

  return false;
}

function createEmptyCategoryCounts(): Record<JdRiskCategory, number> {
  return {
    'salary-pie': 0,
    'hidden-overtime': 0,
    'unbounded-scope': 0,
    'org-turbulence': 0,
    'probation-trap': 0,
    'forced-ranking': 0,
    'benefit-shrink': 0,
    'tool-person': 0,
  };
}

/**
 * 确定性分析中文 JD 文本中的潜在黑话与职场风险条款。
 */
export function analyzeJdRisks(jdText: string): JdRiskReport {
  const categoryCounts = createEmptyCategoryCounts();
  if (!jdText || !jdText.trim()) {
    return {
      hits: [],
      summary: {
        totalHits: 0,
        highCount: 0,
        mediumCount: 0,
        riskScore: 0,
        riskLevel: 'low',
        categoryCounts,
        topCategories: [],
      },
    };
  }

  const hits: JdRiskHit[] = [];
  const seenSpanKeys = new Set<string>();

  for (const rule of JD_RISK_RULES) {
    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const regex = new RegExp(rule.pattern.source, flags);
    let match: RegExpExecArray | null;

    while ((match = regex.exec(jdText)) !== null) {
      const matchedText = match[0];
      if (!matchedText) {
        regex.lastIndex++;
        continue;
      }
      const start = match.index;
      const end = start + matchedText.length;

      if (isNegated(jdText, start, end, rule)) {
        continue;
      }

      const spanKey = `${rule.ruleId}:${start}:${end}`;
      if (seenSpanKeys.has(spanKey)) continue;
      seenSpanKeys.add(spanKey);

      hits.push({
        ruleId: rule.ruleId,
        category: rule.category,
        severity: rule.severity,
        matchedText,
        start,
        end,
        plainMeaning: rule.plainMeaning,
        counterQuestion: rule.counterQuestion,
      });
    }
  }

  hits.sort((a, b) => a.start - b.start || a.end - b.end || a.ruleId.localeCompare(b.ruleId));

  let highCount = 0;
  let mediumCount = 0;
  for (const hit of hits) {
    categoryCounts[hit.category] += 1;
    if (hit.severity === 'high') highCount += 1;
    else mediumCount += 1;
  }

  const riskScore = Math.min(100, highCount * 18 + mediumCount * 9);
  const riskLevel: JdRiskSummary['riskLevel'] =
    riskScore >= 65 ? 'critical' : riskScore >= 36 ? 'high' : riskScore >= 15 ? 'medium' : 'low';

  const topCategories = [...JD_RISK_CATEGORIES]
    .filter((cat) => categoryCounts[cat] > 0)
    .sort((a, b) => categoryCounts[b] - categoryCounts[a]);

  return {
    hits,
    summary: {
      totalHits: hits.length,
      highCount,
      mediumCount,
      riskScore,
      riskLevel,
      categoryCounts,
      topCategories,
    },
  };
}
