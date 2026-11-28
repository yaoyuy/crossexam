/**
 * CrossExam 全国赛 v2 岗位题库客户端与收藏持久化 Hook。
 *
 * 严格约束：严禁静态 import 20 个行业 JSON 分片，所有岗位与话术数据一律通过
 * `/api/catalog/*` 动态按需拉取并做内存级缓存与并发请求去重。
 */

import { useCallback, useEffect, useState } from 'react';
import { INDUSTRY_METAS, INDUSTRY_META_MAP } from '@crossexam/shared/catalog/industries.ts';
import type { CareerLevel, ScriptTier } from '@crossexam/shared/catalog/schema.ts';

export type { CareerLevel, ScriptTier };

export interface CatalogIndustryMeta {
  industryId: string;
  industryName: string;
  shortName: string;
  pitfallSummary: string;
  sortWeight: number;
  roleCount: number;
}

export interface CatalogCompetencyItem {
  domain: string;
  weight: number;
}

export interface CatalogScriptRubricRef {
  ownershipD?: string;
  evidenceE?: string;
  tradeoffL?: string;
}

export interface CatalogScriptItem {
  id: string;
  tier: ScriptTier;
  direction: 'interviewer_probe' | 'candidate_counter';
  question: string;
  followUpLogic: string;
  greenSignals: string[];
  redSignals: string[];
  rubricRef: CatalogScriptRubricRef;
  rubricHint?: string;
}

export interface CatalogRoleCard {
  id: string;
  industryId: string;
  industryName: string;
  title: string;
  level: CareerLevel;
  levels: CareerLevel[];
  summary: string;
  pitfalls: string[];
  tags: string[];
  scriptCount: number;
  tierCount: number;
  searchText: string;
}

export interface CatalogRoleDetail extends CatalogRoleCard {
  competencyModel: CatalogCompetencyItem[];
  sampleJd: string;
  sampleResumeSnippet: string;
  scripts: CatalogScriptItem[];
}

export interface CatalogIndexData {
  industries: CatalogIndustryMeta[];
  roles: CatalogRoleCard[];
  totalRoles: number;
  totalScripts: number;
}

export interface CatalogIndustryShardData {
  industryId: string;
  industryName: string;
  roles: CatalogRoleDetail[];
}

export interface SavedCounterNote {
  id: string;
  roleId: string;
  roleTitle: string;
  tier: string;
  question: string;
  note?: string;
  tag?: string;
  savedAt: string;
}

export interface FavoritesSnapshot {
  roleIds: string[];
  scripts: SavedCounterNote[];
}

const FAVORITES_STORAGE_KEY = 'crossexam.favorites.v2';

// ---------- 内存缓存与并发去重 ----------

let indexCache: CatalogIndexData | null = null;
let indexInflight: Promise<CatalogIndexData> | null = null;

const industryCache = new Map<string, CatalogIndustryShardData>();
const industryInflight = new Map<string, Promise<CatalogIndustryShardData>>();

const roleCache = new Map<string, CatalogRoleDetail>();
const roleInflight = new Map<string, Promise<CatalogRoleDetail>>();

export function clearCatalogCache(): void {
  indexCache = null;
  indexInflight = null;
  industryCache.clear();
  industryInflight.clear();
  roleCache.clear();
  roleInflight.clear();
}

