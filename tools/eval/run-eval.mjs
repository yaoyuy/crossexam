#!/usr/bin/env node
/**
 * CrossExam 零依赖离线评测基准运行器（`npm run eval`）。
 *
 * 直接调用 `@crossexam/shared` 确定性引擎并加载 `packages/shared/src/catalog/shards/*.json`
 * 对 4 大核心任务进行离线评测，支持 `--json` 输出结构化 JSON 供服务端与文档复用。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeJdRisks,
  auditResumeFacts,
  evaluateDiscreteRubric,
} from '../../packages/shared/src/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const DATASET_PATH = path.join(__dirname, 'golden-dataset.json');
const SHARDS_DIR = path.join(REPO_ROOT, 'packages/shared/src/catalog/shards');

const round4 = (n) => Number(n.toFixed(4));

function computeBinaryMetrics(tp, fp, tn, fn) {
  const total = tp + fp + tn + fn;
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const accuracy = total === 0 ? 1 : (tp + tn) / total;
  return {
    total,
    tp,
    fp,
    tn,
    fn,
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
    accuracy: round4(accuracy),
  };
}

function evalJdRisk(cases) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let categoryExact = 0;
  const details = [];

  for (const c of cases) {
    const report = analyzeJdRisks(c.jdText);
    const predictedRisk = report.summary.totalHits > 0;
    const hitCategories = new Set(report.hits.map((h) => h.category));
    const expectedCats = c.expectedCategories ?? [];
    const catsMatched =
      expectedCats.length === 0
        ? !predictedRisk
        : expectedCats.every((cat) => hitCategories.has(cat));

    if (catsMatched) categoryExact += 1;

    if (c.expectRisk && predictedRisk) tp += 1;
    else if (!c.expectRisk && predictedRisk) fp += 1;
    else if (!c.expectRisk && !predictedRisk) tn += 1;
    else fn += 1;

    details.push({
      id: c.id,
      label: c.label,
      expectedRisk: c.expectRisk,
      predictedRisk,
      totalHits: report.summary.totalHits,
      categoriesMatched: catsMatched,
      passed: predictedRisk === c.expectRisk && catsMatched,
    });
  }

  return {
    ...computeBinaryMetrics(tp, fp, tn, fn),
    categoryAccuracy: round4(cases.length === 0 ? 1 : categoryExact / cases.length),
    details,
  };
}

function evalFactGuard(cases) {
  // 正例（Positive）= 存在事实违规应拦截（expectPassed === false）
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  let kindExact = 0;
  const details = [];

  for (const c of cases) {
    const res = auditResumeFacts(c.sourceText, c.targetText);
    const expectViolation = !c.expectPassed;
    const predictedViolation = !res.passed;
    const predictedKinds = res.violations.map((v) => v.kind);

    const kindMatched = c.expectedViolationKind
      ? predictedKinds.includes(c.expectedViolationKind)
      : predictedKinds.length === 0;
    if (kindMatched) kindExact += 1;

    if (expectViolation && predictedViolation) tp += 1;
    else if (!expectViolation && predictedViolation) fp += 1;
    else if (!expectViolation && !predictedViolation) tn += 1;
    else fn += 1;

    details.push({
      id: c.id,
      label: c.label,
      expectPassed: c.expectPassed,
      actualPassed: res.passed,
      expectedViolationKind: c.expectedViolationKind,
      predictedKinds,
      equivalentRewrites: res.equivalentRewrites.length,
      passed: res.passed === c.expectPassed && kindMatched,
    });
  }

  return {
    ...computeBinaryMetrics(tp, fp, tn, fn),
    violationKindAccuracy: round4(cases.length === 0 ? 1 : kindExact / cases.length),
    details,
  };
}

function evalDiscreteRubric(cases) {
  let dimTotal = 0;
  let dimCorrect = 0;
  let passCorrect = 0;
  let triStateTotal = 0;
  let triStateCorrect = 0;
  const details = [];

  for (const c of cases) {
    const res = evaluateDiscreteRubric(c.answerText, c.claimText, c.level ?? 'ic');
    const dims = ['ownershipD', 'evidenceE', 'tradeoffL'];
    let allDimsOk = true;

    for (const d of dims) {
      dimTotal += 1;
      const exp = c.expected[d];
      const act = res[d].status;
      if (exp === act) {
        dimCorrect += 1;
      } else {
        allDimsOk = false;
      }
      if (exp === null || exp === 'unknown' || exp === 'strong') {
        triStateTotal += 1;
        if (exp === act) triStateCorrect += 1;
      }
    }

    const passOk = res.passed === c.expected.passed;
    if (passOk) passCorrect += 1;

    details.push({
      id: c.id,
      label: c.label,
      expected: c.expected,
      actual: {
        ownershipD: res.ownershipD.status,
        evidenceE: res.evidenceE.status,
        tradeoffL: res.tradeoffL.status,
        weightedScore: res.weightedScore,
        passed: res.passed,
      },
      passed: allDimsOk && passOk,
    });
  }

  return {
    totalCases: cases.length,
    dimensionTotal: dimTotal,
    dimensionAccuracy: round4(dimTotal === 0 ? 1 : dimCorrect / dimTotal),
    triStateAccuracy: round4(triStateTotal === 0 ? 1 : triStateCorrect / triStateTotal),
    passAccuracy: round4(cases.length === 0 ? 1 : passCorrect / cases.length),
    accuracy: round4(dimTotal === 0 ? 1 : dimCorrect / dimTotal),
    details,
  };
}

function tokenizeQuery(query) {
  const tokens = [];
  const rawParts = query
    .toLowerCase()
    .split(/[\s,，、；;：:（）()\/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  for (const part of rawParts) {
    tokens.push(part);
    // 对长中文词组补充 2-gram 切分，增强模糊召回
    if (/^[\u4e00-\u9fa5]{4,}$/.test(part)) {
      for (let i = 0; i < part.length - 1; i++) {
        tokens.push(part.slice(i, i + 2));
      }
    }
  }
  return [...new Set(tokens)];
}

function loadCatalogIndex() {
  const files = fs
    .readdirSync(SHARDS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const docs = [];

  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(SHARDS_DIR, file), 'utf8'));
    const industryName = String(raw.industryName ?? '').toLowerCase();
    const industryId = String(raw.industryId ?? '').toLowerCase();
    for (const role of raw.roles ?? []) {
      const roleId = String(role.id ?? role.roleId ?? '');
      const title = String(role.title ?? role.roleName ?? '');
      const competencies = (role.competencyModel ?? []).map((c) => c.domain ?? '').join(' ');
      const pitfalls = (role.pitfalls ?? role.corePitfalls ?? []).join(' ');
      const sampleJd = String(role.sampleJd ?? '');
      docs.push({
        roleId,
        industryId,
        title,
        titleLower: title.toLowerCase(),
        idLower: roleId.toLowerCase(),
        industryLower: `${industryId} ${industryName}`,
        metaLower: `${competencies} ${pitfalls}`.toLowerCase(),
        jdLower: sampleJd.toLowerCase(),
      });
    }
  }
  return { shardCount: files.length, docs };
}

function scoreRoleDoc(doc, tokens, rawQueryLower) {
  let score = 0;
  if (doc.titleLower && rawQueryLower.includes(doc.titleLower)) {
    score += 20;
  }
  for (const tok of tokens) {
    const isShort = tok.length <= 2;
    const mult = isShort ? 0.6 : 1.0;
    if (doc.titleLower.includes(tok)) score += 8 * mult;
    if (doc.idLower.includes(tok)) score += 5 * mult;
    if (doc.industryLower.includes(tok)) score += 2.5 * mult;
    if (doc.metaLower.includes(tok)) score += 3.5 * mult;
    if (doc.jdLower.includes(tok)) score += 2.0 * mult;
  }
  return score;
}

function evalCatalogRetrieval(cases) {
  const { shardCount, docs } = loadCatalogIndex();
  let recallSum = 0;
  let ndcgSum = 0;
  let mrrSum = 0;
  const details = [];

  for (const c of cases) {
    const tokens = tokenizeQuery(c.query);
    const rawQueryLower = c.query.toLowerCase();
    const ranked = docs
      .map((doc) => ({ roleId: doc.roleId, title: doc.title, score: scoreRoleDoc(doc, tokens, rawQueryLower) }))
      .sort((a, b) => b.score - a.score || a.roleId.localeCompare(b.roleId));

    const top5 = ranked.slice(0, 5);
    const expectedSet = new Set(c.expectedRoleIds);

    let hits = 0;
    let dcg = 0;
    let firstRank = 0;
    for (let i = 0; i < top5.length; i++) {
      if (expectedSet.has(top5[i].roleId)) {
        hits += 1;
        dcg += 1 / Math.log2(i + 2);
        if (firstRank === 0) firstRank = i + 1;
      }
    }

    const idealCount = Math.min(5, expectedSet.size);
    let idcg = 0;
    for (let i = 0; i < idealCount; i++) {
      idcg += 1 / Math.log2(i + 2);
    }

    const recallAt5 = expectedSet.size === 0 ? 1 : hits / expectedSet.size;
    const ndcgAt5 = idcg === 0 ? 1 : dcg / idcg;
    const rr = firstRank > 0 ? 1 / firstRank : 0;

    recallSum += recallAt5;
    ndcgSum += ndcgAt5;
    mrrSum += rr;

    details.push({
      id: c.id,
      query: c.query,
      expectedRoleIds: c.expectedRoleIds,
      top5RoleIds: top5.map((r) => r.roleId),
      firstRank,
      recallAt5: round4(recallAt5),
      ndcgAt5: round4(ndcgAt5),
    });
  }

  const n = cases.length || 1;
  return {
    totalCases: cases.length,
    shardCount,
    indexedRoles: docs.length,
    recallAt5: round4(recallSum / n),
    ndcgAt5: round4(ndcgSum / n),
    mrrAt5: round4(mrrSum / n),
    details,
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const jsonMode = args.has('--json');

  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'));
  const t0 = performance.now();

  const jdRisk = evalJdRisk(dataset.tasks.jdRisk);
  const factGuard = evalFactGuard(dataset.tasks.factGuard);
  const discreteRubric = evalDiscreteRubric(dataset.tasks.discreteRubric);
  const catalogRetrieval = evalCatalogRetrieval(dataset.tasks.catalogRetrieval);

  const elapsedMs = Math.round(performance.now() - t0);
  const threshold = 0.85;

  const gates = {
    jdRiskPrecision: jdRisk.precision >= threshold,
    jdRiskRecall: jdRisk.recall >= threshold,
    jdRiskAccuracy: jdRisk.accuracy >= threshold,
    factGuardPrecision: factGuard.precision >= threshold,
    factGuardRecall: factGuard.recall >= threshold,
    factGuardAccuracy: factGuard.accuracy >= threshold,
    discreteRubricAccuracy: discreteRubric.dimensionAccuracy >= threshold,
    discreteRubricPassAccuracy: discreteRubric.passAccuracy >= threshold,
    catalogRecallAt5: catalogRetrieval.recallAt5 >= threshold,
    catalogNdcgAt5: catalogRetrieval.ndcgAt5 >= threshold,
  };

  const allPassed = Object.values(gates).every(Boolean);

  const report = {
    version: dataset.version,
    evaluatedAt: new Date().toISOString(),
    elapsedMs,
    threshold,
    totalCases:
      dataset.tasks.jdRisk.length +
      dataset.tasks.factGuard.length +
      dataset.tasks.discreteRubric.length +
      dataset.tasks.catalogRetrieval.length,
    allPassed,
    gates,
    metrics: {
      jdRisk: {
        total: jdRisk.total,
        precision: jdRisk.precision,
        recall: jdRisk.recall,
        f1: jdRisk.f1,
        accuracy: jdRisk.accuracy,
        categoryAccuracy: jdRisk.categoryAccuracy,
      },
      factGuard: {
        total: factGuard.total,
        precision: factGuard.precision,
        recall: factGuard.recall,
        f1: factGuard.f1,
        accuracy: factGuard.accuracy,
        violationKindAccuracy: factGuard.violationKindAccuracy,
      },
      discreteRubric: {
        totalCases: discreteRubric.totalCases,
        dimensionTotal: discreteRubric.dimensionTotal,
        dimensionAccuracy: discreteRubric.dimensionAccuracy,
        triStateAccuracy: discreteRubric.triStateAccuracy,
        passAccuracy: discreteRubric.passAccuracy,
      },
      catalogRetrieval: {
        totalCases: catalogRetrieval.totalCases,
        shardCount: catalogRetrieval.shardCount,
        indexedRoles: catalogRetrieval.indexedRoles,
        recallAt5: catalogRetrieval.recallAt5,
        ndcgAt5: catalogRetrieval.ndcgAt5,
        mrrAt5: catalogRetrieval.mrrAt5,
      },
    },
    details: {
      jdRisk: jdRisk.details,
      factGuard: factGuard.details,
      discreteRubric: discreteRubric.details,
      catalogRetrieval: catalogRetrieval.details,
    },
  };

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(`\n=== CrossExam 离线确定性评测基准 (v${report.version}) ===`);
    console.log(
      `总样例: ${report.totalCases} | 索引分片: ${catalogRetrieval.shardCount} 行业 / ${catalogRetrieval.indexedRoles} 岗位 | 耗时: ${elapsedMs}ms\n`,
    );
    console.log(
      `1. JD 风险黑话检测    | P=${jdRisk.precision.toFixed(4)}  R=${jdRisk.recall.toFixed(4)}  F1=${jdRisk.f1.toFixed(4)}  Acc=${jdRisk.accuracy.toFixed(4)}  CatAcc=${jdRisk.categoryAccuracy.toFixed(4)}`,
    );
    console.log(
      `2. 事实护栏 FactGuard | P=${factGuard.precision.toFixed(4)}  R=${factGuard.recall.toFixed(4)}  F1=${factGuard.f1.toFixed(4)}  Acc=${factGuard.accuracy.toFixed(4)}  KindAcc=${factGuard.violationKindAccuracy.toFixed(4)}`,
    );
    console.log(
      `3. 离散 Rubric 评估   | DimAcc=${discreteRubric.dimensionAccuracy.toFixed(4)}  TriState(null/unknown/strong)=${discreteRubric.triStateAccuracy.toFixed(4)}  PassAcc=${discreteRubric.passAccuracy.toFixed(4)}`,
    );
    console.log(
      `4. 160 岗位分片检索   | Recall@5=${catalogRetrieval.recallAt5.toFixed(4)}  NDCG@5=${catalogRetrieval.ndcgAt5.toFixed(4)}  MRR@5=${catalogRetrieval.mrrAt5.toFixed(4)}`,
    );
    console.log(`\n评测结论: ${allPassed ? 'PASS (所有指标 >= 0.85)' : 'FAIL (存在低于阈值指标)'}\n`);
  }

  if (!allPassed) {
    process.exitCode = 1;
  }
}

main();
