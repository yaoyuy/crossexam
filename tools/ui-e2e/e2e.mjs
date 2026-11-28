/**
 * CrossExam 界面点测：真的开一个无头浏览器，把界面上的每一项功能点一遍。
 *
 * 与 tools/smoke 的分工：smoke 只打 HTTP 接口（不碰界面），这个脚本只点界面。
 * 与 tools/ui-shots 的分工：那个负责出图给人看，这个负责断言，红了就退出码 1。
 *
 * 零依赖：只用 Node 自带的 fetch / WebSocket 与系统里的 Edge（或 Chrome）。
 */import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 8811;
const CDP_PORT = 9344;
const HELP = [
  '用法：node tools/ui-e2e/e2e.mjs [--out <目录>] [--help]',
  '',
  '真的开一个无头浏览器，把界面上的每一项功能点一遍，最后打印 PASS/FAIL；有失败则退出码 1。',
  '需要一个 Chromium 内核浏览器（Edge 或 Chrome）和一个空闲端口（默认 8811），约 1-2 分钟。',
  '它比冒烟测试慢，所以没有放进 npm run verify。',
].join(String.fromCharCode(10));

const argv = process.argv.slice(2);
const flagValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
};
if (argv.indexOf('--help') >= 0) {
  console.log(HELP);
  process.exit(0);
}

let serverProc = null;
let edgeProc = null;
let cleaned = false;
// Windows 上 proc.kill() 只结束启动器，Edge 的进程树还活着。残留的浏览器会继续占着 CDP
// 端口，下一轮就悄悄连到它——而它的 profile 里「教程看过了」之类的状态会让断言假失败
// （真的踩过：9344 端口上挂着两个旧浏览器，于是「首次打开自动弹教程」必然失败）。
function killTree(proc) {
  if (proc === null || proc.pid === undefined) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else proc.kill('SIGKILL');
  } catch (error) { /* 已经退出了 */ }
}
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  killTree(edgeProc);
  killTree(serverProc);
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });
const OUT = flagValue('--out') || '.tmp/ui-e2e';
const PROFILE = '.tmp/edge-ui-e2e-' + String(Date.now());
// 浏览器路径不写死成一台机器的位置：CI（windows-latest）与本机装的不是同一个目录，
// 也有人只装了 Chrome。按顺序找第一个存在的；都找不到时仍然给出一条候选，让报错能照做。
const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  process.env['CROSSEXAM_BROWSER'] ?? '',
];
const EDGE = BROWSERS.find((path) => path !== '' && existsSync(path)) ?? BROWSERS[0];
const CUSTOM_RESUME = '王小明\n数据工程师 · 杭州\n- 主导搭建实时数仓，把延迟从 15 分钟降到 30 秒。\n- 熟悉 Flink / Kafka / ClickHouse，做过一次全链路压测。';

const results = [];
function check(label, ok, detail) {
  results.push({ label, ok: Boolean(ok), detail: detail === undefined ? '' : String(detail) });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + label + (detail ? '  —— ' + detail : ''));
}

try {
  const r = await fetch('http://127.0.0.1:' + PORT + '/api/health');
  if (r.ok) { console.log('端口 ' + PORT + ' 已被占用，先关掉'); process.exit(1); }
} catch (e) { /* 期望端口是空的 */ }

const env = Object.assign({}, process.env, {
  CROSSEXAM_MODE: 'replay',
  CROSSEXAM_PORT: String(PORT),
  CROSSEXAM_DB: '.tmp/e2e/db/e2e.db',
  // 卡带目录跟着仓库走，不跟着某个盘符走（CI 里工作区在别的目录）。
  CROSSEXAM_FIXTURES: join(fileURLToPath(new URL('../..', import.meta.url)), 'fixtures', 'llm'),
});
// 点测不该受本机是否配了模型影响：显式抹掉 LLM_*，让「还没配置联网」这条分支稳定可复现。
for (const key of Object.keys(env)) {
  if (key.indexOf('LLM_') === 0) delete env[key];
}
// 测试库必须每轮清空。自定义面试官存在一张**全局**表里，跨轮残留会让「这一轮多了一位」
// 这类断言失真：第一轮 76/76，第二轮就变成 74/76，而代码一行没改。
rmSync('.tmp/e2e/db', { recursive: true, force: true });
serverProc = spawn(process.execPath, ['packages/server/src/bin/serve.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
serverProc.stdout.on('data', (b) => { serverLog += b.toString('utf8'); });
serverProc.stderr.on('data', (b) => { serverLog += b.toString('utf8'); });

let health = null;
for (let i = 0; i < 60; i += 1) {
  try { const r = await fetch('http://127.0.0.1:' + PORT + '/api/health'); if (r.ok) { health = await r.json(); break; } } catch (e) { /* 等 */ }
  await sleep(400);
}
check('服务以回放模式起来', health !== null && health.mode === 'replay', health === null ? serverLog.slice(-400) : JSON.stringify(health));

mkdirSync(OUT, { recursive: true });
// 起浏览器之前必须确认调试端口是空的：占用它的大概率是上一轮没杀干净的浏览器，
// 连上去就等于拿别人的 profile 做断言（教程状态、历史会话都不是这一轮的）。
let cdpBusy = false;
try { const busy = await fetch('http://127.0.0.1:' + String(CDP_PORT) + '/json/version'); cdpBusy = busy.ok; } catch (e) { /* 期望是空的 */ }
if (cdpBusy) {
  console.log('调试端口 ' + String(CDP_PORT) + ' 已被占用：多半是上一轮留下的浏览器进程。');
  console.log('先清掉再重跑：taskkill /F /IM msedge.exe');
  process.exit(1);
}
edgeProc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + String(CDP_PORT), '--user-data-dir=' + PROFILE, 'about:blank'], { stdio: 'ignore' });
let version = null;
for (let i = 0; i < 80; i += 1) {
  try { const r = await fetch('http://127.0.0.1:' + String(CDP_PORT) + '/json/version'); if (r.ok) { version = await r.json(); break; } } catch (e) { /* 等 */ }
  await sleep(300);
}
check('无头浏览器开出调试端口', version !== null, version ? version['Browser'] : '超时');
const list = await (await fetch('http://127.0.0.1:' + String(CDP_PORT) + '/json/list')).json();
const pageTarget = list.find((t) => t.type === 'page' && t.url === 'about:blank');
if (pageTarget === undefined) {
  const stranger = list.find((t) => t.type === 'page');
  console.log('调试端口上没有刚启动的空窗口' + (stranger === undefined ? '' : '（当前页面：' + String(stranger.url) + '）') + '。');
  process.exit(1);
}
const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
let nextId = 0;
const pending = new Map();
const events = [];
// 记一下每个请求的方法：光看 404 的 URL 分不清是 GET 还是 DELETE，
// 排查「谁在请求一个已经不存在的会话」时这一条信息就是全部差别。
const requestMethods = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Network.requestWillBeSent' && msg.params !== undefined) {
    requestMethods.set(msg.params.requestId, msg.params.request.method);
  }
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
  } else if (msg.method) { events.push(msg); }
});
// 每条 CDP 命令都要有个头。可见浏览器点测时遇到过 Page.captureScreenshot 永不返回：
// 连接还在、进程还在，脚本却永久卡住，除了按端口杀进程没有别的办法。
const CDP_TIMEOUT_MS = 20000;
const send = (method, params, timeoutMs) => new Promise((resolve, reject) => {
  const myId = nextId + 1;
  nextId = myId;
  const timer = setTimeout(() => {
    pending.delete(myId);
    reject(new Error('调试调用超时（' + String(timeoutMs || CDP_TIMEOUT_MS) + ' 毫秒）：' + method));
  }, timeoutMs || CDP_TIMEOUT_MS);
  pending.set(myId, {
    resolve: (value) => { clearTimeout(timer); resolve(value); },
    reject: (error) => { clearTimeout(timer); reject(error); },
  });
  ws.send(JSON.stringify({ id: myId, method, params: params || {} }));
});
// 收尾要真的把浏览器关掉：proc.kill() 在 Windows 上只结束启动器，Edge 的浏览器进程会
// 活下来并继续占着调试端口，下一轮就可能连到它（它的 profile 里已经有 localStorage，
// 教程状态、历史会话都不是这一次运行的了）。CDP 的 Browser.close 才是「关掉这个浏览器」
// 的正解，taskkill /T /F 只当兜底。
async function closeBrowser(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + String(port) + '/json/version');
    if (!response.ok) return false;
    const info = await response.json();
    if (typeof info.webSocketDebuggerUrl !== 'string') return false;
    const socket = new WebSocket(info.webSocketDebuggerUrl);
    await new Promise((done) => {
      const timer = setTimeout(done, 5000);
      socket.addEventListener('open', () => { clearTimeout(timer); done(); });
      socket.addEventListener('error', () => { clearTimeout(timer); done(); });
    });
    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await sleep(800);
    try { socket.close(); } catch (error) { /* 已经关了 */ }
    return true;
  } catch (error) {
    return false;
  }
}

// 关完再确认一次：端口还占着就明确说出来，绝不让下一轮静默连到别人。
async function warnIfPortBusy(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + String(port) + '/json/version');
    if (response.ok) {
      console.log('警告：调试端口 ' + String(port) + ' 仍被占用，残留的浏览器会干扰下一轮。');
      console.log('  找占用者：Get-NetTCPConnection -LocalPort ' + String(port) + ' -State Listen');
    }
  } catch (error) { /* 端口是空的，正常 */ }
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面抛错：' + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  return r.result.value;
}
const bodyText = () => evalJs('document.body.innerText');
async function waitFor(fn, label, timeoutMs) {
  const t0 = Date.now();
  let last = '';
  for (;;) {
    try { last = await fn(); } catch (e) { last = ''; }
    if (last && last.length > 0) return last;
    if (Date.now() - t0 > timeoutMs) throw new Error('等 ' + label + ' 超时');
    await sleep(300);
  }
}
async function waitText(part, timeoutMs) {
  return waitFor(async () => { const t = await bodyText(); return t.indexOf(part) >= 0 ? t : ''; }, '文字 ' + part, timeoutMs);
}
// 把锚点换算成界面上的「第 12–28 字」：口径与 packages/web/src/highlight.ts:102 的 describeRange 一致，
// 断言里就不要再手写数字了（数字一改，测试跟着错）。
function describeRangeOf(claim) {
  if (claim === undefined || claim === null || claim.anchor === null || claim.anchor === undefined) return "";
  return "第 " + String(claim.anchor.start + 1) + "\u2013" + String(claim.anchor.end) + " 字";
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
}
async function clickText(label) {
  const expr = '(() => { const bs = Array.from(document.querySelectorAll("button")); const b = bs.find((x) => (x.textContent || "").trim() === ' + JSON.stringify(label) + '); if (!b) return "没找到：" + bs.map((x) => (x.textContent || "").trim()).join(" | "); b.click(); return "ok"; })()';
  const r = await evalJs(expr);
  if (r !== 'ok') throw new Error(String(r));
}
async function clickIncludes(label) {
  const expr = '(() => { const bs = Array.from(document.querySelectorAll("button")); const b = bs.find((x) => (x.textContent || "").indexOf(' + JSON.stringify(label) + ') >= 0); if (!b) return "没找到：" + bs.map((x) => (x.textContent || "").trim()).join(" | "); b.click(); return "ok"; })()';
  const r = await evalJs(expr);
  if (r !== 'ok') throw new Error(String(r));
}
async function setTextarea(index, text) {
  const expr = '(() => { const el = document.querySelectorAll("textarea")[' + String(index) + ']; if (!el) return -1; const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, "value").set; setter.call(el, ' + JSON.stringify(text) + '); el.dispatchEvent(new Event("input", { bubbles: true })); return el.value.length; })()';
  return evalJs(expr);
}
/** 按 data-shot 填一个输入框：JD 列表里的行会增删，靠下标找 textarea 不稳 */
async function setShot(name, text) {
  const expr = '(() => { const el = document.querySelector(\'[data-shot="\' + ' + JSON.stringify(name) + ' + \'"]\'); if (el === null) return -1; const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, "value").set; setter.call(el, ' + JSON.stringify(text) + '); el.dispatchEvent(new Event("input", { bubbles: true })); return el.value.length; })()';
  return evalJs(expr);
}
const countCards = () => evalJs('document.querySelectorAll(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "claims" + String.fromCharCode(34) + String.fromCharCode(93) + " article").length');
async function sessions() {
  const raw = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions')).json();
  return Array.isArray(raw) ? raw : (raw.sessions || []);
}
async function waitSessions(count, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const list = await sessions();
    if (list.length >= count) return list;
    if (Date.now() - t0 > timeoutMs) return list;
    await sleep(300);
  }
}
async function waitSessionsBelow(count, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    const list = await sessions();
    if (list.length <= count) return list;
    if (Date.now() - t0 > timeoutMs) return list;
    await sleep(300);
  }
}

