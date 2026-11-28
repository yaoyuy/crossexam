/**
 * 行业与岗位题库共享数据底座契约（纯 TypeScript，零原生依赖）。
 *
 * 为 20 大行业分片、⌘K 轻量主索引、职级校准标尺与离散 Rubric 评估提供统一类型与运行时校验。
 */

export const CAREER_LEVELS = ['campus', 'ic', 'senior'] as const;
export type CareerLevel = (typeof CAREER_LEVELS)[number];

export const SCRIPT_TIERS = ['basic', 'deep', 'pressure'] as const;
export type ScriptTier = (typeof SCRIPT_TIERS)[number];

export const RUBRIC_STATUSES = ['strong', 'partial', 'weak', 'unknown'] as const;
export type RubricStatus = (typeof RUBRIC_STATUSES)[number] | null;

export interface QuestionScriptItem {
  /** 题项唯一 ID，建议形如 roleId-tier-01 */
  id: string;
  /** 追问层级：基础核实 / 深度深挖 / 压力追问 */
  tier: ScriptTier;
  /** 面试官提问原文 */
  question: string;
  /** 本题核心考察意图 */
  intent: string;
  /** 可选多轮追问链 */
  followUps?: readonly string[];
  /** 常见踩坑或减分信号 */
  redFlags?: readonly string[];
  /** 高分回答要点提示 */
  rubricHint?: string;
  /** 适用职级（缺省表示三档通用） */
  targetLevels?: readonly CareerLevel[];
}

export interface RoleCatalogEntry {
  /** 岗位唯一标识，如 tech-backend-go */
  roleId: string;
  /** 所属行业 ID，必须与 IndustryShard.industryId 一致 */
  industryId: string;
  /** 岗位标准名称 */
  roleName: string;
  /** 常见别名或缩写，用于 ⌘K 模糊检索 */
  aliases?: readonly string[];
  /** 一句话岗位定位摘要 */
  summary: string;
  /** 能力与场景标签 */
  tags: readonly string[];
  /** 支持的职级档位 */
  levels: readonly CareerLevel[];
  /** 该岗位简历与面试高频雷点 */
  corePitfalls: readonly string[];
  /** 可选示例 JD */
  sampleJd?: string;
  /** 可选示例简历 */
  sampleResume?: string;
  /** 分层面试题库脚本 */
  scripts: readonly QuestionScriptItem[];
}

export interface IndustryShard {
  industryId: string;
  industryName: string;
  roles: RoleCatalogEntry[];
}

export interface IndustryMeta {
  /** 行业唯一标识 */
  industryId: string;
  /** 行业中文全称 */
  industryName: string;
  /** 导航与筛选栏简称 */
  shortName: string;
  /** 该行业面试与简历核心雷点摘要 */
  pitfallSummary: string;
  /** 排序权重（数值越小越靠前） */
  sortWeight: number;
}

export interface RoleCatalogSummary {
  roleId: string;
  industryId: string;
  roleName: string;
  aliases: string[];
  summary: string;
  tags: string[];
  levels: CareerLevel[];
  scriptCount: number;
  pitfallCount: number;
  /** 预拼接的小写检索串，供 ⌘K 即时匹配 */
  searchText: string;
}

export type ShardValidationResult =
  | { ok: true; value: IndustryShard }
  | { ok: false; errors: string[] };

export function isCareerLevel(value: unknown): value is CareerLevel {
  return typeof value === 'string' && (CAREER_LEVELS as readonly string[]).includes(value);
}

export function isScriptTier(value: unknown): value is ScriptTier {
  return typeof value === 'string' && (SCRIPT_TIERS as readonly string[]).includes(value);
}

export function isRubricStatus(value: unknown): value is RubricStatus {
  if (value === null) return true;
  return typeof value === 'string' && (RUBRIC_STATUSES as readonly string[]).includes(value);
}

