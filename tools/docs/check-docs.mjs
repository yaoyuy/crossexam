#!/usr/bin/env node
/**
 * 文档口径自动校验脚本：
 *   1. 自动读取仓库真值（Git 提交数、ADR 篇数、离线卡带盘数、engines.node、测试文件数）。
 *   2. 扫描核心文档中的滞后/矛盾数据与失效的相对 Markdown 链接。
 *   3. 默认输出诊断表格（退出码 0）；传入 --strict 时存在漂移则返回退出码 1。
 *
 * 用法：
 *   node tools/docs/check-docs.mjs
 *   node tools/docs/check-docs.mjs --strict
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export const TARGET_DOCS = [
  'README.md',
  'docs/submission/作品介绍.md',
  'docs/tech/00-cover.md',
  'docs/tech/04-reproducibility.md',
  'docs/tech/05-evidence.md',
];

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', '.tmp']);

function walkTestFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTestFiles(full, out);
    } else if (/\.test\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function readGitCommitCount(root) {
  try {
    const out = execFileSync('git', ['rev-list', '--count', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const n = Number.parseInt(out, 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function collectGroundTruth(root = REPO_ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const enginesNode = pkg?.engines?.node ?? '';
  const minNodeMatch = /(\d+(?:\.\d+)*)/.exec(enginesNode);
  const minNodeVersion = minNodeMatch ? minNodeMatch[1] : '';

  const adrDir = join(root, 'docs', 'adr');
  const adrCount = existsSync(adrDir)
    ? readdirSync(adrDir).filter((f) => f.endsWith('.md')).length
    : 0;

  const fixtureDir = join(root, 'fixtures', 'llm');
  const cassetteCount = existsSync(fixtureDir)
    ? readdirSync(fixtureDir).filter((f) => f.endsWith('.json')).length
    : 0;

  const testFiles = [
    ...walkTestFiles(join(root, 'packages')),
    ...walkTestFiles(join(root, 'tools')),
  ];

  const gitCommits = readGitCommitCount(root);

  return {
    gitCommits,
    adrCount,
    cassetteCount,
    enginesNode,
    minNodeVersion,
    testFileCount: testFiles.length,
  };
}

function parseSemver(ver) {
  const parts = ver.split('.').map((p) => Number.parseInt(p, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/**
 * 扫描单份文档中的口径漂移与无效相对链接。
 */
