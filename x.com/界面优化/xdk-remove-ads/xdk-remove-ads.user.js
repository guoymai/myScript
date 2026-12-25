// ==UserScript==
// @name         X 去广告 · 移除广告推文
// @namespace    xdesk.remove-ads
// @version      1.0.1
// @description  时间线里右上角带「广告 / Ad / Promoted」标识的推文直接从页面移除（不占位置）：document-start 注入隐藏样式，让虚拟列表在测量前就按 0 高度处理；已挂载的广告项补打隐藏标记（不改动/删除 React 管理的节点）
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @run-at       document-start
// @grant        GM_addStyle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__xdkRemoveAds) return;
  window.__xdkRemoveAds = true;
  if (window.top !== window.self) return;      /* 只要顶层页面 */

  /* ------------------------------------------------------------
   * x.com 2026 版时间线是虚拟列表（ul > li[data-index]，React 管理节点）：
   *   - 广告标识在推文头部右侧：<a id="…-promoted" …>广告</a>（aria-labelledby 里也带 -promoted）。
   *   - 直接在 DOM 里 remove() React 管理的 li 会让 React 之后 reconcile 时报错 → 整条时间线
   *     「出错了」。所以这里只做隐藏（display:none），绝不改动节点结构。
   * 关键：隐藏样式在 document-start 就注入。虚拟列表是渲染后量高度缓存偏移的，
   * 广告项在第一次测量时就是 0 高 → 后面的推文自动上移，不留空位。
   * ------------------------------------------------------------ */
  var AD_HIDE_CSS = [
    'li[data-index]:has(a[id$="-promoted"]),',
    'li[data-index]:has(a[id*="-promoted"]),',
    'li[data-index]:has([data-testid="placementTracking"] a[href]),',
    'li[data-index]:has([aria-label="Promoted"]),',
    'li[data-index]:has([aria-label="广告"]),',
    'li[data-index]:has([aria-label="推广"]){display:none!important}',
    'article:has(a[id$="-promoted"]),',
    'article:has([data-testid="placementTracking"] a[href]),',
    '[data-testid="cellInnerDiv"]:has(a[id$="-promoted"]),',
    '[data-testid="cellInnerDiv"]:has([data-testid="placementTracking"] a[href]){display:none!important}',
    /* JS 兜底（文本型「广告 / Ad」标识）只打标记，由这条规则隐藏 */
    '[data-xdk-ad]{display:none!important}'
  ].join('\n');
  try { GM_addStyle(AD_HIDE_CSS); } catch (e) {}

  /* ------------------------------------------------------------
   * 兜底：标识没有 -promoted id 时，按「推文右上角的小字 广告 / Ad / Promoted」识别，
   * 只给所在单元加 data-xdk-ad 隐藏标记（不删节点）。
   * ------------------------------------------------------------ */
  var AD_SEL = [
    'a[id$="-promoted"]',
    '[data-testid="placementTracking"] a[href]',
    '[aria-label="Promoted"]',
    '[aria-label="广告"]',
    '[aria-label="推广"]'
  ].join(',');
  var AD_TEXT_RE = /^\s*(广告|廣告|贊助|赞助|推广|推廣|Promoted|Ad|Sponsored)\s*$/i;

  var marked = typeof WeakSet === 'function' ? new WeakSet() : null;
  var count = 0;
  window.__xdkAdsRemoved = function () { return count; };

  function cellOf(node) {
    if (!node || !node.closest) return null;
    return node.closest('li[data-index]') ||
      node.closest('[data-testid="cellInnerDiv"]') ||
      node.closest('article') ||
      null;
  }

  function hideCell(cell) {
    if (!cell || !cell.isConnected) return false;
    if (marked) {
      if (marked.has(cell)) return false;
      marked.add(cell);
    } else if (cell.getAttribute('data-xdk-ad')) return false;
    try { cell.setAttribute('data-xdk-ad', '1'); } catch (e) { return false; }
    count++;
    return true;
  }

  /* 文本兜底：推文头部右侧的小字广告标识（没有 -promoted id 时） */
  function textAdMarker(art) {
    var ar = art.getBoundingClientRect();
    if (ar.width < 100 || ar.height < 30) return null;
    var els = art.querySelectorAll('a, span');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var txt = (el.textContent || '').trim();
      if (!txt || txt.length > 12 || !AD_TEXT_RE.test(txt)) continue;
      if (el.children.length > 1) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      /* 右上角：在推文上半部（头部行内）且偏右 */
      var relY = r.top - ar.top, relX = r.left - ar.left;
      if (relY >= -2 && relY <= Math.min(80, ar.height * 0.35) && relX >= ar.width * 0.45) return el;
    }
    return null;
  }

  function sweep(deep) {
    try {
      var markers = document.querySelectorAll(AD_SEL);
      for (var i = 0; i < markers.length; i++) hideCell(cellOf(markers[i]));
      if (deep) {
        /* 文本兜底只在低频巡检时做，且只看视口附近的推文（已隐藏的跳过） */
        var vh = document.documentElement.clientHeight || 800;
        var arts = document.querySelectorAll('article:not([data-xdk-ad])');
        for (var j = 0; j < arts.length; j++) {
          var a = arts[j];
          if (!a.isConnected) continue;
          var ar = a.getBoundingClientRect();
          if (ar.bottom < -400 || ar.top > vh + 400 || ar.width < 100) continue;
          if (textAdMarker(a)) hideCell(cellOf(a));
        }
      }
    } catch (e) {}
  }

  var timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () { timer = 0; sweep(false); }, 60);
  }
  function deepSweep() { try { sweep(true); } catch (e) {} }

  function boot() {
    deepSweep();
    try {
      var mo = new MutationObserver(schedule);
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
    setInterval(deepSweep, 1500);           /* 兜底：SPA 路由切换 / 懒加载 */
  }
  if (document.documentElement) boot();
  else document.addEventListener('DOMContentLoaded', boot, true);
})();
