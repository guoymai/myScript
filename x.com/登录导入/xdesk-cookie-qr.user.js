// ==UserScript==
// @name         XDesk Cookie 二维码生成器
// @namespace    xdesk.tools
// @version      1.0.0
// @description  在电脑浏览器一键生成包含 x.com 登录态的二维码，XDesk App 扫码导入覆盖。用 Tampermonkey 的 GM_cookie 读取 HttpOnly 的 auth_token；压缩载荷适配二维码容量。
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @grant        GM_cookie
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        GM_addStyle
// @require      https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  var QR_MAX = 2800; // QR v40-L byte 容量 2953，留余量
  var ESSENTIAL = ['auth_token', 'ct0', 'kdt', 'twid', '_twitter_sess', 'guest_id', 'lang', 'd_prefs', 'personalization_id', 'guest_id_ads', 'guest_id_marketing'];
  var DROP_FIRST = ['cf_clearance', '__cf_bm', '__cuid', 'x-workload-version', 'g_state', 'external_referer'];

  // ------------------------------------------------------------------ cookie collection
  function gmCookieList(domain) {
    return new Promise(function (resolve) {
      try {
        GM_cookie.list({ domain: domain }, function (cookies, error) {
          if (error || !cookies) resolve([]); else resolve(cookies);
        });
      } catch (e) { resolve([]); }
    });
  }

  function collectCookies() {
    if (typeof GM_cookie !== 'undefined' && GM_cookie && GM_cookie.list) {
      return Promise.all([gmCookieList('x.com'), gmCookieList('twitter.com')]).then(function (lists) {
        var seen = {}, out = [];
        lists.forEach(function (list) {
          list.forEach(function (c) {
            var key = c.name + '|' + c.domain + '|' + c.path;
            if (seen[key]) return;
            seen[key] = 1;
            out.push(c);
          });
        });
        return { cookies: out, via: 'GM_cookie', httpOnly: true };
      });
    }
    // 降级：document.cookie 读不到 HttpOnly（auth_token 拿不到，导入后不会登录）
    var out = [];
    (document.cookie || '').split(';').forEach(function (part) {
      var kv = part.trim();
      var eq = kv.indexOf('=');
      if (eq <= 0) return;
      out.push({
        name: kv.slice(0, eq).trim(),
        value: kv.slice(eq + 1).trim(),
        domain: '.x.com', path: '/', secure: true, httpOnly: false,
        sameSite: 'unspecified'
      });
    });
    return Promise.resolve({ cookies: out, via: 'document.cookie', httpOnly: false });
  }

  // ------------------------------------------------------------------ payload building
  function ssNorm(s) {
    s = String(s || '').toLowerCase();
    if (s === 'no_restriction' || s === 'none') return 'none';
    if (s === 'lax') return 'lax';
    if (s === 'strict') return 'strict';
    return '';
  }

  function compact(cookies) {
    return cookies.map(function (c) {
      var o = {
        n: c.name, v: c.value,
        d: c.domain || '.x.com', p: c.path || '/',
        s: c.secure ? 1 : 0, h: c.httpOnly ? 1 : 0,
        ss: ssNorm(c.sameSite)
      };
      if (c.expirationDate && c.expirationDate > 0) o.e = Math.floor(c.expirationDate);
      return o;
    });
  }

  function b64url(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function deflateRaw(str) {
    if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
    try {
      var cs = new CompressionStream('deflate-raw');
      var blob = new Blob([new TextEncoder().encode(str)]);
      return new Response(blob.stream().pipeThrough(cs)).arrayBuffer().then(function (buf) {
        return new Uint8Array(buf);
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  function buildPayload(cookies) {
    var full = { v: 1, t: Date.now(), host: 'x.com', c: compact(cookies) };
    var stages = [
      { label: '全部 Cookie', list: cookies },
      { label: '去掉 Cloudflare/设备类（IP 绑定，跨设备无效）', list: cookies.filter(function (c) { return DROP_FIRST.indexOf(c.name) < 0; }) },
      { label: '仅登录关键 Cookie', list: cookies.filter(function (c) { return ESSENTIAL.indexOf(c.name) >= 0; }) }
    ];
    var chain = Promise.resolve(null);
    stages.forEach(function (stage) {
      chain = chain.then(function (done) {
        if (done) return done;
        var obj = { v: 1, t: Date.now(), host: 'x.com', c: compact(stage.list) };
        var json = JSON.stringify(obj);
        return deflateRaw(json).then(function (deflated) {
          if (deflated) {
            var p1 = 'XDK1:' + b64url(deflated);
            if (p1.length <= QR_MAX) return { payload: p1, format: 'XDK1(deflate)', stage: stage.label, count: stage.list.length, json: json };
          }
          var p0 = 'XDK0:' + json;
          if (p0.length <= QR_MAX) return { payload: p0, format: 'XDK0(JSON)', stage: stage.label, count: stage.list.length, json: json };
          return null;
        });
      });
    });
    return chain.then(function (done) {
      if (done) return done;
      throw new Error('Cookie 总量超出二维码容量，请减少 Cookie 后重试');
    });
  }

  function expandJson(cookies) {
    return JSON.stringify(cookies.map(function (c) {
      var o = {
        name: c.name, value: c.value, domain: c.domain || '.x.com', path: c.path || '/',
        secure: !!c.secure, httpOnly: !!c.httpOnly,
        sameSite: c.sameSite === 'none' ? 'no_restriction' : (c.sameSite || 'unspecified')
      };
      if (c.expirationDate && c.expirationDate > 0) o.expirationDate = c.expirationDate;
      return o;
    }), null, 1);
  }

  // ------------------------------------------------------------------ UI
  GM_addStyle([
    '#xdk-qr-fab{position:fixed;left:14px;bottom:84px;z-index:2147483646;background:#0f1419;color:#e7e9ea;border:1px solid #2f3336;border-radius:999px;padding:8px 14px;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.4)}',
    '#xdk-qr-fab:hover{background:#1d2731;border-color:#1d9bf0}',
    '#xdk-qr-mask{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center}',
    '#xdk-qr-card{background:#15202b;color:#e7e9ea;border:1px solid #2f3336;border-radius:16px;padding:20px 22px;max-width:420px;width:92%;font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 12px 48px rgba(0,0,0,.5)}',
    '#xdk-qr-card h3{margin:0 0 4px;font-size:16px}',
    '#xdk-qr-card .sub{color:#8b98a5;font-size:12px;margin-bottom:12px}',
    '#xdk-qr-box{background:#fff;border-radius:12px;padding:10px;display:flex;justify-content:center}',
    '#xdk-qr-box svg{width:100%;height:auto;max-width:340px}',
    '#xdk-qr-meta{margin:12px 0 4px;font-size:12px;color:#8b98a5;word-break:break-all}',
    '#xdk-qr-warn{margin:8px 0;padding:8px 10px;border-radius:8px;background:#3d2e00;color:#ffd400;font-size:12px}',
    '#xdk-qr-btns{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}',
    '#xdk-qr-btns button{flex:1;min-width:90px;background:#1d9bf0;color:#fff;border:none;border-radius:999px;padding:8px 10px;font-size:13px;cursor:pointer}',
    '#xdk-qr-btns button.ghost{background:transparent;border:1px solid #2f3336;color:#e7e9ea}'
  ].join('\n'));

  function closeModal() {
    var m = document.getElementById('xdk-qr-mask');
    if (m) m.remove();
  }

  function openModal() {
    closeModal();
    var mask = document.createElement('div');
    mask.id = 'xdk-qr-mask';
    mask.innerHTML = '<div id="xdk-qr-card"><h3>XDesk Cookie 二维码</h3><div class="sub">读取中…</div><div id="xdk-qr-box"></div><div id="xdk-qr-meta"></div><div id="xdk-qr-warn" style="display:none"></div><div id="xdk-qr-btns"></div></div>';
    document.documentElement.appendChild(mask);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeModal(); });

    collectCookies().then(function (collected) {
      var cookies = collected.cookies.filter(function (c) {
        var d = (c.domain || '').replace(/^\./, '');
        return d === 'x.com' || d.endsWith('.x.com') || d === 'twitter.com' || d.endsWith('.twitter.com');
      });
      var hasAuth = cookies.some(function (c) { return c.name === 'auth_token' && c.value; });
      return buildPayload(cookies).then(function (built) {
        var card = document.getElementById('xdk-qr-card');
        if (!card) return;
        card.querySelector('.sub').textContent = 'XDesk App → 设置 → 扫码导入（覆盖），对准下方二维码';
        var qr = qrcode(0, 'L');
        qr.addData(built.payload, 'Byte');
        qr.make();
        document.getElementById('xdk-qr-box').innerHTML = qr.createSvgTag(5, 6);
        document.getElementById('xdk-qr-meta').textContent =
          collected.via + ' · ' + built.count + ' 个 Cookie · ' + built.format + ' · ' + built.payload.length + ' 字节 · ' + built.stage;
        var warn = document.getElementById('xdk-qr-warn');
        var warns = [];
        if (!collected.httpOnly) warns.push('当前用 document.cookie 降级读取，拿不到 HttpOnly 的 auth_token，扫码后不会登录。请改用 Tampermonkey（支持 GM_cookie）。');
        else if (!hasAuth) warns.push('未读到 auth_token：请先在本网页登录 x.com；若已登录，到 Tampermonkey 设置 → 高级，把 GM_cookie 的 HttpOnly 访问改为 all（5.3+ 版本），再点「刷新」。');
        if (built.stage !== '全部 Cookie') warns.push('容量所限：' + built.stage + '。');
        if (warns.length) { warn.style.display = 'block'; warn.textContent = warns.join(' '); }
        var btns = document.getElementById('xdk-qr-btns');
        function mkBtn(text, ghost, fn) {
          var b = document.createElement('button');
          b.textContent = text;
          if (ghost) b.className = 'ghost';
          b.addEventListener('click', fn);
          btns.appendChild(b);
        }
        mkBtn('复制 JSON', false, function () {
          GM_setClipboard(expandJson(cookies), 'text');
          mkToast('已复制 Cookie-Editor 格式 JSON');
        });
        mkBtn('复制载荷', true, function () {
          GM_setClipboard(built.payload, 'text');
          mkToast('已复制载荷文本（可粘贴导入）');
        });
        mkBtn('刷新', true, function () { openModal(); });
        mkBtn('关闭', true, closeModal);
      });
    }).catch(function (e) {
      var card = document.getElementById('xdk-qr-card');
      if (card) card.querySelector('.sub').textContent = '生成失败：' + (e && e.message ? e.message : e);
    });
  }

  function mkToast(text) {
    var t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);z-index:2147483647;background:#1d9bf0;color:#fff;padding:8px 16px;border-radius:999px;font:13px/1.4 sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4)';
    document.documentElement.appendChild(t);
    setTimeout(function () { t.remove(); }, 1800);
  }

  var fab = document.createElement('button');
  fab.id = 'xdk-qr-fab';
  fab.textContent = 'XDesk Cookie 二维码';
  fab.addEventListener('click', openModal);
  document.documentElement.appendChild(fab);

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('生成 XDesk Cookie 二维码', openModal);
  }
})();