// ---------- 运行时字段归一化（兼容 shard JSON 与 schema 两种字段风格） ----------

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asStringList(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function normalizeLevel(val: unknown): CareerLevel {
  if (val === 'campus' || val === 'ic' || val === 'senior') return val;
  if (val === 'junior' || val === '初级' || val === '校招') return 'campus';
  if (val === 'mid' || val === 'middle' || val === '中级') return 'ic';
  if (val === 'lead' || val === 'staff' || val === '高级' || val === '资深') return 'senior';
  return 'ic';
}

function normalizeLevels(raw: Record<string, unknown>): { primary: CareerLevel; all: CareerLevel[] } {
  const arr = Array.isArray(raw['levels'])
    ? raw['levels'].map(normalizeLevel)
    : raw['level'] !== undefined
      ? [normalizeLevel(raw['level'])]
      : (['ic'] as CareerLevel[]);
  const unique = Array.from(new Set(arr));
  const primary = unique[0] ?? 'ic';
  return { primary, all: unique.length > 0 ? unique : ['ic'] };
}

function normalizeTier(val: unknown): ScriptTier {
  if (val === 'basic' || val === 'deep' || val === 'pressure') return val;
  return 'basic';
}

function normalizeScript(raw: unknown, idx: number, roleId: string): CatalogScriptItem {
  const obj = isRecord(raw) ? raw : {};
  const id = asString(obj['id'], `${roleId}-s-${idx + 1}`);
  const tier = normalizeTier(obj['tier']);
  const direction = obj['direction'] === 'candidate_counter' ? 'candidate_counter' : 'interviewer_probe';
  const question = asString(obj['question']);
  const followUpLogic =
    asString(obj['followUpLogic']) ||
    asString(obj['intent']) ||
    asStringList(obj['followUps']).join('；');

  const watchSignals = isRecord(obj['watchSignals']) ? obj['watchSignals'] : null;
  const greenSignals = watchSignals ? asStringList(watchSignals['green']) : [];
  const redSignals = watchSignals
    ? asStringList(watchSignals['red'])
    : asStringList(obj['redFlags']);

  const rawRubric = isRecord(obj['rubricRef']) ? obj['rubricRef'] : null;
  const rubricRef: CatalogScriptRubricRef = rawRubric
    ? {
        ownershipD: asString(rawRubric['ownershipD']) || undefined,
        evidenceE: asString(rawRubric['evidenceE']) || undefined,
        tradeoffL: asString(rawRubric['tradeoffL']) || undefined,
      }
    : {};
  const rubricHint = asString(obj['rubricHint']) || undefined;

  return {
    id,
    tier,
    direction,
    question,
    followUpLogic,
    greenSignals,
    redSignals,
    rubricRef,
    rubricHint,
  };
}

function normalizeRoleCard(raw: unknown, fallbackIndustryId = '', fallbackIndustryName = ''): CatalogRoleCard {
  const obj = isRecord(raw) ? raw : {};
  const id = asString(obj['id']) || asString(obj['roleId']);
  const industryId = asString(obj['industryId'], fallbackIndustryId);
  const meta = INDUSTRY_META_MAP[industryId];
  const industryName =
    asString(obj['industryName']) || fallbackIndustryName || meta?.industryName || industryId;
  const title = asString(obj['title']) || asString(obj['roleName']) || id;
  const { primary, all } = normalizeLevels(obj);

  const pitfalls = asStringList(obj['pitfalls']).length > 0
    ? asStringList(obj['pitfalls'])
    : asStringList(obj['corePitfalls']);
  const tags = asStringList(obj['tags']);
  const aliases = asStringList(obj['aliases']);
  const summary = asString(obj['summary']) || pitfalls[0] || `${industryName}核心岗位`;

  const rawScripts = Array.isArray(obj['scripts']) ? obj['scripts'] : null;
  const scriptCount =
    typeof obj['scriptCount'] === 'number' && Number.isFinite(obj['scriptCount'])
      ? obj['scriptCount']
      : rawScripts
        ? rawScripts.length
        : 10;

  const tierCount =
    typeof obj['tierCount'] === 'number' && Number.isFinite(obj['tierCount'])
      ? obj['tierCount']
      : 3;

  const explicitSearch = asString(obj['searchText']);
  const searchText =
    explicitSearch.length > 0
      ? explicitSearch.toLowerCase()
      : [id, industryId, industryName, title, ...aliases, ...tags, ...pitfalls, summary]
          .join(' ')
          .toLowerCase();

  return {
    id,
    industryId,
    industryName,
    title,
    level: primary,
    levels: all,
    summary,
    pitfalls,
    tags,
    scriptCount,
    tierCount,
    searchText,
  };
}

function normalizeRoleDetail(raw: unknown, fallbackIndustryId = '', fallbackIndustryName = ''): CatalogRoleDetail {
  const obj = isRecord(raw) ? raw : {};
  const base = normalizeRoleCard(obj, fallbackIndustryId, fallbackIndustryName);

  const rawComp = Array.isArray(obj['competencyModel']) ? obj['competencyModel'] : [];
  const competencyModel: CatalogCompetencyItem[] = rawComp
    .filter(isRecord)
    .map((item) => ({
      domain: asString(item['domain']) || asString(item['name']) || '核心能力',
      weight: typeof item['weight'] === 'number' && Number.isFinite(item['weight']) ? item['weight'] : 20,
    }));

  const sampleJd = asString(obj['sampleJd']);
  const sampleResumeSnippet = asString(obj['sampleResumeSnippet']) || asString(obj['sampleResume']);

  const rawScripts = Array.isArray(obj['scripts']) ? obj['scripts'] : [];
  const scripts = rawScripts.map((s, idx) => normalizeScript(s, idx, base.id));
  const tiers = new Set(scripts.map((s) => s.tier));

  return {
    ...base,
    scriptCount: scripts.length > 0 ? scripts.length : base.scriptCount,
    tierCount: tiers.size > 0 ? tiers.size : base.tierCount,
    competencyModel,
    sampleJd,
    sampleResumeSnippet,
    scripts,
  };
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error.trim().length > 0) detail = body.error;
      else if (typeof body.message === 'string' && body.message.trim().length > 0) detail = body.message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(`加载失败（${detail}）`);
  }
  return res.json();
}

