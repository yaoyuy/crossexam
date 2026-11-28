/**
 * CrossExam 二期服务端持久化与评测接口测试：
 * - SQLite v12 迁移（含 v11 → v12 无损升级）与 getKvValue / setKvValue
 * - /api/workspace/{companies,weaknesses,custom-bank} 读写与校验
 * - GET /api/backup/snapshot + POST /api/backup/restore 全量备份恢复往返与 zod 校验
 * - GET /api/eval/summary 优雅降级、安全子进程执行与结果缓存
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/http/app.ts';
import {
  SCHEMA_VERSION,
  closeDatabase,
  getFavorites,
  getKvValue,
  migrate,
  openDatabase,
  setKvValue,
} from '../src/store/index.ts';
import type { Db, FavoritesRecord } from '../src/store/index.ts';

describe('SQLite v12 迁移与通用 KV 存储（user_kv_store）', () => {
  it('SCHEMA_VERSION 为 12，新建库自动创建 user_kv_store 表', () => {
    expect(SCHEMA_VERSION).toBe(12);
    const db = openDatabase({ path: ':memory:' });
    try {
      const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
      expect(versionRow?.user_version).toBe(12);
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_kv_store'")
        .all() as unknown as { name: string }[];
      expect(tables).toHaveLength(1);
    } finally {
      closeDatabase(db);
    }
  });

  it('v11 老库零破坏升级到 v12：保留既有 user_favorites 数据并建好 user_kv_store', () => {
    const legacy = openDatabase({ path: ':memory:', skipMigrate: true });
    try {
      legacy.exec(
        'CREATE TABLE user_favorites (key TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL)',
      );
      legacy
        .prepare('INSERT INTO user_favorites (key, payload, updated_at) VALUES (?, ?, ?)')
        .run(
          'default',
          JSON.stringify({ roleIds: ['sw-backend-engineer'], scripts: [] }),
          '2026-11-28T00:00:00.000Z',
        );
      legacy.exec('PRAGMA user_version = 11');

      expect(migrate(legacy)).toBe(12);
      const fav = getFavorites(legacy);
      expect(fav.roleIds).toEqual(['sw-backend-engineer']);
      expect(fav.updatedAt).toBe('2026-11-28T00:00:00.000Z');

      const saved = setKvValue(legacy, 'workspace', 'companies', { companies: [{ id: 'c1', name: '字节跳动' }] });
      expect(saved.value.companies).toHaveLength(1);
      const loaded = getKvValue(legacy, 'workspace', 'companies', { companies: [] });
      expect(loaded.value).toEqual({ companies: [{ id: 'c1', name: '字节跳动' }] });
    } finally {
      closeDatabase(legacy);
    }
  });

  it('getKvValue / setKvValue 支持命名空间隔离、幂等覆盖与损坏 JSON 安全回退', () => {
    const db = openDatabase({ path: ':memory:' });
    try {
      const missing = getKvValue(db, 'workspace', 'companies', { companies: [] });
      expect(missing.value).toEqual({ companies: [] });
      expect(missing.updatedAt).toBeNull();

      setKvValue(db, 'workspace', 'companies', { companies: ['A'] }, '2026-11-28T01:00:00.000Z');
      setKvValue(db, 'other', 'companies', { companies: ['B'] }, '2026-11-28T01:00:00.000Z');
      expect(getKvValue(db, 'workspace', 'companies', { companies: [] }).value).toEqual({ companies: ['A'] });
      expect(getKvValue(db, 'other', 'companies', { companies: [] }).value).toEqual({ companies: ['B'] });

      setKvValue(db, 'workspace', 'companies', { companies: ['A', 'C'] }, '2026-11-28T02:00:00.000Z');
      const updated = getKvValue(db, 'workspace', 'companies', { companies: [] });
      expect(updated.value).toEqual({ companies: ['A', 'C'] });
      expect(updated.updatedAt).toBe('2026-11-28T02:00:00.000Z');

      // 模拟损坏的 JSON 载荷，验证不会抛错且回退至 fallback
      db.prepare('UPDATE user_kv_store SET payload = ? WHERE namespace = ? AND key = ?').run(
        '{not-valid-json',
        'workspace',
        'companies',
      );
      const fallback = getKvValue(db, 'workspace', 'companies', { companies: ['safe'] });
      expect(fallback.value).toEqual({ companies: ['safe'] });
    } finally {
      closeDatabase(db);
    }
  });
});

describe('HTTP 路由：工作台持久化、全量备份恢复与评测接口', () => {
  let db: Db;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = openDatabase({ path: ':memory:' });
    app = createApp({ db });
  });

  afterEach(() => {
    closeDatabase(db);
  });

  it('GET/PUT /api/workspace/{companies,weaknesses,custom-bank} 持久化读写并拒绝非法载荷', async () => {
    // 1. companies
    const initCompaniesRes = await app.request('/api/workspace/companies');
    expect(initCompaniesRes.status).toBe(200);
    const initCompanies = (await initCompaniesRes.json()) as Record<string, unknown>;
    expect(initCompanies['companies']).toEqual([]);
    expect(initCompanies['updatedAt']).toBeNull();

    const companiesPayload = {
      companies: [
        { id: 'comp-1', name: '示例科技', stage: '面试中', roles: ['后端研发', '基础设施'] },
      ],
      branches: [
        { id: 'br-main', parentId: null, label: '主干简历 v1' },
        { id: 'br-infra', parentId: 'br-main', label: '基础设施定制分支' },
      ],
      activeCompanyId: 'comp-1',
    };
    const putCompaniesRes = await app.request('/api/workspace/companies', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(companiesPayload),
    });
    expect(putCompaniesRes.status).toBe(200);
    const savedCompanies = (await putCompaniesRes.json()) as Record<string, unknown>;
    expect(savedCompanies['companies']).toEqual(companiesPayload.companies);
    expect(savedCompanies['branches']).toEqual(companiesPayload.branches);
    expect(typeof savedCompanies['updatedAt']).toBe('string');

    const getCompaniesRes = await app.request('/api/workspace/companies');
    expect(await getCompaniesRes.json()).toEqual(savedCompanies);

    const badCompaniesRes = await app.request('/api/workspace/companies', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companies: 'not-an-array' }),
    });
    expect(badCompaniesRes.status).toBe(400);

    // 2. weaknesses
    const weaknessesPayload = {
      items: [
        { id: 'w-1', claimId: 'C1', verdict: 'unsupported', note: '补充 P99 压测口径' },
      ],
    };
    const putWeakRes = await app.request('/api/workspace/weaknesses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(weaknessesPayload),
    });
    expect(putWeakRes.status).toBe(200);
    const savedWeak = (await putWeakRes.json()) as Record<string, unknown>;
    expect(savedWeak['items']).toEqual(weaknessesPayload.items);
    expect((await (await app.request('/api/workspace/weaknesses')).json())).toEqual(savedWeak);

    const badWeakRes = await app.request('/api/workspace/weaknesses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: 'not-json',
    });
    expect(badWeakRes.status).toBe(400);

    // 3. custom-bank
    const customBankPayload = {
      items: [{ id: 'cb-1', question: '解释分布式锁续期与时钟漂移风险', tag: '自定义导入' }],
      roles: [{ roleId: 'custom-distributed', title: '分布式系统专家' }],
      scripts: [{ id: 'cs-1', question: '如何设计高可用选主机制？' }],
    };
    const putBankRes = await app.request('/api/workspace/custom-bank', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(customBankPayload),
    });
    expect(putBankRes.status).toBe(200);
    const savedBank = (await putBankRes.json()) as Record<string, unknown>;
    expect(savedBank['items']).toEqual(customBankPayload.items);
    expect(savedBank['roles']).toEqual(customBankPayload.roles);
    expect((await (await app.request('/api/workspace/custom-bank')).json())).toEqual(savedBank);

    const badBankRes = await app.request('/api/workspace/custom-bank', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: 42 }),
    });
    expect(badBankRes.status).toBe(400);
  });

  it('GET /api/backup/snapshot 与 POST /api/backup/restore 完成全量四域数据导出与跨库恢复往返', async () => {
    await app.request('/api/favorites', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roleIds: ['sw-backend-engineer'],
        scripts: [
          {
            id: 'fav-1',
            roleId: 'sw-backend-engineer',
            roleTitle: '后端开发工程师',
            tier: 'advanced',
            question: '高并发场景下如何避免缓存击穿？',
            savedAt: '2026-11-28T08:00:00.000Z',
          },
        ],
      }),
    });
    await app.request('/api/workspace/companies', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companies: [{ id: 'c-1', name: '云启科技' }],
        branches: [{ id: 'b-1', parentId: null, name: '主干' }],
        activeCompanyId: 'c-1',
      }),
    });
    await app.request('/api/workspace/weaknesses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: 'w-1', text: '缺少灰度回滚指标' }],
      }),
    });
    await app.request('/api/workspace/custom-bank', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: 'q-1', question: '手写令牌桶限流器' }],
        roles: [],
        scripts: [],
      }),
    });

    const snapRes = await app.request('/api/backup/snapshot');
    expect(snapRes.status).toBe(200);
    const snapshot = (await snapRes.json()) as {
      version: number;
      exportedAt: string;
      favorites: FavoritesRecord;
      companies: Record<string, unknown>;
      weaknesses: Record<string, unknown>;
      customBank: Record<string, unknown>;
      recentSessions: unknown[];
    };
    expect(snapshot.version).toBe(1);
    expect(snapshot.favorites.roleIds).toEqual(['sw-backend-engineer']);
    expect(snapshot.companies['activeCompanyId']).toBe('c-1');
    expect(snapshot.weaknesses['items']).toHaveLength(1);
    expect(snapshot.customBank['items']).toHaveLength(1);

    // 将导出的快照恢复到全新的独立 SQLite 库中
    const targetDb = openDatabase({ path: ':memory:' });
    try {
      const targetApp = createApp({ db: targetDb });
      const restoreRes = await targetApp.request('/api/backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      });
      expect(restoreRes.status).toBe(200);
      const restoredBody = (await restoreRes.json()) as {
        ok: boolean;
        restored: Record<string, boolean>;
      };
      expect(restoredBody.ok).toBe(true);
      expect(restoredBody.restored).toEqual({
        favorites: true,
        companies: true,
        weaknesses: true,
        customBank: true,
      });

      const targetFav = (await (await targetApp.request('/api/favorites')).json()) as FavoritesRecord;
      expect(targetFav.roleIds).toEqual(['sw-backend-engineer']);
      expect(targetFav.scripts).toHaveLength(1);

      const targetComp = (await (await targetApp.request('/api/workspace/companies')).json()) as Record<string, unknown>;
      expect(targetComp['companies']).toEqual([{ id: 'c-1', name: '云启科技' }]);
      expect(targetComp['activeCompanyId']).toBe('c-1');

      const targetWeak = (await (await targetApp.request('/api/workspace/weaknesses')).json()) as Record<string, unknown>;
      expect(targetWeak['items']).toEqual([{ id: 'w-1', text: '缺少灰度回滚指标' }]);

      const targetBank = (await (await targetApp.request('/api/workspace/custom-bank')).json()) as Record<string, unknown>;
      expect(targetBank['items']).toEqual([{ id: 'q-1', question: '手写令牌桶限流器' }]);
    } finally {
      closeDatabase(targetDb);
    }
  });

  it('POST /api/backup/restore 拒绝空对象、非法 JSON 与字段结构错误（返回 400）', async () => {
    const emptyRes = await app.request('/api/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(emptyRes.status).toBe(400);

    const malformedRes = await app.request('/api/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    expect(malformedRes.status).toBe(400);

    const invalidTypeRes = await app.request('/api/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        favorites: { roleIds: 'not-array', scripts: [] },
      }),
    });
    expect(invalidTypeRes.status).toBe(400);
  });

  it('GET /api/eval/summary 在脚本未就绪时优雅返回 { ready: false, suites: [] }，就绪时执行并缓存', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'crossexam-eval-test-'));
    try {
      // 1. 脚本不存在：优雅返回 200 + ready: false
      const missingApp = createApp({
        db,
        evalScriptPath: join(tmpDir, 'non-existent-run-eval.mjs'),
      });
      const missingRes = await missingApp.request('/api/eval/summary');
      expect(missingRes.status).toBe(200);
      const missingBody = (await missingRes.json()) as {
        ready: boolean;
        suites: unknown[];
      };
      expect(missingBody.ready).toBe(false);
      expect(missingBody.suites).toEqual([]);

      // 2. 脚本就绪：执行 --json 并缓存结果，?refresh=1 强制重跑
      const goodScript = join(tmpDir, 'run-eval.mjs');
      writeFileSync(
        goodScript,
        [
          'const hasJson = process.argv.includes("--json");',
          'const payload = {',
          '  generatedAt: new Date().toISOString(),',
          '  hasJsonFlag: hasJson,',
          '  summary: { total: 2, passed: 2, passRate: 1 },',
          '  suites: [',
          '    { id: "fact-guard", name: "事实防幻觉", passed: 10, total: 10 },',
          '    { id: "jd-risk", name: "JD 风险识别", passed: 8, total: 8 },',
          '  ],',
          '};',
          'process.stdout.write(JSON.stringify(payload));',
        ].join('\n'),
        'utf-8',
      );
      const readyApp = createApp({ db, evalScriptPath: goodScript });

      const firstRes = await readyApp.request('/api/eval/summary');
      expect(firstRes.status).toBe(200);
      const firstBody = (await firstRes.json()) as {
        ready: boolean;
        cached: boolean;
        hasJsonFlag: boolean;
        suites: Array<{ id: string }>;
      };
      expect(firstBody.ready).toBe(true);
      expect(firstBody.cached).toBe(false);
      expect(firstBody.hasJsonFlag).toBe(true);
      expect(firstBody.suites).toHaveLength(2);

      const secondRes = await readyApp.request('/api/eval/summary');
      expect(secondRes.status).toBe(200);
      const secondBody = (await secondRes.json()) as {
        ready: boolean;
        cached: boolean;
        suites: Array<{ id: string }>;
      };
      expect(secondBody.ready).toBe(true);
      expect(secondBody.cached).toBe(true);
      expect(secondBody.suites).toHaveLength(2);

      const refreshRes = await readyApp.request('/api/eval/summary?refresh=1');
      expect(refreshRes.status).toBe(200);
      const refreshBody = (await refreshRes.json()) as { ready: boolean; cached: boolean };
      expect(refreshBody.ready).toBe(true);
      expect(refreshBody.cached).toBe(false);

      // 3. 脚本异常退出或输出非 JSON 时不抛 500
      const brokenScript = join(tmpDir, 'broken-eval.mjs');
      writeFileSync(brokenScript, 'process.stdout.write("not-json");', 'utf-8');
      const brokenApp = createApp({ db, evalScriptPath: brokenScript });
      const brokenRes = await brokenApp.request('/api/eval/summary');
      expect(brokenRes.status).toBe(200);
      const brokenBody = (await brokenRes.json()) as { ready: boolean; suites: unknown[] };
      expect(brokenBody.ready).toBe(false);
      expect(brokenBody.suites).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
