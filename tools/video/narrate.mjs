// 分段合成：一句一段，逐段写 mp3，再用 ffmpeg 拼成 audio/<beat>.mp3（一次性喂长文本会被 Edge 掐断）
import { mkdirSync, statSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BEATS } from './lines.mjs';
import { FFMPEG, REPO_ROOT, VIDEO_TMP } from './lib.mjs';

/** 动态解析 msedge-tts：优先加载 .tmp/vtools，其次兼容根 node_modules，不污染根 package.json */
async function loadMsEdgeTts() {
  const candidates = [
    join(REPO_ROOT, '.tmp', 'vtools', 'node_modules', 'msedge-tts', 'dist', 'index.js'),
    join(REPO_ROOT, 'node_modules', 'msedge-tts', 'dist', 'index.js'),
  ];
  for (const entry of candidates) {
    if (existsSync(entry)) {
      const mod = await import(pathToFileURL(entry).href);
      return mod.default ?? mod;
    }
  }
  const reqDirs = [
    join(REPO_ROOT, '.tmp', 'vtools', 'package.json'),
    join(REPO_ROOT, 'package.json'),
  ];
  for (const base of reqDirs) {
    try {
      const req = createRequire(base);
      return req('msedge-tts');
    } catch { /* 继续尝试下一个解析路径 */ }
  }
  return import('msedge-tts');
}

const { MsEdgeTTS, OUTPUT_FORMAT } = await loadMsEdgeTts();

const ROOT = join(VIDEO_TMP, 'audio');
const RAW = join(ROOT, 'raw');
mkdirSync(RAW, { recursive: true });

const split = (text) => text
  .split(/(?<=[。？！；])/)
  .map((s) => s.trim())
  .filter((s) => s.length > 0)
  .reduce((acc, s) => {
    // 太短的句子跟前一句合并，避免一句话被切成两个气口
    if (acc.length > 0 && (acc[acc.length - 1] + s).length <= 60) acc[acc.length - 1] += s;
    else acc.push(s);
    return acc;
  }, []);

const only = process.argv.slice(2);
for (const beat of BEATS) {
  if (only.length > 0 && !only.includes(beat.id)) continue;
  const dir = join(RAW, beat.id);
  rmSync(dir, { recursive: true, force: true });
  const parts = split(beat.text);
  const relFiles = [];
  for (let i = 0; i < parts.length; i += 1) {
    const tag = String(i).padStart(3, '0');
    const sub = join(dir, tag);
    mkdirSync(sub, { recursive: true });
    let ok = false;
    for (let attempt = 1; attempt <= 4 && !ok; attempt += 1) {
      const tts = new MsEdgeTTS();
      try {
        await tts.setMetadata('zh-CN-XiaoxiaoNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        await tts.toFile(sub, parts[i]);
        const size = statSync(join(sub, 'audio.mp3')).size;
        if (size > 1000) ok = true;
      } catch (err) {
        console.log(beat.id, i, 'attempt', attempt, String(err.message).slice(0, 60));
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
    if (!ok) throw new Error('合成失败：' + beat.id + ' #' + i + ' ' + parts[i].slice(0, 20));
    relFiles.push(tag + '/audio.mp3');
    console.log(beat.id, (i + 1) + '/' + parts.length, statSync(join(sub, 'audio.mp3')).size);
  }
  const listRel = join(dir, 'list-rel.txt');
  writeFileSync(listRel, relFiles.map((f) => "file '" + f + "'").join('\n'), 'utf8');
  const outMp3 = join(ROOT, beat.id + '.mp3');
  execFileSync(
    FFMPEG,
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'list-rel.txt', '-c', 'copy', '../../' + beat.id + '.mp3'],
    { cwd: dir, stdio: 'inherit' },
  );
  console.log(beat.id, 'chunks', relFiles.length, '→', (statSync(outMp3).size / 1024).toFixed(0) + ' KB');
}
process.exit(0);