/**
 * 拉取 20 行业 × 160 岗位轻量主索引（带内存缓存与并发去重）。
 */
export async function fetchCatalogIndex(forceRefresh = false): Promise<CatalogIndexData> {
  if (!forceRefresh && indexCache !== null) return indexCache;
  if (!forceRefresh && indexInflight !== null) return indexInflight;

  const task = (async (): Promise<CatalogIndexData> => {
    const raw = await fetchJson('/api/catalog/index');
    const obj = isRecord(raw) ? raw : {};

    const rawRoles = Array.isArray(obj['roles'])
      ? obj['roles']
      : Array.isArray(obj['items'])
        ? obj['items']
        : [];
    const roles = rawRoles
      .map((r) => normalizeRoleCard(r))
      .filter((r) => r.id.length > 0);

    const roleCountByIndustry = new Map<string, number>();
    for (const r of roles) {
      roleCountByIndustry.set(r.industryId, (roleCountByIndustry.get(r.industryId) ?? 0) + 1);
    }

    const rawIndustries = Array.isArray(obj['industries']) ? obj['industries'] : [];
    const industries: CatalogIndustryMeta[] =
      rawIndustries.length > 0
        ? rawIndustries
            .filter(isRecord)
            .map((item, idx) => {
              const industryId = asString(item['industryId']) || asString(item['id']);
              const meta = INDUSTRY_META_MAP[industryId];
              return {
                industryId,
                industryName: asString(item['industryName']) || asString(item['name']) || meta?.industryName || industryId,
                shortName: asString(item['shortName']) || meta?.shortName || asString(item['industryName']) || industryId,
                pitfallSummary: asString(item['pitfallSummary']) || meta?.pitfallSummary || '',
                sortWeight:
                  typeof item['sortWeight'] === 'number'
                    ? item['sortWeight']
                    : meta?.sortWeight ?? (idx + 1) * 10,
                roleCount:
                  typeof item['roleCount'] === 'number'
                    ? item['roleCount']
                    : roleCountByIndustry.get(industryId) ?? 0,
              };
            })
            .filter((m) => m.industryId.length > 0)
            .sort((a, b) => a.sortWeight - b.sortWeight)
        : INDUSTRY_METAS.map((m) => ({
            ...m,
            roleCount: roleCountByIndustry.get(m.industryId) ?? 0,
          }));

    const totalRoles =
      typeof obj['totalRoles'] === 'number' && Number.isFinite(obj['totalRoles'])
        ? obj['totalRoles']
        : roles.length;
    const totalScripts =
      typeof obj['totalScripts'] === 'number' && Number.isFinite(obj['totalScripts'])
        ? obj['totalScripts']
        : roles.reduce((sum, r) => sum + r.scriptCount, 0);

    const result: CatalogIndexData = {
      industries,
      roles,
      totalRoles,
      totalScripts,
    };
    indexCache = result;
    return result;
  })();

  indexInflight = task;
  try {
    return await task;
  } finally {
    if (indexInflight === task) indexInflight = null;
  }
}

