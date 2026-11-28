import { useEffect, useState } from 'react';
import type { SessionSummary } from '../api.ts';
import { PAGE_ITEMS } from '../pages.ts';
import type { PageId } from '../pages.ts';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';

export type ToolId = 'practice' | 'scanner' | 'jd-radar' | 'gate-lab' | 'playbooks';

export interface ToolNavItem {
  id: ToolId;
  label: string;
  blurb: string;
  keywords: string;
  icon: IconName;
}

export const TOOL_ITEMS: ToolNavItem[] = [
  {
    id: 'practice',
    label: '口述演练室',
    blurb: '60s/90s/120s 限时口述 + 语音转写 + STAR 实时评分',
    keywords: 'practice oral 演练 口述 计时 语音 STAR 评分',
    icon: 'play',
  },
  {
    id: 'scanner',
    label: '简历脱水体检',
    blurb: '毫秒级 5 维健康分 + 水分词/孤立数字高亮与改写',
    keywords: 'scanner resume 简历 体检 脱水 水分词 量化',
    icon: 'shield',
  },
  {
    id: 'jd-radar',
    label: '多岗位 JD 雷达',
    blurb: '1–5 份 JD 匹配度排名 + 命中/缺失技能词雷达',
    keywords: 'jd radar 雷达 岗位 匹配 优先级 技能词',
    icon: 'target',
  },
  {
    id: 'gate-lab',
    label: '意图闸门实验室',
    blurb: 'L1–L4 四层确定性拦截沙盘与 6 个一键攻击用例',
    keywords: 'gate lab 闸门 拦截 锚定 幻觉 攻击 实验室',
    icon: 'lock',
  },
  {
    id: 'playbooks',
    label: '题库与反问剧本',
    blurb: '12 行业 × 36 岗位雷点检索 + 20 条反问备忘录',
    keywords: 'playbook template 题库 模板 雷点 反问 备忘录',
    icon: 'book',
  },
];

export function toolOf(value: unknown): ToolId | null {
  if (typeof value !== 'string') return null;
  const found = TOOL_ITEMS.find((item) => item.id === value);
  return found === undefined ? null : found.id;
}

export interface SubNavItem {
  id: string;
  label: string;
  target: string;
  icon: IconName;
}

const SUBNAV_TREE: Record<PageId, SubNavItem[]> = {
  home: [
    { id: 'home-overview', label: '总览仪表盘', target: '[data-shot="home-status"]', icon: 'monitor' },
    { id: 'home-demo', label: '一键演示质询', target: 'action:demo', icon: 'rocket' },
    { id: 'home-cmd', label: '命令面板 ⌘K', target: 'action:command', icon: 'search' },
    { id: 'home-wizard', label: '新手向导', target: 'action:wizard', icon: 'sparkles' },
  ],
  intake: [
    { id: 'intake-material', label: '简历与多 JD 导入', target: '[data-shot="import"]', icon: 'file' },
    { id: 'intake-templates', label: '36 岗位行业模板库', target: 'tool:playbooks', icon: 'clipboard' },
    { id: 'intake-privacy', label: '隐私脱敏盾', target: '[data-shot="privacy-mask"]', icon: 'shield' },
    { id: 'intake-studio', label: '面试官工作室', target: 'action:studio', icon: 'wand' },
    { id: 'intake-provider', label: '多模型接口导入', target: 'action:provider', icon: 'layers' },
  ],
  interview: [
    { id: 'interview-claims', label: '主张与对抗舞台', target: '[data-shot="claims"]', icon: 'chat' },
    { id: 'interview-requirements', label: '岗位要求对照', target: '[data-shot="requirements"]', icon: 'target' },
    { id: 'interview-counters', label: '反问清单', target: '[data-shot="counters"]', icon: 'bulb' },
    { id: 'interview-oral', label: '60s 口述演练', target: 'tool:practice', icon: 'play' },
    { id: 'interview-gate', label: '意图闸门审计', target: 'tool:gate-lab', icon: 'lock' },
    { id: 'interview-tailor', label: '一岗一版裁剪', target: '[data-shot="jd-tailor"], [data-shot="jd"]', icon: 'funnel' },
  ],
  report: [
    { id: 'report-preview', label: '报告全文预览', target: '[data-shot="report-preview"]', icon: 'monitor' },
    { id: 'report-docs', label: 'Markdown / PDF / Word', target: '[data-shot="report-export"]', icon: 'file' },
    { id: 'report-bundle', label: '单文件离线分享包', target: '[data-shot="report-page-bundle"], [data-shot="report-export"]', icon: 'rocket' },
    { id: 'report-ledger', label: '五表判定台账 Excel', target: '[data-shot="report-page-ledger"], [data-shot="report-export"]', icon: 'table' },
  ],
  history: [
    { id: 'history-overview', label: '跨场次趋势仪表盘', target: '[data-shot="overview"], [data-shot="history-page"]', icon: 'trending' },
    { id: 'history-growth', label: '成长档案与版本链', target: 'action:growth', icon: 'layers' },
    { id: 'history-list', label: '历史会话记录', target: '[data-shot="history"]', icon: 'list' },
  ],
  settings: [
    { id: 'settings-theme', label: '外观深浅色切换', target: 'action:theme', icon: 'droplet' },
    { id: 'settings-model', label: '多模型端点配置', target: '[data-shot="settings-repro"]', icon: 'layers' },
    { id: 'settings-repro', label: '系统复现自检台', target: '[data-shot="settings-repro"]', icon: 'check' },
    { id: 'settings-privacy', label: '隐私与本地存储', target: '[data-shot="settings-privacy"]', icon: 'shield' },
  ],
};

