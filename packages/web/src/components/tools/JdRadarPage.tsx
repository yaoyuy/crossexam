import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  analyzeJdRisks,
  JD_RISK_CATEGORY_LABELS,
} from '@crossexam/shared/jdRiskEngine.ts';
import type { JdRiskHit } from '@crossexam/shared/jdRiskEngine.ts';
import type { TemplateLibrary } from '../../api.ts';
import {
  fetchCatalogIndex,
  fetchRoleDetail,
  useFavorites,
} from '../../catalogClient.ts';
import type {
  CatalogCompetencyItem,
  CatalogIndexData,
  CatalogRoleDetail,
} from '../../catalogClient.ts';
import { Icon } from '../Icon.tsx';

export interface JdRadarPageProps {
  initialResume?: string;
  templateLib: TemplateLibrary | null;
  onDrillForJd: (resumeText: string, jdTitle: string, jdText: string) => void;
}

interface RadarJd {
  id: string;
  title: string;
  text: string;
  sourceRoleId?: string;
  competencyModel?: CatalogCompetencyItem[];
}

interface RadarScore {
  jd: RadarJd;
  matchPct: number;
  priority: 'P0 主投' | 'P1 冲刺' | 'P2 补齐后投';
  matched: string[];
  missing: string[];
  totalKeywords: number;
  riskCount: number;
  highRiskCount: number;
}

const DEFAULT_RESUME = `林屿 · 高级全栈 / 后端工程师
- 使用 TypeScript、React、Node.js、Go 构建高并发 Web 服务与实时流式平台。
- 负责 MySQL 索引优化与 Redis 缓存治理，接口 P99 延迟从 420ms 降至 135ms。
- 主导 Docker 容器化部署、CI/CD 流水线与 Prometheus 监控告警体系。
- 具备微服务拆分、Kafka 异步削峰、接口鉴权与自动化测试经验。`;

const DEFAULT_JDS: RadarJd[] = [
  {
    id: 'jd-1',
    title: '全栈研发工程师（AI 应用方向）',
    text: '熟练掌握 TypeScript、React、Node.js、SSE 流式渲染、REST API 设计；有 MySQL 或 SQLite、Redis 缓存优化经验；熟悉 Docker 与自动化测试，能独立负责端到端交付。团队创业氛围浓厚，弹性工作制，抗压能力强，薪酬富有竞争力，完成上级交办的其他工作。',
  },
  {
    id: 'jd-2',
    title: '高并发后端工程师（交易核心）',
    text: '精通 Go 或 Java、MySQL 分库分表、Redis 分布式锁、Kafka 消息队列、Kubernetes 集群治理、分布式事务与全链路压测，保障 99.99% 可用性。',
  },
];

const SAMPLE_RISKY_JD = `增长与商业化全栈负责人（急招）
岗位职责：
1. 从0到1独立搭建增长中台体系，一专多能，兼顾前端、后端与数据分析，完成上级交办的其他工作。
2. 团队创业氛围浓、节奏非常快，需抗压能力强、接受阶段性加班，弹性工作制，提供免费晚餐与晚9点后打车报销。
薪资福利：
- 薪酬富有竞争力，无责底薪+高额提成，16薪起，期权激励丰厚，能力决定薪资。
- 试用期 6 个月，试用期薪资打八折，转正看表现；实行严格末位淘汰机制。`;

const STOP_WORDS = new Set([
  '熟悉', '精通', '熟练', '掌握', '负责', '参与', '具备', '良好', '优先', '相关', '工作', '经验',
  '能力', '团队', '协作', '沟通', '系统', '平台', '服务', '研发', '开发', '工程师', '岗位',
  '要求', '职责', '以上', '本科', '学历', '方向', '核心', '支持', '实现', '进行', '以及',
  '能够', '独立', '完成', '项目', '产品', '业务', '技术', '问题', '解决', '优化', '设计',
]);