/**
 * 按行业 ID 拉取单个行业分片（8 个完整岗位），并顺带回填单个岗位缓存。
 */
export async function fetchIndustryShard(
  industryId: string,
  forceRefresh = false,
): Promise<CatalogIndustryShardData> {
  const key = industryId.trim();
  if (!forceRefresh) {
    const cached = industryCache.get(key);
    if (cached !== undefined) return cached;
    const inflight = industryInflight.get(key);
    if (inflight !== undefined) return inflight;
  }

  const task = (async (): Promise<CatalogIndustryShardData> => {
    const raw = await fetchJson(`/api/catalog/industries/${encodeURIComponent(key)}`);
    const obj = isRecord(raw) ? raw : {};
    const meta = INDUSTRY_META_MAP[key];
    const industryName = asString(obj['industryName']) || meta?.industryName || key;
    const rawRoles = Array.isArray(obj['roles']) ? obj['roles'] : [];
    const roles = rawRoles
      .map((r) => normalizeRoleDetail(r, key, industryName))
      .filter((r) => r.id.length > 0);

    for (const role of roles) {
      roleCache.set(role.id, role);
    }

    const shard: CatalogIndustryShardData = {
      industryId: asString(obj['industryId'], key),
      industryName,
      roles,
    };
    industryCache.set(key, shard);
    return shard;
  })();

  industryInflight.set(key, task);
  try {
    return await task;
  } finally {
    if (industryInflight.get(key) === task) industryInflight.delete(key);
  }
}

/**
 * 按岗位 ID 拉取完整岗位详情（含 10 条分层话术、JD、简历片段、能力模型）。
 */
export async function fetchRoleDetail(
  roleId: string,
  forceRefresh = false,
): Promise<CatalogRoleDetail> {
  const key = roleId.trim();
  if (!forceRefresh) {
    const cached = roleCache.get(key);
    if (cached !== undefined) return cached;
    const inflight = roleInflight.get(key);
    if (inflight !== undefined) return inflight;
  }

  const task = (async (): Promise<CatalogRoleDetail> => {
    const raw = await fetchJson(`/api/catalog/roles/${encodeURIComponent(key)}`);
    const obj = isRecord(raw) ? raw : {};
    const payload = isRecord(obj['role']) ? obj['role'] : obj;
    const detail = normalizeRoleDetail(payload);
    if (detail.id.length === 0) {
      throw new Error('未找到对应的岗位详情');
    }
    roleCache.set(detail.id, detail);
    return detail;
  })();

  roleInflight.set(key, task);
  try {
    return await task;
  } finally {
    if (roleInflight.get(key) === task) roleInflight.delete(key);
  }
}

// ---------- 收藏夹状态与跨组件同步 ----------

const EMPTY_FAVORITES: FavoritesSnapshot = {
  roleIds: [],
  scripts: [],
};

