/**
 * 20 大行业 × 160 岗位 × 1600 话术的按需分片加载器（纯 Node.js，零原生依赖）。
 *
 * 从 `packages/shared/src/catalog/shards/*.json` 读取分片，规范化并经
 * `@crossexam/shared` 的 `validateIndustryShard` 与 `summarizeRole` 校验和构建索引，
 * 使用进程内 Map 缓存，避免每次请求重复读盘与 JSON 解析。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INDUSTRY_METAS,
  isCareerLevel,
  summarizeRole,
  validateIndustryShard,
} from '@crossexam/shared';
import type {
  CareerLevel,
  IndustryMeta,
  IndustryShard,
  QuestionScriptItem,
  RoleCatalogEntry,
  RoleCatalogSummary,
} from '@crossexam/shared';

export interface CatalogIndex {
  industries: IndustryMeta[];
  roles: RoleCatalogSummary[];
  totalIndustries: number;
  totalRoles: number;
  totalScripts: number;
}

const SAFE_INDUSTRY_ID_RE = /^[a-z0-9-]+$/;

const SHARDS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../shared/src/catalog/shards',
);

const shardCache = new Map<string, IndustryShard>();
const roleCache = new Map<string, RoleCatalogEntry>();
let cachedIndex: CatalogIndex | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function nonEmptyStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function buildSummaryFromRaw(raw: Record<string, unknown>, roleName: string): string {
  const direct = nonEmptyString(raw['summary']);
  if (direct) return direct;

  const sampleJd = nonEmptyString(raw['sampleJd']);
  if (sampleJd) {
    const firstSentence = sampleJd.split(/[。！？\n]/)[0]?.trim();
    if (firstSentence && firstSentence.length > 0) {
      return firstSentence.length > 96 ? firstSentence.slice(0, 96) + '…' : firstSentence;
    }
  }

  const pitfalls = nonEmptyStringArray(raw['corePitfalls'] ?? raw['pitfalls']);
  if (pitfalls[0]) return pitfalls[0];

  return roleName + '岗位面试与简历核验题库';
}

function extractTagsFromRaw(
  raw: Record<string, unknown>,
  industryName: string,
  roleName: string,
): string[] {
  const direct = nonEmptyStringArray(raw['tags']);
  if (direct.length > 0) return direct;

  const competency = raw['competencyModel'];
  if (Array.isArray(competency)) {
    const domains = competency
      .map((item) => (isRecord(item) ? nonEmptyString(item['domain']) : null))
      .filter((item): item is string => item !== null);
    if (domains.length > 0) return domains;
  }

  return [industryName, roleName];
}

function extractLevelsFromRaw(raw: Record<string, unknown>): CareerLevel[] {
  const levelsRaw = raw['levels'];
  if (Array.isArray(levelsRaw)) {
    const valid = levelsRaw.filter(isCareerLevel);
    if (valid.length > 0) return valid;
  }
  const single = raw['level'];
  if (isCareerLevel(single)) return [single];
  return ['ic'];
}

function normalizeRawScript(rawScript: unknown): unknown {
  if (!isRecord(rawScript)) return rawScript;

  const followUpLogic = nonEmptyString(rawScript['followUpLogic']);
  const question = nonEmptyString(rawScript['question']) ?? '';
  const intent = nonEmptyString(rawScript['intent']) ?? followUpLogic ?? question;

  const followUpsDirect = nonEmptyStringArray(rawScript['followUps']);
  const followUps =
    followUpsDirect.length > 0
      ? followUpsDirect
      : followUpLogic
        ? [followUpLogic]
        : undefined;

  const watchSignals = isRecord(rawScript['watchSignals']) ? rawScript['watchSignals'] : null;
  const redFlagsDirect = nonEmptyStringArray(rawScript['redFlags']);
  const redFlags =
    redFlagsDirect.length > 0
      ? redFlagsDirect
      : watchSignals
        ? nonEmptyStringArray(watchSignals['red'])
        : [];

  let rubricHint = nonEmptyString(rawScript['rubricHint']) ?? undefined;
  if (!rubricHint && isRecord(rawScript['rubricRef'])) {
    const ref = rawScript['rubricRef'];
    const parts = [
      nonEmptyString(ref['ownershipD']),
      nonEmptyString(ref['evidenceE']),
      nonEmptyString(ref['tradeoffL']),
    ].filter((part): part is string => part !== null);
    if (parts.length > 0) rubricHint = parts.join('；');
  }

  const normalized: Record<string, unknown> = {
    ...rawScript,
    id: rawScript['id'],
    tier: rawScript['tier'],
    question: rawScript['question'],
    intent,
  };

  if (followUps && followUps.length > 0) normalized['followUps'] = followUps;
  if (redFlags.length > 0) normalized['redFlags'] = redFlags;
  if (rubricHint !== undefined) normalized['rubricHint'] = rubricHint;

  return normalized as unknown as QuestionScriptItem;
}

function normalizeRawRole(rawRole: unknown, industryName: string): unknown {
  if (!isRecord(rawRole)) return rawRole;

  const roleId = nonEmptyString(rawRole['roleId']) ?? nonEmptyString(rawRole['id']) ?? '';
  const roleName = nonEmptyString(rawRole['roleName']) ?? nonEmptyString(rawRole['title']) ?? '';
  const aliases = nonEmptyStringArray(rawRole['aliases'] ?? rawRole['searchTokens']);
  const corePitfalls = nonEmptyStringArray(rawRole['corePitfalls'] ?? rawRole['pitfalls']);
  const sampleResume =
    typeof rawRole['sampleResume'] === 'string'
      ? rawRole['sampleResume']
      : typeof rawRole['sampleResumeSnippet'] === 'string'
        ? rawRole['sampleResumeSnippet']
        : undefined;

  const scriptsRaw = Array.isArray(rawRole['scripts']) ? rawRole['scripts'] : [];

  const normalized: Record<string, unknown> = {
    ...rawRole,
    roleId,
    industryId: rawRole['industryId'],
    roleName,
    summary: buildSummaryFromRaw(rawRole, roleName),
    tags: extractTagsFromRaw(rawRole, industryName, roleName),
    levels: extractLevelsFromRaw(rawRole),
    corePitfalls,
    scripts: scriptsRaw.map(normalizeRawScript),
  };

  if (aliases.length > 0) normalized['aliases'] = aliases;
  if (sampleResume !== undefined) normalized['sampleResume'] = sampleResume;

  return normalized;
}

/**
 * 将磁盘上的原始分片 JSON 规范化为 `@crossexam/shared` 的 `IndustryShard` 契约形态，
 * 同时保留原始扩展字段（如 competencyModel / watchSignals / rubricRef）供前后端复用。
 */
