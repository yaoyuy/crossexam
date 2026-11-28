/**
 * 20 行业题库分片加载器、SQLite 持久化收藏夹、快照备份与确定性工具 HTTP 接口测试。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { INDUSTRY_METAS, validateIndustryShard } from '@crossexam/shared';
import type {
  DiscreteRubricResult,
  FactAuditResult,
  IndustryShard,
  JdRiskReport,
  LevelCalibrationProfile,
  RoleCatalogEntry,
} from '@crossexam/shared';
import {
  clearCatalogCache,
  getCatalogIndex,
  getIndustryShard,
  getRoleById,
  listAllIndustryShards,
} from '../src/catalog/loader.ts';
import type { CatalogIndex } from '../src/catalog/loader.ts';
import { createApp } from '../src/http/app.ts';
import { closeDatabase, openDatabase } from '../src/store/index.ts';
import type { Db, FavoritesRecord } from '../src/store/index.ts';

describe('20 行业题库分片加载器与校验', () => {
  beforeEach(() => {
    clearCatalogCache();
  });

  it('全部 20 个行业分片均通过 validateIndustryShard，总计 160 岗位与 1600 条话术', () => {
    const index = getCatalogIndex();
    expect(index.totalIndustries).toBe(20);
    expect(index.industries).toHaveLength(20);
    expect(index.totalRoles).toBe(160);
    expect(index.roles).toHaveLength(160);
    expect(index.totalScripts).toBe(1600);

    const shards = listAllIndustryShards();
    expect(shards).toHaveLength(20);

    let roleCount = 0;
    let scriptCount = 0;
    const seenRoleIds = new Set<string>();

    for (const meta of INDUSTRY_METAS) {
      const shard = getIndustryShard(meta.industryId);
      expect(shard).not.toBeNull();
      const validation = validateIndustryShard(shard);
      expect(validation.ok).toBe(true);
      if (validation.ok) {
        expect(validation.value.roles).toHaveLength(8);
        roleCount += validation.value.roles.length;
        for (const role of validation.value.roles) {
          expect(seenRoleIds.has(role.roleId)).toBe(false);
          seenRoleIds.add(role.roleId);
          expect(role.scripts).toHaveLength(10);
          scriptCount += role.scripts.length;
        }
      }
    }

    expect(roleCount).toBe(160);
    expect(scriptCount).toBe(1600);
  });

  it('支持按需加载单个行业分片与单个岗位，并命中进程内缓存', () => {
    const first = getIndustryShard('tech-internet');
    const second = getIndustryShard('tech-internet');
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(first?.roles).toHaveLength(8);

    const role = getRoleById('sw-backend-engineer');
    expect(role).not.toBeNull();
    expect(role?.industryId).toBe('tech-internet');
    expect(role?.scripts).toHaveLength(10);

    expect(getIndustryShard('non-existent-industry')).toBeNull();
    expect(getIndustryShard('../secret')).toBeNull();
    expect(getRoleById('non-existent-role')).toBeNull();
  });
});

describe('HTTP 路由：题库分片、收藏夹、备份快照与确定性工具', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    clearCatalogCache();
    db = openDatabase({ path: ':memory:' });
    app = createApp({ db });
  });

  afterEach(() => {
    closeDatabase(db);
  });

  it('GET /api/catalog/index 返回 20 行业元数据与 160 岗位轻量索引', async () => {
    const res = await app.request('/api/catalog/index');
    expect(res.status).toBe(200);
    const body = (await res.json()) as CatalogIndex;
    expect(body.totalIndustries).toBe(20);
    expect(body.totalRoles).toBe(160);
    expect(body.totalScripts).toBe(1600);
    expect(body.industries).toHaveLength(20);
    expect(body.roles).toHaveLength(160);
    expect(body.roles.some((r) => r.roleId === 'sw-backend-engineer')).toBe(true);
  });

  it('GET /api/catalog/industries/:industryId 按需返回完整分片，不存在返回 404', async () => {
    const okRes = await app.request('/api/catalog/industries/tech-internet');
    expect(okRes.status).toBe(200);
    const shard = (await okRes.json()) as IndustryShard;
    expect(shard.industryId).toBe('tech-internet');
    expect(shard.roles).toHaveLength(8);
    expect(shard.roles.reduce((sum, r) => sum + r.scripts.length, 0)).toBe(80);

    const notFoundRes = await app.request('/api/catalog/industries/does-not-exist');
    expect(notFoundRes.status).toBe(404);
  });

  it('GET /api/catalog/roles/:roleId 按需返回单岗位详情，不存在返回 404', async () => {
    const okRes = await app.request('/api/catalog/roles/sw-backend-engineer');
    expect(okRes.status).toBe(200);
    const role = (await okRes.json()) as RoleCatalogEntry;
    expect(role.roleId).toBe('sw-backend-engineer');
    expect(role.industryId).toBe('tech-internet');
    expect(role.scripts).toHaveLength(10);

    const notFoundRes = await app.request('/api/catalog/roles/no-such-role');
    expect(notFoundRes.status).toBe(404);
  });

  it('GET/PUT /api/favorites 持久化读写 SQLite 收藏夹并校验非法载荷，GET /api/backup/snapshot 导出快照', async () => {
    const initialRes = await app.request('/api/favorites');
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as FavoritesRecord;
    expect(initial.roleIds).toEqual([]);
    expect(initial.scripts).toEqual([]);
    expect(initial.updatedAt).toBeNull();

    const payload = {
      roleIds: ['sw-backend-engineer', 'sw-frontend-engineer', 'sw-backend-engineer'],
      scripts: [
        {
          id: 'sw-backend-engineer-b1',
          roleId: 'sw-backend-engineer',
          roleTitle: '后端开发工程师',
          tier: 'basic',
          question: '请拆解你独立负责的高并发接口设计与压测口径？',
          note: '重点准备 QPS 与 P99 数据',
          tag: '高频必考',
          savedAt: '2026-11-28T08:00:00.000Z',
        },
      ],
    };

    const putRes = await app.request('/api/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    expect(putRes.status).toBe(200);
    const saved = (await putRes.json()) as FavoritesRecord;
    expect(saved.roleIds).toEqual(['sw-backend-engineer', 'sw-frontend-engineer']);
    expect(saved.scripts).toHaveLength(1);
    expect(saved.scripts[0]?.id).toBe('sw-backend-engineer-b1');
    expect(typeof saved.updatedAt).toBe('string');

    const afterRes = await app.request('/api/favorites');
    expect(afterRes.status).toBe(200);
    const loaded = (await afterRes.json()) as FavoritesRecord;
    expect(loaded).toEqual(saved);

    const badRes = await app.request('/api/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleIds: 'not-an-array', scripts: [] }),
    });
    expect(badRes.status).toBe(400);

    const snapshotRes = await app.request('/api/backup/snapshot');
    expect(snapshotRes.status).toBe(200);
    const snapshot = (await snapshotRes.json()) as {
      version: number;
      exportedAt: string;
      favorites: FavoritesRecord;
      recentSessions: unknown[];
    };
    expect(snapshot.version).toBe(1);
    expect(typeof snapshot.exportedAt).toBe('string');
    expect(snapshot.favorites).toEqual(saved);
    expect(Array.isArray(snapshot.recentSessions)).toBe(true);
  });

  it('POST /api/tools/jd-risk 调用 analyzeJdRisks 返回风险命中报告', async () => {
    const res = await app.request('/api/tools/jd-risk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jdText: '岗位要求抗压能力强、适应大小周与弹性加班，薪资面议，提供极具竞争力的期权大饼。',
      }),
    });
    expect(res.status).toBe(200);
    const report = (await res.json()) as JdRiskReport;
    expect(report.summary.totalHits).toBeGreaterThan(0);
    expect(report.hits.length).toBe(report.summary.totalHits);

    const badRes = await app.request('/api/tools/jd-risk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(badRes.status).toBe(400);
  });

  it('POST /api/tools/fact-guard 调用 auditResumeFacts 审计简历改写事实一致性', async () => {
    const okRes = await app.request('/api/tools/fact-guard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceText: '我独立负责订单接口优化，将平均响应时间从 500ms 降到 200ms，日均请求 1.2万。',
        targetText: '我独立负责订单接口优化，将平均响应时间从 0.5s 降到 200ms，日均请求 12,000。',
      }),
    });
    expect(okRes.status).toBe(200);
    const okAudit = (await okRes.json()) as FactAuditResult;
    expect(okAudit.passed).toBe(true);

    const failRes = await app.request('/api/tools/fact-guard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceText: '协助团队维护后端服务，接口延迟 500ms。',
        targetText: '独立主导整个公司后端架构重构，接口延迟降至 50ms，支撑 100万 QPS。',
      }),
    });
    expect(failRes.status).toBe(200);
    const failAudit = (await failRes.json()) as FactAuditResult;
    expect(failAudit.passed).toBe(false);
    expect(failAudit.violations.length).toBeGreaterThan(0);
  });

  it('POST /api/tools/rubric 调用 evaluateDiscreteRubric 与 getCalibrationProfile', async () => {
    const res = await app.request('/api/tools/rubric', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answerText:
          '这个模块是我一个人独立设计并编码实现的。上线后通过灰度对照测试，订单查询 P99 从 420ms 降到 110ms，错误率从 0.8% 降到 0.1%。当初在本地缓存和 Redis 集群之间做过权衡，为了控制内存成本和数据一致性风险，最终选择了短 TTL Redis 加布隆过滤器方案。',
        claimText: '独立优化订单查询链路，P99 显著下降',
        level: 'senior',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as DiscreteRubricResult & {
      calibration: LevelCalibrationProfile;
    };
    expect(body.level).toBe('senior');
    expect(body.calibration.level).toBe('senior');
    expect(body.calibration.passScore).toBe(80);
    expect(body.ownershipD.dimension).toBe('ownershipD');
    expect(body.evidenceE.dimension).toBe('evidenceE');
    expect(body.tradeoffL.dimension).toBe('tradeoffL');
    expect(typeof body.weightedScore).toBe('number');
  });
});
