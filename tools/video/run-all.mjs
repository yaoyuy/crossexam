// 一键串联渲染国赛新版 1080p 演示视频：
// 刷新证据日志 → Edge TTS 旁白合成 → 逐句 ASS 字幕 → 静态证据页 → 真浏览器录屏(b1–b5) → 证据页录屏(b6–b11) → 分段编码 → 合成总片
// 默认使用独立临时端口 8798 与隔离库 .tmp/video/video-v2.db，绝不干扰已运行的 8787 端口；
// 也可通过 VIDEO_APP_URL=http://127.0.0.1:8787/ 复用外部服务。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO_ROOT, VIDEO_TMP } from './lib.mjs';

const NODE = process.execPath;
const VIDEO_DIR = join(REPO_ROOT, 'tools', 'video');
const TEMP_PORT = Number(process.env['VIDEO_TEMP_PORT'] || 8798);
const TEMP_DB = join(VIDEO_TMP, 'video-v2.db');
const args = new Set(process.argv.slice(2));
const skipNarrate = args.has('--skip-narrate');
const skipVerify = args.has('--skip-verify');

mkdirSync(VIDEO_TMP, { recursive: true });

function runStep(label, script, stepArgs = [], extraEnv = {}) {
  console.log('\n=== [' + label + '] ===');
  execFileSync(NODE, [join(VIDEO_DIR, script), ...stepArgs], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  });
}

function captureCmd(label, cmd, cmdArgs, outFile) {
  console.log('\n=== [' + label + '] ===');
  const res = spawnSync(cmd, cmdArgs, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 32 * 1024 * 1024,
  });
  const text = String(res.stdout ?? '') + String(res.stderr ?? '');
  writeFileSync(outFile, text, 'utf8');
  if (res.status !== 0) {
    console.error(text.slice(-1500));
    throw new Error(label + ' 执行失败，退出码 ' + res.status);
  }
  console.log('已写入', outFile);
}

async function waitForHealth(url, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(url + 'api/health');
      if (r.ok) return true;
    } catch { /* 等待启动 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('临时服务启动超时：' + url);
}

function stopProcTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch { /* ignore */ }
}

// 1. 刷新实时评测与门禁日志（供 b8/b9/b10 证据页直接展示真值）
captureCmd('刷新 eval.log', 'npm', ['run', 'eval'], join(VIDEO_TMP, 'eval.log'));
captureCmd('刷新 smoke.log', 'npm', ['run', 'smoke'], join(VIDEO_TMP, 'smoke.log'));
if (!skipVerify) {
  captureCmd('刷新 verify.log', 'npm', ['run', 'verify'], join(VIDEO_TMP, 'verify.log'));
}

// 2. 旁白合成 + 逐句字幕时间轴（先拿到每段精确时长，录屏自动按时长对齐）
if (!skipNarrate) {
  runStep('合成 11 段 Edge TTS 旁白', 'narrate.mjs');
}
runStep('生成逐句 ASS 字幕', 'cues.mjs');

// 3. 生成 b6–b11 静态证据页
runStep('生成静态证据页', 'pages.mjs');

// 4. 录屏 b1–b5（独立临时端口 8798 + 干净库，结束后强制清理，不碰 8787）
let tempServer = null;
let appUrl = process.env['VIDEO_APP_URL'] || '';
if (!appUrl) {
  rmSync(TEMP_DB, { force: true });
  rmSync(TEMP_DB + '-wal', { force: true });
  rmSync(TEMP_DB + '-shm', { force: true });
  appUrl = `http://127.0.0.1:${TEMP_PORT}/`;
  console.log('\n=== [启动独立临时录屏服务 ' + appUrl + '] ===');
  tempServer = spawn(NODE, ['packages/server/src/bin/serve.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      CROSSEXAM_PORT: String(TEMP_PORT),
      CROSSEXAM_DB: TEMP_DB,
    },
    stdio: 'ignore',
  });
}

try {
  await waitForHealth(appUrl);
  runStep('录屏 b1–b5（产品实机演示）', 'record.mjs', ['b1', 'b2', 'b3', 'b4', 'b5'], {
    VIDEO_APP_URL: appUrl,
  });
} finally {
  if (tempServer) {
    console.log('\n=== [关闭临时录屏服务 :' + TEMP_PORT + '] ===');
    stopProcTree(tempServer);
  }
}

// 5. 录屏 b6–b11（AI 协同过程复现 + 工程门禁 + 结语）
runStep('录屏 b6–b11（AI 协同与证据页）', 'record2.mjs', ['b6', 'b7', 'b8', 'b9', 'b10', 'b11']);

// 6. 分段编码 + 合成最终 1080p MP4
runStep('分段编码 1080p + 烧录字幕', 'build.mjs');
runStep('拼接总片与淡入淡出', 'assemble.mjs');
console.log('\n✅ 全链路 1080p 演示视频渲染完成！');