// 整段点测包在 try 里：任何一步抛错（等待超时、页面抛错）都要先把浏览器关掉、把端口让出来。
// 否则进程留在调试端口上，下一轮会直接连到它——它的 localStorage 里已经有「教程看过了」，
// 断言会从「产品坏了」变成「连错浏览器了」，最难查的那一类假失败。
try {
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/' });
const homeReady = await waitFor(async () => {
  const ok = await evalJs('document.querySelector("[data-shot=home-page]") !== null');
  return ok === true ? 'home' : '';
}, '首页渲染出来', 30000);
events.length = 0;
await sleep(400);
const homeText = await bodyText();
check('首屏落在首页，并且一句话说清这是什么', homeReady === 'home' && homeText.indexOf('把简历放到火上烤一遍') >= 0, homeText.slice(0, 40));
const homeCards = await evalJs('document.querySelectorAll("[data-shot^=home-card-]").length');
check('首页把其余五个页面各做成一张卡片，点得进去', homeCards === 5, String(homeCards) + ' 张');

// 多步新手向导：这份浏览器 profile 是本轮新建的，所以第一次打开必然自动走一遍。
// 这里要证明的是「一步只讲一件事」：每一步标题不同，而且走一步背景页面就跟着换一页——
// 否则向导讲「第二步 · 挑面试官」，人还得自己去找那几个按钮在哪。
const wizardText = await waitFor(async () => {
  const t = await evalJs('(document.querySelector("[data-shot=wizard]") || { innerText: "" }).innerText');
  return t.length > 0 ? t : '';
}, '新手向导自动弹出', 15000);
check('第一次打开自动弹出多步向导', wizardText.indexOf('第 1 / 5 步') >= 0 && wizardText.indexOf('欢迎来到质询室') >= 0, wizardText.slice(0, 40));
const wizardNext = async () => {
  await evalJs('document.querySelector("[data-shot=wizard-next]").click()');
  await sleep(320);
};
await wizardNext();
const step2Title = await evalJs('(document.querySelector("[data-shot=wizard-title]") || { innerText: "" }).innerText');
const step2Page = await evalJs('document.querySelector("[data-shot=nav-intake]").getAttribute("aria-current")');
check('走到「把材料放进去」这一步，背后的页面已经切到投料台', step2Title.indexOf('把材料放进去') >= 0 && step2Page === 'page', String(step2Title) + ' / ' + String(step2Page));
await wizardNext();
const step3Title = await evalJs('(document.querySelector("[data-shot=wizard-title]") || { innerText: "" }).innerText');
check('第三步单独讲挑面试官与追问强度', step3Title.indexOf('挑面试官') >= 0, String(step3Title));
await wizardNext();
const step4Body = await evalJs('(document.querySelector("[data-shot=wizard-body]") || { innerText: "" }).innerText');
check('第四步讲开始质询，并说明三种运行模式', step4Body.indexOf('实时直播') >= 0, String(step4Body).slice(0, 40));
await wizardNext();
const step5Title = await evalJs('(document.querySelector("[data-shot=wizard-title]") || { innerText: "" }).innerText');
const step5Page = await evalJs('document.querySelector("[data-shot=nav-report]").getAttribute("aria-current")');
check('最后一步把结论带走，并把页面带到报告页', step5Title.indexOf('把结论带走') >= 0 && step5Page === 'page', String(step5Title) + ' / ' + String(step5Page));
await evalJs('document.querySelector("[data-shot=wizard-next]").click()');
const wizardGone = await waitFor(async () => {
  const gone = await evalJs('document.querySelector("[data-shot=wizard]") === null');
  return gone === true ? 'gone' : '';
}, '向导收起', 8000);
const wizardStored = await evalJs("localStorage.getItem('crossexam.seen-wizard')");
check('点「开始用」之后向导收起，并记住不再自动弹', wizardGone === 'gone' && wizardStored === '1', String(wizardGone) + ' / ' + String(wizardStored));

// 左侧栏六个页面：每一页只回答一个问题，所以上一页的东西在下一页不该还在。
const gotoPage = async (name) => {
  await evalJs('(() => { const b = document.querySelector("[data-shot=nav-' + name + ']"); if (b === null) return "no-nav"; b.click(); return "ok"; })()');
  await sleep(300);
};
// 契约卡住在质询台（StageRail 属于那一页），所以要数契约就得切过去数一条再切回来。
const contractCount = async () => {
  await gotoPage('interview');
  await sleep(200);
  const n = await evalJs('document.querySelectorAll("[data-shot=contract-toggle]").length');
  await gotoPage('intake');
  await sleep(150);
  return n;
};
const navCount = await evalJs('document.querySelectorAll("[data-shot^=nav-]").length');
check('左侧栏给出六个页面入口', navCount === 6, String(navCount) + ' 个');
// 键盘能停在入口磁贴上、而且看得见焦点框——这一条鼠标点测永远看不见。
// 从主视觉卡的「我自己贴简历」往下一格就是第一块磁贴，所以 Tab 一次即可。
await gotoPage('home');
await sleep(200);
await evalJs('(() => { const b = document.querySelector("[data-shot=home-to-intake]"); if (b === null) return "no-btn"; b.focus(); return "ok"; })()');
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
await sleep(150);
const tabbedShot = await evalJs('(document.activeElement && document.activeElement.getAttribute("data-shot")) || ""');
const tabbedOutline = await evalJs('(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + "/" + s.outlineWidth; })()');
check('Tab 键能落到首页磁贴上，焦点框看得见', tabbedShot === 'home-card-intake' && tabbedOutline.indexOf('none') !== 0, tabbedShot + ' · ' + tabbedOutline);
await gotoPage('interview');
const interviewEmpty = await bodyText();
check('还没开跑时质询台列了四条机制，而不是一片空白', interviewEmpty.indexOf('证据锚定') >= 0 && interviewEmpty.indexOf('追问预算') >= 0 && interviewEmpty.indexOf('意图契约') >= 0 && interviewEmpty.indexOf('可复现回放') >= 0, interviewEmpty.slice(0, 40));
const noCardsOnEmpty = await countCards();
check('空质询台一张主张卡片都没有', noCardsOnEmpty === 0, String(noCardsOnEmpty) + ' 张');
await gotoPage('report');
const reportEmpty = await bodyText();
check('没有会话时报告页给出一个明确的去处', reportEmpty.indexOf('先跑一场质询') >= 0, reportEmpty.slice(0, 40));
await gotoPage('history');
const historyEmpty = await evalJs('(document.querySelector("[data-shot=history]") || { innerText: "" }).innerText');
check('历史页在还没跑过时说清这件事', historyEmpty.indexOf('还没有跑过') >= 0, historyEmpty.slice(0, 40));
await gotoPage('settings');
const settingsText = await bodyText();
check('设置页把配色、隐私与启动方式集中在一处', settingsText.indexOf('配色：') >= 0 && settingsText.indexOf('数据库：') >= 0 && settingsText.indexOf('CROSSEXAM_PORT') >= 0, settingsText.slice(0, 40));
// 投料台才是「喂材料、定档位」的地方：简历为空时按钮该是灰的。
await gotoPage('intake');
const intakeRows = await evalJs('document.querySelectorAll("[data-shot=jd-row-1]").length');
const runDisabledEmpty = await evalJs('document.querySelector("[data-shot=run]").disabled');
check('投料台里简历为空时「开始质询」是灰的', intakeRows === 1 && runDisabledEmpty === true, String(intakeRows) + ' 行 JD / 灰 ' + String(runDisabledEmpty));

// 新手教程：首开让位给向导，不再自动弹；但顶部入口随时能打开，内容也还讲三种模式。
await evalJs('document.querySelector("[data-shot=help-open]").click()');
const helpText = await waitFor(async () => {
  const t = await evalJs('(document.querySelector("[data-shot=help]") || { innerText: "" }).innerText');
  return t.indexOf('新手教程') >= 0 ? t : '';
}, '教程弹层', 8000);
check('顶部的「新手教程」随时能打开', helpText.indexOf('四步用起来') >= 0, helpText.slice(0, 40));
check('教程里讲了三种模式的区别', helpText.indexOf('离线回放') >= 0 && helpText.indexOf('联网录制') >= 0 && helpText.indexOf('联网直连') >= 0, '');
check('教程里写明隐私口径（只在联网时才发给模型服务商）', helpText.indexOf('模型服务商') >= 0 && helpText.indexOf('SQLite') >= 0, '');
await evalJs("document.querySelector('[data-shot=\"help-close\"]').click()");
await sleep(250);
const helpGone = await evalJs("document.querySelector('[data-shot=\"help\"]') === null");
check('点「知道了，开始用」教程收起', helpGone === true, String(helpGone));

// 配色：默认暖白浅色，点一下变深色并记住选择。颜色全靠 CSS 变量，
// 所以这里断言的是 html 上的 data-theme 与存储，而不是去比对某个元素的颜色值。
const themeBefore = await evalJs('document.documentElement.dataset.theme');
await evalJs("document.querySelector('[data-shot=\"theme\"]').click()");
await sleep(200);
const themeAfter = await evalJs('document.documentElement.dataset.theme');
const themeStored = await evalJs("localStorage.getItem('crossexam.theme')");
check('配色能在浅色与深色之间切换，并记住选择', themeBefore === 'light' && themeAfter === 'dark' && themeStored === 'dark', String(themeBefore) + ' → ' + String(themeAfter) + ' / 存了 ' + String(themeStored));
await evalJs("document.querySelector('[data-shot=\"theme\"]').click()");
await sleep(200);
const themeBack = await evalJs('document.documentElement.dataset.theme');
check('再点一下切回浅色', themeBack === 'light', String(themeBack));

// 简历导入：在页面里现造一个文本文件塞进 input，把「上传 → 解析 → 填进输入框」整条链路点一遍。
// 用页面内的 DataTransfer 造文件，避免为了一次点测去依赖 CDP 的 DOM.setFileInputFiles。
const IMPORT_TEXT = '导入的自建简历\n数据工程师 · 成都\n- 负责过 12 个业务线的报表。';
const importScript = [
  '(function () {',
  '  var input = document.querySelector("[data-shot=import-file]");',
  '  if (input === null) return "no-input";',
  '  var dt = new DataTransfer();',
  '  dt.items.add(new File([' + JSON.stringify(IMPORT_TEXT) + '], "resume-import.txt", { type: "text/plain" }));',
  '  input.files = dt.files;',
  '  input.dispatchEvent(new Event("change", { bubbles: true }));',
  '  return "ok";',
  '})()',
].join('\n');
const importState = await evalJs(importScript);
let importedValue = '';
for (let i = 0; i < 25; i += 1) {
  importedValue = await evalJs('document.querySelectorAll("textarea")[0].value');
  if (importedValue.length > 0) break;
  await sleep(200);
}
const importNote = await evalJs('(document.querySelector("[data-shot=import-note]") || { textContent: "" }).textContent');
check('从文件导入简历：解析后直接填进输入框', importState === 'ok' && importedValue === IMPORT_TEXT, String(importState) + ' / ' + String(importedValue.length) + ' 字');
check('导入结果写明文件类型与字数', importNote.indexOf('解析出') >= 0 && importNote.indexOf('文本') >= 0, importNote.slice(0, 60));

// 运行模式与模型：默认离线回放（不联网），切到联网才出现模型输入框，并向后端要一次清单。
const modeChips = await evalJs('(() => { const pick = (n) => document.querySelector("[data-shot=" + n + "]") !== null; return [pick("mode-replay"), pick("mode-live"), pick("mode-record")].join(","); })()');
check('投料台给出三种运行模式', modeChips === 'true,true,true', String(modeChips));
const replayNote = await evalJs('(document.querySelector("[data-shot=mode-note]") || { textContent: "" }).textContent');
const modelHidden = await evalJs('document.querySelector("[data-shot=model-input]") === null');
check('默认离线回放：写明不联网，也不显示模型输入框', replayNote.indexOf('不联网') >= 0 && modelHidden === true, replayNote.slice(0, 40) + ' / ' + String(modelHidden));
await evalJs('document.querySelector("[data-shot=mode-live]").click()');
let liveNote = '';
for (let i = 0; i < 30; i += 1) {
  liveNote = await evalJs('(document.querySelector("[data-shot=mode-note]") || { textContent: "" }).textContent');
  const hasInput = await evalJs('document.querySelector("[data-shot=model-input]") !== null');
  // 中途会先显示「正在向后端要模型清单…」，要等它换成结论再断言，否则断言的是那句过程提示。
  if (hasInput === true && liveNote.length > 0 && liveNote.indexOf('正在向后端要') < 0) break;
  await sleep(200);
}
check('切到联网后出现模型输入框并给出结论', liveNote.length > 0, liveNote.slice(0, 50));
check('没配置联网时明说缺哪个环境变量，而不是静默失败', liveNote.indexOf('LLM_') >= 0, liveNote.slice(0, 60));
await evalJs('document.querySelector("[data-shot=mode-replay]").click()');
await sleep(300);
const backNote = await evalJs('(document.querySelector("[data-shot=mode-note]") || { textContent: "" }).textContent');
const modelHiddenAgain = await evalJs('document.querySelector("[data-shot=model-input]") === null');
check('切回离线回放后模型输入框收起', backNote.indexOf('不联网') >= 0 && modelHiddenAgain === true, backNote.slice(0, 30));

// 追问强度：三档只有预算不同，但预算写进了契约、也写进了提示词指纹。
// 这条场景要证明的是「换档 = 换契约」，不是「换了个界面装饰」：
// 展开的契约卡片里的数字与指纹都必须跟着变——不然卡带就不用按档位分开录，那才是产品在骗人。
const diffChips = await evalJs('(() => { const pick = (n) => document.querySelector("[data-shot=" + n + "]") !== null; return [pick("difficulty-gentle"), pick("difficulty-normal"), pick("difficulty-hard")].join(","); })()');
check('投料台给出三档追问强度', diffChips === 'true,true,true', String(diffChips));
const noteOf = () => evalJs('(document.querySelector("[data-shot=difficulty-note]") || { textContent: "" }).textContent');
const normalNote = await noteOf();
check('默认是常规档，并把这一档的预算说成人话', normalNote.indexOf('最多 3 轮') >= 0, normalNote.slice(0, 50));
// 契约卡片的正文在按钮的父节点里，指纹与预算都在展开后的 dl 里。
// 预算与指纹就摆在两个旋钮下面（P15 之后不必再先展开质询台的契约卡）。
// 这一段是一组对照实验：换追问强度它会变，换改写风格它不该变。
const cardText = () => evalJs('(document.querySelector("[data-shot=intake-contract]") || { innerText: "" }).innerText');
await sleep(250);
const digestOf = (text) => { const hit = /指纹 ([0-9a-f]{8})/.exec(String(text)); return hit === null ? '' : hit[1]; };
const budgetOf = (text) => {
  const hit = /每主张最多 ([0-9]+) 轮追问 · 每人每主张最多 ([0-9]+) 次 · 全场最多 ([0-9]+) 次/.exec(String(text));
  return hit === null ? '' : hit[1] + '/' + hit[2] + '/' + hit[3];
};
const cardBefore = await cardText();
check('展开契约能看到这一档的预算与指纹', budgetOf(cardBefore) === '3/2/60' && digestOf(cardBefore).length === 8, budgetOf(cardBefore) + ' / ' + digestOf(cardBefore));
await evalJs('document.querySelector("[data-shot=difficulty-hard]").click()');
const hardCard = await waitFor(async () => { const text = await cardText(); return budgetOf(text) === '4/2/80' ? text : ''; }, '契约跟着换档', 8000);
const hardNote = await noteOf();
check('切到挑刺档：契约里的预算从 3/2/60 变成 4/2/80', budgetOf(hardCard) === '4/2/80' && hardNote.indexOf('最多 4 轮') >= 0, budgetOf(hardCard) + ' / ' + hardNote.slice(0, 20));
check('换档真的换了指纹（所以卡带要按档位分开录）', digestOf(hardCard).length === 8 && digestOf(hardCard) !== digestOf(cardBefore), digestOf(cardBefore) + ' → ' + digestOf(hardCard));
await evalJs('document.querySelector("[data-shot=difficulty-gentle]").click()');
const gentleCard = await waitFor(async () => { const text = await cardText(); return budgetOf(text) === '2/1/40' ? text : ''; }, '温和档的契约', 8000);
check('温和档连「每人每主张几次」都更小（1 次）', budgetOf(gentleCard) === '2/1/40', budgetOf(gentleCard));
await evalJs('document.querySelector("[data-shot=difficulty-normal]").click()');
const backCard = await waitFor(async () => { const text = await cardText(); return budgetOf(text) === '3/2/60' ? text : ''; }, '回到常规档', 8000);
check('切回常规档：预算与指纹都回到原样', budgetOf(backCard) === '3/2/60' && digestOf(backCard) === digestOf(cardBefore), budgetOf(backCard) + ' / ' + digestOf(backCard));

// 改写风格：三档只调「改得多狠」，所以它**不该**动契约指纹——
// 这一条正是与追问强度的对照实验：那边换档指纹必须变，这边换档指纹必须不变。
const styleChips = await evalJs('(() => { const pick = (n) => document.querySelector("[data-shot=" + n + "]") !== null; return [pick("style-conservative"), pick("style-normal"), pick("style-bold")].join(","); })()');
check('投料台给出三档改写风格', styleChips === 'true,true,true', String(styleChips));
const styleNoteOf = () => evalJs('(document.querySelector("[data-shot=style-note]") || { textContent: "" }).textContent');
const normalStyleNote = await styleNoteOf();
check('默认常规档，并把这一档的改法说成人话', normalStyleNote.indexOf('该收敛的收敛') >= 0, normalStyleNote.slice(0, 40));
await evalJs('document.querySelector("[data-shot=style-bold]").click()');
await sleep(300);
const boldStyleNote = await styleNoteOf();
check('切到敢改档，说明换成另一句话', boldStyleNote.indexOf('不新增任何事实') >= 0, boldStyleNote.slice(0, 40));
const styleCard = await cardText();
check('换改写风格不改契约指纹（与追问强度相反，它不属于契约）', digestOf(styleCard) === digestOf(backCard), digestOf(backCard) + ' → ' + digestOf(styleCard));
await evalJs('document.querySelector("[data-shot=style-normal]").click()');
await sleep(300);

const typed = await setTextarea(0, CUSTOM_RESUME);
check('能在浏览器里自己打一份简历', typed === CUSTOM_RESUME.length, String(typed) + ' 字');
await waitText('字', 5000);
const runEnabled = await evalJs('document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "run" + String.fromCharCode(34) + String.fromCharCode(93) + "").disabled');
check('够长了按钮就亮起来', runEnabled === false, String(runEnabled));
await shot('01-typed.png');
await clickText('开始质询');
// 服务端若声明了预检能力，点下去会先弹「这一场没有卡带」的闸门。这里走「仍然跑这一场」那条出口：
// 离线撞上没录过的响应时，服务端不再中断，而是用离线兜底按提示词确定性合成。
// 所以这一段断言的变了：不是「炸得体面」，而是「合成这件事必须摆在台面上」——
// 要么顶栏写清合成条数，要么给人话报错与一条出口，绝不许让评委以为这是真模型给的。
// 预检是服务端真跑一遍空场（不联网、不落库），要几秒才出结论：这里必须等它出现，
// 抢在闸门之前点按钮等于没点，界面就停在投料台上了（固定 sleep 曾在这里假绿过一次）。
const gateBtn = JSON.stringify('[data-shot="gate-run-anyway"]');
const gateReady = await waitFor(async () => {
  if ((await evalJs('document.querySelector(' + gateBtn + ') !== null')) === true) return 'gate';
  if ((await countCards()) > 0) return 'running';
  return '';
}, '预检闸门或直接开跑', 60000);
check('离线跑自建简历：开跑前先出「这一场没有录制卡带」的闸门', gateReady === 'gate', String(gateReady));
await evalJs('(() => { const b = document.querySelector(' + gateBtn + '); if (b === null) return 0; b.click(); return 1; })()');
// 注意：JSON.stringify 出来的已经是「带引号的字面量」，直接当 querySelector 的实参用；
// 早期版本在外面又套了一层引号，选择器变成空串，于是怎么等都等不到——假超时最难查。
const synthSel = JSON.stringify('[data-shot="synth-note"]');
const synthTextOf = () => evalJs('(() => { const el = document.querySelector(' + synthSel + '); return el === null ? "" : el.innerText; })()');
let lastSeen = '';
let outcome = '';
try {
  outcome = await waitFor(async () => {
    const banner = await synthTextOf();
    lastSeen = await bodyText();
    if (String(banner).indexOf('合成兜底数据') >= 0) return 'synth';
    if (lastSeen.indexOf('这一场没有录好的卡带') >= 0) return 'fatal';
    return '';
  }, '离线跑自建简历的结果（合成兜底或人话报错）', 90000);
} catch (error) {
  // 超时是最难查的一种失败：把现场留下来，省得下次还得重跑四分钟去猜界面停在哪
  await shot('02-offline-timeout.png');
  console.log('--- 超时现场：正文末 1200 字 ---');
  console.log(String(lastSeen).slice(-1200));
  throw error;
}
check('离线跑自建简历不许静默：合成兜底或人话报错必须摆在台面上', outcome !== '', outcome === '' ? '既没写合成条数、也没报错' : outcome);
const synthNoteText = await synthTextOf();
const retryVisible = await evalJs('document.querySelector(' + JSON.stringify('[data-shot="error-retry"]') + ') !== null');
check('合成兜底条数写在顶栏、没藏起来（或明确给出一条出口）', /本场含 \d+ 条合成兜底数据/.test(String(synthNoteText)) || retryVisible === true, '结局 ' + String(outcome) + ' / 横幅「' + String(synthNoteText) + '」');
const cardsAfterRun = await countCards();
check('离线这一场要么跑出主张卡片、要么给人话出口', cardsAfterRun > 0 || retryVisible === true, '卡片 ' + String(cardsAfterRun) + ' / 出口 ' + String(retryVisible));
await shot('02-offline-fallback.png');

// 一键示例在投料台；上一场是失败的，页面停在质询台，所以先回去。
await gotoPage('intake');
await clickText('一键示例');
await sleep(300);
const demoLen = await evalJs('document.querySelectorAll("textarea")[0].value.length');
check('一键示例把 361 字示例简历填了进来', demoLen === 361, String(demoLen) + ' 字');
await waitText('合成素材', 5000);
const contractCountBefore = await contractCount();
check('开跑前面板契约可见（三条）', contractCountBefore === 3, String(contractCountBefore) + ' 条');
await clickIncludes('压力面试官');
const contractCountAdded = await waitFor(async () => { const n = await contractCount(); return n === 4 ? '4' : ''; }, '加一位面试官后契约多一条', 25000);
check('加一位面试官，契约跟着多一条', contractCountAdded === '4', contractCountAdded);
await clickIncludes('压力面试官');
await clickIncludes('HR 面试官');
await clickIncludes('HR 面试官');
await sleep(400);
const contractCountBack = await contractCount();
check('面试官面板可以增减', contractCountBack === 3, '三位 → 四位 → 两位 → 三位，末尾 ' + String(contractCountBack) + ' 条');

// 面试官工作室：这是「所有专业都能用」那条要求最直接的验收点。
// 走「只用本地规则」这条路，因为它不联网、确定性强，而且正好证明没有 API Key 也能配出面试官。
const studioOpened = await evalJs('(() => { const b = document.querySelector("[data-shot=open-studio]"); if (b === null) return "no-button"; b.click(); return "ok"; })()');
check('投料台有「配置面试官」入口', studioOpened === 'ok', String(studioOpened));
const studioVisible = await waitFor(async () => { const t = await bodyText(); return t.indexOf('面试官工作室') >= 0 ? t : ''; }, '工作室弹层', 8000);
check('工作室打开后讲清它与内置面试官的关系', studioVisible.indexOf('共用同一套契约结构') >= 0, '');
// 点了以后要等 React 把 state 刷进 DOM：点完立刻读 value 读到的是空串，
// 断言就变成在测「React 有多快」而不是在测「例子填进来了没有」。
const seedClicked = await evalJs('(() => { const b = document.querySelector("[data-shot=" + JSON.stringify("studio-seed-医护") + "]"); if (b === null) return "no-seed"; b.click(); return "ok"; })()');
const seedPicked = await waitFor(async () => {
  const value = await evalJs('(() => { const e = document.querySelector("[data-shot=studio-desc]"); return e === null ? "" : e.value; })()');
  return value.length > 0 ? value : '';
}, '医护例子填进描述框', 8000);
// 断言的是「例子真的是一份完整的岗位描述」，不是「按钮被点到了」：
// 按例子正文里的关键词认（种子标签叫「医护」，正文写的是「临床护士」）。
check('工作室提供非计算机行业的现成例子（医护）', seedClicked === 'ok' && seedPicked.indexOf('临床护士') >= 0, String(seedClicked) + ' / ' + seedPicked.slice(0, 30));
await evalJs('document.querySelector("[data-shot=studio-local]").click()');
const draftReady = await waitFor(async () => {
  const name = await evalJs('document.querySelector("[data-shot=studio-name]").value');
  return name.length > 0 ? name : '';
}, '本地规则生成草稿', 15000);
check('不用联网也能把一句话补成结构化契约', draftReady.indexOf('面试官') >= 0, String(draftReady));
const draftFields = await evalJs('(() => { const pick = (n) => { const e = document.querySelector("[data-shot=" + n + "]"); return e === null ? "" : e.value; }; return { goal: pick("studio-goal"), blurb: pick("studio-blurb"), tactics: Array.from(document.querySelectorAll("[data-shot^=studio-tactic-]")).map((e) => e.value).filter((v) => v.length > 0).length }; })()');
check('草稿把目标、简介与追问手法都填上了', String(draftFields.goal).length >= 8 && String(draftFields.blurb).length >= 4 && draftFields.tactics >= 2, JSON.stringify(draftFields).slice(0, 120));
const promptShown = await evalJs('(() => { const b = document.querySelector("[data-shot=studio-prompt-toggle]"); if (b === null) return "no-toggle"; b.click(); return "ok"; })()');
const promptBody = await waitFor(async () => { const t = await evalJs('(() => { const pre = document.querySelector("[data-shot=studio-prompt]"); return pre === null ? "" : pre.innerText; })()'); return t.length > 200 ? t : ''; }, '工作室里的 System Prompt', 8000);
check('能看到这份自定义契约渲染出的 System Prompt', promptShown === 'ok' && promptBody.indexOf('## 追问预算') >= 0, String(promptBody.length) + ' 字');
const saved = await evalJs('(() => { const b = document.querySelector("[data-shot=studio-save]"); if (b === null) return "no-save"; if (b.disabled) return "disabled"; b.click(); return "ok"; })()');
const savedNote = await waitFor(async () => { const t = await evalJs('(document.querySelector("[data-shot=studio-note]") || { textContent: "" }).textContent'); return t.indexOf('已保存') >= 0 ? t : ''; }, '保存成功提示', 15000);
check('自定义面试官能存进库', saved === 'ok' && savedNote.length > 0, savedNote.slice(0, 60));
await evalJs('document.querySelector("[data-shot=studio-close]").click()');
await sleep(400);
const customChip = await waitFor(async () => { const n = await evalJs('document.querySelectorAll("[data-shot^=role-custom-]").length'); return n > 0 ? String(n) : ''; }, '面板出现自建面试官', 8000);
check('存下来的自定义面试官出现在面板里', customChip !== '', customChip + ' 位');
const customToggled = await evalJs('(() => { const b = document.querySelector("[data-shot^=role-custom-]"); if (b === null) return "no-chip"; b.click(); return "ok"; })()');
await sleep(350);
const contractFive = await contractCount();
check('自建面试官进面板后契约跟着多一条', customToggled === 'ok' && contractFive === 4, String(customToggled) + ' / ' + String(contractFive) + ' 条');
await evalJs('(() => { const b = document.querySelector("[data-shot^=role-custom-]"); if (b !== null) b.click(); return "ok"; })()');
await sleep(350);
await sleep(400);

await clickText('即时');
await clickText('开始质询');
const doneText = await waitText('置信度', 60000);
const cards = await countCards();
check('demo 场次跑完并渲染出主张卡片', cards === 5, String(cards) + ' 张');
await waitFor(async () => { const s = await sessions(); return s.length >= 2 ? 'ok' : ''; }, '两场会话', 20000);
const all = await sessions();
const demoSession = all.find((s) => s.status === 'done');
check('服务端把 demo 场次记成 done', demoSession !== undefined, JSON.stringify(all.map((s) => s.status)));
const view = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id)).json();
const advised = view.suggestions.filter((s) => s.status === 'suggested');
check('服务端判定 5 条，其中 4 条给出改写建议', view.verdicts.length === 5 && advised.length === 4 && view.suggestions.length === 5, '判定 ' + String(view.verdicts.length) + ' / 建议 ' + String(advised.length) + '（outcome ' + String(view.suggestions.length) + '）');
// 「等到出现」不等于「等到到齐」：waitText 抓的是第一次出现「置信度」的那一刻，
// 那时 5 条判定可能才到了 4 条。要按最终画面数，就得等它涨到服务端的条数。
const drawn = await waitFor(async () => {
  const text = await evalJs('document.body.innerText');
  const n = String(text).split('置信度').length - 1;
  return n >= view.verdicts.length ? String(n) : '';
}, '判定条数到齐', 20000);
check('界面画出的判定条数与服务端一致', drawn === String(view.verdicts.length), '界面 ' + String(drawn) + ' / 服务端 ' + String(view.verdicts.length));
// 每条判定都要写清「为什么这样判」：判据是固定文案，模型的解释只是措辞。
const whyLines = await evalJs('(document.body.innerText.match(/为什么这样判：/g) || []).length');
check('每条判定都写了判定口径', whyLines === view.verdicts.length, String(whyLines) + ' 条 / 判定 ' + String(view.verdicts.length) + ' 条');
// 报告有三种形态：Markdown 便于携带、可打印 HTML（浏览器另存为 PDF）、Word 便于接着改。
// 三种都要真取一遍：只看按钮存在，等于没验证「点下去拿得到东西」。
const reportHrefs = await evalJs('(() => { const pick = (name) => { const a = document.querySelector(\'[data-shot="\' + name + \'"]\'); return a === null ? "" : a.getAttribute("href"); }; return { md: pick("report-md"), pdf: pick("report-pdf"), doc: pick("report-docx") }; })()');
const hrefOf = (key) => String((reportHrefs ?? {})[key] ?? '');
check('头部给出 Markdown / PDF / Word 三个导出入口',
  hrefOf('md').indexOf('/report.md') >= 0 && hrefOf('pdf').indexOf('/report.html?print=1') >= 0 && hrefOf('doc').indexOf('/report.docx') >= 0,
  JSON.stringify(reportHrefs));
