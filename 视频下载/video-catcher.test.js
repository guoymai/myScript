/* video-catcher 世代机制单测（Node 环境，不依赖浏览器）
 * 运行：node 视频下载/video-catcher.test.js
 *
 * 覆盖 v2.2.4 的核心修复：切页后上一页的残留视频不会回流到新页面列表。
 */
const path = require('path');
const assert = require('assert');

const SCRIPT = path.join(__dirname, 'video-catcher.user.js');
const C = require(SCRIPT);

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '  → ' + e.message); fail++; }
}

/* ---- 造一个最小的浏览器环境，够脚本初始化用 ---- */
function makeEnv() {
  const listeners = {};
  const el = () => ({
    style: {}, dataset: {}, classList: { add(){}, remove(){}, toggle(){}, contains(){return false;} },
    appendChild(){}, removeChild(){}, setAttribute(){}, getAttribute(){return '';},
    addEventListener(){}, removeEventListener(){}, querySelector(){return null;},
    querySelectorAll(){return [];}, cloneNode(){return el();}, remove(){}, closest(){return null;},
    textContent: '', innerHTML: '', children: [], childNodes: []
  });
  const doc = {
    readyState: 'complete',
    body: el(),
    documentElement: el(),
    querySelector(){ return null; },
    querySelectorAll(){ return []; },
    createElement: el,
    addEventListener(n, f){ listeners[n] = f; },
    removeEventListener(){}
  };
  global.document = doc;
  global.window = {
    addEventListener(){}, removeEventListener(){}, location: { href: 'https://x.com/home', pathname: '/home', search: '' },
    innerHeight: 800, innerWidth: 1200, devicePixelRatio: 1, matchMedia(){ return { matches:false, addListener(){} }; }
  };
  global.location = global.window.location;
  global.navigator = { userAgent: 'node', clipboard: {} };
  global.getComputedStyle = () => ({ overflowY: 'auto', overflowX: 'auto', height: '100px', scrollHeight: '200px' });
  global.performance = { now: () => Date.now() };
  global.requestAnimationFrame = (f) => setTimeout(f, 0);
  global.MutationObserver = function(){ return { observe(){}, disconnect(){} }; };
  global.PerformanceObserver = function(){ return { observe(){} }; };
  global.localStorage = { getItem: () => null, setItem(){}, removeItem(){} };
  global.GM_getValue = () => null;
  global.GM_setValue = () => {};
  global.GM_registerMenuCommand = () => {};
  global.GM_openInTab = () => {};
  global.GM_xmlhttpRequest = () => {};
  return { doc, listeners };
}

const env = makeEnv();

console.log('=== video-catcher v' + C.VERSION + ' 世代机制单测 ===\n');

/* ---- 1. 基础状态 ---- */
t('State 初始世代为 0', () => {
  assert.strictEqual(C.State.gen, 0);
});

t('handleRouteChange 会让世代递增', () => {
  const before = C.State.gen;
  C.handleRouteChange('/next');
  assert.strictEqual(C.State.gen, before + 1);
});

t('handleRouteChange 会清空已扫描的分组', () => {
  C.State.groups = { 'tw:1': { key: 'tw:1', variants: [{}], gen: C.State.gen } };
  C.State.order = ['tw:1'];
  C.handleRouteChange('/clear-me');
  assert.strictEqual(Object.keys(C.State.groups).length, 0, '分组应被清空');
  assert.strictEqual(C.State.order.length, 0, '顺序表应被清空');
});

/* ---- 2. 世代标记：分组记录发现时的世代 ---- */
t('分组记录发现时的世代', () => {
  // 通过导出的 ingest 不可达，但 ensureGroup 行为可经由 State 观察：
  // 模拟 Net.add → handler → ingest 的链路
  const genBefore = C.State.gen;
  C.Net.add('https://video.twimg.com/ext_tw_video/999/pu/vid/avc1/720x720/999.mp4', 'test', genBefore);
  const item = C.Net.seen[genBefore + '|https://video.twimg.com/ext_tw_video/999/pu/vid/avc1/720x720/999.mp4'];
  assert.ok(item, 'Net.add 应记录该条目');
  assert.strictEqual(item.gen, genBefore, '条目应带上上报时的世代');
});

t('Net 去重按「URL+世代」：同一地址不同世代可重复采集', () => {
  const url = 'https://video.twimg.com/ext_tw_video/888/pu/vid/avc1/720x720/888.mp4';
  C.Net.add(url, 'test', 100);
  C.Net.add(url, 'test', 101);
  const k100 = '100|' + url, k101 = '101|' + url;
  assert.ok(C.Net.seen[k100], '世代 100 应有记录');
  assert.ok(C.Net.seen[k101], '世代 101 应有独立记录');
});

t('Net 同一世代内重复上报只处理一次', () => {
  const url = 'https://video.twimg.com/ext_tw_video/777/pu/vid/avc1/720x720/777.mp4';
  C.Net.add(url, 'test', 200);
  const key = '200|' + url;
  const first = C.Net.seen[key];
  C.Net.add(url, 'test', 200);
  assert.strictEqual(C.Net.seen[key], first, '同世代重复不应新增记录');
});

/* ---- 3. 渲染过滤：旧世代条目不进入列表 ---- */
t('groupCount 只统计当前世代的条目', () => {
  const cur = C.State.gen;
  C.State.groups = {
    'tw:cur': { key: 'tw:cur', variants: [{ url: 'a' }], gen: cur },
    'tw:old': { key: 'tw:old', variants: [{ url: 'b' }], gen: cur - 1 }
  };
  assert.strictEqual(C.groupCount(), 1, '旧世代条目不应计入');
  C.State.groups = Object.create(null);
});

/* ---- 4. initRouteWatch 轮询触发 ---- */
t('initRouteWatch 暴露为函数（供轮询调用）', () => {
  assert.strictEqual(typeof C.initRouteWatch, 'function');
});

/* ---- 5. 版本一致 ---- */
t('脚本版本与 @version 一致', () => {
  const fs = require('fs');
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const m = /\/\/ @version\s+([\d.]+)/.exec(src);
  assert.ok(m, '应能读到 @version');
  assert.strictEqual(m[1], C.VERSION, '@version 与 VERSION 变量应一致');
});

/* ---- 6. 安装页内嵌脚本与本体一致 ---- */
t('安装页内嵌脚本与 user.js 逐字符一致', () => {
  const fs = require('fs');
  const js = fs.readFileSync(SCRIPT, 'utf8');
  const html = fs.readFileSync(path.join(__dirname, 'video-catcher-install.html'), 'utf8');
  const m = /<script id="userscript" type="text\/plain">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '安装页应有内嵌脚本块');
  /* 规范原文：#userscript.textContent 去掉首个换行 === fs.readFileSync('xxx.user.js') */
  const textContent = m[1];
  assert.strictEqual(textContent.replace(/^\n/, ''), js, '内嵌脚本应与本体逐字符一致');
});

console.log('\n' + (fail === 0 ? `全部通过（${pass} 项）` : `${fail} 项失败 / 共 ${pass + fail} 项`));
process.exit(fail === 0 ? 0 : 1);
