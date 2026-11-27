// 等待式页面操作 + 视频管线公共路径常量（全部基于仓库根目录动态推导，无绝对路径硬编码）。
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluate, sleep } from './cdp.mjs';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const VIDEO_TMP = join(REPO_ROOT, '.tmp', 'video');
export const OUT_DIR = join(REPO_ROOT, 'docs', 'video');
export const FFMPEG = process.env['FFMPEG_PATH']
  || join(REPO_ROOT, '.tmp', 'vtools', 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');

export function toFileUrl(absPath) {
  return pathToFileURL(absPath).href;
}

export async function waitFor(page, expr, { timeout = 20000, label = expr } = {}) {
  const t0 = Date.now();
  for (;;) {
    let v = false;
    try { v = await evaluate(page, 'Boolean(' + expr + ')'); } catch { v = false; }
    if (v) return true;
    if (Date.now() - t0 > timeout) throw new Error('等不到：' + label);
    await sleep(120);
  }
}

export async function click(page, sel, opts = {}) {
  await waitFor(page, 'document.querySelector(' + JSON.stringify(sel) + ')', { label: sel, ...opts });
  await evaluate(page, 'document.querySelector(' + JSON.stringify(sel) + ').click()');
  await sleep(120);
}

export async function text(page, sel) {
  return evaluate(page, '(document.querySelector(' + JSON.stringify(sel) + ')?.innerText || "").trim()');
}

export async function count(page, sel) {
  return evaluate(page, 'document.querySelectorAll(' + JSON.stringify(sel) + ').length');
}
