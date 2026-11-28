import { useMemo, useState } from 'react';
import type { TemplateLibrary } from '../../api.ts';
import { Icon } from '../Icon.tsx';

export interface PlaybooksPageProps {
  templateLib: TemplateLibrary | null;
  templateBusy: boolean;
  onApplyTemplate: (id: string) => void;
}

type PlaybookTab = 'templates' | 'counter';
type CounterDim = '团队' | '技术债' | '业务' | '晋升' | '流程';

interface CounterScript {
  id: string;
  dim: CounterDim;
  question: string;
  signal: string;
  pitfall: string;
}

const COUNTER_DIMS: CounterDim[] = ['团队', '技术债', '业务', '晋升', '流程'];

const COUNTER_SCRIPTS: CounterScript[] = [
  // 团队 (4)
  {
    id: 'team-1',
    dim: '团队',
    question: '这个岗位入职前 90 天，您最期待我独立交付哪一项具体成果？',
    signal: '判断岗位是救火坑位还是清晰增长位，顺便锚定试用期考核标准。',
    pitfall: '不要问「平时加班多不多」，改问交付节奏与考核预期更专业。',
  },
  {
    id: 'team-2',
    dim: '团队',
    question: '目前团队里资深与新人比例大概是多少？遇到疑难决策时通常怎么拍板？',
    signal: '了解是否有导师带教与技术评审机制，避免进组后孤立无援。',
    pitfall: '避免把语气问成质疑管理，重点放在协作方式上。',
  },
  {
    id: 'team-3',
    dim: '团队',
    question: '这个岗位是业务扩张新增 HC，还是接替原同事离职？交接文档是否齐全？',
    signal: '识别隐性离职率与历史遗留烂摊子风险。',
    pitfall: '听完回答后注意观察面试官是否回避离职原因。',
  },
  {
    id: 'team-4',
    dim: '团队',
    question: '跨部门协作（如产品、算法、运维）中，目前最耗精力的摩擦点是什么？',
    signal: '提前看清组织边界与推诿成本。',
    pitfall: '保持好奇与共情，不要急着点评对方流程。',
  },
  // 技术债 (4)
  {
    id: 'tech-1',
    dim: '技术债',
    question: '核心系统过去半年最痛的一次线上故障是什么？事后做了哪些结构性改进？',
    signal: '检验团队复盘文化：是追责背锅还是真正修机制。',
    pitfall: '不要追问涉密细节，聚焦架构演进与监控建设。',
  },
  {
    id: 'tech-2',
    dim: '技术债',
    question: '日常迭代中，业务需求与技术债治理大概各占多少排期比例？',
    signal: '判断团队是否长期透支工程质量、有没有重构窗口。',
    pitfall: '如果回答「全靠大家业余时间优化」，需警惕高强度救火。',
  },
  {
    id: 'tech-3',
    dim: '技术债',
    question: '目前自动化测试、灰度发布和回滚机制覆盖到了哪一层？',
    signal: '直接映射上线压力与半夜值班频率。',
    pitfall: '结合你自身做过的工程基建经验简短呼应效果更好。',
  },
  {
    id: 'tech-4',
    dim: '技术债',
    question: '未来一年技术栈或架构上，最想攻克但还没动手的硬骨头是什么？',
    signal: '判断进组后是否有拿得出手的高含金量项目。',
    pitfall: '听完可顺势补充一条自己的相关落地思路。',
  },
  // 业务 (4)
  {
    id: 'biz-1',
    dim: '业务',
    question: '这条业务线当前处于探索、扩张还是盈利优化期？今年最核心的北极星指标是什么？',
    signal: '确认业务生命周期与被裁撤风险。',
    pitfall: '不要只停留在技术细节，业务意识是高阶岗位加分项。',
  },
  {
    id: 'biz-2',
    dim: '业务',
    question: '相比市场上主要竞品，咱们这个产品最核心的护城河或差异化在哪里？',
    signal: '看管理层对行业竞争是否清醒。',
    pitfall: '面试前先查一下公开资料，避免问出常识级问题。',
  },
  {
    id: 'biz-3',
    dim: '业务',
    question: '研发团队在需求评审阶段，有多大空间能反推产品方案或砍掉低价值需求？',
    signal: '判断工程师是「工具人」还是「业务合伙人」。',
    pitfall: '重点听是否用数据或实验说话。',
  },
  {
    id: 'biz-4',
    dim: '业务',
    question: '如果今年预算收紧，这个项目在公司里的优先级属于保核心还是可裁剪？',
    signal: '直击项目安全垫，适合终面问业务负责人。',
    pitfall: '措辞温和一点，例如「在公司今年战略里的定位是什么」。',
  },
  // 晋升 (4)
  {
    id: 'grow-1',
    dim: '晋升',
    question: '在咱们团队里，表现最出色的同级同事通常靠什么脱颖而出并拿到晋升？',
    signal: '摸清真实晋升画像（是拼代码产出、扛大项目还是跨团队影响力）。',
    pitfall: '不要一上来就问「多久能涨薪」，先问评价标准。',
  },
  {
    id: 'grow-2',
    dim: '晋升',
    question: '绩效评估周期是怎样的？平时 1on1 反馈的频率和形式如何？',
    signal: '判断管理者是否愿意投入精力培养下属。',
    pitfall: '关注是否存在清晰的书面目标（OKR/KPI）。',
  },
  {
    id: 'grow-3',
    dim: '晋升',
    question: '公司对技术专家路线和管理路线的通道划分清晰吗？支持内部转岗吗？',
    signal: '评估中长期天花板与成长自由度。',
    pitfall: '适合在 HR 面或总监面提问。',
  },
  {
    id: 'grow-4',
    dim: '晋升',
    question: '结合刚才的沟通，您觉得我目前离这个岗位理想画像还差哪一块拼图？',
    signal: '当场拿到真实反馈，甚至有机会补充解释消除误解。',
    pitfall: '听到批评千万别急着辩解，先感谢并简洁补事实。',
  },
  // 流程 (4)
  {
    id: 'proc-1',
    dim: '流程',
    question: '一次典型需求从立项、评审、开发到上线，完整周期大概多长？',
    signal: '评估协作效率与文档/会议负担。',
    pitfall: '警惕「需求朝令夕改且无评审」的信号。',
  },
  {
    id: 'proc-2',
    dim: '流程',
    question: '团队的 Code Review 和设计文档评审是强门禁还是按需抽查？',
    signal: '判断工程规范落地程度。',
    pitfall: '过严或完全没有都值得结合业务阶段再追问一句。',
  },
  {
    id: 'proc-3',
    dim: '流程',
    question: '线上值班（On-call）如何轮值？告警噪声多不多，有没有值班调休机制？',
    signal: '评估日常作息与运维负担是否健康。',
    pitfall: '用关心系统稳定性的角度发问更自然。',
  },
  {
    id: 'proc-4',
    dim: '流程',
    question: '接下来还有几轮面试？大概多久会收到本轮结果的反馈？',
    signal: '掌握招聘节奏，便于安排其他 Offer 对比窗口。',
    pitfall: '收尾必问，礼貌简洁即可。',
  },
];

