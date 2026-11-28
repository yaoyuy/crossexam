// 逐段录屏（b1–b5）：每一段独立抓帧，帧与相对时间戳落到 .tmp/video/frames/<beat>/
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, setup, goto, evaluate, shot, sleep } from './cdp.mjs';
import { startCapture } from './cap.mjs';
import { VIDEO_TMP } from './lib.mjs';

const APP = process.env['VIDEO_APP_URL'] || 'http://127.0.0.1:8798/';
const OUT = join(VIDEO_TMP, 'frames');

export async function smoothScroll(page, y, ms = 900) {
  await evaluate(page, `(async () => {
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
}

/** 既支持 window 滚动，也支持 Apple HIG 主工作台内部可滚动容器 */
async function scrollMain(page, deltaY, ms = 900) {
  await evaluate(page, `(async () => {
    const scroller = [...document.querySelectorAll('main, [data-shot=col-boards], [data-shot=col-material]')]
      .find((el) => el.scrollHeight > el.clientHeight + 40) || document.scrollingElement || document.documentElement;
    const from = scroller.scrollTop;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const to = Math.max(0, Math.min(max, from + (${deltaY})));
    const t0 = performance.now();
    await new Promise((done) => {
      const step = (now) => {
        const k = Math.min(1, (now - t0) / ${ms});
        const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        scroller.scrollTop = from + (to - from) * e;
        if (k < 1) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
  })()`);
}

export async function hover(page, sel) {
  const box = await evaluate(page, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return null;
    return { x: Math.round(r.left + Math.min(r.width / 2, 220)), y: Math.round(r.top + Math.min(r.height / 2, 120)) };
  })()`);
  if (!box) throw new Error('找不到要悬停的元素：' + sel);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
  return box;
}

export async function clickAt(page, sel) {
  const box = await hover(page, sel);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(70);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(200);
}

export async function clickText(page, scopeSel, needle) {
  const box = await evaluate(page, `(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(scopeSel)})];
    const hit = nodes
      .filter((n) => (n.innerText || '').trim() === ${JSON.stringify(needle)})
      .concat(nodes.filter((n) => (n.innerText || '').includes(${JSON.stringify(needle)}) && (n.innerText || '').length < 140))
      .find((n) => n.getBoundingClientRect().height > 0);
    if (!hit) return null;
    hit.scrollIntoView({ block: 'nearest' });
    const r = hit.getBoundingClientRect();
    return { x: Math.round(r.left + Math.min(r.width / 2, 260)), y: Math.round(r.top + Math.min(r.height / 2, 40)) };
  })()`);
  if (!box) throw new Error('找不到含文字的节点：' + needle);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
  await sleep(100);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(70);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  await sleep(220);
}

async function typeInto(page, sel, text) {
  await evaluate(page, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(el, ${JSON.stringify(text)});
    else el.value = ${JSON.stringify(text)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
}

const tryClick = async (page, sel) => {
  try { await clickAt(page, sel); return true; } catch { return false; }
};
const tryHover = async (page, sel) => {
  try { await hover(page, sel); return true; } catch { return false; }
};
const tryClickText = async (page, scope, needle) => {
  try { await clickText(page, scope, needle); return true; } catch { return false; }
};

const beats = {
  // 一 · 开场与 Apple HIG 工作台 + ⌘K 秒搜 160 岗位 + 非模态右侧 Inspector
  async b1(page) {
    if (await evaluate(page, 'Boolean(document.querySelector("[data-shot=wizard]"))')) {
      await sleep(1200);
      await tryClick(page, '[data-shot=wizard-skip]');
      await sleep(900);
    }
    await tryHover(page, '[data-shot=home-status]');
    await sleep(2800);
    await tryHover(page, '[data-shot=home-quick-start]');
    await sleep(2600);
    // 打开 ⌘K 命令面板并检索「后端」
    if (await tryClick(page, '[data-shot=topbar-command]')) {
      await sleep(900);
      await typeInto(page, '[data-shot=command-input]', '后端');
      await sleep(3200);
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await sleep(700);
    }
    // 进入 160 岗位与剧本库，点选岗位滑出右侧非模态 Inspector 抽屉
    await tryClick(page, '[data-tool-nav=playbooks]');
    await sleep(2200);
    await tryHover(page, '[data-shot=catalog-industry-bar]');
    await sleep(1600);
    // 点击第一张岗位卡片打开右侧 Inspector
    await evaluate(page, `(() => {
      const btn = [...document.querySelectorAll('main button')]
        .find((b) => /后端|工程师|架构|算法|前端|产品/.test(b.innerText || '') && b.getBoundingClientRect().height > 36);
      if (btn) btn.click();
    })()`);
    await sleep(2600);
    await tryHover(page, '[data-shot=catalog-inspector]');
    await sleep(3000);
  },

  // 二 · 投料台一键示例 → 慢放质询沙盘 → 三位面试官并发追问与原文双锚点
  async b2(page) {
    await tryClick(page, '[data-shot=nav-intake]');
    await sleep(1600);
    await tryClick(page, '[data-shot=use-demo]');
    await sleep(2400);
    await tryClick(page, '[data-shot=pace-slow]');
    await sleep(1400);
    await tryClick(page, '[data-shot=run]');
    await sleep(3800);
    await tryHover(page, '[data-shot=claims]');
    await sleep(2800);
    // 点击引文按钮高亮右栏简历原文锚点
    if (!(await tryClickText(page, '[data-shot=claims] article button', '首屏加载从 2.4s 降到 0.8s'))) {
      await tryClick(page, '[data-shot=claims] article button');
    }
    await sleep(3200);
    await scrollMain(page, 380, 1200);
    await sleep(2800);
    await tryClickText(page, '[data-shot=claims] article button', 'QPS 从 800 提升');
    await sleep(2600);
  },

  // 三 · 离散三维 Rubric 判定 + 改写建议 + factGuard 防偷换护栏面板
  async b3(page) {
    await scrollMain(page, 420, 1100);
    await sleep(3000);
    await scrollMain(page, 480, 1100);
    await sleep(3000);
    await tryHover(page, '[data-shot=requirements]');
    await sleep(2400);
    await tryHover(page, '[data-shot=counters]');
    await sleep(2400);
    // 切到「简历体检与防偷换」工作台展示 factGuard 面板
    await tryClick(page, '[data-tool-nav=resume-scanner]');
    await sleep(2200);
    await tryClickText(page, 'main button', '示例');
    await sleep(2200);
    await tryHover(page, '[data-shot=fact-guard-panel]');
    await sleep(2600);
    await scrollMain(page, 420, 1200);
    await sleep(3000);
  },

  // 四 · JD 黑话排雷雷达 + 目标公司与批量 JD / DAG 看板
  async b4(page) {
    await tryClick(page, '[data-tool-nav=jd-radar]');
    await sleep(2200);
    await tryClickText(page, 'main button', '示例');
    await sleep(2000);
    await tryHover(page, '[data-shot=jd-risk-panel]');
    await sleep(2800);
    await scrollMain(page, 420, 1200);
    await sleep(2800);
    // 切到目标公司与批量 JD 看板（DAG 落后提醒）
    await tryClick(page, '[data-tool-nav=company-board]');
    await sleep(2400);
    await tryHover(page, '[data-shot=company-board-page]');
    await sleep(2800);
    await scrollMain(page, 360, 1200);
    await sleep(2800);
  },

  // 五 · 错题本与薄弱闯关 + 报告页顶栏唯一导出 Popover
  async b5(page) {
    await tryClick(page, '[data-tool-nav=weakness-book]');
    await sleep(2200);
    await tryHover(page, '[data-shot=weakness-book-page]');
    await sleep(2600);
    await scrollMain(page, 340, 1200);
    await sleep(2600);
    // 切回报告页并打开顶栏唯一导出 Popover
    await tryClick(page, '[data-shot=nav-report]');
    await sleep(2200);
    await tryHover(page, '[data-shot=report-page]');
    await sleep(2200);
    await tryClick(page, '[data-shot=topbar-export-trigger]');
    await sleep(2200);
    await tryHover(page, '[data-shot=report-docx]');
    await sleep(2000);
    await tryHover(page, '[data-shot=ledger-xlsx]');
    await sleep(2000);
    await tryHover(page, '[data-shot=bundle-html]');
    await sleep(2200);
  },
};

/** 补足到旁白长度：在主区域做很慢的小幅往返，画面保持自然流动 */
async function fill(page, targetMs, t0) {
  let dir = 1;
  let guard = 0;
  while (Date.now() - t0 < targetMs - 600 && guard < 40) {
    await scrollMain(page, 120 * dir, 2200);
    dir = -dir;
    guard += 1;
    await sleep(250);
  }
}

const DEFAULT_TARGET = { b1: 42000, b2: 40000, b3: 40000, b4: 40000, b5: 38000 };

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
  return DEFAULT_TARGET[id] || 38000;
}

const which = process.argv.slice(2);
const targets = which.length > 0 ? which : ['b1', 'b2', 'b3', 'b4', 'b5'];
const PROFILE = join(VIDEO_TMP, 'prof-' + Date.now());
const page = await launch({ port: 9340, profile: PROFILE });
try {
  await setup(page);
  await goto(page, APP, 1800);
  for (const id of targets) {
    const dir = join(OUT, id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const cast = await startCapture(page, dir, { quality: 90 });
    const t0 = Date.now();
    await beats[id](page);
    await fill(page, targetMsFor(id), t0);
    const frames = await cast.stop();
    writeFileSync(join(dir, 'meta.json'), JSON.stringify({ beat: id, frames }, null, 1));
    console.log(id, 'frames=' + frames.length, 'span=' + Math.round(frames[frames.length - 1].t) + 'ms');
  }
  await shot(page, join(VIDEO_TMP, 'last.png'));
} finally {
  page.close();
}