export function checkDocument(relPath, truth, root = REPO_ROOT) {
  const absPath = join(root, relPath);
  const issues = [];
  if (!existsSync(absPath)) {
    issues.push({
      doc: relPath,
      line: 0,
      category: '文件缺失',
      found: relPath,
      expected: '文件应存在于仓库中',
    });
    return issues;
  }

  const content = readFileSync(absPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const minVerParts = parseSemver(truth.minNodeVersion);
  const docDir = dirname(absPath);

  let inFence = false;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];

    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }

    // 1. Node 版本门槛口径（如 Node >= 22.6 vs engines.node >=22.18.0）
    if (!inFence && truth.minNodeVersion) {
      const nodeRe = /Node(?:\.js)?\s*(?:>=|≥)\s*(\d+(?:\.\d+)*)/gi;
      for (const m of rawLine.matchAll(nodeRe)) {
        const ver = m[1];
        // 跳过明确说明某个内置 API 最低版本的句子（如 process.loadEnvFile（Node ≥ 20.12 内置））
        if (/内置|loadEnvFile/.test(rawLine)) continue;
        const parsed = parseSemver(ver);
        if (parsed[0] === minVerParts[0] && compareSemver(ver, truth.minNodeVersion) !== 0) {
          issues.push({
            doc: relPath,
            line: lineNo,
            category: 'Node 版本口径',
            found: m[0],
            expected: `package.json engines.node = ${truth.enginesNode}`,
          });
        } else if (parsed[0] < minVerParts[0]) {
          issues.push({
            doc: relPath,
            line: lineNo,
            category: 'Node 版本口径',
            found: m[0],
            expected: `package.json engines.node = ${truth.enginesNode}`,
          });
        }
      }
    }

    // 2. ADR 篇数
    if (!inFence) {
      const adrPatterns = [
        /(\d+)\s*篇\s*(?:架构决策记录|ADR)/g,
        /(?:架构决策记录|ADR)\s*(\d+)\s*篇/g,
      ];
      for (const re of adrPatterns) {
        for (const m of rawLine.matchAll(re)) {
          const n = Number.parseInt(m[1], 10);
          if (n !== truth.adrCount) {
            issues.push({
              doc: relPath,
              line: lineNo,
              category: 'ADR 篇数',
              found: m[0],
              expected: `docs/adr/*.md 实际 ${truth.adrCount} 篇`,
            });
          }
        }
      }
    }

    // 3. 卡带盘数
    if (!inFence) {
      const cassetteRe = /(\d+)\s*盘(?:模型响应|演示卡带|离线演示卡带|合成卡带|已录制的模型响应|卡带)?/g;
      for (const m of rawLine.matchAll(cassetteRe)) {
        const n = Number.parseInt(m[1], 10);
        if (n !== truth.cassetteCount) {
          issues.push({
            doc: relPath,
            line: lineNo,
            category: '卡带盘数',
            found: m[0],
            expected: `fixtures/llm/*.json 实际 ${truth.cassetteCount} 盘`,
          });
        }
      }
    }

    // 4. Git 提交总数（区分精确数字与「X 余次」近似表述）
    if (!inFence && truth.gitCommits !== null) {
      const exactCommitRe = /(?<!\d)(\d{2,4})\s*(?:次)?\s*提交(?!\s*门禁)/g;
      for (const m of rawLine.matchAll(exactCommitRe)) {
        const n = Number.parseInt(m[1], 10);
        // 排除 "余次提交" 的前半段已被 approx 匹配的情况
        if (rawLine.slice(m.index, m.index + m[0].length + 4).includes('余')) continue;
        if (n !== truth.gitCommits) {
          issues.push({
            doc: relPath,
            line: lineNo,
            category: 'Git 提交数',
            found: m[0],
            expected: `HEAD 实际 ${truth.gitCommits} 次提交`,
          });
        }
      }

      const approxCommitRe = /(?:共\s*)?(\d{2,4})\s*余次(?:\s*提交)?/g;
      for (const m of rawLine.matchAll(approxCommitRe)) {
        // 仅在上下文提及提交/仓库时判定为提交数
        if (!/提交|仓库/.test(rawLine)) continue;
        const n = Number.parseInt(m[1], 10);
        const floorHundred = Math.floor(truth.gitCommits / 100) * 100;
        const ok = n <= truth.gitCommits && (n === floorHundred || truth.gitCommits - n < 60);
        if (!ok) {
          issues.push({
            doc: relPath,
            line: lineNo,
            category: 'Git 提交数（滞后）',
            found: m[0],
            expected: `HEAD 实际 ${truth.gitCommits} 次提交（约 ${floorHundred} 余次）`,
          });
        }
      }
    }

    // 5. 测试文件数（含代码块内的 verify 摘要输出）
    {
      const testPatterns = [
        /(\d+)\s*个?测试文件/g,
        /测试文件总数\s*\*\*(\d+)\*\*/g,
        /(?<!\d)(\d+)\s*文件\s*\/\s*\d+\s*条/g,
      ];
      for (const re of testPatterns) {
        for (const m of rawLine.matchAll(re)) {
          const n = Number.parseInt(m[1], 10);
          if (n !== truth.testFileCount) {
            issues.push({
              doc: relPath,
              line: lineNo,
              category: '测试文件数',
              found: m[0],
              expected: `仓库实际 ${truth.testFileCount} 个测试文件`,
            });
          }
        }
      }
    }

    // 6. 相对 Markdown 链接校验（排除围栏代码块与行内代码）
    if (!inFence) {
      const stripped = rawLine.replace(/`[^`]*`/g, '');
      const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
      for (const m of stripped.matchAll(linkRe)) {
        const rawTarget = m[1].trim();
        if (
          !rawTarget ||
          rawTarget.startsWith('#') ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)
        ) {
          continue;
        }
        const cleanTarget = decodeURIComponent(rawTarget.split('#')[0].split('?')[0]);
        if (!cleanTarget) continue;

        const fromDoc = resolve(docDir, cleanTarget);
        if (!existsSync(fromDoc)) {
          const fromRoot = resolve(root, cleanTarget);
          const hint = existsSync(fromRoot)
            ? `相对当前文档不存在（仅相对仓库根存在，建议改为 ${relative(docDir, fromRoot).replaceAll('\\', '/')}）`
            : '目标路径不存在';
          issues.push({
            doc: relPath,
            line: lineNo,
            category: '无效相对链接',
            found: rawTarget,
            expected: hint,
          });
        }
      }
    }
  }

  return issues;
}

export function runCheck(root = REPO_ROOT, docs = TARGET_DOCS) {
  const truth = collectGroundTruth(root);
  const issues = [];
  for (const doc of docs) {
    issues.push(...checkDocument(doc, truth, root));
  }
  return { truth, docs, issues };
}

function printMarkdownTable(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)),
  );
  const pad = (val, i) => String(val ?? '').padEnd(widths[i], ' ');
  console.log('| ' + headers.map((h, i) => pad(h, i)).join(' | ') + ' |');
  console.log('| ' + widths.map((w) => '-'.repeat(Math.max(3, w))).join(' | ') + ' |');
  for (const row of rows) {
    console.log('| ' + row.map((c, i) => pad(c, i)).join(' | ') + ' |');
  }
}

export function formatReport({ truth, docs, issues }) {
  console.log('=== CrossExam 文档口径自动校验 ===');
  console.log('');
  console.log('仓库真值快照：');
  printMarkdownTable(
    ['指标', '当前真值', '数据来源'],
    [
      ['Git 提交总数', truth.gitCommits === null ? '不可用' : String(truth.gitCommits), 'git rev-list --count HEAD'],
      ['ADR 篇数', String(truth.adrCount), 'docs/adr/*.md'],
      ['离线卡带盘数', String(truth.cassetteCount), 'fixtures/llm/*.json'],
      ['Node 版本门槛', truth.enginesNode || '未配置', 'package.json engines.node'],
      ['测试文件数', String(truth.testFileCount), 'packages/ & tools/ *.test.{ts,tsx,js,mjs}'],
    ],
  );
  console.log('');

  if (issues.length === 0) {
    console.log(`扫描完成：共检查 ${docs.length} 份文档，未发现口径漂移或无效相对链接。`);
    return;
  }

  console.log(`发现 ${issues.length} 处文档口径漂移或链接问题（共扫描 ${docs.length} 份文档）：`);
  printMarkdownTable(
    ['状态', '文档', '行号', '检查项', '文档写法', '仓库真值 / 说明'],
    issues.map((item) => [
      'DRIFT',
      item.doc,
      String(item.line),
      item.category,
      item.found,
      item.expected,
    ]),
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const strict = process.argv.includes('--strict');
  const report = runCheck(REPO_ROOT, TARGET_DOCS);
  formatReport(report);
  if (strict && report.issues.length > 0) {
    console.log('');
    console.log('[strict] 存在文档口径漂移，退出码 1。');
    process.exit(1);
  }
}
