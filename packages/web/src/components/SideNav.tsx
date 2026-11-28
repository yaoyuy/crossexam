import { useEffect, useState } from 'react';
import type { SessionSummary } from '../api.ts';
import { PAGE_ITEMS } from '../pages.ts';
import type { PageId } from '../pages.ts';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';

export type ToolId =
  | 'playbooks'
  | 'practice'
  | 'resume-scanner'
  | 'jd-radar'
  | 'company-board'
  | 'weakness-book'
  | 'gate-lab';

export interface ToolNavItem {
  id: ToolId;
  label: string;
  blurb: string;
  keywords: string;
  icon: IconName;
  group: 'career' | 'sandbox';
  countBadge?: string;
}

export const TOOL_ITEMS: ToolNavItem[] = [
  {
    id: 'playbooks',
    label: '160 岗位与剧本库',
    blurb: '20 大行业 × 160 岗位雷点检索、职级校准与反问剧本',
    keywords: 'playbook template catalog 160 岗位 题库 模板 雷点 反问 剧本',
    icon: 'book',
    group: 'career',
    countBadge: '160',
  },
  {
    id: 'practice',
    label: '压力口述演练室',
    blurb: '60s/90s/120s 限时口述 + 语音转写 + STAR 实时评分',
    keywords: 'practice oral 压力 演练 口述 计时 语音 STAR 评分',
    icon: 'play',
    group: 'career',
  },
  {
    id: 'resume-scanner',
    label: '简历体检与防偷换',
    blurb: '毫秒级 5 维健康分 + 水分词/孤立数字高亮与事实防偷换',
    keywords: 'scanner resume 简历 体检 脱水 防偷换 水分词 量化',
    icon: 'shield',
    group: 'career',
  },
  {
    id: 'jd-radar',
    label: 'JD 黑话排雷与雷达',
    blurb: 'JD 黑话风险识别 + 多岗位匹配度雷达与技能缺口',
    keywords: 'jd radar 黑话 排雷 雷达 岗位 匹配 优先级 技能词',
    icon: 'target',
    group: 'career',
  },
  {
    id: 'company-board',
    label: '目标公司与批量 JD',
    blurb: '目标公司投递看板、批量 JD 解析与一岗一版简历 DAG',
    keywords: 'company board jd dag 目标公司 批量 投递 看板 一岗一版 简历',
    icon: 'layers',
    group: 'career',
  },
  {
    id: 'weakness-book',
    label: '错题本与薄弱闯关',
    blurb: '高频薄弱主张沉淀、专项复盘与薄弱项闯关练习',
    keywords: 'weakness book 错题本 薄弱 闯关 复盘 复习 错题',
    icon: 'zap',
    group: 'career',
  },
  {
    id: 'gate-lab',
    label: '意图闸门实验室',
    blurb: 'L1–L4 四层确定性拦截沙盘与 6 个一键攻击用例',
    keywords: 'gate lab 闸门 拦截 锚定 幻觉 攻击 实验室 诊断 沙盒',
    icon: 'lock',
    group: 'sandbox',
  },
];

export function toolOf(value: unknown): ToolId | null {
  if (typeof value !== 'string') return null;
  const clean = (value.split('?')[0] ?? '').trim();
  if (clean === 'scanner') return 'resume-scanner';
  const found = TOOL_ITEMS.find((item) => item.id === clean);
  return found === undefined ? null : found.id;
}

const CAREER_TOOLS = TOOL_ITEMS.filter((item) => item.group === 'career');
const SANDBOX_TOOLS = TOOL_ITEMS.filter((item) => item.group === 'sandbox');

/**
 * 左侧栏：Apple HIG 极简侧栏。
 * - 严格保留仅 6 个一级 [data-shot^="nav-"] 主流程按钮，彻底移除同页滚动假子菜单；
 * - 专业工具箱拆分为「内容与求职工具」（默认展开）与「工程验证 · 诊断沙盒」（默认折叠）；
 * - <1280px 保持 6 项简洁横向条，不溢出。
 */
