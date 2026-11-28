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

interface CatalogRoleIndexItem {
  roleId: string;
  roleName: string;
  industryId: string;
  industryName: string;
  summary: string;
  levels: string[];
  tags: string[];
  aliases: string[];
  pitfalls: string[];
  scriptCount?: number;
  searchText: string;
}

const LEVEL_LABELS: Record<string, string> = {
  campus: '校招',
  ic: '社招',
  senior: '资深',
};

let catalogCache: CatalogRoleIndexItem[] | null = null;
let catalogIndustryCount = 0;
let catalogLoadPromise: Promise<void> | null = null;

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function parseCatalogPayload(raw: unknown): { roles: CatalogRoleIndexItem[]; industryCount: number } {
  const industryNames = new Map<string, string>();
  let rawRoles: unknown[] = [];

  if (Array.isArray(raw)) {
    rawRoles = raw;
  } else if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj['industries'])) {
      for (const entry of obj['industries']) {
        if (typeof entry === 'object' && entry !== null) {
          const rec = entry as Record<string, unknown>;
          const id = typeof rec['industryId'] === 'string' ? rec['industryId'] : typeof rec['id'] === 'string' ? rec['id'] : '';
          const name =
            typeof rec['industryName'] === 'string'
              ? rec['industryName']
              : typeof rec['shortName'] === 'string'
                ? rec['shortName']
                : typeof rec['name'] === 'string'
                  ? rec['name']
                  : '';
          if (id.length > 0 && name.length > 0) industryNames.set(id, name);
        }
      }
    }
    if (Array.isArray(obj['roles'])) rawRoles = obj['roles'];
    else if (Array.isArray(obj['items'])) rawRoles = obj['items'];
  }

  const roles: CatalogRoleIndexItem[] = [];
  const seenIndustries = new Set<string>();

  for (const entry of rawRoles) {
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const roleId = typeof rec['roleId'] === 'string' ? rec['roleId'] : typeof rec['id'] === 'string' ? rec['id'] : '';
    const roleName =
      typeof rec['roleName'] === 'string'
        ? rec['roleName']
        : typeof rec['title'] === 'string'
          ? rec['title']
          : typeof rec['name'] === 'string'
            ? rec['name']
            : '';
    if (roleId.length === 0 || roleName.length === 0) continue;

    const industryId = typeof rec['industryId'] === 'string' ? rec['industryId'] : '';
    const industryName =
      typeof rec['industryName'] === 'string' && rec['industryName'].length > 0
        ? rec['industryName']
        : typeof rec['industry'] === 'string' && rec['industry'].length > 0
          ? rec['industry']
          : (industryNames.get(industryId) ?? industryId);
    if (industryId.length > 0) seenIndustries.add(industryId);

    const summary = typeof rec['summary'] === 'string' ? rec['summary'] : '';
    const levels = asStringArray(rec['levels']);
    const tags = asStringArray(rec['tags']);
    const aliases = asStringArray(rec['aliases']);
    const pitfalls = asStringArray(rec['corePitfalls'] ?? rec['pitfalls']);
    const scriptCount = typeof rec['scriptCount'] === 'number' ? rec['scriptCount'] : undefined;
    const levelKeywords = levels.map((lv) => lv + ' ' + (LEVEL_LABELS[lv] ?? ''));
    const prebuilt = typeof rec['searchText'] === 'string' ? rec['searchText'] : '';
    const searchText = [
      prebuilt,
      roleId,
      roleName,
      industryId,
      industryName,
      summary,
      ...aliases,
      ...tags,
      ...pitfalls,
      ...levelKeywords,
    ]
      .join(' ')
      .toLowerCase();

    roles.push({
      roleId,
      roleName,
      industryId,
      industryName,
      summary,
      levels,
      tags,
      aliases,
      pitfalls,
      ...(scriptCount === undefined ? {} : { scriptCount }),
      searchText,
    });
  }

  return {
    roles,
    industryCount: Math.max(industryNames.size, seenIndustries.size),
  };
}

