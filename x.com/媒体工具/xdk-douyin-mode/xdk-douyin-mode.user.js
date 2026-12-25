// ==UserScript==
// @name         X 抖音模式 · 全屏右侧互动栏
// @namespace    xdesk.douyin
// @version      2.1.1
// @description  全屏浏览视频时的抖音式界面：右侧竖排 推主头像（点击进入主页）/ 喜欢（心形，可点赞）/ 评论（从下方滑出占 2/3 屏，视频缩到上半部分；评论由隐藏 iframe 抓取后重排成「主评论 + 回复」层级，可展开/收起回复）/ 下载（调用「X 视频下载 · 简易版」的选源卡片）。全屏时隐藏 X 的播放进度条，手指按住进度条位置才显示并可拖动
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  if (window.__xdkDyMode) return;
  window.__xdkDyMode = true;
  if (window.top !== window.self) return;      /* 只服务顶层页面（评论 iframe 里不注入） */

  var doc = document;
  var root = doc.documentElement;

  /* ============================================================
   * 1. 样式
   * ============================================================ */
  function addStyle(css) {
    try {
      if (doc.getElementById('__xdk_dy_style')) return;
      var s = doc.createElement('style');
      s.id = '__xdk_dy_style';
      s.textContent = css;
      (doc.head || root).appendChild(s);
    } catch (e) {}
  }

  var X_BAR_HIDE = [
    /* X 自己的进度条：全屏时一律隐藏，由我们的「按住才显示」拖动条代替 */
    ':fullscreen [data-xdk-dy-xbar]{display:none!important}',
    /* ---------- 评论面板滑出时：视频缩到上半部分（1/3），其余交给评论面板 ---------- */
    ':fullscreen[data-xdk-dy-sheet]{background:#000!important}',
    ':fullscreen[data-xdk-dy-sheet]>video{position:absolute!important;left:0!important;top:0!important;right:auto!important;bottom:auto!important;width:100%!important;max-width:100%!important;height:33.4%!important;max-height:33.4%!important;min-height:0!important;object-fit:contain!important}',
    ':fullscreen[data-xdk-dy-sheet]>div:not([data-xdk-dy]):not([data-xdk-hint]):not([data-xdk-fsinfo]):not([data-xdk-pane]):not([data-xdk-cover]):not([data-xddl-toast]):not([data-xddl-card]):not([data-xddl-btn]){top:0!important;bottom:auto!important;height:33.4%!important;max-height:33.4%!important;min-height:0!important;overflow:hidden!important}',
    /* 文案卡片在抖音模式下常显；评论面板滑出时把文案抬到上半部分的画面底部，不遮住评论 */
    ':fullscreen[data-xdk-dy-sheet] [data-xdk-fsinfo]{bottom:calc(66.7% + 6px)!important}',
    ':fullscreen[data-xdk-dy-sheet] [data-xdk-fsinfo].open{max-height:calc(33.4vh - 16px)!important}',
    ':fullscreen[data-xdk-dy-sheet] [data-xdk-fsinfo].open .tx{max-height:calc(33.4vh - 96px)!important}',
    ':fullscreen[data-xdk-dy-sheet] [data-xdk-dy-rail]{display:none!important}'
  ].join('\n');

  function addStyles() {
    addStyle([
      X_BAR_HIDE,
      /* ---------- 右侧互动栏 ---------- */
      '[data-xdk-dy-rail]{position:fixed;right:6px;bottom:162px;z-index:2147483643;display:flex;flex-direction:column;align-items:center;gap:9px;width:52px;pointer-events:none}',
      '[data-xdk-dy-rail].hide{display:none!important}',
      '[data-xdk-dy-rail] .dy-b{pointer-events:auto;width:48px;min-width:48px;padding:0;margin:0;border:0;border-radius:14px;background:transparent;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;-webkit-tap-highlight-color:transparent;cursor:pointer;filter:drop-shadow(0 1px 4px rgba(0,0,0,.6));transition:transform .12s ease;line-height:0;flex:0 0 auto}',
      '[data-xdk-dy-rail] .dy-b:active{transform:scale(.9)}',
      '[data-xdk-dy-rail] .dy-b svg{width:33px;height:33px;display:block;pointer-events:none;flex:none}',
      '[data-xdk-dy-rail] .dy-cnt{display:block;height:14px;line-height:14px;margin-top:1px;font:700 11.5px/14px -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;color:#fff;text-align:center;text-shadow:0 1px 3px rgba(0,0,0,.75);white-space:nowrap;pointer-events:none;letter-spacing:.1px;font-variant-numeric:tabular-nums}',
      '[data-xdk-dy-rail] .dy-av{width:48px;height:48px;border-radius:50%;overflow:hidden;border:2px solid rgba(255,255,255,.95);background:rgba(20,25,30,.6);box-shadow:0 2px 10px rgba(0,0,0,.45);padding:0;display:flex;align-items:center;justify-content:center}',
      '[data-xdk-dy-rail] .dy-av img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;border-radius:50%}',
      '[data-xdk-dy-rail] .dy-like svg{width:36px;height:36px}',
      '[data-xdk-dy-rail] .dy-like .f{display:none}',
      '[data-xdk-dy-rail] .dy-like.on{color:#ff2d55}',
      '[data-xdk-dy-rail] .dy-like.on .o{display:none}',
      '[data-xdk-dy-rail] .dy-like.on .f{display:block}',
      '[data-xdk-dy-rail] .dy-like.pop svg{animation:xdkDyPop .32s ease}',
      '@keyframes xdkDyPop{0%{transform:scale(.7)}55%{transform:scale(1.28)}100%{transform:scale(1)}}',
      /* ---------- 评论面板（从下方推上来，占 2/3 屏） ----------
       * 注意：根元素 <html> 上也挂 data-xdk-dy-sheet（给 page-enhance 暂停翻页用），
       * 所以这条基础规则必须限定 div[data-xdk-dy-sheet]，否则 <html> 会被 position:fixed
       * + transform 改掉，全屏元素布局错乱，WebView 会直接退出全屏。 */
      'div[data-xdk-dy-sheet]{position:fixed;left:0;right:0;bottom:0;height:66.7%;z-index:2147483641;background:#fff;border-radius:18px 18px 0 0;box-shadow:0 -12px 36px rgba(0,0,0,.42);display:flex;flex-direction:column;overflow:hidden;transform:translateY(102%);transition:transform .26s cubic-bezier(.2,.8,.25,1);will-change:transform;font:400 15px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;color:#0f1419;-webkit-tap-highlight-color:transparent}',
      'div[data-xdk-dy-sheet].on{transform:translateY(0)}',
      'div[data-xdk-dy-sheet] .dy-hd{flex:none;position:relative;height:46px;display:flex;align-items:center;justify-content:center;border-bottom:1px solid #eff3f4;background:#fff;touch-action:none!important;cursor:grab}',
      'div[data-xdk-dy-sheet] .dy-hd .grab{position:absolute;left:50%;top:5px;width:36px;height:4px;margin-left:-18px;border-radius:2px;background:#cfd9de}',
      'div[data-xdk-dy-sheet] .dy-hd .tt{font-weight:700;font-size:15px;margin-top:7px;display:inline-flex;align-items:baseline}',
      'div[data-xdk-dy-sheet] .dy-hd .dy-hdn{font-weight:400;font-size:12.5px;color:#536471;margin-left:5px;font-variant-numeric:tabular-nums}',
      'div[data-xdk-dy-sheet] .dy-hd .x{position:absolute;right:6px;top:5px;width:36px;height:36px;border:0;background:transparent;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#0f1419;padding:0;cursor:pointer}',
      'div[data-xdk-dy-sheet] .dy-hd .x svg{width:20px;height:20px}',
      'div[data-xdk-dy-sheet] .dy-body{flex:1;position:relative;min-height:0;background:#fff;overflow:hidden}',
      /* 我们自己的评论列表（可滚动）；隐藏的状态页 iframe 压在它下面只负责供数据 */
      'div[data-xdk-dy-sheet] .dy-cmts{position:absolute;left:0;top:0;right:0;bottom:0;z-index:2;overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;background:#fff;touch-action:pan-y}',
      /* page-enhance 全屏时有 `:fullscreen *{touch-action:none!important}`（防滑动被合成器吃掉），
       * 它同样落在评论列表上 → 手指拖不动。这里对滚动容器及其所有后代恢复纵向 pan（特异性高于 :fullscreen *） */
      'div[data-xdk-dy-sheet] .dy-cmts,div[data-xdk-dy-sheet] .dy-cmts *{touch-action:pan-y!important}',
      'div[data-xdk-dy-sheet] .dy-src{position:absolute;left:0;top:0;right:0;bottom:0;z-index:1;opacity:0;pointer-events:none;overflow:hidden}',
      'div[data-xdk-dy-sheet] .dy-src iframe{position:absolute;left:0;top:0;width:100%;height:100%;border:0;display:block;background:#fff}',
      'div[data-xdk-dy-sheet] .dy-list{padding:2px 0 2px}',
      'div[data-xdk-dy-sheet] .dy-foot{min-height:42px;padding:12px 16px 24px;text-align:center;color:#536471;font-size:13px;line-height:20px}',
      'div[data-xdk-dy-sheet] .dy-foot button{margin-left:6px;border:0;background:transparent;color:#1d9bf0;font:600 13px/1 inherit;padding:4px 6px;cursor:pointer}',
      /* 主评论卡片 */
      'div[data-xdk-dy-sheet] .dy-c{display:flex;align-items:flex-start;gap:9px;padding:11px 14px 9px}',
      'div[data-xdk-dy-sheet] .dy-c + .dy-c{border-top:1px solid #f2f5f6}',
      'div[data-xdk-dy-sheet] .dy-av{flex:none;width:38px;height:38px;border-radius:50%;object-fit:cover;background:#eff3f4;display:block}',
      'div[data-xdk-dy-sheet] .dy-av.s{width:28px;height:28px}',
      'div[data-xdk-dy-sheet] .dy-av.ph{display:flex;align-items:center;justify-content:center;font:700 15px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;color:#536471}',
      'div[data-xdk-dy-sheet] .dy-av.ph.s{font-size:12px}',
      'div[data-xdk-dy-sheet] .dy-main{flex:1;min-width:0}',
      'div[data-xdk-dy-sheet] .dy-who{display:flex;align-items:baseline;flex-wrap:wrap;gap:0 5px;font-size:13.5px;line-height:18px}',
      'div[data-xdk-dy-sheet] .dy-nm{font-weight:700;color:#0f1419;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:64%}',
      'div[data-xdk-dy-sheet] .dy-hd2{color:#536471}',
      'div[data-xdk-dy-sheet] .dy-tm{color:#536471}',
      'div[data-xdk-dy-sheet] .dy-bdg{flex:none;font-size:10.5px;font-weight:600;color:#1d9bf0;background:rgba(29,155,240,.1);border-radius:4px;padding:1px 4px;line-height:1.25}',
      'div[data-xdk-dy-sheet] .dy-tx{margin-top:2px;font-size:15px;line-height:1.42;color:#0f1419;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}',
      'div[data-xdk-dy-sheet] .dy-mt{margin-top:6px;display:flex;align-items:center;gap:16px;font-size:12.5px;line-height:16px;color:#536471}',
      'div[data-xdk-dy-sheet] .dy-lk{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums}',
      'div[data-xdk-dy-sheet] .dy-lk svg{width:13px;height:13px;display:block}',
      /* 评论下面的回复：左侧竖线串起来，体现层级 */
      'div[data-xdk-dy-sheet] .dy-rps{margin-top:7px;padding-left:10px;border-left:2px solid #eff3f4}',
      'div[data-xdk-dy-sheet] .dy-r{display:flex;align-items:flex-start;gap:7px;padding:5px 0 3px}',
      'div[data-xdk-dy-sheet] .dy-r .dy-who{font-size:13px;line-height:17px}',
      'div[data-xdk-dy-sheet] .dy-r .dy-tx{font-size:14px;line-height:1.4}',
      'div[data-xdk-dy-sheet] .dy-r .dy-mt{margin-top:3px}',
      'div[data-xdk-dy-sheet] .dy-ex{display:inline-flex;align-items:center;gap:3px;margin:5px 0 2px;padding:5px 0;border:0;background:transparent;color:#1d9bf0;font:600 13.5px/1.2 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;cursor:pointer}',
      'div[data-xdk-dy-sheet] .dy-ex svg{width:13px;height:13px;display:block}',
      /* ---------- 按住才显示的进度拖动条 ---------- */
      '[data-xdk-dy-scrub]{position:fixed;left:8px;right:8px;bottom:54px;height:38px;z-index:2147483645;display:none;pointer-events:none;opacity:0;transition:opacity .12s ease}',
      '[data-xdk-dy-scrub].on{display:block;opacity:1}',
      '[data-xdk-dy-scrub] .tr{position:absolute;left:0;right:0;top:26px;height:3px;border-radius:2px;background:rgba(255,255,255,.36);overflow:hidden}',
      '[data-xdk-dy-scrub] .fl{position:absolute;left:0;top:0;bottom:0;width:0;background:#fff;border-radius:2px}',
      '[data-xdk-dy-scrub] .th{position:absolute;top:20px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.5);left:0}',
      '[data-xdk-dy-scrub] .tip{position:absolute;top:-2px;transform:translateX(-50%);left:0;padding:3px 8px;border-radius:8px;background:rgba(15,20,25,.86);color:#fff;font:600 11.5px/1.3 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;white-space:nowrap;font-variant-numeric:tabular-nums}',
      /* ---------- 轻提示 ---------- */
      '[data-xdk-dy-toast]{position:fixed;left:50%;top:12%;transform:translateX(-50%) translateY(4px);z-index:2147483647;padding:8px 16px;border-radius:999px;background:rgba(15,20,25,.86);color:#fff;font:600 13px/1 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;white-space:nowrap;pointer-events:none;opacity:0;transition:opacity .16s ease}',
      '[data-xdk-dy-toast].on{opacity:1}'
    ].join('\n'));
  }

  /* ============================================================
   * 2. 小工具
   * ============================================================ */
  function toast(text, ms) {
    try {
      var host = doc.fullscreenElement || root;
      var el = doc.querySelector('[data-xdk-dy-toast]');
      if (!el) {
        el = doc.createElement('div');
        el.setAttribute('data-xdk-dy', 'toast');
        el.setAttribute('data-xdk-dy-toast', '');
        host.appendChild(el);
      }
      if (el.parentNode !== host) host.appendChild(el);
      el.textContent = text;
      el.classList.add('on');
      clearTimeout(toast._t);
      toast._t = setTimeout(function () { try { el.classList.remove('on'); } catch (e) {} }, ms || 1800);
    } catch (e) {}
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function curVideo() {
    var f = doc.fullscreenElement;
    if (!f) return null;
    if (f.tagName === 'VIDEO') return f;
    return f.querySelector('video');
  }
  function cellOf(v) {
    if (!v) return null;
    try { return v.closest('div[role="article"]') || v.closest('[role="article"]') || v.closest('article'); } catch (e) { return null; }
  }
  function infoOf(v) {
    var cell = cellOf(v);
    if (!cell) return null;
    var links = cell.querySelectorAll('a[href*="/status/"]');
    var href = '', i;
    for (i = 0; i < links.length; i++) {
      if ((links[i].textContent || '').trim()) { href = links[i].getAttribute('href') || ''; if (href) break; }
    }
    if (!href && links.length) href = links[0].getAttribute('href') || '';
    if (!href) return null;
    var handle = href.split('/')[1] || '';
    var avatar = '', name = '';
    if (handle) {
      var profs = cell.querySelectorAll('a[href="/' + handle + '"]');
      for (i = 0; i < profs.length; i++) {
        var a = profs[i];
        if (!avatar) {
          var im = a.querySelector('img[src*="profile_images"]') || a.querySelector('img');
          if (im) avatar = im.currentSrc || im.src || '';
        }
        var tt = (a.textContent || '').trim();
        if (tt && tt.charAt(0) !== '@' && !name) name = tt;
      }
    }
    /* 全屏播放器里推文的头像有时不在 a[href="/handle"] 里（例如被 Space 入口包着），
     * 兜底取推文里第一个头像图（跳过我们自己的互动栏 / 推文卡片） */
    if (!avatar) {
      var aims = cell.querySelectorAll('img[src*="profile_images"],img[srcset*="profile_images"]');
      for (i = 0; i < aims.length; i++) {
        if (aims[i].closest && aims[i].closest('[data-xdk-fsinfo],[data-xdk-dy]')) continue;
        avatar = imgSrcOf(aims[i]);
        if (avatar) break;
      }
    }
    return { href: href, handle: handle, name: name || handle, avatar: avatar, profileHref: handle ? '/' + handle : '' };
  }
  /* X 的「喜欢」按钮：aria-label 形如「370 次点赞。点赞」/ "370 Likes. Like"，aria-pressed 表示状态。
   * 我们的互动栏也挂在播放器容器里（推文 article 内部），扫描时要跳过自己的节点。 */
  function likeButtonOf(cell) {
    if (!cell) return null;
    var bs = cell.querySelectorAll('button[aria-label]');
    var fallback = null;
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      if (b.closest && b.closest('[data-xdk-dy]')) continue;
      var al = b.getAttribute('aria-label') || '';
      if (!/(点赞|喜欢|Like)/i.test(al) || /(回复|Reply|转发|Repost|分享|Share|书签|Bookmark)/i.test(al)) continue;
      if (b.hasAttribute('aria-pressed')) return b;
      if (!fallback) fallback = b;
    }
    return fallback;
  }
  /* X 的「回复」按钮：aria-label 形如「45 条回复。回复」/ "45 Replies. Reply" */
  function replyButtonOf(cell) {
    if (!cell) return null;
    var bs = cell.querySelectorAll('button[aria-label]');
    var fallback = null;
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      if (b.closest && b.closest('[data-xdk-dy]')) continue;
      var al = b.getAttribute('aria-label') || '';
      if (!/(回复|Reply|回覆)/i.test(al) || /(点赞|喜欢|Like|转帖|Repost|分享|Share|书签|Bookmark)/i.test(al)) continue;
      if (b.hasAttribute('aria-pressed')) return b;
      if (!fallback) fallback = b;
    }
    return fallback;
  }
  /* 互动数字：优先用按钮里显示的文字（X 自己会格式化成 1.8万 之类），没有就从 aria-label 里解析 */
  function fmtCount(n) {
    if (!n) return '';
    if (n >= 100000000) return String(Math.round(n / 1000000) / 100) + '亿';
    if (n >= 10000) return String(Math.round(n / 1000) / 10) + '万';
    return String(n);
  }
  function countOf(btn) {
    if (!btn) return '';
    var t = (btn.textContent || '').replace(/\s+/g, '').trim();
    if (t) return t;
    var m = /([\d.,]+)\s*(万|亿|千|[kKmM])?/.exec(btn.getAttribute('aria-label') || '');
    if (!m) return '';
    var n = parseFloat(m[1].replace(/,/g, ''));
    if (!isFinite(n)) return '';
    if (m[2] === '万') n *= 10000;
    else if (m[2] === '亿') n *= 100000000;
    else if (m[2] === '千' || /^k$/i.test(m[2] || '')) n *= 1000;
    else if (/^m$/i.test(m[2] || '')) n *= 1000000;
    return fmtCount(n);
  }

  /* ============================================================
   * 3. 右侧互动栏
   * ============================================================ */
  var SVG_HEART_O = '<svg class="o" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.6s-7.6-4.8-9.4-9.2C1.3 8 3.6 4.4 7.3 4.4c2.1 0 3.8 1.2 4.7 2.9.9-1.7 2.6-2.9 4.7-2.9 3.7 0 6 3.6 4.7 7-1.8 4.4-9.4 9.2-9.4 9.2z"/></svg>';
  var SVG_HEART_F = '<svg class="f" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.2c-.3 0-.6-.1-.8-.2-.5-.3-9.8-5.9-10.4-11.8C.2 6.1 2.5 3.1 6 3.1c2.1 0 4.1 1 5.3 2.6 1.2-1.6 3.2-2.6 5.3-2.6 3.5 0 5.8 3 5.2 6.1-.6 5.9-9.9 11.5-10.4 11.8-.2.1-.2.2-.4.2z"/></svg>';
  var SVG_CMT = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.2c-5.1 0-9.1 3.5-9.1 7.8 0 2.2 1.1 4.2 2.9 5.6-.1 1.3-.6 2.6-1.6 3.6 1.8-.2 3.4-.8 4.8-1.9 1 .3 2 .4 3 .4 5.1 0 9.1-3.5 9.1-7.8S17.1 3.2 12 3.2z"/></svg>';
  var SVG_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10.5 5 5 5-5"/><path d="M5 19.5h14"/></svg>';
  var SVG_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  var rail = null;

  function buildRail() {
    rail = doc.createElement('div');
    rail.setAttribute('data-xdk-dy', 'rail');
    rail.setAttribute('data-xdk-dy-rail', '');
    rail.innerHTML =
      '<button type="button" class="dy-b dy-av" aria-label="推主主页"><img alt="" src=""></button>' +
      '<button type="button" class="dy-b dy-like" aria-label="喜欢">' + SVG_HEART_O + SVG_HEART_F + '<span class="dy-cnt"></span></button>' +
      '<button type="button" class="dy-b dy-cmt" aria-label="评论">' + SVG_CMT + '<span class="dy-cnt"></span></button>' +
      '<button type="button" class="dy-b dy-dl" aria-label="下载">' + SVG_DL + '</button>';
    /* 互动栏上的任何触摸/点击都不要传给底下的页面（翻页、双击全屏、长按倍速、X 的播放控制） */
    ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu'].forEach(function (tp) {
      rail.addEventListener(tp, function (e) { e.stopPropagation(); }, false);
    });
    var av = rail.querySelector('.dy-av');
    av.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); goAuthor(); });
    var like = rail.querySelector('.dy-like');
    like.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      toggleLike();
      like.classList.remove('pop');
      void like.offsetWidth;
      like.classList.add('pop');
    });
    var cmt = rail.querySelector('.dy-cmt');
    cmt.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openSheet(); });
    var dl = rail.querySelector('.dy-dl');
    dl.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openDownload(dl); });
    return rail;
  }

  function detachRail() {
    if (rail && rail.parentNode) { try { rail.parentNode.removeChild(rail); } catch (e) {} }
    rail = null;
  }

  var railVideo = null, railHref = '';
  function refreshRail() {
    var f = doc.fullscreenElement;
    if (!f) { detachRail(); return; }
    if (!rail) buildRail();
    if (rail.parentNode !== f) {
      try { f.appendChild(rail); } catch (e) {}
    }
    var v = curVideo();
    var info = v ? infoOf(v) : null;
    var key = (info ? info.href + '|' + info.avatar : '');
    if (key !== railHref || v !== railVideo) {
      railHref = key; railVideo = v;
      var av = rail.querySelector('.dy-av');
      var img = av.querySelector('img');
      if (info && info.avatar) {
        if (img.getAttribute('src') !== info.avatar) img.src = info.avatar;
        av.style.display = '';
      } else {
        av.style.display = 'none';
      }
    }
    /* 喜欢状态：跟随 X 的点赞按钮（aria-pressed）；顺带显示点赞数 / 评论数 */
    var cell = v ? cellOf(v) : null;
    var lb = likeButtonOf(cell);
    var on = !!(lb && lb.getAttribute('aria-pressed') === 'true');
    var likeEl = rail.querySelector('.dy-like');
    if (on !== !!likeEl.__on) { likeEl.__on = on; likeEl.classList.toggle('on', on); }
    var rb = replyButtonOf(cell);
    var likeCnt = countOf(lb), cmtCnt = countOf(rb);
    var likeCntEl = likeEl.querySelector('.dy-cnt');
    if (likeCntEl.textContent !== likeCnt) likeCntEl.textContent = likeCnt;
    var cmtEl = rail.querySelector('.dy-cmt');
    var cmtCntEl = cmtEl.querySelector('.dy-cnt');
    if (cmtCntEl.textContent !== cmtCnt) cmtCntEl.textContent = cmtCnt;
    /* 推文卡片展开阅读时让出位置，避免挡住文字 */
    var cardOpen = false;
    try { cardOpen = !!f.querySelector('[data-xdk-fsinfo].open'); } catch (e) {}
    rail.classList.toggle('hide', cardOpen);
  }

  /* 头像：进入推主主页（退出全屏 → 过渡骨架屏 → 走 X 自己的站内路由，点推文里的作者链接）。
   * 过渡/导航由 page-enhance 的 window.__xdkProfileNav 统一处理（按压反馈 + 慢时显示骨架屏）；
   * 没有该接口时退回旧做法。 */
  function goAuthor() {
    var v = curVideo();
    var info = v ? infoOf(v) : null;
    if (!info || !info.profileHref) return;
    var cell = cellOf(v);
    closeSheet(true);
    var api = window.__xdkProfileNav;
    if (api && typeof api.go === 'function') {
      api.go(info.handle || info.profileHref.slice(1), { avatar: info.avatar, name: info.name }, { cell: cell });
      return;
    }
    var link = cell ? cell.querySelector('a[href="' + info.profileHref + '"]') : null;
    var nav = function () {
      try {
        if (link && link.isConnected) { link.click(); return; }
      } catch (e) {}
      try { location.assign(info.profileHref); } catch (e2) {}
    };
    if (doc.fullscreenElement) {
      try {
        var p = doc.exitFullscreen();
        if (p && p.then) { p.then(nav, function () { nav(); }); }
        else setTimeout(nav, 60);
      } catch (e) { nav(); }
    } else nav();
  }

  function toggleLike() {
    var v = curVideo();
    var cell = v ? cellOf(v) : null;
    var btn = likeButtonOf(cell);
    if (!btn) { toast('没有找到喜欢按钮'); return; }
    try { btn.click(); } catch (e) {}
    setTimeout(refreshRail, 120);
    setTimeout(refreshRail, 520);
  }

  function openDownload(anchor) {
    var v = curVideo();
    if (!v) return;
    var api = window.__xdkDl;
    if (api && typeof api.openFor === 'function') {
      var ok = false;
      try { ok = api.openFor(v, anchor || rail); } catch (e) {}
      if (ok) return;
    }
    var xb = doc.querySelector('[data-xddl-btn]');
    if (xb) { try { xb.click(); return; } catch (e) {} }
    toast('未发现可下载源（请启用「X 视频下载 · 简易版」）', 2200);
  }

  /* ============================================================
   * 4. 评论面板：从下方滑上来占 2/3 屏
   *    隐藏的同源 iframe 载入这条推文的状态页，滚动它把回复逐条拉出来（顺便自动点开
   *    「显示回复」），把每个 li 里的 article 整理成「主评论 + 它下面的回复」，
   *    再用我们自己的列表界面渲染（不再直接把 X 的页面嵌进来看）。
   * ============================================================ */
  var SVG_HEART_S = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.6s-7.6-4.8-9.4-9.2C1.3 8 3.6 4.4 7.3 4.4c2.1 0 3.8 1.2 4.7 2.9.9-1.7 2.6-2.9 4.7-2.9 3.7 0 6 3.6 4.7 7-1.8 4.4-9.4 9.2-9.4 9.2z"/></svg>';
  var SVG_CHEV_D = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  var SVG_CHEV_U = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';

  /* X 状态页里被折叠的回复按钮：中文「显示回复 / 显示更多回复 / 显示 N 条回复」，英文 "Show replies / Show more replies" */
  var EXPAND_RE = /^(显示.*回复|展开.*回复|Show\s+(more\s+)?repl.*)$/i;

  var sheet = null, iframe = null, frameDoc = null, frameWin = null, sheetOpen = false, sheetHref = '', sheetCount = '', mainAuthor = '';
  var listEl = null, frameStyled = false;
  var threads = {};        /* li[data-index] → { idx, items:[comment…] }；items[0]=主评论，其余=它下面的回复 */
  var expanded = {};       /* thread idx → true（展开了全部回复） */
  var firedExpand = {};    /* 已点过的「显示回复」按钮 key */
  var renderedSig = {};    /* idx → 已渲染的 threadSig */
  var harvestBusy = false, harvestQueued = false, pendingDone = null, harvestTimer = 0;
  var renderTimer = 0, waitTimer = 0, waitTries = 0;
  var frameReady = false, frameFailed = false, noMore = false, initialDone = false, loadingMore = false, stallCount = 0;
  var dataVer = 0;         /* 抓到的评论数据版本号（每有新内容 +1） */

  /* ---------- 4.1 抓取：从隐藏 iframe 的状态页 DOM 里提取评论 ---------- */
  function imgSrcOf(im) {
    if (!im) return '';
    var s = im.currentSrc || im.src || '';
    if (!s) {
      var ss = im.getAttribute('srcset') || '';
      if (ss) s = ss.split(',')[0].split(' ')[0] || '';
    }
    return s;
  }
  function scrapeComment(a) {
    if (!a) return null;
    var href = a.getAttribute('data-href') || '';
    if (!href) {
      var hl = a.querySelector('a[href*="/status/"]');
      if (hl) href = hl.getAttribute('href') || '';
    }
    var m = /^\/([^\/]+)\/status\/(\d+)/.exec(href);
    if (!m) return null;
    var handle = m[1], id = m[2];
    var name = '', timeText = '', avatar = '';
    var links = a.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var l = links[i], lh = l.getAttribute('href') || '';
      var im = l.querySelector('img[src*="profile_images"],img[srcset*="profile_images"]');
      if (im && !avatar) avatar = imgSrcOf(im);
      var lt = (l.textContent || '').replace(/\s+/g, ' ').trim();
      if (lh.indexOf('/status/') >= 0) { if (lt && !timeText) timeText = lt; continue; }
      if (lh !== '/' + handle || !lt) continue;
      if (lt.charAt(0) === '@') continue;
      if (!name) name = lt;
    }
    if (!avatar) avatar = imgSrcOf(a.querySelector('img[src*="profile_images"],img[srcset*="profile_images"]'));
    var text = '';
    var langEls = a.querySelectorAll('div[lang]');
    for (var k = 0; k < langEls.length; k++) {
      var te = langEls[k];
      var t = ((te.innerText !== undefined && te.innerText !== null ? te.innerText : te.textContent) || '').trim();
      if (t) { text = t; break; }
    }
    var hasVideo = !!a.querySelector('video');
    var hasMedia = hasVideo || !!a.querySelector('img[src*="pbs.twimg.com/media"],img[srcset*="pbs.twimg.com/media"],img[src*="amplify_video_thumb"],img[srcset*="amplify_video_thumb"],img[src*="ext_tw_video_thumb"],img[srcset*="ext_tw_video_thumb"],img[src*="tweet_video_thumb"]');
    if (!text && !hasMedia) return null;         /* 墓碑 / 已删除 / 纯占位，跳过 */
    if (!text) text = hasVideo ? '［视频］' : '［图片］';
    var likeBtn = null, bs = a.querySelectorAll('button[aria-label]');
    for (var b = 0; b < bs.length; b++) {
      var al = bs[b].getAttribute('aria-label') || '';
      if (/(点赞|喜欢|Like)/i.test(al) && !/(回复|Reply|转发|Repost|分享|Share|书签|Bookmark)/i.test(al)) { likeBtn = bs[b]; break; }
    }
    var likes = likeBtn ? countOf(likeBtn) : '';
    return { id: id, href: href, handle: handle, name: name || handle, avatar: avatar, time: timeText, text: text, likes: likes || '' };
  }
  function scrapeThread(li, idx, arts) {
    var items = [];
    for (var i = 0; i < arts.length; i++) {
      var c = scrapeComment(arts[i]);
      if (c) items.push(c);
    }
    if (!items.length) return null;
    return { idx: idx, items: items };
  }
  function threadSig(t) {
    if (!t) return '';
    var s = [String(t.idx)];
    for (var i = 0; i < t.items.length; i++) { var c = t.items[i]; s.push(c.id + ':' + c.text.length + ':' + c.likes); }
    return s.join('|');
  }

  /* 一步抓取：对当前渲染出来的每个 li —— 点开折叠回复按钮 + 抓 article 列表 → threads */
  function harvestCollect() {
    var res = { clicked: 0, sigChanged: false };
    var d = frameDoc, w = frameWin;
    if (!d || !w) return res;
    var lis;
    try { lis = d.querySelectorAll('li[data-index]'); } catch (e) { return res; }
    for (var i = 0; i < lis.length; i++) {
      var li = lis[i];
      if (li.querySelector('a[id$="-promoted"]')) continue;          /* 广告/推广推文不抓 */
      var arts = li.querySelectorAll('div[role="article"]');
      if (!arts.length) continue;                                     /* 主推文那格没有回复 article */
      var idx = parseInt(li.getAttribute('data-index'), 10);
      if (!isFinite(idx)) continue;
      var bs = li.querySelectorAll('button');
      for (var j = 0; j < bs.length; j++) {
        var b = bs[j];
        if (b.disabled) continue;
        var bt = (b.textContent || '').replace(/\s+/g, ' ').trim();
        if (!bt || bt.length > 24 || !EXPAND_RE.test(bt)) continue;
        var key = idx + '|' + bt + '|' + arts.length;
        if (firedExpand[key]) continue;
        firedExpand[key] = 1;
        try { b.click(); res.clicked++; } catch (e) {}
      }
      var th = scrapeThread(li, idx, arts);
      if (!th) continue;
      /* 注意：data-index 是虚拟列表里的位置，X 加载/展开回复后它会平移，不能当 key；
       * 用主评论的 status id 做 key（threads[id]），idx 只用于排序 */
      var key = th.items[0].id;
      var old = threads[key];
      if (!old || th.items.length >= old.items.length) {
        if (!old || threadSig(th) !== threadSig(old)) { res.sigChanged = true; dataVer++; }
        threads[key] = th;
      } else if (old.idx !== idx) {
        old.idx = idx;
        res.sigChanged = true;
      }
    }
    return res;
  }

  /* ---------- 4.2 抓取调度：一步步滚动 iframe 往下，直到到底（noMore） ---------- */
  function runHarvest(steps, done) {
    if (!sheetOpen || !frameDoc || !frameWin) { if (done) done(); return; }
    if (harvestBusy) { harvestQueued = true; pendingDone = done; return; }
    harvestBusy = true;
    var left = Math.max(1, steps);

    function step() {
      harvestTimer = 0;
      if (!sheetOpen || !frameDoc || !frameWin) { finish(); return; }
      var res = harvestCollect();
      if (res.sigChanged) { stallCount = 0; scheduleRender(); }
      updateListState();
      if (res.clicked > 0) {
        /* 刚点了「显示回复」：等子回复渲染出来，这一步先不滚 */
        harvestTimer = setTimeout(step, 640);
        return;
      }
      var w = frameWin;
      var beforeY = w.scrollY || 0, beforeH = w.scrollHeight || 0;
      try { w.scrollTo(0, beforeY + Math.max(240, Math.round((w.innerHeight || 800) * 0.72))); } catch (e) {}
      harvestTimer = setTimeout(function () {
        harvestTimer = 0;
        try {
          var atBottom = (w.scrollY || 0) + (w.innerHeight || 800) >= (w.scrollHeight || 0) - 8;
          var moved = Math.abs((w.scrollY || 0) - beforeY) > 2 || (w.scrollHeight || 0) !== beforeH;
          if (!moved && atBottom) stallCount++; else if (moved) stallCount = 0;
          if (stallCount >= 5) noMore = true;
        } catch (e) {}
        advance();
      }, 440);
    }
    function advance() {
      left--;
      if (left > 0 && !noMore && sheetOpen && frameDoc) { step(); return; }
      finish();
    }
    function finish() {
      harvestBusy = false;
      if (harvestQueued) {
        harvestQueued = false;
        var pd = pendingDone; pendingDone = null;
        runHarvest(2, pd);
        return;
      }
      var cb = done; done = null;
      if (cb) cb();
      updateListState();
    }
    step();
  }
  function checkFill() {
    if (!sheetOpen || harvestBusy || loadingMore || noMore || !frameReady || frameFailed || !listEl) return;
    if (listEl.scrollHeight <= listEl.clientHeight + 80) loadMore();
  }
  function frameAtBottom() {
    try {
      var w = frameWin;
      if (!w) return false;
      return (w.scrollY || 0) + (w.innerHeight || 800) >= (w.scrollHeight || 0) - 12;
    } catch (e) { return false; }
  }
  function loadMore() {
    if (!sheetOpen || harvestBusy || loadingMore || noMore || !frameReady || frameFailed) return;
    loadingMore = true;
    var v0 = dataVer;
    updateListState();
    runHarvest(3, function () {
      loadingMore = false;
      /* 这一批没抓到任何新东西，而且 iframe 已经滚到底 → 没有更多评论了 */
      if (dataVer === v0 && stallCount >= 3 && frameAtBottom()) noMore = true;
      renderNow();
      updateListState();
      checkFill();
    });
  }

  /* ---------- 4.3 渲染：把 threads 画成层级评论列表 ---------- */
  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function avatarEl(src, handle, small) {
    var cls = 'dy-av' + (small ? ' s' : '');
    if (!src) return el('div', cls + ' ph', (handle || '?').charAt(0).toUpperCase());
    var im = doc.createElement('img');
    im.className = cls; im.alt = ''; im.decoding = 'async'; im.loading = 'lazy';
    im.addEventListener('error', function () {
      try {
        var p = el('div', cls + ' ph', (handle || '?').charAt(0).toUpperCase());
        if (im.parentNode) im.parentNode.replaceChild(p, im);
      } catch (e) {}
    });
    im.src = src;
    return im;
  }
  function whoEl(c) {
    var w = el('div', 'dy-who');
    w.appendChild(el('span', 'dy-nm', c.name || c.handle || ''));
    if (c.handle) w.appendChild(el('span', 'dy-hd2', '@' + c.handle));
    if (c.handle && mainAuthor && c.handle.toLowerCase() === mainAuthor.toLowerCase()) w.appendChild(el('span', 'dy-bdg', '作者'));
    if (c.time) w.appendChild(el('span', 'dy-tm', '· ' + c.time));
    return w;
  }
  function metaEl(c, always) {
    if (!c.likes && !always) return null;
    var m = el('div', 'dy-mt');
    var lk = el('span', 'dy-lk');
    lk.innerHTML = SVG_HEART_S;
    lk.appendChild(el('span', '', c.likes || '赞'));
    m.appendChild(lk);
    return m;
  }
  function buildReply(c) {
    var r = el('div', 'dy-r');
    r.appendChild(avatarEl(c.avatar, c.handle, true));
    var main = el('div', 'dy-main');
    main.appendChild(whoEl(c));
    main.appendChild(el('div', 'dy-tx', c.text));
    var mt = metaEl(c, false);
    if (mt) main.appendChild(mt);
    r.appendChild(main);
    return r;
  }
  function buildCard(th) {
    var rootC = th.items[0];
    var reps = th.items.slice(1);
    var key = rootC.id;
    var card = el('div', 'dy-c');
    card.setAttribute('data-id', key);
    card.setAttribute('data-idx', String(th.idx));
    card.appendChild(avatarEl(rootC.avatar, rootC.handle, false));
    var main = el('div', 'dy-main');
    main.appendChild(whoEl(rootC));
    main.appendChild(el('div', 'dy-tx', rootC.text));
    var mt = metaEl(rootC, true);
    if (mt) main.appendChild(mt);
    if (reps.length) {
      var box = el('div', 'dy-rps');
      var open = !!expanded[key];
      var show = open ? reps : reps.slice(0, 1);
      for (var i = 0; i < show.length; i++) box.appendChild(buildReply(show[i]));
      if (reps.length > 1) {
        var btn = el('button', 'dy-ex');
        btn.type = 'button';
        btn.setAttribute('data-xdk-dy-ex', key);
        btn.innerHTML = open ? ('<span>收起回复</span>' + SVG_CHEV_U) : ('<span>展开 ' + reps.length + ' 条回复</span>' + SVG_CHEV_D);
        box.appendChild(btn);
      }
      main.appendChild(box);
    }
    card.appendChild(main);
    return card;
  }
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () { renderTimer = 0; renderNow(); }, 50);
  }
  function renderNow() {
    if (!sheet) return;
    var sc = sheet.querySelector('[data-xdk-dy-cmts]');
    var list = sc && sc.querySelector('.dy-list');
    if (!list) return;
    var ids = Object.keys(threads).sort(function (a, b) { return (threads[a].idx - threads[b].idx) || 0; });
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i], th = threads[id], sig = threadSig(th);
      var node = list.querySelector('[data-id="' + id + '"]');
      if (!node) {
        node = buildCard(th);
        list.appendChild(node);
        renderedSig[id] = sig;
      } else if (renderedSig[id] !== sig) {
        var card = buildCard(th);
        list.replaceChild(card, node);
        node = card;
        renderedSig[id] = sig;
      }
      /* 按 li 的 data-index 排序（X 的索引会平移，所以每轮都校正位置） */
      var cur = list.children[i];
      if (cur !== node) list.insertBefore(node, cur || null);
    }
    while (list.children.length > ids.length) list.removeChild(list.lastChild);
    updateListState();
  }
  function updateListState() {
    if (!sheet) return;
    var sc = sheet.querySelector('[data-xdk-dy-cmts]');
    if (!sc) return;
    var list = sc.querySelector('.dy-list'), foot = sc.querySelector('.dy-foot');
    if (!foot) return;
    var n = list ? list.children.length : 0;
    var html = '';
    if (frameFailed) html = '评论加载失败<button type="button" data-xdk-dy-retry>重试</button>';
    else if (!n) {
      if (!frameReady || !initialDone) html = '正在加载评论…';
      else if (noMore) html = '还没有人评论';
      else html = '正在加载更多评论…';
    } else if (loadingMore || harvestBusy) html = '正在加载更多评论…';
    else if (noMore) html = '没有更多评论了';
    if (foot.__h !== html) { foot.innerHTML = html; foot.__h = html; }
    foot.style.display = html ? '' : 'none';
  }

  /* ---------- 4.4 面板、隐藏 iframe 与状态页抓取 ---------- */
  function closeSheet(now) {
    var s = sheet;
    if (!s && !sheetOpen) return;
    sheetOpen = false; sheetHref = ''; sheetCount = ''; mainAuthor = '';
    clearInterval(waitTimer); waitTimer = 0; waitTries = 0;
    clearTimeout(harvestTimer); harvestTimer = 0;
    clearTimeout(renderTimer); renderTimer = 0;
    harvestBusy = false; harvestQueued = false; pendingDone = null;
    frameReady = false; frameFailed = false; noMore = false; initialDone = false; loadingMore = false; stallCount = 0; frameStyled = false;
    threads = {}; expanded = {}; firedExpand = {}; renderedSig = {};
    try { root.removeAttribute('data-xdk-dy-sheet'); } catch (e) {}
    try { if (fe) fe.removeAttribute('data-xdk-dy-sheet'); } catch (e) {}
    sheet = null; listEl = null;
    if (iframe) { try { iframe.src = 'about:blank'; } catch (e) {} iframe = null; }
    frameDoc = null; frameWin = null;
    if (s) {
      try {
        s.classList.remove('on');
        if (now) { s.style.transition = 'none'; s.style.transform = 'translateY(102%)'; }
      } catch (e) {}
      setTimeout(function () { try { if (s.parentNode) s.parentNode.removeChild(s); } catch (e) {} }, now ? 40 : 340);
    }
  }

  function openSheet(hrefOverride) {
    if (sheetOpen) return;
    var v = curVideo();
    var info = v ? infoOf(v) : null;
    var href = hrefOverride || (info && info.href) || '';
    if (!href) { if (v) toast('没有找到这条推文'); return; }
    var f = doc.fullscreenElement || root;
    var hm = /^\/([^\/]+)\//.exec(href);
    sheetOpen = true; sheetHref = href; mainAuthor = (info && info.handle) || (hm ? hm[1] : '');
    threads = {}; expanded = {}; firedExpand = {}; renderedSig = {};
    frameReady = false; frameFailed = false; noMore = false; initialDone = false; loadingMore = false; stallCount = 0; frameStyled = false; dataVer = 0;
    try {
      var cell = v ? cellOf(v) : null;
      var rb = cell ? replyButtonOf(cell) : null;
      sheetCount = rb ? countOf(rb) : '';
    } catch (e) { sheetCount = ''; }
    f.setAttribute('data-xdk-dy-sheet', '');
    root.setAttribute('data-xdk-dy-sheet', '');
    sheet = doc.createElement('div');
    sheet.setAttribute('data-xdk-dy', 'sheet');
    sheet.setAttribute('data-xdk-dy-sheet', '');
    sheet.innerHTML =
      '<div class="dy-hd"><span class="grab"></span><span class="tt">评论<span class="dy-hdn"></span></span><button type="button" class="x" aria-label="关闭评论">' + SVG_X + '</button></div>' +
      '<div class="dy-body">' +
        '<div class="dy-cmts" data-xdk-dy-cmts>' +
          '<div class="dy-list"></div>' +
          '<div class="dy-foot">正在加载评论…</div>' +
        '</div>' +
        '<div class="dy-src"><iframe title="评论源" tabindex="-1"></iframe></div>' +
      '</div>';
    /* 面板本身吞掉所有触摸，不让它传给翻页/长按 */
    ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick'].forEach(function (tp) {
      sheet.addEventListener(tp, function (e) { e.stopPropagation(); }, false);
    });
    f.appendChild(sheet);
    var hdn = sheet.querySelector('.dy-hdn');
    if (hdn) hdn.textContent = sheetCount || '';
    listEl = sheet.querySelector('[data-xdk-dy-cmts]');
    sheet.querySelector('.x').addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); closeSheet(); });
    /* 列表滚动到接近底部 → 继续滚动隐藏 iframe 抓下一批 */
    listEl.addEventListener('scroll', function () {
      if (!sheetOpen || harvestBusy || loadingMore || noMore || !frameReady || frameFailed) return;
      if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 140) loadMore();
    }, { passive: true });
    /* 「展开 N 条回复 / 收起回复」「重试」 */
    sheet.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-xdk-dy-ex],[data-xdk-dy-retry]') : null;
      if (!t) return;
      e.preventDefault(); e.stopPropagation();
      if (t.hasAttribute('data-xdk-dy-retry')) { reloadFrame(); return; }
      var id = t.getAttribute('data-xdk-dy-ex');
      if (!id || !threads[id]) return;
      expanded[id] = !expanded[id];
      var card = t.closest('.dy-c');
      if (card && card.parentNode) {
        card.parentNode.replaceChild(buildCard(threads[id]), card);
        renderedSig[id] = threadSig(threads[id]);
      }
    });
    /* 标题栏向下拖 = 关闭 */
    var hd = sheet.querySelector('.dy-hd'), sy0 = 0, dy0 = 0, drag = false;
    hd.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      drag = true; sy0 = e.touches[0].clientY; dy0 = 0;
      sheet.style.transition = 'none';
    }, { passive: true });
    hd.addEventListener('touchmove', function (e) {
      if (!drag) return;
      dy0 = Math.max(0, e.touches[0].clientY - sy0);
      sheet.style.transform = 'translateY(' + dy0 + 'px)';
    }, { passive: true });
    hd.addEventListener('touchend', function () {
      if (!drag) return;
      drag = false;
      var s = sheet;
      if (!s) return;
      s.style.transition = '';
      if (dy0 > 70) {
        s.classList.remove('on');
        s.style.transform = 'translateY(102%)';
        closeSheet();
      } else {
        s.style.transform = '';
      }
    }, { passive: true });
    hd.addEventListener('touchcancel', function () { drag = false; if (sheet) { sheet.style.transition = ''; sheet.style.transform = ''; } }, { passive: true });

    iframe = sheet.querySelector('iframe');
    if (iframe) {
      try { iframe.setAttribute('allow', "autoplay 'none'; fullscreen 'none'"); } catch (e) {}
    }
    reloadFrame();
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { try { if (sheet) sheet.classList.add('on'); } catch (e) {} });
    });
  }

  function loadFrameSrc() {
    if (!iframe || !sheetOpen) return;
    try { iframe.src = (location.origin || 'https://x.com') + sheetHref; } catch (e) {}
    waitForContent();
  }
  function reloadFrame() {
    if (!sheet || !iframe) return;
    clearInterval(waitTimer); waitTimer = 0; waitTries = 0;
    clearTimeout(harvestTimer); harvestTimer = 0;
    harvestBusy = false; harvestQueued = false; pendingDone = null;
    if (renderTimer) { clearTimeout(renderTimer); renderTimer = 0; }
    frameDoc = null; frameWin = null; frameStyled = false;
    frameReady = false; frameFailed = false; noMore = false; initialDone = false; loadingMore = false; stallCount = 0;
    threads = {}; expanded = {}; firedExpand = {}; renderedSig = {};
    var list = listEl && listEl.querySelector('.dy-list');
    if (list) list.innerHTML = '';
    updateListState();
    try { iframe.src = 'about:blank'; } catch (e) {}
    setTimeout(function () { if (sheetOpen && iframe) loadFrameSrc(); }, 50);
  }

  /* 轮询隐藏 iframe：等状态页把回复列表渲染出来（readyState 不再 loading 且出现带 article 的 li） */
  function waitForContent() {
    clearInterval(waitTimer);
    waitTries = 0;
    waitTimer = setInterval(function () {
      if (!sheetOpen || !iframe) { clearInterval(waitTimer); waitTimer = 0; return; }
      var d = frameDoc;
      if (!d) {
        try {
          var cd = iframe.contentDocument;
          if (cd && cd.documentElement && cd.readyState !== 'loading') {
            var u = '';
            try { u = cd.location.href || ''; } catch (e) {}
            if (u && u !== 'about:blank') {
              frameDoc = cd;
              frameWin = iframe.contentWindow;
              d = cd;
            }
          }
        } catch (e) {}
      }
      if (d && !frameStyled) {
        frameStyled = true;
        try {
          var st = d.createElement('style');
          st.textContent = 'header[role="banner"]{display:none!important}[data-testid="BottomBar"]{display:none!important}[data-testid="ScrollToTopButton"]{display:none!important}';
          (d.head || d.documentElement).appendChild(st);
        } catch (e) {}
      }
      waitTries++;
      var hasArt = false;
      if (d) {
        try {
          var lis = d.querySelectorAll('li[data-index]');
          for (var i = 0; i < lis.length; i++) { if (lis[i].querySelector('div[role="article"]')) { hasArt = true; break; } }
        } catch (e) {}
      }
      if (hasArt) {
        clearInterval(waitTimer); waitTimer = 0;
        frameReady = true;
        updateListState();
        /* 先抓两屏，马上能看；后面的由列表滚动到底部时继续抓 */
        runHarvest(2, function () { initialDone = true; renderNow(); updateListState(); checkFill(); });
      } else if (waitTries > 56) {                     /* ≈14s 还没内容：没有评论，或加载失败 */
        clearInterval(waitTimer); waitTimer = 0;
        if (sheetCount && sheetCount !== '0') { frameFailed = true; }
        else { frameReady = true; noMore = true; initialDone = true; }
        updateListState();
      }
    }, 250);
  }

  function quietFrameVideos() {
    try {
      var d = frameDoc;
      if (!d) return;
      var vs = d.querySelectorAll('video');
      for (var i = 0; i < vs.length; i++) {
        var v = vs[i];
        if (!v.muted) v.muted = true;
        if (!v.paused) { try { v.pause(); } catch (e) {} }
      }
    } catch (e) {}
  }

  /* 调试/测试入口（与其它脚本的 __xdkImgSaveApi 等一致） */
  window.__xdkDyApi = {
    openSheet: openSheet,
    closeSheet: closeSheet,
    loadMore: loadMore,
    reloadFrame: reloadFrame,
    state: function () {
      return {
        open: sheetOpen, ready: frameReady, failed: frameFailed, noMore: noMore, initialDone: initialDone,
        cards: Object.keys(threads).length, dataVer: dataVer, stall: stallCount, busy: harvestBusy
      };
    }
  };

  /* ============================================================
   * 5. 进度条：全屏时隐藏 X 的进度条；手指按在进度条位置才显示可拖动的进度条
   * ============================================================ */
  var scrub = null, scrubTimer = 0, scrubbing = false, scrubVideo = null;

  function buildScrub() {
    scrub = doc.createElement('div');
    scrub.setAttribute('data-xdk-dy', 'scrub');
    scrub.setAttribute('data-xdk-dy-scrub', '');
    scrub.innerHTML = '<div class="tip"></div><div class="tr"><div class="fl"></div></div><div class="th"></div>';
    return scrub;
  }
  function fmtTime(s) {
    s = Math.max(0, Math.floor(s || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function scrubGeom() {
    var vw = root.clientWidth || window.innerWidth || 407;
    return { left: 8, width: Math.max(1, vw - 16) };
  }
  function showScrub(v, ratio) {
    if (!scrub) buildScrub();
    var host = doc.fullscreenElement || root;
    if (scrub.parentNode !== host) host.appendChild(scrub);
    var g = scrubGeom();
    var dur = (v && isFinite(v.duration)) ? v.duration : 0;
    var x = Math.round(clamp(ratio, 0, 1) * g.width);
    scrub.querySelector('.fl').style.width = x + 'px';
    scrub.querySelector('.th').style.left = x + 'px';
    var tip = scrub.querySelector('.tip');
    tip.style.left = clamp(x, 34, g.width - 34) + 'px';
    tip.textContent = fmtTime(ratio * dur) + ' / ' + fmtTime(dur);
    scrub.classList.add('on');
  }
  function hideScrub(delay) {
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(function () { try { if (scrub) scrub.classList.remove('on'); } catch (e) {} }, delay == null ? 500 : delay);
  }
  function endScrub() {
    if (!scrubbing) return;
    scrubbing = false; scrubVideo = null;
    window.__xdkDyScrub = false;
    hideScrub(650);
  }

  /* 进度条位置的「按住」区域：底部控制条上方那条细线（约 y = 843~846 / 904） */
  function inScrubZone(y) {
    var vh = root.clientHeight || window.innerHeight || 904;
    return y >= vh - 74 && y <= vh - 46;
  }

  doc.addEventListener('touchstart', function (e) {
    if (scrubbing || e.touches.length !== 1) return;
    var f = doc.fullscreenElement;
    if (!f) return;
    if (root.hasAttribute('data-xdk-dy-sheet')) return;
    if (e.target && e.target.closest && e.target.closest('[data-xdk-dy]')) return;
    var t = e.touches[0];
    if (!inScrubZone(t.clientY)) return;
    var v = curVideo();
    if (!v || !isFinite(v.duration) || v.duration <= 0) return;
    scrubbing = true; scrubVideo = v;
    window.__xdkDyScrub = true;
    clearTimeout(scrubTimer);
    showScrub(v, v.currentTime / v.duration);
  }, { capture: true, passive: true });

  doc.addEventListener('touchmove', function (e) {
    if (!scrubbing || e.touches.length !== 1) return;
    var v = scrubVideo;
    if (!v || !isFinite(v.duration)) return;
    var t = e.touches[0];
    var g = scrubGeom();
    var ratio = clamp((t.clientX - g.left) / g.width, 0, 1);
    try { v.currentTime = ratio * v.duration; } catch (er) {}
    showScrub(v, ratio);
  }, { capture: true, passive: true });

  doc.addEventListener('touchend', function (e) { if (scrubbing) endScrub(); }, { capture: true, passive: true });
  doc.addEventListener('touchcancel', function () { if (scrubbing) endScrub(); }, { capture: true, passive: true });

  /* 把 X 自己的进度条（全屏控制栏里那条细横条）藏掉 */
  function hideXProgressBar(f) {
    try {
      var vh = root.clientHeight || window.innerHeight || 904;
      var els = f.querySelectorAll('div');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.hasAttribute('data-xdk-dy') || el.hasAttribute('data-xdk-dy-xbar')) continue;
        var r = el.getBoundingClientRect();
        if (r.width < 120 || r.height > 8 || r.height < 0.5) continue;
        if (r.top < vh - 84 || r.bottom > vh - 50) continue;
        el.setAttribute('data-xdk-dy-xbar', '');
      }
    } catch (e) {}
  }

  /* ============================================================
   * 6. 全屏生命周期
   * ============================================================ */
  var fe = null, tickTimer = 0;

  function tick() {
    var f = doc.fullscreenElement;
    if (!f) { stopTick(); return; }
    if (f !== fe) fe = f;
    try { refreshRail(); } catch (e) {}
    try { hideXProgressBar(f); } catch (e) {}
    try { quietFrameVideos(); } catch (e) {}
    try {
      if (sheetOpen && sheet && sheet.parentNode !== f) f.appendChild(sheet);
    } catch (e) {}
  }
  function startTick() { if (!tickTimer) tickTimer = setInterval(tick, 300); }
  function stopTick() { if (tickTimer) { clearInterval(tickTimer); tickTimer = 0; } }

  doc.addEventListener('fullscreenchange', function () {
    var f = doc.fullscreenElement;
    if (!f) {
      stopTick();
      closeSheet(true);
      detachRail();
      fe = null;
      try { root.removeAttribute('data-xdk-dy-sheet'); } catch (e) {}
      if (scrub && scrub.parentNode) { try { scrub.parentNode.removeChild(scrub); } catch (e) {} }
      scrub = null;
      return;
    }
    if (f !== fe) {
      /* 进入全屏，或翻页时全屏元素被换成另一个播放器容器：评论属于上一条视频，关掉 */
      if (sheetOpen) closeSheet(true);
      fe = f;
      try { if (scrub && scrub.parentNode) scrub.parentNode.removeChild(scrub); } catch (e) {}
      scrub = null;
      detachRail();
    }
    addStyles();
    startTick();
    try { refreshRail(); } catch (e) {}
    try { hideXProgressBar(f); } catch (e) {}
  });

  function boot() {
    addStyles();
    addEventListener('DOMContentLoaded', function () {
      addStyles();
      if (doc.fullscreenElement) { fe = doc.fullscreenElement; startTick(); try { refreshRail(); } catch (e) {} }
    });
  }
  boot();
})();