export function SideNav(props: {
  page: PageId;
  activeTool: ToolId | null;
  onPick: (page: PageId) => void;
  onPickTool: (tool: ToolId) => void;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  onLoadSession: (id: string) => void;
  onUseDemo: () => void;
  /** 每页的小角标：例如历史有几场、质询台跑过没有 */
  badges?: Partial<Record<PageId, string>>;
}) {
  const badges = props.badges ?? {};
  const [careerOpen, setCareerOpen] = useState(true);
  const [sandboxOpen, setSandboxOpen] = useState(() => props.activeTool === 'gate-lab');

  useEffect(() => {
    if (props.activeTool === 'gate-lab') {
      setSandboxOpen(true);
    } else if (props.activeTool !== null) {
      setCareerOpen(true);
    }
  }, [props.activeTool]);

  const recentSessions = props.sessions.slice(0, 3);

  return (
    <nav
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cx-sidebar-border)] bg-[var(--cx-sidebar)] px-3 py-2 xl:h-full xl:w-[236px] xl:flex-col xl:gap-0.5 xl:overflow-x-hidden xl:overflow-y-auto xl:border-b-0 xl:border-r xl:px-2.5 xl:py-3"
      data-shot="nav"
      aria-label="页面导航"
    >
      <p className="nav-group hidden xl:block">工作区</p>
      {PAGE_ITEMS.map((item) => {
        const active = item.id === props.page && props.activeTool === null;
        const badge = badges[item.id];
        return (
          <button
            key={item.id}
            type="button"
            data-shot={'nav-' + item.id}
            title={item.blurb}
            aria-current={active ? 'page' : undefined}
            className={'nav-item shrink-0 xl:shrink ' + (active ? 'nav-item-on' : '')}
            onClick={() => props.onPick(item.id)}
          >
            <Icon name={item.icon} size={15} className="nav-ico" />
            <span className="truncate whitespace-nowrap">{item.label}</span>
            {badge === undefined ? null : (
              <span
                className={
                  'ml-auto hidden shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none xl:inline-block ' +
                  (active ? 'bg-black/[0.06] text-ink-200' : 'bg-black/[0.04] text-ink-400')
                }
              >
                {badge}
              </span>
            )}
          </button>
        );
      })}

      {/* 分组一：内容与求职工具（默认展开） */}
      <div className="nav-section-divider hidden xl:block" data-tool-group="career">
        <button
          type="button"
          className="nav-group-toggle"
          aria-expanded={careerOpen}
          data-tool-group-toggle="career"
          onClick={() => setCareerOpen((prev) => !prev)}
        >
          <span>内容与求职工具</span>
          <Icon name={careerOpen ? 'chevron-down' : 'chevron-right'} size={12} className="opacity-75" />
        </button>
        {careerOpen ? (
          <div className="mt-0.5 flex flex-col gap-0.5">
            {CAREER_TOOLS.map((tool) => {
              const active = props.activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-tool-nav={tool.id}
                  title={tool.blurb}
                  aria-current={active ? 'page' : undefined}
                  className={'nav-item w-full ' + (active ? 'nav-item-on' : '')}
                  onClick={() => props.onPickTool(tool.id)}
                >
                  <Icon
                    name={tool.icon}
                    size={14}
                    className={'nav-ico ' + (active ? 'text-ember-500' : '')}
                  />
                  <span className="truncate whitespace-nowrap">{tool.label}</span>
                  {tool.countBadge === undefined ? null : (
                    <span
                      className={
                        'ml-auto shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none ' +
                        (active
                          ? 'bg-[var(--cx-ember-bg)] text-ember-400'
                          : 'bg-black/[0.045] text-ink-400')
                      }
                    >
                      {tool.countBadge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* 分组二：工程验证 · 诊断沙盒（默认折叠） */}
      <div className="nav-section-divider hidden xl:block" data-tool-group="sandbox">
        <button
          type="button"
          className="nav-group-toggle"
          aria-expanded={sandboxOpen}
          data-tool-group-toggle="sandbox"
          onClick={() => setSandboxOpen((prev) => !prev)}
        >
          <span>工程验证 · 诊断沙盒</span>
          <Icon name={sandboxOpen ? 'chevron-down' : 'chevron-right'} size={12} className="opacity-75" />
        </button>
        {sandboxOpen ? (
          <div className="mt-0.5 flex flex-col gap-0.5">
            {SANDBOX_TOOLS.map((tool) => {
              const active = props.activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-tool-nav={tool.id}
                  title={tool.blurb}
                  aria-current={active ? 'page' : undefined}
                  className={'nav-item w-full ' + (active ? 'nav-item-on' : '')}
                  onClick={() => props.onPickTool(tool.id)}
                >
                  <Icon
                    name={tool.icon}
                    size={14}
                    className={'nav-ico ' + (active ? 'text-ember-500' : '')}
                  />
                  <span className="truncate whitespace-nowrap">{tool.label}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="nav-section-divider hidden xl:block">
        <p className="nav-group">最近场次</p>
        {recentSessions.length === 0 ? (
          <button
            type="button"
            data-subnav="recent-demo"
            className="nav-subitem px-2.5 py-1.5"
            onClick={props.onUseDemo}
          >
            <Icon name="rocket" size={13} className="nav-ico" />
            <span className="truncate">一键跑示范场次</span>
          </button>
        ) : (
          <div className="flex flex-col gap-0.5">
            {recentSessions.map((session) => {
              const isCurrent = session.id === props.activeSessionId;
              return (
                <button
                  key={session.id}
                  type="button"
                  data-subnav={'recent-' + session.id}
                  title={session.jobTitle + ' (' + session.id + ')'}
                  className={
                    'nav-subitem flex-col items-start gap-0.5 px-2.5 py-1.5 ' +
                    (isCurrent ? 'nav-subitem-on' : '')
                  }
                  onClick={() => props.onLoadSession(session.id)}
                >
                  <span className="w-full truncate text-[12px] text-ink-200">{session.jobTitle}</span>
                  <span className="w-full truncate font-mono text-[10px] text-ink-500">
                    {session.id} · {session.llmMode}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-auto hidden border-t border-[var(--cx-sidebar-border)] px-2.5 pt-3 xl:block">
        <p className="text-[11px] leading-relaxed text-ink-500">本地优先 · 数据留在你的设备</p>
      </div>
    </nav>
  );
}