function readLocalFavorites(): FavoritesSnapshot {
  if (typeof window === 'undefined') return EMPTY_FAVORITES;
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return EMPTY_FAVORITES;
    const parsed = JSON.parse(raw) as unknown;
    return normalizeFavoritesPayload(parsed);
  } catch {
    return EMPTY_FAVORITES;
  }
}

function writeLocalFavorites(snapshot: FavoritesSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // 忽略配额或隐私模式异常
  }
}

function normalizeFavoriteScript(raw: unknown): SavedCounterNote | null {
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return {
      id: raw.trim(),
      roleId: 'catalog',
      roleTitle: '岗位话术',
      tier: 'basic',
      question: raw.trim(),
      savedAt: new Date().toISOString(),
    };
  }
  if (!isRecord(raw)) return null;
  const id = asString(raw['id']).trim();
  const question = asString(raw['question']).trim();
  if (!id || !question) return null;
  return {
    id,
    roleId: asString(raw['roleId'], 'catalog').trim() || 'catalog',
    roleTitle: asString(raw['roleTitle']) || asString(raw['source']) || '岗位话术',
    tier: asString(raw['tier'], 'basic').trim() || 'basic',
    question,
    note: asString(raw['note']) || undefined,
    tag: asString(raw['tag']) || asString(raw['label']) || undefined,
    savedAt: asString(raw['savedAt'], new Date().toISOString()),
  };
}

function normalizeFavoritesPayload(raw: unknown): FavoritesSnapshot {
  if (!isRecord(raw)) return EMPTY_FAVORITES;
  const roleIds = Array.from(
    new Set(asStringList(raw['roleIds']).concat(asStringList(raw['roles']))),
  );
  const rawScripts = Array.isArray(raw['scripts']) ? raw['scripts'] : [];
  const rawCustom = Array.isArray(raw['customScripts']) ? raw['customScripts'] : [];
  const seen = new Set<string>();
  const scripts: SavedCounterNote[] = [];
  for (const item of [...rawScripts, ...rawCustom]) {
    const norm = normalizeFavoriteScript(item);
    if (norm && !seen.has(norm.id)) {
      seen.add(norm.id);
      scripts.push(norm);
    }
  }
  return { roleIds, scripts };
}

let sharedFavorites: FavoritesSnapshot = readLocalFavorites();
let remoteHydrated = false;
const favoriteListeners = new Set<(next: FavoritesSnapshot) => void>();

function broadcastFavorites(next: FavoritesSnapshot): void {
  sharedFavorites = next;
  writeLocalFavorites(next);
  for (const listener of favoriteListeners) {
    listener(next);
  }
}

async function syncFavoritesToServer(next: FavoritesSnapshot): Promise<void> {
  try {
    await fetch('/api/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roleIds: next.roleIds,
        scripts: next.scripts,
      }),
    });
  } catch {
    // 静默降级：localStorage 已完成持久化
  }
}

export interface UseFavoritesReturn {
  roleIds: string[];
  scriptIds: string[];
  savedScripts: SavedCounterNote[];
  loading: boolean;
  isRoleFavorite: (roleId: string) => boolean;
  isScriptFavorite: (scriptId: string) => boolean;
  toggleRoleFavorite: (roleId: string) => void;
  toggleScriptFavorite: (
    script:
      | string
      | {
          id: string;
          roleId: string;
          roleTitle: string;
          tier: string;
          question: string;
          note?: string;
          tag?: string;
        },
  ) => void;
  totalRoleFavorites: number;
  totalScriptFavorites: number;
}

/**
 * 收藏持久化 Hook：
 * - 启动时优先 GET /api/favorites（失败自动降级 localStorage）
 * - 收藏/取消收藏时同步更新状态、写入 localStorage 并静默 PUT /api/favorites
 */