const report = await fetch('http://127.0.0.1:' + PORT + hrefOf('md'));
const reportText = await report.text();
check('Markdown 报告可下载且确实是 Markdown', report.status === 200 && reportText.charAt(0) === '#', String(reportText.length) + ' 字符');
const reportHtml = await fetch('http://127.0.0.1:' + PORT + hrefOf('pdf'));
const reportHtmlText = await reportHtml.text();
check('PDF 入口给的是带打印脚本的可打印 HTML',
  reportHtml.status === 200 && reportHtmlText.indexOf('window.print()') >= 0 && reportHtmlText.indexOf('CrossExam 质询报告') >= 0,
  String(reportHtmlText.length) + ' 字符');
// 真 .docx：后缀谁都改得了，这里查的是「里面装的是不是 zip 容器 + Word 的部件」。
// zip 把文件名存在未压缩的头部里，所以不用解压就能确认 word/document.xml 真的在场。
const reportDoc = await fetch('http://127.0.0.1:' + PORT + hrefOf('doc'));
const reportDocBytes = new Uint8Array(await reportDoc.arrayBuffer());
const reportDocRaw = Buffer.from(reportDocBytes).toString('latin1');
check('Word 入口给的是真 .docx（zip 容器 + Word 部件 + openxml 类型）',
  reportDoc.status === 200
    && String(reportDoc.headers.get('content-type')).indexOf('openxmlformats-officedocument.wordprocessingml.document') >= 0
    && String(reportDoc.headers.get('content-disposition')).indexOf('.docx') >= 0
    && reportDocBytes[0] === 0x50 && reportDocBytes[1] === 0x4b
    && reportDocRaw.indexOf('word/document.xml') >= 0,
  String(reportDocBytes.length) + ' 字节');
