// ==UserScript==
// @name         X 福利鉴 · 头像评分 (FLHUNT)
// @namespace    xdesk.flj
// @version      1.2.0
// @description  接入 flj.info（福利鉴 / FLHUNT）：只在进入某用户主页时检测一次（评分 / 标签 / 账户评价 / 他人评论），结果缓存 1 小时；之后该用户头像右下角都会跟着彩色分数徽标（0-200 分，含信息流首屏）。主页里直接附上完整报告卡片（评分明细 + 账户评价 + 他人评论，带检测时间，可刷新、可折叠——折叠后在头像右侧菜单按钮前显示同尺寸圆圈分数，点击展开）。未收录 / 受限账号什么都不显示。查询只由进主页触发、缓存命中直接渲染、MutationObserver 去抖扫描，不给页面添卡顿。数据来自 flj.info（基于 Grok 的综合判断，仅供参考）。
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @connect      flj.info
// ==/UserScript==

(function () {
  'use strict';
  if (window.__xdkFljScore) return;
  window.__xdkFljScore = true;
  if (window.top !== window.self) return;      /* 只服务顶层页面 */

  var doc = document;
  var VERIFY_API = 'https://flj.info/api/verify?username=';
  var COMMENTS_API = 'https://flj.info/api/comments?username=';
  var TTL = 60 * 60 * 1000;                    /* 检测结果缓存 1 小时（与官方 FLHUNT 插件一致） */
  var TTL_SOFT = 10 * 60 * 1000;               /* 超时/网络失败软缓存 10 分钟 */
  var MAX_CONCURRENT = 2;

  var RESERVED = { home: 1, explore: 1, notifications: 1, messages: 1, search: 1, settings: 1, bookmarks: 1, premium: 1, compose: 1, login: 1, logout: 1, signup: 1, i: 1, intent: 1, share: 1, hashtag: 1, tos: 1, privacy: 1, jobs: 1, download: 1, account: 1, about: 1, help: 1, lists: 1, communities: 1 };

  /* ---------- 样式 ---------- */
  var style = doc.createElement('style');
  style.id = 'xdk-flj-style';
  style.textContent = [
    /* 头像右下角分数徽标 */
    '[data-xdk-flj-badge]{position:absolute;right:-3px;bottom:-3px;min-width:18px;height:13px;padding:0 3px;border-radius:7px;font:700 9px/13px -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;text-align:center;pointer-events:none;z-index:5;letter-spacing:0;box-sizing:border-box}',
    /* 主页报告卡片 */
    '[data-xdk-flj-card]{border:1px solid rgba(128,128,128,.35);border-radius:14px;margin:8px 12px 12px;padding:10px 14px 8px;font:400 13.5px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif;color:inherit;box-sizing:border-box}',
    '[data-xdk-flj-card] .hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '[data-xdk-flj-card] .lg{font-weight:800;font-size:13px;opacity:.85}',
    '[data-xdk-flj-card] .sc{font-weight:800;font-size:20px;line-height:1}',
    '[data-xdk-flj-card] .of{font-size:11px;font-weight:600;opacity:.55}',
    '[data-xdk-flj-card] .lb{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px}',
    '[data-xdk-flj-card] .meta{margin-left:auto;font-size:11.5px;opacity:.6;text-align:right}',
    '[data-xdk-flj-card] .tags{margin-top:6px;display:flex;flex-wrap:wrap;gap:4px}',
    '[data-xdk-flj-card] .tag{font-size:11px;line-height:1;padding:3px 8px;border-radius:999px}',
    '[data-xdk-flj-card] .sec{margin-top:8px}',
    '[data-xdk-flj-card] .st{font-size:12px;font-weight:700;opacity:.75}',
    '[data-xdk-flj-card] .ev{margin:4px 0 0;white-space:pre-wrap;word-break:break-word;overflow:hidden;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;cursor:pointer}',
    '[data-xdk-flj-card] .ev.open{-webkit-line-clamp:unset}',
    '[data-xdk-flj-card] .cm{margin-top:6px;padding-top:6px;border-top:1px dashed rgba(128,128,128,.25)}',
    '[data-xdk-flj-card] .cm:first-of-type{border-top:0}',
    '[data-xdk-flj-card] .cc{display:inline-block;font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:6px;background:rgba(128,128,128,.14);margin-right:5px;vertical-align:1px}',
    '[data-xdk-flj-card] .ct{display:inline;word-break:break-word;cursor:pointer}',
    '[data-xdk-flj-card] .cmx{margin-top:3px;font-size:11px;opacity:.55}',
    '[data-xdk-flj-card] .ft{margin-top:8px;font-size:10.5px;opacity:.5}',
    '[data-xdk-flj-card] .ld{margin-top:6px;font-size:12.5px;opacity:.6}',
    '[data-xdk-flj-card] .acts{margin-top:9px;display:flex;justify-content:flex-end;gap:6px}',
    '[data-xdk-flj-card] .abtn{font-size:11px;font-weight:600;padding:4px 11px;border-radius:999px;border:1px solid rgba(128,128,128,.45);background:transparent;color:inherit;cursor:pointer;font-family:inherit;-webkit-tap-highlight-color:transparent;touch-action:manipulation}',
    '[data-xdk-flj-card] .abtn:active{background:rgba(128,128,128,.15)}',
    '[data-xdk-flj-card] .ts{font-size:10px;opacity:.55;margin-left:8px;font-weight:400}',
    /* 折叠态：头像右侧、菜单按钮前的同尺寸圆圈分数 */
    '[data-xdk-flj-fold]{border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font:800 15px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;color:#fff;cursor:pointer;border:0;padding:0;flex:none;-webkit-tap-highlight-color:transparent;user-select:none;vertical-align:middle;box-shadow:0 1px 5px rgba(0,0,0,.3)}'
  ].join('\n');
  (doc.head || doc.documentElement).appendChild(style);

  /* ---------- 缓存 ---------- */
  var KEY = 'flj:c:';
  function readCache(h) {
    try {
      var raw = GM_getValue(KEY + h, null);
      if (!raw) return null;
      var d = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!d || typeof d.ts !== 'number') return null;
      if (Date.now() - d.ts > (d.soft ? TTL_SOFT : TTL)) { try { GM_deleteValue(KEY + h); } catch (e) {} return null; }
      return d;
    } catch (e) { return null; }
  }
  function writeCache(h, d) { try { GM_setValue(KEY + h, d); } catch (e) {} }
  try {
    (GM_listValues() || []).forEach(function (k) {
      if (k.indexOf(KEY) !== 0) return;
      try {
        var d = GM_getValue(k, null);
        d = typeof d === 'string' ? JSON.parse(d) : d;
        if (!d || typeof d.ts !== 'number' || Date.now() - d.ts > (d.soft ? TTL_SOFT : TTL)) GM_deleteValue(k);
      } catch (e) { try { GM_deleteValue(k); } catch (e2) {} }
    });
  } catch (e) {}

  /* ---------- 主题 / 颜色 ---------- */
  var dark = null;
  function isDark() {
    if (dark === null) {
      try {
        var c = getComputedStyle(doc.body).backgroundColor || '';
        var m = /^rgba?\(([^)]+)\)/.exec(c);
        if (m) { var p = m[1].split(','); dark = (0.299 * parseFloat(p[0]) + 0.587 * parseFloat(p[1]) + 0.114 * parseFloat(p[2])) / 255 < 0.5; }
        else dark = false;
      } catch (e) { dark = false; }
    }
    return dark;
  }
  function scoreColor(s) {
    if (s >= 80) return '#22c55e';
    if (s >= 60) return '#eab308';
    if (s >= 40) return '#f97316';
    return '#ef4444';
  }
  function scoreLabel(s) {
    if (s >= 80) return '较为可信';
    if (s >= 40) return '存在风险';
    return '高风险预警';
  }
  var TAG_TXT = { stolen_photo: '🚨 盗图', fake_gender: '🚨 假女', scam: '🚨 诈骗', impersonation: '🚨 冒充',
                  recommended: '✅ 推荐', verified_real: '✅ 真实', praised: '✅ 好评', trusted: '✅ 可信' };
  function chip(text, color) {
    return '<span class="tag" style="color:' + color + ';background:' + color + '22">' + text + '</span>';
  }

  /* ---------- 主页检测（只有进主页才发请求） ---------- */
  var inflight = {}, active = 0, queue = [];

  function profileHandle() {
    var m = /^\/([A-Za-z0-9_]{1,20})\/?$/.exec(location.pathname);
    if (!m) return '';
    var h = m[1].toLowerCase();
    return RESERVED[h] ? '' : h;
  }

  function checkProfile() {
    var h = profileHandle();
    if (!h) return;
    var c = readCache(h);
    if (c) { renderCard(h, c); return; }
    if (inflight[h]) return;
    inflight[h] = 1;
    queue.push(h);
    pump();
  }

  function pump() {
    while (active < MAX_CONCURRENT && queue.length) {
      var h = queue.shift();
      active++;
      request(h);
    }
  }
  function finish(h) { active--; delete inflight[h]; pump(); }

  function request(h) {
    var pending = 2, vdata = null, cdata = null, failed = false;
    var done = function () {
      if (--pending > 0) return;
      var data;
      if (failed && !vdata) {                       /* 请求失败/超时：软失败缓存 10 分钟，不反复打 */
        if (!readCache(h)) writeCache(h, { m: 1, soft: 1, ts: Date.now() });
        data = readCache(h) || { m: 1 };
      } else if (vdata && typeof vdata.score === 'number') {
        data = {
          s: vdata.score,
          neg: vdata.negative_tags || [],
          pos: vdata.positive_tags || [],
          acct: (vdata.score_detail && vdata.score_detail.account_tags) || [],
          ct: vdata.content_tags || [],
          ev: (vdata.user_eval_i18n && vdata.user_eval_i18n.zh) || vdata.user_eval || (vdata.score_detail && vdata.score_detail.detail) || '',
          meta: {
            city: (vdata.active_cities && vdata.active_cities.join('/')) || vdata.city || '',
            region: vdata.region || '',
            th: !!vdata.has_threshold, off: !!vdata.is_offline, fs: !!vdata.is_fushi,
            followers: vdata.followers || 0, tweets: vdata.tweets || 0,
            age: vdata.account_age_years || 0, searches: vdata.search_count || 0,
            welfare: !!vdata.is_welfare, gender: vdata.gender || ''
          },
          c: (cdata && cdata.length ? cdata.slice(0, 5) : []),
          cn: (cdata && cdata.length) || 0,
          ts: Date.now()
        };
        writeCache(h, data);
      } else {
        /* 未收录（turnstile 403）/ restricted 受限账号 → 视为没有，不显示任何东西 */
        data = { m: 1, ts: Date.now() };
        writeCache(h, data);
      }
      applyTo(h, data);
      renderCard(h, data);
      finish(h);
    };
    GM_xmlhttpRequest({
      method: 'GET', url: VERIFY_API + encodeURIComponent(h) + '&lang=zh&source=flhunt',
      timeout: 10000, anonymous: true, headers: { 'Accept': 'application/json' },
      onload: function (res) {
        try { vdata = JSON.parse(res.responseText); } catch (e) { vdata = null; }
        if (!(res.status === 200 && vdata)) vdata = null;
        done();
      },
      onerror: function () { failed = true; done(); },
      ontimeout: function () { failed = true; done(); }
    });
    GM_xmlhttpRequest({
      method: 'GET', url: COMMENTS_API + encodeURIComponent(h),
      timeout: 10000, anonymous: true, headers: { 'Accept': 'application/json' },
      onload: function (res) {
        try { cdata = JSON.parse(res.responseText); } catch (e) { cdata = null; }
        if (!Array.isArray(cdata)) cdata = null;
        done();
      },
      onerror: function () { done(); },
      ontimeout: function () { done(); }
    });
  }

  /* ---------- 头像徽标：只为已检测过的 handle 挂徽标，不主动查时间线 ---------- */
  function badgeNode(a, data) {
    var b = a.querySelector('[data-xdk-flj-badge]');
    if (!b) {
      try { if (getComputedStyle(a).position === 'static') a.style.position = 'relative'; } catch (e) {}
      b = doc.createElement('span');
      b.setAttribute('data-xdk-flj-badge', '');
      a.appendChild(b);
    }
    var tip = '福利鉴评分 ' + data.s + '/200 · ' + scoreLabel(data.s);
    if (data.neg && data.neg.length) tip += ' · ' + data.neg.join('/');
    b.title = tip;
    b.textContent = String(data.s);
    b.style.color = scoreColor(data.s);
    try { b.style.boxShadow = '0 0 0 1.5px ' + (getComputedStyle(doc.body).backgroundColor || '#fff'); } catch (e) {}
    a.setAttribute('data-xdk-flj', 'y');
  }

  function applyTo(h, data) {
    var nodes = doc.querySelectorAll('a[data-xdk-flj-h="' + h + '"]');
    for (var i = 0; i < nodes.length; i++) {
      var a = nodes[i];
      if (data && !data.m && typeof data.s === 'number') badgeNode(a, data);
      else a.setAttribute('data-xdk-flj', 'n');
    }
  }

  var SKIP = '[data-xdk-dy-rail],[data-xdk-fsinfo],[data-xdk-profveil],[data-xdk-sel-backdrop],[data-xdk-flj-skip]';
  function scan() {
    var imgs;
    try { imgs = doc.querySelectorAll('a[href^="/"] img[src*="profile_images"]'); } catch (e) { return; }
    var h0 = profileHandle();
    for (var i = 0; i < imgs.length; i++) {
      var a = imgs[i].closest('a[href]');
      if (!a || a.getAttribute('data-xdk-flj')) continue;
      if (a.closest(SKIP)) { a.setAttribute('data-xdk-flj', 'skip'); continue; }
      var href = (a.getAttribute('href') || '').split('?')[0].split('#')[0];
      var m = /^\/([A-Za-z0-9_]{1,20})\/?$/.exec(href);
      if (!m) { a.setAttribute('data-xdk-flj', 'skip'); continue; }
      var h = m[1].toLowerCase();
      a.setAttribute('data-xdk-flj-h', h);
      var img = a.querySelector('img');
      try { var r = img ? img.getBoundingClientRect() : { width: 40 }; if (r.width && r.width < 22) { a.setAttribute('data-xdk-flj', 's'); continue; } } catch (e) {}
      var c = readCache(h);
      if (c) { applyOne(a, c); continue; }       /* 已检测过的 handle：徽标跟随（含首屏/时间线） */
      a.setAttribute('data-xdk-flj', h === h0 ? 'w' : 'u');   /* w=当前主页待检测 u=未检测不查 */
    }
    checkProfileCard();                        /* 不在主页时顺带清理折叠圆圈 */
    if (h0) checkProfile();
  }

  function applyOne(a, data) {
    if (data && !data.m && typeof data.s === 'number') badgeNode(a, data);
    else a.setAttribute('data-xdk-flj', 'n');
  }

  /* ---------- 主页报告卡片 ---------- */
  var cardHandle = '';
  function cardSpot() {
    var lists = doc.querySelectorAll('[role="tablist"]');
    for (var i = 0; i < lists.length; i++) {
      var t = lists[i].textContent || '';
      if (t.indexOf('帖子') < 0 && !/Posts/i.test(t)) continue;
      var sticky = lists[i].closest('div[class*="sticky"]') || lists[i].parentElement;
      var host = sticky ? sticky.parentElement : null;
      if (host && sticky) return { host: host, before: sticky };
    }
    return null;
  }
  function checkProfileCard() {
    var h = profileHandle();
    if (!h) { removeFoldBadge(); return; }
    var c = readCache(h);
    if (c && !c.m && c.fold) {                   /* 折叠态：头像右侧菜单按钮前的圆圈分数，不插卡片 */
      removeCard();
      ensureFoldBadge(h, c);
      cardHandle = h;
      return;
    }
    removeFoldBadge();
    var spot = cardSpot();
    if (!spot) return;
    var card = spot.host.querySelector('[data-xdk-flj-card]');
    if (card && cardHandle === h) return;
    if (card) { try { card.remove(); } catch (e) {} cardHandle = ''; }
    if (c && !c.m) { spot.host.insertBefore(buildCard(h, c), spot.before); cardHandle = h; }
    else if (c) { cardHandle = h; }              /* 未收录 / 受限：什么都不放 */
    else if (inflight[h]) {
      var ld = doc.createElement('div');
      ld.setAttribute('data-xdk-flj-card', '');
      ld.innerHTML = '<div class="ld">福利鉴 · 正在检测 @' + escapeHtml(h) + ' …</div>';
      spot.host.insertBefore(ld, spot.before);
      cardHandle = h;
    }
  }
  function removeCard() {
    var c = document.querySelector('[data-xdk-flj-card]');
    if (c) { try { c.remove(); } catch (e) {} }
  }
  /* 折叠圆圈：放在头像右侧的「…」菜单按钮前面，尺寸与菜单按钮一致。
   * 用 DOM 位置（资料头部区域 = sticky 标签栏之前的兄弟节点）锁定头部按钮，
   * 避免滚动后误抓时间线里推文的「更多」按钮 */
  function menuBtnOnProfile() {
    /* 资料头部在 sticky 标签栏的「上一级兄弟」里：sticky.parent 的 previousElementSibling 链，
     * 最多往上爬 2 级，避免误抓时间线里推文的「更多」按钮 */
    var a = null;
    if (cardSpot() && cardSpot().before) a = cardSpot().before;
    for (var up = 0; a && up < 2; up++) {
      var sib = a.previousElementSibling;
      while (sib) {
        var bs = sib.querySelectorAll('button[aria-label="更多"],button[aria-label="More"]');
        if (bs.length) {
          var b = bs[bs.length - 1];
          var r = b.getBoundingClientRect();
          if (r.width > 0 && r.width < 80) return b;
        }
        sib = sib.previousElementSibling;
      }
      a = a.parentElement;
    }
    var all = doc.querySelectorAll('button[aria-label="更多"],button[aria-label="More"]');
    for (var i = 0; i < all.length; i++) {
      var r2 = all[i].getBoundingClientRect();
      if (r2.width > 0 && r2.width < 80 && r2.top > -60 && r2.top < 420) return all[i];
    }
    return null;
  }
  function ensureFoldBadge(h, d) {
    var btn = menuBtnOnProfile();
    var el = doc.querySelector('[data-xdk-flj-fold]');
    if (btn) {
      if (el && el.nextElementSibling !== btn) { try { el.remove(); } catch (e) {} el = null; }
      if (!el) {
        el = doc.createElement('button');
        el.type = 'button';
        el.setAttribute('data-xdk-flj-fold', '');
        el.addEventListener('click', function (e) {
          e.preventDefault(); e.stopPropagation();
          expandProfile(h);
        });
        try {
          var r = btn.getBoundingClientRect();
          var size = Math.max(28, Math.round(r.width || 36));
          el.style.width = size + 'px';
          el.style.height = Math.max(28, Math.round(r.height || size)) + 'px';
          var g = getComputedStyle(btn.parentElement).columnGap;
          if (!g || g === 'normal' || parseFloat(g) === 0) el.style.marginRight = '8px';
        } catch (e) {}
        try { btn.parentElement.insertBefore(el, btn); } catch (e) { doc.body.appendChild(el); }
      }
    } else {
      /* 兜底：找不到菜单按钮就挂到主页大头像右下角 */
      var img = null, bw = 0;
      var imgs = doc.querySelectorAll('img[src*="profile_images"]');
      for (var i = 0; i < imgs.length; i++) {
        var rr = imgs[i].getBoundingClientRect();
        if (rr.width > bw && rr.top > 40 && rr.top < 950) { bw = rr.width; img = imgs[i]; }
      }
      if (!img || bw < 56) { if (el) { try { el.remove(); } catch (e) {} } return; }
      var host2 = img.parentElement;
      if (!host2) return;
      if (el && el.parentElement !== host2) { try { el.remove(); } catch (e) {} el = null; }
      if (!el) {
        el = doc.createElement('button');
        el.type = 'button';
        el.setAttribute('data-xdk-flj-fold', '');
        el.addEventListener('click', function (e) {
          e.preventDefault(); e.stopPropagation();
          expandProfile(h);
        });
        el.style.width = '44px'; el.style.height = '44px';
        el.style.position = 'absolute'; el.style.right = '-4px'; el.style.bottom = '-4px';
        try { if (getComputedStyle(host2).position === 'static') host2.style.position = 'relative'; } catch (e) {}
        host2.appendChild(el);
      }
    }
    el.title = '福利鉴评分 ' + d.s + '/200（' + scoreLabel(d.s) + '）· 点击展开报告';
    el.textContent = String(d.s);
    el.style.background = scoreColor(d.s);
    el.style.boxShadow = '0 1px 5px rgba(0,0,0,.3)';
  }
  function removeFoldBadge() {
    var el = doc.querySelector('[data-xdk-flj-fold]');
    if (el) { try { el.remove(); } catch (e) {} }
  }
  function foldProfile(h) {
    var c = readCache(h);
    if (c && !c.m) { c.fold = 1; writeCache(h, c); }
    removeCard();
    cardHandle = h;
    checkProfileCard();
  }
  function expandProfile(h) {
    var c = readCache(h);
    if (c) { delete c.fold; writeCache(h, c); }
    removeFoldBadge();
    checkProfileCard();
    if (!readCache(h)) checkProfile();
  }
  function refreshProfile(h) {
    if (inflight[h]) return;
    var spot = cardSpot();
    if (spot) {
      removeCard();
      var ld = doc.createElement('div');
      ld.setAttribute('data-xdk-flj-card', '');
      ld.innerHTML = '<div class="ld">福利鉴 · 正在重新检测 @' + escapeHtml(h) + ' …</div>';
      spot.host.insertBefore(ld, spot.before);
      cardHandle = h;
    }
    inflight[h] = 1;
    queue.push(h);
    pump();
  }

  function fmtCount(n) {
    if (n == null) return '';
    if (n >= 10000) return (Math.round(n / 1000) / 10) + '万';
    return String(n);
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function buildCard(h, d) {
    var el = doc.createElement('div');
    el.setAttribute('data-xdk-flj-card', '');
    var col = scoreColor(d.s);
    var chips = [];
    (d.neg || []).forEach(function (t) { chips.push(chip(TAG_TXT[t] || ('🚨 ' + t), '#ef4444')); });
    (d.pos || []).forEach(function (t) { chips.push(chip(TAG_TXT[t] || ('✅ ' + t), '#16a34a')); });
    (d.acct || []).forEach(function (t) { chips.push(chip(t, '#f97316')); });
    (d.ct || []).forEach(function (t) { chips.push(chip(t, '#a855f7')); });
    var meta = [];
    if (d.meta) {
      if (d.meta.city) meta.push('📍' + d.meta.city);
      else if (d.meta.region) meta.push('📍' + d.meta.region);
      if (d.meta.th) meta.push('🚪门槛');
      if (d.meta.off) meta.push('线下');
      if (d.meta.fs) meta.push('风俗');
      if (d.meta.followers) meta.push(fmtCount(d.meta.followers) + '粉');
      if (d.meta.age) meta.push(d.meta.age >= 1 ? Math.round(d.meta.age) + '年号' : '新号');
    }
    var html = '<div class="hd"><span class="lg">福利鉴</span>' +
      '<span class="sc" style="color:' + col + '">' + d.s + '<span class="of">/200</span></span>' +
      '<span class="lb" style="color:' + col + ';background:' + col + '22">' + scoreLabel(d.s) + '</span>' +
      (meta.length ? '<span class="meta">' + meta.join(' · ') + '</span>' : '') +
      '</div>';
    if (chips.length) html += '<div class="tags">' + chips.join('') + '</div>';
    if (d.ev) html += '<div class="sec"><span class="st">💡 账户评价</span><p class="ev">' + escapeHtml(d.ev) + '</p></div>';
    if (d.c && d.c.length) {
      html += '<div class="sec"><span class="st">🗣 他人评价 · 评论' + (d.cn > d.c.length ? '（前 ' + d.c.length + ' / 共 ' + d.cn + ' 条）' : '（' + d.c.length + ' 条）') + '</span>';
      d.c.forEach(function (cm) {
        var dt = (cm.created_at || '').slice(5, 10).replace('-', '/');
        html += '<div class="cm">' +
          (cm.expose_category ? '<span class="cc">' + escapeHtml(cm.expose_category) + '</span>' : '') +
          '<span class="ct">' + escapeHtml(cm.content || '') + '</span>' +
          '<div class="cmx">' + escapeHtml(cm.user_name || '匿名') + ' · ▲' + (cm.upvotes || 0) + ' ▼' + (cm.downvotes || 0) + (dt ? ' · ' + dt : '') + '</div>' +
          '</div>';
      });
      html += '</div>';
    }
    html += '<div class="acts">' +
      '<button type="button" class="abtn" data-xdk-flj-act="refresh">⟳ 刷新</button>' +
      '<button type="button" class="abtn" data-xdk-flj-act="fold">⌃ 收起</button>' +
      '</div>';
    html += '<div class="ft">数据来自 flj.info（@' + escapeHtml(h) + '）· 基于 Grok 的综合判断，仅供参考' +
      '<span class="ts">检测于 ' + fmtTime(d.ts) + '</span></div>';
    el.innerHTML = html;
    /* 折叠的长文本（评价 / 评论）点击展开、再点收起；⟳刷新 / ⌃收起 */
    el.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var act = t.closest('[data-xdk-flj-act]');
      if (act) {
        e.preventDefault(); e.stopPropagation();
        if (act.getAttribute('data-xdk-flj-act') === 'refresh') refreshProfile(h);
        else foldProfile(h);
        return;
      }
      if (t.classList && (t.classList.contains('ev') || t.classList.contains('ct'))) t.classList.toggle('open');
    });
    return el;
  }
  function renderCard(h, data) {
    if (profileHandle() !== h) return;
    if (data && data.fold) { removeCard(); ensureFoldBadge(h, data); cardHandle = h; return; }
    removeFoldBadge();
    var spot = cardSpot();
    if (!spot) return;
    var old = spot.host.querySelector('[data-xdk-flj-card]');
    if (old) { try { old.remove(); } catch (e) {} }
    if (data && !data.m && typeof data.s === 'number') {
      spot.host.insertBefore(buildCard(h, data), spot.before);
      cardHandle = h;
    } else {
      cardHandle = h;                            /* 没有就不管 */
    }
  }
  function fmtTime(ts) {
    try {
      var d = new Date(ts);
      var p = function (n) { return n < 10 ? '0' + n : '' + n; };
      return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }

  /* ---------- SPA 监听（去抖扫描，不抢主线程） ---------- */
  var moT = 0;
  function schedule() {
    if (moT) return;
    moT = setTimeout(function () { moT = 0; scan(); }, 120);
  }
  try {
    new MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  setInterval(schedule, 2000);                 /* 兜底巡检 */
  doc.addEventListener('popstate', schedule, true);
  schedule();

  /* 调试：window.__xdkFlj = { scan(), cache(handle), profile(), stats() } */
  window.__xdkFlj = {
    scan: function () { scan(); return 'ok'; },
    cache: function (h) { return readCache(String(h || '').toLowerCase()); },
    profile: function () { return profileHandle(); },
    stats: function () {
      var n = 0, y = 0;
      try {
        var all = doc.querySelectorAll('a[data-xdk-flj]');
        n = all.length;
        for (var i = 0; i < all.length; i++) if (all[i].getAttribute('data-xdk-flj') === 'y') y++;
      } catch (e) {}
      return { seen: n, badged: y, inflight: Object.keys(inflight).length, queued: queue.length, active: active, card: cardHandle, folded: !!doc.querySelector('[data-xdk-flj-fold]') };
    }
  };
})();