export function useFavorites(): UseFavoritesReturn {
  const [snapshot, setSnapshot] = useState<FavoritesSnapshot>(() => sharedFavorites);
  const [loading, setLoading] = useState<boolean>(() => !remoteHydrated);

  useEffect(() => {
    const listener = (next: FavoritesSnapshot) => setSnapshot(next);
    favoriteListeners.add(listener);

    const onStorage = (e: StorageEvent) => {
      if (e.key === FAVORITES_STORAGE_KEY) {
        const latest = readLocalFavorites();
        sharedFavorites = latest;
        setSnapshot(latest);
      }
    };
    window.addEventListener('storage', onStorage);

    let cancelled = false;
    if (!remoteHydrated) {
      remoteHydrated = true;
      fetch('/api/favorites', { headers: { Accept: 'application/json' } })
        .then(async (res) => {
          if (!res.ok) return null;
          return res.json() as Promise<unknown>;
        })
        .then((data) => {
          if (cancelled || data === null) return;
          const remote = normalizeFavoritesPayload(data);
          const mergedScriptMap = new Map<string, SavedCounterNote>();
          for (const s of [...remote.scripts, ...sharedFavorites.scripts]) {
            if (!mergedScriptMap.has(s.id)) mergedScriptMap.set(s.id, s);
          }
          const merged: FavoritesSnapshot = {
            roleIds: Array.from(new Set([...remote.roleIds, ...sharedFavorites.roleIds])),
            scripts: Array.from(mergedScriptMap.values()),
          };
          broadcastFavorites(merged);
        })
        .catch(() => {
          // 静默降级至 localStorage
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      setLoading(false);
    }

    return () => {
      cancelled = true;
      favoriteListeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleRoleFavorite = useCallback((roleId: string) => {
    const exists = sharedFavorites.roleIds.includes(roleId);
    const nextRoleIds = exists
      ? sharedFavorites.roleIds.filter((id) => id !== roleId)
      : [roleId, ...sharedFavorites.roleIds];
    const next: FavoritesSnapshot = { ...sharedFavorites, roleIds: nextRoleIds };
    broadcastFavorites(next);
    void syncFavoritesToServer(next);
  }, []);

  const toggleScriptFavorite = useCallback(
    (
      script:
        | string
        | {
            id: string;
            roleId: string;
            roleTitle: string;
            tier: string;
            question: string;
            note?: string;
            tag?: string;
          },
    ) => {
      const targetId = typeof script === 'string' ? script : script.id;
      const exists = sharedFavorites.scripts.some((item) => item.id === targetId);
      const nextScripts: SavedCounterNote[] = exists
        ? sharedFavorites.scripts.filter((item) => item.id !== targetId)
        : [
            typeof script === 'string'
              ? {
                  id: script,
                  roleId: 'catalog',
                  roleTitle: '岗位话术',
                  tier: 'basic',
                  question: script,
                  savedAt: new Date().toISOString(),
                }
              : {
                  ...script,
                  savedAt: new Date().toISOString(),
                },
            ...sharedFavorites.scripts,
          ];
      const next: FavoritesSnapshot = { ...sharedFavorites, scripts: nextScripts };
      broadcastFavorites(next);
      void syncFavoritesToServer(next);
    },
    [],
  );

  const isRoleFavorite = useCallback(
    (roleId: string) => snapshot.roleIds.includes(roleId),
    [snapshot.roleIds],
  );

  const isScriptFavorite = useCallback(
    (scriptId: string) => snapshot.scripts.some((item) => item.id === scriptId),
    [snapshot.scripts],
  );

  return {
    roleIds: snapshot.roleIds,
    scriptIds: snapshot.scripts.map((s) => s.id),
    savedScripts: snapshot.scripts,
    loading,
    isRoleFavorite,
    isScriptFavorite,
    toggleRoleFavorite,
    toggleScriptFavorite,
    totalRoleFavorites: snapshot.roleIds.length,
    totalScriptFavorites: snapshot.scripts.length,
  };
}