export default function PlaybooksPage(props: PlaybooksPageProps) {
  const [tab, setTab] = useState<PlaybookTab>('templates');
  const [industry, setIndustry] = useState<string>('全部');
  const [query, setQuery] = useState<string>('');
  const [dimFilter, setDimFilter] = useState<CounterDim | '全部'>('全部');
  const [checkedIds, setCheckedIds] = useState<string[]>(['team-1', 'tech-1', 'biz-1', 'grow-4']);
  const [copied, setCopied] = useState(false);

  const industries = props.templateLib?.industries ?? [];
  const templates = props.templateLib?.templates ?? [];

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (industry !== '全部' && tpl.industry !== industry) return false;
      if (q.length === 0) return true;
      const hay = (tpl.industry + ' ' + tpl.title + ' ' + tpl.hints.join(' ') + ' ' + tpl.jd).toLowerCase();
      return hay.includes(q);
    });
  }, [templates, industry, query]);

  const filteredScripts = useMemo(
    () => (dimFilter === '全部' ? COUNTER_SCRIPTS : COUNTER_SCRIPTS.filter((s) => s.dim === dimFilter)),
    [dimFilter],
  );

  const selectedScripts = useMemo(
    () => COUNTER_SCRIPTS.filter((s) => checkedIds.includes(s.id)),
    [checkedIds],
  );

  const memoMarkdown = useMemo(() => {
    const lines = ['# 面试反问备忘录', '', '> 由 CrossExam 质询室 · 题库与反问剧本库组装', ''];
    for (const dim of COUNTER_DIMS) {
      const group = selectedScripts.filter((s) => s.dim === dim);
      if (group.length === 0) continue;
      lines.push('## ' + dim);
      for (const item of group) {
        lines.push('- **' + item.question + '**');
        lines.push('  - 探明信号：' + item.signal);
        lines.push('  - 避坑提示：' + item.pitfall);
      }
      lines.push('');
    }
    return lines.join('\n');
  }, [selectedScripts]);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleCopyMemo = async () => {
    try {
      await navigator.clipboard.writeText(memoMarkdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  };

  const handleDownloadMemo = () => {
    const blob = new Blob([memoMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '面试反问备忘录.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5" data-tool-page="playbooks">
      <header className="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="book" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">题库与反问剧本库</h1>
              <span className="badge badge-muted">36 岗位雷点 · 20 条反问话术</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              检索 12 行业 × 36 岗位简历常见雷点一键开烤，或勾选组装专属《面试反问备忘录》带进面试间。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 rounded-[12px] bg-[var(--cx-surface-2)] p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'templates'}
            onClick={() => setTab('templates')}
            className={
              'cursor-pointer rounded-[9px] px-3.5 py-1.5 text-[13px] font-medium transition-colors ' +
              (tab === 'templates' ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs' : 'text-ink-400 hover:text-ink-200')
            }
          >
            12 行业 × 36 岗位雷点
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'counter'}
            onClick={() => setTab('counter')}
            className={
              'cursor-pointer rounded-[9px] px-3.5 py-1.5 text-[13px] font-medium transition-colors ' +
              (tab === 'counter' ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs' : 'text-ink-400 hover:text-ink-200')
            }
          >
            5 维反问剧本库（20 条）
          </button>
        </div>
      </header>

      {tab === 'templates' ? (
        <section className="flex flex-col gap-4">
          <div className="card flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[220px] flex-1">
                <input
                  type="text"
                  className="field w-full text-[13px]"
                  placeholder="搜索岗位名称、行业或雷点关键词（如：高并发、增长、风控、转化率）…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <span className="text-[12px] text-ink-400">
                匹配 {filteredTemplates.length} / {templates.length} 套岗位模板
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className={'chip cursor-pointer ' + (industry === '全部' ? 'border-ember-500 bg-[var(--cx-ember-bg)] text-ember-500 font-medium' : '')}
                onClick={() => setIndustry('全部')}
              >
                全部行业
              </button>
              {industries.map((ind) => (
                <button
                  key={ind}
                  type="button"
                  className={'chip cursor-pointer ' + (industry === ind ? 'border-ember-500 bg-[var(--cx-ember-bg)] text-ember-500 font-medium' : '')}
                  onClick={() => setIndustry(ind)}
                >
                  {ind}
                </button>
              ))}
            </div>
          </div>

          {filteredTemplates.length === 0 ? (
            <div className="card p-8 text-center text-[13px] text-ink-400">
              {templates.length === 0 ? '正在加载 36 岗位模板库…' : '没有匹配的岗位模板，换个关键词试试。'}
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredTemplates.map((tpl) => (
                <article key={tpl.id} className="card flex flex-col justify-between gap-3 p-4">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="badge badge-sky">{tpl.industry}</span>
                      <span className="font-mono text-[11px] text-ink-400">{tpl.hints.length} 条常见雷点</span>
                    </div>
                    <h3 className="text-[15px] font-semibold text-ink-100">{tpl.title}</h3>
                    <ul className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-ink-300">
                      {tpl.hints.map((hint, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ember-500" />
                          <span>{hint}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="flex items-center justify-between border-t border-[var(--cx-hair)] pt-3">
                    <span className="truncate text-[11.5px] text-ink-400">
                      含示例简历 + 原创 JD + 专属面试官
                    </span>
                    <button
                      type="button"
                      disabled={props.templateBusy}
                      className="btn btn-primary shrink-0 py-1.5 text-[12px]"
                      onClick={() => props.onApplyTemplate(tpl.id)}
                    >
                      套用开烤
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.75fr)]">
          <div className="flex flex-col gap-3">
            <div className="card flex flex-wrap items-center gap-1.5 p-3.5">
              <button
                type="button"
                className={'chip cursor-pointer ' + (dimFilter === '全部' ? 'border-ember-500 bg-[var(--cx-ember-bg)] text-ember-500 font-medium' : '')}
                onClick={() => setDimFilter('全部')}
              >
                全部维度 (20)
              </button>
              {COUNTER_DIMS.map((dim) => (
                <button
                  key={dim}
                  type="button"
                  className={'chip cursor-pointer ' + (dimFilter === dim ? 'border-ember-500 bg-[var(--cx-ember-bg)] text-ember-500 font-medium' : '')}
                  onClick={() => setDimFilter(dim)}
                >
                  {dim} (4)
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2.5">
              {filteredScripts.map((item) => {
                const checked = checkedIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    className={
                      'card flex cursor-pointer items-start gap-3 p-4 transition-colors ' +
                      (checked ? 'border-ember-500/40 bg-[var(--cx-surface-subtle)]' : '')
                    }
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCheck(item.id)}
                      className="mt-1 h-4 w-4 shrink-0 accent-[#e0642b]"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="badge badge-ember">{item.dim}</span>
                        <span className="text-[13.5px] font-semibold text-ink-100">{item.question}</span>
                      </div>
                      <p className="text-[12px] text-ink-300">
                        <strong className="text-ink-200">探明信号：</strong>
                        {item.signal}
                      </p>
                      <p className="text-[12px] text-ink-400">
                        <strong className="text-ink-300">避坑提示：</strong>
                        {item.pitfall}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* 右侧：面试反问备忘录组装区 */}
          <aside className="card flex h-fit flex-col gap-3.5 p-5 lg:sticky lg:top-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-ink-100">《面试反问备忘录》</h2>
              <span className="badge badge-solid">已选 {selectedScripts.length} 条</span>
            </div>

            {selectedScripts.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-ink-400">在左侧勾选 3–5 条最适合本轮面试的反问。</p>
            ) : (
              <ol className="flex max-h-[360px] flex-col gap-2.5 overflow-y-auto pr-1 text-[12.5px]">
                {selectedScripts.map((item, idx) => (
                  <li
                    key={item.id}
                    className="rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-ink-400">
                        {idx + 1}. {item.dim}
                      </span>
                      <button
                        type="button"
                        className="text-[11px] text-ink-400 hover:text-rose-ink"
                        onClick={() => toggleCheck(item.id)}
                      >
                        移除
                      </button>
                    </div>
                    <p className="mt-1 font-medium text-ink-100">{item.question}</p>
                  </li>
                ))}
              </ol>
            )}

            <div className="flex flex-wrap gap-2 border-t border-[var(--cx-hair)] pt-3">
              <button
                type="button"
                disabled={selectedScripts.length === 0}
                className="btn btn-primary flex-1"
                onClick={() => void handleCopyMemo()}
              >
                <Icon name="clipboard" size={14} />
                {copied ? '已复制 Markdown' : '一键复制备忘录'}
              </button>
              <button
                type="button"
                disabled={selectedScripts.length === 0}
                className="btn btn-quiet"
                onClick={handleDownloadMemo}
              >
                <Icon name="download" size={14} />
                下载 .md
              </button>
            </div>
          </aside>
        </section>
      )}
    </div>
  );
}