// 打包分享（C3）：一个文件带走整场。这里真下载一次——只验按钮存在，等于没验「发出去能不能看」。
const bundleHref = await evalJs('(() => { const a = document.querySelector(\'[data-shot="bundle-html"]\'); return a === null ? "" : a.getAttribute("href"); })()');
check('头部给出「打包分享」入口', String(bundleHref).indexOf('/bundle.html') >= 0, String(bundleHref));
const bundleRes = await fetch('http://127.0.0.1:' + PORT + String(bundleHref));
const bundleText = await bundleRes.text();
check('打包出来的是单文件 HTML 附件',
  bundleRes.status === 200
    && bundleText.indexOf('<!doctype html>') === 0
    && String(bundleRes.headers.get('content-disposition')).indexOf('attachment') >= 0
    && String(bundleRes.headers.get('content-disposition')).indexOf('crossexam-bundle-') >= 0,
  String(bundleText.length) + ' 字符');
// 硬规矩：没有外链。评委的机器可能断网，一张半白的纸比没有文件更糟。
check('打包文件里没有任何 http(s) 外链',
  bundleText.indexOf('http://') < 0 && bundleText.indexOf('https://') < 0,
  'http:// ' + String(bundleText.split('http://').length - 1) + ' 处 / https:// ' + String(bundleText.split('https://').length - 1) + ' 处');
check('打包文件里同时有报告正文、简历原文与事件时间线',
  bundleText.indexOf('主张与判定') >= 0 && bundleText.indexOf('附一、简历原文') >= 0 && bundleText.indexOf('附二、这一场是怎么跑出来的') >= 0,
  String(bundleText.length) + ' 字符');
// 判定台账（P14 补记）：报告是拿来读的，台账是拿来筛和排序的——真下载一次，确认它是个 xlsx 附件。
const ledgerHref = await evalJs('(() => { const a = document.querySelector(\'[data-shot="ledger-xlsx"]\'); return a === null ? "" : a.getAttribute("href"); })()');
check('头部给出「台账 Excel」入口', String(ledgerHref).indexOf('/ledger.xlsx') >= 0, String(ledgerHref));
const ledgerRes = await fetch('http://127.0.0.1:' + PORT + String(ledgerHref));
const ledgerBytes = new Uint8Array(await ledgerRes.arrayBuffer());
check('台账下来的是一个 xlsx 附件（PK 开头的 zip）',
  ledgerRes.status === 200
    && String(ledgerRes.headers.get('content-type')).indexOf('spreadsheetml.sheet') >= 0
    && String(ledgerRes.headers.get('content-disposition')).indexOf('crossexam-ledger-') >= 0
    && ledgerBytes[0] === 0x50 && ledgerBytes[1] === 0x4b,
  String(ledgerBytes.length) + ' 字节');
const chips = await evalJs('document.querySelector("header").innerText');
check('头部遥测显示调用与回放次数', chips.indexOf('调用') >= 0 && chips.indexOf('回放') >= 0 && chips.indexOf('追问') >= 0, chips.replace(/\n/g, ' / ').slice(0, 120));
await shot('03-done.png');

// P8：多 JD 驱动之后，一条追问可能同时挂两处锚（简历原文 + 岗位要求原文）。
// 这一段必须落在「清空」之前：那时 demo 场次还开着，要求与对照都还在。
const reqPaneText = await evalJs('(() => { const el = document.querySelector("[data-shot=requirements]"); return el === null ? "" : el.innerText; })()');
check('中栏多出「岗位要求对照」这一栏', reqPaneText.indexOf('岗位要求对照') >= 0 && view.requirements.length > 0, String(view.requirements.length) + ' 条要求');
const reqCards = await evalJs('Array.from(document.querySelectorAll("[data-shot]")).filter((e) => /^req-[A-Z][0-9]+$/.test(String(e.getAttribute("data-shot")))).length');
const reqReasons = await evalJs('(document.body.innerText.match(/为什么这么判：/g) || []).length');
check('每条要求一张卡，且都写了为什么这么判', reqCards === view.requirements.length && reqReasons === view.requirements.length, String(reqCards) + ' 张 / ' + String(reqReasons) + ' 条理由');
const reqGroups = await evalJs('document.querySelectorAll("[data-shot^=req-group-]").length');
check('对照结果按「答得上 / 答得含糊 / 简历里没写」分组', reqGroups >= 1 && reqGroups <= 3, String(reqGroups) + ' 组');
const anchoredProbes = view.probes.filter((probe) => probe.requirementId != null && probe.jdAnchor != null);
const jdAnchorTags = await evalJs('document.querySelectorAll("[data-shot^=jd-anchor-]").length');
check('照着岗位要求追问的那几条，在卡片上标出了要求原文', anchoredProbes.length > 0 && jdAnchorTags === anchoredProbes.length, String(jdAnchorTags) + ' 处 / 服务端 ' + String(anchoredProbes.length) + ' 处');
const jdPaneBrief = await evalJs('(() => { const el = document.querySelector("[data-shot=jd]"); return el === null ? "" : el.innerText; })()');
check('右栏并排画出岗位要求原文与抽出的要求条数', jdPaneBrief.indexOf('岗位要求原文') >= 0 && jdPaneBrief.indexOf('条要求') >= 0, jdPaneBrief.split('\n').join(' / ').slice(0, 70));
const firstReq = view.requirements[0];
// 表达式要在 Node 这侧拼好再送进页面：firstReq 是 Node 的变量，页面里没有它
const quoteBtn = 'req-quote-' + firstReq.id;
const quoteClicked = await evalJs('(() => { const b = document.querySelector("[data-shot=" + ' + JSON.stringify(quoteBtn) + ' + "]"); if (b === null) return "no-button"; b.click(); return "ok"; })()');
const jdFocused = await waitFor(async () => { const t = await evalJs('(() => { const el = document.querySelector("[data-shot=jd]"); return el === null ? "" : el.innerText; })()'); return t.indexOf('聚焦') >= 0 ? t : ''; }, '岗位要求原文聚焦', 8000);
const jdMarkText = await evalJs('(() => { const m = document.querySelector("[data-shot=jd] mark.anchor-hit"); return m === null ? "" : m.innerText; })()');
const wantRange = '第 ' + String(firstReq.anchor.start + 1) + '\u2013' + String(firstReq.anchor.end) + ' 字';
check('点要求能跳到 JD 原文那一段并把它标出来',
  quoteClicked === 'ok' && jdFocused.indexOf(wantRange) >= 0 && String(jdMarkText).split(/\s+/).join('') === String(firstReq.anchor.quote).split(/\s+/).join(''),
  wantRange + ' / ' + String(jdMarkText).length + ' 字');

// P10 · A3：按类别看短板。同一份判定的另一种摆法——界面要能直接读出结论与最该补的几处，
// 而且条数必须与服务端算出来的一致（报告与界面共用 shared/shortfall.ts，不许各排一遍）。
const shortfallPane = await evalJs('(() => { const el = document.querySelector("[data-shot=shortfall]"); return el === null ? "" : el.innerText; })()');
check('过程面板多出「按类别看短板」并给出结论',
  shortfallPane.indexOf('按类别看短板') >= 0 && shortfallPane.indexOf('欠证据') >= 0,
  shortfallPane.split('\n').join(' / ').slice(0, 80));
const shortfallCats = await evalJs('document.querySelectorAll("[data-shot^=shortfall-cat-]").length');
const judgedCats = new Set(view.claims.filter((claim) => claim.verdict !== null).map((claim) => claim.category)).size;
check('按类别分组，组数等于判定过的类别数',
  shortfallCats === judgedCats,
  String(shortfallCats) + ' 组 / 服务端 ' + String(judgedCats) + ' 个类别');
const weakClaims = view.claims.filter((claim) => claim.verdict !== null && claim.verdict !== 'solid');
const weakButtons = await evalJs('Array.from(document.querySelectorAll("[data-shot]")).filter((e) => /^shortfall-C[0-9]+$/.test(String(e.getAttribute("data-shot")))).length');
check('最该补的名单条数等于服务端算出的短板数（上限 3）',
  weakClaims.length > 0 && weakButtons === Math.min(weakClaims.length, 3),
  String(weakButtons) + ' 条 / 服务端 ' + String(weakClaims.length) + ' 条短板');
// 名单只有前 3 条，服务端顺序里的第一条短板未必在榜上（它可能正是被上限挡掉的那条）——
// 所以要先从页面上取一个真实存在的按钮，再据此查回主张与它应该聚焦的区间。
const firstWeakShot = await evalJs('(() => { const b = Array.from(document.querySelectorAll("[data-shot]")).find((e) => /^shortfall-C[0-9]+$/.test(String(e.getAttribute("data-shot")))); return b === null ? "" : String(b.getAttribute("data-shot")); })()');
const firstWeak = view.claims.filter((claim) => 'shortfall-' + claim.id === firstWeakShot)[0];
const weakRange = describeRangeOf(firstWeak);
check('名单上的第一条能在主张里找回原文区间', firstWeak !== undefined && weakRange.length > 0, firstWeakShot + ' → ' + weakRange);
const clickWeak = '(() => { const b = document.querySelector("[data-shot=' + firstWeakShot + ']"); if (b !== null) b.click(); })()';
await evalJs(clickWeak);
const resumeFocused = await waitFor(async () => { const t = await evalJs('document.querySelector("[data-shot=resume]").innerText'); return t.indexOf('聚焦') >= 0 ? t : ''; }, '简历聚焦到短板主张', 8000);
check('点短板名单里的主张，右栏简历跳到它的原文位置',
  resumeFocused.indexOf('聚焦') >= 0 && resumeFocused.indexOf(weakRange) >= 0,
  resumeFocused.split('\n').slice(0, 2).join(' / ').slice(0, 70));


// P10 · A4：轮到你了。反问是「锦上添花」的一节——有材料才生成，每句都必须带原文依据，
// 而且必须写清楚回答是沙盘模拟的，不是真 HR 在答。
const counterPane = await evalJs('(() => { const el = document.querySelector("[data-shot=counters]"); return el === null ? "" : el.innerText; })()');
check('中栏多出「轮到你了（可以反问）」这一栏', counterPane.indexOf('轮到你了') >= 0 && view.counters.length > 0, String(view.counters.length) + ' 句');
const counterCards = await evalJs('document.querySelectorAll("[data-shot^=counter-quote-]").length');
check('每句反问一张卡：带依据原文、写明为什么值得问，并说清回答是模拟的',
  counterCards === view.counters.length && counterPane.indexOf('沙盘模拟') >= 0 && counterPane.indexOf('为什么值得问') >= 0,
  String(counterCards) + ' 句 / 服务端 ' + String(view.counters.length) + ' 句');
const jdSourced = view.counters.filter((item) => item.source === 'jd');
const resumeSourced = view.counters.filter((item) => item.source === 'resume');
check('两种依据都标出来源，一条都不含糊',
  jdSourced.length + resumeSourced.length === view.counters.length &&
    (jdSourced.length === 0 || counterPane.indexOf('依据岗位要求') >= 0) &&
    (resumeSourced.length === 0 || counterPane.indexOf('依据简历原话') >= 0),
  String(jdSourced.length) + ' 句来自岗位要求 / ' + String(resumeSourced.length) + ' 句来自简历原话');
const rejectedBlock = await evalJs('document.querySelector("[data-shot=counter-rejected]") === null ? "no" : "yes"');
check('锚不回材料的句子不进正文，只在下面说明为什么被丢掉',
  (view.counterRejected.length === 0) === (rejectedBlock === 'no'),
  String(view.counterRejected.length) + ' 句被丢掉 / 界面 ' + rejectedBlock);
// 点引文要跳回那句依据所在的那一份原文（简历或 JD，取决于这句反问的依据来自哪里）
const resumeCounter = resumeSourced[0] ?? view.counters[0];
const counterShot = 'counter-quote-' + resumeCounter.id;
await evalJs('(() => { const b = document.querySelector("[data-shot=" + ' + JSON.stringify(counterShot) + ' + "]"); if (b !== null) b.click(); })()');
const counterRange = describeRangeOf(resumeCounter);
const counterPaneShot = resumeCounter.source === 'jd' ? 'jd' : 'resume';
const counterFocus = await waitFor(async () => { const t = await evalJs('document.querySelector("[data-shot=" + ' + JSON.stringify(counterPaneShot) + ' + "]").innerText'); return t.indexOf(counterRange) >= 0 ? t : ''; }, '原文聚焦到反问的依据', 8000);
check('点反问的引文，那一侧的原文跳到它的依据那一段', counterFocus.indexOf(counterRange) >= 0, counterPaneShot + ' → ' + counterRange);

