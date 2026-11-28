/**
 * 自定义题库 JSON / Markdown 双向编解码器（P1 共享内核模块 #1）。
 *
 * 支持约定格式 Markdown（## 岗位名 + ### 基础必问 / 深挖追问 / 压力质询 + - 话术文本）
 * 与结构化 JSON 之间的确定性双向导入导出与运行时校验，零原生依赖。
 */

import type { ScriptTier } from './catalog/schema.ts';

export interface CustomBankScript {
  id: string;
  tier: ScriptTier;
  question: string;
  intent?: string;
  followUps?: string[];
}

export interface CustomBankRole {
  id: string;
  roleName: string;
  industry?: string;
  summary?: string;
  tags?: string[];
  scripts: CustomBankScript[];
}

export interface MarkdownBankParseResult {
  roles: CustomBankRole[];
  warnings: string[];
}

export type CustomBankJsonValidationResult =
  | { ok: true; roles: CustomBankRole[]; warnings: string[] }
  | { ok: false; errors: string[] };

export const TIER_HEADING_LABELS: Record<ScriptTier, string> = {
  basic: '基础必问',
  deep: '深挖追问',
  pressure: '压力质询',
};

const TIER_ORDER: readonly ScriptTier[] = ['basic', 'deep', 'pressure'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseTierLabel(raw: string): ScriptTier | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  if (
    normalized === 'basic' ||
    normalized.includes('基础必问') ||
    normalized.includes('基础核实') ||
    normalized.includes('基础')
  ) {
    return 'basic';
  }
  if (
    normalized === 'deep' ||
    normalized.includes('深挖追问') ||
    normalized.includes('深度深挖') ||
    normalized.includes('深挖') ||
    normalized.includes('深度')
  ) {
    return 'deep';
  }
  if (
    normalized === 'pressure' ||
    normalized.includes('压力质询') ||
    normalized.includes('压力追问') ||
    normalized.includes('压力')
  ) {
    return 'pressure';
  }
  return null;
}

function makeDeterministicId(prefix: string, index: number): string {
  return `${prefix}-${String(index + 1).padStart(2, '0')}`;
}

/**
 * 解析约定格式 Markdown 为结构化 CustomBankRole[] 与解析告警列表。
 *
 * 约定格式：
 * - `## 岗位名`
 * - `### 基础必问` / `### 深挖追问` / `### 压力质询`
 * - `- 话术文本`（支持 `* ` / `1. ` 列表项，可选缩进子项 `- 追问：...`）
 */