const DOMAIN_TERMS = [
  'TypeScript', 'JavaScript', 'React', 'Vue', 'Node.js', 'Go', 'Java', 'Python', 'C++', 'Rust',
  'MySQL', 'PostgreSQL', 'SQLite', 'Redis', 'Kafka', 'RabbitMQ', 'Elasticsearch', 'MongoDB',
  'Docker', 'Kubernetes', 'K8s', 'Linux', 'Nginx', 'CI/CD', 'Prometheus', 'Grafana',
  'GraphQL', 'gRPC', 'REST', 'SSE', 'WebSocket', 'PyTorch', 'LLM', 'RAG', 'Prompt', 'Agent',
  '微服务', '分布式事务', '分库分表', '分布式锁', '消息队列', '缓存治理', '索引优化', '全链路压测',
  '容器化', '高并发', '监控告警', '自动化测试', '流式渲染', '性能调优', '数据分析', 'SQL',
  'A/B测试', '增长策略', '用户画像', '风控模型', '合规审计', '供应链', '财务建模', '临床试验',
];

function extractKeywords(jdText: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const lower = jdText.toLowerCase();

  for (const term of DOMAIN_TERMS) {
    const key = term.toLowerCase();
    if (lower.includes(key) && !seen.has(key)) {
      seen.add(key);
      found.push(term);
    }
  }

  const enTokens = jdText.match(/[A-Za-z][A-Za-z0-9.+#/-]{1,18}/g) ?? [];
  for (const token of enTokens) {
    const key = token.toLowerCase();
    if (key.length < 2 || seen.has(key) || /^(and|the|for|with|from|that|this|are|has)$/i.test(key)) continue;
    seen.add(key);
    found.push(token);
  }

  if (found.length < 8) {
    const segments = jdText.split(/[\s,，。；;、：:（）()/\n]+/);
    for (const seg of segments) {
      const s = seg.trim();
      if (s.length < 2 || s.length > 6 || STOP_WORDS.has(s)) continue;
      if (/^[\u4e00-\u9fa5]{2,6}$/.test(s) && !seen.has(s)) {
        seen.add(s);
        found.push(s);
      }
      if (found.length >= 16) break;
    }
  }

  return found.slice(0, 18);
}

function evaluateJd(resumeText: string, jd: RadarJd): RadarScore {
  const keywords = extractKeywords(jd.text);
  const resumeLower = resumeText.toLowerCase();
  const matched: string[] = [];
  const missing: string[] = [];

  for (const kw of keywords) {
    const norm = kw.toLowerCase();
    const hit =
      resumeLower.includes(norm) ||
      (norm === 'k8s' && resumeLower.includes('kubernetes')) ||
      (norm === 'kubernetes' && resumeLower.includes('k8s'));
    if (hit) matched.push(kw);
    else missing.push(kw);
  }

  const totalKeywords = keywords.length;
  const matchPct = totalKeywords === 0 ? 0 : Math.round((matched.length / totalKeywords) * 100);
  const priority: RadarScore['priority'] =
    matchPct >= 65 ? 'P0 主投' : matchPct >= 40 ? 'P1 冲刺' : 'P2 补齐后投';
  const riskReport = analyzeJdRisks(jd.text);

  return {
    jd,
    matchPct,
    priority,
    matched,
    missing,
    totalKeywords,
    riskCount: riskReport.summary.totalHits,
    highRiskCount: riskReport.summary.highCount,
  };
}

interface HighlightSegment {
  text: string;
  hit?: JdRiskHit;
  key: string;
}

function buildHighlightedSegments(text: string, hits: JdRiskHit[]): HighlightSegment[] {
  if (!text) return [];
  if (hits.length === 0) return [{ text, key: 'plain-0' }];

  // 合并重叠区间，保留最先命中的规则
  const nonOverlapping: JdRiskHit[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start < cursor) continue;
    nonOverlapping.push(hit);
    cursor = hit.end;
  }

  const segments: HighlightSegment[] = [];
  let pos = 0;
  for (const hit of nonOverlapping) {
    if (hit.start > pos) {
      segments.push({ text: text.slice(pos, hit.start), key: `p-${pos}` });
    }
    segments.push({
      text: text.slice(hit.start, hit.end),
      hit,
      key: `h-${hit.ruleId}-${hit.start}`,
    });
    pos = hit.end;
  }
  if (pos < text.length) {
    segments.push({ text: text.slice(pos), key: `p-${pos}` });
  }
  return segments;
}

function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  return Promise.resolve(false);
}

