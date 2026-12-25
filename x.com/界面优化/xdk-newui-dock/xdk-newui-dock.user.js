
// ==UserScript==
// @name         X 新 UI 胶囊 dock · 旧前端适配
// @namespace    xdesk.samples
// @version      1.0.0
// @description  当 x.com 下发的是旧前端（main.b0524d47）时，把底部栏改成新前端的圆角胶囊悬浮 dock 并上移发帖按钮；新前端页面自动不生效
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @run-at       document-start
// @grant        GM_addStyle
// ==/UserScript==

(function () {
  'use strict';
  /* 新前端（x-web）页面自带胶囊 dock：检测到就不做任何事 */
  function isNewUi() {
    return !!(document.querySelector('nav[data-bottom-bar]') || document.querySelector('[data-slot="xds-dock"]') || document.querySelector('script[src*="entry-client"]'));
  }
  var CSS = [
    '[data-testid="BottomBar"]:has(a){position:fixed!important;left:16px!important;right:16px!important;bottom:calc(10px + env(safe-area-inset-bottom,0px))!important;width:auto!important;max-width:512px!important;margin:0 auto!important;height:64px!important;padding:4px!important;box-sizing:border-box!important;border-radius:9999px!important;border:1px solid rgba(15,20,25,.12)!important;border-top:1px solid rgba(15,20,25,.12)!important;background:rgba(255,255,255,.82)!important;-webkit-backdrop-filter:blur(14px) saturate(1.4)!important;backdrop-filter:blur(14px) saturate(1.4)!important;box-shadow:0 4px 12px rgba(0,0,0,.12),0 0 0 .5px rgba(0,0,0,.04)!important;overflow:hidden!important;z-index:40!important;}',
    '[data-testid="BottomBar"]:has(a) a{height:100%!important;}',
    /* 发帖 FAB 原位置底部压在胶囊 dock 上，抬到 dock 上方 12px（实测 406 宽：-67px → 底边 818，dock 顶 830） */
    '[data-testid="FloatingActionButtons_Tweet_Button"]{transform:translateY(-67px);}',
    '[data-theme="dark"] [data-testid="BottomBar"]:has(a){background:rgba(0,0,0,.72)!important;border-color:rgba(255,255,255,.16)!important;border-top-color:rgba(255,255,255,.16)!important;}'
  ].join('\n');
  GM_addStyle(CSS);
  var tries = 0;
  var t = setInterval(function () {
    tries++;
    if (isNewUi()) { clearInterval(t); return; }
    if (document.querySelector('[data-testid="BottomBar"] a')) {
      document.documentElement.setAttribute('data-xdk-dock-skin', '1');
      clearInterval(t);
    } else if (tries > 100) clearInterval(t);
  }, 100);
})();
