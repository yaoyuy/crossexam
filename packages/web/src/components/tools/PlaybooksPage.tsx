import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  CUSTOM_BANK_JSON_TEMPLATE,
  CUSTOM_BANK_MD_TEMPLATE,
  parseMarkdownBank,
  serializeBankToMarkdown,
  validateCustomBankJson,
} from '@crossexam/shared/bankCodec.ts';
import type { CustomBankRole } from '@crossexam/shared/bankCodec.ts';
import type { TemplateLibrary } from '../../api.ts';
import {
  clearCatalogCache,
  fetchCatalogIndex,
  fetchRoleDetail,
  useFavorites,
} from '../../catalogClient.ts';
import type {
  CareerLevel,
  CatalogIndexData,
  CatalogRoleCard,
  CatalogRoleDetail,
  CatalogScriptItem,
  ScriptTier,
} from '../../catalogClient.ts';
import { Icon } from '../Icon.tsx';
import { useModal } from '../useModal.ts';

export interface PlaybooksPageProps {
  templateLib: TemplateLibrary | null;
  templateBusy: boolean;
  onApplyTemplate: (id: string) => void;
}

type IndustryScope = 'all' | 'favorites' | 'custom' | string;
type LevelFilter = 'all' | CareerLevel;
type SortMode = 'default' | 'favorites' | 'level' | 'title';
type InspectorTab = 'scripts' | 'materials' | 'pitfalls';
type BankCodecFormat = 'markdown' | 'json';

const CUSTOM_BANK_STORAGE_KEY = 'crossexam.workspace.custom-bank.v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCustomBankPayload(raw: unknown): CustomBankRole[] | null {
  if (!isRecord(raw)) return null;
  const candidate = Array.isArray(raw['roles'])
    ? raw['roles']
    : Array.isArray(raw['items'])
      ? raw['items']
      : null;
  if (!candidate) return null;
  if (candidate.length === 0) return [];
  const validated = validateCustomBankJson({ roles: candidate });
  return validated.ok ? validated.roles : [];
}

function readLocalCustomBank(): CustomBankRole[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_BANK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const validated = validateCustomBankJson(parsed);
    return validated.ok ? validated.roles : [];
  } catch {
    return [];
  }
}

function writeLocalCustomBank(roles: CustomBankRole[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOM_BANK_STORAGE_KEY, JSON.stringify({ roles }));
  } catch {
    // 忽略配额限制
  }
}

function customRoleToCard(role: CustomBankRole): CatalogRoleCard {
  const tiers = new Set(role.scripts.map((s) => s.tier));
  const summary = role.summary || `自定义导入题库 · 包含 ${role.scripts.length} 条分层追问话术`;
  const tags = role.tags && role.tags.length > 0 ? role.tags : ['自定义题库'];
  const pitfalls = role.scripts.slice(0, 2).map((s) => s.question);
  const searchParts = [
    role.roleName,
    role.industry ?? '自定义题库',
    summary,
    ...tags,
    ...role.scripts.map((s) => s.question),
  ];
  return {
    id: role.id,
    industryId: 'custom',
    industryName: role.industry ? `自定义 · ${role.industry}` : '自定义题库',
    title: role.roleName,
    level: 'ic',
    levels: ['campus', 'ic', 'senior'],
    summary,
    pitfalls: pitfalls.length > 0 ? pitfalls : ['可在右侧检查器查看全部自定义话术'],
    tags,
    scriptCount: role.scripts.length,
    tierCount: Math.max(1, tiers.size),
    searchText: searchParts.join(' ').toLowerCase(),
  };
}

function customRoleToDetail(role: CustomBankRole): CatalogRoleDetail {
  const card = customRoleToCard(role);
  const scripts: CatalogScriptItem[] = role.scripts.map((s) => ({
    id: s.id,
    tier: s.tier,
    direction: 'interviewer_probe',
    question: s.question,
    followUpLogic:
      s.followUps && s.followUps.length > 0
        ? s.followUps.join('；')
        : s.intent ?? '自定义题库导入话术，可根据真实项目追问归属、数据与权衡。',
    greenSignals: s.intent ? [`考察意图：${s.intent}`] : [],
    redSignals: [],
    rubricRef: {},
  }));
  return {
    ...card,
    competencyModel: [],
    sampleJd: role.summary ?? '',
    sampleResumeSnippet: '',
    scripts,
  };
}

function downloadTextFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const LEVEL_META: Record<CareerLevel, { label: string; short: string; order: number; badgeClass: string }> = {
  campus: { label: '初级', short: '校招/初级', order: 1, badgeClass: 'badge-sky' },
  ic: { label: '中级', short: '社招进阶', order: 2, badgeClass: 'badge-ember' },
  senior: { label: '高级', short: '资深/管理', order: 3, badgeClass: 'badge-violet' },
};

const TIER_META: Record<ScriptTier, { label: string; desc: string; badgeClass: string }> = {
  basic: { label: '基础必问', desc: '核查真实经历与基础口径', badgeClass: 'badge-sky' },
  deep: { label: '深挖追问', desc: '拆解核心动作与边界取舍', badgeClass: 'badge-ember' },
  pressure: { label: '压力质询', desc: '高压反问与极端故障承压', badgeClass: 'badge-danger' },
};

const TIER_ORDER: ScriptTier[] = ['basic', 'deep', 'pressure'];

const SORT_LABELS: Record<SortMode, string> = {
  default: '默认排序',
  favorites: '收藏优先',
  level: '按职级',
  title: '按名称',
};

const SORT_CYCLE: SortMode[] = ['default', 'favorites', 'level', 'title'];

function parseRoleIdFromHash(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash;
  const qIndex = hash.indexOf('?');
  if (qIndex < 0) return null;
  const params = new URLSearchParams(hash.slice(qIndex + 1));
  const role = params.get('role');
  return role && role.trim().length > 0 ? role.trim() : null;
}

function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function buildRoleCheatSheetMarkdown(role: CatalogRoleDetail): string {
  const lines: string[] = [];
  const lv = LEVEL_META[role.level];
  lines.push(`# ${role.title} · 考前速查手册`);
  lines.push('');
  lines.push(`- 所属行业：${role.industryName}`);
  lines.push(`- 适用职级：${lv.short}`);
  lines.push(`- 话术数量：${role.scripts.length} 条（基础必问 / 深挖追问 / 压力质询）`);
  lines.push('');

  if (role.pitfalls.length > 0) {
    lines.push('## 一、高频雷点自查');
    role.pitfalls.forEach((p, idx) => {
      lines.push(`${idx + 1}. ${p}`);
    });
    lines.push('');
  }

  if (role.competencyModel.length > 0) {
    lines.push('## 二、五维能力模型权重');
    for (const c of role.competencyModel) {
      lines.push(`- ${c.domain}：${c.weight}%`);
    }
    lines.push('');
  }

  lines.push('## 三、分层话术与红绿灯信号');
  for (const tier of TIER_ORDER) {
    const group = role.scripts.filter((s) => s.tier === tier);
    if (group.length === 0) continue;
    lines.push(`### ${TIER_META[tier].label}（${group.length} 条）`);
    group.forEach((s, idx) => {
      const dir = s.direction === 'candidate_counter' ? '【候选人反问】' : '【面试官追问】';
      lines.push(`#### ${idx + 1}. ${dir}${s.question}`);
      if (s.followUpLogic) lines.push(`- **追问逻辑**：${s.followUpLogic}`);
      if (s.greenSignals.length > 0) lines.push(`- **绿灯信号**：${s.greenSignals.join('；')}`);
      if (s.redSignals.length > 0) lines.push(`- **红灯雷区**：${s.redSignals.join('；')}`);
      if (s.rubricRef.ownershipD) lines.push(`- **归属标尺 (D)**：${s.rubricRef.ownershipD}`);
      if (s.rubricRef.evidenceE) lines.push(`- **量化标尺 (E)**：${s.rubricRef.evidenceE}`);
      if (s.rubricRef.tradeoffL) lines.push(`- **取舍标尺 (L)**：${s.rubricRef.tradeoffL}`);
      lines.push('');
    });
  }

  if (role.sampleJd) {
    lines.push('## 四、参考 JD 原文');
    lines.push(role.sampleJd);
    lines.push('');
  }

  if (role.sampleResumeSnippet) {
    lines.push('## 五、示例简历断点片段');
    lines.push(role.sampleResumeSnippet);
    lines.push('');
  }

  return lines.join('\n');
}

