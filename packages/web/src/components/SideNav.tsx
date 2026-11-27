import { PAGE_ITEMS } from '../pages.ts';
import type { PageId } from '../pages.ts';
import { Icon } from './Icon.tsx';

/**
 * 左侧栏：极简 Linear 风格侧边导航，六个页面各占一格。
 */
export function SideNav(props: {
  page: PageId;
  onPick: (page: PageId) => void;
  /** 每页的小角标：例如历史有几场、质询台跑过没有 */
  badges?: Partial<Record<PageId, string>>;
}) {
  const badges = props.badges ?? {};
  return (
    <nav
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--cx-hair)] bg-[var(--cx-surface)] px-2.5 py-2 xl:w-[196px] xl:flex-col xl:gap-0.5 xl:overflow-visible xl:border-b-0 xl:border-r xl:px-2.5 xl:py-3"
      data-shot="nav"
      aria-label="页面导航"
    >
      <p className="nav-group hidden xl:block">工作区</p>
      {PAGE_ITEMS.map((item) => {
        const active = item.id === props.page;
        const badge = badges[item.id];
        return (
          <button
            key={item.id}
            type="button"
            data-shot={'nav-' + item.id}
            title={item.blurb}
            aria-current={active ? 'page' : undefined}
            className={'nav-item ' + (active ? 'nav-item-on ' : '') + 'shrink-0 xl:shrink'}
            onClick={() => props.onPick(item.id)}
          >
            <Icon name={item.icon} size={15} className={'nav-ico accent-' + item.accent} />
            <span className="whitespace-nowrap">{item.label}</span>
            {badge === undefined ? null : (
              <span
                className={
                  'ml-auto hidden rounded px-1.5 py-0.5 font-mono text-[10px] leading-none xl:inline-block ' +
                  (active
                    ? 'bg-ember-500/15 text-ember-400'
                    : 'bg-[var(--cx-surface-2)] text-ink-400')
                }
              >
                {badge}
              </span>
            )}
          </button>
        );
      })}
      <div className="mt-auto hidden border-t border-[var(--cx-hair)] px-2.5 pt-3 xl:block">
        <p className="text-[11px] leading-relaxed text-ink-500">本地优先 · 数据留在你的设备</p>
      </div>
    </nav>
  );
}
