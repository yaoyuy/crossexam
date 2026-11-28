import { useMemo, useState } from 'react';
import type { TemplateLibrary } from '../../api.ts';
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
}

interface RadarScore {
  jd: RadarJd;
  matchPct: number;
  priority: 'P0 主投' | 'P1 冲刺' | 'P2 补齐后投';
  matched: string[];
  missing: string[];
  totalKeywords: number;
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
    text: '熟练掌握 TypeScript、React、Node.js、SSE 流式渲染、REST API 设计；有 MySQL 或 SQLite、Redis 缓存优化经验；熟悉 Docker 与自动化测试，能独立负责端到端交付。',
  },
  {
    id: 'jd-2',
    title: '高并发后端工程师（交易核心）',
    text: '精通 Go 或 Java、MySQL 分库分表、Redis 分布式锁、Kafka 消息队列、Kubernetes 集群治理、分布式事务与全链路压测，保障 99.99% 可用性。',
  },
];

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

  // 英文技术词
  const enTokens = jdText.match(/[A-Za-z][A-Za-z0-9.+#/-]{1,18}/g) ?? [];
  for (const token of enTokens) {
    const key = token.toLowerCase();
    if (key.length < 2 || seen.has(key) || /^(and|the|for|with|from|that|this|are|has)$/i.test(key)) continue;
    seen.add(key);
    found.push(token);
  }

  // 补充中文 2-4 字短语（按标点与空格切分）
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

  return { jd, matchPct, priority, matched, missing, totalKeywords };
}

export default function JdRadarPage(props: JdRadarPageProps) {
  const [resumeText, setResumeText] = useState<string>(() =>
    props.initialResume && props.initialResume.trim().length > 0 ? props.initialResume : DEFAULT_RESUME,
  );
  const [jds, setJds] = useState<RadarJd[]>(DEFAULT_JDS);
  const [pickTplId, setPickTplId] = useState<string>('');

  const templates = props.templateLib?.templates ?? [];

  const ranked = useMemo(() => {
    const valid = jds.filter((item) => item.text.trim().length > 0);
    return valid.map((jd) => evaluateJd(resumeText, jd)).sort((a, b) => b.matchPct - a.matchPct);
  }, [resumeText, jds]);

  const handleAddBlank = () => {
    if (jds.length >= 5) return;
    setJds((prev) => [
      ...prev,
      { id: 'jd-' + String(Date.now()), title: '目标岗位 ' + String(prev.length + 1), text: '' },
    ]);
  };

  const handleImportTemplate = (tplId: string) => {
    const tpl = templates.find((item) => item.id === tplId);
    if (tpl === undefined) return;
    setJds((prev) => {
      if (prev.length >= 5) {
        return [...prev.slice(0, 4), { id: 'tpl-' + tpl.id + '-' + String(Date.now()), title: tpl.title, text: tpl.jd }];
      }
      return [...prev, { id: 'tpl-' + tpl.id + '-' + String(Date.now()), title: tpl.title, text: tpl.jd }];
    });
    setPickTplId('');
  };

  const handleUpdateJd = (id: string, patch: Partial<RadarJd>) => {
    setJds((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleRemoveJd = (id: string) => {
    if (jds.length <= 1) return;
    setJds((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5" data-tool-page="jd-radar">
      <header className="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-info-bg)] text-[var(--cx-info-fg)]">
            <Icon name="target" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">多岗位 JD 匹配雷达</h1>
              <span className="badge badge-sky">1–5 份 JD 横向比对</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              实时算出每份 JD 的匹配度百分比与投递优先级，绿色标出命中技能，橙色标出缺失核心词。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {templates.length > 0 ? (
            <select
              aria-label="从 36 岗位模板导入 JD"
              className="field w-[220px] py-1.5 text-[12.5px]"
              value={pickTplId}
              onChange={(e) => {
                const val = e.target.value;
                setPickTplId(val);
                if (val !== '') handleImportTemplate(val);
              }}
            >
              <option value="">+ 从 36 岗位模板一键导入…</option>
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
            disabled={jds.length >= 5}
            onClick={handleAddBlank}
          >
            <Icon name="plus" size={14} />
            新增 JD ({jds.length}/5)
          </button>
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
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
              className="field min-h-[120px] resize-y text-[12.5px] leading-relaxed"
              placeholder="粘贴你的简历正文，系统会与下方多份 JD 实时交叉比对…"
              value={resumeText}
              onChange={(e) => setResumeText(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-3">
            {jds.map((jd, idx) => (
              <div key={jd.id} className="card flex flex-col gap-2 p-4">
                <div className="flex items-center gap-2">
                  <span className="badge badge-muted font-mono">JD {idx + 1}</span>
                  <input
                    type="text"
                    className="field flex-1 py-1.5 text-[13px] font-medium"
                    value={jd.title}
                    placeholder="输入岗位名称…"
                    onChange={(e) => handleUpdateJd(jd.id, { title: e.target.value })}
                  />
                  {jds.length > 1 ? (
                    <button
                      type="button"
                      className="btn btn-quiet px-2 py-1 text-ink-400"
                      aria-label="删除这份 JD"
                      onClick={() => handleRemoveJd(jd.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  ) : null}
                </div>
                <textarea
                  className="field min-h-[88px] resize-y text-[12.5px] leading-relaxed"
                  placeholder="粘贴该岗位 JD 要求或职责描述…"
                  value={jd.text}
                  onChange={(e) => handleUpdateJd(jd.id, { text: e.target.value })}
                />
              </div>
            ))}
          </div>
        </section>

        {/* 右栏：投递优先级排序与命中/缺失雷达 */}
        <section className="flex flex-col gap-4">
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
                        </div>
                        <span className="font-mono text-[20px] font-bold text-ink-100">{row.matchPct}%</span>
                      </div>

                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                        <div
                          className={
                            'h-full rounded-full transition-all duration-300 ' +
                            (row.matchPct >= 65 ? 'bg-mint-500' : row.matchPct >= 40 ? 'bg-ember-500' : 'bg-rose-ink')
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
