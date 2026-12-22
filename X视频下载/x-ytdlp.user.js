// ==UserScript==
// @name         X 视频下载 · yt-dlp 本地桥接
// @name:en      X Video Downloader · yt-dlp Local Bridge
// @namespace    dumate.x-ytdlp-bridge
// @version      1.5.0
// @description  在 X（x.com / twitter.com）视频播放器控制栏与右下角悬浮入口一键下载视频：自动识别页面视频并读取推文标题和缩略图，可选清晰度（默认最高原画质），经本机 yt-dlp 桥接服务下载并显示实时进度，完成后可直接在访达打开；优先访客解析，必要时才使用登录 Cookie 重试。
// @author       DuMate
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_cookie
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @connect      127.0.0.1
// @connect      localhost
// @updateURL    https://raw.githubusercontent.com/guoymai/myScript/master/X%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/x-ytdlp.user.js
// @downloadURL  https://raw.githubusercontent.com/guoymai/myScript/master/X%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/x-ytdlp.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // 两种安装方式：
  //  1) 从桥接服务状态页安装：服务端会把下面占位符替换成令牌与端口；
  //  2) 从仓库 / 安装页直接安装本脚本：首次请求时自动向本机桥接服务 /client-config 领取访问令牌。
  let BRIDGE_TOKEN = "__BRIDGE_TOKEN__";
  let BRIDGE_PORT = 8799;
  const BRIDGE_HOST = '127.0.0.1';
  let BASE = `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;

  // 是否已经拿到访问令牌（仍是占位符 / 为空时视为未领取）
  let TOKEN_OK = !!BRIDGE_TOKEN && BRIDGE_TOKEN.indexOf('__BRIDGE') !== 0;
  let bridgeConfigPromise = null;

  // 脚本版本号（显示在悬浮按钮和面板标题上；与头部 @version 保持一致）
  const SCRIPT_VERSION = '1.5.0';

  // ------------------------------------------------------------------ //
  // 与本地桥接服务通信
  // ------------------------------------------------------------------ //

  function loadBridgeConfig() {
    if (TOKEN_OK) return Promise.resolve();
    if (bridgeConfigPromise) return bridgeConfigPromise;
    bridgeConfigPromise = new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url: BASE + '/client-config',
        timeout: 8000,
        onload: (r) => {
          let data = null;
          try { data = JSON.parse(r.responseText); } catch (e) { /* ignore */ }
          if (r.status >= 200 && r.status < 300 && data && data.token) {
            BRIDGE_TOKEN = String(data.token);
            if (data.port) {
              BRIDGE_PORT = Number(data.port) || BRIDGE_PORT;
              BASE = `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;
            }
            TOKEN_OK = true;
            resolve();
          } else {
            bridgeConfigPromise = null;
            reject(new Error('桥接服务返回异常（HTTP ' + r.status + '）'));
          }
        },
        onerror: () => {
          bridgeConfigPromise = null;
          reject(new Error('无法连接本地桥接服务（' + BASE + '）'));
        },
        ontimeout: () => {
          bridgeConfigPromise = null;
          reject(new Error('本地桥接服务响应超时'));
        },
      });
    });
    return bridgeConfigPromise;
  }

  async function api(method, path, body) {
    if (!TOKEN_OK) {
      try {
        await loadBridgeConfig();
      } catch (e) {
        throw new Error('未检测到本地桥接服务：请先安装并启动 yt-dlp 桥接服务（默认 http://' + BRIDGE_HOST + ':' + BRIDGE_PORT + '/），然后刷新本页。');
      }
    }
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url: BASE + path,
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Token': BRIDGE_TOKEN,
        },
        data: body ? JSON.stringify(body) : undefined,
        timeout: 15000,
        onload: (r) => {
          let data = null;
          try { data = JSON.parse(r.responseText); } catch (e) { /* ignore */ }
          if (r.status >= 200 && r.status < 300 && data) resolve(data);
          else reject(new Error((data && data.error) || ('HTTP ' + r.status)));
        },
        onerror: () => reject(new Error('无法连接本地桥接服务（未启动？）')),
        ontimeout: () => reject(new Error('本地桥接服务响应超时')),
      });
    });
  }

  // ------------------------------------------------------------------ //
  // 读取当前 Chrome 里的 x.com 登录 Cookie（仅用于桥接服务在必要时重试）
  // ------------------------------------------------------------------ //

  function gmCookieList(details) {
    return new Promise((resolve) => {
      try {
        if (typeof GM_cookie === 'undefined' || !GM_cookie || typeof GM_cookie.list !== 'function') {
          resolve([]);
          return;
        }
        let done = false;
        const timer = setTimeout(() => { if (!done) { done = true; resolve([]); } }, 3000);
        GM_cookie.list(details, (cookies, err) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(!err && Array.isArray(cookies) ? cookies : []);
        });
      } catch (e) {
        resolve([]);
      }
    });
  }

  async function collectXCookies() {
    // 多查几种条件再取并集：当前页面可见的、x.com/ 下按域名查的、twitter.com 的
    // （Tampermonkey 的 GM_cookie.list 会把 details.url 和 domain 一起交给 chrome.cookies.getAll，
    //   单独用 domain 过滤时可能漏掉部分 Cookie，所以这里用 url 明确指定站点）
    const lists = await Promise.all([
      gmCookieList({}),
      gmCookieList({ url: location.href }),
      gmCookieList({ url: 'https://x.com/' }),
      gmCookieList({ url: 'https://x.com/', domain: 'x.com' }),
      gmCookieList({ url: 'https://x.com/', domain: '.x.com' }),
      gmCookieList({ url: 'https://twitter.com/' }),
      gmCookieList({ url: 'https://twitter.com/', domain: 'twitter.com' }),
      gmCookieList({ url: 'https://twitter.com/', domain: '.twitter.com' }),
      gmCookieList({ domain: 'x.com' }),
      gmCookieList({ domain: '.x.com' }),
      gmCookieList({ domain: 'twitter.com' }),
      gmCookieList({ domain: '.twitter.com' }),
    ]);
    const map = new Map();
    for (const list of lists) {
      for (const c of list) {
        if (!c || !c.name) continue;
        const dom = String(c.domain || '').toLowerCase();
        const bare = dom.replace(/^\./, '');
        if (bare !== 'x.com' && bare !== 'twitter.com') continue;
        const key = dom + '|' + (c.path || '/') + '|' + c.name;
        if (map.has(key)) continue;
        map.set(key, {
          name: String(c.name),
          value: c.value === undefined || c.value === null ? '' : String(c.value),
          domain: dom,
          path: c.path || '/',
          secure: c.secure !== false,
          httpOnly: !!c.httpOnly,
          hostOnly: c.hostOnly !== undefined ? !!c.hostOnly : !dom.startsWith('.'),
          expirationDate: c.expirationDate || c.expires || 0,
        });
      }
    }
    return Array.from(map.values());
  }

  // ------------------------------------------------------------------ //
  // 状态
  // ------------------------------------------------------------------ //

  let bridgeOnline = null;       // true / false / null(未知)
  let jobs = [];
  let panelOpen = false;
  let polling = false;

  // 视频列表 / 清晰度档位状态
  let detectedVideos = [];        // [{ url, id, poster }]
  let detectedSig = '';
  const formatsByUrl = new Map(); // url -> { status:'loading'|'ok'|'err', options:[], count, error, title }
  const formatsQueue = [];
  let formatsActive = 0;
  const FORMATS_CONCURRENCY = 2;
  const BLOCKED_KEY = 'x-ytdlp-blocked';
  const blockedUrls = new Set(loadBlockedUrls());
  const selectedHeights = new Map(); // url -> height 字符串（用户在下拉框选的档位）
  const cardNodes = new Map();       // url -> 卡片 DOM
  let cookieCache = { at: 0, cookies: [] };

  // ------------------------------------------------------------------ //
  // UI（Shadow DOM，避免被 X 的样式影响）
  // ------------------------------------------------------------------ //

  const host = document.createElement('div');
  host.id = 'x-ytdlp-host';
  host.style.cssText = 'position:fixed;z-index:2147483647;right:0;bottom:0;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .fab, .panel {
        position: fixed; right: 18px; bottom: 18px;
        font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .fab {
        display: flex; align-items: center; gap: 7px;
        color: #e7e9ea; background: #16181c; border: 1px solid #2f3336; border-radius: 999px;
        padding: 8px 14px; cursor: grab; user-select: none; touch-action: none;
        box-shadow: 0 6px 20px rgba(0,0,0,.45);
      }
      .fab:hover { border-color: #1d9bf0; }
      .fab.dragging { cursor: grabbing; opacity: .92; border-color: #1d9bf0; }
      .ver { font-size: 10px; line-height: 15px; color: #8b98a5; border: 1px solid #2f3336; border-radius: 999px; padding: 0 5px; font-weight: 400; flex: none; }
      .panel {
        width: 396px; max-height: 68vh; display: flex; flex-direction: column;
        background: #fff; color: #0f1419; border: 1px solid #e5e7eb; border-radius: 16px;
        box-shadow: 0 12px 40px rgba(0,0,0,.28); overflow: hidden;
      }
      .hidden { display: none !important; }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #71767b; flex: none; }
      .dot.on { background: #00ba7c; }
      .dot.off { background: #f4212e; }
      .count { background: #1d9bf0; color: #fff; border-radius: 999px; padding: 0 6px; font-size: 11px; line-height: 16px; min-width: 16px; text-align: center; }
      .count:empty { display: none; }
      .head { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid #eff3f4; font-weight: 700; color: #0f1419; }
      .head .left { display: flex; align-items: center; gap: 7px; font-size: 13px; }
      .head .ver { color: #536471; border-color: #e1e8ed; }
      .iconbtn { background: none; border: none; color: #536471; cursor: pointer; font-size: 12px; padding: 3px 8px; border-radius: 999px; }
      .iconbtn:hover { background: #f7f9f9; color: #0f1419; }
      .vlist { overflow-y: auto; padding: 0 14px; flex: 1; background: #fff; }
      .empty { color: #536471; padding: 22px 0; text-align: center; font-size: 12.5px; line-height: 1.7; }
      .vcard { display: flex; gap: 10px; padding: 12px 0; border-bottom: 1px solid #eff3f4; }
      .vcard:last-child { border-bottom: none; }
      .thumb {
        width: 70px; height: 52px; border-radius: 10px; flex: none; overflow: hidden;
        background: #eceef0 center/cover no-repeat; color: #8b98a5;
        display: flex; align-items: center; justify-content: center; position: relative;
      }
      .thumb.has-img { color: #fff; }
      .thumb.has-img::before { content: ''; position: absolute; inset: 0; background: rgba(0,0,0,.18); }
      .thumb .playic { position: relative; filter: drop-shadow(0 1px 2px rgba(0,0,0,.35)); }
      .vmain { flex: 1; min-width: 0; }
      .vtitle { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; color: #0f1419; line-height: 1.25; }
      .xbadge {
        width: 17px; height: 17px; border-radius: 50%; flex: none; background: #fff;
        border: 1px solid #e1e8ed; color: #1d9bf0; display: inline-flex; align-items: center; justify-content: center;
      }
      .vname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .vsub { color: #536471; font-size: 11.5px; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .vctl { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
      .qsel {
        flex: 1 1 auto; min-width: 0; width: 0; height: 30px; border: 1px solid #cfd9de; border-radius: 8px;
        background: #fff; color: #0f1419; font-size: 12px; padding: 0 4px; outline: none; cursor: pointer;
      }
      .qsel:disabled { color: #8b98a5; cursor: default; background: #f7f9f9; }
      .sbtn {
        flex: none; height: 30px; padding: 0 8px; border: 1px solid #cfd9de; border-radius: 8px;
        background: #fff; color: #0f1419; font-size: 12px; cursor: pointer; white-space: nowrap;
      }
      .sbtn:hover { background: #f7f9f9; }
      .dbtn {
        flex: none; height: 30px; padding: 0 12px; border: 1px solid #0f1419; border-radius: 8px;
        background: #0f1419; color: #fff; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap;
      }
      .dbtn:hover { background: #272c30; }
      .dbtn:disabled { opacity: .55; cursor: default; }
      .vjob { margin-top: 7px; }
      .vjtext { font-size: 11.5px; color: #536471; word-break: break-all; line-height: 1.4; }
      .vjtext.err { color: #f4212e; }
      .vbar { height: 4px; background: #eff3f4; border-radius: 99px; overflow: hidden; margin-top: 5px; }
      .vfill { height: 100%; background: #1d9bf0; width: 0; transition: width .3s; }
      .vfill.done { background: #00ba7c; }
      .vfill.err { background: #f4212e; }
      .vfill.cancel { background: #cfd9de; }
      .vlinks { margin-top: 4px; display: flex; gap: 10px; align-items: center; }
      .vlink { background: none; border: none; padding: 0; color: #1d9bf0; font-size: 11.5px; cursor: pointer; }
      .vlink:hover { text-decoration: underline; }
      .foot { display: flex; align-items: center; justify-content: space-between; padding: 9px 14px; border-top: 1px solid #eff3f4; color: #536471; font-size: 12px; }
      .link { background: none; border: none; color: #1d9bf0; cursor: pointer; font-size: 12px; padding: 0; }
      .link:hover { text-decoration: underline; }
      .toast-wrap { position: fixed; right: 18px; bottom: 74px; display: flex; flex-direction: column; gap: 8px; align-items: flex-end; pointer-events: none; }
      .toast { background: #0f1419; color: #fff; padding: 8px 14px; border-radius: 10px; font-size: 13px; box-shadow: 0 6px 20px rgba(0,0,0,.35); max-width: 320px; word-break: break-all; animation: tin .2s ease-out; }
      .toast.err { background: #f4212e; }
      @keyframes tin { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    </style>
    <div class="toast-wrap" id="toasts"></div>
    <div class="fab" id="fab" title="X 视频下载 v${SCRIPT_VERSION}（按住可拖动位置）">
      <span class="dot" id="dot"></span>
      <span>yt-dlp 下载</span>
      <span class="ver" id="ver">v${SCRIPT_VERSION}</span>
      <span class="count" id="count"></span>
    </div>
    <div class="panel hidden" id="panel">
      <div class="head">
        <div class="left"><span class="dot" id="dot2"></span><span>X 视频下载</span><span class="ver">v${SCRIPT_VERSION}</span></div>
        <button class="iconbtn" id="btnMin">收起</button>
      </div>
      <div class="vlist" id="jobs"><div class="empty">加载中…</div></div>
      <div class="foot">
        <span id="footinfo">连接中…</span>
        <button class="link" id="btnFolder">打开下载文件夹</button>
      </div>
    </div>
  `;

  const $ = (id) => shadow.getElementById(id);
  const fab = $('fab');
  const panel = $('panel');
  const dot = $('dot');
  const dot2 = $('dot2');
  const countEl = $('count');
  const jobsEl = $('jobs');
  const footinfo = $('footinfo');
  const toastsEl = $('toasts');

  function toast(msg, isErr) {
    const el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    toastsEl.appendChild(el);
    setTimeout(() => { el.remove(); }, isErr ? 5000 : 2600);
  }

  // ---- 悬浮按钮：拖动位置 + 记忆位置 ----
  const POS_KEY = 'x-ytdlp-fab-pos';

  function loadSavedPos() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue(POS_KEY, '') : localStorage.getItem(POS_KEY);
      if (!raw) return null;
      const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (p && isFinite(p.left) && isFinite(p.top)) return p;
    } catch (e) { /* ignore */ }
    return null;
  }
  function savePos() {
    try {
      const left = parseFloat(fab.style.left);
      const top = parseFloat(fab.style.top);
      if (!isFinite(left) || !isFinite(top)) return;
      const s = JSON.stringify({ left, top });
      if (typeof GM_setValue === 'function') GM_setValue(POS_KEY, s);
      else localStorage.setItem(POS_KEY, s);
    } catch (e) { /* ignore */ }
  }
  function clampFabPos(left, top) {
    const w = fab.offsetWidth || 130;
    const h = fab.offsetHeight || 36;
    const maxLeft = Math.max(4, window.innerWidth - w - 4);
    const maxTop = Math.max(4, window.innerHeight - h - 4);
    return { left: Math.min(Math.max(4, left), maxLeft), top: Math.min(Math.max(4, top), maxTop) };
  }
  function applyFabPos(left, top) {
    const p = clampFabPos(left, top);
    fab.style.left = p.left + 'px';
    fab.style.top = p.top + 'px';
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
  }
  function restoreFabPos() {
    const p = loadSavedPos();
    if (p) applyFabPos(p.left, p.top);
  }

  let dragState = null;
  let suppressFabClick = false;
  fab.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const r = fab.getBoundingClientRect();
    dragState = { startX: e.clientX, startY: e.clientY, left: r.left, top: r.top, moved: false, pointerId: e.pointerId };
    try { fab.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  fab.addEventListener('pointermove', (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) < 5) return;
    if (!dragState.moved) {
      dragState.moved = true;
      fab.classList.add('dragging');
    }
    applyFabPos(dragState.left + dx, dragState.top + dy);
    e.preventDefault();
  });
  function finishFabDrag(e) {
    if (!dragState || (e && e.pointerId !== undefined && e.pointerId !== dragState.pointerId)) return;
    const moved = dragState.moved;
    dragState = null;
    fab.classList.remove('dragging');
    try { if (e && fab.hasPointerCapture && fab.hasPointerCapture(e.pointerId)) fab.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (moved) {
      savePos();
      suppressFabClick = true;
      setTimeout(() => { suppressFabClick = false; }, 80);
    }
  }
  fab.addEventListener('pointerup', finishFabDrag);
  fab.addEventListener('pointercancel', finishFabDrag);

  // 面板跟随按钮的位置弹出（按钮在下半屏就弹在上方，反之弹在下方）
  function positionPanel() {
    const r = fab.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const panelW = Math.min(396, vw - 16);
    panel.style.width = panelW + 'px';
    const gap = 10;
    if (r.top + r.height / 2 > vh / 2) {
      panel.style.top = 'auto';
      panel.style.bottom = Math.max(8, vh - r.top + gap) + 'px';
    } else {
      panel.style.bottom = 'auto';
      panel.style.top = Math.max(8, r.bottom + gap) + 'px';
    }
    let right = vw - r.right;
    right = Math.max(8, Math.min(right, vw - panelW - 8));
    panel.style.right = right + 'px';
    panel.style.left = 'auto';
  }

  function openPanel() {
    if (panelOpen) return;
    panelOpen = true;
    positionPanel();
    panel.classList.remove('hidden');
    fab.classList.add('hidden');
    refreshDetectedVideos();
    renderJobs();
    pollNow();
    pumpFormats();
  }
  function closePanel() {
    panelOpen = false;
    panel.classList.add('hidden');
    fab.classList.remove('hidden');
  }

  fab.addEventListener('click', (e) => {
    if (suppressFabClick) { e.preventDefault(); e.stopPropagation(); return; }
    openPanel();
  });
  $('btnMin').addEventListener('click', () => {
    closePanel();
  });
  window.addEventListener('resize', () => {
    if (fab.style.left) {
      const r = fab.getBoundingClientRect();
      applyFabPos(r.left, r.top);
    }
    if (panelOpen) positionPanel();
  });
  $('btnFolder').addEventListener('click', () => {
    api('POST', '/open-folder', {}).catch((e) => toast(e.message, true));
  });

  function setOnline(online) {
    bridgeOnline = online;
    dot.classList.toggle('on', online);
    dot.classList.toggle('off', !online);
    dot2.classList.toggle('on', online);
    dot2.classList.toggle('off', !online);
    if (!online) {
      footinfo.textContent = '桥接服务未启动';
    }
  }

  // ------------------------------------------------------------------ //
  // 视频列表 / 清晰度 / 任务渲染（仿卡片列表 UI）
  // ------------------------------------------------------------------ //

  function fmtBytes(n) {
    if (n === null || n === undefined || isNaN(n)) return '';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0; let v = Number(n);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i ? 1 : 0) + ' ' + u[i];
  }
  function fmtTime(s) {
    if (s === null || s === undefined || isNaN(s)) return '';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
    const mm = String(m).padStart(2, '0'); const ss = String(sec).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function loadBlockedUrls() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue(BLOCKED_KEY, '[]') : localStorage.getItem(BLOCKED_KEY);
      const arr = JSON.parse(raw || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function saveBlockedUrls() {
    try {
      const raw = JSON.stringify(Array.from(blockedUrls));
      if (typeof GM_setValue === 'function') GM_setValue(BLOCKED_KEY, raw);
      else localStorage.setItem(BLOCKED_KEY, raw);
    } catch (e) { /* ignore */ }
  }
  function videoIdFromUrl(url) {
    const m = String(url || '').match(/\/status\/(\d+)/);
    return m ? m[1] : String(url || '');
  }

  function posterForHost(host) {
    if (!host) return '';
    const v = host.querySelector('video');
    if (v) {
      const p = v.poster || v.getAttribute('poster');
      if (p) return p;
    }
    const img = host.querySelector('img');
    if (img) {
      const src = img.currentSrc || img.src || img.getAttribute('src');
      if (src) return src;
    }
    return '';
  }

  function tweetTextFor(article) {
    if (!article) return '';
    const el = article.querySelector('[data-testid="tweetText"]');
    if (!el) return '';
    const t = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return t;
  }

  function collectDetectedVideos() {
    const out = [];
    const seen = new Set();
    document.querySelectorAll('article[data-testid="tweet"]').forEach((article) => {
      const hosts = article.querySelectorAll(VIDEO_HOST_SELECTOR);
      if (!hosts.length) return;
      const url = findTweetUrl(article);
      if (!url || seen.has(url)) return;
      let poster = '';
      for (const h of hosts) { poster = posterForHost(h); if (poster) break; }
      seen.add(url);
      out.push({ url, id: videoIdFromUrl(url), poster, title: tweetTextFor(article) });
    });
    // 弹窗 / 全屏浮层里的视频（可能不在 article 内）
    document.querySelectorAll(VIDEO_HOST_SELECTOR).forEach((host) => {
      if (host.closest('article[data-testid="tweet"]')) return;
      const url = findUrlForVideo(host);
      if (!url || seen.has(url)) return;
      const dialog = host.closest('[role="dialog"]');
      const art = dialog ? dialog.querySelector('article[data-testid="tweet"]') : null;
      seen.add(url);
      out.push({ url, id: videoIdFromUrl(url), poster: posterForHost(host), title: tweetTextFor(art) });
    });
    return out;
  }

  function refreshDetectedVideos() {
    const next = collectDetectedVideos();
    const sig = next.map((v) => v.url + '|' + v.poster + '|' + v.title).join(';');
    if (sig === detectedSig) return;
    detectedSig = sig;
    detectedVideos = next;
    if (panelOpen) renderJobs();
  }

  async function getCookiesCached() {
    const now = Date.now();
    if (cookieCache.cookies.length && now - cookieCache.at < 60000) return cookieCache.cookies;
    let c = [];
    try { c = await collectXCookies(); } catch (e) { c = []; }
    if (c.length) cookieCache = { at: now, cookies: c };
    return c;
  }

  function ensureFormats(url) {
    if (blockedUrls.has(url)) return;
    if (formatsByUrl.has(url)) return;
    formatsByUrl.set(url, { status: 'loading', options: [], count: 0, error: '', title: '' });
    formatsQueue.push(url);
    pumpFormats();
  }

  function pumpFormats() {
    if (!panelOpen) return;
    while (formatsActive < FORMATS_CONCURRENCY && formatsQueue.length) {
      const url = formatsQueue.shift();
      formatsActive++;
      fetchFormatsFor(url).finally(() => {
        formatsActive--;
        pumpFormats();
      });
    }
  }

  async function fetchFormatsFor(url) {
    try {
      const cookies = await getCookiesCached();
      const payload = { url };
      if (cookies.length) payload.cookies = cookies;
      const data = await api('POST', '/formats', payload);
      const options = Array.isArray(data.options) ? data.options : [];
      formatsByUrl.set(url, { status: 'ok', options, count: data.count || options.length, error: '', title: data.title || '' });
    } catch (e) {
      formatsByUrl.set(url, { status: 'err', options: [], count: 0, error: e.message || '读取档位失败', title: '' });
    }
    if (panelOpen) renderJobs();
  }

  function latestJobFor(url) {
    for (const j of jobs) {
      if (j.url === url) return j;
    }
    return null;
  }

  function copyText(text, okMsg) {
    const done = () => toast(okMsg || '已复制');
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (e) {
        toast('复制失败，请手动复制：' + text, true);
      }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
        return;
      }
    } catch (e) { /* fallthrough */ }
    fallback();
  }

  async function triggerDownload(url, heightVal, btn) {
    if (!url) return;
    if (btn && btn.dataset.busy === '1') return;
    if (btn) { btn.dataset.busy = '1'; btn.dataset.openJob = ''; btn.disabled = true; }
    try {
      const cookies = await getCookiesCached();
      const payload = { url, mode: 'video' };
      let h = parseInt(heightVal, 10);
      if (h > 0) payload.maxHeight = h;
      if (cookies.length) payload.cookies = cookies;
      const hasAuth = cookies.some((c) => c.name === 'auth_token' && c.value);
      if (!hasAuth) {
        toast('未取到登录 Cookie（auth_token），受限视频可能下载失败：请到 Tampermonkey 设置 → 配置模式改为「高级」→ 把「允许脚本访问 Cookie」改为「全部」，保存后刷新本页', true);
      }
      await api('POST', '/download', payload);
      toast(h > 0 ? ('已加入下载队列（' + h + 'p）') : '已加入下载队列');
      pollNow();
    } catch (e) {
      toast(e.message || '发送失败', true);
    } finally {
      if (btn) { btn.dataset.busy = ''; btn.disabled = false; }
      renderJobs();
    }
  }

  const X_LOGO_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"></path></svg>';
  const PLAY_SVG = '<svg class="playic" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"></path></svg>';

  function createVideoCard(v) {
    const card = document.createElement('div');
    card.className = 'vcard';
    card.dataset.url = v.url;
    card.innerHTML = `
      <div class="thumb">${PLAY_SVG}</div>
      <div class="vmain">
        <div class="vtitle"><span class="xbadge">${X_LOGO_SVG}</span><span class="vname"></span></div>
        <div class="vsub"></div>
        <div class="vctl">
          <select class="qsel" title="选择下载清晰度"></select>
          <button type="button" class="sbtn act-copy" title="复制推文链接">复制</button>
          <button type="button" class="sbtn act-block" title="从面板列表里屏蔽这条视频">屏蔽</button>
          <button type="button" class="dbtn act-dl">下载</button>
        </div>
        <div class="vjob hidden">
          <div class="vjtext"></div>
          <div class="vbar"><div class="vfill"></div></div>
          <div class="vlinks"></div>
        </div>
      </div>`;
    const sel = card.querySelector('.qsel');
    sel.addEventListener('change', () => { selectedHeights.set(card.dataset.url, sel.value); });
    for (const evt of ['pointerdown', 'mousedown', 'click']) {
      sel.addEventListener(evt, (e) => e.stopPropagation());
    }
    card.querySelector('.act-copy').addEventListener('click', () => copyText(card.dataset.url, '已复制推文链接'));
    card.querySelector('.act-block').addEventListener('click', () => {
      const u = card.dataset.url;
      blockedUrls.add(u);
      saveBlockedUrls();
      toast('已屏蔽这条视频（面板里不再显示）');
      if (card.parentElement) card.remove();
      cardNodes.delete(u);
      renderJobs();
    });
    card.querySelector('.act-dl').addEventListener('click', () => {
      const dlBtn = card.querySelector('.act-dl');
      // 下载完成后按钮变成「打开」：在访达中显示刚下载好的文件
      if (dlBtn.dataset.openJob) {
        api('POST', '/reveal', { id: dlBtn.dataset.openJob }).catch((e) => toast(e.message, true));
        return;
      }
      const curSel = card.querySelector('.qsel');
      triggerDownload(card.dataset.url, curSel ? curSel.value : '', dlBtn);
    });
    return card;
  }

  function updateVideoCard(card, v) {
    const url = v.url;
    const thumb = card.querySelector('.thumb');
    if (v.poster) {
      thumb.classList.add('has-img');
      thumb.style.backgroundImage = 'url("' + String(v.poster).replace(/"/g, '%22') + '")';
    } else {
      thumb.classList.remove('has-img');
      thumb.style.backgroundImage = '';
    }
    const f = formatsByUrl.get(url);
    const j = latestJobFor(url);
    // 标题：检测到视频的当下就取推文正文；取不到时再用 yt-dlp 返回的标题 / 兜底文案
    const displayTitle = (v.title || (f && f.title) || (j && j.title) || ('X 视频 · ' + v.id)).trim();
    const nameEl = card.querySelector('.vname');
    nameEl.textContent = displayTitle;
    nameEl.title = displayTitle;
    const sub = card.querySelector('.vsub');
    let subText = 'video.twimg.com';
    if (v.detected) {
      if (!f || f.status === 'loading') subText += ' · 读取档位中…';
      else if (f.status === 'ok') subText += ' · ' + f.count + ' 个档位';
      else subText += ' · 默认最高画质';
    } else if (j && j.resolution) {
      subText += ' · ' + j.resolution;
    } else if (j && j.title) {
      subText += ' · ' + j.title;
    }
    sub.textContent = subText;
    sub.title = (f && f.status === 'err' && f.error) ? f.error : subText;

    const sel = card.querySelector('.qsel');
    const okOptions = f && f.status === 'ok' && f.options.length ? f.options : null;
    const sig = okOptions
      ? 'ok|' + okOptions.map((o) => o.height + ':' + o.label).join(',')
      : (f && f.status === 'loading' && v.detected ? 'loading' : (f && f.status === 'err' ? 'err' : 'best'));
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = '';
      if (okOptions) {
        for (const o of okOptions) {
          const opt = document.createElement('option');
          opt.value = String(o.height);
          opt.textContent = o.label;
          sel.appendChild(opt);
        }
        const saved = selectedHeights.get(url);
        if (saved && okOptions.some((o) => String(o.height) === saved)) sel.value = saved;
        else { sel.value = String(okOptions[0].height); selectedHeights.set(url, sel.value); }
        sel.disabled = false;
      } else if (f && f.status === 'loading' && v.detected) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '读取档位中…';
        sel.appendChild(opt);
        sel.disabled = true;
      } else {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '最高画质';
        sel.appendChild(opt);
        sel.disabled = false;
      }
    }

    // 任务进度 / 状态
    const jobEl = card.querySelector('.vjob');
    const jtext = card.querySelector('.vjtext');
    const jfill = card.querySelector('.vfill');
    const jbar = card.querySelector('.vbar');
    const jlinks = card.querySelector('.vlinks');
    const dlBtn = card.querySelector('.act-dl');
    if (!j) {
      jobEl.classList.add('hidden');
      jlinks.innerHTML = '';
      dlBtn.dataset.openJob = '';
      if (dlBtn.dataset.busy !== '1') { dlBtn.disabled = false; dlBtn.textContent = '下载'; }
      return;
    }
    jobEl.classList.remove('hidden');
    let text = '';
    const status = j.status;
    if (status === 'running') {
      text = j.stage || '下载中';
      if (j.percent) text += ' ' + Number(j.percent).toFixed(1) + '%';
      if (j.speed) text += ' · ' + fmtBytes(j.speed) + '/s';
      if (j.eta) text += ' · 剩 ' + fmtTime(j.eta);
      if (j.total) text += ' · ' + fmtBytes(j.downloaded || 0) + ' / ' + fmtBytes(j.total);
    } else if (status === 'queued') {
      text = '排队中';
    } else if (status === 'done') {
      text = '已完成';
      if (j.file) text += ' · ' + j.file.split('/').pop();
    } else if (status === 'error') {
      text = '失败：' + (j.error || '未知错误');
    } else if (status === 'cancelled') {
      text = '已取消';
    }
    if (j.resolution && (status === 'running' || status === 'done')) text = j.resolution + ' · ' + text;
    jtext.textContent = text;
    jtext.className = 'vjtext' + (status === 'error' ? ' err' : '');
    jbar.classList.remove('hidden');
    jfill.className = 'vfill' + (status === 'done' ? ' done' : (status === 'error' ? ' err' : (status === 'cancelled' ? ' cancel' : '')));
    let pct = Number(j.percent) || 0;
    if (status === 'done' || status === 'error' || status === 'cancelled') pct = 100;
    jfill.style.width = pct + '%';

    jlinks.innerHTML = '';
    if (status === 'running' || status === 'queued') {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'vlink'; b.textContent = '取消';
      b.addEventListener('click', () => {
        api('POST', '/cancel', { id: j.id }).then(pollNow).catch((e) => toast(e.message, true));
      });
      jlinks.appendChild(b);
    }
    if (status === 'done' && j.file) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'vlink'; b.textContent = '重新下载';
      b.addEventListener('click', () => triggerDownload(url, sel.value, dlBtn));
      jlinks.appendChild(b);
    }
    if (status === 'error') {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'vlink'; b.textContent = '重试';
      b.addEventListener('click', () => triggerDownload(url, sel.value, dlBtn));
      jlinks.appendChild(b);
    }

    if (dlBtn.dataset.busy === '1') {
      dlBtn.disabled = true;
    } else if (status === 'running' || status === 'queued') {
      dlBtn.dataset.openJob = '';
      dlBtn.disabled = true;
      dlBtn.textContent = status === 'running' ? '下载中' : '排队中';
    } else if (status === 'done' && j.file) {
      // 下载完成后，黑色按钮变成「打开」：点击直接在访达中定位该文件
      dlBtn.dataset.openJob = j.id;
      dlBtn.disabled = false;
      dlBtn.textContent = '打开';
      dlBtn.title = '在访达中显示已下载的文件';
    } else {
      dlBtn.dataset.openJob = '';
      dlBtn.disabled = false;
      dlBtn.textContent = '下载';
      dlBtn.title = '';
    }
  }

  function renderJobs() {
    if (!bridgeOnline) {
      jobsEl.innerHTML = '<div class="empty">本地桥接服务没有运行。<br>请在电脑上双击项目目录里的「启动桥接服务.command」。</div>';
      cardNodes.clear();
      return;
    }
    refreshDetectedVideos();
    const list = [];
    const seen = new Set();
    for (const v of detectedVideos) {
      if (blockedUrls.has(v.url)) continue;
      seen.add(v.url);
      list.push({ url: v.url, id: v.id, poster: v.poster, title: v.title || '', detected: true });
    }
    for (const j of jobs) {
      if (!j || !j.url || seen.has(j.url)) continue;
      if (!/^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\//.test(j.url)) continue;
      if (blockedUrls.has(j.url)) continue;
      seen.add(j.url);
      list.push({ url: j.url, id: videoIdFromUrl(j.url), poster: '', title: j.title || '', detected: false });
    }
    const active = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    countEl.textContent = active ? String(active) : '';
    if (!list.length) {
      jobsEl.innerHTML = '<div class="empty">还没有发现视频。<br>把鼠标移到视频上可点控制栏里的下载按钮，<br>页面里的视频会自动出现在这里。</div>';
      cardNodes.clear();
      return;
    }
    const emptyEl = jobsEl.querySelector('.empty');
    if (emptyEl) emptyEl.remove();
    const keep = new Set(list.map((x) => x.url));
    for (const [url, node] of Array.from(cardNodes)) {
      if (!keep.has(url)) { node.remove(); cardNodes.delete(url); }
    }
    let idx = 0;
    for (const v of list) {
      let card = cardNodes.get(v.url);
      if (!card) { card = createVideoCard(v); cardNodes.set(v.url, card); }
      updateVideoCard(card, v);
      if (jobsEl.children[idx] !== card) jobsEl.insertBefore(card, jobsEl.children[idx] || null);
      idx++;
      if (v.detected && panelOpen) ensureFormats(v.url);
    }
    if (panelOpen) pumpFormats();
  }

  // ------------------------------------------------------------------ //
  // 轮询
  // ------------------------------------------------------------------ //

  let pollTimer = null;

  async function pollNow() {
    if (polling) return;
    polling = true;
    try {
      const data = await api('GET', '/jobs');
      setOnline(true);
      jobs = data.jobs || [];
      footinfo.textContent = '桥接服务已连接 · 端口 ' + BRIDGE_PORT;
      refreshDetectedVideos();
      renderJobs();
    } catch (e) {
      const wasOnline = bridgeOnline;
      setOnline(false);
      if (wasOnline !== false || panelOpen) renderJobs();
      countEl.textContent = '';
    } finally {
      polling = false;
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      pollNow();
    }, 1200);
  }

  // ------------------------------------------------------------------ //
  // 视频控制栏按钮注入：鼠标移到视频上、控制栏出现时，在控制栏里多一个下载按钮
  // ------------------------------------------------------------------ //

  const DOWNLOAD_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"></path><path d="M7 10l5 5 5-5"></path><path d="M4 19h16"></path></svg>';
  const VIDEO_HOST_SELECTOR = '[data-testid="videoPlayer"], [data-testid="videoComponent"]';
  const FULLSCREEN_RE = /fullscreen|full\s*screen|全屏|全螢幕/i;
  const SETTINGS_RE = /settings|设置|設定|gear/i;

  function findTweetUrl(article) {
    // 优先取推文时间戳所在链接（就是该推文自己的状态链接）
    const timeLink = article.querySelector('a[href*="/status/"] time');
    let a = timeLink ? timeLink.closest('a') : null;
    if (!a) {
      const all = article.querySelectorAll('a[href*="/status/"]');
      for (const link of all) {
        if (/^\/[A-Za-z0-9_]+\/status\/\d+/.test(link.getAttribute('href') || '')) { a = link; break; }
      }
    }
    if (!a) return null;
    const href = a.getAttribute('href') || '';
    const m = href.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    if (!m) return null;
    return `https://x.com/${m[1]}/status/${m[2]}`;
  }

  // 从视频播放器节点反查所属推文链接（普通时间线 / 详情页 / 弹窗里都尽量找到）
  function findUrlForVideo(host) {
    if (!host) return null;
    const article = host.closest('article[data-testid="tweet"]');
    if (article) {
      const u = findTweetUrl(article);
      if (u) return u;
    }
    const dialog = host.closest('[role="dialog"]');
    if (dialog) {
      const arts = dialog.querySelectorAll('article[data-testid="tweet"]');
      for (const a of arts) {
        const u = findTweetUrl(a);
        if (u) return u;
      }
    }
    // 兜底：当前页面地址本身就是某条推文详情页
    const m = location.pathname.match(/^\/[A-Za-z0-9_]+\/status\/\d+/);
    if (m) return 'https://x.com' + m[0];
    return null;
  }

  // 找到视频控制栏所在的一排容器（优先以全屏/设置按钮为锚点，向上找到包含多个图标的按钮行）
  function findControlRow(host) {
    const buttons = Array.from(host.querySelectorAll('button, [role="button"]')).filter((b) => b.querySelector('svg') || b.getAttribute('aria-label'));
    if (!buttons.length) return null;
    const labelOf = (b) => (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
    const anchor =
      buttons.find((b) => FULLSCREEN_RE.test(labelOf(b))) ||
      buttons.find((b) => SETTINGS_RE.test(labelOf(b))) ||
      buttons[buttons.length - 1];
    if (!anchor) return null;
    let row = anchor.parentElement;
    let best = null;
    let bestCount = 0;
    for (let depth = 0; row && depth < 8 && row !== host.parentElement; depth++, row = row.parentElement) {
      const count = Array.from(row.querySelectorAll('button, [role="button"]')).filter((b) => b.querySelector('svg') || b.getAttribute('aria-label')).length;
      if (count >= 3) { best = row; bestCount = count; break; }
      if (count >= 2 && count > bestCount) { best = row; bestCount = count; }
    }
    if (!best) best = anchor.parentElement;
    if (!best) return null;
    // 图标按钮可能套了一层容器：取它在控制栏里的直接子元素，方便把下载按钮插在它前面（全屏通常保持最右）
    let anchorChild = anchor;
    while (anchorChild && anchorChild.parentElement !== best) anchorChild = anchorChild.parentElement;
    return { row: best, anchorChild: anchorChild && anchorChild.parentElement === best ? anchorChild : null };
  }

  function onDownloadClick(ev, host, btn) {
    ev.preventDefault();
    ev.stopPropagation();
    const url = findUrlForVideo(host);
    if (!url) { toast('没有找到这条推文的链接', true); return; }
    // 和面板卡片上的下载走同一条链路：如果面板里已经给这条视频选了清晰度，就直接用那个档位
    let heightVal = selectedHeights.get(url) || '';
    openPanel();
    refreshDetectedVideos();
    renderJobs();
    const card = cardNodes.get(url);
    if (card) {
      const sel = card.querySelector('.qsel');
      if (sel && sel.value) heightVal = sel.value;
      const cardBtn = card.querySelector('.act-dl');
      if (cardBtn) { cardBtn.dataset.busy = '1'; cardBtn.disabled = true; }
      triggerDownload(url, heightVal, btn).finally(() => {
        if (cardBtn) cardBtn.dataset.busy = '';
        pollNow();
      });
    } else {
      triggerDownload(url, heightVal, btn);
    }
  }

  function createControlButton(host) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'x-ytdlp-ctl-btn';
    btn.title = '下载视频（yt-dlp）';
    btn.setAttribute('aria-label', '下载视频（yt-dlp）');
    btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;min-width:32px;padding:0;margin:0;background:transparent;border:none;border-radius:999px;color:#fff;cursor:pointer;flex:0 0 auto;line-height:0;';
    btn.innerHTML = DOWNLOAD_SVG;
    btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(255,255,255,.16)'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
    // 拦住事件，避免点到下载时触发播放器暂停/全屏/隐藏控制栏
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick']) {
      btn.addEventListener(type, (e) => e.stopPropagation(), true);
    }
    btn.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); onDownloadClick(ev, host, btn); }, true);
    return btn;
  }

  function enhanceVideoHost(host) {
    if (!host || !host.querySelectorAll) return;
    const info = findControlRow(host);
    if (!info) return;
    const { row, anchorChild } = info;
    const existing = row.querySelector(':scope > .x-ytdlp-ctl-btn, .x-ytdlp-ctl-wrap .x-ytdlp-ctl-btn');
    if (existing) return;
    // 清理可能残留在别处的旧按钮（控制栏被 React 重建时）
    const stale = host.querySelectorAll('.x-ytdlp-ctl-btn');
    stale.forEach((b) => { if (b !== existing) b.remove(); });
    const btn = createControlButton(host);
    if (anchorChild && anchorChild.parentElement === row) row.insertBefore(btn, anchorChild);
    else row.appendChild(btn);
  }

  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.matches && root.matches(VIDEO_HOST_SELECTOR)) enhanceVideoHost(root);
    if (root.matches && root.matches('video')) {
      const h = root.closest(VIDEO_HOST_SELECTOR);
      if (h) enhanceVideoHost(h);
    }
    const hosts = root.querySelectorAll(VIDEO_HOST_SELECTOR);
    hosts.forEach((h) => enhanceVideoHost(h));
    if (root === document || root === document.body) refreshDetectedVideos();
  }

  let scanTimer = null;
  function scheduleScan(target) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (target && target.closest) {
        const host = target.closest(VIDEO_HOST_SELECTOR);
        if (host) { enhanceVideoHost(host); return; }
      }
      scan(document);
    }, 60);
  }

  function startObserver() {
    const target = document.body || document.documentElement;
    if (!target) { setTimeout(startObserver, 300); return; }
    scan(document);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type !== 'childList') continue;
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.matches && (n.matches(VIDEO_HOST_SELECTOR) || n.matches('button') || n.closest(VIDEO_HOST_SELECTOR))) {
            scheduleScan(n);
            continue;
          }
          if (n.querySelector && n.querySelector(VIDEO_HOST_SELECTOR)) scheduleScan();
          const video = n.querySelector && n.querySelector('video');
          if (video) scheduleScan();
        }
      }
    });
    mo.observe(target, { childList: true, subtree: true });
    // 控制栏常常是鼠标移入视频时才出现/重绘的，移动鼠标时补一次检查（节流）
    document.addEventListener('pointerover', (e) => { if (e.target && e.target.closest) scheduleScan(e.target); }, true);
    document.addEventListener('pointermove', (e) => {
      if (scanTimer) return;
      if (e.target && e.target.closest && e.target.closest(VIDEO_HOST_SELECTOR)) scheduleScan(e.target);
    }, true);
    // 兜底：React 重新渲染把按钮冲掉时补回
    setInterval(() => scan(document), 2000);
  }

  // ------------------------------------------------------------------ //
  // 启动
  // ------------------------------------------------------------------ //

  function boot() {
    const root = document.documentElement || document.body;
    if (!root) { setTimeout(boot, 300); return; }
    root.appendChild(host);
    restoreFabPos();
    startObserver();
    startPolling();
    pollNow();

    // 从仓库直接安装（脚本里没有注入令牌）时：自动向本机桥接服务领取令牌
    if (!TOKEN_OK) {
      loadBridgeConfig().then(() => pollNow()).catch(() => {
        setTimeout(() => {
          toast('未检测到本地桥接服务：请先启动 yt-dlp 桥接服务（http://' + BRIDGE_HOST + ':' + BRIDGE_PORT + '/），然后刷新本页', true);
        }, 800);
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();