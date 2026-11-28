import { PAGE_ITEMS } from '../pages.ts';
import type { PageId } from '../pages.ts';
import type { HealthInfo, HistoryOverview, SessionSummary } from '../api.ts';
import { overviewFactsOf } from '../overview.ts';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';
import type { ToolId } from './SideNav.tsx';

const SKELETON_BARS = [30, 54, 76, 40, 62, 46, 84];

const READINESS_CAPSULES: {
  id: ToolId;
  shot: string;
  title: string;
  subtitle: string;
  tag: string;
  icon: IconName;
}[] = [
  {
    id: 'playbooks',
    shot: 'home-quick-playbooks',
    title: '160 岗位 × 1600 话术库',
    subtitle: '20 大行业 · 职级校准 · 雷点与反问剧本',
    tag: '160 岗位',
    icon: 'book',
  },
  {
    id: 'jd-radar',
    shot: 'home-quick-jd-radar',
    title: 'JD 黑话排雷',
    subtitle: '黑话风险识别 · 多岗位技能缺口雷达',
    tag: '排雷雷达',
    icon: 'target',
  },
  {
    id: 'practice',
    shot: 'home-quick-practice',
    title: '压力口述演练',
    subtitle: '60s–120s 限时口述 · STAR 离散标尺复盘',
    tag: '限时演练',
    icon: 'play',
  },
  {
    id: 'company-board',
    shot: 'home-quick-company-board',
    title: '目标公司与一岗一版 DAG',
    subtitle: '批量 JD 解析 · 投递看板 · 一岗一版简历派生',
    tag: '一岗一版',
    icon: 'layers',
  },
  {
    id: 'weakness-book',
    shot: 'home-quick-weakness-book',
    title: '错题本闯关',
    subtitle: '薄弱主张错题沉淀 · 专项复盘与闯关演练',
    tag: '薄弱闯关',
    icon: 'zap',
  },
];

function shortTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  if (m === null) return iso;
  return String(m[1]) + ' ' + String(m[2]);
}

/**
 * 首页：纯正 Apple macOS 桌面级 Bento Dashboard。
 * 保持 Tab 顺序：Card 3 末尾的 home-to-intake 紧接着就是工作区首项 home-card-intake（满足键盘导航 E2E 契约）。
 */