export function parseMarkdownBank(mdText: string): MarkdownBankParseResult {
  const warnings: string[] = [];
  if (!mdText || !mdText.trim()) {
    warnings.push('输入 Markdown 为空，未解析到任何岗位题库。');
    return { roles: [], warnings };
  }

  const lines = mdText.replace(/\r\n?/g, '\n').split('\n');
  const rawRoles: Array<{
    roleName: string;
    scripts: Array<{ tier: ScriptTier; question: string; followUps: string[] }>;
  }> = [];
  const roleMap = new Map<string, (typeof rawRoles)[number]>();

  let currentRole: (typeof rawRoles)[number] | null = null;
  let currentTier: ScriptTier | null = null;
  let lastScript: { tier: ScriptTier; question: string; followUps: string[] } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (!trimmed || trimmed.startsWith('<!--')) {
      continue;
    }

    // 忽略一级总标题 `# ...`
    if (/^#\s+/.test(trimmed)) {
      continue;
    }

    // 二级标题：岗位名
    const roleMatch = trimmed.match(/^##\s+(.+)$/);
    if (roleMatch) {
      const roleName = (roleMatch[1] ?? '').trim();
      if (!roleName) {
        warnings.push(`第 ${lineNo} 行：岗位标题为空，已忽略。`);
        currentRole = null;
        currentTier = null;
        lastScript = null;
        continue;
      }
      const existing = roleMap.get(roleName);
      if (existing) {
        warnings.push(`第 ${lineNo} 行：检测到重复岗位「${roleName}」，已自动合并话术条目。`);
        currentRole = existing;
      } else {
        const entry = { roleName, scripts: [] };
        rawRoles.push(entry);
        roleMap.set(roleName, entry);
        currentRole = entry;
      }
      currentTier = null;
      lastScript = null;
      continue;
    }

    // 三级标题：追问层级
    const tierMatch = trimmed.match(/^###\s+(.+)$/);
    if (tierMatch) {
      const tierRaw = (tierMatch[1] ?? '').trim();
      if (!currentRole) {
        warnings.push(`第 ${lineNo} 行：层级标题「${tierRaw}」出现在「## 岗位名」之前，已忽略。`);
        continue;
      }
      const parsedTier = parseTierLabel(tierRaw);
      if (!parsedTier) {
        warnings.push(
          `第 ${lineNo} 行：无法识别的层级标题「${tierRaw}」（应为 基础必问 / 深挖追问 / 压力质询），已默认归入「基础必问」。`,
        );
        currentTier = 'basic';
      } else {
        currentTier = parsedTier;
      }
      lastScript = null;
      continue;
    }

    // 缩进子列表项：作为上一条话术的 followUp
    const subBulletMatch = rawLine.match(/^(?: {2,}|\t+)(?:[-*•]|\d+\.)\s+(.+)$/);
    if (subBulletMatch && lastScript) {
      const followUp = (subBulletMatch[1] ?? '').replace(/^(?:追问|跟进)[:：]\s*/, '').trim();
      if (followUp) {
        lastScript.followUps.push(followUp);
      }
      continue;
    }

    // 列表项：话术文本
    const bulletMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s*(.*)$/);
    if (bulletMatch) {
      const question = (bulletMatch[1] ?? '').trim();
      if (!question) {
        warnings.push(`第 ${lineNo} 行：话术条目内容为空，已跳过。`);
        continue;
      }
      if (!currentRole) {
        warnings.push(`第 ${lineNo} 行：话术条目出现在「## 岗位名」之前，已跳过。`);
        continue;
      }
      if (!currentTier) {
        warnings.push(
          `第 ${lineNo} 行：岗位「${currentRole.roleName}」下未先声明「### 基础必问 / 深挖追问 / 压力质询」，已默认归入「基础必问」。`,
        );
        currentTier = 'basic';
      }

      const duplicate = currentRole.scripts.some(
        (item) => item.tier === currentTier && item.question === question,
      );
      if (duplicate) {
        warnings.push(`第 ${lineNo} 行：岗位「${currentRole.roleName}」下存在重复话术，已自动去重。`);
        continue;
      }

      const script = { tier: currentTier, question, followUps: [] };
      currentRole.scripts.push(script);
      lastScript = script;
      continue;
    }

    warnings.push(`第 ${lineNo} 行：未识别的文本格式「${trimmed.slice(0, 24)}」，已忽略。`);
  }

  const roles: CustomBankRole[] = [];
  for (const rawRole of rawRoles) {
    if (rawRole.scripts.length === 0) {
      warnings.push(`岗位「${rawRole.roleName}」未包含任何有效话术条目，已忽略。`);
      continue;
    }
    const roleId = makeDeterministicId('custom-role', roles.length);
    const tierCounters: Record<ScriptTier, number> = { basic: 0, deep: 0, pressure: 0 };
    const scripts: CustomBankScript[] = rawRole.scripts.map((s) => {
      tierCounters[s.tier] += 1;
      const item: CustomBankScript = {
        id: `${roleId}-${s.tier}-${String(tierCounters[s.tier]).padStart(2, '0')}`,
        tier: s.tier,
        question: s.question,
      };
      if (s.followUps.length > 0) {
        item.followUps = s.followUps;
      }
      return item;
    });
    roles.push({
      id: roleId,
      roleName: rawRole.roleName,
      scripts,
    });
  }

  if (roles.length === 0 && warnings.length === 0) {
    warnings.push('未解析到任何有效岗位或话术条目。');
  }

  return { roles, warnings };
}

