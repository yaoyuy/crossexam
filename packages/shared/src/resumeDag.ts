/**
 * 简历 DAG 主干 -「一岗一版」分支落后检测与同步引擎（P1 共享内核模块 #2）。
 *
 * 使用纯 TypeScript 确定性 FNV-1a 64-bit 哈希（归一化空白字符，零原生依赖），
 * 追踪主干简历变更并精准识别落后分支及新增/变更段落摘要。
 */

export interface ResumeBranchNode {
  id: string;
  companyName: string;
  roleTitle: string;
  baseMasterHash: string;
  branchText: string;
  updatedAt: string;
}

export interface ResumeDagState {
  masterText: string;
  masterHash: string;
  masterUpdatedAt: string;
  branches: ResumeBranchNode[];
}

export interface BranchDiffSummary {
  addedParagraphs: string[];
  changedParagraphs: string[];
  removedParagraphs: string[];
  summaryText: string;
}

export interface BranchBehindStatus {
  branchId: string;
  companyName: string;
  roleTitle: string;
  baseMasterHash: string;
  currentMasterHash: string;
  behind: boolean;
  diff: BranchDiffSummary;
}

export interface DagBehindReport {
  masterHash: string;
  totalBranches: number;
  behindCount: number;
  branches: BranchBehindStatus[];
}

export interface SyncBranchOptions {
  /** 'merge' 保留分支特有内容并补入主干新增/变更段落；'overwrite' 直接用主干全文覆盖 */
  mode?: 'merge' | 'overwrite';
  /** 可选时间戳，便于测试确定性注入 */
  now?: string;
}

const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

/**
 * 归一化简历文本空白字符：统一换行符、压缩行内连续空白、裁剪首尾与多余空行。
 */
export function normalizeResumeText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u3000]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function encodeUtf8Bytes(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let codePoint = str.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((codePoint - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return bytes;
}

/**
 * 纯 TS 确定性 FNV-1a 64-bit 哈希（归一化空白字符后计算，返回 16 位小写十六进制串）。
 */
export function computeResumeHash(text: string): string {
  const normalized = normalizeResumeText(text);
  const bytes = encodeUtf8Bytes(normalized);
  let hash = FNV1A_64_OFFSET_BASIS;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

function splitParagraphs(text: string): string[] {
  const normalized = normalizeResumeText(text);
  if (!normalized) return [];
  return normalized
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

function toBigrams(s: string): Set<string> {
  const cleaned = s.replace(/\s+/g, '');
  const set = new Set<string>();
  if (cleaned.length < 2) {
    if (cleaned) set.add(cleaned);
    return set;
  }
  for (let i = 0; i < cleaned.length - 1; i++) {
    set.add(cleaned.slice(i, i + 2));
  }
  return set;
}

function bigramSimilarity(a: string, b: string): number {
  const setA = toBigrams(a);
  const setB = toBigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersect = 0;
  for (const token of setA) {
    if (setB.has(token)) intersect += 1;
  }
  return (2 * intersect) / (setA.size + setB.size);
}

function computeParagraphDiff(masterText: string, branchText: string): BranchDiffSummary {
  const masterParas = splitParagraphs(masterText);
  const branchParas = splitParagraphs(branchText);

  const branchSet = new Set(branchParas);
  const masterSet = new Set(masterParas);

  const unmatchedMaster = masterParas.filter((p) => !branchSet.has(p));
  const unmatchedBranch = branchParas.filter((p) => !masterSet.has(p));

  const addedParagraphs: string[] = [];
  const changedParagraphs: string[] = [];
  const matchedBranchIndices = new Set<number>();

  for (const mp of unmatchedMaster) {
    let bestIdx = -1;
    let bestSim = 0;
    for (let i = 0; i < unmatchedBranch.length; i++) {
      if (matchedBranchIndices.has(i)) continue;
      const bp = unmatchedBranch[i]!;
      const sim = bigramSimilarity(mp, bp);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0 && bestSim >= 0.35) {
      matchedBranchIndices.add(bestIdx);
      changedParagraphs.push(mp);
    } else {
      addedParagraphs.push(mp);
    }
  }

  const removedParagraphs = unmatchedBranch.filter((_, idx) => !matchedBranchIndices.has(idx));

  const parts: string[] = [];
  if (addedParagraphs.length > 0) parts.push(`主干新增 ${addedParagraphs.length} 段`);
  if (changedParagraphs.length > 0) parts.push(`主干变更 ${changedParagraphs.length} 段`);
  if (removedParagraphs.length > 0) parts.push(`分支特有 ${removedParagraphs.length} 段`);

  return {
    addedParagraphs,
    changedParagraphs,
    removedParagraphs,
    summaryText: parts.length > 0 ? parts.join('，') : '内容与主干一致',
  };
}

/**
 * 创建初始简历 DAG 状态。
 */
export function createResumeDag(masterText: string, now?: string): ResumeDagState {
  return {
    masterText,
    masterHash: computeResumeHash(masterText),
    masterUpdatedAt: now ?? new Date().toISOString(),
    branches: [],
  };
}

/**
 * 检查 DAG 中全部岗位分支是否落后于主干简历，并给出落后总数与段落变更摘要。
 */
export function checkBranchesBehind(dag: ResumeDagState): DagBehindReport {
  const currentMasterHash = computeResumeHash(dag.masterText);
  let behindCount = 0;

  const branches: BranchBehindStatus[] = dag.branches.map((branch) => {
    const behind = branch.baseMasterHash !== currentMasterHash;
    if (behind) behindCount += 1;

    const diff = behind
      ? computeParagraphDiff(dag.masterText, branch.branchText)
      : {
          addedParagraphs: [],
          changedParagraphs: [],
          removedParagraphs: [],
          summaryText: '已与主干同步',
        };

    return {
      branchId: branch.id,
      companyName: branch.companyName,
      roleTitle: branch.roleTitle,
      baseMasterHash: branch.baseMasterHash,
      currentMasterHash,
      behind,
      diff,
    };
  });

  return {
    masterHash: currentMasterHash,
    totalBranches: dag.branches.length,
    behindCount,
    branches,
  };
}

/**
 * 将指定岗位分支同步至最新主干版本（不可变返回新 ResumeDagState）。
 */
export function syncBranchToMaster(
  dag: ResumeDagState,
  branchId: string,
  options?: SyncBranchOptions,
): ResumeDagState {
  const currentMasterHash = computeResumeHash(dag.masterText);
  const mode = options?.mode ?? 'merge';
  const now = options?.now ?? new Date().toISOString();

  const updatedBranches = dag.branches.map((branch) => {
    if (branch.id !== branchId) return branch;

    let nextText: string;
    if (mode === 'overwrite' || !normalizeResumeText(branch.branchText)) {
      nextText = dag.masterText;
    } else {
      const diff = computeParagraphDiff(dag.masterText, branch.branchText);
      const branchParas = splitParagraphs(branch.branchText);
      const branchSet = new Set(branchParas);
      const additions = [...diff.addedParagraphs, ...diff.changedParagraphs].filter(
        (p) => !branchSet.has(p),
      );
      nextText =
        additions.length > 0
          ? `${normalizeResumeText(branch.branchText)}\n\n${additions.join('\n')}`
          : branch.branchText;
    }

    return {
      ...branch,
      baseMasterHash: currentMasterHash,
      branchText: nextText,
      updatedAt: now,
    };
  });

  return {
    ...dag,
    masterHash: currentMasterHash,
    branches: updatedBranches,
  };
}
