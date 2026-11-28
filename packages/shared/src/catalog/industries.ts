/**
 * CrossExam 20 大行业元数据注册表。
 *
 * 与原有 36 模板保持完全解耦，供全国赛 v2 行业导航、分片加载与雷点提示共用。
 */

import type { IndustryMeta } from './schema.ts';

export const INDUSTRY_METAS: IndustryMeta[] = [
  {
    industryId: 'tech-internet',
    industryName: '互联网与软件研发',
    shortName: '互联网研发',
    pitfallSummary: '高频夸大并发量与性能优化幅度，混淆个人模块贡献与系统整体吞吐，缺少容量评估与故障回滚口径。',
    sortWeight: 10,
  },
  {
    industryId: 'ai-data',
    industryName: '人工智能与数据科学',
    shortName: 'AI与数据',
    pitfallSummary: '只报离线评测涨点不提线上 A/B 收益与推理延迟代价，混淆调包微调与底层建模归属。',
    sortWeight: 20,
  },
  {
    industryId: 'healthcare',
    industryName: '医疗健康与临床服务',
    shortName: '医疗健康',
    pitfallSummary: '忽视合规边界、患者隐私与临床质控闭环，将科室协同成果表述为个人独立接诊或管理产出。',
    sortWeight: 30,
  },
  {
    industryId: 'education',
    industryName: '教育培训与教研',
    shortName: '教育教研',
    pitfallSummary: '仅用“学生喜爱”“提分明显”等模糊表述，缺少续费率、完课率、提分样本口径与分层教学取舍。',
    sortWeight: 40,
  },
  {
    industryId: 'finance-accounting',
    industryName: '财务会计与审计税务',
    shortName: '财会审计',
    pitfallSummary: '罗列做账与报税流程却说不清内控风险点、审计调整依据与业财口径差异处理。',
    sortWeight: 50,
  },
  {
    industryId: 'marketing',
    industryName: '市场营销与品牌增长',
    shortName: '市场增长',
    pitfallSummary: '只晒曝光量与投放总额，回避 ROI、自然流量归因、获客成本（CAC）及投放止损复盘。',
    sortWeight: 60,
  },
  {
    industryId: 'hr',
    industryName: '人力资源与组织发展',
    shortName: '人力资源',
    pitfallSummary: '停留在事务性招聘或制度宣贯，缺少关键岗位到岗周期、留存率变化及业务方冲突协调实例。',
    sortWeight: 70,
  },
  {
    industryId: 'manufacturing',
    industryName: '先进制造与工业工程',
    shortName: '先进制造',
    pitfallSummary: '泛谈降本增效与精益改善，缺少良率基线、节拍瓶颈定位（OEE/UPH）及产线变更验证数据。',
    sortWeight: 80,
  },
  {
    industryId: 'cross-border-trade',
    industryName: '跨境电商与国际贸易',
    shortName: '跨境贸易',
    pitfallSummary: '只报 GMV 增长不核算退货率、广告占比（ACOS）、汇率与头程物流波动后的净利口径。',
    sortWeight: 90,
  },
  {
    industryId: 'admin-legal',
    industryName: '行政综合与法务合规',
    shortName: '行政法务',
    pitfallSummary: '偏重日常审核与后勤流水账，缺少风险敞口量化、重大合同谈判底线取舍及突发危机处置复盘。',
    sortWeight: 100,
  },
  {
    industryId: 'real-estate-property',
    industryName: '地产开发与商业物业',
    shortName: '地产物业',
    pitfallSummary: '只强调项目体量或签约总额，忽略去化周期、收缴率、坪效与客诉压降等可归因经营指标。',
    sortWeight: 110,
  },
  {
    industryId: 'retail-service',
    industryName: '零售消费与连锁服务',
    shortName: '零售服务',
    pitfallSummary: '将门店整体业绩等同于个人督导功劳，缺少同店增长、连带率、损耗率与排班人效对比口径。',
    sortWeight: 120,
  },
  {
    industryId: 'media-ops',
    industryName: '新媒体内容与社区运营',
    shortName: '媒体运营',
    pitfallSummary: '拿单篇偶发爆款代表稳定方法论，缺少完播率、互动转化漏斗及冷启动复盘能力。',
    sortWeight: 130,
  },
  {
    industryId: 'finance-ib',
    industryName: '金融投行与资产管理',
    shortName: '金融投行',
    pitfallSummary: '把参与尽调或排版材料写成主导交易，缺少估值假设敏感性分析、风控底线与退出复盘。',
    sortWeight: 140,
  },
  {
    industryId: 'supply-chain',
    industryName: '供应链管理与物流采购',
    shortName: '供应链物流',
    pitfallSummary: '只说谈判降价比例却忽略交期履约率、安全库存周转天数与断供应急预案之间的权衡。',
    sortWeight: 150,
  },
  {
    industryId: 'construction',
    industryName: '建筑工程与基础设施',
    shortName: '建筑工程',
    pitfallSummary: '仅列参建项目规模，缺少工期纠偏、变更签证造价控制、安全隐患闭环与分包协同证据。',
    sortWeight: 160,
  },
  {
    industryId: 'biopharma',
    industryName: '生物医药与临床研发',
    shortName: '生物医药',
    pitfallSummary: '混淆实验辅助与独立方案设计，缺少 SOP 偏差处理、批间一致性、临床入组与法规注册节点口径。',
    sortWeight: 170,
  },
  {
    industryId: 'new-energy-auto',
    industryName: '新能源与智能汽车',
    shortName: '新能源汽车',
    pitfallSummary: '泛谈三电或智驾项目背景，缺少实测工况指标、功能安全/车规级验证闭环与量产成本权衡。',
    sortWeight: 180,
  },
  {
    industryId: 'consulting-ba',
    industryName: '管理咨询与商业分析',
    shortName: '咨询商分',
    pitfallSummary: '重框架 PPT 轻落地追踪，缺少核心假设证伪过程、客户高层对齐策略及方案执行后的业务回溯。',
    sortWeight: 190,
  },
  {
    industryId: 'gov-enterprise',
    industryName: '政企数字化与公共服务',
    shortName: '政企公服',
    pitfallSummary: '只强调中标金额或上线验收，缺少多部门流程打通阻力、信创与等保合规取舍及真实活跃度数据。',
    sortWeight: 200,
  },
];

export const INDUSTRY_META_MAP: Readonly<Record<string, IndustryMeta>> = Object.fromEntries(
  INDUSTRY_METAS.map((meta) => [meta.industryId, meta]),
);

export function getIndustryMeta(industryId: string): IndustryMeta | undefined {
  return INDUSTRY_META_MAP[industryId];
}