// 第 8 项：勾选 → 确认采纳 → 简历被真的改掉 → 导出三件套 → 全部撤销退回原文。
// 这一段必须落在「清空」之前：那时 demo 场次还开着，5 条主张里有 4 条带改写建议。
// 断言分三层：界面上的勾选与结论、服务端真的改了、导出的文件里真有改动。
// C1：改完再跑一遍 -> 比上次。一场跑完右栏就有「比上次」这一栏，
// 第一场它说的是「这是第一版」；「改完再跑一遍」按钮只在真的采纳过之后才出现——
// 没改过简历就点它，等于把同一份简历跑两遍，比出来的「没变」毫无意义。
// 「这是第一版」这五个字是这一栏的副标题（Pane 的 subtitle），headline 里是那句解释，
// 所以这里读整栏的文字：两处都在这一栏里，分开读会把状态与说明割成两个断言。
const comparePane = await textOf('compare');
check('跑完一场，「比上次」就说清这是第一版', comparePane.indexOf('第一版') >= 0 && comparePane.indexOf('改完再跑一遍') >= 0, comparePane.replace(/\n/g, ' / ').slice(0, 70));
const rerunIdle = await hasShot('revision-rerun');
check('没改过简历时不给「改完再跑一遍」', rerunIdle === 'no', rerunIdle);
const revBar = await evalJs('(() => { const el = document.querySelector("[data-shot=revisions]"); return el === null ? "" : el.innerText; })()');
check('右栏有「采纳改写」这一栏', revBar.indexOf('采纳改写') >= 0, revBar.replace(/\n/g, ' / ').slice(0, 60));
const chooseCount = await evalJs('document.querySelectorAll("[data-shot^=choose-]").length');
check('每条有建议的主张都能勾选采纳', chooseCount === advised.length, String(chooseCount) + ' 个勾选框 / ' + String(advised.length) + ' 条建议');
await evalJs('document.querySelector("[data-shot=revision-accept-all]").click()');
await sleep(250);
const chosenBar = await evalJs('(() => { const el = document.querySelector("[data-shot=revisions]"); return el === null ? "" : el.innerText; })()');
check('「全部采纳」把建议一次勾上', chosenBar.indexOf('本次勾选 ' + String(advised.length)) >= 0, chosenBar.replace(/\n/g, ' / ').slice(0, 60));
await evalJs('document.querySelector("[data-shot=revision-submit]").click()');
const revisedNote = await waitFor(async () => { const t = await evalJs('(() => { const el = document.querySelector("[data-shot=revision-note]"); return el === null ? "" : el.innerText; })()'); return t.length > 0 ? t : ''; }, '采纳结论', 20000);
check('确认采纳后给出结论（改成了几处）', revisedNote.indexOf('已按这次勾选改好简历') >= 0, revisedNote.slice(0, 80));
const rerunReady = await hasShot('revision-rerun');
check('采纳之后才出现「改完再跑一遍」', rerunReady === 'yes', rerunReady);
// 这一条不是装饰：离线回放的卡带是按提示词指纹录的，只录了「一键示例 → 全部采纳那几条建议」这一条路，
// 评委自己改过别处再点这个按钮就会找不到卡带。事先说明白，比事后报一个看不懂的错强。
const rerunHint = await evalJs('(() => { const el = document.querySelector("[data-shot=revision-rerun-hint]"); return el === null ? "" : el.innerText; })()');
check('离线回放里「改完再跑一遍」旁边写明只录了演示这一条路', rerunHint.indexOf('离线回放只录了') >= 0 && rerunHint.indexOf('联网') >= 0, rerunHint.slice(0, 70));
const revisedResume = (await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id + '/revisions')).json()).revised;
check('服务端真的把简历改了（不是只在前端画一下）',
  revisedResume !== null && revisedResume.applied.length > 0 && revisedResume.text !== view.session.resumeText,
  revisedResume === null ? 'null' : String(revisedResume.applied.length) + ' 处 / ' + String(revisedResume.text.length) + ' 字');
const paneRevised = await evalJs('document.querySelector("[data-shot=resume]").innerText');
check('右栏换成改完的版本并标出改动', paneRevised.indexOf('改完的简历') >= 0 && paneRevised.indexOf('改动 ') >= 0, paneRevised.replace(/\n/g, ' / ').slice(0, 70));
const exportHrefs = await evalJs('(() => { const pick = (n) => { const a = document.querySelector("[data-shot=" + n + "]"); return a === null ? "" : a.getAttribute("href"); }; return { txt: pick("resume-txt"), pdf: pick("resume-pdf"), doc: pick("resume-docx") }; })()');
const resumeHref = (key) => String((exportHrefs ?? {})[key] ?? '');
check('改完之后才出现 txt / PDF / Word 三个导出入口',
  resumeHref('txt').indexOf('/resume.txt') >= 0 && resumeHref('pdf').indexOf('/resume.html?') >= 0 && resumeHref('doc').indexOf('/resume.docx') >= 0,
  JSON.stringify(exportHrefs));
const resumeTxt = await fetch('http://127.0.0.1:' + PORT + resumeHref('txt'));
const resumeTxtText = await resumeTxt.text();
check('导出的 txt 就是改完的那一版', resumeTxt.status === 200 && resumeTxtText === (revisedResume === null ? '' : revisedResume.text), String(resumeTxtText.length) + ' 字');
const resumeHtml = await fetch('http://127.0.0.1:' + PORT + resumeHref('pdf'));
const resumeHtmlText = await resumeHtml.text();
check('PDF 入口给的是带改动标记与打印脚本的可打印 HTML',
  resumeHtml.status === 200 && resumeHtmlText.indexOf('mark class') >= 0 && resumeHtmlText.indexOf('本版改了什么') >= 0 && resumeHtmlText.indexOf('window.print()') >= 0,
  String(resumeHtmlText.length) + ' 字符');
const resumeDoc = await fetch('http://127.0.0.1:' + PORT + resumeHref('doc'));
const resumeDocBytes = new Uint8Array(await resumeDoc.arrayBuffer());
check('简历的 Word 入口给的是真 .docx（不是网页换个后缀）',
  resumeDoc.status === 200
    && String(resumeDoc.headers.get('content-type')).indexOf('openxmlformats-officedocument.wordprocessingml.document') >= 0
    && resumeDocBytes[0] === 0x50 && resumeDocBytes[1] === 0x4b
    && Buffer.from(resumeDocBytes).toString('latin1').indexOf('word/document.xml') >= 0,
  String(resumeDocBytes.length) + ' 字节');
// B2：并排看改动。默认收起，展开后每条改动一行，左边原文右边改后。
const hasDiffBefore = await evalJs('document.querySelector("[data-shot=revision-diff]") === null');
check('并排对照默认收起，不占这一栏的地方', hasDiffBefore === true, String(hasDiffBefore));
await clickShot('revision-diff-toggle');
await sleep(250);
const diffRows = await evalJs('(() => { const t = document.querySelector("[data-shot=revision-diff]"); if (t === null) return -1; return t.querySelectorAll("tbody tr").length; })()');
const appliedCount = revisedResume === null ? -2 : revisedResume.applied.length;
check('展开后每条改动一行，改前改后并排', diffRows === appliedCount, String(diffRows) + ' 行 / ' + String(appliedCount) + ' 处改动');
const diffHead = await evalJs('(() => { const t = document.querySelector("[data-shot=revision-diff]"); if (t === null) return ""; return t.querySelector("thead").innerText; })()');
check('对照表两列写的是「原文」与「改后」', String(diffHead).indexOf('原文') >= 0 && String(diffHead).indexOf('改后') >= 0, String(diffHead).split(String.fromCharCode(10)).join(' '));
await clickShot('revision-diff-toggle');
await sleep(200);
const diffGone = await evalJs('document.querySelector("[data-shot=revision-diff]") === null');
check('再点一次把对照收起来', diffGone === true, String(diffGone));
await evalJs('document.querySelector("[data-shot=revision-discard]").click()');
const discardNote = await waitFor(async () => { const t = await evalJs('(() => { const el = document.querySelector("[data-shot=revision-note]"); return el === null ? "" : el.innerText; })()'); return t.indexOf('已撤销全部采纳') >= 0 ? t : ''; }, '撤销结论', 20000);
const afterDiscard = (await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id + '/revisions')).json()).revised;
const paneBack = await evalJs('document.querySelector("[data-shot=resume]").innerText');
check('「全部撤销」把简历退回原文（界面与服务端同时退）', discardNote.length > 0 && afterDiscard === null && paneBack.indexOf('改完的简历') < 0, String(afterDiscard));
// A1：用户自己补一句真话。挑的是没有改写建议的那条主张——
// 它原本连勾选框都没有，补了说明之后必须能勾上，否则「确认采纳」就成了点了没反应的按钮。
async function shotSelector(name) {
  return "[data-shot=" + JSON.stringify(name) + "]";
}
async function textOf(name) {
  const selector = await shotSelector(name);
  return evalJs("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); return el === null ? '' : el.innerText; })()");
}
async function clickShot(name) {
  const selector = await shotSelector(name);
  return evalJs("(() => { const el = document.querySelector(" + JSON.stringify(selector) + "); if (el === null) return 'missing'; el.click(); return 'ok'; })()");
}
async function hasShot(name) {
  const selector = await shotSelector(name);
  return evalJs("document.querySelector(" + JSON.stringify(selector) + ") === null ? 'no' : 'yes'");
}
const chooseCountBefore = await evalJs('document.querySelectorAll(' + JSON.stringify('[data-shot^=choose-]') + ').length');
check('补说明之前，只有带建议的主张能勾选', chooseCountBefore === advised.length, String(chooseCountBefore) + ' 个 / 建议 ' + String(advised.length) + ' 条');
const noSuggest = view.claims.find((c) => !advised.some((s) => s.claimId === c.id));
const supId = String(noSuggest === undefined ? '' : noSuggest.id);
const hadChoose = await hasShot('choose-' + supId);
check('没有建议的那条主张本来就勾不上', hadChoose === 'no', supId + ' → ' + hadChoose);
const SUP_TEXT = '日订单 30 万，峰值 QPS 5000（这句是我自己补的事实）。';
const typedSup = await setShot('supplement-input-' + supId, SUP_TEXT);
check('卡片上有「补一句真话」的输入框，能填进去', typedSup > 0, String(typedSup) + ' 字');
await clickShot('supplement-save-' + supId);
const supNote = await waitFor(async () => { const t = await textOf('supplement-note-' + supId); return t.indexOf('已记下') >= 0 ? t : ''; }, '补充说明已存下', 15000);
check('存下这句并给出结论', supNote.indexOf('已记下') >= 0, supNote.slice(0, 60));
const shownSup = await textOf('supplement-text-' + supId);
check('这句显示在那张卡片上', shownSup.indexOf('峰值 QPS 5000') >= 0, shownSup.slice(0, 50));
const chooseNow = await hasShot('choose-' + supId);
check('补了说明之后这条也能勾选采纳', chooseNow === 'yes', chooseNow);
await clickShot('choose-' + supId);
await sleep(200);
await clickShot('revision-submit');
const supAccepted = await waitFor(async () => { const t = await textOf('revision-note'); return t.indexOf('已按这次勾选改好简历') >= 0 ? t : ''; }, '采纳补充说明', 20000);
check('没有建议、只有这句补充说明，也能确认采纳', supAccepted.indexOf('改成了 1 处') >= 0, supAccepted.slice(0, 70));
const supRevised = (await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id + '/revisions')).json()).revised;
const lineCountOf = (t) => String(t).split(String.fromCharCode(10)).length;
check('服务端把这句话作为新的一行加进简历（原文一个字没动）',
  supRevised !== null && supRevised.text.indexOf('峰值 QPS 5000') >= 0 && lineCountOf(supRevised.text) === lineCountOf(view.session.resumeText) + 1,
  supRevised === null ? 'null' : lineCountOf(supRevised.text) + ' 行 / 原文 ' + lineCountOf(view.session.resumeText) + ' 行');
const supTxt = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id + '/resume.txt')).text();
check('导出的简历里就有这句新加的话', supTxt.indexOf('峰值 QPS 5000') >= 0 && supTxt === supRevised.text, String(supTxt.length) + ' 字');
// 存下之后卡片会收起来（textarea 与按钮都不再渲染），要改或要删得先点「改一句」。
// 这是刻意的：那句真话是要拿出去的事实，不该在界面上一直摆着一个「删掉」等着被误点。
const deleteHidden = await hasShot('supplement-delete-' + supId);
check('存下之后收起编辑区，删除按钮不常驻', deleteHidden === 'no', deleteHidden);
await clickShot('supplement-edit-' + supId);
const reopened = await hasShot('supplement-delete-' + supId);
check('点「改一句」才重新展开，此时能删掉这句', reopened === 'yes', reopened);
// 收尾：删掉这句、再撤销，让后面的场景看到的是「刚跑完、什么都没改」的干净状态
await clickShot('supplement-delete-' + supId);
const supDeleted = await waitFor(async () => { const t = await textOf('supplement-note-' + supId); return t.indexOf('已删掉') >= 0 ? t : ''; }, '补充说明已删掉', 15000);
await clickShot('revision-discard');
const backToOriginal = await waitFor(async () => { const t = await textOf('revision-note'); return t.indexOf('已撤销全部采纳') >= 0 ? t : ''; }, '再次撤销', 20000);
const settled = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id)).json();
const settledRev = (await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + demoSession.id + '/revisions')).json()).revised;
check('删掉补充说明再撤销之后，库与界面都回到没有改动的状态',
  supDeleted.length > 0 && backToOriginal.length > 0 && settled.supplements.length === 0 && settledRev === null,
  String(settled.supplements.length) + ' 句补充说明 / revised ' + String(settledRev));

// C1：改完再跑一遍。这一步走完整链路——采纳改写、点按钮、新开一场、比上次出结论。
// 只验页面元素存不存在是不够的：这个功能的价值全在「判定真的变了」这句话上，
// 所以断言落在「比上次」那一栏的实际文字上，而且要求它说出 1 → 5。
await evalJs('document.querySelector("[data-shot=revision-accept-all]").click()');
await sleep(250);
await evalJs('document.querySelector("[data-shot=revision-submit]").click()');
const rerunNote = await waitFor(async () => { const t = await textOf('revision-note'); return t.indexOf('已按这次勾选改好简历') >= 0 ? t : ''; }, '采纳完成', 20000);
check('再跑一遍之前先把改写真的采纳了', rerunNote.length > 0, rerunNote.slice(0, 60));
const preRerunSessions = (await sessions()).length;
await clickShot('revision-rerun');
const compareAfter = await waitFor(async () => { const t = await textOf('compare'); return t.indexOf('变好') >= 0 ? t : ''; }, '比上次出结论', 40000);
check('点「改完再跑一遍」会新开一场并当场比出结论',
  compareAfter.indexOf('变好 4 条') >= 0 && compareAfter.indexOf('站得住 1 → 5 条') >= 0,
  compareAfter.replace(/\n/g, ' / ').slice(0, 100));