async function ensureCatalogLoaded(): Promise<{ roles: CatalogRoleIndexItem[]; industryCount: number }> {
  if (catalogCache !== null) {
    return { roles: catalogCache, industryCount: catalogIndustryCount };
  }
  if (catalogLoadPromise === null) {
    catalogLoadPromise = (async () => {
      try {
        const res = await fetch('/api/catalog/index');
        if (!res.ok) {
          catalogCache = [];
          catalogIndustryCount = 0;
          return;
        }
        const json: unknown = await res.json();
        const parsed = parseCatalogPayload(json);
        catalogCache = parsed.roles;
        catalogIndustryCount = parsed.industryCount;
      } catch {
        // 静默降级：索引接口暂不可用时不报错、不阻塞既有命令
        catalogCache = [];
        catalogIndustryCount = 0;
      }
    })();
  }
  await catalogLoadPromise;
  return { roles: catalogCache ?? [], industryCount: catalogIndustryCount };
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

function scoreCatalogRole(query: string, role: CatalogRoleIndexItem): number {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (tokens.length === 0) return 0;

  let score = 0;
  const nameLower = role.roleName.toLowerCase();
  const indLower = role.industryName.toLowerCase();

  for (const token of tokens) {
    if (nameLower === token) {
      score += 100;
    } else if (nameLower.includes(token)) {
      score += 60;
    } else if (indLower.includes(token)) {
      score += 40;
    } else if (role.searchText.includes(token)) {
      score += 25;
    } else {
      let cursor = 0;
      for (let i = 0; i < role.searchText.length && cursor < token.length; i += 1) {
        if (role.searchText[i] === token[cursor]) cursor += 1;
      }
      if (cursor !== token.length) return -1;
      score += 10;
    }
  }
  return score;
}

/**
 * F05 全局命令面板（⌘K / Ctrl+K）：苹果 Spotlight 风格毛玻璃浮层。
 * 零依赖，支持按需加载 160 岗位 × 20 行业轻量索引与 ↑/↓/Enter/Esc 键盘操作。
 */
export function CommandPalette(props: {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
  onSelectRole?: (roleId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [catalogRoles, setCatalogRoles] = useState<CatalogRoleIndexItem[]>(() => catalogCache ?? []);
  const [industryCount, setIndustryCount] = useState<number>(() => catalogIndustryCount);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const modalRef = useModal(props.open, props.onClose);

  useEffect(() => {
    if (!props.open) return;
    setQuery('');
    setActiveIndex(0);
    // 确保搜索框立刻获得焦点，方便直接键入命令
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);

    let alive = true;
    void ensureCatalogLoaded().then((loaded) => {
      if (!alive) return;
      setCatalogRoles(loaded.roles);
      setIndustryCount(loaded.industryCount);
    });

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [props.open]);

  const filtered = useMemo<CommandItem[]>(() => {
    const q = query.trim();
    const baseMatches = props.items.filter((item) => matchCommand(q, item));

    if (catalogRoles.length === 0) return baseMatches;

    const toRoleCommand = (role: CatalogRoleIndexItem): CommandItem => {
      const levelText = role.levels.map((lv) => LEVEL_LABELS[lv] ?? lv).join('/');
      const hintParts = [role.industryName];
      if (levelText.length > 0) hintParts.push(levelText);
      if (role.summary.length > 0) hintParts.push(role.summary);
      return {
        id: 'catalog-role-' + role.roleId,
        group: '岗位剧本',
        label: role.roleName,
        hint: hintParts.join(' · '),
        keywords: role.searchText,
        icon: 'book',
        onRun: () => {
          if (props.onSelectRole !== undefined) {
            props.onSelectRole(role.roleId);
          } else if (typeof location !== 'undefined') {
            location.hash = '/tool/playbooks?role=' + encodeURIComponent(role.roleId);
          }
        },
      };
    };

    if (q.length === 0) {
      return baseMatches;
    }

    const matchedRoles = catalogRoles
      .map((role) => ({ role, score: scoreCatalogRole(q, role) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 24)
      .map((entry) => toRoleCommand(entry.role));

    return [...matchedRoles, ...baseMatches];
  }, [props.items, props.onSelectRole, catalogRoles, query]);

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
        className="glass-popover flex w-full max-w-[580px] flex-col overflow-hidden"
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
            placeholder="搜索 160 岗位、20 行业、职级、雷点或页面操作…"
            aria-label="搜索命令与岗位"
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
              没有匹配的岗位或命令，换个行业名、岗位词或雷点关键词试试。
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
          <span>
            ↑ ↓ 选择 · Enter 执行 · Esc 关闭
            {catalogRoles.length > 0
              ? ' · 已索引 ' +
                String(catalogRoles.length) +
                ' 岗位' +
                (industryCount > 0 ? ' / ' + String(industryCount) + ' 行业' : '')
              : ''}
          </span>
          <span className="font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
