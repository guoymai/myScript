/* github-chinese（GitHub 界面中文化）静态自检（Node 环境，不依赖浏览器）
 * 运行：node GitHub汉化/github-chinese.test.js
 *
 * 覆盖 docs/脚本交付规范.md 第 4 节里不依赖浏览器就能验的部分：
 * 语法可编译、元数据完整、内嵌脚本逐字符一致、安装页三件套与安装判定源码要点、本版新增功能标记。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const USER_JS = path.join(__dirname, 'github-chinese.user.js');
const INSTALL_HTML = path.join(__dirname, 'github-chinese-install.html');

const js = fs.readFileSync(USER_JS, 'utf8');
const html = fs.readFileSync(INSTALL_HTML, 'utf8');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log('  PASS ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '  → ' + e.message); fail++; }
}

function meta(key) {
  const m = new RegExp('^// @' + key + '\\s+(.+)$', 'm').exec(js);
  return m ? m[1].trim() : '';
}

console.log('=== github-chinese 静态自检 ===\n');

t('脚本可通过语法编译（new Function）', () => {
  new Function(js);
});

t('元数据完整：name / description / version / author / license', () => {
  assert.ok(meta('name').includes('GitHub'), '@name');
  assert.ok(meta('description').length > 20, '@description');
  assert.ok(/^\d+\.\d+\.\d+$/.test(meta('version')), '@version 形如 1.10.0');
  assert.ok(meta('author').includes('沙漠之子') && meta('author').includes('DuMate'), '@author 保留原作者与二改署名');
  assert.strictEqual(meta('license'), 'GPL-3.0', '@license 沿用上游 GPL-3.0');
  assert.ok(meta('match').includes('github.com'), '@match github.com');
  assert.strictEqual(meta('run-at'), 'document-start', '@run-at');
  assert.ok(meta('updateURL').includes('guoymai/myScript'), '@updateURL 指向本仓库');
});

t('词库已内联：没有 @require，脚本内含 I18N 词库', () => {
  assert.ok(!/^\/\/ @require\b/m.test(js), '不应再有 @require 外链');
  assert.ok(js.includes('var I18N = {};'), '应内联 locals.js（var I18N = {}）');
  assert.ok(js.includes('I18N["zh-CN"]'), '应内联简体中文词库');
});

t('自动检测功能标记存在', () => {
  assert.ok(js.includes('enable_autoDetect'), '自动检测开关');
  assert.ok(js.includes('initLanguageState'), '界面语言检测');
  assert.ok(js.includes('resolveInitialTranslationEnabled'), '初始状态判定');
  assert.ok(js.includes('ghc.translate.override'), '本标签页手动选择');
});

t('悬浮按钮功能标记存在（只切换译文 / 原文，可拖动）', () => {
  assert.ok(js.includes("FAB_ID = 'ghc-fab'"), 'FAB 元素 id');
  assert.ok(js.includes('还原原文') && js.includes('翻译中文'), '两个状态的文案');
  assert.ok(js.includes('ghc.fab.pos.v1'), '位置存储键');
  assert.ok(js.includes('pointerdown') && js.includes('pointermove') && js.includes('setPointerCapture'), '指针拖动');
  assert.ok(js.includes('fabLastDragEnd'), '拖动后吞掉 click');
});

t('齿轮菜单承接三项开关（正则功能 / 描述翻译 / 自动检测）', () => {
  assert.ok(js.includes("fabMenuRow('regexp', '正则功能')"), '正则功能 行');
  assert.ok(js.includes("fabMenuRow('transDesc', '描述翻译')"), '描述翻译 行');
  assert.ok(js.includes("fabMenuRow('autoDetect', '自动检测')"), '自动检测 行');
  assert.ok(js.includes('ghc-fab-gear'), '齿轮按钮紧跟主按钮');
  assert.ok(js.includes('function setFeature(key, enabled)'), '开关逻辑');
  assert.ok(js.includes('function positionFabMenu()'), '菜单自动定位不出视口');
});

t('检查更新功能标记存在（管理器菜单只留「检查更新」）', () => {
  assert.ok(js.includes("GM_registerMenuCommand('检查更新'"), '管理器菜单只注册检查更新');
  assert.ok(!js.includes('禁用 正则功能') && !js.includes('禁用 描述翻译') && !js.includes('禁用 自动检测'), '旧的三项管理器菜单已移除');
  assert.ok(!js.includes('function createMenuCommand'), '旧的 createMenuCommand 已移除');
  assert.ok(js.includes('UPDATE_INTERVAL = 24 * 3600 * 1000'), '24 小时静默检查');
  assert.ok(js.includes('function fetchRemoteVersion()'), '拉取远端版本');
  assert.ok(js.includes('function parseVersionHead('), '解析头部 @version');
  assert.ok(js.includes('function cmpVersion('), '版本比较');
  assert.ok(js.includes('ghc.upd.v1'), '检查结果存储键');
  assert.ok(js.includes("'@connect      raw.githubusercontent.com'") || js.includes('@connect      raw.githubusercontent.com'), '@connect raw');
  assert.ok(js.includes('https://cdn.jsdelivr.net/gh/guoymai/myScript@master/'), 'jsDelivr 镜像源');
  assert.ok(js.includes('GM_openInTab'), '发现新版交给管理器打开安装页');
  assert.ok(js.includes("const VERSION = '1.11.0'"), '脚本内版本常量');
});

t('还原原文记录机制存在', () => {
  assert.ok(js.includes('TRANS_RECORDS') && js.includes('recordTranslation'), '节点翻译记录');
  assert.ok(js.includes('restoreOriginalContent'), '还原入口');
  assert.ok(js.includes('@shadowText') && js.includes('data:'), '相对时间与 dataset 还原');
});

t('版本号三处一致（脚本 / 安装页标题 / 安装页页脚）', () => {
  const v = meta('version');
  assert.strictEqual(meta('name'), 'GitHub 界面中文化', '@name 不再带「· 悬浮开关」');
  assert.ok(html.includes('<title>GitHub 界面中文化 v' + v + '</title>'), 'title');
  assert.ok(html.includes('<span class="ver">v' + v + '</span>'), '版本徽章');
  assert.ok(html.includes('github-chinese.user.js</code> · v' + v), 'footer');
});

t('安装页内嵌脚本与 user.js 逐字符一致', () => {
  const m = /<script id="userscript" type="text\/plain">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '安装页应有内嵌脚本块');
  assert.strictEqual(m[1].replace(/^\n/, ''), js, '内嵌脚本应与本体逐字符一致');
});

t('安装页自包含：无外链脚本 / 样式 / 字体 / CDN', () => {
  // 内嵌的 userscript 里带有更新源 URL（cdn.jsdelivr.net / raw.githubusercontent.com），不是页面加载的资源；只查页面壳
  const shell = html.replace(/<script id="userscript"[\s\S]*?<\/script>/, '');
  assert.ok(!/<script[^>]+\bsrc=/i.test(shell), '不得有外链 <script src>');
  assert.ok(!/<link[^>]+rel=["']?stylesheet/i.test(shell), '不得有外链样式表');
  assert.ok(!/@import\b/.test(shell), '不得有 @import');
  assert.ok(!/fonts\.googleapis|cdn\.jsdelivr|unpkg\.com/i.test(shell), '不得引用外部 CDN / 字体');
});

t('安装页三件套按钮齐全且语义正确', () => {
  assert.ok(/id="btnInstall"[^>]*>[\s\S]*?<span class="lbl">安装脚本<\/span>/.test(html), '主按钮「安装脚本」');
  assert.ok(/id="btnCopy"[^>]*>[\s\S]*?<span class="lbl">复制脚本<\/span>/.test(html), '「复制脚本」');
  assert.ok(/id="btnDownload"[^>]*>[\s\S]*?<span class="lbl">下载 \.user\.js<\/span>/.test(html), '「下载 .user.js」');
  assert.ok(html.includes("var FILE = 'github-chinese.user.js';"), '下载 / 安装文件名固定');
  assert.ok(html.includes('id="manualText"'), '手动安装面板');
});

t('安装判定源码要点：file:// 直接请求、http 探测、不带 noopener、失败不弹面板', () => {
  assert.ok(html.includes("function isLocal() { return /^file:$/i.test(location.protocol); }"), 'file:// 判定');
  assert.ok(html.includes("window.open(target, '_blank')"), 'window.open 不带 noopener');
  assert.ok(!html.includes("'_blank', 'noopener'"), '不得带 noopener');
  assert.ok(html.includes("method: 'HEAD'"), 'http(s) 先 HEAD 探测');
  assert.ok(html.includes("if (isLocal()) {"), 'file:// 分支在 fetch 探测之前');
  assert.ok(!/openManual\([^)]*\)[\s\S]{0,80}tryInstall/.test(html), '安装路径不自动打开代码面板');
});

console.log('\n' + (fail === 0 ? `全部通过（${pass} 项）` : `${fail} 项失败 / 共 ${pass + fail} 项`));
process.exit(fail === 0 ? 0 : 1);