const postRerunSessions = (await sessions()).length;
check('这一场是新的一场，不是把上一场覆盖掉', postRerunSessions === preRerunSessions + 1, String(preRerunSessions) + ' → ' + String(postRerunSessions));
const rerunCards = await countCards();
check('新一场的判定全变成了站得住', rerunCards === 5 && compareAfter.indexOf('变差') < 0, String(rerunCards) + ' 张卡 / 变差 0 条');
// P12 ②：成长档案。这一场是第二版，所以打开时必须能连出轨迹——
// 「改完再跑一遍」只给一句话结论，每一版各自判了什么要看这里。
const growthEntry = await hasShot('compare-growth');
check('第二版的「比上次」栏多一颗「看全部版本」', growthEntry === 'yes', growthEntry);
await clickShot('compare-growth');
const growthText = await waitFor(async () => { const t = await textOf('growth'); return t.indexOf('条主张轨迹') >= 0 ? t : ''; }, '成长档案画出轨迹', 15000);
check('成长档案把这条版本链连起来', growthText.indexOf('2 版') >= 0 && growthText.indexOf('已经改站住') >= 0, growthText.replace(/\n/g, ' / ').slice(0, 90));
const growthVersions = await evalJs('document.querySelectorAll(' + JSON.stringify('[data-shot=growth-versions] li') + ').length');
check('每一版一格，两版都在', growthVersions === 2, String(growthVersions) + ' 格');
const fixedText = await textOf('growth-fixed');
check('已经改站住的那几条摆在明面上', fixedText.indexOf('已经改站住') >= 0 && fixedText.indexOf('站得住') >= 0, fixedText.replace(/\n/g, ' / ').slice(0, 70));
const trailsBefore = await evalJs('document.querySelectorAll(' + JSON.stringify('[data-shot=growth-all] [data-shot=growth-trail]') + ').length');
check('全部轨迹默认收着，不跟结论抢地方', trailsBefore === 0, String(trailsBefore) + ' 条');
await clickShot('growth-toggle');
const trailsAfter = await evalJs('document.querySelectorAll(' + JSON.stringify('[data-shot=growth-all] [data-shot=growth-trail]') + ').length');
check('展开全部轨迹，条数与这一版的主张数对得上', trailsAfter === 5, String(trailsAfter) + ' 条');
await clickShot('growth-close');
await sleep(200);
const growthClosed = await hasShot('growth');
check('关掉之后覆盖层收干净', growthClosed === 'no', growthClosed);

// P12 ③：一岗一版。筛的对象是「这份简历 × 这个岗位」——对得上的行留下，对不上的行去掉，
// 一个字都不改。断言分三层：界面上的条数与接口一致、右栏正文与接口正文逐字相同、
// 导出的三件套真能拿到同一份文本（而且不含任何外链，断网也能交）。
const tailorSession = (await sessions())[0];
const tailorDetail = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + tailorSession.id)).json();
const tailorJdId = tailorDetail.jds[0].id;
const tailorEntry = await hasShot('jd-tailor');
check('岗位原文那一栏给出「按这个岗位出一版」', tailorEntry === 'yes', tailorEntry);
await clickShot('jd-tailor');
const tailorPane = await waitFor(async () => { const t = await textOf('tailor'); return t.indexOf('留下') >= 0 ? t : ''; }, '一岗一版出结论', 15000);
const tailorView = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/' + tailorSession.id + '/tailor?jd=' + tailorJdId)).json();
check('界面上的条数与接口算出来的一致',
  tailorPane.indexOf('留下 ' + String(tailorView.keptClaims.length) + ' 条主张') >= 0 &&
    tailorPane.indexOf('去掉 ' + String(tailorView.droppedClaims.length) + ' 条') >= 0,
  String(tailorView.keptClaims.length) + ' 留下 / ' + String(tailorView.droppedClaims.length) + ' 去掉');
const droppedShown = await hasShot('tailor-dropped');
check('去掉哪几条写在明面上（去掉的就是对不上这个岗位的）',
  (tailorView.droppedClaims.length === 0) === (droppedShown === 'no'),
  String(tailorView.droppedClaims.length) + ' 条 / 界面 ' + droppedShown);
const paneTailored = await evalJs('document.querySelector("[data-shot=resume]").innerText');
check('右栏切到按岗位筛的那一版，标题写明是筛出来的',
  paneTailored.indexOf('这一版（按岗位筛）') >= 0 && paneTailored.indexOf('留下 ' + String(tailorView.keptSegments) + ' 段') >= 0,
  paneTailored.replace(/\n/g, ' / ').slice(0, 90));
const paneText = await evalJs('(() => { const el = document.querySelector("[data-shot=resume] .resume-text"); return el === null ? "" : el.innerText; })()');
const squeeze = (s) => String(s).replace(/\s+/g, '');
check('右栏正文与接口返回的正文逐字相同（筛的时候没有偷偷改字）',
  String(paneText).length > 0 && squeeze(paneText) === squeeze(tailorView.text),
  String(String(paneText).length) + ' 字 / 接口 ' + String(tailorView.text.length) + ' 字');
const tailorHrefs = await evalJs('(() => { const pick = (n) => { const a = document.querySelector("[data-shot=" + n + "]"); return a === null ? "" : a.getAttribute("href") || ""; }; return { txt: pick("tailor-txt"), pdf: pick("tailor-pdf"), doc: pick("tailor-docx") }; })()');
const tailorHref = (key) => String((tailorHrefs ?? {})[key] ?? '');
check('这一版有 txt / PDF / Word 三个导出入口',
  tailorHref('txt').indexOf('/tailored.txt') >= 0 && tailorHref('pdf').indexOf('/tailored.html') >= 0 && tailorHref('doc').indexOf('/tailored.docx') >= 0,
  JSON.stringify(tailorHrefs));
const tailorTxtRes = await fetch('http://127.0.0.1:' + PORT + tailorHref('txt'));
const tailorTxt = await tailorTxtRes.text();
check('导出的 txt 就是筛出来的那一版', tailorTxtRes.status === 200 && squeeze(tailorTxt) === squeeze(tailorView.text), String(tailorTxt.length) + ' 字');
const tailorDocRes = await fetch('http://127.0.0.1:' + PORT + tailorHref('doc'));
const tailorDocBytes = new Uint8Array(await tailorDocRes.arrayBuffer());
check('导出的 Word 是真 .docx 附件，文件名标着是筛出来的一版',
  tailorDocRes.status === 200
    && String(tailorDocRes.headers.get('content-type')).indexOf('openxmlformats-officedocument.wordprocessingml.document') >= 0
    && String(tailorDocRes.headers.get('content-disposition')).indexOf('tailored') >= 0
    && tailorDocBytes[0] === 0x50
    && Buffer.from(tailorDocBytes).toString('latin1').indexOf('word/document.xml') >= 0,
  String(tailorDocBytes.length) + ' 字节');
const tailorHtmlRes = await fetch('http://127.0.0.1:' + PORT + tailorHref('pdf'));
const tailorHtml = await tailorHtmlRes.text();
check('导出的 PDF 入口给的是可打印 HTML，且整份档案没有一条外链',
  tailorHtmlRes.status === 200 && tailorHtml.indexOf('window.print') >= 0 && tailorHtml.indexOf('http://') < 0 && tailorHtml.indexOf('https://') < 0,
  String(tailorHtml.length) + ' 字符');
await clickShot('resume-show-original');
const backOriginal = await waitFor(async () => { const t = await evalJs('document.querySelector("[data-shot=resume]").innerText'); return t.indexOf('按岗位筛') < 0 ? t : ''; }, '切回原文', 8000);
check('看完筛过的这一版能切回原文（同一栏的第三种视图，不是新开一栏）',
  backOriginal.indexOf('简历原文') >= 0, backOriginal.replace(/\n/g, ' / ').slice(0, 60));
const contractBadge = await evalJs('(() => { const b = document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "contract-toggle" + String.fromCharCode(34) + String.fromCharCode(93) + ""); b.click(); return b.textContent; })()');
const badgeText = await waitFor(async () => { const t = await bodyText(); return t.indexOf('与运行时一致') >= 0 ? t : ''; }, '契约对账徽章', 8000);
check('跑完后契约能与运行时对账', badgeText.indexOf('与运行时一致') >= 0, String(contractBadge).slice(0, 30));
await evalJs('(() => { const b = document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "contract-prompt" + String.fromCharCode(34) + String.fromCharCode(93) + ""); if (b) b.click(); return "ok"; })()');
const promptText = await waitFor(async () => { const t = await evalJs('(() => { const pre = document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "contracts" + String.fromCharCode(34) + String.fromCharCode(93) + " pre"); return pre === null ? "" : pre.innerText; })()'); return t.length > 200 ? t : ''; }, 'System Prompt 正文', 8000);
check('能展开这位面试官实际拿到的 System Prompt', promptText.indexOf('## 追问预算') >= 0, String(promptText.length) + ' 字');

// 清空按钮在投料台（这一段之前页面停在质询台）。
await gotoPage('intake');
await clickText('清空');
await sleep(500);
const clearedLen = await evalJs('document.querySelectorAll("textarea")[0].value.length');
const clearedDisabled = await evalJs('document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "run" + String.fromCharCode(34) + String.fromCharCode(93) + "").disabled');
const clearedCards = await countCards();
check('清空把简历与棋盘都收回空状态', clearedLen === 0 && clearedDisabled === true && clearedCards === 0, '简历 ' + String(clearedLen) + ' 字 / 灰 ' + String(clearedDisabled) + ' / 卡片 ' + String(clearedCards));
// 岗位模板库（P9）：不熟悉某个行业的人，也能在十秒内得到一份「有东西可问」的料。
// 放在「清空」之后：这时投料台是空的，装完模板之后多出来的每一样都是模板带来的。
const tplIndustryCount = await evalJs('document.querySelectorAll("[data-shot^=tpl-industry-]").length');
const tplJobCount = await evalJs('Array.from(document.querySelectorAll("[data-shot^=tpl-]")).filter((e) => String(e.getAttribute("data-shot")).indexOf("tpl-industry-") < 0 && String(e.getAttribute("data-shot")) !== "tpl-note").length');
check('投料台给出「行业 × 岗位」模板选择器', tplIndustryCount === 12 && tplJobCount === 3, String(tplIndustryCount) + ' 个行业 / ' + String(tplJobCount) + ' 个岗位');
const tplCustomBefore = await evalJs('document.querySelectorAll("[data-shot^=role-custom-]").length');
// 行业 chip 靠正文认，不靠属性值里的中文；换行业之后岗位列表必须跟着换，否则 36 条就是平铺出来的。
const pickIndustry = (name) => '(function () { var chip = Array.from(document.querySelectorAll("[data-shot^=tpl-industry-]")).find(function (x) { return String(x.textContent).indexOf(' + JSON.stringify(name) + ') >= 0; }); if (chip === undefined) return "no-chip"; chip.click(); return "ok"; })()';
const tplSwitched = await evalJs(pickIndustry('财务会计'));
const tplFinance = await waitFor(async () => {
  const ids = await evalJs('Array.from(document.querySelectorAll("[data-shot^=tpl-]")).map((e) => String(e.getAttribute("data-shot"))).filter((n) => n.indexOf("tpl-fin-") === 0).join(",")');
  return String(ids).length > 0 ? String(ids) : '';
}, '切到财务会计后的岗位列表', 8000);
check('换个行业，岗位列表跟着换', tplSwitched === 'ok' && tplFinance.indexOf('tpl-fin-cost') >= 0, tplFinance);
await evalJs(pickIndustry('医疗护理'));
const tplBack = await waitFor(async () => {
  const found = await evalJs('document.querySelector("[data-shot=tpl-med-pharmacy-lead]") !== null');
  return found === true ? 'ok' : '';
}, '回到医疗护理的岗位列表', 8000);
const tplHint = await evalJs('(function () { var b = document.querySelector("[data-shot=tpl-med-pharmacy-lead]"); return b === null ? "" : String(b.getAttribute("title")); })()');
check('岗位按钮上带着「这类简历常见的坑」', tplBack === 'ok' && String(tplHint).length >= 10, String(tplHint).slice(0, 60));
const tplClicked = await evalJs('(function () { var b = document.querySelector("[data-shot=tpl-med-pharmacy-lead]"); if (b === null) return "no-button"; if (b.disabled) return "busy"; b.click(); return "ok"; })()');
// waitFor 只认非空字符串，所以把「填好了没」的判断放在回调里，别把对象丢出来。
const tplFilled = await waitFor(async () => {
  const state = await evalJs('(function () { var ta = document.querySelectorAll("textarea"); var inputs = Array.from(document.querySelectorAll("input:not([type=file])")); var title = inputs.find(function (e) { return String(e.placeholder).indexOf("例如") >= 0; }); return { resume: ta[0] ? ta[0].value.length : 0, jd: ta[1] ? ta[1].value.length : 0, title: title ? title.value : "" }; })()');
  return state.resume >= 200 && state.jd >= 180 && state.title.length > 0 ? String(state.resume) + '/' + String(state.jd) + '/' + state.title : '';
}, '模板把料填进投料台', 15000);
check('点一下模板：岗位名、JD、示例简历一起填好', tplClicked === 'ok' && tplFilled.length > 0, String(tplClicked) + ' / ' + tplFilled);
const tplNote = await evalJs('(document.querySelector("[data-shot=tpl-note]") || { textContent: "" }).textContent');
check('提示一次说清装了什么、换了谁', tplNote.indexOf('已装好') >= 0 && tplNote.indexOf('药房主管') >= 0, tplNote.slice(0, 80));
// 契约卡在质询台：装了模板之后切过去数一条，再回来接着点模板。
const tplContracts = await contractCount();
const tplCustom = await evalJs('document.querySelectorAll("[data-shot^=role-custom-]").length');
check('模板自带的面试官进了阵容并渲染出契约', tplContracts === 3 && tplCustom === tplCustomBefore + 1, String(tplContracts) + ' 条契约 / ' + String(tplCustom) + ' 位自建（此前 ' + String(tplCustomBefore) + ' 位）');
await evalJs('(function () { var b = document.querySelector("[data-shot=tpl-med-pharmacy-lead]"); if (b !== null) b.click(); return "ok"; })()');
const tplReused = await waitFor(async () => { const t = await evalJs('(document.querySelector("[data-shot=tpl-note]") || { textContent: "" }).textContent'); return t.indexOf('复用了') >= 0 ? t : ''; }, '复用提示', 15000);
check('同一套模板点两次不会多出一位面试官，并明说复用', tplReused.length > 0, tplReused.slice(-40));
const tplCustomAfter = await evalJs('document.querySelectorAll("[data-shot^=role-custom-]").length');
check('阵容里的自建面试官还是那几位，没多出来', String(tplCustomAfter) === String(tplCustom), String(tplCustomAfter) + ' 位');

// 模板这条路走完，把料收回去：后面还要看历史与删除，别带着一版填好的简历。
await clickText('清空');
await sleep(400);
const tplCleared = await evalJs('(function () { var ta = document.querySelectorAll("textarea"); return ta[0] ? ta[0].value.length : -1; })()');
check('清空能把模板装进来的料一起收回', tplCleared === 0, String(tplCleared) + ' 字');