export function HomePage(props: {
  health: HealthInfo | null;
  overview: HistoryOverview | null;
  sessions: SessionSummary[];
  busy: boolean;
  onUseDemo: () => void;
  onOpenPage: (page: PageId) => void;
  onOpenTool?: (tool: ToolId) => void;
  onLoadSession: (id: string) => void;
  onOpenWizard: () => void;
}) {
  const latest = props.sessions[0] ?? null;
  const pages = PAGE_ITEMS.filter((item) => item.id !== 'home');
  const facts = overviewFactsOf(props.overview);
  const bars = facts?.bars ?? [];

  const sessionCount = props.overview?.sessions ?? props.sessions.length;
  const judged = props.overview?.verdicts.judged ?? 0;
  const solid = props.overview?.verdicts.solid ?? 0;
  const weak = props.overview?.verdicts.weak ?? 0;

  // SVG Donut 参数（r = 24, circumference ≈ 150.796）
  const radius = 24;
  const circumference = 2 * Math.PI * radius;
  const solidRatio = judged > 0 ? Math.min(1, Math.max(0, solid / judged)) : 0;
  const solidDash = solidRatio * circumference;
  const solidPercent = judged > 0 ? Math.round(solidRatio * 100) : null;

  return (
    <div className="flex flex-col gap-6" data-shot="home-page">
      {/* ---------- 页头行 ---------- */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-ink-100">
            总览
          </h1>
          <p className="mt-1 text-[13.5px] text-ink-400">
            把简历放到火上烤一遍
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--cx-hair)] bg-[var(--cx-surface)] px-3.5 text-[12.5px] font-medium text-ink-300 transition-colors hover:bg-[var(--cx-surface-2)] hover:text-ink-100"
            onClick={props.onOpenWizard}
            title="重看新手向导"
            aria-label="重看新手向导"
            data-shot="home-wizard"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.6-2.4 2.1-2.4 3.4" />
              <path d="M12 17.2h.01" />
            </svg>
            <span>新手向导</span>
          </button>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center justify-center rounded-full bg-ember-500 px-5 py-2 text-[13px] font-medium text-white transition-colors hover:bg-ember-400 disabled:cursor-not-allowed disabled:opacity-45"
            onClick={props.onUseDemo}
            disabled={props.busy}
            data-shot="home-demo"
          >
            一键示例，先看一遍
          </button>
        </div>
      </div>

      {/* ---------- 第一排：3 张等宽纯白 Bento 卡片 ---------- */}
      <div className="grid gap-4 md:grid-cols-3">
        {/* 卡片 1：质询状态 */}
        <section className="card flex flex-col justify-between p-5" data-shot="home-status">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">质询状态</h2>
            <span className="rounded-full bg-[var(--cx-ok-bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--cx-ok-fg)]">
              {sessionCount > 0 ? '已跑 ' + String(sessionCount) + ' 场' : '离线就绪'}
            </span>
          </div>

          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-400">
            {judged > 0
              ? '已对 ' + String(judged) + ' 条简历主张完成证据锚定与五态判定'
              : '内置演示卡带已就绪，无需联网即可完整体验质询流程'}
          </p>

          <div className="mt-5 flex items-center gap-4">
            <svg
              width="66"
              height="66"
              viewBox="0 0 66 66"
              className="shrink-0"
              aria-hidden="true"
            >
              <circle
                cx="33"
                cy="33"
                r={radius}
                fill="none"
                stroke="var(--cx-surface-2)"
                strokeWidth="9"
              />
              {judged > 0 ? (
                <circle
                  cx="33"
                  cy="33"
                  r={radius}
                  fill="none"
                  stroke="var(--cx-ok-fg)"
                  strokeWidth="9"
                  strokeDasharray={String(solidDash) + ' ' + String(circumference)}
                  strokeLinecap="round"
                  transform="rotate(-90 33 33)"
                />
              ) : (
                <circle
                  cx="33"
                  cy="33"
                  r={radius}
                  fill="none"
                  stroke="var(--cx-hair-strong)"
                  strokeWidth="9"
                  strokeDasharray={String(circumference * 0.28) + ' ' + String(circumference)}
                  strokeLinecap="round"
                  transform="rotate(-90 33 33)"
                />
              )}
            </svg>

            <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-[12.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-ink-400">
                  <span className="h-2 w-2 rounded-full bg-[var(--cx-ok-fg)]" aria-hidden="true" />
                  站得住
                </span>
                <span className="font-mono font-medium tabular-nums text-ink-100">
                  {judged > 0
                    ? String(solid) + ' 条' + (solidPercent === null ? '' : ' (' + String(solidPercent) + '%)')
                    : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-ink-400">
                  <span className="h-2 w-2 rounded-full bg-[var(--cx-hair-strong)]" aria-hidden="true" />
                  待补强
                </span>
                <span className="font-mono font-medium tabular-nums text-ink-100">
                  {judged > 0 ? String(weak) + ' 条' : '—'}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* 卡片 2：近期趋势 */}
        <section className="card flex flex-col justify-between p-5" data-shot="home-trend">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">近期趋势</h2>
            <span className="rounded-full bg-[var(--cx-warn-bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--cx-warn-fg)]">
              近 5 场
            </span>
          </div>

          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-400">
            {bars.length > 0
              ? '累计 ' + String(props.overview?.claims ?? 0) + ' 条主张' +
                (props.overview?.meanProbes === null || props.overview?.meanProbes === undefined
                  ? ''
                  : ' · 场均追问 ' + String(props.overview.meanProbes) + ' 次')
              : '完成多场质询后，这里会展示每场站得住比例变化'}
          </p>

          <div className="mt-5 flex h-[68px] items-end gap-2.5 pt-1">
            {bars.length > 0
              ? bars.map((bar) => (
                  <div
                    key={bar.sessionId}
                    className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                    title={bar.title}
                  >
                    <div className="flex w-full max-w-[26px] flex-1 items-end">
                      <div
                        className="relative w-full overflow-hidden rounded-t-md bg-[var(--cx-surface-2)]"
                        style={{ height: String(Math.max(22, bar.judgedHeight)) + '%' }}
                      >
                        <div
                          className="absolute inset-x-0 bottom-0 rounded-t-md bg-ink-300/70"
                          style={{
                            height:
                              bar.judged > 0
                                ? String(Math.round((bar.solid / bar.judged) * 100)) + '%'
                                : '0%',
                          }}
                        />
                      </div>
                    </div>
                    <span className="truncate font-mono text-[10px] text-ink-500">{bar.label}</span>
                  </div>
                ))
              : SKELETON_BARS.map((height, idx) => (
                  <div
                    key={String(idx)}
                    className="flex h-full min-w-0 flex-1 items-end justify-center"
                    aria-hidden="true"
                  >
                    <div
                      className="w-full max-w-[14px] rounded-t-md bg-[var(--cx-surface-2)]"
                      style={{ height: String(height) + '%' }}
                    />
                  </div>
                ))}
          </div>
        </section>

        {/* 卡片 3：快速开始 */}
        <section className="card flex flex-col justify-between p-5" data-shot="home-quick-start">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">快速开始</h2>
            <p className="mt-2 text-[12.5px] leading-[1.65] text-ink-400">
              导入简历与目标岗位，多名面试官并发追问并逐字锚定原文，定位薄弱主张并生成改写建议。
            </p>
          </div>

          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              className="w-full cursor-pointer rounded-full bg-ember-500 px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-ember-400 disabled:cursor-not-allowed disabled:opacity-45"
              onClick={props.onUseDemo}
              disabled={props.busy}
            >
              一键示例，先看一遍
            </button>
            <button
              type="button"
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-full px-3 py-1.5 text-[12.5px] font-medium text-ink-300 transition-colors hover:bg-[var(--cx-surface-2)] hover:text-ink-100"
              onClick={() => props.onOpenPage('intake')}
              data-shot="home-to-intake"
            >
              我自己贴简历
              <Icon name="chevron-right" size={13} />
            </button>
          </div>
        </section>
      </div>

      {/* ---------- 第二排：2 张非对称 Bento 卡片（约 60% / 40%） ---------- */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* 左卡：工作区 */}
        <section className="card flex flex-col p-5" data-shot="home-workspace">
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">工作区</h2>
            <span className="text-[12px] text-ink-500">5 个模块</span>
          </div>

          <div className="divide-y divide-[var(--cx-hair)]">
            {pages.map((item) => (
              <div key={item.id} className="py-0.5 first:pt-0 last:pb-0">
                <button
                  type="button"
                  data-shot={'home-card-' + item.id}
                  className="bento-list-row"
                  onClick={() => props.onOpenPage(item.id)}
                >
                  <Icon name={item.icon} size={16} className="text-ink-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-ink-100">{item.label}</span>
                    <span className="mt-0.5 block truncate text-[12px] text-ink-400">{item.blurb}</span>
                  </span>
                  <Icon name="chevron-right" size={14} className="shrink-0 text-ink-500" />
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* 右卡：最近一场 */}
        <section className="card flex flex-col justify-between p-5" data-shot="home-latest">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">最近一场</h2>
              {latest === null ? null : (
                <span className="font-mono text-[11.5px] text-ink-500">{shortTime(latest.createdAt)}</span>
              )}
            </div>

            {latest === null ? (
              <p className="mt-3 text-[13px] leading-relaxed text-ink-400">
                还没有跑过质询。跑完一场后，这里会记录最近针对的岗位、判定分布，并支持一键回到现场。
              </p>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                <p className="text-[14.5px] font-medium text-ink-100">{latest.jobTitle}</p>
                <p className="font-mono text-[11.5px] text-ink-500">{latest.id}</p>
                {props.overview === null ? null : (
                  <p
                    className="mt-1 rounded-xl bg-[var(--cx-surface-subtle)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ink-300"
                    data-shot="home-overview"
                  >
                    {props.overview.headline}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2 pt-2">
            {latest === null ? (
              <button
                type="button"
                className="inline-flex cursor-pointer items-center justify-center rounded-full border border-[var(--cx-hair)] bg-[var(--cx-surface)] px-4 py-1.5 text-[12.5px] font-medium text-ink-200 transition-colors hover:bg-[var(--cx-surface-2)]"
                onClick={() => props.onOpenPage('history')}
                data-shot="home-to-history"
              >
                查看历史记录
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center justify-center rounded-full border border-[var(--cx-hair)] bg-[var(--cx-surface)] px-4 py-1.5 text-[12.5px] font-medium text-ink-100 transition-colors hover:bg-[var(--cx-surface-2)]"
                  onClick={() => props.onLoadSession(latest.id)}
                  data-shot="home-load-latest"
                >
                  回到这一场
                </button>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center justify-center rounded-full px-3 py-1.5 text-[12.5px] font-medium text-ink-400 transition-colors hover:bg-[var(--cx-surface-2)] hover:text-ink-100"
                  onClick={() => props.onOpenPage('history')}
                  data-shot="home-to-history"
                >
                  看全部历史
                </button>
              </>
            )}
          </div>
        </section>
      </div>

      {/* ---------- 第三排：战备快捷入口胶囊（位于工作区之后，严格保持 home-to-intake → home-card-intake Tab 顺序） ---------- */}
      {props.onOpenTool === undefined ? null : (
        <section className="card p-5" data-shot="home-readiness">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-ink-100">面试战备快启</h2>
              <span className="rounded-full bg-[var(--cx-ember-bg)] px-2.5 py-0.5 text-[11px] font-medium text-ember-400">
                专项工具
              </span>
            </div>
            <span className="text-[12px] text-ink-400">
              直达题库剧本、目标公司 DAG、错题闯关与限时演练
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {READINESS_CAPSULES.map((capsule) => (
              <button
                key={capsule.id}
                type="button"
                data-shot={capsule.shot}
                onClick={() => props.onOpenTool?.(capsule.id)}
                className="tile group w-full items-start rounded-2xl p-4"
              >
                <span className="tile-ico mt-0.5 shrink-0 transition-colors group-hover:bg-[var(--cx-ember-bg)] group-hover:text-ember-500">
                  <Icon name={capsule.icon} size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-ink-100">
                      {capsule.title}
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--cx-surface-2)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-400">
                      {capsule.tag}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-[12px] text-ink-400">
                    {capsule.subtitle}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