export function normalizeRawShard(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const industryName = nonEmptyString(raw['industryName']) ?? '';
  const rolesRaw = Array.isArray(raw['roles']) ? raw['roles'] : raw['roles'];

  return {
    ...raw,
    industryId: raw['industryId'],
    industryName: raw['industryName'],
    roles: Array.isArray(rolesRaw)
      ? rolesRaw.map((role) => normalizeRawRole(role, industryName))
      : rolesRaw,
  };
}

function loadShardFromDisk(industryId: string): IndustryShard | null {
  if (!SAFE_INDUSTRY_ID_RE.test(industryId)) return null;

  const filePath = join(SHARDS_DIR, `${industryId}.json`);
  if (!existsSync(filePath)) return null;

  const rawText = readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(rawText);
  const normalized = normalizeRawShard(parsed);
  const validation = validateIndustryShard(normalized);
  if (!validation.ok) {
    throw new Error(
      `行业分片 ${industryId} 校验失败：${validation.errors.slice(0, 5).join('; ')}`,
    );
  }

  const shard = validation.value;
  shardCache.set(shard.industryId, shard);
  for (const role of shard.roles) {
    roleCache.set(role.roleId, role);
  }
  return shard;
}

/**
 * 按需加载单个行业的完整分片（8 岗位 × 80 话术），命中进程内缓存直接返回。
 * 行业不存在时返回 null。
 */
export function getIndustryShard(industryId: string): IndustryShard | null {
  const trimmed = industryId.trim();
  if (!trimmed) return null;

  const cached = shardCache.get(trimmed);
  if (cached) return cached;

  return loadShardFromDisk(trimmed);
}

/**
 * 返回 20 行业元数据与 160 岗位轻量索引，供导航栏与 ⌘K 检索使用。
 */
export function getCatalogIndex(): CatalogIndex {
  if (cachedIndex) return cachedIndex;

  const industries = [...INDUSTRY_METAS].sort((a, b) => a.sortWeight - b.sortWeight);
  const roles: RoleCatalogSummary[] = [];
  let totalScripts = 0;

  // 若目录内有未出现在 INDUSTRY_METAS 的分片也会按文件名兜底扫描
  const knownIds = new Set(industries.map((meta) => meta.industryId));
  const diskIds = existsSync(SHARDS_DIR)
    ? readdirSync(SHARDS_DIR)
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.slice(0, -5))
        .sort()
    : [];

  const orderedIds = [
    ...industries.map((meta) => meta.industryId),
    ...diskIds.filter((id) => !knownIds.has(id)),
  ];

  for (const industryId of orderedIds) {
    const shard = getIndustryShard(industryId);
    if (!shard) continue;
    for (const role of shard.roles) {
      const summary = summarizeRole(role);
      roles.push(summary);
      totalScripts += summary.scriptCount;
    }
  }

  cachedIndex = {
    industries,
    roles,
    totalIndustries: industries.length,
    totalRoles: roles.length,
    totalScripts,
  };
  return cachedIndex;
}

/**
 * 按岗位 ID 返回单个岗位完整详情；不存在返回 null。
 */
export function getRoleById(roleId: string): RoleCatalogEntry | null {
  const trimmed = roleId.trim();
  if (!trimmed) return null;

  const cached = roleCache.get(trimmed);
  if (cached) return cached;

  // 尚未全量索引时触发一次索引加载以填充 roleCache
  getCatalogIndex();
  return roleCache.get(trimmed) ?? null;
}

/** 获取所有已校验的行业分片列表（按 INDUSTRY_METAS 权重排序） */
export function listAllIndustryShards(): IndustryShard[] {
  const index = getCatalogIndex();
  const shards: IndustryShard[] = [];
  for (const meta of index.industries) {
    const shard = getIndustryShard(meta.industryId);
    if (shard) shards.push(shard);
  }
  return shards;
}

/** 清空进程内分片缓存（仅供测试使用） */
export function clearCatalogCache(): void {
  shardCache.clear();
  roleCache.clear();
  cachedIndex = null;
}
