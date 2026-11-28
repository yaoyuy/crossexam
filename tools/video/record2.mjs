// 录静态证据页（b6–b11）：文件页面，按旁白实测时长平滑滚动，避免冻帧或纯静音尾巴
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, setup, goto, evaluate, sleep } from './cdp.mjs';
import { startCapture } from './cap.mjs';
import { VIDEO_TMP } from './lib.mjs';

const smoothScroll = (page, y, ms = 1200) => evaluate(page, `(async () => {
  const from = window.scrollY, to = ${y};
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const t0 = performance.now();
  await new Promise((done) => {
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ${ms});
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      window.scrollTo(0, Math.max(0, Math.min(max, from + (to - from) * e)));
      if (k < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
})()`);

const OUT = join(VIDEO_TMP, 'frames');
const PAGES_DIR = join(VIDEO_TMP, 'pages');

const DEFAULT_MS = { b6: 36000, b7: 36000, b8: 36000, b9: 38000, b10: 40000, b11: 24000 };

function targetMsFor(id) {
  const cueFile = join(VIDEO_TMP, 'captions', id + '.cues.json');
  if (existsSync(cueFile)) {
    try {
      const data = JSON.parse(readFileSync(cueFile, 'utf8'));
      if (typeof data.audioDur === 'number' && data.audioDur > 5) {
        return Math.round((data.audioDur + 0.8) * 1000);
      }
    } catch { /* fallback */ }
  }
  return DEFAULT_MS[id] || 36000;
}

async function driftFor(page, targetMs) {
  const t0 = Date.now();
  const total = await evaluate(page, 'Math.max(0, document.documentElement.scrollHeight - window.innerHeight)');
  const steps = 4;
  const scrollBudget = Math.max(4000, targetMs - 3000);
  const holdMs = Math.max(1800, Math.floor((scrollBudget - steps * 1400) / (steps + 1)));
  await sleep(Math.min(holdMs, 3500));
  if (total > 20) {
    for (let i = 1; i <= steps; i += 1) {
      if (Date.now() - t0 >= targetMs - 2200) break;
      const y = Math.round((total * i) / steps);
      await smoothScroll(page, y, 1400);
      await sleep(Math.min(holdMs, Math.max(800, targetMs - (Date.now() - t0) - 2000)));
    }
    if (Date.now() - t0 < targetMs - 1800) {
      await smoothScroll(page, 0, 1500);
    }
  }
  while (Date.now() - t0 < targetMs - 300) {
    await sleep(Math.min(1000, targetMs - (Date.now() - t0)));
  }
}

const which = process.argv.slice(2);
const targets = which.length > 0 ? which : ['b6', 'b7', 'b8', 'b9', 'b10', 'b11'];
const page = await launch({ port: 9345, profile: join(VIDEO_TMP, 'prof-static-' + Date.now()) });
try {
  await setup(page);
  for (const id of targets) {
    await goto(page, pathToFileURL(join(PAGES_DIR, id + '.html')).href, 900);
    const dir = join(OUT, id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const cast = await startCapture(page, dir, { quality: 92 });
    await driftFor(page, targetMsFor(id));
    const frames = await cast.stop();
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ beat: id, frames }, null, 1));
    console.log(id, 'frames=' + frames.length, 'span=' + (frames[frames.length - 1].t / 1000).toFixed(1) + 's');
  }
} finally {
  page.close();
}