/**
 * 将结构化 CustomBankRole[] 序列化为标准约定格式 Markdown。
 */
export function serializeBankToMarkdown(roles: readonly CustomBankRole[]): string {
  if (!roles || roles.length === 0) return '';

  const blocks: string[] = [];
  for (const role of roles) {
    const roleName = role.roleName.trim();
    if (!roleName) continue;

    const lines: string[] = [`## ${roleName}`];
    for (const tier of TIER_ORDER) {
      const items = role.scripts.filter((s) => s.tier === tier && s.question.trim().length > 0);
      if (items.length === 0) continue;
      lines.push('');
      lines.push(`### ${TIER_HEADING_LABELS[tier]}`);
      for (const item of items) {
        lines.push(`- ${item.question.trim()}`);
        if (item.followUps && item.followUps.length > 0) {
          for (const fu of item.followUps) {
            const cleaned = fu.trim();
            if (cleaned) {
              lines.push(`  - 追问：${cleaned}`);
            }
          }
        }
      }
    }

    if (lines.length > 1) {
      blocks.push(lines.join('\n'));
    }
  }

  return blocks.join('\n\n');
}

/**
 * 运行时校验自定义题库 JSON（支持 JSON 字符串、CustomBankRole[] 或 { roles: CustomBankRole[] }）。
 */
export function validateCustomBankJson(input: unknown): CustomBankJsonValidationResult {
  let parsed: unknown = input;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      return { ok: false, errors: ['JSON 字符串为空'] };
    }
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, errors: [`JSON 解析失败：${msg}`] };
    }
  }

  let rawRoles: unknown;
  if (Array.isArray(parsed)) {
    rawRoles = parsed;
  } else if (isRecord(parsed) && Array.isArray(parsed['roles'])) {
    rawRoles = parsed['roles'];
  } else {
    return { ok: false, errors: ['顶层结构必须是岗位数组或包含 roles 数组的对象'] };
  }

  if (!Array.isArray(rawRoles) || rawRoles.length === 0) {
    return { ok: false, errors: ['roles 必须是非空数组'] };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const normalizedRoles: CustomBankRole[] = [];
  const seenRoleNames = new Set<string>();

  for (let i = 0; i < rawRoles.length; i++) {
    const item = rawRoles[i];
    const prefix = `roles[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${prefix} 必须是对象`);
      continue;
    }

    const roleName = item['roleName'];
    if (!isNonEmptyString(roleName)) {
      errors.push(`${prefix}.roleName 必须是非空字符串`);
      continue;
    }
    const cleanRoleName = roleName.trim();
    if (seenRoleNames.has(cleanRoleName)) {
      warnings.push(`${prefix}.roleName「${cleanRoleName}」存在重复定义`);
    }
    seenRoleNames.add(cleanRoleName);

    const rawScripts = item['scripts'];
    if (!Array.isArray(rawScripts) || rawScripts.length === 0) {
      errors.push(`${prefix}.scripts 必须是非空数组`);
      continue;
    }

    const roleId = isNonEmptyString(item['id'])
      ? item['id'].trim()
      : makeDeterministicId('custom-role', i);
    const tierCounters: Record<ScriptTier, number> = { basic: 0, deep: 0, pressure: 0 };
    const normalizedScripts: CustomBankScript[] = [];

    for (let j = 0; j < rawScripts.length; j++) {
      const s = rawScripts[j];
      const sPrefix = `${prefix}.scripts[${j}]`;
      if (!isRecord(s)) {
        errors.push(`${sPrefix} 必须是对象`);
        continue;
      }

      const rawTier = s['tier'];
      const tier = typeof rawTier === 'string' ? parseTierLabel(rawTier) : null;
      if (!tier) {
        errors.push(`${sPrefix}.tier 必须是 basic / deep / pressure（或对应中文层级名）`);
        continue;
      }
      if (rawTier !== tier) {
        warnings.push(`${sPrefix}.tier「${String(rawTier)}」已归一化为「${tier}」`);
      }

      const question = s['question'];
      if (!isNonEmptyString(question)) {
        errors.push(`${sPrefix}.question 必须是非空字符串`);
        continue;
      }

      tierCounters[tier] += 1;
      const scriptId = isNonEmptyString(s['id'])
        ? s['id'].trim()
        : `${roleId}-${tier}-${String(tierCounters[tier]).padStart(2, '0')}`;

      const normalizedScript: CustomBankScript = {
        id: scriptId,
        tier,
        question: question.trim(),
      };

      if (s['intent'] !== undefined) {
        if (!isNonEmptyString(s['intent'])) {
          errors.push(`${sPrefix}.intent 若提供则必须是非空字符串`);
        } else {
          normalizedScript.intent = s['intent'].trim();
        }
      }

      if (s['followUps'] !== undefined) {
        if (!Array.isArray(s['followUps']) || !s['followUps'].every(isNonEmptyString)) {
          errors.push(`${sPrefix}.followUps 若提供则必须是非空字符串数组`);
        } else {
          normalizedScript.followUps = s['followUps'].map((fu) => fu.trim());
        }
      }

      normalizedScripts.push(normalizedScript);
    }

    if (normalizedScripts.length === 0) {
      continue;
    }

    const roleObj: CustomBankRole = {
      id: roleId,
      roleName: cleanRoleName,
      scripts: normalizedScripts,
    };

    if (isNonEmptyString(item['industry'])) {
      roleObj.industry = item['industry'].trim();
    }
    if (isNonEmptyString(item['summary'])) {
      roleObj.summary = item['summary'].trim();
    }
    if (Array.isArray(item['tags']) && item['tags'].every(isNonEmptyString)) {
      roleObj.tags = item['tags'].map((t) => t.trim());
    }

    normalizedRoles.push(roleObj);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, roles: normalizedRoles, warnings };
}