/** 将完整岗位条目录入压平为轻量主索引摘要，供列表渲染与 ⌘K 快速检索 */
export function summarizeRole(role: RoleCatalogEntry): RoleCatalogSummary {
  const aliases = role.aliases ? [...role.aliases] : [];
  const tags = [...role.tags];
  const levels = [...role.levels];
  const searchTokens = [
    role.roleId,
    role.industryId,
    role.roleName,
    ...aliases,
    ...tags,
    role.summary,
  ];
  return {
    roleId: role.roleId,
    industryId: role.industryId,
    roleName: role.roleName,
    aliases,
    summary: role.summary,
    tags,
    levels,
    scriptCount: role.scripts.length,
    pitfallCount: role.corePitfalls.length,
    searchText: searchTokens.join(' ').toLowerCase(),
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => isNonEmptyString(item));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 运行时校验行业分片完整性，返回结构化错误列表而非抛异常 */
export function validateIndustryShard(shard: unknown): ShardValidationResult {
  const errors: string[] = [];

  if (!isRecord(shard)) {
    return { ok: false, errors: ['shard must be a plain object'] };
  }

  const industryId = shard['industryId'];
  const industryName = shard['industryName'];
  const roles = shard['roles'];

  if (!isNonEmptyString(industryId)) {
    errors.push('industryId must be a non-empty string');
  }
  if (!isNonEmptyString(industryName)) {
    errors.push('industryName must be a non-empty string');
  }
  if (!Array.isArray(roles) || roles.length === 0) {
    errors.push('roles must be a non-empty array');
    return { ok: false, errors };
  }

  const seenRoleIds = new Set<string>();

  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const prefix = `roles[${i}]`;
    if (!isRecord(role)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }

    const roleId = role['roleId'];
    if (!isNonEmptyString(roleId)) {
      errors.push(`${prefix}.roleId must be a non-empty string`);
    } else if (seenRoleIds.has(roleId)) {
      errors.push(`${prefix}.roleId "${roleId}" is duplicated`);
    } else {
      seenRoleIds.add(roleId);
    }

    if (!isNonEmptyString(role['industryId'])) {
      errors.push(`${prefix}.industryId must be a non-empty string`);
    } else if (isNonEmptyString(industryId) && role['industryId'] !== industryId) {
      errors.push(`${prefix}.industryId "${role['industryId']}" does not match shard "${industryId}"`);
    }

    if (!isNonEmptyString(role['roleName'])) {
      errors.push(`${prefix}.roleName must be a non-empty string`);
    }
    if (!isNonEmptyString(role['summary'])) {
      errors.push(`${prefix}.summary must be a non-empty string`);
    }
    if (role['aliases'] !== undefined && !isStringArray(role['aliases'])) {
      errors.push(`${prefix}.aliases must be an array of non-empty strings`);
    }
    if (!isStringArray(role['tags']) || role['tags'].length === 0) {
      errors.push(`${prefix}.tags must be a non-empty array of strings`);
    }
    if (!Array.isArray(role['levels']) || role['levels'].length === 0 || !role['levels'].every(isCareerLevel)) {
      errors.push(`${prefix}.levels must be a non-empty array of valid CareerLevel values`);
    }
    if (!isStringArray(role['corePitfalls']) || role['corePitfalls'].length === 0) {
      errors.push(`${prefix}.corePitfalls must be a non-empty array of strings`);
    }
    if (role['sampleJd'] !== undefined && typeof role['sampleJd'] !== 'string') {
      errors.push(`${prefix}.sampleJd must be a string when provided`);
    }
    if (role['sampleResume'] !== undefined && typeof role['sampleResume'] !== 'string') {
      errors.push(`${prefix}.sampleResume must be a string when provided`);
    }

    const scripts = role['scripts'];
    if (!Array.isArray(scripts) || scripts.length === 0) {
      errors.push(`${prefix}.scripts must be a non-empty array`);
      continue;
    }

    const seenScriptIds = new Set<string>();
    for (let j = 0; j < scripts.length; j++) {
      const script = scripts[j];
      const sPrefix = `${prefix}.scripts[${j}]`;
      if (!isRecord(script)) {
        errors.push(`${sPrefix} must be an object`);
        continue;
      }
      if (!isNonEmptyString(script['id'])) {
        errors.push(`${sPrefix}.id must be a non-empty string`);
      } else if (seenScriptIds.has(script['id'])) {
        errors.push(`${sPrefix}.id "${script['id']}" is duplicated`);
      } else {
        seenScriptIds.add(script['id']);
      }
      if (!isScriptTier(script['tier'])) {
        errors.push(`${sPrefix}.tier must be one of basic | deep | pressure`);
      }
      if (!isNonEmptyString(script['question'])) {
        errors.push(`${sPrefix}.question must be a non-empty string`);
      }
      if (!isNonEmptyString(script['intent'])) {
        errors.push(`${sPrefix}.intent must be a non-empty string`);
      }
      if (script['followUps'] !== undefined && !isStringArray(script['followUps'])) {
        errors.push(`${sPrefix}.followUps must be an array of non-empty strings`);
      }
      if (script['redFlags'] !== undefined && !isStringArray(script['redFlags'])) {
        errors.push(`${sPrefix}.redFlags must be an array of non-empty strings`);
      }
      if (script['rubricHint'] !== undefined && typeof script['rubricHint'] !== 'string') {
        errors.push(`${sPrefix}.rubricHint must be a string`);
      }
      if (
        script['targetLevels'] !== undefined &&
        (!Array.isArray(script['targetLevels']) || !script['targetLevels'].every(isCareerLevel))
      ) {
        errors.push(`${sPrefix}.targetLevels must be an array of valid CareerLevel values`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: shard as unknown as IndustryShard };
}