// P8：目标岗位从单个输入框变成 1–8 份的列表。「多贴一份」这条路必须自己走得通，
// 否则「同一份简历投不同岗位」只是一句宣传语。
const jdRowsEmpty = await evalJs('document.querySelectorAll("[data-shot^=jd-row-]").length');
check('清空之后目标岗位回到一份空行', jdRowsEmpty === 1, String(jdRowsEmpty) + ' 行');
const jdAddClicked = await evalJs('(() => { const b = document.querySelector("[data-shot=jd-add]"); if (b === null) return "no-button"; if (b.disabled) return "disabled"; b.click(); return "ok"; })()');
const jdRowsTwo = await waitFor(async () => { const n = await evalJs('document.querySelectorAll("[data-shot^=jd-row-]").length'); return n === 2 ? '2' : ''; }, '第二份 JD 行', 8000);
check('「+ 再加一份」能加出第二份 JD', jdAddClicked === 'ok' && jdRowsTwo === '2', String(jdAddClicked) + ' / ' + jdRowsTwo + ' 行');
// 两个输入框都要填：空行不算一份 JD（filledJds），只填一份的话右栏还是单栏视图。
await setShot('jd-text-1', '负责后端服务的设计与开发；三年以上 Node.js 经验；熟悉 PostgreSQL 与 Redis，能独立排查线上问题。');
// 先把简历填够字数：只检验「JD 太短挡住开始」，不检验「简历太短挡住开始」（后者在别处已经点过）。
await setTextarea(0, '示例简历：负责订单系统的重构，首屏加载从 2.4 秒降到 0.8 秒，参与的三个项目都按期上线。');
await setShot('jd-text-2', '太短了');
const jdProblem = await waitFor(async () => { const t = await evalJs('(document.querySelector("[data-shot=jd-problem]") || { textContent: "" }).textContent'); return t.length > 0 ? t : ''; }, 'JD 太短的提示', 8000);
const runBlocked = await evalJs('document.querySelector("[data-shot=run]").disabled');
check('一份 JD 太短就点名是哪一份，并把开始按钮压灰', jdProblem.indexOf('第 2 份') >= 0 && jdProblem.indexOf('40') >= 0 && runBlocked === true, jdProblem);
await setShot('jd-text-2', '负责处方审核与用药交代；五年以上医院药房工作经验；熟悉药事管理法规与抗菌药物分级管理制度。');
const jdRecovered = await waitFor(async () => { const t = await evalJs('(document.querySelector("[data-shot=jd-problem]") || { textContent: "" }).textContent'); const d = await evalJs('document.querySelector("[data-shot=run]").disabled'); return t.length === 0 && d === false ? 'ok' : ''; }, '补够字数后重新可跑', 8000);
check('补够字数之后提示自己消失、按钮自己变回来', jdRecovered === 'ok', String(jdRecovered));
// 右栏的岗位切换按钮属于质询台（JdPane 在那一页），切过去看一眼再回来继续改投料台。
await gotoPage('interview');
const jdPickChips = await evalJs('document.querySelectorAll("[data-shot^=jd-pick-]").length');
check('两份 JD 在右栏给出切换按钮', jdPickChips === 2, String(jdPickChips) + ' 个');
await gotoPage('intake');
const jdRemoved = await evalJs('(() => { const b = document.querySelector("[data-shot=jd-remove-2]"); if (b === null) return "no-button"; b.click(); return "ok"; })()');
await sleep(300);
const jdRowsBack = await evalJs('document.querySelectorAll("[data-shot^=jd-row-]").length');
check('删掉第二份之后回到一份', jdRemoved === 'ok' && jdRowsBack === 1, String(jdRowsBack) + ' 行');
// 岗位要求也能从文件导入：一次选两份，标题取文件名。
// 放在这里是因为上一段刚把第二份删掉，投料台上正好只剩一份 JD，新加进来的两份编号就是 2 与 3。
const JD_ONE = '负责医学影像设备的上位机软件设计与开发；三年以上 C++ 经验；熟悉 DICOM 标准与设备通信协议，能独立排查现场问题。';
const JD_TWO = '负责连锁药房的处方审核流程与用药交代规范；五年以上医院药房工作经验；熟悉药事管理法规与抗菌药物分级管理制度。';
const jdImportScript = [
  '(function () {',
  '  var input = document.querySelector("[data-shot=jd-import-file]");',
  '  if (input === null) return "no-input";',
  '  var dt = new DataTransfer();',
  '  dt.items.add(new File([' + JSON.stringify(JD_ONE) + '], "医学影像-C++上位机.txt", { type: "text/plain" }));',
  '  dt.items.add(new File([' + JSON.stringify(JD_TWO) + '], "药房主管.md", { type: "text/markdown" }));',
  '  input.files = dt.files;',
  '  input.dispatchEvent(new Event("change", { bubbles: true }));',
  '  return "ok";',
  '})()',
].join('\n');
const jdImportState = await evalJs(jdImportScript);
const jdRowsImported = await waitFor(async () => {
  const n = await evalJs('document.querySelectorAll("[data-shot^=jd-row-]").length');
  return n === 3 ? '3' : '';
}, '导入两份 JD 之后的行数', 10000);
const jdTitleTwo = await evalJs('(document.querySelector("[data-shot=jd-title-2]") || { value: "" }).value');
const jdTextTwo = await evalJs('(document.querySelector("[data-shot=jd-text-2]") || { value: "" }).value');
const jdTextThree = await evalJs('(document.querySelector("[data-shot=jd-text-3]") || { value: "" }).value');
const jdKeepOne = await evalJs('(document.querySelector("[data-shot=jd-text-1]") || { value: "" }).value');
const jdImportNoteText = await evalJs('(document.querySelector("[data-shot=jd-import-note]") || { textContent: "" }).textContent');
check('从文件导入岗位要求：两份文件变成两行，按选中顺序排', jdImportState === 'ok' && jdRowsImported === '3' && jdTextTwo === JD_ONE && jdTextThree === JD_TWO, String(jdImportState) + ' / ' + String(jdRowsImported) + ' 行');
check('标题默认取文件名，已有的那一份一个字没动', jdTitleTwo === '医学影像-C++上位机' && jdKeepOne.indexOf('Node.js') >= 0, jdTitleTwo + ' / 原有 ' + String(jdKeepOne.length) + ' 字');
check('导入结果说清进来了几份、标题从哪来', jdImportNoteText.indexOf('已导入 2 份') >= 0 && jdImportNoteText.indexOf('文件名') >= 0, jdImportNoteText.slice(0, 60));
await clickShot('jd-remove-3');
await sleep(300);
await clickShot('jd-remove-2');
await sleep(300);
const jdRowsAfterCleanup = await evalJs('document.querySelectorAll("[data-shot^=jd-row-]").length');
check('把导入的两份删掉之后回到一份，原来的那份还在', jdRowsAfterCleanup === 1, String(jdRowsAfterCleanup) + ' 行');
// 收尾：把这一轮填进去的简历一起清掉，后面的历史与删除不该带着一版半成品。
await clickText('清空');
await sleep(400);


await gotoPage('history');
await sleep(300);
const historyText = await evalJs('(document.querySelector("[data-shot=history]") || { innerText: "" }).innerText');
// 离线兜底上了之后，自建简历那一场也会跑完（被标注成合成），历史里不再有「失败」那一行：
// 所以这里只要求那几场都在、状态是终态，不再要求必须有一场失败。
check('历史会话把刚才跑过的几场都列出来', historyText.indexOf('高级后端工程师（Node.js） · 演示简历') >= 0 && historyText.indexOf('已完成') >= 0, historyText.slice(-80));
// C2 历史仪表盘：界面上的数字必须等于接口值。统计块自己算一套数字，
// 迟早会和报告里的「站得住 N 条」对不上——这里点测的就是这条纪律。
const apiOverview = await (await fetch('http://127.0.0.1:' + PORT + '/api/sessions/overview')).json();
const overviewHeadline = await textOf('overview-headline');
check('历史栏顶上有跨场次统计，结论与接口一字不差', overviewHeadline.length > 0 && overviewHeadline === apiOverview.headline, overviewHeadline.slice(0, 80));
const listedSessions = (await sessions()).length;
check('统计块算的场次数与历史列表一致，不是各数一套', apiOverview.sessions === listedSessions, '接口 ' + String(apiOverview.sessions) + ' 场 / 列表 ' + String(listedSessions) + ' 行');
const barCount = await evalJs('document.querySelectorAll("[data-shot=overview-trend] > div").length');
const wantBars = apiOverview.trend.length > 5 ? 5 : apiOverview.trend.length;
check('趋势柱子的根数等于接口给的场次数（最多五根）', barCount === wantBars, String(barCount) + ' 根 / 接口 ' + String(apiOverview.trend.length) + ' 场');
const resumeNoteText = await textOf('overview-resume');
check('同一份简历跑过几场时点名这件事，只跑一场时不硬凑', apiOverview.sameResumeRuns > 1 ? resumeNoteText.indexOf('最多跑过') >= 0 : resumeNoteText.length === 0, String(resumeNoteText).slice(0, 60));
// 按岗位分组与按简历分组是两件事：一份简历配一份 JD 是常规用法，
// 而「同一个岗位跑过几场」才是版本对比的入口——所以这一行也必须由接口说了算。
const jdNoteText = await textOf('overview-jd');
check('同一个岗位跑过几场时点名这个岗位', apiOverview.sameJdRuns > 1 ? jdNoteText.indexOf('最多跑过') >= 0 : jdNoteText.length === 0, String(jdNoteText).slice(0, 60));

const clicked = await evalJs('(() => { const btns = Array.from(document.querySelectorAll(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "history" + String.fromCharCode(34) + String.fromCharCode(93) + " button")); const b = btns.find((x) => (x.textContent || "").indexOf("演示简历") >= 0); if (!b) return "没找到"; b.click(); return "ok"; })()');
check('点历史里的那一条能载回来', clicked === 'ok', String(clicked));
const loaded = await waitText('置信度', 15000);
const loadedCards = await countCards();
const resumeLen = await evalJs('(() => { const p = document.querySelector(String.fromCharCode(91) + "data-shot=" + String.fromCharCode(34) + "resume" + String.fromCharCode(34) + String.fromCharCode(93) + ""); return p === null ? -1 : p.innerText.length; })()');
check('载回来后棋盘与简历原文都回来了', loadedCards === 5 && resumeLen > 100, '卡片 ' + String(loadedCards) + ' / 原文 ' + String(resumeLen) + ' 字');
await shot('04-history-loaded.png');

// ── 窄屏（1280×800 / 1024×768）────────────────────────────────────────────
// 桌面端 1600×1000 是此前唯一被点过的视口，而质询台三栏的断点刚从 xl 降到 lg：
// 1024–1280 这一段（笔记本、小屏演示）这次必须真点一遍，否则「三栏塌成一条」
// 既不会被冒烟抓住，也不会被宽屏点测抓住。
async function narrowProbe(w, h, stacked) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  return evalJs(
    '(function(){' +
    ' var stacked=' + (stacked === true ? 'true' : 'false') + ';' +
    ' var grid=document.querySelector(String.fromCharCode(91)+"data-shot="+String.fromCharCode(34)+"interview-columns"+String.fromCharCode(34)+String.fromCharCode(93));' +
    ' if(grid===null) return {ok:false,why:"找不到三栏网格"};' +
    ' var cols=getComputedStyle(grid).gridTemplateColumns.split(" ").filter(function(x){return x.length>0;});' +
    ' var rail=document.querySelector(String.fromCharCode(91)+"data-shot="+String.fromCharCode(34)+"col-rail"+String.fromCharCode(34)+String.fromCharCode(93));' +
    ' var boards=document.querySelector(String.fromCharCode(91)+"data-shot="+String.fromCharCode(34)+"col-boards"+String.fromCharCode(34)+String.fromCharCode(93));' +
    ' var material=document.querySelector(String.fromCharCode(91)+"data-shot="+String.fromCharCode(34)+"col-material"+String.fromCharCode(34)+String.fromCharCode(93));' +
    ' if(rail===null||boards===null||material===null) return {ok:false,why:"三栏里有一栏不在"};' +
    ' var r=rail.getBoundingClientRect(); var b=boards.getBoundingClientRect(); var m=material.getBoundingClientRect();' +
    ' var sideBySide=r.right<=b.left+1&&b.right<=m.left+1;' +
    // 关键按钮还得点得动：在屏幕上做一次命中测试，被别的层盖住就不算可点。
    // 先挑一颗露得出来的按钮（可见区非空），再在可见区里取点——直接拿 getBoundingClientRect 的位置测，
    // 会打在裁剪它的那个盒子上，看着像「按钮点不动」，其实只是没露出来。
    // lg 以下上下堆叠、整页本来就该滚：把按钮滚到屏幕中间再量，测的是「滚一滚点得到」。
    // lg 及以上三栏各自撑满一屏、面板内部 overflow:hidden，滚动救不回被裁掉的按钮，
    // 所以那两档不许滚——一滚就把按钮推到表头底下，反而测出假红。
    // 「可见区」= 自己的框 ∩ 视口 ∩ 所有会裁剪的祖先（overflow 不是 visible 的）。按钮被自己的面板
    // 裁掉时，getBoundingClientRect 照样给一个位置，命中测试却打到别人身上——那正是要抓的毛病，
    // 所以先算可见区：可见区为空就是「这颗按钮在窄屏上根本露不出来」。
    ' function visBox(el){ var rr=el.getBoundingClientRect();' +
    '   var box={l:Math.max(rr.left,0),t:Math.max(rr.top,0),r:Math.min(rr.right,window.innerWidth),b:Math.min(rr.bottom,window.innerHeight)};' +
    '   var p=el.parentElement;' +
    '   while(p!==null){ var cs=getComputedStyle(p);' +
    '     if(cs.overflowX!=="visible"||cs.overflowY!=="visible"){ var pr=p.getBoundingClientRect();' +
    '       box.l=Math.max(box.l,pr.left); box.t=Math.max(box.t,pr.top); box.r=Math.min(box.r,pr.right); box.b=Math.min(box.b,pr.bottom); }' +
    '     p=p.parentElement; }' +
    '   return box; }' +
    ' var pool=material.querySelectorAll("button"); var btn=null; var btnWhy=""; var vis=null;' +
    ' for(var i=0;i<pool.length;i+=1){' +
    '   if(stacked){ pool[i].scrollIntoView({block:"center"}); }' +
    '   var vb=visBox(pool[i]);' +
    '   if(vb.r-vb.l>6&&vb.b-vb.t>6){ btn=pool[i]; vis=vb; break; } }' +
    ' var clickable=false; var btnText="";' +
    ' if(btn===null){ btnWhy="右栏里没有一颗按钮露得出来（可见区都被裁没了）"; } else {' +
    '   var br=btn.getBoundingClientRect(); btnText=(btn.textContent||"").trim().slice(0,12);' +
    // 在可见区里取五个采样点：只要有一点落在自己身上就算点得到——边上被压住一角不算「点不动」。
    '   var cx=(vis.l+vis.r)/2; var cy=(vis.t+vis.b)/2;' +
    '   var pts=[[cx,cy],[cx,vis.t+2],[cx,vis.b-2],[vis.l+2,cy],[vis.r-2,cy]];' +
    '   var hits=[];' +
    '   for(var j=0;j<pts.length;j+=1){ var h=document.elementFromPoint(Math.round(pts[j][0]),Math.round(pts[j][1]));' +
    '     if(h!==null&&(btn===h||btn.contains(h))){ clickable=true; }' +
    '     hits.push(h===null?"null":h.tagName+"."+String(h.className).slice(0,16)); }' +
    '   if(!clickable){ var h0=document.elementFromPoint(Math.round(cx),Math.round(cy));' +
    '     var h0r=h0===null?null:h0.getBoundingClientRect();' +
    '     btnWhy="框 "+Math.round(br.left)+","+Math.round(br.top)+" "+Math.round(br.width)+"x"+Math.round(br.height)+" / 可见 "+Math.round(vis.l)+","+Math.round(vis.t)+"-"+Math.round(vis.r)+","+Math.round(vis.b)+" / 命中 "+hits.join(",")+" / 命中框 "+(h0r===null?"null":Math.round(h0r.left)+","+Math.round(h0r.top)+" "+Math.round(h0r.width)+"x"+Math.round(h0r.height)); } }' +
    ' return {ok:true,cols:cols.length,sideBySide:sideBySide,clickable:clickable,btnText:btnText,btnWhy:btnWhy,' +
    '   scrollWidth:document.documentElement.scrollWidth,innerWidth:window.innerWidth,' +
    '   railWidth:Math.round(r.width),materialWidth:Math.round(m.width)};' +
    '})()'
  );
}
// 900×700 落在 lg 以下：并排本来就不成立，这里要的是「可用降级」——退回上下堆叠、
// 不横向溢出、按钮照样点得到。三段视口分开断言，才分得清「窄屏能用」和「窄屏勉强没炸」。
for (const [probeW, probeH, expectCols] of [[1280, 800, 3], [1024, 768, 3], [900, 700, 1]]) {
  const probe = await narrowProbe(probeW, probeH, expectCols !== 3);
  // 点不到就把现场拍下来：红了的断言必须能自己说明白是哪儿被盖住了
  if (probe.ok === true && probe.clickable !== true) await shot('narrow-' + String(probeW) + '-material.png');
  const where = String(probeW) + '×' + String(probeH);
  const sizeText = probe.ok === true ? String(probe.cols) + ' 栏 / 左 ' + String(probe.railWidth) + 'px / 右 ' + String(probe.materialWidth) + 'px' : String(probe.why);
  check(
    where + (expectCols === 3 ? ' 质询台仍是三栏并排，没有塌成一条' : ' lg 以下退回上下堆叠，没有硬挤成一条'),
    probe.ok === true && probe.cols === expectCols && (expectCols !== 3 || probe.sideBySide === true),
    sizeText,
  );
  check(where + ' 没有横向溢出（整页不会再被左右拖着走）', probe.ok === true && probe.scrollWidth <= probe.innerWidth + 1, probe.ok === true ? '文档 ' + String(probe.scrollWidth) + 'px / 视口 ' + String(probe.innerWidth) + 'px' : String(probe.why));
  check(where + ' 右栏的按钮还在原处、点得到（没被别的东西盖住）', probe.ok === true && probe.clickable === true, probe.ok === true ? '按钮「' + String(probe.btnText) + '」' + String(probe.btnWhy) : String(probe.why));
}
// 断言完把视口还原：删除那一轮仍按桌面口径点
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(400);

