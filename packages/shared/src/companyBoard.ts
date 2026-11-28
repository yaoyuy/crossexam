/**
 * 目标公司看板与批量 JD 导入评估引擎（P1 共享内核模块 #3）。
 *
 * 支持自动识别 JSON 数组、简易 CSV（岗位名,JD内容）、以及用 `---` 或 `## 岗位名`
 * 分隔的多份纯文本 JD，并串联 `analyzeJdRisks` 与简历关键词匹配评分。
 */

import { analyzeJdRisks } from './jdRiskEngine.ts';
import { computeResumeHash } from './resumeDag.ts';

export interface CompanyJobItem {
  id: string;
  title: string;
  jdText: string;
  riskCount: number;
  highRiskCount: number;
  matchScore: number;
  matchedKeywords: string[];
  missingKeywords: string[];
  branchId?: string;
  createdAt: string;
}

export interface CompanyBoardItem {
  id: string;
  name: string;
  industry: string;
  note?: string;
  jobs: CompanyJobItem[];
  updatedAt: string;
}

export interface BulkJdEntry {
  title: string;
  jdText: string;
}

export interface EvaluateCompanyJobOptions {
  id?: string;
  branchId?: string;
  createdAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function isCsvHeaderRow(cells: readonly string[]): boolean {
  if (cells.length < 2) return false;
  const c0 = (cells[0] ?? '').toLowerCase();
  const c1 = (cells[1] ?? '').toLowerCase();
  const titleHeader = /^(?:岗位名?|职位名?|title|role|role_?title|position)$/.test(c0);
  const jdHeader = /^(?:jd内容|jd|岗位描述|职位描述|description|jd_?text|content)$/.test(c1);
  return titleHeader && jdHeader;
}

function parseMarkdownHeadingJds(text: string): BulkJdEntry[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const entries: BulkJdEntry[] = [];
  let currentTitle = '';
  let currentBody: string[] = [];

  const flush = () => {
    const jdText = currentBody
      .join('\n')
      .replace(/^\s*---+\s*$/gm, '')
      .trim();
    if (currentTitle && jdText) {
      entries.push({ title: currentTitle, jdText });
    }
  };

  for (const line of lines) {
    const match = line.trim().match(/^##\s+(.+)$/);
    if (match) {
      flush();
      currentTitle = (match[1] ?? '').trim();
      currentBody = [];
    } else {
      currentBody.push(line);
    }
  }
  flush();
  return entries;
}

function parseSeparatorJds(text: string): BulkJdEntry[] {
  const chunks = text
    .replace(/\r\n?/g, '\n')
    .split(/^\s*---+\s*$/m)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  return chunks.map((chunk, idx) => {
    const lines = chunk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const first = lines[0] ?? '';
    const cleanedFirst = first.replace(/^#{1,3}\s*/, '').replace(/^(?:岗位|职位|岗位名称)[:：]\s*/, '').trim();

    if (lines.length >= 2 && cleanedFirst.length > 0 && cleanedFirst.length <= 40) {
      return {
        title: cleanedFirst,
        jdText: lines.slice(1).join('\n').trim(),
      };
    }

    return {
      title: `岗位 ${idx + 1}`,
      jdText: chunk,
    };
  });
}

/**
 * 批量解析多来源 JD 文本，自动识别：
 * ① JSON 数组（或 `{ jobs: [...] }`）
 * ② 简易 CSV（`岗位名,JD内容`，支持双引号转义与表头自动跳过）
 * ③ 用 `## 岗位名` 或 `---` 分隔的多份纯文本 JD
 */
export function parseBulkJdInput(rawText: string): BulkJdEntry[] {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) return [];

  // ① JSON 数组或包含 jobs 数组的对象
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed) && Array.isArray(parsed['jobs'])
          ? parsed['jobs']
          : null;
      if (list) {
        const entries: BulkJdEntry[] = [];
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          if (!isRecord(item)) continue;
          const jdText = pickString(item, ['jdText', 'jd', 'description', 'content', 'text']);
          if (!jdText) continue;
          const title =
            pickString(item, ['title', 'roleTitle', 'roleName', 'name', 'position']) || `岗位 ${i + 1}`;
          entries.push({ title, jdText });
        }
        return entries;
      }
    } catch {
      // 非合法 JSON，继续走文本/CSV 识别逻辑
    }
  }

  // ③a `## 岗位名` 分隔格式
  if (/^##\s+.+/m.test(trimmed)) {
    const headingEntries = parseMarkdownHeadingJds(trimmed);
    if (headingEntries.length > 0) return headingEntries;
  }

  // ③b `---` 分隔格式
  if (/^\s*---+\s*$/m.test(trimmed)) {
    const sepEntries = parseSeparatorJds(trimmed);
    if (sepEntries.length > 0) return sepEntries;
  }

  // ② 简易 CSV 格式（每行包含逗号且可切出 ≥2 列）
  const csvRows = parseCsvRows(trimmed);
  const validCsvRows = csvRows.filter((r) => r.length >= 2 && (r[0] ?? '').length > 0 && (r[1] ?? '').length > 0);
  if (csvRows.length > 0 && validCsvRows.length === csvRows.length) {
    const dataRows = isCsvHeaderRow(validCsvRows[0]!) ? validCsvRows.slice(1) : validCsvRows;
    if (dataRows.length > 0) {
      return dataRows.map((row, idx) => ({
        title: row[0] || `岗位 ${idx + 1}`,
        jdText: row.slice(1).join(', ').trim(),
      }));
    }
  }

  // 单份纯文本 JD 兜底
  const lines = trimmed
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const first = (lines[0] ?? '').replace(/^(?:岗位|职位|岗位名称)[:：]\s*/, '').trim();
  if (lines.length >= 2 && first.length > 0 && first.length <= 40) {
    return [{ title: first, jdText: lines.slice(1).join('\n').trim() }];
  }
  return [{ title: '未命名岗位', jdText: trimmed }];
}