export default function JdRadarPage(props: JdRadarPageProps) {
  const favorites = useFavorites();

  const [resumeText, setResumeText] = useState<string>(() =>
    props.initialResume && props.initialResume.trim().length > 0 ? props.initialResume : DEFAULT_RESUME,
  );
  const [jds, setJds] = useState<RadarJd[]>(DEFAULT_JDS);
  const [activeJdId, setActiveJdId] = useState<string>(DEFAULT_JDS[0]!.id);
  const [pickTplId, setPickTplId] = useState<string>('');

  // 160 岗位库联动选择器状态
  const [catalogIndex, setCatalogIndex] = useState<CatalogIndexData | null>(null);
  const [pickedIndustryId, setPickedIndustryId] = useState<string>('');
  const [pickedRoleId, setPickedRoleId] = useState<string>('');
  const [loadingRole, setLoadingRole] = useState<boolean>(false);
  const [loadedRoleDetail, setLoadedRoleDetail] = useState<CatalogRoleDetail | null>(null);
  const [catalogLoadNote, setCatalogLoadNote] = useState<string | null>(null);

  // JD 黑话排雷交互状态
  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const [copiedHitKey, setCopiedHitKey] = useState<string | null>(null);

  const templates = props.templateLib?.templates ?? [];

  useEffect(() => {
    let cancelled = false;
    fetchCatalogIndex(false)
      .then((data) => {
        if (cancelled) return;
        setCatalogIndex(data);
        const firstIndustry = data.industries[0];
        if (firstIndustry) {
          setPickedIndustryId(firstIndustry.industryId);
        }
      })
      .catch(() => {
        // 离线或无服务端时静默降级，不影响原有模板选择器
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const industryRoles = useMemo(() => {
    if (!catalogIndex || !pickedIndustryId) return [];
    return catalogIndex.roles.filter((r) => r.industryId === pickedIndustryId);
  }, [catalogIndex, pickedIndustryId]);

  const ranked = useMemo(() => {
    const valid = jds.filter((item) => item.text.trim().length > 0);
    return valid.map((jd) => evaluateJd(resumeText, jd)).sort((a, b) => b.matchPct - a.matchPct);
  }, [resumeText, jds]);

  const activeJd = useMemo(
    () => jds.find((j) => j.id === activeJdId) ?? jds[0] ?? null,
    [jds, activeJdId],
  );

  const riskReport = useMemo(
    () => analyzeJdRisks(activeJd?.text ?? ''),
    [activeJd?.text],
  );

  const highlightedSegments = useMemo(
    () => buildHighlightedSegments(activeJd?.text ?? '', riskReport.hits),
    [activeJd?.text, riskReport.hits],
  );

  const handleLoadCatalogRole = useCallback(async (roleId: string) => {
    if (!roleId) return;
    setPickedRoleId(roleId);
    setLoadingRole(true);
    setCatalogLoadNote(null);
    try {
      const detail = await fetchRoleDetail(roleId, false);
      setLoadedRoleDetail(detail);
      const nextId = 'cat-' + detail.id + '-' + String(Date.now());
      const nextJd: RadarJd = {
        id: nextId,
        title: `${detail.title}（${detail.industryName}）`,
        text: detail.sampleJd || detail.summary,
        sourceRoleId: detail.id,
        competencyModel: detail.competencyModel,
      };
      setJds((prev) => (prev.length >= 5 ? [...prev.slice(0, 4), nextJd] : [...prev, nextJd]));
      setActiveJdId(nextId);
      setSelectedHitKey(null);
      setCatalogLoadNote(`已载入「${detail.title}」参考 JD 与 5 维能力模型`);
    } catch (err) {
      setCatalogLoadNote(err instanceof Error ? err.message : '载入岗位参考 JD 失败');
    } finally {
      setLoadingRole(false);
    }
  }, []);

  const handleAddBlank = () => {
    if (jds.length >= 5) return;
    const nextId = 'jd-' + String(Date.now());
    setJds((prev) => [
      ...prev,
      { id: nextId, title: '目标岗位 ' + String(prev.length + 1), text: '' },
    ]);
    setActiveJdId(nextId);
  };

  const handleImportTemplate = (tplId: string) => {
    const tpl = templates.find((item) => item.id === tplId);
    if (tpl === undefined) return;
    const nextId = 'tpl-' + tpl.id + '-' + String(Date.now());
    setJds((prev) => {
      if (prev.length >= 5) {
        return [...prev.slice(0, 4), { id: nextId, title: tpl.title, text: tpl.jd }];
      }
      return [...prev, { id: nextId, title: tpl.title, text: tpl.jd }];
    });
    setActiveJdId(nextId);
    setPickTplId('');
  };

  const handleLoadRiskySample = () => {
    const nextId = 'risk-sample-' + String(Date.now());
    const sample: RadarJd = {
      id: nextId,
      title: '增长与商业化全栈负责人（黑话排雷示例）',
      text: SAMPLE_RISKY_JD,
    };
    setJds((prev) => (prev.length >= 5 ? [...prev.slice(0, 4), sample] : [...prev, sample]));
    setActiveJdId(nextId);
    setSelectedHitKey(null);
  };

  const handleUpdateJd = (id: string, patch: Partial<RadarJd>) => {
    setJds((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleRemoveJd = (id: string) => {
    if (jds.length <= 1) return;
    setJds((prev) => {
      const next = prev.filter((item) => item.id !== id);
      if (activeJdId === id && next[0]) {
        setActiveJdId(next[0].id);
      }
      return next;
    });
  };

  const handleCopyCounter = async (hitKey: string, text: string) => {
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopiedHitKey(hitKey);
      window.setTimeout(() => {
        setCopiedHitKey((curr) => (curr === hitKey ? null : curr));
      }, 2000);
    }
  };

  const riskLevelBadge =
    riskReport.summary.riskLevel === 'critical' || riskReport.summary.riskLevel === 'high'
      ? 'badge-danger'
      : riskReport.summary.riskLevel === 'medium'
        ? 'badge-warn'
        : 'badge-solid';

  const riskLevelLabel =
    riskReport.summary.riskLevel === 'critical'
      ? '高危黑话密集'
      : riskReport.summary.riskLevel === 'high'
        ? '存在明显风险'
        : riskReport.summary.riskLevel === 'medium'
          ? '存在局部隐患'
          : '表述相对规范';

  const displayCompetency = activeJd?.competencyModel ?? loadedRoleDetail?.competencyModel ?? [];

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5" data-tool-page="jd-radar">
      {/* 顶栏 */}
      <header className="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-info-bg)] text-[var(--cx-info-fg)]">
            <Icon name="target" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                多岗位 JD 匹配雷达 · 黑话排雷
              </h1>
              <span className="badge badge-sky">1–5 份 JD 比对</span>
              <span className="badge badge-ember">8 类黑话三元组</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              实时计算岗位匹配度与投递优先级，同时毫秒级扫描 JD 隐性加班、薪资画饼与职责无边界风险，并联动 160 岗位参考库。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {templates.length > 0 ? (
            <select
              aria-label="从 36 岗位模板导入 JD"
              className="field w-[200px] py-1.5 text-[12.5px]"
              value={pickTplId}
              onChange={(e) => {
                const val = e.target.value;
                setPickTplId(val);
                if (val !== '') handleImportTemplate(val);
              }}
            >
              <option value="">+ 从快速模板导入…</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  [{tpl.industry}] {tpl.title}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            className="btn btn-quiet"
            onClick={handleLoadRiskySample}
          >
            <Icon name="alert" size={14} />
            载入黑话示例 JD
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            disabled={jds.length >= 5}
            onClick={handleAddBlank}
          >
            <Icon name="plus" size={14} />
            新增 JD ({jds.length}/5)
          </button>
        </div>
      </header>

      {/* 从 160 岗位库载入参考 JD 与能力模型（按行业选岗） */}
      {catalogIndex && catalogIndex.industries.length > 0 ? (
        <section className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="badge badge-ember">160 岗位库联动</span>
            <span className="text-[12.5px] font-medium text-ink-200">
              从 160 岗位库载入参考 JD 与 5 维能力模型
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="选择行业"
              className="field w-[165px] py-1.5 text-[12.5px]"
              value={pickedIndustryId}
              onChange={(e) => {
                setPickedIndustryId(e.target.value);
                setPickedRoleId('');
              }}
            >
              {catalogIndex.industries.map((ind) => (
                <option key={ind.industryId} value={ind.industryId}>
                  {ind.shortName}（{ind.roleCount}）
                </option>
              ))}
            </select>
            <select
              aria-label="选择参考岗位"
              className="field w-[215px] py-1.5 text-[12.5px]"
              value={pickedRoleId}
              disabled={loadingRole || industryRoles.length === 0}
              onChange={(e) => void handleLoadCatalogRole(e.target.value)}
            >
              <option value="">{loadingRole ? '正在载入参考 JD…' : '选择岗位一键载入 JD…'}</option>
              {industryRoles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.title}
                </option>
              ))}
            </select>
            {catalogLoadNote ? (
              <span className="text-[12px] text-[var(--cx-ok-fg)]">✓ {catalogLoadNote}</span>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        {/* 左栏：简历 + 1-5 份 JD 编辑 */}
        <section className="flex flex-col gap-4">
          <div className="card flex flex-col gap-2.5 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-ink-100">当前比对简历</h2>
              <button
                type="button"
                className="btn btn-quiet px-2 py-1 text-[12px]"
                onClick={() => setResumeText(DEFAULT_RESUME)}
              >
                载入示例简历
              </button>
            </div>
            <textarea
              className="field min-h-[115px] resize-y text-[12.5px] leading-relaxed"
              placeholder="粘贴你的简历正文，系统会与下方多份 JD 实时交叉比对…"
              value={resumeText}
              onChange={(e) => setResumeText(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-3">
            {jds.map((jd, idx) => {
              const isActive = activeJd?.id === jd.id;
              const hitsCount = analyzeJdRisks(jd.text).summary.totalHits;
              return (
                <div
                  key={jd.id}
                  onClick={() => setActiveJdId(jd.id)}
                  className={
                    'card flex flex-col gap-2 p-4 transition-all ' +
                    (isActive ? 'ring-2 ring-ember-500/70' : '')
                  }
                >
                  <div className="flex items-center gap-2">
                    <span className="badge badge-muted font-mono">JD {idx + 1}</span>
                    <input
                      type="text"
                      className="field flex-1 py-1.5 text-[13px] font-medium"
                      value={jd.title}
                      placeholder="输入岗位名称…"
                      onFocus={() => setActiveJdId(jd.id)}
                      onChange={(e) => handleUpdateJd(jd.id, { title: e.target.value })}
                    />
                    {hitsCount > 0 ? (
                      <span className="badge badge-danger shrink-0 tabular-nums">
                        {hitsCount} 处风险
                      </span>
                    ) : (
                      <span className="badge badge-solid shrink-0">0 风险</span>
                    )}
                    {jds.length > 1 ? (
                      <button
                        type="button"
                        className="btn btn-quiet px-2 py-1 text-ink-400"
                        aria-label="删除这份 JD"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveJd(jd.id);
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    ) : null}
                  </div>
                  <textarea
                    className="field min-h-[92px] resize-y text-[12.5px] leading-relaxed"
                    placeholder="粘贴该岗位 JD 要求或职责描述…"
                    value={jd.text}
                    onFocus={() => setActiveJdId(jd.id)}
                    onChange={(e) => handleUpdateJd(jd.id, { text: e.target.value })}
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* 右栏：JD 黑话排雷（8 类风险三元组）+ 投递优先级排序 + 能力模型 */}
        <section className="flex flex-col gap-4">
          {/* JD 黑话排雷分析区 */}
          <div
            data-shot="jd-risk-panel"
            className="card flex flex-col gap-3.5 p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-[14.5px] font-semibold text-ink-100">
                  JD 黑话排雷（8 类风险三元组）
                </h2>
                <span className={'badge ' + riskLevelBadge}>
                  {riskLevelLabel} · 风险分 {riskReport.summary.riskScore}
                </span>
              </div>
              <span className="font-mono text-[11.5px] text-ink-400 tabular-nums">
                命中 {riskReport.summary.totalHits} 处（高危 {riskReport.summary.highCount} / 中危{' '}
                {riskReport.summary.mediumCount}）
              </span>
            </div>

            {/* 切换正在排雷的 JD 胶囊 */}
            {jds.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                {jds.map((jd, idx) => {
                  const selected = activeJd?.id === jd.id;
                  return (
                    <button
                      key={jd.id}
                      type="button"
                      onClick={() => {
                        setActiveJdId(jd.id);
                        setSelectedHitKey(null);
                      }}
                      className={
                        'cursor-pointer rounded-full px-3 py-1 text-[11.5px] font-medium transition-colors ' +
                        (selected
                          ? 'bg-ember-500 text-white'
                          : 'bg-[var(--cx-surface-2)] text-ink-300 hover:text-ink-100')
                      }
                    >
                      JD {idx + 1} · {jd.title.slice(0, 14) || '未命名'}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* 毫秒级原文标红预览 */}
            {activeJd && activeJd.text.trim().length > 0 ? (
              <div className="rounded-[12px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5 text-[12.5px] leading-relaxed text-ink-200 whitespace-pre-wrap">
                {highlightedSegments.map((seg) => {
                  if (!seg.hit) return <span key={seg.key}>{seg.text}</span>;
                  const hit = seg.hit;
                  const hitKey = `${hit.ruleId}-${hit.start}`;
                  const active = selectedHitKey === hitKey;
                  return (
                    <button
                      key={seg.key}
                      type="button"
                      onClick={() => setSelectedHitKey(active ? null : hitKey)}
                      className={
                        'mx-0.5 inline cursor-pointer rounded-[5px] px-1.5 py-0.5 font-medium transition-colors ' +
                        (hit.severity === 'high'
                          ? active
                            ? 'bg-rose-ink text-white'
                            : 'bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)] underline decoration-rose-ink/50'
                          : active
                            ? 'bg-ember-500 text-white'
                            : 'bg-[var(--cx-warn-bg)] text-[var(--cx-warn-fg)] underline decoration-ember-500/50')
                      }
                      title={`点击查看「${JD_RISK_CATEGORY_LABELS[hit.category]}」拆解与反问话术`}
                    >
                      {seg.text}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="py-4 text-center text-[12.5px] text-ink-400">
                在左侧输入或导入 JD 正文后，系统将毫秒级高亮黑话条款并生成反问话术。
              </p>
            )}

            {/* 三元组列表：原文标红 → 白话拆解 → 高情商反问话术 + 一键收藏至剧本夹 */}
            {riskReport.hits.length === 0 ? (
              <div className="rounded-[12px] bg-[var(--cx-ok-bg)] px-3.5 py-3 text-[12.5px] text-[var(--cx-ok-fg)]">
                未在这份 JD 中检出典型黑话陷阱条款（已自动豁免「不鼓励加班」等否定排除语境）。
              </div>
            ) : (
              <div className="flex max-h-[360px] flex-col gap-2.5 overflow-y-auto pr-1">
                {riskReport.hits.map((hit) => {
                  const hitKey = `${hit.ruleId}-${hit.start}`;
                  const scriptFavId = `jd-risk-${hit.ruleId}`;
                  const isSaved = favorites.isScriptFavorite(scriptFavId);
                  const isCopied = copiedHitKey === hitKey;
                  const focused = selectedHitKey === hitKey;
                  return (
                    <article
                      key={hitKey}
                      className={
                        'flex flex-col gap-2 rounded-[13px] border p-3 text-[12px] transition-all ' +
                        (focused
                          ? 'border-ember-500 bg-[var(--cx-ember-bg)]/40'
                          : 'border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)]')
                      }
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={
                              'badge ' + (hit.severity === 'high' ? 'badge-danger' : 'badge-warn')
                            }
                          >
                            {JD_RISK_CATEGORY_LABELS[hit.category]}
                          </span>
                          <span className="rounded-[6px] bg-[var(--cx-err-bg)] px-2 py-0.5 font-mono text-[11.5px] font-semibold text-[var(--cx-err-fg)]">
                            「{hit.matchedText}」
                          </span>
                        </div>
                        <span className="font-mono text-[10.5px] text-ink-400">{hit.ruleId}</span>
                      </div>

                      <p className="leading-relaxed text-ink-200">
                        <strong className="text-ink-100">白话拆解：</strong>
                        {hit.plainMeaning}
                      </p>

                      <div className="rounded-[10px] bg-[var(--cx-surface)] p-2.5 text-ink-100">
                        <p className="text-[11px] font-semibold text-ember-500">高情商反问话术</p>
                        <p className="mt-1 leading-relaxed">{hit.counterQuestion}</p>
                        <div className="mt-2 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyCounter(hitKey, hit.counterQuestion)}
                            className={
                              'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                              (isCopied
                                ? 'border-[var(--cx-ok-fg)]/30 bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                                : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ink-100')
                            }
                          >
                            <Icon name={isCopied ? 'check' : 'clipboard'} size={11} />
                            {isCopied ? '✓ 已复制' : '复制话术'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              favorites.toggleScriptFavorite({
                                id: scriptFavId,
                                roleId: activeJd?.sourceRoleId ?? 'jd-radar',
                                roleTitle: activeJd?.title.trim() || 'JD 排雷反问',
                                tier: 'counter',
                                question: hit.counterQuestion,
                                note: hit.plainMeaning,
                                tag: JD_RISK_CATEGORY_LABELS[hit.category],
                              })
                            }
                            className={
                              'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                              (isSaved
                                ? 'border-ember-500/40 bg-[var(--cx-ember-bg)] text-ember-500'
                                : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ember-500')
                            }
                          >
                            <Icon name={isSaved ? 'check' : 'star'} size={11} />
                            {isSaved ? '✓ 已收藏至剧本夹' : '收藏至剧本夹'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* 联动载入的 5 维能力模型 */}
          {displayCompetency.length > 0 ? (
            <div className="card flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[13.5px] font-semibold text-ink-100">
                  参考岗位 5 维能力模型
                </h2>
                <span className="text-[11.5px] text-ink-400">来自 160 岗位题库</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {displayCompetency.map((item) => (
                  <div
                    key={item.domain}
                    className="flex flex-col gap-1 rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                  >
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-ink-200">{item.domain}</span>
                      <span className="font-mono font-semibold text-ink-100 tabular-nums">
                        {item.weight}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                      <div
                        className="h-full rounded-full bg-ember-500"
                        style={{ width: `${Math.min(100, Math.max(8, item.weight * 2.5))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 投递优先级排序与命中/缺失雷达 */}
          <div className="card flex flex-col gap-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-ink-100">投递优先级排序</h2>
              <span className="text-[12px] text-ink-400">按关键词覆盖率实时排序</span>
            </div>

            {ranked.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-ink-400">请至少填写一份非空 JD 正文。</p>
            ) : (
              <div className="flex flex-col gap-3.5">
                {ranked.map((row, rankIdx) => {
                  const priorityBadge =
                    row.priority === 'P0 主投'
                      ? 'badge-solid'
                      : row.priority === 'P1 冲刺'
                        ? 'badge-ember'
                        : 'badge-warn';
                  return (
                    <article
                      key={row.jd.id}
                      className="flex flex-col gap-3 rounded-[14px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--cx-surface-2)] font-mono text-[11px] font-semibold text-ink-200">
                            #{rankIdx + 1}
                          </span>
                          <h3 className="truncate text-[14px] font-semibold text-ink-100">
                            {row.jd.title.trim() || '未命名岗位'}
                          </h3>
                          <span className={'badge ' + priorityBadge}>{row.priority}</span>
                          {row.riskCount > 0 ? (
                            <span className="badge badge-danger tabular-nums">
                              {row.riskCount} 风险
                            </span>
                          ) : null}
                        </div>
                        <span className="font-mono text-[20px] font-bold text-ink-100 tabular-nums">
                          {row.matchPct}%
                        </span>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                        <div
                          className={
                            'h-full rounded-full transition-all duration-300 ' +
                            (row.matchPct >= 65
                              ? 'bg-mint-500'
                              : row.matchPct >= 40
                                ? 'bg-ember-500'
                                : 'bg-rose-ink')
                          }
                          style={{ width: String(row.matchPct) + '%' }}
                        />
                      </div>

                      <div className="flex flex-col gap-2 text-[12px]">
                        <div>
                          <span className="font-medium text-[var(--cx-ok-fg)]">
                            命中技能（{row.matched.length}）：
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {row.matched.length === 0 ? (
                              <span className="text-ink-400">暂无直接命中</span>
                            ) : (
                              row.matched.map((kw) => (
                                <span key={kw} className="badge badge-solid">
                                  {kw}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                        <div>
                          <span className="font-medium text-ember-500">
                            缺失核心词（{row.missing.length}）：
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {row.missing.length === 0 ? (
                              <span className="text-[var(--cx-ok-fg)]">核心词已全部覆盖</span>
                            ) : (
                              row.missing.map((kw) => (
                                <span key={kw} className="badge badge-ember">
                                  {kw}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex justify-end border-t border-[var(--cx-hair)] pt-2.5">
                        <button
                          type="button"
                          className="btn btn-primary py-1.5 text-[12.5px]"
                          onClick={() => props.onDrillForJd(resumeText, row.jd.title, row.jd.text)}
                        >
                          <Icon name="interview" size={13} />
                          去质询台针对此岗演练
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