/** 标准 Markdown 题库导入样板 */
export const CUSTOM_BANK_MD_TEMPLATE = `## 后端开发工程师（Go）

### 基础必问
- 请拆解你简历中最核心的微服务项目，明确哪些模块由你独立设计与交付？
- 接口 P99 延迟从优化前到优化后具体降低了多少，基线和压测口径是什么？

### 深挖追问
- 当时在缓存一致性方案上对比过哪些备选架构，为什么放弃了其他方案？
- 如果线上流量瞬间增长 5 倍，你当前架构最先击穿的瓶颈在哪里？

### 压力质询
- 这个性能提升到底是你的架构改造带来的，还是业务流量自然回落叠加硬件扩容？

## AI 应用工程师

### 基础必问
- 你在 RAG 检索链路上独立负责了哪几个环节，召回率提升是如何评测的？

### 深挖追问
- 面对长上下文幻觉与延迟约束，你是如何权衡分块粒度与重排模型的？

### 压力质询
- 如果评测集里换一批未见过的领域文档，你的提示词与检索策略会失效多少？`;

/** 标准 JSON 题库导入样板 */
export const CUSTOM_BANK_JSON_TEMPLATE = JSON.stringify(
  {
    version: '1.0',
    roles: [
      {
        id: 'custom-role-01',
        roleName: '后端开发工程师（Go）',
        industry: 'tech-internet',
        summary: '高并发服务端架构与稳定性深挖题库',
        tags: ['Go', '微服务', '性能优化'],
        scripts: [
          {
            id: 'custom-role-01-basic-01',
            tier: 'basic',
            question: '请拆解你简历中最核心的微服务项目，明确哪些模块由你独立设计与交付？',
            intent: '核实个人归属边界',
          },
          {
            id: 'custom-role-01-deep-01',
            tier: 'deep',
            question: '当时在缓存一致性方案上对比过哪些备选架构，为什么放弃了其他方案？',
            intent: '考察技术选型与权衡逻辑',
          },
          {
            id: 'custom-role-01-pressure-01',
            tier: 'pressure',
            question: '这个性能提升到底是你的架构改造带来的，还是业务流量自然回落叠加硬件扩容？',
            intent: '压力核查归因口径真实性',
          },
        ],
      },
    ],
  },
  null,
  2,
);
