import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';
import { useModal } from './useModal.ts';

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  icon: IconName;
  onRun: () => void;
}

/** 轻量模糊匹配：支持连续子串与顺序子序列，零依赖。 */
export function matchCommand(query: string, item: CommandItem): boolean {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return true;
  const hay = (item.label + ' ' + item.group + ' ' + (item.hint ?? '') + ' ' + (item.keywords ?? '')).toLowerCase();
  if (hay.includes(q)) return true;
  let cursor = 0;
  for (let i = 0; i < hay.length && cursor < q.length; i += 1) {
    if (hay[i] === q[cursor]) cursor += 1;
  }
  return cursor === q.length;
}

/**
 * F05 全局命令面板（⌘K / Ctrl+K）：苹果 Spotlight 风格毛玻璃浮层。
 * 零依赖，支持模糊搜索与 ↑/↓/Enter/Esc 键盘操作。
 */
export function CommandPalette(props: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const modalRef = useModal(props.open, props.onClose);

  const filtered = useMemo(
    () => props.items.filter((item) => matchCommand(query, item)),
    [props.items, query],
  );

  useEffect(() => {
    if (!props.open) return;
    setQuery('');
    setActiveIndex(0);
    // 确保搜索框立刻获得焦点，方便直接键入命令
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [props.open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(filtered.length === 0 ? 0 : filtered.length - 1);
    }
  }, [activeIndex, filtered.length]);

  if (!props.open) return null;

  const runItem = (item: CommandItem | undefined) => {
    if (item === undefined) return;
    props.onClose();
    item.onRun();
  };

  return (
    <div
      className="cx-sheet-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令面板"
      data-shot="command-palette"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div
        ref={modalRef}
        className="cx-sheet flex w-full max-w-[560px] flex-col"
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (filtered.length > 0) setActiveIndex((prev) => (prev + 1) % filtered.length);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            if (filtered.length > 0) setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            runItem(filtered[activeIndex]);
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--cx-hair)] px-4 py-3">
          <Icon name="search" size={16} className="text-ink-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="搜索页面、操作或岗位模板…"
            aria-label="搜索命令"
            data-shot="command-input"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-ink-100 outline-none placeholder:text-ink-500"
          />
          <kbd className="rounded-md border border-[var(--cx-hair-strong)] bg-[var(--cx-surface-2)] px-1.5 py-0.5 font-mono text-[10.5px] text-ink-400">
            Esc
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-2" role="listbox" aria-label="匹配命令">
          {filtered.length === 0 ? (
            <p className="px-3 py-8 text-center text-[12.5px] text-ink-400">
              没有匹配的命令，换个关键词试试。
            </p>
          ) : (
            <ul className="flex flex-col gap-0.5">
              {filtered.map((item, idx) => {
                const selected = idx === activeIndex;
                return (
                  <li key={item.id} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      data-shot={'cmd-' + item.id}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => runItem(item)}
                      className={
                        'flex w-full cursor-pointer items-center gap-3 rounded-[10px] px-3 py-2 text-left transition-colors ' +
                        (selected
                          ? 'bg-[var(--cx-ember-bg)] text-ink-100'
                          : 'text-ink-200 hover:bg-[var(--cx-surface-2)]')
                      }
                    >
                      <span
                        className={
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] ' +
                          (selected ? 'bg-ember-500/15 text-ember-400' : 'bg-[var(--cx-surface-2)] text-ink-400')
                        }
                      >
                        <Icon name={item.icon} size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink-100">{item.label}</span>
                        {item.hint === undefined ? null : (
                          <span className="block truncate text-[11.5px] text-ink-400">{item.hint}</span>
                        )}
                      </span>
                      <span className="shrink-0 rounded-full bg-[var(--cx-surface-2)] px-2 py-0.5 text-[10.5px] text-ink-400">
                        {item.group}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] px-4 py-2 text-[11px] text-ink-500">
          <span>↑ ↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span className="font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
