/**
 * 多模型 Provider 预设、纯内存运行时配置与零费用口述演练接口测试。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/http/app.ts';
import {
  clearRuntimeLlmConfig,
  getRuntimeLlmConfig,
  resolveLiveConfig,
} from '../src/llm/index.ts';
import { closeDatabase, migrate, openDatabase } from '../src/store/index.ts';
import type { Db } from '../src/store/index.ts';
import { createScriptedClient } from './scripted.ts';

const JSON_HEADERS = { 'content-type': 'application/json' };

const RESUME = [
  '项目经历',
  '主导重构订单系统，首屏从 2.4s 降到 0.8s，日订单量 30 万。',
  '熟悉 TypeScript 与 Node.js。',
].join(String.fromCharCode(10));

const QUOTE = '首屏从 2.4s 降到 0.8s';

function createPracticeScriptedClient() {
  let probeCalls = 0;
  let totalCalls = 0;
  const client = createScriptedClient((req) => {
    totalCalls += 1;
    if (req.purpose === 'extract') {
      return JSON.stringify({
        claims: [
          { text: '主导订单系统重构，把首屏从 2.4s 降到 0.8s', quote: QUOTE, category: 'achievement', weight: 0.9 },
        ],
      });
    }
    if (req.purpose === 'probe') {
      probeCalls += 1;
      if (probeCalls === 1) {
        return JSON.stringify({
          probes: [
            {
              claimId: 'C1',
              question: '这个 2.4s 降到 0.8s 是怎么测出来的？你在团队里独立负责哪部分？',
              quote: QUOTE,
              rationale: '性能数字与个人归属最容易被追问测量方法',
            },
          ],
        });
      }
      return JSON.stringify({ probes: [] });
    }
    if (req.purpose === 'answer') {
      return JSON.stringify({ answered: true, text: '本地 Chrome 冷启动测的首屏', citedQuotes: [QUOTE] });
    }
    if (req.purpose === 'verdict') {
      return JSON.stringify({
        kind: 'partial',
        confidence: 0.7,
        rationale: '简历写了数字但缺少具体优化步骤和分工边界',
        evidenceQuotes: [QUOTE],
      });
    }
    if (req.purpose === 'suggest') return JSON.stringify({ suggestions: [] });
    if (req.purpose === 'counter') return JSON.stringify({ counters: [] });
    return JSON.stringify({});
  });

  return {
    client,
    getCalls: () => totalCalls,
  };
}

const opened: Db[] = [];
const savedEnv: Record<string, string | undefined> = {};

function clearLlmEnv(): void {
  for (const key of ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    delete process.env[key];
  }
}

function createRig() {
  const db = openDatabase({ path: ':memory:' });
  migrate(db);
  opened.push(db);
  const scripted = createPracticeScriptedClient();
  const app = createApp({ db, client: scripted.client, cassetteDir: '.tmp/fixtures' });
  return { db, app, scripted };
}

afterEach(() => {
  clearRuntimeLlmConfig();
  for (const key of Object.keys(savedEnv)) {
    const original = savedEnv[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
    delete savedEnv[key];
  }
  while (opened.length > 0) {
    const db = opened.pop();
    if (db !== undefined) closeDatabase(db);
  }
});

describe('多模型 Provider 预设与内存运行时配置', () => {
  it('GET /api/providers 返回内置 6 大预设 + custom 及脱敏状态', async () => {
    clearLlmEnv();
    const { app } = createRig();
    const res = await app.request('/api/providers');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      presets: { id: string; baseUrl: string; requiresApiKey: boolean }[];
      active: { source: string; ready: boolean; hasApiKey: boolean; apiKeyPrefix: string };
    };
    const ids = body.presets.map((item) => item.id);
    expect(ids).toEqual(['deepseek', 'qwen', 'glm', 'kimi', 'ollama', 'vllm', 'custom']);
    const ollama = body.presets.find((item) => item.id === 'ollama');
    expect(ollama?.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(ollama?.requiresApiKey).toBe(false);
    expect(body.active.source).toBe('none');
    expect(body.active.ready).toBe(false);
    expect(body.active.hasApiKey).toBe(false);
    expect(body.active.apiKeyPrefix).toBe('');
  });

  it('POST /api/providers/config 写入内存后立即生效、不回传明文 Key，DELETE 后恢复默认', async () => {
    clearLlmEnv();
    const { app } = createRig();
    const secretKey = 'sk-test-super-secret-99887766';

    const setRes = await app.request('/api/providers/config', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        providerId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1/',
        model: 'deepseek-chat',
        apiKey: secretKey,
      }),
    });
    expect(setRes.status).toBe(200);
    const setRaw = await setRes.text();
    expect(setRaw).not.toContain(secretKey);

    const setBody = JSON.parse(setRaw) as {
      ok: boolean;
      active: { source: string; providerId: string; baseUrl: string; model: string; hasApiKey: boolean; apiKeyPrefix: string; ready: boolean };
      live: { ready: boolean; missing: string[] };
    };
    expect(setBody.ok).toBe(true);
    expect(setBody.active.source).toBe('runtime');
    expect(setBody.active.providerId).toBe('deepseek');
    expect(setBody.active.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(setBody.active.model).toBe('deepseek-chat');
    expect(setBody.active.hasApiKey).toBe(true);
    expect(setBody.active.apiKeyPrefix).toBe('sk-t****');
    expect(setBody.active.ready).toBe(true);
    expect(setBody.live.ready).toBe(true);
    expect(setBody.live.missing).toEqual([]);

    // /api/providers 与 /api/health 同样绝不泄露明文 Key，且立即反映就绪态
    const listRes = await app.request('/api/providers');
    const listRaw = await listRes.text();
    expect(listRaw).not.toContain(secretKey);

    const healthRes = await app.request('/api/health');
    const healthRaw = await healthRes.text();
    expect(healthRaw).not.toContain(secretKey);
    const health = JSON.parse(healthRaw) as { model: string; live: { ready: boolean; source: string } };
    expect(health.model).toBe('deepseek-chat');
    expect(health.live.ready).toBe(true);
    expect(health.live.source).toBe('runtime');

    // resolveLiveConfig 无需重启即可读到最新配置
    const resolved = resolveLiveConfig();
    expect(resolved.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(resolved.model).toBe('deepseek-chat');
    expect(resolved.apiKey).toBe(secretKey);

    // DELETE 清除内存配置后恢复 .env（此时 .env 为空 -> ready 回到 false）
    const delRes = await app.request('/api/providers/config', { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; active: { source: string; ready: boolean }; live: { ready: boolean } };
    expect(delBody.ok).toBe(true);
    expect(delBody.active.source).toBe('none');
    expect(delBody.active.ready).toBe(false);
    expect(delBody.live.ready).toBe(false);
    expect(getRuntimeLlmConfig()).toBeNull();
  });

  it('非法 baseUrl 或缺失 model 时返回 400', async () => {
    clearLlmEnv();
    const { app } = createRig();

    for (const badUrl of ['ftp://127.0.0.1:11434/v1', 'not-a-url', 'javascript:alert(1)', '']) {
      const res = await app.request('/api/providers/config', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ providerId: 'custom', baseUrl: badUrl, model: 'my-model' }),
      });
      expect(res.status).toBe(400);
    }

    const noModelRes = await app.request('/api/providers/config', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ providerId: 'custom', baseUrl: 'https://example.com/v1', model: '   ' }),
    });
    expect(noModelRes.status).toBe(400);
  });

  it('Ollama 本地模型免 API Key 即可就绪，/api/health 与 resolveLiveConfig 均放行', async () => {
    clearLlmEnv();
    const { app } = createRig();

    const res = await app.request('/api/providers/config', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        providerId: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'qwen2.5:7b',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      active: { hasApiKey: boolean; requiresApiKey: boolean; ready: boolean; missing: string[] };
      live: { ready: boolean; missing: string[] };
    };
    expect(body.active.hasApiKey).toBe(false);
    expect(body.active.requiresApiKey).toBe(false);
    expect(body.active.ready).toBe(true);
    expect(body.active.missing).toEqual([]);
    expect(body.live.ready).toBe(true);

    const healthRes = await app.request('/api/health');
    const health = (await healthRes.json()) as { live: { ready: boolean; missing: string[] } };
    expect(health.live.ready).toBe(true);
    expect(health.live.missing).toEqual([]);

    const resolved = resolveLiveConfig();
    expect(resolved.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(resolved.model).toBe('qwen2.5:7b');
    expect(resolved.apiKey).toBe('');
  });
});

describe('零费用真人单题口述演练评分接口', () => {
  it('POST /api/sessions/:id/claims/:claimId/practice 离线启发式评分并抽取可验证事实，全程零模型调用', async () => {
    const { app, scripted } = createRig();

    const createRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ resumeText: RESUME, jobTitle: '后端工程师' }),
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: string };

    const runRes = await app.request('/api/sessions/' + id + '/run?stream=0', { method: 'POST' });
    expect(runRes.status).toBe(200);

    const callsBeforePractice = scripted.getCalls();

    // 高质量口述回答：含前后对比量化、具体排查与优化动作、个人归属边界、回应追问关键词
    const strongRes = await app.request('/api/sessions/' + id + '/claims/C1/practice', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        answer:
          '订单系统重构由我独立负责首屏加载链路和接口聚合模块，团队共 4 人分工协作。我们用 Chrome Lighthouse 冷启动采样 500 次做基准测试，排查定位到 3 个串行查询瓶颈；通过引入 Redis 缓存、拆分异步接口和优化 SQL 索引，把首屏耗时从 2.4s 降到 0.8s，同时支撑日订单量 30 万稳定运行。',
      }),
    });
    expect(strongRes.status).toBe(200);
    const strong = (await strongRes.json()) as {
      score: number;
      level: string;
      feedback: string;
      missingPoints: string[];
      verifiedFacts: string[];
    };
    expect(strong.score).toBeGreaterThanOrEqual(80);
    expect(strong.level).toBe('solid');
    expect(strong.feedback.length).toBeGreaterThan(10);
    expect(strong.verifiedFacts.length).toBeGreaterThan(0);

    // 泛泛而谈的低质量回答：缺数字、缺动作、缺归属、未回应追问
    const weakRes = await app.request('/api/sessions/' + id + '/claims/C1/practice', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        answer: '当时大家一起做了些改动，效果还不错，领导和同事都挺满意的。',
      }),
    });
    expect(weakRes.status).toBe(200);
    const weak = (await weakRes.json()) as {
      score: number;
      level: string;
      feedback: string;
      missingPoints: string[];
      verifiedFacts: string[];
    };
    expect(weak.score).toBeLessThan(55);
    expect(weak.level).toBe('weak');
    expect(weak.missingPoints.length).toBeGreaterThanOrEqual(3);
    expect(weak.verifiedFacts).toEqual([]);

    // 确认全程零 LLM 调用
    expect(scripted.getCalls()).toBe(callsBeforePractice);

    // 边界错误：回答太短 / 主张不存在 / 会话不存在
    const shortRes = await app.request('/api/sessions/' + id + '/claims/C1/practice', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answer: '太短' }),
    });
    expect(shortRes.status).toBe(400);

    const missingClaimRes = await app.request('/api/sessions/' + id + '/claims/C999/practice', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answer: '这是一段足够长但主张编号不存在的回答内容。' }),
    });
    expect(missingClaimRes.status).toBe(404);

    const missingSessionRes = await app.request('/api/sessions/non-existent/claims/C1/practice', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answer: '这是一段足够长但会话不存在的回答内容。' }),
    });
    expect(missingSessionRes.status).toBe(404);
  });
});