function downloadMarkdown(filename: string, content: string): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function PlaybooksPage(props: PlaybooksPageProps) {
  const favorites = useFavorites();

  // 主索引加载状态
  const [indexData, setIndexData] = useState<CatalogIndexData | null>(null);
  const [indexLoading, setIndexLoading] = useState<boolean>(true);
  const [indexError, setIndexError] = useState<string | null>(null);

  // 筛选与排序状态
  const [industryScope, setIndustryScope] = useState<IndustryScope>('all');
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [query, setQuery] = useState<string>('');
  const [sortMode, setSortMode] = useState<SortMode>('default');

  // 右侧非模态 Inspector 抽屉状态
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(() => parseRoleIdFromHash());
  const [roleDetail, setRoleDetail] = useState<CatalogRoleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('scripts');
  const [expandedScriptIds, setExpandedScriptIds] = useState<Record<string, boolean>>({});

  // 原位确认状态（严禁全局浮层 Toast）
  const [copiedKeys, setCopiedKeys] = useState<Record<string, boolean>>({});
  const [exportedRoleId, setExportedRoleId] = useState<string | null>(null);

  // 自定义题库状态与 Apple Window-attached Sheet 状态
  const [customRoles, setCustomRoles] = useState<CustomBankRole[]>([]);
  const [bankSheetOpen, setBankSheetOpen] = useState<boolean>(false);
  const [bankFormat, setBankFormat] = useState<BankCodecFormat>('markdown');
  const [bankDraft, setBankDraft] = useState<string>('');
  const [bankImportMode, setBankImportMode] = useState<'merge' | 'replace'>('merge');
  const [bankExportConfirmed, setBankExportConfirmed] = useState<string | null>(null);
  const [bankNotice, setBankNotice] = useState<string | null>(null);
  const [confirmClearCustom, setConfirmClearCustom] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const sheetRef = useModal(bankSheetOpen, () => {
    setBankSheetOpen(false);
    setConfirmClearCustom(false);
  });

  const markBankNotice = useCallback((msg: string) => {
    setBankNotice(msg);
    window.setTimeout(() => {
      setBankNotice((curr) => (curr === msg ? null : curr));
    }, 3000);
  }, []);

  const markBankExport = useCallback((key: string) => {
    setBankExportConfirmed(key);
    window.setTimeout(() => {
      setBankExportConfirmed((curr) => (curr === key ? null : curr));
    }, 2200);
  }, []);

  // 启动时加载自定义题库（GET /api/workspace/custom-bank，失败降级 localStorage）
  useEffect(() => {
    let cancelled = false;
    async function loadCustomBank() {
      let serverRoles: CustomBankRole[] | null = null;
      try {
        const res = await fetch('/api/workspace/custom-bank');
        if (res.ok) {
          const data = (await res.json()) as unknown;
          serverRoles = parseCustomBankPayload(data);
        }
      } catch {
        // 降级 localStorage
      }
      const localRoles = readLocalCustomBank();
      const chosen =
        serverRoles && (serverRoles.length > 0 || localRoles.length === 0)
          ? serverRoles
          : localRoles;
      if (!cancelled) {
        setCustomRoles(chosen);
      }
    }
    void loadCustomBank();
    return () => {
      cancelled = true;
    };
  }, []);

  const persistCustomRoles = useCallback((nextRoles: CustomBankRole[]) => {
    setCustomRoles(nextRoles);
    writeLocalCustomBank(nextRoles);
    void fetch('/api/workspace/custom-bank', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roles: nextRoles }),
    }).catch(() => {
      // 离线降级已写入 localStorage
    });
  }, []);

  const customRoleCards = useMemo<CatalogRoleCard[]>(
    () => customRoles.map(customRoleToCard),
    [customRoles],
  );

  const customRoleDetailMap = useMemo(() => {
    const map = new Map<string, CatalogRoleDetail>();
    for (const r of customRoles) {
      map.set(r.id, customRoleToDetail(r));
    }
    return map;
  }, [customRoles]);

  const bankParsePreview = useMemo(() => {
    const trimmed = bankDraft.trim();
    if (!trimmed) {
      return {
        ok: false,
        roles: [] as CustomBankRole[],
        scriptCount: 0,
        warnings: [] as string[],
        errors: [] as string[],
      };
    }
    if (bankFormat === 'markdown') {
      const parsed = parseMarkdownBank(trimmed);
      const scriptCount = parsed.roles.reduce((sum, r) => sum + r.scripts.length, 0);
      return {
        ok: parsed.roles.length > 0,
        roles: parsed.roles,
        scriptCount,
        warnings: parsed.warnings,
        errors: parsed.roles.length === 0 ? ['未解析出有效岗位，请检查 Markdown 标题层级（## 岗位名 / ### 基础必问）。'] : [],
      };
    }
    const validated = validateCustomBankJson(trimmed);
    if (!validated.ok) {
      return {
        ok: false,
        roles: [] as CustomBankRole[],
        scriptCount: 0,
        warnings: [] as string[],
        errors: validated.errors,
      };
    }
    const scriptCount = validated.roles.reduce((sum, r) => sum + r.scripts.length, 0);
    return {
      ok: validated.roles.length > 0,
      roles: validated.roles,
      scriptCount,
      warnings: validated.warnings,
      errors: [] as string[],
    };
  }, [bankDraft, bankFormat]);

  const handleUploadBankFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isJson = file.name.toLowerCase().endsWith('.json');
    setBankFormat(isJson ? 'json' : 'markdown');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setBankDraft(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleConfirmImportBank = () => {
    if (!bankParsePreview.ok || bankParsePreview.roles.length === 0) return;
    let merged: CustomBankRole[];
    if (bankImportMode === 'replace') {
      merged = bankParsePreview.roles;
    } else {
      const byName = new Map<string, CustomBankRole>();
      for (const existing of customRoles) {
        byName.set(existing.roleName, existing);
      }
      for (const incoming of bankParsePreview.roles) {
        byName.set(incoming.roleName, incoming);
      }
      merged = Array.from(byName.values());
    }
    persistCustomRoles(merged);
    setBankSheetOpen(false);
    setBankDraft('');
    setConfirmClearCustom(false);
    setIndustryScope('custom');
    if (merged[0]) {
      setSelectedRoleId(merged[0].id);
    }
    markBankNotice(`✓ 已导入 ${bankParsePreview.roles.length} 个自定义岗位（共 ${bankParsePreview.scriptCount} 条话术）`);
  };

  const handleExportCustomBank = (format: BankCodecFormat) => {
    if (customRoles.length === 0) return;
    if (format === 'markdown') {
      const md = serializeBankToMarkdown(customRoles);
      downloadTextFile('crossexam-custom-bank.md', md, 'text/markdown;charset=utf-8');
      markBankExport('export-md');
    } else {
      const json = JSON.stringify({ version: '1.0', roles: customRoles }, null, 2);
      downloadTextFile('crossexam-custom-bank.json', json, 'application/json;charset=utf-8');
      markBankExport('export-json');
    }
  };

  const markInPlaceCopied = useCallback((key: string) => {
    setCopiedKeys((prev) => ({ ...prev, [key]: true }));
    window.setTimeout(() => {
      setCopiedKeys((prev) => {
        if (!prev[key]) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 2200);
  }, []);

  const loadIndex = useCallback(async (force = false) => {
    setIndexLoading(true);
    setIndexError(null);
    if (force) clearCatalogCache();
    try {
      const data = await fetchCatalogIndex(force);
      setIndexData(data);
    } catch (err) {
      setIndexError(err instanceof Error ? err.message : '岗位题库索引加载失败，请检查本地服务状态后重试。');
    } finally {
      setIndexLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIndex(false);
  }, [loadIndex]);

  // 监听 URL hash ?role=<roleId> 定位
  useEffect(() => {
    const syncHashRole = () => {
      const hashRole = parseRoleIdFromHash();
      if (hashRole) {
        setSelectedRoleId(hashRole);
      }
    };
    window.addEventListener('hashchange', syncHashRole);
    return () => window.removeEventListener('hashchange', syncHashRole);
  }, []);

  // 按需拉取当前选中岗位的完整详情
  const loadRoleDetail = useCallback(async (roleId: string, force = false) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      const detail = await fetchRoleDetail(roleId, force);
      setRoleDetail(detail);
      setExpandedScriptIds((prev) => {
        const firstScript = detail.scripts[0];
        if (firstScript && Object.keys(prev).length === 0) {
          return { [firstScript.id]: true };
        }
        return prev;
      });
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : '岗位详情加载失败，请稍后重试。');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedRoleId) {
      setRoleDetail(null);
      setDetailError(null);
      return;
    }
    setInspectorTab('scripts');
    setExpandedScriptIds({});
    setExportedRoleId(null);

    const customDetail = customRoleDetailMap.get(selectedRoleId);
    if (customDetail) {
      setDetailLoading(false);
      setDetailError(null);
      setRoleDetail(customDetail);
      const firstScript = customDetail.scripts[0];
      if (firstScript) {
        setExpandedScriptIds({ [firstScript.id]: true });
      }
      return;
    }

    void loadRoleDetail(selectedRoleId, false);
  }, [selectedRoleId, loadRoleDetail, customRoleDetailMap]);

  // 若通过 ?role= 打开但该岗位属于某个行业，滚入可见范围
  useEffect(() => {
    if (!selectedRoleId || !indexData) return;
    const cardEl = document.querySelector(`[data-role-card="${CSS.escape(selectedRoleId)}"]`);
    if (cardEl instanceof HTMLElement) {
      cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedRoleId, indexData]);

  const activeIndustryName = useMemo(() => {
    if (industryScope === 'all') return '全部 20 行业';
    if (industryScope === 'favorites') return '已收藏岗位';
    if (industryScope === 'custom') return '自定义题库';
    const found = indexData?.industries.find((i) => i.industryId === industryScope);
    return found ? found.industryName : industryScope;
  }, [industryScope, indexData]);

  const filteredRoles = useMemo<CatalogRoleCard[]>(() => {
    const baseRoles = indexData?.roles ?? [];
    const combinedRoles = [...customRoleCards, ...baseRoles];
    const q = query.trim().toLowerCase();
    const list = combinedRoles.filter((role) => {
      if (industryScope === 'favorites') {
        if (!favorites.isRoleFavorite(role.id)) return false;
      } else if (industryScope === 'custom') {
        if (role.industryId !== 'custom') return false;
      } else if (industryScope !== 'all') {
        if (role.industryId !== industryScope) return false;
      }
      if (levelFilter !== 'all') {
        if (role.level !== levelFilter && !role.levels.includes(levelFilter)) return false;
      }
      if (q.length > 0) {
        return role.searchText.includes(q);
      }
      return true;
    });

    if (sortMode === 'default') return list;
    const copy = [...list];
    if (sortMode === 'favorites') {
      copy.sort((a, b) => {
        const fa = favorites.isRoleFavorite(a.id) ? 1 : 0;
        const fb = favorites.isRoleFavorite(b.id) ? 1 : 0;
        if (fb !== fa) return fb - fa;
        return a.title.localeCompare(b.title, 'zh-CN');
      });
    } else if (sortMode === 'level') {
      copy.sort((a, b) => {
        const diff = LEVEL_META[a.level].order - LEVEL_META[b.level].order;
        return diff !== 0 ? diff : a.title.localeCompare(b.title, 'zh-CN');
      });
    } else if (sortMode === 'title') {
      copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    }
    return copy;
  }, [indexData, customRoleCards, industryScope, levelFilter, query, sortMode, favorites]);

  const matchedTemplate = useMemo(() => {
    if (!roleDetail || !props.templateLib) return null;
    const titleLower = roleDetail.title.toLowerCase();
    return (
      props.templateLib.templates.find(
        (t) =>
          t.title.toLowerCase().includes(titleLower) ||
          titleLower.includes(t.title.toLowerCase()),
      ) ?? null
    );
  }, [roleDetail, props.templateLib]);

  const handleCycleSort = () => {
    const idx = SORT_CYCLE.indexOf(sortMode);
    const next = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length] ?? 'default';
    setSortMode(next);
  };

  const handleToggleScriptExpand = (scriptId: string) => {
    setExpandedScriptIds((prev) => ({ ...prev, [scriptId]: !prev[scriptId] }));
  };

  const handleCopyText = async (key: string, text: string) => {
    const ok = await copyTextSafe(text);
    if (ok) markInPlaceCopied(key);
  };

  const handleExportMarkdown = (role: CatalogRoleDetail) => {
    const md = buildRoleCheatSheetMarkdown(role);
    downloadMarkdown(`${role.title}-考前速查.md`, md);
    setExportedRoleId(role.id);
    window.setTimeout(() => {
      setExportedRoleId((curr) => (curr === role.id ? null : curr));
    }, 2500);
  };

  const totalRolesCount = indexData?.totalRoles ?? 160;
  const totalScriptsCount = indexData?.totalScripts ?? 1600;
  const isEmptyFavorites =
    !indexLoading &&
    !indexError &&
    industryScope === 'favorites' &&
    favorites.totalRoleFavorites === 0;
  const isEmptySearch =
    !indexLoading &&
    !indexError &&
    !isEmptyFavorites &&
    filteredRoles.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4" data-tool-page="playbooks">
      {/* 顶部标题卡 */}
      <header
        className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] px-5 py-4"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
        }}
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--cx-ember-bg)] text-ember-500">
            <Icon name="book" size={20} />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-ink-100">
                全行业岗位题库与反问剧本
              </h1>
              <span className="badge badge-ember tabular-nums">
                20 行业 · {totalRolesCount} 岗位 · {totalScriptsCount}+ 话术
              </span>
            </div>
            <p className="mt-1 text-[13px] text-ink-400">
              按行业与职级快速定位目标岗位，右侧非模态检查器同步查看三层追问话术、绿/红灯信号、原版 JD 与考前速查。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-400 tabular-nums">
          <span className="chip">
            <Icon name="star" size={12} className="text-ember-500" />
            已收藏 {favorites.totalRoleFavorites} 岗 · {favorites.totalScriptFavorites} 话术
          </span>
          <button
            type="button"
            onClick={() => {
              setConfirmClearCustom(false);
              setBankSheetOpen(true);
            }}
            className="btn btn-primary py-1.5 text-[12px]"
          >
            <Icon name="download" size={13} />
            导入/导出自定义题库
          </button>
        </div>
      </header>

      {bankNotice ? (
        <div
          role="status"
          className="rounded-[14px] border border-[var(--cx-ok-fg)]/25 bg-[var(--cx-ok-bg)] px-4 py-2.5 text-[12.5px] font-medium text-[var(--cx-ok-fg)]"
        >
          {bankNotice}
        </div>
      ) : null}

      {/* 吸顶双层控制条：层一（横向行业胶囊）+ 层二（职级分段 + 实时检索 + 排序） */}
      <section
        className="sticky top-0 z-10 flex flex-col gap-3 rounded-[18px] bg-[var(--cx-surface)] px-4 py-3.5"
        style={{
          border: '1px solid rgba(45,40,34,0.08)',
          boxShadow: '0 4px 16px rgba(45,40,34,0.05)',
        }}
      >
        {/* 层一：单行横向可滚动行业胶囊栏 */}
        <div
          data-shot="catalog-industry-bar"
          role="tablist"
          aria-label="行业筛选栏"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={industryScope === 'all'}
            onClick={() => setIndustryScope('all')}
            className={
              'shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors tabular-nums ' +
              (industryScope === 'all'
                ? 'bg-ember-500 text-white'
                : 'bg-[var(--cx-surface-2)] text-ink-200 hover:bg-[var(--cx-nav-active)]')
            }
          >
            全部 {totalRolesCount}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={industryScope === 'favorites'}
            onClick={() => setIndustryScope('favorites')}
            className={
              'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors tabular-nums ' +
              (industryScope === 'favorites'
                ? 'bg-ember-500 text-white'
                : 'bg-[var(--cx-surface-2)] text-ink-200 hover:bg-[var(--cx-nav-active)]')
            }
          >
            <Icon name="star" size={12} />
            已收藏 ({favorites.totalRoleFavorites})
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={industryScope === 'custom'}
            onClick={() => setIndustryScope('custom')}
            className={
              'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors tabular-nums ' +
              (industryScope === 'custom'
                ? 'bg-ember-500 text-white'
                : 'bg-[var(--cx-surface-2)] text-ink-200 hover:bg-[var(--cx-nav-active)]')
            }
          >
            <Icon name="layers" size={12} />
            自定义 ({customRoles.length})
          </button>

          <span className="mx-1 h-4 w-px shrink-0 bg-[var(--cx-hair-strong)]" aria-hidden="true" />

          {(indexData?.industries ?? []).map((ind) => {
            const active = industryScope === ind.industryId;
            return (
              <button
                key={ind.industryId}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setIndustryScope(ind.industryId)}
                className={
                  'shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors tabular-nums ' +
                  (active
                    ? 'bg-ink-100 text-[var(--cx-surface)]'
                    : 'bg-[var(--cx-surface-2)] text-ink-300 hover:bg-[var(--cx-nav-active)] hover:text-ink-100')
                }
                title={ind.industryName}
              >
                {ind.shortName}
                <span className="ml-1 opacity-70">{ind.roleCount}</span>
              </button>
            );
          })}
        </div>

        {/* 层二：左侧 Apple Segmented Control + 右侧实时检索框 + 最右轻量排序 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="radiogroup"
            aria-label="职级筛选"
            className="inline-flex items-center rounded-[11px] bg-[var(--cx-surface-2)] p-1"
          >
            {(
              [
                ['all', '全部职级'],
                ['campus', '初级'],
                ['ic', '中级'],
                ['senior', '高级'],
              ] as const
            ).map(([val, label]) => {
              const active = levelFilter === val;
              return (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setLevelFilter(val)}
                  className={
                    'cursor-pointer rounded-[8px] px-3 py-1 text-[12.5px] font-medium transition-all ' +
                    (active
                      ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                      : 'text-ink-400 hover:text-ink-100')
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:min-w-[280px]">
            <div className="relative flex-1 sm:max-w-[380px]">
              <Icon
                name="search"
                size={14}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-400"
              />
              <input
                type="search"
                aria-label="按岗位名、行业、雷点或关键词检索"
                className="field w-full py-1.5 pr-8 pl-8 text-[12.5px]"
                placeholder="搜岗位名、行业、高频雷点或关键词…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query.length > 0 ? (
                <button
                  type="button"
                  aria-label="清空搜索词"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-ink-400 hover:text-ink-100"
                >
                  <Icon name="x" size={13} />
                </button>
              ) : null}
            </div>

            <button
              type="button"
              onClick={handleCycleSort}
              className="btn btn-quiet shrink-0 py-1.5 text-[12px]"
              title="切换岗位排序方式"
            >
              <Icon name="funnel" size={13} />
              {SORT_LABELS[sortMode]}
            </button>
          </div>
        </div>
      </section>

      {/* 主体：层三（自适应纯白实色卡片网格）+ 层四（右侧 380px 非模态 Inspector 并排共存） */}
      <div className="flex flex-col items-start gap-5 xl:flex-row">
        {/* 左/主区域：岗位卡片网格 & 场景态 */}
        <section className="min-w-0 flex-1 w-full">
          {/* 场景态 5：内联失败恢复卡片 */}
          {indexError !== null ? (
            <div
              role="alert"
              className="flex flex-col items-start justify-between gap-4 rounded-[18px] bg-[var(--cx-surface)] p-6 sm:flex-row sm:items-center"
              style={{
                border: '1px solid rgba(201,52,43,0.22)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--cx-err-bg)] text-[var(--cx-err-fg)]">
                  <Icon name="alert" size={18} />
                </span>
                <div>
                  <h2 className="text-[14.5px] font-semibold text-ink-100">
                    岗位题库索引暂时未能加载
                  </h2>
                  <p className="mt-1 text-[12.5px] text-ink-400">{indexError}</p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary shrink-0"
                onClick={() => void loadIndex(true)}
              >
                重试加载
              </button>
            </div>
          ) : null}

          {/* 场景态 2：温和骨架占位块（遵守 prefers-reduced-motion） */}
          {indexLoading && indexError === null ? (
            <div
              aria-busy="true"
              aria-label="正在加载岗位题库"
              className="grid gap-4"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}
            >
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex flex-col gap-3 rounded-[18px] bg-[var(--cx-surface)] p-4 motion-safe:animate-pulse motion-reduce:animate-none"
                  style={{
                    border: '1px solid rgba(45,40,34,0.08)',
                    boxShadow: '0 2px 10px rgba(45,40,34,0.03)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-4 w-36 rounded-md bg-[var(--cx-surface-2)]" />
                    <div className="h-5 w-12 rounded-full bg-[var(--cx-surface-2)]" />
                  </div>
                  <div className="space-y-2">
                    <div className="h-3 w-full rounded bg-[var(--cx-surface-2)]" />
                    <div className="h-3 w-5/6 rounded bg-[var(--cx-surface-2)]" />
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-[var(--cx-hair)] pt-3">
                    <div className="h-3 w-28 rounded bg-[var(--cx-surface-2)]" />
                    <div className="h-6 w-16 rounded-full bg-[var(--cx-surface-2)]" />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {/* 场景态 1：空状态（无收藏时引导浏览 20 行业） */}
          {isEmptyFavorites ? (
            <div
              className="flex flex-col items-center justify-center gap-3 rounded-[18px] bg-[var(--cx-surface)] px-6 py-14 text-center"
              style={{
                border: '1px solid rgba(45,40,34,0.08)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--cx-ember-bg)] text-ember-500">
                <Icon name="star" size={22} />
              </span>
              <h2 className="text-[15px] font-semibold text-ink-100">还没有收藏任何岗位</h2>
              <p className="max-w-[420px] text-[13px] leading-relaxed text-ink-400">
                点击任意岗位卡片右下角的星标，即可将其收进你的专属备战清单，并在换设备或刷新后自动保留。
              </p>
              <button
                type="button"
                className="btn btn-primary mt-1"
                onClick={() => {
                  setIndustryScope('all');
                  setLevelFilter('all');
                  setQuery('');
                }}
              >
                浏览全部 20 行业（{totalRolesCount} 岗）
              </button>
            </div>
          ) : null}

          {/* 场景态 3：搜索无结果（回显关键词与行业 Scope + 跨行业搜索/清除筛选） */}
          {isEmptySearch ? (
            <div
              className="flex flex-col items-center justify-center gap-3 rounded-[18px] bg-[var(--cx-surface)] px-6 py-14 text-center"
              style={{
                border: '1px solid rgba(45,40,34,0.08)',
                boxShadow: '0 2px 10px rgba(45,40,34,0.04)',
              }}
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--cx-surface-2)] text-ink-400">
                <Icon name="search" size={22} />
              </span>
              <h2 className="text-[15px] font-semibold text-ink-100">
                在「{activeIndustryName}」中未找到匹配岗位
              </h2>
              <p className="max-w-[460px] text-[13px] text-ink-400">
                {query.trim().length > 0
                  ? `当前关键词「${query.trim()}」`
                  : '当前筛选条件'}
                {levelFilter !== 'all' ? ` · 职级「${LEVEL_META[levelFilter].label}」` : ''}
                暂无命中结果。你可以扩大到全行业检索或清除筛选。
              </p>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                {industryScope !== 'all' ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setIndustryScope('all')}
                  >
                    在全部 20 行业中搜索
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    setIndustryScope('all');
                    setLevelFilter('all');
                    setQuery('');
                  }}
                >
                  清除筛选
                </button>
              </div>
            </div>
          ) : null}

          {/* 层三：自适应纯白实色岗位卡片网格（严禁毛玻璃） */}
          {!indexLoading && !indexError && filteredRoles.length > 0 ? (
            <>
              <div className="mb-2.5 flex items-center justify-between px-1 text-[12px] text-ink-400 tabular-nums">
                <span>
                  {activeIndustryName} · 显示 <strong className="text-ink-100">{filteredRoles.length}</strong> 个岗位
                </span>
                <span>点击任意卡片在右侧展开完整话术与素材</span>
              </div>
              <div
                className="grid gap-4"
                style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))' }}
              >
                {filteredRoles.map((role) => {
                  const selected = selectedRoleId === role.id;
                  const favored = favorites.isRoleFavorite(role.id);
                  const lv = LEVEL_META[role.level];
                  const topPitfalls = role.pitfalls.slice(0, 2);

                  return (
                    <article
                      key={role.id}
                      data-role-card={role.id}
                      onClick={() => setSelectedRoleId(role.id)}
                      className={
                        'group flex cursor-pointer flex-col justify-between gap-3.5 rounded-[18px] bg-[var(--cx-surface)] p-4 transition-all ' +
                        (selected ? 'ring-2 ring-ember-500' : 'hover:-translate-y-0.5')
                      }
                      style={{
                        border: selected
                          ? '1px solid var(--color-ember-500)'
                          : '1px solid rgba(45,40,34,0.08)',
                        boxShadow: selected
                          ? '0 6px 20px rgba(224,100,43,0.12)'
                          : '0 2px 10px rgba(45,40,34,0.04)',
                      }}
                    >
                      {/* 高信号 1：岗位名 + 职级徽章 */}
                      <div className="flex flex-col gap-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="truncate text-[15px] font-semibold tracking-tight text-ink-100">
                              {role.title}
                            </h3>
                            <p className="mt-0.5 truncate text-[11.5px] text-ink-400">
                              {role.industryName}
                            </p>
                          </div>
                          <span className={'badge shrink-0 ' + lv.badgeClass}>{lv.label}</span>
                        </div>

                        {/* 高信号 2：高频雷点 Top 2 */}
                        <ul className="mt-1 flex flex-col gap-1.5">
                          {topPitfalls.map((pitfall, idx) => (
                            <li
                              key={idx}
                              className="flex items-start gap-1.5 text-[12px] leading-snug text-ink-300"
                            >
                              <span
                                className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ember-500/75"
                                aria-hidden="true"
                              />
                              <span className="line-clamp-2">{pitfall}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      {/* 高信号 3 & 4：话术计数 + 收藏星标与查看详情 */}
                      <div className="flex items-center justify-between gap-2 border-t border-[var(--cx-hair)] pt-3">
                        <span className="font-mono text-[11.5px] text-ink-400 tabular-nums">
                          {role.scriptCount} 条话术 · {role.tierCount} 层级
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            aria-label={favored ? '取消收藏该岗位' : '收藏该岗位'}
                            aria-pressed={favored}
                            onClick={(e) => {
                              e.stopPropagation();
                              favorites.toggleRoleFavorite(role.id);
                            }}
                            className={
                              'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border transition-colors ' +
                              (favored
                                ? 'border-ember-500/40 bg-[var(--cx-ember-bg)] text-ember-500'
                                : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-400 hover:text-ember-500')
                            }
                            title={favored ? '✓ 已收藏' : '收藏岗位'}
                          >
                            <Icon name="star" size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedRoleId(role.id);
                            }}
                            className={
                              'inline-flex cursor-pointer items-center gap-0.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ' +
                              (selected
                                ? 'bg-ember-500 text-white'
                                : 'bg-[var(--cx-surface-2)] text-ink-200 group-hover:bg-[var(--cx-ember-bg)] group-hover:text-ember-500')
                            }
                          >
                            详情
                            <Icon name="chevron-right" size={12} />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          ) : null}
        </section>

        {/* 层四：右侧 380px 非模态 Inspector 抽屉（宽屏并排共存，不遮挡左侧浏览） */}
        {selectedRoleId !== null ? (
          <aside
            data-shot="catalog-inspector"
            aria-label="岗位详情检查器"
            className="flex w-full shrink-0 flex-col overflow-hidden rounded-[18px] bg-[var(--cx-surface)] xl:sticky xl:top-[128px] xl:max-h-[calc(100vh-148px)] xl:w-[380px]"
            style={{
              border: '1px solid rgba(45,40,34,0.10)',
              boxShadow: '0 8px 28px rgba(45,40,34,0.08)',
            }}
          >
            {/* Inspector 顶部栏 */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--cx-hair)] px-4 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[15.5px] font-semibold text-ink-100">
                    {roleDetail?.title ?? '正在载入岗位…'}
                  </h2>
                  {roleDetail ? (
                    <span className={'badge shrink-0 ' + LEVEL_META[roleDetail.level].badgeClass}>
                      {LEVEL_META[roleDetail.level].label}
                    </span>
                  ) : null}
                </div>
                {roleDetail ? (
                  <p className="mt-0.5 text-[12px] text-ink-400 tabular-nums">
                    {roleDetail.industryName} · {roleDetail.scripts.length} 条分层话术
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {roleDetail ? (
                  <button
                    type="button"
                    onClick={() => favorites.toggleRoleFavorite(roleDetail.id)}
                    className={
                      'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors ' +
                      (favorites.isRoleFavorite(roleDetail.id)
                        ? 'border-ember-500/40 bg-[var(--cx-ember-bg)] text-ember-500'
                        : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ember-500')
                    }
                  >
                    <Icon name={favorites.isRoleFavorite(roleDetail.id) ? 'check' : 'star'} size={12} />
                    {favorites.isRoleFavorite(roleDetail.id) ? '已收藏' : '收藏'}
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label="关闭检查器"
                  onClick={() => setSelectedRoleId(null)}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)] hover:text-ink-100"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
            </div>

            {/* 顶部 3 分段切换 */}
            <div className="border-b border-[var(--cx-hair)] px-4 py-2.5">
              <div className="grid grid-cols-3 rounded-[10px] bg-[var(--cx-surface-2)] p-1">
                {(
                  [
                    ['scripts', `分层话术 (${roleDetail?.scripts.length ?? 10})`],
                    ['materials', '配套素材'],
                    ['pitfalls', '雷点与开练'],
                  ] as const
                ).map(([tabKey, label]) => {
                  const active = inspectorTab === tabKey;
                  return (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setInspectorTab(tabKey)}
                      className={
                        'cursor-pointer rounded-[7px] px-2 py-1 text-[12px] font-medium transition-all tabular-nums ' +
                        (active
                          ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                          : 'text-ink-400 hover:text-ink-100')
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Inspector 内容滚动区 */}
            <div className="flex-1 overflow-y-auto px-4 py-3.5">
              {/* 加载态 */}
              {detailLoading ? (
                <div
                  aria-busy="true"
                  className="flex flex-col gap-3 motion-safe:animate-pulse motion-reduce:animate-none"
                >
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="rounded-[12px] border border-[var(--cx-hair)] p-3"
                    >
                      <div className="h-3.5 w-20 rounded bg-[var(--cx-surface-2)]" />
                      <div className="mt-2 h-3.5 w-full rounded bg-[var(--cx-surface-2)]" />
                      <div className="mt-1.5 h-3.5 w-4/5 rounded bg-[var(--cx-surface-2)]" />
                    </div>
                  ))}
                </div>
              ) : null}

              {/* 详情加载失败内联恢复卡片 */}
              {!detailLoading && detailError !== null ? (
                <div
                  role="alert"
                  className="flex flex-col gap-3 rounded-[14px] bg-[var(--cx-err-bg)] p-4 text-[12.5px] text-[var(--cx-err-fg)]"
                >
                  <p className="font-semibold">岗位详情未能加载</p>
                  <p className="opacity-90">{detailError}</p>
                  <button
                    type="button"
                    className="btn btn-quiet self-start bg-[var(--cx-surface)] py-1 text-[12px]"
                    onClick={() => {
                      if (selectedRoleId) void loadRoleDetail(selectedRoleId, true);
                    }}
                  >
                    重试加载详情
                  </button>
                </div>
              ) : null}

              {/* 分段 ①：分层话术（10 条） */}
              {!detailLoading && !detailError && roleDetail && inspectorTab === 'scripts' ? (
                <div className="flex flex-col gap-4">
                  {TIER_ORDER.map((tier) => {
                    const items: CatalogScriptItem[] = roleDetail.scripts.filter((s) => s.tier === tier);
                    if (items.length === 0) return null;
                    const meta = TIER_META[tier];
                    return (
                      <div key={tier} className="flex flex-col gap-2">
                        <div className="flex items-center justify-between">
                          <span className={'badge ' + meta.badgeClass}>{meta.label}</span>
                          <span className="text-[11px] text-ink-400 tabular-nums">
                            {items.length} 条 · {meta.desc}
                          </span>
                        </div>
                        <div className="flex flex-col gap-2">
                          {items.map((script) => {
                            const open = Boolean(expandedScriptIds[script.id]);
                            const copied = Boolean(copiedKeys[`script:${script.id}`]);
                            const saved = favorites.isScriptFavorite(script.id);
                            return (
                              <div
                                key={script.id}
                                className="rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleToggleScriptExpand(script.id)}
                                  className="flex w-full cursor-pointer items-start justify-between gap-2 text-left"
                                >
                                  <div className="min-w-0 flex-1">
                                    <span className="text-[10.5px] font-medium text-ink-400">
                                      {script.direction === 'candidate_counter'
                                        ? '候选人反问'
                                        : '面试官追问'}
                                    </span>
                                    <p className="mt-0.5 text-[12.5px] font-medium leading-relaxed text-ink-100">
                                      {script.question}
                                    </p>
                                  </div>
                                  <Icon
                                    name={open ? 'chevron-down' : 'chevron-right'}
                                    size={14}
                                    className="mt-1 text-ink-400"
                                  />
                                </button>

                                {/* 内联折叠详情：追问逻辑 + 绿/红灯信号 + 离散 Rubric 标尺 */}
                                {open ? (
                                  <div className="mt-2.5 flex flex-col gap-2 border-t border-[var(--cx-hair)] pt-2.5 text-[11.5px] leading-relaxed">
                                    {script.followUpLogic ? (
                                      <div className="rounded-[9px] bg-[var(--cx-surface)] p-2.5 text-ink-200">
                                        <span className="font-semibold text-ink-100">追问逻辑：</span>
                                        {script.followUpLogic}
                                      </div>
                                    ) : null}

                                    {script.greenSignals.length > 0 ? (
                                      <div className="rounded-[9px] bg-[var(--cx-ok-bg)] p-2.5 text-[var(--cx-ok-fg)]">
                                        <p className="font-semibold">绿灯加分信号</p>
                                        <ul className="mt-1 flex flex-col gap-0.5">
                                          {script.greenSignals.map((g, i) => (
                                            <li key={i}>• {g}</li>
                                          ))}
                                        </ul>
                                      </div>
                                    ) : null}

                                    {script.redSignals.length > 0 ? (
                                      <div className="rounded-[9px] bg-[var(--cx-err-bg)] p-2.5 text-[var(--cx-err-fg)]">
                                        <p className="font-semibold">红灯扣分雷区</p>
                                        <ul className="mt-1 flex flex-col gap-0.5">
                                          {script.redSignals.map((r, i) => (
                                            <li key={i}>• {r}</li>
                                          ))}
                                        </ul>
                                      </div>
                                    ) : null}

                                    {(script.rubricRef.ownershipD ||
                                      script.rubricRef.evidenceE ||
                                      script.rubricRef.tradeoffL ||
                                      script.rubricHint) ? (
                                      <div className="rounded-[9px] border border-[var(--cx-hair)] bg-[var(--cx-surface)] p-2.5 text-ink-300">
                                        <p className="font-semibold text-ink-100">离散 Rubric 标尺</p>
                                        {script.rubricRef.ownershipD ? (
                                          <p className="mt-1">
                                            <strong className="font-mono text-ink-100">D 归属：</strong>
                                            {script.rubricRef.ownershipD}
                                          </p>
                                        ) : null}
                                        {script.rubricRef.evidenceE ? (
                                          <p className="mt-0.5">
                                            <strong className="font-mono text-ink-100">E 量化：</strong>
                                            {script.rubricRef.evidenceE}
                                          </p>
                                        ) : null}
                                        {script.rubricRef.tradeoffL ? (
                                          <p className="mt-0.5">
                                            <strong className="font-mono text-ink-100">L 取舍：</strong>
                                            {script.rubricRef.tradeoffL}
                                          </p>
                                        ) : null}
                                        {script.rubricHint ? <p className="mt-0.5">{script.rubricHint}</p> : null}
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}

                                {/* 原位确认按钮：复制 & 收藏 */}
                                <div className="mt-2.5 flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyText(`script:${script.id}`, script.question)}
                                    className={
                                      'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                                      (copied
                                        ? 'border-[var(--cx-ok-fg)]/30 bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                                        : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ink-100')
                                    }
                                  >
                                    <Icon name={copied ? 'check' : 'clipboard'} size={11} />
                                    {copied ? '✓ 已复制' : '复制'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      favorites.toggleScriptFavorite({
                                        id: script.id,
                                        roleId: roleDetail.id,
                                        roleTitle: roleDetail.title,
                                        tier: script.tier,
                                        question: script.question,
                                        note: script.followUpLogic || undefined,
                                      })
                                    }
                                    className={
                                      'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                                      (saved
                                        ? 'border-ember-500/35 bg-[var(--cx-ember-bg)] text-ember-500'
                                        : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ember-500')
                                    }
                                  >
                                    <Icon name={saved ? 'check' : 'star'} size={11} />
                                    {saved ? '✓ 已收藏' : '收藏'}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {/* 分段 ②：配套素材（原创 JD + 示例简历断点片段 + 5 维能力模型进度条） */}
              {!detailLoading && !detailError && roleDetail && inspectorTab === 'materials' ? (
                <div className="flex flex-col gap-4">
                  {/* 5 维能力模型进度条 */}
                  {roleDetail.competencyModel.length > 0 ? (
                    <div className="rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                      <h3 className="text-[12.5px] font-semibold text-ink-100">5 维能力模型权重</h3>
                      <div className="mt-2.5 flex flex-col gap-2">
                        {roleDetail.competencyModel.map((comp) => (
                          <div key={comp.domain} className="flex flex-col gap-1">
                            <div className="flex items-center justify-between text-[11.5px]">
                              <span className="text-ink-200">{comp.domain}</span>
                              <span className="font-mono font-semibold text-ink-100 tabular-nums">
                                {comp.weight}%
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--cx-surface-2)]">
                              <div
                                className="h-full rounded-full bg-ember-500"
                                style={{ width: `${Math.min(100, Math.max(4, comp.weight * 2.5))}%` }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 原创参考 JD */}
                  <div className="rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[12.5px] font-semibold text-ink-100">原创参考 JD</h3>
                      <button
                        type="button"
                        disabled={!roleDetail.sampleJd}
                        onClick={() => void handleCopyText(`jd:${roleDetail.id}`, roleDetail.sampleJd)}
                        className={
                          'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                          (copiedKeys[`jd:${roleDetail.id}`]
                            ? 'border-[var(--cx-ok-fg)]/30 bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                            : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ink-100')
                        }
                      >
                        <Icon name={copiedKeys[`jd:${roleDetail.id}`] ? 'check' : 'clipboard'} size={11} />
                        {copiedKeys[`jd:${roleDetail.id}`] ? '✓ 已复制' : '复制 JD'}
                      </button>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-200">
                      {roleDetail.sampleJd || '该岗位暂未提供示例 JD。'}
                    </p>
                  </div>

                  {/* 示例简历断点片段 */}
                  <div className="rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-[12.5px] font-semibold text-ink-100">示例简历断点片段</h3>
                      <button
                        type="button"
                        disabled={!roleDetail.sampleResumeSnippet}
                        onClick={() =>
                          void handleCopyText(`resume:${roleDetail.id}`, roleDetail.sampleResumeSnippet)
                        }
                        className={
                          'inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ' +
                          (copiedKeys[`resume:${roleDetail.id}`]
                            ? 'border-[var(--cx-ok-fg)]/30 bg-[var(--cx-ok-bg)] text-[var(--cx-ok-fg)]'
                            : 'border-[var(--cx-hair)] bg-[var(--cx-surface)] text-ink-300 hover:text-ink-100')
                        }
                      >
                        <Icon
                          name={copiedKeys[`resume:${roleDetail.id}`] ? 'check' : 'clipboard'}
                          size={11}
                        />
                        {copiedKeys[`resume:${roleDetail.id}`] ? '✓ 已复制' : '复制片段'}
                      </button>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-200">
                      {roleDetail.sampleResumeSnippet || '该岗位暂未提供示例简历片段。'}
                    </p>
                  </div>

                  {/* 快捷跳转联动 */}
                  <div className="flex flex-wrap gap-2">
                    {matchedTemplate ? (
                      <button
                        type="button"
                        disabled={props.templateBusy}
                        className="btn btn-primary flex-1 justify-center py-1.5 text-[12px]"
                        onClick={() => props.onApplyTemplate(matchedTemplate.id)}
                      >
                        <Icon name="rocket" size={13} />
                        {props.templateBusy ? '正在套用…' : '套用同款质询模板'}
                      </button>
                    ) : (
                      <a
                        href="#/tool/jd-radar"
                        className="btn btn-primary flex-1 justify-center py-1.5 text-[12px] no-underline"
                      >
                        <Icon name="target" size={13} />
                        去 JD 雷达载入排雷
                      </a>
                    )}
                    <a
                      href="#/tool/practice"
                      className="btn btn-quiet justify-center py-1.5 text-[12px] no-underline"
                    >
                      去口述演练
                    </a>
                  </div>
                </div>
              ) : null}

              {/* 分段 ③：雷点与开练 */}
              {!detailLoading && !detailError && roleDetail && inspectorTab === 'pitfalls' ? (
                <div className="flex flex-col gap-4">
                  <div className="rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3.5">
                    <h3 className="text-[12.5px] font-semibold text-ink-100">
                      本岗高频雷点（{roleDetail.pitfalls.length} 项）
                    </h3>
                    <ol className="mt-2.5 flex flex-col gap-2 text-[12px] leading-relaxed text-ink-200">
                      {roleDetail.pitfalls.map((pit, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 rounded-[9px] bg-[var(--cx-surface)] p-2.5"
                        >
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--cx-warn-bg)] font-mono text-[10.5px] font-semibold text-[var(--cx-warn-fg)]">
                            {idx + 1}
                          </span>
                          <span>{pit}</span>
                        </li>
                      ))}
                    </ol>
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      className={
                        'btn w-full justify-center py-2 text-[12.5px] ' +
                        (exportedRoleId === roleDetail.id ? 'btn-quiet' : 'btn-primary')
                      }
                      onClick={() => handleExportMarkdown(roleDetail)}
                    >
                      <Icon name={exportedRoleId === roleDetail.id ? 'check' : 'download'} size={14} />
                      {exportedRoleId === roleDetail.id
                        ? '✓ 已导出考前速查 Markdown'
                        : '导出本岗考前速查 Markdown'}
                    </button>

                    <a
                      href="#/tool/practice"
                      className="btn btn-quiet w-full justify-center py-2 text-[12.5px] no-underline"
                    >
                      <Icon name="play" size={14} />
                      进入口述演练室实战开练
                    </a>
                  </div>
                </div>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>

      {/* Apple Window-attached Sheet：自定义题库 JSON / Markdown 双向导入导出（严禁嵌套弹窗） */}
      {bankSheetOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[var(--cx-backdrop)] px-4 pt-6 pb-10 sm:pt-10"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setBankSheetOpen(false);
              setConfirmClearCustom(false);
            }
          }}
        >
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-bank-sheet-title"
            data-shot="custom-bank-sheet"
            className="flex w-full max-w-[740px] flex-col gap-4 rounded-[20px] bg-[var(--cx-surface)] p-5 sm:p-6"
            style={{
              border: '1px solid rgba(45,40,34,0.12)',
              boxShadow: 'var(--cx-shadow-sheet)',
            }}
          >
            {/* Sheet 顶部标题栏 */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--cx-hair)] pb-3.5">
              <div>
                <h2
                  id="custom-bank-sheet-title"
                  className="text-[16.5px] font-semibold tracking-tight text-ink-100"
                >
                  自定义题库 · JSON / Markdown 双向导入导出
                </h2>
                <p className="mt-1 text-[12.5px] text-ink-400">
                  支持粘贴或上传 `.md` / `.json` 文件，实时校验结构与告警；导入后自动持久化并无缝接入卡片网格与右侧检查器。
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭自定义题库面板"
                onClick={() => {
                  setBankSheetOpen(false);
                  setConfirmClearCustom(false);
                }}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-400 hover:bg-[var(--cx-surface-2)] hover:text-ink-100"
              >
                <Icon name="x" size={15} />
              </button>
            </div>

            {/* 模板下载 & 导出当前题库区 */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] px-3.5 py-2.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink-300">标准模板：</span>
                <button
                  type="button"
                  onClick={() => {
                    downloadTextFile(
                      'crossexam-bank-template.md',
                      CUSTOM_BANK_MD_TEMPLATE,
                      'text/markdown;charset=utf-8',
                    );
                    markBankExport('tpl-md');
                  }}
                  className="btn btn-quiet py-1 text-[11.5px]"
                >
                  <Icon name={bankExportConfirmed === 'tpl-md' ? 'check' : 'download'} size={12} />
                  {bankExportConfirmed === 'tpl-md' ? '✓ 已下载 .md 模板' : '下载 .md 模板'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadTextFile(
                      'crossexam-bank-template.json',
                      CUSTOM_BANK_JSON_TEMPLATE,
                      'application/json;charset=utf-8',
                    );
                    markBankExport('tpl-json');
                  }}
                  className="btn btn-quiet py-1 text-[11.5px]"
                >
                  <Icon name={bankExportConfirmed === 'tpl-json' ? 'check' : 'download'} size={12} />
                  {bankExportConfirmed === 'tpl-json' ? '✓ 已下载 .json 模板' : '下载 .json 模板'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink-300 tabular-nums">
                  已存 {customRoles.length} 岗：
                </span>
                <button
                  type="button"
                  disabled={customRoles.length === 0}
                  onClick={() => handleExportCustomBank('markdown')}
                  className="btn btn-quiet py-1 text-[11.5px]"
                >
                  {bankExportConfirmed === 'export-md' ? '✓ 已导出 .md' : '导出 .md'}
                </button>
                <button
                  type="button"
                  disabled={customRoles.length === 0}
                  onClick={() => handleExportCustomBank('json')}
                  className="btn btn-quiet py-1 text-[11.5px]"
                >
                  {bankExportConfirmed === 'export-json' ? '✓ 已导出 .json' : '导出 .json'}
                </button>
              </div>
            </div>

            {/* 格式分段 + 上传文件 + 填入样板 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="radiogroup"
                aria-label="导入格式"
                className="inline-flex items-center rounded-[10px] bg-[var(--cx-surface-2)] p-1"
              >
                {(
                  [
                    ['markdown', 'Markdown (.md)'],
                    ['json', 'JSON (.json)'],
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    role="radio"
                    aria-checked={bankFormat === fmt}
                    onClick={() => setBankFormat(fmt)}
                    className={
                      'cursor-pointer rounded-[7px] px-3 py-1 text-[12px] font-medium transition-all ' +
                      (bankFormat === fmt
                        ? 'bg-[var(--cx-surface)] text-ink-100 shadow-xs'
                        : 'text-ink-400 hover:text-ink-100')
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".md,.markdown,.json,.txt"
                  onChange={handleUploadBankFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="btn btn-quiet py-1 text-[12px]"
                >
                  <Icon name="file" size={13} />
                  上传 .md / .json 文件
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setBankDraft(
                      bankFormat === 'markdown'
                        ? CUSTOM_BANK_MD_TEMPLATE
                        : CUSTOM_BANK_JSON_TEMPLATE,
                    )
                  }
                  className="btn btn-quiet py-1 text-[12px]"
                >
                  <Icon name="sparkles" size={13} />
                  填入标准示例
                </button>
              </div>
            </div>

            {/* 文本编辑框 */}
            <textarea
              aria-label="自定义题库内容"
              className="field min-h-[210px] resize-y font-mono text-[12px] leading-relaxed"
              placeholder={
                bankFormat === 'markdown'
                  ? '## 后端开发工程师（Go）\n\n### 基础必问\n- 请拆解你简历中最核心的微服务项目…\n\n### 深挖追问\n- 缓存一致性方案对比过哪些备选架构？'
                  : '{\n  "version": "1.0",\n  "roles": [ ... ]\n}'
              }
              value={bankDraft}
              onChange={(e) => setBankDraft(e.target.value)}
            />

            {/* 实时解析结果与告警预览 */}
            {bankDraft.trim().length > 0 ? (
              <div className="flex flex-col gap-2 rounded-[13px] border border-[var(--cx-hair)] bg-[var(--cx-surface-subtle)] p-3 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={
                      'font-semibold tabular-nums ' +
                      (bankParsePreview.ok ? 'text-[var(--cx-ok-fg)]' : 'text-[var(--cx-err-fg)]')
                    }
                  >
                    {bankParsePreview.ok
                      ? `✓ 解析成功：识别 ${bankParsePreview.roles.length} 个岗位，共 ${bankParsePreview.scriptCount} 条话术`
                      : '解析未通过，请修正下方错误'}
                  </span>

                  <div className="inline-flex items-center gap-2 text-[11.5px] text-ink-300">
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="radio"
                        name="bankImportMode"
                        checked={bankImportMode === 'merge'}
                        onChange={() => setBankImportMode('merge')}
                      />
                      合并到现有题库
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1">
                      <input
                        type="radio"
                        name="bankImportMode"
                        checked={bankImportMode === 'replace'}
                        onChange={() => setBankImportMode('replace')}
                      />
                      覆盖现有题库
                    </label>
                  </div>
                </div>

                {bankParsePreview.errors.length > 0 ? (
                  <ul className="flex flex-col gap-1 rounded-[9px] bg-[var(--cx-err-bg)] p-2.5 text-[var(--cx-err-fg)]">
                    {bankParsePreview.errors.slice(0, 5).map((err, i) => (
                      <li key={i}>• {err}</li>
                    ))}
                  </ul>
                ) : null}

                {bankParsePreview.warnings.length > 0 ? (
                  <ul className="flex flex-col gap-1 rounded-[9px] bg-[var(--cx-warn-bg)] p-2.5 text-[var(--cx-warn-fg)]">
                    {bankParsePreview.warnings.slice(0, 5).map((w, i) => (
                      <li key={i}>• {w}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}

            {/* 底部成对确认与取消栏 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--cx-hair)] pt-3.5">
              <div>
                {customRoles.length > 0 ? (
                  confirmClearCustom ? (
                    <div className="flex items-center gap-2 text-[12px]">
                      <span className="font-medium text-[var(--cx-err-fg)]">
                        确认清空全部 {customRoles.length} 个自定义岗位？
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          persistCustomRoles([]);
                          setConfirmClearCustom(false);
                          if (industryScope === 'custom') setIndustryScope('all');
                          markBankNotice('✓ 已清空自定义题库');
                        }}
                        className="cursor-pointer rounded-full bg-rose-ink px-2.5 py-0.5 text-[11.5px] font-medium text-white"
                      >
                        确认清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearCustom(false)}
                        className="cursor-pointer text-ink-400 hover:text-ink-100"
                      >
                        算了
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCustom(true)}
                      className="cursor-pointer text-[12px] text-ink-400 hover:text-rose-ink"
                    >
                      清空已存自定义题库
                    </button>
                  )
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setBankSheetOpen(false);
                    setConfirmClearCustom(false);
                  }}
                  className="btn btn-quiet text-[12.5px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={!bankParsePreview.ok}
                  onClick={handleConfirmImportBank}
                  className="btn btn-primary text-[12.5px]"
                >
                  <Icon name="check" size={14} />
                  确认导入并保存
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