const ENGLISH_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'will', 'your', 'our',
  'are', 'you', 'can', 'all', 'not', 'but', 'use', 'using', 'used', 'work', 'team',
  'job', 'role', 'years', 'year', 'plus', 'good', 'strong', 'experience', 'ability',
  'required', 'preferred', 'skills', 'skill', 'high', 'low', 'new', 'more', 'other',
]);

const DOMAIN_ZH_KEYWORDS: readonly string[] = [
  '高并发', '分布式', '微服务', '架构设计', '性能优化', '数据库', '缓存', '消息队列',
  '容器化', '云原生', '自动化测试', '性能测试', '单元测试', '接口测试', '全链路压测',
  '前端工程化', '组件库', '跨端开发', '状态管理', '响应式布局', '浏览器原理',
  '大模型', '自然语言处理', '计算机视觉', '推荐系统', '机器学习', '深度学习', '知识图谱', '模型微调', '提示词工程', '检索增强',
  '数据分析', '数据仓库', '指标体系', '商业分析', '用户增长', '转化漏斗', '精细化运营', '私域运营', '内容运营', '活动策划',
  '产品规划', '需求分析', '原型设计', '用户调研', '商业化', '项目管理', '跨部门协作',
  '供应链', '采购管理', '成本控制', '财务分析', '审计', '风控', '合规', '法务', '知识产权',
  '招聘配置', '绩效考核', '薪酬福利', '员工关系', '组织发展',
  '嵌入式', '驱动程序', '自动驾驶', '电池管理', '工艺优化', '质量管理', '临床试验',
  '跨境电商', '海外营销', '客户成功', '大客户销售', '招投标', '政企项目',
];

/**
 * 从 JD 文本中确定性提取关键技能与能力词（双语去重）。
 */
export function extractJdKeywords(jdText: string): string[] {
  if (!jdText || !jdText.trim()) return [];

  const found: string[] = [];
  const seenLower = new Set<string>();

  const addKeyword = (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned || cleaned.length < 2) return;
    const lower = cleaned.toLowerCase();
    if (ENGLISH_STOPWORDS.has(lower)) return;
    if (seenLower.has(lower)) return;
    seenLower.add(lower);
    found.push(cleaned);
  };

  // 1. 提取英文/技术栈缩写与复合词（支持 C++, C#, Node.js, CI/CD, A/B, Go, K8s 等）
  const enRegex = /(?:C\+\+|C#|Node\.js|Next\.js|Vue\.js|CI\/CD|A\/B|Go(?![a-zA-Z])|[A-Za-z][A-Za-z0-9.+#/-]{1,22})/g;
  let match: RegExpExecArray | null;
  while ((match = enRegex.exec(jdText)) !== null) {
    const token = (match[0] ?? '').replace(/[.,;:/-]+$/, '');
    if (token.length >= 2) {
      addKeyword(token);
    }
  }

  // 2. 命中高频中文职场与技术能力词典
  for (const kw of DOMAIN_ZH_KEYWORDS) {
    if (jdText.includes(kw)) {
      addKeyword(kw);
    }
  }

  return found.slice(0, 24);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resumeContainsKeyword(resumeLower: string, keyword: string): boolean {
  const kwLower = keyword.toLowerCase();
  if (/^[a-z0-9]+$/i.test(kwLower) && kwLower.length <= 3) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegExp(kwLower)}(?![a-z0-9])`, 'i');
    return re.test(resumeLower);
  }
  return resumeLower.includes(kwLower);
}

/**
 * 评估单个目标公司岗位：自动串联 `analyzeJdRisks(jdText)` 与简历关键词匹配评分，
 * 输出完整 `CompanyJobItem`。
 */
export function evaluateCompanyJob(
  title: string,
  jdText: string,
  masterResumeText?: string,
  options?: EvaluateCompanyJobOptions,
): CompanyJobItem {
  const cleanTitle = (title ?? '').trim() || '未命名岗位';
  const cleanJd = (jdText ?? '').trim();
  const riskReport = analyzeJdRisks(cleanJd);
  const jdKeywords = extractJdKeywords(cleanJd);

  const matchedKeywords: string[] = [];
  const missingKeywords: string[] = [];
  const resumeLower = (masterResumeText ?? '').toLowerCase();
  const hasResume = resumeLower.trim().length > 0;

  for (const kw of jdKeywords) {
    if (hasResume && resumeContainsKeyword(resumeLower, kw)) {
      matchedKeywords.push(kw);
    } else {
      missingKeywords.push(kw);
    }
  }

  const matchScore =
    hasResume && jdKeywords.length > 0
      ? Math.round((matchedKeywords.length / jdKeywords.length) * 100)
      : 0;

  const item: CompanyJobItem = {
    id: options?.id ?? `job-${computeResumeHash(`${cleanTitle}\n${cleanJd}`).slice(0, 10)}`,
    title: cleanTitle,
    jdText: cleanJd,
    riskCount: riskReport.summary.totalHits,
    highRiskCount: riskReport.summary.highCount,
    matchScore,
    matchedKeywords,
    missingKeywords,
    createdAt: options?.createdAt ?? new Date().toISOString(),
  };

  if (options?.branchId) {
    item.branchId = options.branchId;
  }

  return item;
}
