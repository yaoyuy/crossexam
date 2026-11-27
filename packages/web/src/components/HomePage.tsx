import { PAGE_ITEMS } from '../pages.ts';
import type { PageId } from '../pages.ts';
import type { HealthInfo, HistoryOverview, SessionSummary } from '../api.ts';
import { VERDICT_GLOSS, VERDICT_LABEL } from '../labels.ts';
import type { VerdictKind } from '@crossexam/shared/domain.ts';
import { IconTile } from './Bits.tsx';
import { Icon } from './Icon.tsx';

const VERDICT_LEGEND: { kind: VerdictKind; accent: string }[] = [
  { kind: 'solid', accent: 'accent-mint' },
  { kind: 'overstated', accent: 'accent-amber' },
  { kind: 'unsupported', accent: 'accent-ember' },
  { kind: 'contradicts', accent: 'accent-rose' },
  { kind: 'unanswerable', accent: 'accent-slate' },
];

/**
 * 首页：克制高级的现代 SaaS 首屏 Hero + 五页入口磁贴 + 最近一场摘要。
 * 保持 Tab 顺序：home-to-intake 紧接着就是 home-card-intake（满足键盘导航 E2E 契约）。
 */
export function HomePage(props: {
  health: HealthInfo | null;
  overview: HistoryOverview | null;
  sessions: SessionSummary[];
  busy: boolean;
  onUseDemo: () => void;
  onOpenPage: (page: PageId) => void;
  onLoadSession: (id: string) => void;
  onOpenWizard: () => void;
}) {
  const latest = props.sessions[0] ?? null;
  const pages = PAGE_ITEMS.filter((item) => item.id !== 'home');
  return (
    <div className="flex flex-col gap-6 py-3" data-shot="home-page">
      {/* ---------- 首屏 Hero ---------- */}
      <section
        className="card card-hero overflow-hidden"
        data-shot="home-hero"
      >
        <div className="grid xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="flex min-w-0 flex-col justify-between p-6 sm:p-8">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-400">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-ember-500/30 bg-ember-500/10 px-2.5 py-0.5 font-medium text-ember-400">
                  <Icon name="rocket" size={12} />
                  多 Agent 对抗式面试沙盘
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-mint-500/25 bg-mint-500/8 px-2.5 py-0.5 text-mint-400">
                  免 API Key 可离线跑完整场
                </span>
              </div>

              <h2 className="mt-4 text-[26px] font-semibold tracking-tight text-ink-100 sm:text-[30px]">
                把简历放到火上烤一遍
              </h2>

              <p className="mt-3 max-w-[58ch] text-[13.5px] leading-[1.75] text-ink-300">
                喂进简历与目标岗位，多名面试官 Agent 会按各自契约并发追问；每条主张锚定原文并给出五态判定，
                再反推回具体句子，告诉你哪一句该改、怎么改。
              </p>
            </div>

            <div className="mt-6 flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  className="btn btn-primary px-4 py-2 text-[13px]"
                  onClick={props.onUseDemo}
                  disabled={props.busy}
                  data-shot="home-demo"
                >
                  <Icon name="rocket" size={14} />
                  一键示例，先看一遍
                </button>
                <button
                  type="button"
                  className="btn px-3.5 py-2 text-[13px]"
                  onClick={props.onOpenWizard}
                  data-shot="home-wizard"
                >
                  重看新手向导
                </button>
                <button
                  type="button"
                  className="btn btn-quiet px-3.5 py-2 text-[13px] text-ink-200"
                  onClick={() => props.onOpenPage('intake')}
                  data-shot="home-to-intake"
                >
                  我自己贴简历
                  <Icon name="chevron-right" size={13} />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 border-t border-[var(--cx-hair)] pt-3.5 text-[11.5px] text-ink-400">
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="target" size={12} className="text-ember-400" />
                  逐字证据锚定
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="shield" size={12} className="text-mint-400" />
                  代码守追问预算
                </span>
                <span className="inline-flex items-center gap-1.5" title={props.health?.cassetteDir ?? ''}>
                  <Icon name="layers" size={12} className="text-sky-400" />
                  {props.health === null ? '连接本地服务中…' : '卡带 ' + props.health.cassetteDir.split(/[\\/]/).pop()}
                </span>
              </div>
            </div>
          </div>

          {/* 右侧五态判定图例：以极细 hairline 分隔，不再嵌套黑底盒子 */}
          <aside
            className="hidden flex-col justify-center border-l border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-6 xl:flex"
            data-shot="home-legend"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">五种证据判定</p>
            <ul className="mt-3.5 flex flex-col gap-3">
              {VERDICT_LEGEND.map((row) => (
                <li key={row.kind} className={'flex items-start gap-2.5 ' + row.accent}>
                  <span
                    aria-hidden="true"
                    className="mt-[6px] block h-2 w-2 shrink-0 rounded-full"
                    style={{ background: 'var(--cx-accent)' }}
                  />
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-medium text-ink-100">{VERDICT_LABEL[row.kind]}</span>
                    <span className="mt-0.5 block text-[11px] leading-snug text-ink-400">{VERDICT_GLOSS[row.kind]}</span>
                  </span>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </section>

      {/* ---------- 五个工作区入口 ---------- */}
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between px-0.5">
          <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-400">功能工作区</h3>
          <span className="text-[11.5px] text-ink-500">按流程推进，每一页只解决一件事</span>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {pages.map((item) => (
            <button
              key={item.id}
              type="button"
              data-shot={'home-card-' + item.id}
              className={'tile accent-' + item.accent + (item.id === 'intake' ? ' sm:col-span-2' : '')}
              onClick={() => props.onOpenPage(item.id)}
            >
              <IconTile icon={item.icon} accent={item.accent} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold text-ink-100">{item.label}</span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-400">{item.blurb}</span>
              </span>
              <Icon name="chevron-right" size={14} className="ml-auto shrink-0 text-ink-500" />
            </button>
          ))}
        </div>
      </section>

      {/* ---------- 最近一场摘要 ---------- */}
      <section
        className="flex flex-col gap-2 rounded-[10px] border border-[var(--cx-hair)] bg-[var(--cx-surface)] px-5 py-4"
        data-shot="home-latest"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Icon name="clock" size={14} className="text-sky-400" />
            <h3 className="text-[13px] font-semibold text-ink-100">最近一场</h3>
            <span className="text-[12px] text-ink-400">
              {latest === null ? '还没有跑过' : latest.jobTitle}
            </span>
          </div>
          {latest === null ? null : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] text-ink-400">{latest.createdAt}</span>
              <span className="font-mono text-[11px] text-ink-500">{latest.id}</span>
              <button
                type="button"
                className="btn px-2.5 py-1 text-[12px]"
                onClick={() => props.onLoadSession(latest.id)}
                data-shot="home-load-latest"
              >
                翻回这一场
              </button>
              <button
                type="button"
                className="btn btn-quiet px-2.5 py-1 text-[12px]"
                onClick={() => props.onOpenPage('history')}
                data-shot="home-to-history"
              >
                看全部历史
              </button>
            </div>
          )}
        </div>
        {latest === null ? (
          <p className="text-[12px] leading-relaxed text-ink-400">
            跑完一场之后，这里会记录最近一次针对的岗位与判定分布，并支持一键回到现场。
          </p>
        ) : null}
        {props.overview === null ? null : (
          <p className="text-[12px] leading-relaxed text-ink-400" data-shot="home-overview">
            {props.overview.headline}
          </p>
        )}
      </section>
    </div>
  );
}