const QUICK_TOOLS: { id: string; label: string; target: string; icon: IconName }[] = [
  { id: 'quick-studio', label: '面试官工作室', target: 'action:studio', icon: 'wand' },
  { id: 'quick-growth', label: '成长档案', target: 'action:growth', icon: 'trending' },
  { id: 'quick-cmd', label: '命令面板 ⌘K', target: 'action:command', icon: 'search' },
  { id: 'quick-help', label: '新手教程', target: 'action:help', icon: 'book' },
];

const DEFAULT_EXPANDED: PageId[] = ['home', 'intake', 'interview', 'report'];

/**
 * 左侧栏：macOS 原生两级可展开侧边导航 + 快捷工具 + 最近场次。
 * - <1280px 保持 6 项简洁横向条，不溢出；
 * - ≥1280px (xl) 呈现两级披露树，首次打开即饱满占满 ≥2/3 高度；
 * - [data-shot^="nav-"] 严格保留仅 6 个主导航按钮，子项一律使用 data-subnav。
 */
export function SideNav(props: {
  page: PageId;
  activeTool: ToolId | null;
  onPick: (page: PageId) => void;
  onPickTool: (tool: ToolId) => void;
  onSubNav: (targetPage: PageId, anchorOrAction: string) => void;
  sessions: SessionSummary[];
  activeSessionId: string | null;
  onLoadSession: (id: string) => void;
  onUseDemo: () => void;
  /** 每页的小角标：例如历史有几场、质询台跑过没有 */
  badges?: Partial<Record<PageId, string>>;
}) {
  const badges = props.badges ?? {};
  const [expanded, setExpanded] = useState<Set<PageId>>(() => new Set<PageId>([...DEFAULT_EXPANDED, props.page]));
  const [activeSub, setActiveSub] = useState<string | null>(null);

  useEffect(() => {
    setExpanded((prev) => {
      if (prev.has(props.page)) return prev;
      const next = new Set(prev);
      next.add(props.page);
      return next;
    });
  }, [props.page]);

  const toggleGroup = (id: PageId) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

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
        const isOpen = expanded.has(item.id);
        const subItems = SUBNAV_TREE[item.id];
        return (
          <div key={item.id} className="shrink-0 xl:shrink">
            <div className="nav-row">
              <button
                type="button"
                data-shot={'nav-' + item.id}
                title={item.blurb}
                aria-current={active ? 'page' : undefined}
                className={'nav-item ' + (active ? 'nav-item-on ' : '') + 'shrink-0 xl:min-w-0 xl:flex-1 xl:shrink'}
                onClick={() => {
                  props.onPick(item.id);
                  setExpanded((prev) => {
                    if (prev.has(item.id)) return prev;
                    const next = new Set(prev);
                    next.add(item.id);
                    return next;
                  });
                }}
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
              <button
                type="button"
                data-subnav={'toggle-' + item.id}
                className="nav-chevron"
                aria-label={(isOpen ? '折叠' : '展开') + item.label + '子功能'}
                aria-expanded={isOpen}
                onClick={() => toggleGroup(item.id)}
              >
                <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={12} />
              </button>
            </div>

            {isOpen ? (
              <div className="nav-subtree hidden xl:flex">
                {subItems.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    data-subnav={sub.id}
                    className={'nav-subitem ' + (activeSub === sub.id ? 'nav-subitem-on' : '')}
                    onClick={() => {
                      setActiveSub(sub.id);
                      props.onSubNav(item.id, sub.target);
                    }}
                  >
                    <Icon name={sub.icon} size={12} className="nav-ico opacity-75" />
                    <span className="truncate">{sub.label}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}

      <div className="nav-section-divider hidden xl:block">
        <p className="nav-group flex items-center justify-between">
          <span>专业工具箱</span>
          <span className="rounded-full bg-[var(--cx-ember-bg)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-ember-500">
            5 独立台
          </span>
        </p>
        <div className="flex flex-col gap-0.5">
          {TOOL_ITEMS.map((tool) => {
            const active = props.activeTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                data-tool-nav={tool.id}
                title={tool.blurb}
                aria-current={active ? 'page' : undefined}
                className={'nav-item w-full ' + (active ? 'nav-item-on' : '')}
                onClick={() => {
                  setActiveSub(null);
                  props.onPickTool(tool.id);
                }}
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
      </div>

      <div className="nav-section-divider hidden xl:block">
        <p className="nav-group">快捷工具</p>
        <div className="flex flex-col gap-0.5">
          {QUICK_TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              data-subnav={tool.id}
              className="nav-subitem px-2.5 py-1.5"
              onClick={() => props.onSubNav(props.page, tool.target)}
            >
              <Icon name={tool.icon} size={13} className="nav-ico" />
              <span className="truncate">{tool.label}</span>
            </button>
          ))}
        </div>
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
                  className={'nav-subitem flex-col items-start gap-0.5 px-2.5 py-1.5 ' + (isCurrent ? 'nav-subitem-on' : '')}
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
