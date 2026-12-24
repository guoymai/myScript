// ==UserScript==
// @name         X 图片保存 · 长按存相册
// @namespace    xdesk.img-save
// @version      1.0.1
// @description  在 X 的图片查看器里长按图片 → 弹出「保存到相册」→ 下载原图（orig）直存手机相册 Pictures/XDesk，命名同视频：推文文案@作者
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// ==/UserScript==

(function () {
  'use strict';
  if (window.__xdkImgSave) return;
  window.__xdkImgSave = true;
  if (window.top !== window.self) return;      /* 只在顶层页面工作（评论 iframe 等不需要） */

  var HOLD_MS = 460, MOVE_TOL = 12;
  var State = { hold: null, menu: null, backdrop: null, suppressUntil: 0, busy: false, toastEl: null, toastTimer: 0 };

  /* ============================================================
   * 0. 样式
   * ============================================================ */
  function addStyle(css) {
    try {
      if (document.getElementById('__xdki_style')) return;
      var s = document.createElement('style');
      s.id = '__xdki_style';
      s.textContent = css;
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {}
  }
  addStyle([
    '[data-xdki-backdrop]{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.42);display:flex;flex-direction:column;justify-content:flex-end;align-items:center;padding:0 10px 20px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif;opacity:0;transition:opacity .15s ease;box-sizing:border-box}',
    '[data-xdki-backdrop].on{opacity:1}',
    '[data-xdki-menu]{width:100%;max-width:360px;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 14px 44px rgba(0,0,0,.38),0 2px 8px rgba(0,0,0,.14);transform:translateY(14px) scale(.98);transition:transform .16s cubic-bezier(.2,.8,.3,1);box-sizing:border-box}',
    '[data-xdki-backdrop].on [data-xdki-menu]{transform:none}',
    '[data-xdki-menu] .ti{padding:12px 16px 9px;font-size:12px;line-height:1.35;color:#536471;text-align:center;border-bottom:1px solid rgba(0,0,0,.07);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '[data-xdki-menu] button{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;border:0;background:#fff;padding:15px 16px;font:600 16px/1.2 inherit;color:#0f1419;cursor:pointer;-webkit-tap-highlight-color:transparent;box-sizing:border-box}',
    '[data-xdki-menu] button:active{background:#f1f3f5}',
    '[data-xdki-menu] button.pri{color:#1d9bf0}',
    '[data-xdki-menu] button + button{border-top:1px solid rgba(0,0,0,.07)}',
    '[data-xdki-menu] button svg{width:18px;height:18px;flex:none}',
    '[data-xdki-toast]{position:fixed;left:50%;bottom:112px;transform:translateX(-50%) translateY(6px);z-index:2147483647;background:rgba(15,20,25,.9);color:#fff;font:600 13px/1.35 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;padding:9px 16px;border-radius:999px;max-width:88vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0;transition:opacity .16s ease,transform .16s ease;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.3)}',
    '[data-xdki-toast].on{opacity:1;transform:translateX(-50%) translateY(0)}'
  ].join('\n'));

  function hostEl() { try { return document.fullscreenElement || document.body || document.documentElement; } catch (e) { return document.documentElement; } }

  function toast(text, ms) {
    try {
      var host = hostEl();
      if (!State.toastEl) {
        State.toastEl = document.createElement('div');
        State.toastEl.setAttribute('data-xdki-toast', '');
      }
      if (State.toastEl.parentNode !== host) host.appendChild(State.toastEl);
      State.toastEl.textContent = text;
      State.toastEl.classList.add('on');
      clearTimeout(State.toastTimer);
      if (ms) State.toastTimer = setTimeout(function () { try { State.toastEl.classList.remove('on'); } catch (e) {} }, ms);
    } catch (e) {}
  }

  /* ============================================================
   * 1. 判定：图片查看器（媒体浏览器 dialog）里的大图
   * ============================================================ */
  var TW_IMG_RE = /twimg\.com\/(media|card_img|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//i;

  function eligibleImg(target) {
    if (!target || !target.closest) return null;
    var img = target.tagName === 'IMG' ? target : target.closest('img');
    if (!img) return null;
    /* 图片查看器：老版是 role=dialog 弹层；X 新版改成了 swipe-to-dismiss 轮播（/photo/ 路由，无 dialog） */
    var inViewer = img.closest('[role="dialog"]') ||
                   img.closest('div[data-testid="swipe-to-dismiss"]') ||
                   /\/photo\/\d+\/?$/.test(location.pathname);
    if (!inViewer) return null;
    var r = img.getBoundingClientRect();
    if (r.width < 110 || r.height < 110) return null;
    var src = img.currentSrc || img.src || '';
    if (!/^https?:\/\//i.test(src)) return null;
    if (!TW_IMG_RE.test(src)) return null;
    return img;
  }

  /* ============================================================
   * 2. 长按识别（触摸 & 鼠标右键）
   * ============================================================ */
  function cancelHold() {
    if (State.hold) { clearTimeout(State.hold.timer); State.hold = null; }
  }

  document.addEventListener('touchstart', function (e) {
    cancelHold();
    if (e.touches.length !== 1) return;
    if (State.menu) return;                      /* 菜单开着：交给菜单自己的按钮 */
    var t = e.touches[0];
    var img = eligibleImg(e.target);
    if (!img) return;
    State.hold = {
      img: img, x: t.clientX, y: t.clientY,
      timer: setTimeout(function () {
        var h = State.hold;
        State.hold = null;
        if (!h || !h.img.isConnected) return;
        State.suppressUntil = Date.now() + 900;  /* 吞掉松手后的 click，别让 X 关闭/缩放查看器 */
        openMenu(h.img);
      }, HOLD_MS)
    };
  }, { capture: true, passive: true });

  document.addEventListener('touchmove', function (e) {
    var h = State.hold;
    if (!h) return;
    var t = e.touches[0];
    if (!t) return;
    if (Math.abs(t.clientX - h.x) > MOVE_TOL || Math.abs(t.clientY - h.y) > MOVE_TOL) cancelHold();
  }, { capture: true, passive: true });

  document.addEventListener('touchend', function () { cancelHold(); }, true);
  document.addEventListener('touchcancel', function () { cancelHold(); }, true);

  /* 桌面 / 调试：右键图片同样弹菜单，并拦掉 WebView 的原生长按菜单 */
  document.addEventListener('contextmenu', function (e) {
    var img = eligibleImg(e.target);
    if (!img) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    if (State.menu || Date.now() < State.suppressUntil) return;
    State.suppressUntil = Date.now() + 900;
    openMenu(img);
  }, true);

  /* 长按后松手浏览器还会补一个 click：在捕获阶段吞掉（菜单自身除外） */
  document.addEventListener('click', function (e) {
    if (State.menu) return;                      /* 菜单/遮罩自己的点击照常处理 */
    if (Date.now() < State.suppressUntil) {
      State.suppressUntil = 0;
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
  }, true);

  /* ============================================================
   * 3. 菜单（底部操作面板：保存到相册 / 取消）
   * ============================================================ */
  var DL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7 9.5 5 5 5-5"/><path d="M5 20h14"/></svg>';

  function closeMenu() {
    var b = State.backdrop;
    State.menu = null; State.backdrop = null;
    if (!b) return;
    try { b.classList.remove('on'); } catch (e) {}
    setTimeout(function () { try { b.remove(); } catch (e) {} }, 190);
  }

  function dimsText(img) {
    try {
      if (img.naturalWidth && img.naturalHeight) return img.naturalWidth + '×' + img.naturalHeight;
    } catch (e) {}
    return '';
  }

  function openMenu(img) {
    try {
      closeMenu();
      var backdrop = document.createElement('div');
      backdrop.setAttribute('data-xdki-backdrop', '');
      var menu = document.createElement('div');
      menu.setAttribute('data-xdki-menu', '');
      menu.setAttribute('role', 'dialog');
      menu.setAttribute('aria-label', '图片操作');
      var ti = document.createElement('div');
      ti.className = 'ti';
      var dims = dimsText(img);
      ti.textContent = '图片' + (dims ? ' · ' + dims : '');
      var save = document.createElement('button');
      save.type = 'button';
      save.className = 'pri';
      save.setAttribute('data-xdki-save', '');
      save.innerHTML = DL_SVG + '<span>保存到相册</span>';
      var cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.setAttribute('data-xdki-cancel', '');
      cancel.textContent = '取消';
      menu.appendChild(ti);
      menu.appendChild(save);
      menu.appendChild(cancel);
      backdrop.appendChild(menu);

      /* 别让触摸/点击穿透到 X 的查看器 */
      ['touchstart', 'touchmove', 'touchend', 'mousedown', 'pointerdown'].forEach(function (t) {
        backdrop.addEventListener(t, function (e) { e.stopPropagation(); }, { passive: true });
      });
      backdrop.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (e.target === backdrop) { closeMenu(); return; }
        var t = e.target && e.target.closest ? e.target : null;
        if (!t) return;
        if (t.closest('[data-xdki-save]')) {
          var cur = img;
          closeMenu();
          State.suppressUntil = Date.now() + 400;
          saveImage(cur);
          return;
        }
        if (t.closest('[data-xdki-cancel]')) {
          closeMenu();
          State.suppressUntil = Date.now() + 400;
        }
      });

      (document.body || document.documentElement).appendChild(backdrop);
      State.backdrop = backdrop;
      State.menu = menu;
      requestAnimationFrame(function () { try { backdrop.classList.add('on'); } catch (e) {} });
    } catch (e) {
      toast('无法打开菜单：' + (e && e.message ? e.message : e), 3000);
    }
  }

  /* ============================================================
   * 4. 下载原图 → 存相册（blob 链接 + download 属性，由 XDesk 运行时直写 MediaStore Pictures/XDesk）
   * ============================================================ */
  function toOrigUrl(src) {
    try {
      var u = new URL(src, location.href);
      u.searchParams.set('name', 'orig');
      if (!u.searchParams.get('format')) {
        var m = /\.(jpe?g|png|webp|gif)(?:$)/i.exec(u.pathname);
        var f = m ? m[1].toLowerCase() : 'jpg';
        if (f === 'jpeg') f = 'jpg';
        u.searchParams.set('format', f);
      }
      return u.href;
    } catch (e) { return src; }
  }
  function extOfUrl(u) {
    try {
      var f = (new URL(u, location.href)).searchParams.get('format');
      if (f) { f = f.toLowerCase(); if (f === 'jpeg') f = 'jpg'; if (/^(jpg|png|webp|gif)$/.test(f)) return f; }
    } catch (e) {}
    return 'jpg';
  }
  function mimeOfExt(ext) {
    return ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
  }
  function fmtBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  function sanitizeLoose(s) {
    s = String(s || '').replace(/[\\/:*?"<>|#]+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, '');
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
  }

  /* 命名同视频：推文文案前 30 字 + @作者（无文案只 @作者）；多图第 n 张加 _n */
  function buildFileName(ext) {
    var text = '', author = '', id = '', index = 0;
    try {
      var pm = /^\/([^\/]+)\/status\/(\d+)(?:\/photo\/(\d+))?/.exec(location.pathname);
      if (pm) { author = pm[1]; id = pm[2]; index = pm[3] ? parseInt(pm[3], 10) || 0 : 0; }
      var readText = function (scope) {
        if (!scope) return '';
        var te = scope.querySelector('[data-testid="tweetText"]') || scope.querySelector('div[lang]');
        return te ? (te.textContent || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim() : '';
      };
      /* 1) 查看器弹层里可能带推文正文（宽屏布局） */
      var dlg = document.querySelector('[role="dialog"]');
      if (dlg) text = readText(dlg);
      /* 2) 窄屏布局：正文在弹层后面的推文 article 里，按状态 id 找到那条推文 */
      if (!text && id) {
        var links = document.querySelectorAll('a[href*="/status/' + id + '"]');
        for (var i = 0; i < links.length && !text; i++) {
          var a = links[i];
          if (a.closest('[role="dialog"]')) continue;
          var art = a.closest('article');
          if (art) text = readText(art);
        }
      }
      if (!author) {
        var al = document.querySelector('a[href^="/"][href*="/status/"]');
        if (al) { var hm = /^\/([^\/]+)\//.exec(al.getAttribute('href') || ''); if (hm) author = hm[1]; }
      }
    } catch (e) {}
    if (text.length > 30) text = text.slice(0, 30).trim();
    text = sanitizeLoose(text);
    author = sanitizeLoose(author);
    var name = text ? (text + '@' + author) : (author ? '@' + author : 'image');
    if (index > 1) name += '_' + index;
    name = sanitizeLoose(name) || 'image';
    if (!/\.[a-z0-9]+$/i.test(name)) name += '.' + ext;
    if (name.length > 110) name = name.slice(0, 110 - ext.length - 1) + '.' + ext;
    return name;
  }

  function fetchBinary(url, timeout) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest !== 'function') { reject(new Error('GM_xmlhttpRequest 不可用')); return; }
      var done = false;
      try {
        GM_xmlhttpRequest({
          method: 'GET', url: url, responseType: 'arraybuffer', timeout: timeout || 90000,
          onload: function (res) {
            if (done) return; done = true;
            var ok = (res.status >= 200 && res.status < 300) || res.status === 304 || res.status === 0;
            if (!ok) { reject(new Error('HTTP ' + res.status)); return; }
            var buf = res.response;
            if (!buf || !buf.byteLength) { reject(new Error('空响应')); return; }
            resolve(buf instanceof ArrayBuffer ? buf : new Uint8Array(buf).buffer);
          },
          onerror: function () { if (!done) { done = true; reject(new Error('网络错误')); } },
          ontimeout: function () { if (!done) { done = true; reject(new Error('请求超时')); } }
        });
      } catch (e) { if (!done) { done = true; reject(e); } }
    });
  }

  function saveBlob(buf, filename, mime) {
    var blob = new Blob([buf], { type: mime || 'image/jpeg' });
    var url = URL.createObjectURL(blob);
    if (!url) throw new Error('无法创建下载链接');
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) {}
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 30000);
    }, 1000);
    return blob.size;
  }

  function saveImage(img) {
    if (State.busy) { toast('正在保存中，请稍候…', 1500); return; }
    var src = '';
    try { src = img.currentSrc || img.src || ''; } catch (e) {}
    if (!src) { toast('找不到图片地址', 2500); return; }
    var orig = toOrigUrl(src);
    State.busy = true;
    toast('正在保存图片…', 0);
    fetchBinary(orig).catch(function (err) {
      /* orig 拿不到就退回当前显示的规格 */
      if (orig !== src) return fetchBinary(src);
      throw err;
    }).then(function (buf) {
      var url = orig;
      var ext = extOfUrl(url);
      var name = buildFileName(ext);
      var size = saveBlob(buf, name, mimeOfExt(ext));
      State.busy = false;
      toast('已保存到相册：' + name + '（' + fmtBytes(size) + '）', 4200);
    }).catch(function (err) {
      State.busy = false;
      toast('保存失败：' + (err && err.message ? err.message : '未知错误'), 4200);
    });
  }

  /* 调试入口（/eval 可用） */
  try {
    window.__xdkImgSaveApi = {
      openFor: function (img) { img = img || document.querySelector('[role="dialog"] img[src*="twimg.com/media"]') || document.querySelector('div[data-testid="swipe-to-dismiss"] img[src*="twimg.com/media"]'); if (img) openMenu(img); return !!img; },
      close: closeMenu
    };
  } catch (e) {}
})();