// 删除按钮在历史页（每页各管一件事），先切回去再点 ×。
await gotoPage('history');
await sleep(300);
const before = (await sessions()).length;
await evalJs('(() => { const bs = Array.from(document.querySelectorAll("button[title=" + String.fromCharCode(34) + "删除这一场" + String.fromCharCode(34) + "]")); bs[0].click(); return bs.length; })()');
const afterOne = await waitSessionsBelow(before - 1, 10000);
check('点 × 能删掉一场', afterOne.length === before - 1, String(before) + ' → ' + String(afterOne.length));
const delCount = () => evalJs('document.querySelectorAll("button[title=" + String.fromCharCode(34) + "删除这一场" + String.fromCharCode(34) + "]").length');
// 一行一行删到空。连点两下删除曾经会留下一条幽灵会话（两次刷新的响应乱序回来，
// 先发的那份把已删的行又写回列表），所以 App 里给刷新加了序号闸门，这里断言的就成了真话。
for (let i = 0; i < 6; i += 1) {
  // 界面是乐观删除：点下去先把那一行摘掉、请求还在路上，所以 DOM 少了一行
  // 不等于服务端已经删掉。上一轮就栽在这里——最后一次点击的请求还没落地，
  // 循环已经按 DOM 退出了，紧接着的终局断言读到了那个还没删掉的会话。
  const serverBefore = (await sessions()).length;
  const beforeRows = await delCount();
  if (serverBefore === 0 || beforeRows === 0) break;
  await evalJs('(() => { const bs = Array.from(document.querySelectorAll("button[title=" + String.fromCharCode(34) + "删除这一场" + String.fromCharCode(34) + "]")); if (bs.length > 0) bs[0].click(); return bs.length; })()');
  await waitFor(async () => { const n = await delCount(); return n < beforeRows ? 'ok' : ''; }, '列表少一行', 12000);
  await waitSessionsBelow(serverBefore - 1, 12000);
}
const finalList = await waitSessionsBelow(0, 12000);
check('可以把历史清空', finalList.length === 0, String(finalList.length) + ' 场');

// ── 本轮升级：160 岗位剧本库 Inspector、JD 黑话排雷与顶栏导出 Popover ───────────
await evalJs('window.location.hash = "#/tool/playbooks"');
const catalogBarReady = await waitFor(async () => {
  const ok = await evalJs('document.querySelector("[data-shot=catalog-industry-bar]") !== null');
  return ok === true ? 'ok' : '';
}, '剧本库行业筛选栏渲染', 15000);
const catalogRoleCount = await waitFor(async () => {
  const n = await evalJs('document.querySelectorAll("[data-role-card]").length');
  return n === 160 ? String(n) : '';
}, '160 个岗位卡片加载完成', 15000);
check('访问 #/tool/playbooks 正常渲染行业筛选栏并加载 160 个岗位索引', catalogBarReady === 'ok' && catalogRoleCount === '160', catalogRoleCount + ' 个岗位');

await evalJs('(() => { const card = document.querySelector("[data-role-card]"); if (card === null) return "no-card"; card.click(); return "ok"; })()');
const inspectorText = await waitFor(async () => {
  const t = await evalJs('(document.querySelector("[data-shot=catalog-inspector]") || { innerText: "" }).innerText');
  return t.indexOf('条分层话术') >= 0 && (t.indexOf('基础必问') >= 0 || t.indexOf('深挖追问') >= 0 || t.indexOf('压力质询') >= 0) ? t : '';
}, '右侧非模态岗位检查器加载分层话术', 15000);
check('点击岗位卡片弹出右侧非模态 Inspector 抽屉并展示分层话术', inspectorText.length > 0, inspectorText.slice(0, 60).replace(/\s+/g, ' '));

await evalJs('window.location.hash = "#/tool/jd-radar"');
const jdRiskInfo = await waitFor(async () => {
  const panel = await evalJs('(() => { const el = document.querySelector("[data-shot=jd-risk-panel]"); if (el === null) return null; return { text: el.innerText, articles: el.querySelectorAll("article").length }; })()');
  return panel !== null && panel.articles > 0 && panel.text.indexOf('JD 黑话排雷') >= 0 ? JSON.stringify(panel) : '';
}, 'JD 黑话排雷面板与三元组检测结果', 15000);
const jdRiskParsed = JSON.parse(jdRiskInfo);
check('访问 #/tool/jd-radar 正常渲染 JD 黑话排雷面板并检出黑话三元组', jdRiskParsed.articles >= 1 && jdRiskParsed.text.indexOf('命中') >= 0, '检出 ' + String(jdRiskParsed.articles) + ' 条三元组');

// 顶栏导出 Popover：点击展开、按 Esc 关闭
await evalJs('(() => { const btn = document.querySelector("[data-shot=topbar-export-trigger]"); if (btn === null) return "no-trigger"; btn.click(); return "ok"; })()');
const popoverOpened = await waitFor(async () => {
  const ok = await evalJs('(() => { const p = document.querySelector("[data-shot=topbar-export-popover]"); const t = document.querySelector("[data-shot=topbar-export-trigger]"); return p !== null && getComputedStyle(p).display !== "none" && t !== null && t.getAttribute("aria-expanded") === "true"; })()');
  return ok === true ? 'open' : '';
}, '顶栏导出 Popover 展开', 8000);
check('顶栏导出 Popover 可正常展开', popoverOpened === 'open', popoverOpened);

await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
const popoverClosed = await waitFor(async () => {
  const ok = await evalJs('(() => { const p = document.querySelector("[data-shot=topbar-export-popover]"); const t = document.querySelector("[data-shot=topbar-export-trigger]"); return p !== null && getComputedStyle(p).display === "none" && t !== null && t.getAttribute("aria-expanded") === "false"; })()');
  return ok === true ? 'closed' : '';
}, '顶栏导出 Popover 按 Esc 关闭', 8000);
check('顶栏导出 Popover 可通过 Esc 正常关闭', popoverClosed === 'closed', popoverClosed);

// ── 二期升级：目标公司看板与 DAG、薄弱项复盘、离线评测基准面板 ───────────────────
await evalJs('window.location.hash = "#/tool/company-board"');
const companyBoardReady = await waitFor(async () => {
  const ok = await evalJs('document.querySelector("[data-shot=company-board-page]") !== null');
  return ok === true ? 'ok' : '';
}, '目标公司看板页面渲染', 15000);
await evalJs('(() => { const bs = Array.from(document.querySelectorAll("[data-shot=company-board-page] button")); const demo = bs.find((b) => (b.textContent || "").indexOf("一键填入示例公司") >= 0); if (!demo) return "no-demo-btn"; demo.click(); return "ok"; })()');
const companyDemoInfo = await waitFor(async () => {
  const res = await evalJs('(() => { const el = document.querySelector("[data-shot=company-board-page]"); if (!el) return null; const t = el.innerText || ""; return { articles: el.querySelectorAll("article").length, hasDag: t.indexOf("分支总数") >= 0 && t.indexOf("落后") >= 0 }; })()');
  return res !== null && res.articles >= 3 && res.hasDag === true ? JSON.stringify(res) : '';
}, '示例公司导入后展示岗位卡片与 DAG 状态', 15000);
const companyDemoParsed = JSON.parse(companyDemoInfo);
check(
  '访问 #/tool/company-board 正常渲染，示例导入后展示公司岗位卡片与 DAG 状态',
  companyBoardReady === 'ok' && companyDemoParsed.articles >= 3 && companyDemoParsed.hasDag === true,
  String(companyDemoParsed.articles) + ' 个岗位卡片 / DAG 落后追踪已展示',
);

await evalJs('window.location.hash = "#/tool/weakness-book"');
const weaknessReady = await waitFor(async () => {
  const ok = await evalJs('(() => { const el = document.querySelector("[data-shot=weakness-book-page]"); return el !== null && (el.innerText || "").trim().length > 0; })()');
  return ok === true ? 'ok' : '';
}, '薄弱项复盘页面渲染', 15000);
check('访问 #/tool/weakness-book 正常渲染薄弱项复盘工作台', weaknessReady === 'ok', weaknessReady);

await evalJs('window.location.hash = "#/tool/gate-lab"');
await waitFor(async () => {
  const ok = await evalJs('Array.from(document.querySelectorAll("button[role=radio]")).some((b) => (b.textContent || "").indexOf("离线评测基准") >= 0)');
  return ok === true ? 'ok' : '';
}, '闸门攻防实验室离线评测切换按钮渲染', 15000);
await evalJs('(() => { const bs = Array.from(document.querySelectorAll("button[role=radio]")); const tab = bs.find((b) => (b.textContent || "").indexOf("离线评测基准") >= 0); if (!tab) return "no-tab"; tab.click(); return "ok"; })()');
const evalPanelInfo = await waitFor(async () => {
  const res = await evalJs('(() => { const el = document.querySelector("[data-shot=eval-benchmark-panel]"); if (!el) return null; const t = el.innerText || ""; return { ready: t.indexOf("黄金样例") >= 0 && t.indexOf("质量闸门") >= 0, snippet: t.slice(0, 60).replace(/\\s+/g, " ") }; })()');
  return res !== null && res.ready === true ? JSON.stringify(res) : '';
}, '离线评测基准面板渲染评测数据', 20000);
const evalPanelParsed = JSON.parse(evalPanelInfo);
check('访问 #/tool/gate-lab 切换到离线评测基准后正常渲染评测数据', evalPanelParsed.ready === true, evalPanelParsed.snippet);

const problems = [];
for (const e of events) {
  if (e.method === 'Runtime.exceptionThrown') problems.push('异常：' + JSON.stringify(e.params.exceptionDetails.text));
  if (e.method === 'Runtime.consoleAPICalled' && (e.params.type === 'error' || e.params.type === 'warning')) problems.push(e.params.type + '：' + e.params.args.map((a) => a.value || a.description || a.type).join(' '));
  if (e.method === 'Log.entryAdded' && (e.params.entry.level === 'error' || e.params.entry.level === 'warning')) problems.push('日志 ' + e.params.entry.level + '：' + e.params.entry.text);
  if (e.method === 'Network.responseReceived' && e.params.response.status >= 400) problems.push('HTTP ' + String(e.params.response.status) + ' ' + String(requestMethods.get(e.params.requestId) || '?') + '：' + e.params.response.url);
}
check('整轮下来浏览器控制台没有报错或警告', problems.length === 0, problems.slice(0, 4).join(' | '));

} finally {
  await closeBrowser(CDP_PORT);
  cleanup();
  await warnIfPortBusy(CDP_PORT);
  await sleep(400);
  // 半路失败也要留下现场：results 里最后一条就是失败原因。
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify({ results, serverLog: serverLog.slice(-1500) }, null, 2));
}
const failed = results.filter((r) => !r.ok);
console.log('--- ' + String(results.length - failed.length) + '/' + String(results.length) + ' 项通过 ---');
process.exit(failed.length === 0 ? 0 : 1);
