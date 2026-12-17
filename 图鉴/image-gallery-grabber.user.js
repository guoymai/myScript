// ==UserScript==
// @name         图鉴 · 网页图片批量下载器
// @name:en      Image Gallery Grabber
// @namespace    dumate.image-gallery-grabber
// @version      1.2.0
// @description  像逛图库一样浏览网页上的所有图片：自动标记细长横幅与疑似广告图，勾选后可选择一个文件夹逐张写入（支持批量重命名），或打包 ZIP；并能把广告图床加入黑名单永久屏蔽。
// @author       DuMate
// @license      MIT
// @match        *://*/*
// @exclude      *://chrome.google.com/webstore/*
// @exclude      *://chromewebstore.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// @noframes
// ==/UserScript==

/* eslint-disable no-empty */

(function () {
  'use strict';

  var ROOT_ATTR = 'data-igg-root';
  var VERSION = '1.2.0';

  /* 已经注入过（同一页面重复安装/重复加载）时，只唤起已有面板 */
  if (document.querySelector('[' + ROOT_ATTR + ']')) {
    if (typeof window.__IGG_OPEN__ === 'function') window.__IGG_OPEN__();
    return;
  }

  /* ============================================================
   * 0. 常量与配置
   * ============================================================ */

  var DEFAULT_SETTINGS = {
    minW: 0,            // 最小宽度过滤（px）
    minH: 0,            // 最小高度过滤（px）
    ratio: 4,           // 长宽比阈值：>= 该值判为「细长」
    tiny: 80,           // 任一边 <= 该值判为「小图标」
    concurrency: 4,     // 下载并发
    granularity: 'auto',// 黑名单粒度：auto | host | prefix
    hideTiny: false,    // 默认隐藏小图标
    autoSelect: 'safe', // 打开面板时的默认勾选策略：safe(自动勾选正常图) | none
    outFormat: 'orig',  // 保存格式：orig(保留原图) | jpg | png
    /* —— 导出与批量重命名（v1.1.0 新增）—— */
    nameTemplate: '{seq}_{domain}_{name}', // 文件名模板
    seqPad: 3,          // 序号补零位数
    seqStart: 1         // 起始序号
  };

  var STORE_KEY = {
    settings: 'igg.settings.v1',
    blocklist: 'igg.blocklist.v1'
  };

  /* 广告联盟 / 广告图床域名（后缀匹配） */
  var AD_HOST_SUFFIXES = [
    'googlesyndication.com', 'doubleclick.net', 'googleadservices.com', 'adservice.google.com',
    'amazon-adsystem.com', 'adnxs.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com',
    'media.net', 'adsrvr.org', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com',
    'smartadserver.com', 'adform.net', 'adroll.com', 'moatads.com', 'zedo.com', 'yieldmo.com',
    'teads.tv', 'sharethrough.com', 'triplelift.com', 'sovrn.com', 'lijit.com', 'adsafeprotected.com',
    'gumgum.com', 'bidswitch.net', 'advertising.com', 'mathtag.com', 'stickyadstv.com',
    'serving-sys.com', 'flashtalking.com', 'imasdk.googleapis.com', 'adcolony.com',
    /* 国内常见广告位图床 */
    'pos.baidu.com', 'cpro.baidu.com', 'cbjs.baidu.com', 'eclick.baidu.com', 'tanx.com',
    'alimama.com', 'union.360.cn', 'miaozhen.com', 'admaster.com.cn', 'irs01.com'
  ];

  /* 路径里出现这些词，多半是广告位（边界分隔） */
  var AD_PATH_RE = new RegExp(
    '(?:^|[\\/._-])(?:ads?|adv|advert(?:is(?:e|ement|ments|ing))?s?|adserver|adservice|adimg|adpic|' +
    'banner|banners|sponsor(?:ed|s)?|promo(?:tion)?s?|affiliate|adslot|adsbygoogle|adframe|adunit|' +
    'adbox|popunder|interstitial|pagead)(?:[\\/._-]|$)', 'i'
  );

  /* IAB 标准广告位尺寸（命中 ±2px 视为广告位） */
  var AD_SIZE_PAIRS = [
    [728, 90], [468, 60], [320, 100], [320, 50], [970, 90], [970, 250], [160, 600],
    [300, 600], [120, 600], [300, 1050], [336, 280], [300, 250], [234, 60], [930, 180]
  ];

  var IMG_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg|ico|jfif|heic)(?:$|[?#])/i;
  var EXT_BY_MIME = {
    'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg', 'image/png': 'png',
    'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp',
    'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
    'image/tiff': 'tif', 'image/heic': 'heic'
  };

  var LAZY_ATTRS = [
    'data-src', 'data-original', 'data-original-src', 'data-lazy-src', 'data-lazyload',
    'data-actualsrc', 'data-origin', 'data-hi-res-src', 'data-full-src', 'data-large',
    'data-zoom-image', 'data-image', 'data-image-src', 'data-echo', 'data-thumb',
    'data-url', 'data-orig-file'
  ];

  /* ============================================================
   * 1. 基础工具
   * ============================================================ */

  var hasGM = {
    xhr: typeof GM_xmlhttpRequest === 'function',
    get: typeof GM_getValue === 'function',
    set: typeof GM_setValue === 'function',
    menu: typeof GM_registerMenuCommand === 'function'
  };

  var Store = {
    get: function (key, fallback) {
      try {
        if (hasGM.get) {
          var raw = GM_getValue(key, null);
          if (raw === null || raw === undefined) return fallback;
          return typeof raw === 'string' ? JSON.parse(raw) : raw;
        }
      } catch (e) { /* ignore */ }
      try {
        var ls = localStorage.getItem('igg:' + key);
        return ls ? JSON.parse(ls) : fallback;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      var raw;
      try { raw = JSON.stringify(value); } catch (e) { return; }
      try {
        if (hasGM.set) { GM_setValue(key, raw); return; }
      } catch (e) { /* ignore */ }
      try { localStorage.setItem('igg:' + key, raw); } catch (e) { /* ignore */ }
    }
  };

  var seq = 0;
  function uid(prefix) {
    seq += 1;
    return (prefix || 'x') + seq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function absUrl(raw) {
    if (raw === null || raw === undefined) return '';
    var s = String(raw).trim();
    if (!s || s === '#' || /^javascript:/i.test(s)) return '';
    if (/^data:/i.test(s) || /^blob:/i.test(s)) return s;
    if (s.indexOf('//') === 0) s = location.protocol + s;
    try { return new URL(s, location.href).href; } catch (e) { return ''; }
  }

  function safeURL(u) {
    try { return new URL(u, location.href); } catch (e) { return null; }
  }

  function stripHash(u) {
    var i = u.indexOf('#');
    return i < 0 ? u : u.slice(0, i);
  }

  function hostOf(u) {
    var o = safeURL(u);
    return o ? o.hostname.toLowerCase() : '';
  }

  function basenameOf(u) {
    try {
      var o = new URL(u, location.href);
      var last = o.pathname.split('/').filter(Boolean).pop() || '';
      var name = '';
      try { name = decodeURIComponent(last); } catch (e) { name = last; }
      name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
      if (!name) name = 'image';
      return name.slice(0, 80);
    } catch (e) { return 'image'; }
  }

  function extOf(u, mime) {
    try {
      var m = /\.([a-z0-9]{2,5})$/i.exec(new URL(u, location.href).pathname);
      if (m) {
        var e = m[1].toLowerCase();
        if (/^(jpe?g|png|gif|webp|avif|bmp|svg|ico|jfif|heic|tif|tiff)$/.test(e)) return e === 'jpeg' ? 'jpg' : e;
      }
    } catch (err) { /* ignore */ }
    if (mime && EXT_BY_MIME[mime.split(';')[0].trim().toLowerCase()]) return EXT_BY_MIME[mime.split(';')[0].trim().toLowerCase()];
    return 'jpg';
  }

  function fmtRatio(r) {
    if (r >= 10) return Math.round(r) + ':1';
    return (Math.round(r * 10) / 10) + ':1';
  }

  function fmtKB(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clamp(v, min, max) {
    v = Number(v);
    if (!isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function isOurNode(el) {
    if (!el || !el.closest) return false;
    return !!el.closest('[' + ROOT_ATTR + ']');
  }

  /* 已知的占位图/懒加载占位符 */
  function isPlaceholder(u) {
    if (!u) return true;
    if (/^data:/i.test(u)) return u.length < 600; // 1x1 透明 gif/svg 之类
    /* 占位图关键词必须紧贴扩展名，避免误杀 lazy-hero.jpg 这类正常图片 */
    return /(?:blank|spacer|placeholder|loading|lazy|grey|transparent|pixel)(?:[-_]?\d+)?\.(?:gif|png|svg|webp)(?:[?#]|$)/i.test(u)
      || /(?:^|[\/_.-])1x1(?:[\/_.-]|$)/i.test(u);
  }

  function parseSrcset(value) {
    var out = [];
    if (!value) return out;
    String(value).split(',').forEach(function (part) {
      var bits = part.trim().split(/\s+/);
      if (!bits[0] || !bits[0].length) return;
      var weight = 0;
      for (var i = 1; i < bits.length; i++) {
        var m = /^(\d+(?:\.\d+)?)([wx])$/i.exec(bits[i]);
        if (m) weight = m[2].toLowerCase() === 'w' ? parseFloat(m[1]) : parseFloat(m[1]) * 1000;
      }
      out.push({ url: bits[0], w: weight });
    });
    return out;
  }

  /* 并发池 */
  function createPool(limit) {
    var active = 0;
    var queue = [];
    function next() {
      while (active < limit && queue.length) {
        var job = queue.shift();
        active += 1;
        (function (j) {
          Promise.resolve()
            .then(j.fn)
            .then(j.resolve, j.reject)
            .then(function () { active -= 1; next(); });
        })(job);
      }
    }
    return function (fn) {
      return new Promise(function (resolve, reject) {
        queue.push({ fn: fn, resolve: resolve, reject: reject });
        next();
      });
    };
  }

  /* ============================================================
   * 2. 图床黑名单
   * ------------------------------------------------------------
   * 条目结构：{ id, type:'host'|'prefix', host, path, label, ts }
   * type=host   屏蔽整个域名（含子域）
   * type=prefix 屏蔽 host + 目录前缀（即「图床前置链接」）
   * ============================================================ */

  function normalizeEntry(entry) {
    if (!entry || !entry.host) return null;
    var host = String(entry.host).toLowerCase().replace(/^\.+/, '');
    var type = (entry.type === 'prefix' || entry.type === 'url') ? entry.type : 'host';
    var path = '';
    if (type === 'prefix') {
      path = String(entry.path || '/');
      if (path.charAt(0) !== '/') path = '/' + path;
      if (path.charAt(path.length - 1) !== '/') path += '/';
    } else if (type === 'url') {
      path = String(entry.path || '/');
      if (path.charAt(0) !== '/') path = '/' + path;
    }
    return {
      id: entry.id || uid('b'),
      type: type,
      host: host,
      path: path,
      label: entry.label || (type === 'host' ? host : host + path),
      note: entry.note || '',
      ts: entry.ts || Date.now()
    };
  }

  /* 由一条图片 URL 推导出「智能」黑名单条目 */
  function makeBlockEntry(rawUrl, granularity) {
    var u = safeURL(rawUrl);
    if (!u) return null;
    var host = u.hostname.toLowerCase();
    var segs = u.pathname.split('/').filter(Boolean);
    var dirs = segs.slice(0, -1); // 去掉文件名
    var mode = granularity || 'auto';

    if (mode === 'host') {
      return normalizeEntry({ type: 'host', host: host, label: host });
    }
    /* 精确到这一张图：只认完整路径，同图床其他图不受影响 */
    if (mode === 'exact') {
      var exact = (u.pathname || '/') + (u.search || '');
      return normalizeEntry({ type: 'url', host: host, path: exact, label: host + exact });
    }
    if (mode === 'prefix') {
      if (!dirs.length) return normalizeEntry({ type: 'host', host: host, label: host });
      return normalizeEntry({ type: 'prefix', host: host, path: '/' + dirs.join('/') + '/', label: host + '/' + dirs.join('/') + '/' });
    }
    /* auto：优先锁定「长得像广告位」的那一级目录；否则只退到最细一级、
       且该级不像日期/CDN 通用目录时才用目录前缀，其余情况退化为整站域名，
       避免一不小心把整站图片全屏蔽掉。 */
    if (!dirs.length) return normalizeEntry({ type: 'host', host: host, label: host });

    var trail = [];
    for (var i = 0; i < dirs.length; i++) {
      trail.push('/' + dirs[i] + '/');
      if (AD_PATH_RE.test(trail[i])) {
        var adPath = '/' + dirs.slice(0, i + 1).join('/') + '/';
        return normalizeEntry({ type: 'prefix', host: host, path: adPath, label: host + adPath });
      }
    }

    var last = dirs[dirs.length - 1];
    var generic = /^\d{1,4}$/.test(last) ||
      /^(?:wp-content|uploads?|images?|imgs?|photos?|pics?|pictures?|media|static|assets|files?|cdn|cache|thumbnails?|thumbs?|resize|resized|orig|original|webp|jpg|png)$/i.test(last);
    if (!generic) {
      var fine = '/' + last + '/';
      return normalizeEntry({ type: 'prefix', host: host, path: fine, label: host + fine });
    }
    return normalizeEntry({ type: 'host', host: host, label: host });
  }

  function matchBlocklist(rawUrl, list) {
    var u = safeURL(rawUrl);
    if (!u) return null;
    var host = u.hostname.toLowerCase();
    var path = u.pathname;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var hostHit = host === e.host || host.slice(-(e.host.length + 1)) === '.' + e.host;
      if (!hostHit) continue;
      if (e.type === 'host') return e;
      if (e.type === 'url') {
        var full = path + (u.search || '');
        if (full === e.path || path === e.path) return e;
        continue;
      }
      if (path.indexOf(e.path) === 0) return e;
    }
    return null;
  }

  /* ============================================================
   * 3. 图片收集
   * ============================================================ */

  function collectImages() {
    var seen = new Map();
    var stats = { img: 0, link: 0, background: 0, meta: 0, total: 0 };

    function add(rawUrl, meta) {
      meta = meta || {};
      var url = absUrl(rawUrl);
      if (!url) return null;
      if (!/^(https?:|data:image\/|blob:)/i.test(url)) return null;
      // data:image 只收真正的位图，过滤 1x1 占位
      if (/^data:/i.test(url) && isPlaceholder(url)) return null;
      var key = stripHash(url);
      var exist = seen.get(key);
      if (exist) {
        exist.hits += 1;
        if (meta.w > exist.w) { exist.w = meta.w; exist.h = meta.h; }
        if (!exist.el && meta.el) exist.el = meta.el;
        if (!exist.alt && meta.alt) exist.alt = meta.alt;
        return exist;
      }
      var item = {
        id: uid('i'),
        url: key,
        preview: '',
        alt: meta.alt || '',
        from: meta.from || 'img',
        el: meta.el || null,
        w: meta.w || 0,
        h: meta.h || 0,
        hits: 1,
        status: 'idle',      // idle | probing | ok | error
        selected: false,
        blocked: null,
        ad: false,
        adScore: 0,
        adReasons: [],
        tall: false,
        tiny: false,
        ratio: 0,
        bytes: 0,
        mime: '',
        failReason: '',
        data: null
      };
      seen.set(key, item);
      return item;
    }

    /* ---- 3.1 <img> ---- */
    var imgs = document.querySelectorAll('img');
    stats.img = imgs.length;
    Array.prototype.forEach.call(imgs, function (img) {
      if (isOurNode(img)) return;
      var natW = img.naturalWidth || 0;
      var natH = img.naturalHeight || 0;
      var current = img.currentSrc || img.src || '';

      /* srcset 里最大的那张 */
      var srcsetMax = '';
      var srcsetW = 0;
      var sets = [img.getAttribute('srcset'), img.getAttribute('data-srcset')];
      sets.forEach(function (s) {
        parseSrcset(s).forEach(function (c) {
          if (c.w > srcsetW) { srcsetW = c.w; srcsetMax = c.url; }
        });
      });

      /* 外层 <a> 若直链图片，多半就是原图 */
      var linkImage = '';
      var a = img.closest && img.closest('a[href]');
      if (a) {
        var href = absUrl(a.getAttribute('href'));
        if (href && IMG_EXT_RE.test(href) && !isPlaceholder(href)) linkImage = href;
      }
      if (!linkImage && a) {
        var href2 = absUrl(a.getAttribute('href'));
        if (href2 && /(?:^|\/)(?:image|images|photo|photos|img|pic|pics|upload|uploads|media|static)\//i.test(href2) && !/^data:/i.test(href2)) {
          linkImage = href2;
        }
      }

      /* 懒加载属性 */
      var lazyList = [];
      LAZY_ATTRS.forEach(function (attr) {
        var v = img.getAttribute(attr);
        if (v) lazyList.push(v);
      });

      var candidates = [srcsetMax, linkImage, current].concat(lazyList);
      var picked = '';
      for (var i = 0; i < candidates.length; i++) {
        var abs = absUrl(candidates[i]);
        if (abs && !isPlaceholder(abs)) { picked = abs; break; }
      }
      if (!picked) picked = absUrl(current);
      if (!picked) return;

      var preview = absUrl(current);
      if (!preview || isPlaceholder(preview)) preview = picked;

      var item = add(picked, {
        w: natW, h: natH,
        alt: img.getAttribute('alt') || img.getAttribute('title') || '',
        from: 'img',
        el: img
      });
      if (!item) return;
      if (!item.preview) item.preview = preview;
      if (item.w === 0 && natW > 0) { item.w = natW; item.h = natH; }
      if (!item.el) item.el = img;
    });

    /* ---- 3.2 <picture><source> ---- */
    document.querySelectorAll('picture source[srcset]').forEach(function (src) {
      var best = '';
      var bestW = 0;
      parseSrcset(src.getAttribute('srcset')).forEach(function (c) {
        if (c.w > bestW) { bestW = c.w; best = c.url; }
      });
      var abs = absUrl(best);
      if (abs && !isPlaceholder(abs)) {
        var it = add(abs, { from: 'picture' });
        if (it) stats.total = stats.total;
      }
    });

    /* ---- 3.3 直链图片的 <a> ---- */
    document.querySelectorAll('a[href]').forEach(function (a) {
      if (isOurNode(a)) return;
      if (a.querySelector('img')) return; // 已由 img 分支覆盖
      var href = absUrl(a.getAttribute('href'));
      if (!href || /^data:|^blob:/i.test(href)) return;
      if (!IMG_EXT_RE.test(href)) return;
      var it = add(href, { from: 'link', alt: (a.textContent || '').trim().slice(0, 60) });
      if (it) stats.link += 1;
    });

    /* ---- 3.4 CSS 背景图 ---- */
    try {
      var nodes = document.body ? document.body.querySelectorAll('*') : [];
      var limit = Math.min(nodes.length, 5000);
      for (var n = 0; n < limit; n++) {
        var el = nodes[n];
        var tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'NOSCRIPT') continue;
        if (isOurNode(el)) continue;
        var bg = '';
        try { bg = getComputedStyle(el).backgroundImage; } catch (e) { continue; }
        if (!bg || bg === 'none' || bg.indexOf('url(') < 0) continue;
        var re = /url\(\s*(['"]?)(.*?)\1\s*\)/g;
        var m;
        while ((m = re.exec(bg))) {
          var u = m[2];
          if (!u || /^data:/i.test(u)) continue;
          var added = add(u, { from: 'background', el: el });
          if (added) stats.background++;
        }
      }
    } catch (e) { /* ignore */ }

    /* ---- 3.5 页面级元信息 ---- */
    var metaSelectors = [
      'meta[property="og:image"]', 'meta[property="og:image:secure_url"]',
      'meta[property="og:image:url"]', 'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]', 'link[rel="image_src"]',
      'meta[itemprop="image"]', 'meta[name="thumbnail"]'
    ];
    metaSelectors.forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (node) {
        var v = node.getAttribute('content') || node.getAttribute('href');
        var it = add(v, { from: 'meta' });
        if (it) stats.meta += 1;
      });
    });

    /* ---- 3.6 当前页面本身就是一张图 ---- */
    if (/^image\//i.test(document.contentType || '')) {
      add(location.href, { from: 'page' });
    }

    var items = Array.from(seen.values());
    stats.total = items.length;
    return { items: items, stats: stats };
  }

  /* ============================================================
   * 4. 尺寸探测
   * ============================================================ */

  function probeSize(url, timeoutMs) {
    return new Promise(function (resolve) {
      var img = new Image();
      var settled = false;
      var timer = setTimeout(function () { done(null); }, timeoutMs || 12000);
      function done(v) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.onload = img.onerror = null;
        resolve(v);
      }
      img.onload = function () {
        var w = img.naturalWidth || 0;
        var h = img.naturalHeight || 0;
        done(w && h ? { w: w, h: h } : null);
      };
      img.onerror = function () { done(null); };
      img.decoding = 'async';
      try { img.src = url; } catch (e) { done(null); }
    });
  }

  /* ============================================================
   * 5. 广告 / 细长判定
   * ============================================================ */

  var CONTAINER_AD_RE = /(?:^|[\s_-])(?:ads?|adv|advert|adsbygoogle|adslot|ad-slot|adunit|ad-unit|adbox|ad-box|adframe|banner|sponsor|promo|recommend-ad|gg-?ad)(?:[\s_-]|$)/i;

  function analyzeItem(it, settings) {
    var reasons = [];
    var score = 0;

    /* 5.1 图床域名 */
    var u = safeURL(it.url);
    if (u) {
      var host = u.hostname.toLowerCase();
      for (var i = 0; i < AD_HOST_SUFFIXES.length; i++) {
        var h = AD_HOST_SUFFIXES[i];
        if (host === h || host.slice(-(h.length + 1)) === '.' + h) {
          score += 65;
          reasons.push('广告联盟图床 · ' + h);
          break;
        }
      }
      var pm = AD_PATH_RE.exec(u.pathname);
      if (pm) {
        score += 40;
        reasons.push('链接路径含「' + pm[0].replace(/[\/._-]/g, ' ').replace(/\s+/g, ' ').trim() + '」');
      }
    }

    /* 5.2 尺寸与比例 */
    it.tall = false;
    it.tiny = false;
    it.ratio = 0;
    if (it.w > 0 && it.h > 0) {
      it.ratio = it.w / it.h;
      var longest = Math.max(it.ratio, 1 / it.ratio);
      if (longest >= settings.ratio) {
        it.tall = true;
        score += Math.min(48, 18 + (longest - settings.ratio) * 10);
        reasons.push('细长 ' + fmtRatio(longest) + '（横幅/装饰条特征）');
      }
      var pair = null;
      for (var k = 0; k < AD_SIZE_PAIRS.length; k++) {
        var p = AD_SIZE_PAIRS[k];
        if (Math.abs(it.w - p[0]) <= 2 && Math.abs(it.h - p[1]) <= 2) { pair = p; break; }
      }
      if (pair) {
        score += 22;
        reasons.push('尺寸 ' + pair[0] + '×' + pair[1] + '，典型广告位');
      }
      if (it.w <= settings.tiny || it.h <= settings.tiny) {
        it.tiny = true;
        if (it.w <= 32 && it.h <= 32) score += 6;
      }
    }

    /* 5.3 alt 文案 */
    if (it.alt && /广告|赞助|推广|advert|sponsor|promo|ads?\b/i.test(it.alt)) {
      score += 34;
      reasons.push('alt 文案标注为广告');
    }

    /* 5.4 所在容器 class/id */
    if (it.el && it.el.parentElement) {
      var node = it.el.parentElement;
      var depth = 0;
      while (node && depth < 5) {
        var cls = typeof node.className === 'string' ? node.className : (node.className && node.className.baseVal) || '';
        var token = (node.id || '') + ' ' + cls;
        if (CONTAINER_AD_RE.test(token)) {
          score += 26;
          reasons.push('所在容器标记为广告位');
          break;
        }
        node = node.parentElement;
        depth += 1;
      }
    }

    it.adScore = Math.min(100, Math.round(score));
    it.adReasons = reasons;
    it.ad = it.adScore >= 40;
    return it;
  }

  /* ============================================================
   * 6. ZIP（store 模式，无外部依赖）
   * ============================================================ */

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(d) {
    return {
      time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((Math.floor(d.getSeconds() / 2)) & 31),
      date: (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31)
    };
  }

  /* files: [{ name:String, data:Uint8Array }] → Uint8Array */
  function buildZip(files) {
    var enc = new TextEncoder();
    var parts = [];
    var central = [];
    var offset = 0;
    var dt = dosDateTime(new Date());

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var nameBytes = enc.encode(f.name);
      var data = f.data;
      var crc = crc32(data);

      var local = new Uint8Array(30 + nameBytes.length);
      var ldv = new DataView(local.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, 0x0800, true);   // UTF-8 文件名
      ldv.setUint16(8, 0, true);        // 0 = store
      ldv.setUint16(10, dt.time, true);
      ldv.setUint16(12, dt.date, true);
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, data.length, true);
      ldv.setUint32(22, data.length, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      parts.push(local);
      parts.push(data);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cdv = new DataView(cd.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, dt.time, true);
      cdv.setUint16(14, dt.date, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, data.length, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + data.length;
    }

    var centralSize = 0;
    for (var c = 0; c < central.length; c++) centralSize += central[c].length;

    var end = new Uint8Array(22);
    var edv = new DataView(end.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, files.length, true);
    edv.setUint16(10, files.length, true);
    edv.setUint32(12, centralSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);

    var all = parts.concat(central, [end]);
    var total = 0;
    for (var a = 0; a < all.length; a++) total += all[a].length;

    var out = new Uint8Array(total);
    var pos = 0;
    for (var b = 0; b < all.length; b++) {
      out.set(all[b], pos);
      pos += all[b].length;
    }
    return out;
  }

  /* ============================================================
   * 7. 取图（多级降级）
   * ============================================================ */

  function bufferFromDataUrl(u) {
    var m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(u);
    if (!m) return null;
    var mime = (m[1] || 'image/png').toLowerCase();
    try {
      if (m[2]) {
        var bin = atob(m[3].replace(/\s/g, ''));
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return { data: arr, mime: mime };
      }
      var txt = decodeURIComponent(m[3]);
      return { data: new TextEncoder().encode(txt), mime: mime };
    } catch (e) { return null; }
  }

  function mimeFromHeaders(headers) {
    if (!headers) return '';
    var m = /content-type:\s*([^\r\n;]+)/i.exec(headers);
    return m ? m[1].trim().toLowerCase() : '';
  }

  function gmGet(url) {
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: 'GET',
        url: url,
        responseType: 'arraybuffer',
        timeout: 30000,
        headers: { 'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
        onload: function (res) { resolve(res); },
        onerror: function () { reject(new Error('网络错误')); },
        ontimeout: function () { reject(new Error('超时')); },
        onabort: function () { reject(new Error('已中止')); }
      });
    });
  }

  function loadImageElement(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片无法解码')); };
      setTimeout(function () { reject(new Error('超时')); }, 20000);
      img.src = url;
    });
  }

  /* 返回 { data: Uint8Array, mime: String } */
  function fetchImage(url, signal) {
    if (signal && signal.aborted) return Promise.reject(new Error('已取消'));
    if (/^data:/i.test(url)) {
      var d = bufferFromDataUrl(url);
      if (d) return Promise.resolve(d);
      return Promise.reject(new Error('无法解析 data URI'));
    }

    /* 1) GM_xmlhttpRequest：绕过 CORS，速度与成功率最高 */
    if (hasGM.xhr) {
      return gmGet(url).then(function (res) {
        var ok = (res.status >= 200 && res.status < 300) || res.status === 0 || res.status === 304;
        var buf = res.response;
        if (ok && buf && typeof buf.byteLength === 'number' && buf.byteLength > 0) {
          var u8 = (buf instanceof Uint8Array) ? buf : new Uint8Array(buf);
          return { data: u8, mime: mimeFromHeaders(res.responseHeaders) };
        }
        throw new Error('HTTP ' + res.status);
      }).catch(function () { return fetchLevel2(url, signal); });
    }
    return fetchLevel2(url, signal);
  }

  function fetchLevel2(url, signal) {
    /* 2) 普通 fetch（带 cookie，有些图床走同源签名） */
    return fetch(url, { credentials: 'include', referrerPolicy: 'no-referrer-when-downgrade', signal: signal })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer().then(function (ab) {
          if (!ab || !ab.byteLength) throw new Error('空响应');
          return { data: new Uint8Array(ab), mime: (r.headers.get('content-type') || '').toLowerCase() };
        });
      })
      .catch(function () { return fetchLevel3(url); });
  }

  function fetchLevel3(url) {
    /* 3) <img> + canvas（借用页面自身的 Referer / Cookie 取已加载成功的图） */
    return loadImageElement(url).then(function (img) {
      var w = img.naturalWidth;
      var h = img.naturalHeight;
      if (!w || !h) throw new Error('尺寸为空');
      if (w * h > 80 * 1000 * 1000) throw new Error('图片过大，无法经 canvas 导出');
      var canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return new Promise(function (resolve, reject) {
        try {
          canvas.toBlob(function (blob) {
            if (!blob || !blob.size) { reject(new Error('canvas 导出失败')); return; }
            blob.arrayBuffer().then(function (ab) {
              resolve({ data: new Uint8Array(ab), mime: blob.type || 'image/png' });
            }, reject);
          }, 'image/png');
        } catch (e) {
          reject(new Error('图片跨域且未开放 CORS，无法读取像素'));
        }
      });
    });
  }

  /* 把取回的图片数据转成目标格式：orig 原样返回；jpg/png 用 canvas 重编码。
     返回 { data, mime, converted, failed }；转换失败时 failed=true，调用方按原图保存。 */
  function convertImage(data, mime, fmt) {
    var cur = String(mime || '').split(';')[0].trim().toLowerCase();
    var base = { data: data, mime: cur || 'application/octet-stream', converted: false, failed: false };
    if (!fmt || fmt === 'orig') return Promise.resolve(base);
    var target = fmt === 'jpg' ? 'image/jpeg' : 'image/png';
    if (cur === target) return Promise.resolve(base);

    var blob = new Blob([data], { type: cur || 'application/octet-stream' });

    function encode(src, w, h) {
      var canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d');
      if (!ctx) return Promise.reject(new Error('canvas 不可用'));
      /* JPEG 没有透明通道：先铺白底，避免透明区域变黑 */
      if (target === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(src, 0, 0, w, h);
      return new Promise(function (resolve, reject) {
        canvas.toBlob(function (b) {
          if (!b) return reject(new Error('编码失败'));
          b.arrayBuffer().then(function (buf) {
            resolve({ data: new Uint8Array(buf), mime: target, converted: true, failed: false });
          })['catch'](reject);
        }, target, 0.92);
      });
    }

    function viaImage() {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      return new Promise(function (resolve, reject) {
        img.onload = function () {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          URL.revokeObjectURL(url);
          if (!w || !h) return reject(new Error('尺寸未知'));
          encode(img, w, h).then(resolve, reject);
        };
        img.onerror = function () {
          URL.revokeObjectURL(url);
          reject(new Error('解码失败'));
        };
        img.src = url;
      });
    }

    var run = (typeof createImageBitmap === 'function')
      ? createImageBitmap(blob).then(function (bmp) {
          return encode(bmp, bmp.width, bmp.height);
        }, viaImage)
      : viaImage();

    return run['catch'](function () {
      return { data: data, mime: cur || 'application/octet-stream', converted: false, failed: true };
    });
  }

  function saveBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () {
      a.remove();
      URL.revokeObjectURL(url);
    }, 4000);
  }/* ============================================================
   * 8. 图标
   * ============================================================ */

  function svg(path, extra) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      path + (extra || '') + '</svg>';
  }

  var ICON = {
    logo: svg('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-4.2-4.2L7 20.6"/>'),
    search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
    refresh: svg('<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4.5V11h-6.3"/>'),
    gear: svg('<circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    check: svg('<path d="M20 6L9 17l-5-5"/>', ' stroke-width="3"'),
    eye: svg('<path d="M2.2 12S5.7 5.5 12 5.5 21.8 12 21.8 12 18.3 18.5 12 18.5 2.2 12 2.2 12z"/><circle cx="12" cy="12" r="2.8"/>'),
    ext: svg('<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M19 14v5a1.5 1.5 0 01-1.5 1.5H5.5A1.5 1.5 0 014 19V6.5A1.5 1.5 0 015.5 5H10"/>'),
    shield: svg('<path d="M12 3l7.5 3v5.6c0 4.5-3.1 7.6-7.5 9.4-4.4-1.8-7.5-4.9-7.5-9.4V6z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
    link: svg('<path d="M10.5 13.5a4 4 0 005.7 0l2.6-2.6a4 4 0 00-5.7-5.7L11.7 6.6"/><path d="M13.5 10.5a4 4 0 00-5.7 0L5.2 13a4 4 0 005.7 5.7l1.4-1.4"/>'),
    alert: svg('<path d="M12 4.5L21 19.5H3z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".4" fill="currentColor"/>'),
    download: svg('<path d="M12 3.5v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>'),
    trash: svg('<path d="M4 6.5h16"/><path d="M9.5 6.5V4.8A1.3 1.3 0 0110.8 3.5h2.4a1.3 1.3 0 011.3 1.3v1.7"/><path d="M6.5 6.5l.8 12.2a1.5 1.5 0 001.5 1.4h6.4a1.5 1.5 0 001.5-1.4l.8-12.2"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    zoom: svg('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/><path d="M8.5 11h5M11 8.5v5"/>'),
    image: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 15.5l-4.6-4.6L6.5 20"/>'),
    zip: svg('<rect x="3.2" y="3.2" width="17.6" height="17.6" rx="3"/><path d="M12 6.5v8.6"/><path d="M9.7 8.6h2.1M12.1 10.9h2.1M9.7 13.2h2.1"/><path d="M10.3 15.4h3.4l-1.7 2.6z"/>'),
    folder: svg('<path d="M3 7.6A1.6 1.6 0 014.6 6h3.9l2 2.2h8.9A1.6 1.6 0 0121 9.8v8.6a1.6 1.6 0 01-1.6 1.6H4.6A1.6 1.6 0 013 18.4z"/>')
  };

  /* ============================================================
   * 9. 样式
   * ============================================================ */

  var CSS = [
    '*,*::before,*::after{box-sizing:border-box}',
    ':host{all:initial}',
    '.igg-stage{position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:block;',
    'font:13px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;',
    'color:#e9ecf2;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}',
    '.host svg{display:block}',

    /* ---------- 悬浮入口 ---------- */
    '.fab{position:fixed;right:22px;bottom:22px;width:50px;height:50px;border-radius:16px;border:none;cursor:pointer;',
    'background:linear-gradient(135deg,#5b8def,#8b6ef2);color:#fff;display:grid;place-items:center;pointer-events:auto;',
    'box-shadow:0 10px 28px rgba(91,141,239,.45),0 2px 6px rgba(0,0,0,.4);transition:transform .18s cubic-bezier(.2,.8,.3,1),box-shadow .18s;}',
    '.fab:hover{transform:translateY(-3px) scale(1.05);box-shadow:0 14px 34px rgba(91,141,239,.55)}',
    '.fab:active{transform:scale(.96)}',
    '.fab .badgebar{position:absolute;top:6px;right:6px;min-width:16px;height:16px;padding:0 4px;border-radius:99px;',
    'background:#ff5f57;color:#fff;font-size:10px;line-height:16px;text-align:center;font-weight:700;display:none}',

    /* ---------- 面板 ---------- */
    '.panel{position:fixed;inset:0;display:none;flex-direction:column;pointer-events:auto;',
    'background:radial-gradient(1200px 600px at 15% -10%,rgba(91,141,239,.13),transparent 60%),',
    'radial-gradient(900px 500px at 95% 0%,rgba(139,110,242,.12),transparent 55%),#0a0c11;}',
    '.panel.open{display:flex;animation:iggIn .16s ease-out}',
    '@keyframes iggIn{from{opacity:0}to{opacity:1}}',

    /* ---------- 头部 ---------- */
    '.head{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:11px 16px;',
    'border-bottom:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.022)}',
    '.logo{flex:0 0 auto;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;color:#fff;',
    'background:linear-gradient(135deg,#5b8def,#8b6ef2);box-shadow:0 4px 14px rgba(91,141,239,.4)}',
    '.titles{flex:0 0 auto;min-width:0;max-width:240px}',
    '.title{font-size:14.5px;font-weight:650;letter-spacing:.2px;display:flex;align-items:center;gap:6px;white-space:nowrap}',
    '.ver{font-size:10px;font-weight:600;color:#7b8496;border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:0 4px;line-height:15px}',
    '.sub{font-size:11px;color:#858e9f;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.search{flex:1 1 200px;min-width:120px;max-width:320px;position:relative;display:flex;align-items:center}',
    '.search .ico{position:absolute;left:10px;color:#6b7485;pointer-events:none}',
    '.search input{width:100%;height:32px;border-radius:9px;border:1px solid rgba(255,255,255,.1);',
    'background:rgba(255,255,255,.045);color:#e9ecf2;padding:0 10px 0 32px;font:inherit;font-size:12.5px;outline:none;transition:.15s}',
    '.search input::placeholder{color:#646d7e}',
    '.search input:focus{border-color:rgba(91,141,239,.8);background:rgba(91,141,239,.1);box-shadow:0 0 0 3px rgba(91,141,239,.14)}',
    '.spacer{flex:1 1 auto}',
    '.btn{flex:0 0 auto;height:32px;padding:0 11px;border-radius:9px;border:1px solid rgba(255,255,255,.11);',
    'background:rgba(255,255,255,.05);color:#ccd3e0;font:inherit;font-size:12.5px;cursor:pointer;',
    'display:inline-flex;align-items:center;gap:6px;transition:.15s;white-space:nowrap;user-select:none}',
    '.btn:hover{background:rgba(255,255,255,.1);color:#fff;border-color:rgba(255,255,255,.2)}',
    '.btn:active{transform:translateY(1px)}',
    '.btn.icon{padding:0;width:32px;justify-content:center;color:#9aa3b5}',
    '.btn.icon:hover{color:#fff}',
    '.btn.primary{background:linear-gradient(135deg,#5b8def,#7a6ef2);border-color:transparent;color:#fff;font-weight:600;',
    'box-shadow:0 4px 14px rgba(91,141,239,.35)}',
    '.btn.primary:hover{transform:translateY(-1px);box-shadow:0 7px 20px rgba(91,141,239,.5)}',
    '.btn.primary:disabled{opacity:.42;cursor:not-allowed;transform:none;box-shadow:none}',
    '.btn.danger{border-color:rgba(255,95,87,.35);color:#ffb0aa}',
    '.btn.danger:hover{background:rgba(255,95,87,.14);border-color:rgba(255,95,87,.6);color:#fff}',

    /* ---------- 筛选条 ---------- */
    '.filters{flex:0 0 auto;display:flex;align-items:center;gap:7px;padding:9px 16px;overflow-x:auto;',
    'border-bottom:1px solid rgba(255,255,255,.055);scrollbar-width:none}',
    '.filters::-webkit-scrollbar{display:none}',
    '.chip{flex:0 0 auto;height:27px;padding:0 11px;border-radius:99px;border:1px solid rgba(255,255,255,.1);',
    'background:rgba(255,255,255,.035);color:#98a1b2;font:inherit;font-size:12px;cursor:pointer;',
    'display:inline-flex;align-items:center;gap:6px;transition:.15s;white-space:nowrap}',
    '.chip:hover{background:rgba(255,255,255,.08);color:#dfe4ee}',
    '.chip[aria-pressed="true"]{background:rgba(91,141,239,.18);border-color:rgba(91,141,239,.6);color:#bed2ff;font-weight:600}',
    '.chip .n{font-size:11px;color:#7c8595;font-variant-numeric:tabular-nums}',
    '.chip[aria-pressed="true"] .n{color:#9db8ff}',
    '.chip.clear{color:#ffb0aa;border-color:rgba(255,95,87,.32)}',
    '.chip.clear:hover{background:rgba(255,95,87,.15);border-color:rgba(255,95,87,.55);color:#fff}',
    '.chip.ad[aria-pressed="true"]{background:rgba(255,110,90,.16);border-color:rgba(255,110,90,.55);color:#ffbfb6}',
    '.chip.ad[aria-pressed="true"] .n{color:#ffa89b}',
    '.chip.tall[aria-pressed="true"]{background:rgba(255,190,90,.14);border-color:rgba(255,190,90,.5);color:#ffdda6}',
    '.fdiv{flex:0 0 auto;width:1px;height:18px;background:rgba(255,255,255,.1);margin:0 3px}',
    '.sortsel{flex:0 0 auto;height:27px;border-radius:8px;border:1px solid rgba(255,255,255,.1);',
    'background:rgba(255,255,255,.04);color:#a8b1c2;font:inherit;font-size:12px;padding:0 6px;outline:none;cursor:pointer;margin-left:auto}',
    '.sortsel option{background:#12161d;color:#e9ecf2}',

    /* ---------- 分栏（按宽高比归类摆放） ---------- */
    '.grid{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:14px 16px 28px;display:block}',
    '.lanes{display:block}',
    '.lane{margin:0 0 20px}',
    '.lane:last-child{margin-bottom:4px}',
    '.lane-hd{display:flex;align-items:center;gap:8px;margin:0 2px 10px;font-size:11.5px;line-height:1;color:#8b93a4;white-space:nowrap}',
    '.lane-hd .tag{font-weight:700;color:#c3cbd9}',
    '.lane-hd .rg{font-size:10.5px;color:#6c7686;padding:3px 6px;border-radius:6px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.06)}',
    '.lane-hd .cnt{color:#7d8698;font-size:11px}',
    '.lane-hd::after{content:"";flex:1 1 auto;height:1px;background:linear-gradient(90deg,rgba(255,255,255,.12),rgba(255,255,255,0))}',
    '.lane-grid{display:grid;gap:10px;align-items:start;grid-template-columns:repeat(auto-fill,minmax(var(--lw,150px),1fr))}',
    '.lane-grid .thumb{height:auto;display:grid;place-items:center}',
    '.lane-grid .thumb img{width:auto;max-width:100%;height:auto;max-height:none}',
    '.grid::-webkit-scrollbar{width:11px}',
    '.grid::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:99px;border:3px solid transparent;background-clip:padding-box}',
    '.grid::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.26);background-clip:padding-box}',
    '.grid::-webkit-scrollbar-track{background:transparent}',

    '.card{position:relative;border-radius:13px;background:#12161e;border:1px solid rgba(255,255,255,.075);',
        'overflow:hidden;transition:transform .17s cubic-bezier(.2,.8,.3,1),border-color .17s,box-shadow .17s;',
    'animation:cardIn .22s ease-out both}',
    '@keyframes cardIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
    '.card:hover{transform:translateY(-3px);border-color:rgba(255,255,255,.17);box-shadow:0 12px 28px rgba(0,0,0,.45)}',
    '.card.sel{border-color:#5b8def;box-shadow:0 0 0 1px #5b8def,0 10px 26px rgba(91,141,239,.22)}',
    '.card.blocked{opacity:.55}',
    '.card.blocked:hover{opacity:.85}',
    '.card.failed{border-color:rgba(255,95,87,.4)}',

    '.thumb{position:relative;height:170px;display:grid;place-items:center;overflow:hidden;cursor:zoom-in;',
    'background-color:#0d1016;background-position:center;background-repeat:no-repeat}',
    /* 无图时的棋盘格（有图时用内联多层背景 + cover，互不干扰） */
    '.thumb.ph{background-image:repeating-conic-gradient(rgba(255,255,255,.042) 0% 25%,transparent 0% 50%);background-size:13px 13px}',
    '.thumb img{position:relative;z-index:1;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;transition:transform .2s}',
    '.card:hover .thumb img{transform:scale(1.03)}',
    '.thumb .err{position:absolute;inset:0;display:grid;place-items:center;gap:6px;color:#6c7686;font-size:11px;text-align:center;padding:8px}',

    '.badges{position:absolute;top:7px;left:7px;display:flex;flex-direction:column;gap:4px;align-items:flex-start;pointer-events:none;max-width:70%}',
    '.badge{display:inline-flex;align-items:center;gap:3px;font-size:10.5px;line-height:1;padding:4px 6px;border-radius:6px;',
    'background:rgba(8,10,15,.8);border:1px solid rgba(255,255,255,.14);color:#cdd4e2;font-weight:600;',
    '-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}',
    '.badge.ad{background:rgba(74,20,15,.85);border-color:rgba(255,110,90,.55);color:#ffb4a8}',
    '.badge.tall{background:rgba(66,44,8,.85);border-color:rgba(255,190,90,.5);color:#ffd79a}',
    '.badge.blocked{background:rgba(60,22,40,.85);border-color:rgba(226,110,180,.45);color:#ffb6dd}',
    '.badge.small{color:#a9b2c3}',
    '.badge.more{color:#9aa3b5;background:rgba(8,10,15,.6)}',
    '.bmenu{position:fixed;z-index:70;width:248px;padding:6px;border-radius:12px;box-sizing:border-box;',
    'background:rgba(17,21,29,.97);border:1px solid rgba(255,255,255,.14);box-shadow:0 18px 44px rgba(0,0,0,.58);',
    '-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);animation:cardIn .12s ease-out both}',
    '.bmenu-h{font-size:10.5px;color:#7d8698;padding:5px 8px 7px}',
    '.bmenu button{display:block;width:100%;text-align:left;padding:7px 9px;border:0;border-radius:8px;background:transparent;color:#dbe2ee;font:inherit;font-size:12px;cursor:pointer}',
    '.bmenu button:hover{background:rgba(255,255,255,.09)}',
    '.bmenu button b{font-weight:600}',
    '.bmenu button span{display:block;font-size:10.5px;color:#7d8698;margin-top:2px;word-break:break-all}',
    '.badge.fail{background:rgba(70,16,16,.85);border-color:rgba(255,95,87,.5);color:#ffada6}',
    '.badge svg{width:11px;height:11px}',

    '.check{position:absolute;top:7px;right:7px;width:20px;height:20px;border-radius:6px;padding:0;border:1.5px solid rgba(255,255,255,.42);',
    'background:rgba(8,10,15,.5);color:#fff;display:grid;place-items:center;cursor:pointer;transition:.15s;',
    '-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}',
    '.check::after{content:"";position:absolute;inset:-6px}',
    '.check svg{opacity:0;transform:scale(.5);transition:.15s}',
    '.check:hover{border-color:#fff;background:rgba(91,141,239,.35)}',
    '.card.sel .check{background:rgba(91,141,239,.95);border-color:rgba(255,255,255,.38);box-shadow:0 2px 6px rgba(91,141,239,.45)}',
    '.card.sel .check svg{opacity:1;transform:scale(1)}',

    '.tools{position:absolute;left:0;right:0;bottom:0;display:flex;gap:6px;justify-content:center;padding:9px 8px 8px;',
    'background:linear-gradient(0deg,rgba(6,8,12,.94),rgba(6,8,12,.55) 55%,transparent);',
    'opacity:0;transform:translateY(8px);transition:.18s}',
    '.card:hover .tools,.card.sel .tools{opacity:1;transform:none}',
    '.t{width:27px;height:27px;border-radius:8px;padding:0;border:1px solid rgba(255,255,255,.16);',
    'background:rgba(22,26,35,.92);color:#cfd6e3;display:grid;place-items:center;cursor:pointer;transition:.14s}',
    '.t:hover{background:#5b8def;border-color:#5b8def;color:#fff;transform:translateY(-1px)}',
    '.t.hot:hover{background:#e2564b;border-color:#e2564b}',

    '.meta{padding:8px 9px 9px;border-top:1px solid rgba(255,255,255,.05);background:rgba(255,255,255,.012)}',
    '.dim{display:flex;align-items:baseline;gap:5px;font-size:11.5px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}',
    '.dim b{color:#dbe1ec;font-weight:600}',
    '.dim .r{color:#6f7889;font-size:10.5px}',
    '.dim .mb{margin-left:auto;color:#6f7889;font-size:10.5px}',
    '.dim .unknown{color:#5f6878;font-size:11px}',
    '.host{font-size:10.5px;color:#727b8c;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}',

    /* ---------- 空状态 ---------- */
    '.empty{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;',
    'padding:70px 20px;color:#6f7889;text-align:center}',
    '.empty .big{width:64px;height:64px;border-radius:18px;display:grid;place-items:center;',
    'background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);color:#5d6675}',
    '.empty h3{margin:4px 0 0;font-size:14px;font-weight:600;color:#aeb6c5}',
    '.empty p{margin:0;font-size:12px;max-width:340px;line-height:1.6}',

    /* ---------- 底部 ---------- */
    '.foot{flex:0 0 auto;display:flex;align-items:center;gap:14px;padding:9px 16px;',
    'border-top:1px solid rgba(255,255,255,.07);background:rgba(10,12,17,.9)}',
    '.stat{font-size:11.5px;color:#858e9f;white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.stat b{color:#dfe4ee;font-weight:600}',
    '.keys{margin-left:auto;font-size:11px;color:#5f6878;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.keys kbd{font:inherit;font-size:10.5px;border:1px solid rgba(255,255,255,.14);border-radius:4px;padding:0 4px;color:#8d96a6}',
    '.prog{display:none;align-items:center;gap:9px;flex:1 1 auto;min-width:0}',
    '.prog.on{display:flex}',
    '.bar{position:relative;flex:1 1 auto;height:6px;border-radius:99px;background:rgba(255,255,255,.09);overflow:hidden}',
    '.bar i{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:99px;',
    'background:linear-gradient(90deg,#5b8def,#a06ef2);transition:width .25s ease}',
    '.ptxt{font-size:11.5px;color:#a3abb9;white-space:nowrap;font-variant-numeric:tabular-nums}',

    /* ---------- 灯箱 ---------- */
    '.lb{position:absolute;inset:0;display:none;flex-direction:column;background:rgba(5,7,10,.95);z-index:20}',
    '.lb.on{display:flex}',
    '.lb-top{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:11px 16px;border-bottom:1px solid rgba(255,255,255,.07)}',
    '.lb-title{font-size:12px;color:#b9c1cf;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lb-body{flex:1 1 auto;min-height:0;display:grid;place-items:center;padding:16px;position:relative}',
    '.lb-body img{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;',
    'box-shadow:0 24px 70px rgba(0,0,0,.7);background:#0d1016}',
    '.lb-nav{position:absolute;top:50%;transform:translateY(-50%);width:40px;height:40px;border-radius:50%;',
    'border:1px solid rgba(255,255,255,.16);background:rgba(16,20,27,.85);color:#dbe1ec;display:grid;place-items:center;cursor:pointer;transition:.15s}',
    '.lb-nav:hover{background:#5b8def;border-color:#5b8def;color:#fff}',
    '.lb-nav.prev{left:16px}.lb-nav.next{right:16px}',
    '.lb-info{flex:0 0 auto;padding:10px 16px 14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;',
    'border-top:1px solid rgba(255,255,255,.07);font-size:11.5px;color:#8b94a5}',
    '.lb-info .u{flex:1 1 260px;min-width:0;color:#7d8697;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}',

    /* ---------- 抽屉 ---------- */
    '.drawer{position:absolute;top:0;right:0;bottom:0;width:344px;max-width:90vw;display:flex;flex-direction:column;',
    'background:#0d1119;border-left:1px solid rgba(255,255,255,.09);z-index:30;',
    'transform:translateX(101%);transition:transform .24s cubic-bezier(.22,.72,.28,1);box-shadow:-20px 0 50px rgba(0,0,0,.5)}',
    '.drawer.open{transform:none}',
    '.drawer-head{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:13px 16px;border-bottom:1px solid rgba(255,255,255,.08)}',
    '.drawer-head h2{margin:0;font-size:13.5px;font-weight:650;flex:1}',
    '.drawer-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px 22px;display:flex;flex-direction:column;gap:18px}',
    '.drawer-body::-webkit-scrollbar{width:10px}',
    '.drawer-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.13);border-radius:99px;border:3px solid transparent;background-clip:padding-box}',
    '.group{display:flex;flex-direction:column;gap:9px}',
    '.group>h4{margin:0;font-size:11px;letter-spacing:.4px;text-transform:uppercase;color:#6d7687;font-weight:650}',
    '.row{display:flex;align-items:center;gap:9px;font-size:12.5px;color:#b7bfcd}',
    '.row label{flex:1 1 auto;min-width:0}',
    '.row .val{font-size:12px;color:#8fa8ff;font-variant-numeric:tabular-nums;min-width:44px;text-align:right}',
    '.num{width:74px;height:29px;border-radius:7px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);',
    'color:#e9ecf2;font:inherit;font-size:12.5px;padding:0 8px;outline:none}',
    '.num:focus{border-color:rgba(91,141,239,.8)}',
    '.pick{height:29px;border-radius:7px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);',
    'color:#dbe1ec;font:inherit;font-size:12.5px;padding:0 6px;outline:none;cursor:pointer;min-width:132px}',
    '.pick option{background:#12161d;color:#e9ecf2}',
    'input[type=range]{-webkit-appearance:none;appearance:none;flex:1 1 auto;height:4px;border-radius:99px;',
    'background:rgba(255,255,255,.15);outline:none}',
    'input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;',
    'background:linear-gradient(135deg,#5b8def,#8b6ef2);cursor:pointer;box-shadow:0 2px 8px rgba(91,141,239,.6)}',
    '.sw{position:relative;width:36px;height:20px;border-radius:99px;background:rgba(255,255,255,.14);cursor:pointer;transition:.18s;flex:0 0 auto}',
    '.sw::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:.18s}',
    '.sw[aria-checked="true"]{background:linear-gradient(135deg,#5b8def,#7a6ef2)}',
    '.sw[aria-checked="true"]::after{transform:translateX(16px)}',
    '.bl{display:flex;flex-direction:column;gap:7px;max-height:210px;overflow-y:auto}',
    '.bl::-webkit-scrollbar{width:8px}',
    '.bl::-webkit-scrollbar-thumb{background:rgba(255,255,255,.13);border-radius:99px}',
    '.bl-item{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:8px;background:rgba(255,255,255,.035);',
    'border:1px solid rgba(255,255,255,.07);font-size:11.5px;color:#b3bbc9}',
    '.bl-item .k{flex:0 0 auto;font-size:9.5px;padding:1px 5px;border-radius:4px;border:1px solid rgba(255,255,255,.14);color:#8b94a5;text-transform:uppercase}',
    '.bl-item .l{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Menlo,monospace}',
    '.bl-item button{flex:0 0 auto;width:22px;height:22px;border-radius:6px;border:1px solid rgba(255,255,255,.1);',
    'background:transparent;color:#8b94a5;cursor:pointer;display:grid;place-items:center;padding:0;transition:.14s}',
    '.bl-item button:hover{color:#ff9d95;border-color:rgba(255,95,87,.5);background:rgba(255,95,87,.12)}',
    '.addrow{display:flex;gap:7px}',
    '.addrow input{flex:1 1 auto;min-width:0;height:30px;border-radius:7px;border:1px solid rgba(255,255,255,.12);',
    'background:rgba(255,255,255,.05);color:#e9ecf2;font:inherit;font-size:12px;padding:0 9px;outline:none}',
    '.addrow input:focus{border-color:rgba(91,141,239,.8)}',
    '.note{font-size:11px;color:#666f80;line-height:1.6}',
    '.note code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:#9aa3b5;',
    'background:rgba(255,255,255,.06);border-radius:3px;padding:0 3px}',
    '.tpl{width:100%;height:31px;border-radius:7px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);',
    'color:#e9ecf2;font:inherit;font-size:12px;padding:0 9px;outline:none;',
    'font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
    '.tpl:focus{border-color:rgba(91,141,239,.85);background:rgba(91,141,239,.1)}',
    '.name-preview{display:flex;flex-direction:column;gap:5px;padding:8px 9px;border-radius:8px;min-height:34px;',
    'background:rgba(255,255,255,.028);border:1px dashed rgba(255,255,255,.13)}',
    '.np-row{display:flex;gap:7px;font-size:11.5px;color:#a8b1c2;white-space:nowrap;overflow:hidden;',
    'font-family:ui-monospace,Menlo,monospace}',
    '.np-row .np-i{flex:0 0 14px;color:#5b6474;text-align:right}',
    '.np-row .np-n{overflow:hidden;text-overflow:ellipsis}',
    '.hint{font-size:11.5px;color:#7d8697}',
    '.hint.ok{color:#79d6a4}',
    '.hint.no{color:#ffb0aa}',
    '.hr{height:1px;background:rgba(255,255,255,.07);margin:2px 0}',

    /* ---------- toast ---------- */
    '.toast{position:absolute;left:50%;bottom:64px;transform:translate(-50%,14px);display:flex;align-items:center;gap:10px;',
    'max-width:min(92vw,520px);padding:10px 14px;border-radius:11px;background:#1b2029;border:1px solid rgba(255,255,255,.13);',
    'color:#dfe4ee;font-size:12.5px;box-shadow:0 14px 40px rgba(0,0,0,.55);opacity:0;pointer-events:none;',
    'transition:opacity .2s,transform .2s;z-index:40}',
    '.toast.on{opacity:1;transform:translate(-50%,0);pointer-events:auto}',
    '.toast .msg{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.toast button{flex:0 0 auto;height:24px;padding:0 9px;border-radius:6px;border:1px solid rgba(255,255,255,.16);',
    'background:rgba(255,255,255,.08);color:#cfd6e3;font:inherit;font-size:11.5px;cursor:pointer}',
    '.toast button:hover{background:rgba(255,255,255,.16);color:#fff}',

    /* ---------- 响应式 ---------- */
    '@media (max-width:1120px){.titles{max-width:170px}}',
    '@media (max-width:900px){.search{display:none}.titles{max-width:130px}.lbl{display:none}.btn{padding:0;width:32px;justify-content:center}',
    '.btn.primary{padding:0 12px;width:auto}.lane-grid{grid-template-columns:repeat(auto-fill,minmax(calc(var(--lw,150px)*.84),1fr))}}',
    '@media (max-width:620px){.head{gap:7px;padding:9px 11px}.keys{display:none}.titles .sub{display:none}.filters{padding:8px 11px}',
    '.grid{padding:10px 11px 22px}.lane-grid{gap:8px;grid-template-columns:repeat(auto-fill,minmax(calc(var(--lw,150px)*.68),1fr))}}',
    '@media (prefers-reduced-motion:reduce){.card,.panel.open,.fab{animation:none;transition:none}}'
  ].join('');

  /* ============================================================
   * 10. 状态
   * ============================================================ */

  var State = {
    items: [],
    stats: { img: 0, link: 0, background: 0, meta: 0, total: 0 },
    settings: Object.assign({}, DEFAULT_SETTINGS),
    blocklist: [],
    filter: 'normal',
    query: '',
    sort: 'dom',
    visible: [],
    shown: 0,
    scanning: false,
    busy: false,
    abort: null,
    lbIndex: -1,
    els: {},
    lastBlock: null,
    canFolder: false,   /* 是否支持 File System Access（选文件夹写入） */
    dirHandle: null,    /* 本次会话选择过的目录句柄 */
    stopped: null       /* 导出中止标记 */
  };

  (function restoreState() {
    var saved = Store.get(STORE_KEY.settings, null);
    if (saved && typeof saved === 'object') {
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) {
        if (saved[k] !== undefined && saved[k] !== null) State.settings[k] = saved[k];
      });
    }
    State.settings.concurrency = clamp(State.settings.concurrency, 1, 8);
    State.settings.ratio = clamp(State.settings.ratio, 1.5, 20);
    State.settings.tiny = clamp(State.settings.tiny, 0, 400);
    State.settings.seqPad = clamp(State.settings.seqPad == null ? DEFAULT_SETTINGS.seqPad : State.settings.seqPad, 1, 6);
    State.settings.seqStart = clamp(State.settings.seqStart == null ? DEFAULT_SETTINGS.seqStart : State.settings.seqStart, 0, 9999);
    if (typeof State.settings.nameTemplate !== 'string') State.settings.nameTemplate = DEFAULT_SETTINGS.nameTemplate;

    var bl = Store.get(STORE_KEY.blocklist, []);
    if (Array.isArray(bl)) {
      State.blocklist = bl.map(normalizeEntry).filter(Boolean);
    }
  })();

  function saveSettings() { Store.set(STORE_KEY.settings, State.settings); }
  function saveBlocklist() { Store.set(STORE_KEY.blocklist, State.blocklist); }

  /* ============================================================
   * 11. 面板骨架
   * ============================================================ */

  var FILTERS = [
    { id: 'all', label: '全部', cls: '' },
    { id: 'normal', label: '正常图', cls: '' },
    { id: 'selected', label: '已勾选', cls: '' },
    { id: 'ad', label: '疑似广告', cls: 'ad' },
    { id: 'tall', label: '细长', cls: 'tall' },
    { id: 'tiny', label: '小图标', cls: '' },
    { id: 'blocked', label: '已屏蔽', cls: '' },
    { id: 'error', label: '取图失败', cls: '' }
  ];

  /* 按宽高比分栏：比例相近的聚一栏，跨度大的单独成栏（空栏不渲染） */
  var LANES = [
    { id: 'xtall', name: '超长竖条', min: 0, max: 0.4, w: 104, hint: '< 1:2.5' },
    { id: 'phone', name: '手机竖屏', min: 0.4, max: 0.66, w: 118, hint: '1:2.5 – 1:1.5' },
    { id: 'portrait', name: '竖图', min: 0.66, max: 0.86, w: 150, hint: '约 3:4' },
    { id: 'square', name: '方形', min: 0.86, max: 1.2, w: 150, hint: '约 1:1' },
    { id: 'land', name: '横图', min: 1.2, max: 1.62, w: 190, hint: '4:3 / 3:2' },
    { id: 'wide', name: '宽屏', min: 1.62, max: 2.4, w: 220, hint: '约 16:9' },
    { id: 'banner', name: '超宽横幅', min: 2.4, max: Infinity, w: 260, hint: '> 2.4:1' },
    { id: 'unknown', name: '尺寸未知', min: -1, max: -1, w: 150, hint: '待探测' }
  ];

  function laneOf(it) {
    if (!it.w || !it.h) return 'unknown';
    var r = it.w / it.h;
    for (var i = 0; i < LANES.length - 1; i++) {
      if (r >= LANES[i].min && r < LANES[i].max) return LANES[i].id;
    }
    return r < 0.4 ? 'xtall' : 'banner';
  }

  var SORTS = [
    { id: 'dom', label: '页面顺序' },
    { id: 'area', label: '面积从大到小' },
    { id: 'ratio', label: '细长度从高到低' },
    { id: 'ad', label: '广告嫌疑从高到低' },
    { id: 'host', label: '按域名分组' }
  ];

  function buildPanel(sceneRoot) {
    var esc2 = esc;
    var chips = FILTERS.map(function (f) {
      return '<button class="chip ' + f.cls + '" data-filter="' + f.id + '" aria-pressed="' +
        (f.id === 'all' ? 'true' : 'false') + '">' + esc2(f.label) +
        '<span class="n" data-n="' + f.id + '">0</span></button>';
    }).join('');

    var sorts = SORTS.map(function (s) {
      return '<option value="' + s.id + '">' + esc2(s.label) + '</option>';
    }).join('');

    sceneRoot.innerHTML =
      '<div class="igg-stage">' +
        '<button class="fab" data-act="open" title="图鉴 · 网页图片批量下载（Alt+I）">' +
          ICON.logo +
          '<span class="badgebar" data-role="fabbar"></span>' +
        '</button>' +

        '<section class="panel" data-role="panel">' +
          '<header class="head">' +
            '<div class="logo">' + ICON.logo + '</div>' +
            '<div class="titles">' +
              '<div class="title">图鉴<span class="ver">v' + VERSION + '</span></div>' +
              '<div class="sub" data-role="sub">准备中…</div>' +
            '</div>' +
            '<div class="search"><span class="ico">' + ICON.search + '</span>' +
              '<input data-role="q" type="search" placeholder="搜索 尺寸 / 域名 / 文件名" autocomplete="off" spellcheck="false">' +
            '</div>' +
            '<div class="spacer"></div>' +
            '<button class="btn" data-act="select-all" title="全选当前筛选结果"><span class="lbl">全选</span></button>' +
            '<button class="btn" data-act="invert" title="反向勾选"><span class="lbl">反选</span></button>' +
            '<button class="btn" data-act="select-safe" title="只勾选正常图片（排除疑似广告、细长、已屏蔽、小图标）">' +
              '<span class="lbl">勾选正常图</span></button>' +
            '<button class="btn primary" data-role="dl" data-act="export" title="选择一个文件夹，把勾选的图片逐张写进去" disabled>' +
              ICON.folder + '<span data-role="dltxt">保存到文件夹</span></button>' +
            '<button class="btn icon" data-act="download" title="打包成 ZIP 下载">' + ICON.zip + '</button>' +
            '<button class="btn icon" data-act="rescan" title="重新扫描页面">' + ICON.refresh + '</button>' +
            '<button class="btn icon" data-act="lazy" title="自动滚动页面，触发懒加载图片">' + ICON.zoom + '</button>' +
            '<button class="btn icon" data-act="settings" title="设置与黑名单">' + ICON.gear + '</button>' +
            '<button class="btn icon" data-act="close" title="关闭（Esc）">' + ICON.close + '</button>' +
          '</header>' +

          '<div class="filters" data-role="filters">' + chips +
            '<span class="fdiv"></span>' +
            '<button class="chip clear" data-act="deselect-all" title="取消所有已勾选，不限于当前分类">清空选中</button>' +
            '<select class="sortsel" data-role="sort" title="排序方式">' + sorts + '</select>' +
          '</div>' +

          '<div class="grid" data-role="grid"></div>' +

          '<footer class="foot">' +
            '<div class="stat" data-role="stat">尚未扫描</div>' +
            '<div class="prog" data-role="prog"><div class="bar"><i data-role="bar"></i></div>' +
              '<span class="ptxt" data-role="ptxt"></span>' +
              '<button class="btn danger" data-act="cancel-download" title="停止取图，已完成的照常打包">停止</button></div>' +
            '<div class="keys"><kbd>Alt</kbd>+<kbd>I</kbd> 打开 · <kbd>Esc</kbd> 关闭 · <kbd>Shift</kbd>+点击 连选</div>' +
          '</footer>' +

          /* 灯箱 */
          '<div class="lb" data-role="lb">' +
            '<div class="lb-top">' +
              '<div class="lb-title" data-role="lbtitle">预览</div>' +
              '<div class="spacer"></div>' +
              '<button class="btn" data-act="lb-toggle"><span class="lbl">勾选</span></button>' +
              '<button class="btn" data-act="lb-block"><span class="lbl">标记广告</span></button>' +
        '<button class="btn" data-act="lb-download">' + ICON.download + '<span class="lbl">下载这张</span></button>' +
              '<button class="btn" data-act="lb-open">' + ICON.ext + '<span class="lbl">打开原图</span></button>' +
              '<button class="btn icon" data-act="lb-close" title="关闭预览（Esc）">' + ICON.close + '</button>' +
            '</div>' +
            '<div class="lb-body">' +
              '<img data-role="lbimg" alt="">' +
              '<button class="lb-nav prev" data-act="lb-prev" title="上一张（←）">' +
                '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>' +
              '</button>' +
              '<button class="lb-nav next" data-act="lb-next" title="下一张（→）">' +
                '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>' +
              '</button>' +
            '</div>' +
            '<div class="lb-info">' +
              '<span data-role="lbmeta"></span>' +
              '<span class="u" data-role="lbinfo"></span>' +
              '<span data-role="lbsize"></span>' +
            '</div>' +
          '</div>' +

          /* 设置抽屉 */
          '<aside class="drawer" data-role="drawer">' +
            '<div class="drawer-head">' +
              '<h2>设置</h2>' +
              '<button class="btn icon" data-act="drawer-close" title="关闭">' + ICON.close + '</button>' +
            '</div>' +
            '<div class="drawer-body">' +
              '<div class="group">' +
                '<h4>识别 · 广告与细长</h4>' +
                '<div class="row"><label>细长判定比例</label>' +
                  '<input type="range" min="2" max="12" step="0.5" data-set="ratio">' +
                  '<span class="val" data-val="ratio">4:1</span></div>' +
                '<div class="note">宽高比达到该值即标记「细长」；比例越极端，广告嫌疑分越高。竖长图（长截图、漫画条）也会被标出，可用筛选排除。</div>' +
                '<div class="row"><label>小图标阈值</label>' +
                  '<input class="num" type="number" min="0" max="400" step="8" data-set="tiny"></div>' +
              '</div>' +

              '<div class="hr"></div>' +

              '<div class="group">' +
                '<h4>过滤</h4>' +
                '<div class="row"><label>最小宽度（px）</label><input class="num" type="number" min="0" max="4000" step="50" data-set="minW"></div>' +
                '<div class="row"><label>最小高度（px）</label><input class="num" type="number" min="0" max="4000" step="50" data-set="minH"></div>' +
                '<div class="row"><label>隐藏小图标</label>' +
                  '<span class="sw" role="switch" data-toggle="hideTiny" aria-checked="false"></span></div>' +
              '</div>' +

              '<div class="hr"></div>' +

              '<div class="group">' +
                '<h4>下载</h4>' +
                '<div class="row"><label>并发数</label>' +
                  '<input type="range" min="1" max="8" step="1" data-set="concurrency">' +
                  '<span class="val" data-val="concurrency">4</span></div>' +
                '<div class="row"><label>保存格式</label>' +
                  '<select class="pick" data-set="outFormat">' +
                    '<option value="orig">保留原图格式</option>' +
                    '<option value="jpg">统一转成 JPG</option>' +
                    '<option value="png">统一转成 PNG</option>' +
                  '</select></div>' +
                '<div class="note">转 JPG 会铺白底（透明区域变白、体积更小）；转 PNG 保留透明。' +
                  '某张转换失败时会按原格式保存，不会丢图。</div>' +
                '<div class="row"><label>打开面板时</label>' +
                  '<select class="pick" data-set="autoSelect">' +
                    '<option value="safe">自动勾选正常图</option>' +
                    '<option value="none">全部不勾选</option>' +
                  '</select></div>' +
              '</div>' +

              '<div class="hr"></div>' +

              '<div class="group">' +
                '<h4>导出与命名</h4>' +
                '<div class="row"><label>写入文件夹能力</label><span class="hint" data-role="cap">检测中…</span></div>' +
                '<div class="row"><label>文件名模板</label></div>' +
                '<input class="tpl" data-set="nameTemplate" placeholder="{seq}_{domain}_{name}" spellcheck="false" autocomplete="off">' +
                '<div class="note">占位符：<code>{seq}</code> 序号 · <code>{name}</code> 原名 · <code>{domain}</code> 域名 · ' +
                  '<code>{w}</code>/<code>{h}</code> 宽高 · <code>{ext}</code> 扩展名 · <code>{date}</code> 日期。' +
                  '模板里没写扩展名会自动补上。</div>' +
                '<div class="row"><label>序号位数</label>' +
                  '<input class="num" type="number" min="1" max="6" step="1" data-set="seqPad"></div>' +
                '<div class="row"><label>起始序号</label>' +
                  '<input class="num" type="number" min="0" max="9999" step="1" data-set="seqStart"></div>' +
                '<div class="name-preview" data-role="npreview"></div>' +
              '</div>' +

              '<div class="hr"></div>' +

              '<div class="group">' +
                '<h4>图床黑名单</h4>' +
                '<div class="row"><label>屏蔽粒度</label>' +
                  '<select class="pick" data-set="granularity">' +
                    '<option value="auto">智能（推荐）</option>' +
                    '<option value="prefix">按目录前缀</option>' +
                    '<option value="host">按整个域名</option>' +
                  '</select></div>' +
                '<div class="note">「智能」会优先取图床的前置目录（如 <code>img.site.com/ads/</code>），没有目录时退回整个域名。</div>' +
                '<div class="bl" data-role="bl"></div>' +
                '<div class="addrow">' +
                  '<input data-role="blinput" placeholder="粘贴图床 URL 或域名，回车添加">' +
                  '<button class="btn" data-act="bl-add" title="加入黑名单">' + ICON.plus + '<span class="lbl">添加</span></button>' +
                '</div>' +
              '</div>' +

              '<div class="hr"></div>' +
              '<div class="group" style="flex-direction:row;gap:8px">' +
                '<button class="btn" data-act="reset-settings">恢复默认设置</button>' +
                '<button class="btn danger" data-act="clear-bl">清空黑名单</button>' +
              '</div>' +
            '</div>' +
          '</aside>' +

          '<div class="toast" data-role="toast">' +
            '<span class="msg" data-role="toastmsg"></span>' +
            '<button data-act="toast-undo" data-role="toastundo" hidden>撤销</button>' +
            '<button data-act="toast-close">知道了</button>' +
          '</div>' +
        '</section>' +
      '</div>';

    /* 缓存 DOM 引用 */
    var root = sceneRoot;
    var $ = function (sel) { return root.querySelector(sel); };
    State.els = {
      panel: $('[data-role="panel"]'),
      fab: $('.fab'),
      fabbar: $('[data-role="fabbar"]'),
      sub: $('[data-role="sub"]'),
      q: $('[data-role="q"]'),
      grid: $('[data-role="grid"]'),
      filters: $('[data-role="filters"]'),
      sort: $('[data-role="sort"]'),
      stat: $('[data-role="stat"]'),
      prog: $('[data-role="prog"]'),
      bar: $('[data-role="bar"]'),
      ptxt: $('[data-role="ptxt"]'),
      dl: $('[data-role="dl"]'),
      dltxt: $('[data-role="dltxt"]'),
      lb: $('[data-role="lb"]'),
      lbimg: $('[data-role="lbimg"]'),
      lbtitle: $('[data-role="lbtitle"]'),
      lbmeta: $('[data-role="lbmeta"]'),
      lbinfo: $('[data-role="lbinfo"]'),
      lbsize: $('[data-role="lbsize"]'),
      drawer: $('[data-role="drawer"]'),
      bl: $('[data-role="bl"]'),
      blinput: $('[data-role="blinput"]'),
      toast: $('[data-role="toast"]'),
      toastmsg: $('[data-role="toastmsg"]'),
      toastundo: $('[data-role="toastundo"]'),
      npreview: $('[data-role="npreview"]'),
      cap: $('[data-role="cap"]')
    };
  }

  /* ============================================================
   * 12. 卡片渲染
   * ============================================================ */

  function dimHtml(it) {
    if (it.status === 'error') return '<span class="unknown">无法获取</span>';
    if (!it.w || !it.h) {
      return it.status === 'probing'
        ? '<span class="unknown">尺寸探测中…</span>'
        : '<span class="unknown">尺寸未知</span>';
    }
    var r = it.ratio || (it.w / it.h);
    var bucket = Math.max(r, 1 / r);
    var body = '<b>' + it.w + ' × ' + it.h + '</b><span class="r">' + fmtRatio(bucket) + '</span>';
    if (it.bytes) body += '<span class="mb">' + fmtKB(it.bytes) + '</span>';
    return body;
  }

  function badgesHtml(it) {
    var list = [];
    if (it.blocked) list.push('<span class="badge blocked">' + ICON.shield + '已屏蔽</span>');
    if (it.status === 'error') list.push('<span class="badge fail">取图失败</span>');
    if (it.ad) list.push('<span class="badge ad">' + ICON.alert + '疑似广告 ' + it.adScore + '</span>');
    if (it.tall && !it.ad) list.push('<span class="badge tall">细长 ' + fmtRatio(Math.max(it.ratio, 1 / it.ratio)) + '</span>');
    if (it.tiny) list.push('<span class="badge small">小图</span>');
    /* 最多显示 2 个，其余折叠成 +N，减少对画面的遮挡 */
    if (list.length > 2) {
      var extra = list.length - 2;
      list = list.slice(0, 2);
      list.push('<span class="badge more">+' + extra + '</span>');
    }
    return list.join('');
  }

  /* 缩略图比例：正常图直接贴合真实比例（完整显示、不裁切）；
     超宽横幅收到 2:1 用 contain 看全貌；超长竖图收到 0.6 并裁顶部，避免拉成一屏长条。 */
  function thumbRatio(it) {
    if (!it.w || !it.h) return 1;
    var r = it.w / it.h;
    return 1;
  }

  function thumbFit(it) {
    return '';
  }

  /* 内联 background-image 用：把会破坏 url() 的字符转成百分号编码，避免注入 */
  function cssUrl(u) {
    return String(u).replace(/[\s'"\\()]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
    });
  }

  function cardHtml(it) {
    var cls = 'card';
    if (it.selected) cls += ' sel';
    if (it.ad) cls += ' ad';
    if (it.blocked) cls += ' blocked';
    if (it.status === 'error') cls += ' failed';
    var src = it.preview || it.url;
    var host = hostOf(it.url) || 'data URI';
    var canBack = !!src && !it.blocked && it.status !== 'error';
    var bkStyle = canBack
      ? 'background-size:cover;background-image:linear-gradient(rgba(6,8,12,.66),rgba(6,8,12,.66)),url(&quot;' + cssUrl(src) + '&quot;);'
      : '';

    return '<article class="' + cls + '" data-id="' + esc(it.id) + '">' +
      '<div class="thumb' + (canBack ? '' : ' ph') + '" data-act="preview" style="' + bkStyle + '" title="点击预览 · ' + esc(host) + '">' +
        '<img src="' + esc(src) + '"' +
          (it.w && it.h ? ' width="' + it.w + '" height="' + it.h + '"' : '') +
          ' alt="" loading="lazy" decoding="async" title="' + esc(host) + '">' +
        '<div class="badges">' + badgesHtml(it) + '</div>' +
        '<button class="check" data-act="toggle" title="勾选 / 取消">' + ICON.check + '</button>' +
        '<div class="tools">' +
          '<button class="t" data-act="preview" title="预览大图">' + ICON.eye + '</button>' +
          '<button class="t" data-act="open" title="在新标签页打开原图">' + ICON.ext + '</button>' +
          '<button class="t hot" data-act="block" title="标记为广告并屏蔽图床（Shift = 屏蔽整个域名）">' + ICON.shield + '</button>' +
          '<button class="t" data-act="copy" title="复制图片链接">' + ICON.link + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="meta">' +
        '<div class="dim">' + dimHtml(it) + '</div>' +
        '<div class="host" title="' + esc(it.url) + '">' + esc(host) + '</div>' +
      '</div>' +
    '</article>';
  }

  function emptyHtml() {
    if (!State.items.length) {
      return '<div class="empty">' +
        '<div class="big">' + ICON.image + '</div>' +
        '<h3>这个页面没扫到图片</h3>' +
        '<p>可能是图片还没加载出来。试试右上角的「缩放」按钮自动滚动页面触发懒加载，或者滚动到有图的位置后再点「刷新」重新扫描。</p>' +
        '</div>';
    }
    if (State.filter === 'normal') {
      return '<div class="empty">' +
        '<div class="big">' + ICON.search + '</div>' +
        '<h3>这一页没有正常图</h3>' +
        '<p>默认只展示正常图。点上方「全部」可以看到疑似广告、细长、小图标和被屏蔽的图。</p>' +
        '</div>';
    }
    return '<div class="empty">' +
      '<div class="big">' + ICON.search + '</div>' +
      '<h3>当前筛选下没有图片</h3>' +
      '<p>换个筛选条件或清空搜索关键词试试。</p>' +
      '</div>';
  }

  /* ============================================================
   * 13. 筛选 / 排序 / 渲染
   * ============================================================ */

  function matchesFilter(it) {
    var s = State.settings;
    if (s.minW && it.w && it.w < s.minW) return false;
    if (s.minH && it.h && it.h < s.minH) return false;
    if (s.hideTiny && it.tiny) return false;
    switch (State.filter) {
      case 'normal':
        if (it.blocked || it.status === 'error' || it.ad || it.tall || it.tiny) return false;
        break;
      case 'selected': if (!it.selected) return false; break;
      case 'ad': if (!it.ad) return false; break;
      case 'tall': if (!it.tall) return false; break;
      case 'tiny': if (!it.tiny) return false; break;
      case 'blocked': if (!it.blocked) return false; break;
      case 'error': if (it.status !== 'error') return false; break;
      default: break;
    }
    var q = State.query.trim().toLowerCase();
    if (q) {
      var host = hostOf(it.url);
      var hay = (host + ' ' + it.url + ' ' + it.alt + ' ' + it.w + 'x' + it.h + ' ' + it.w + '×' + it.h).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }

  function sortItems(list) {
    var arr = list.slice();
    switch (State.sort) {
      case 'area':
        arr.sort(function (a, b) { return (b.w * b.h) - (a.w * a.h); });
        break;
      case 'ratio':
        arr.sort(function (a, b) {
          var ra = a.w && a.h ? Math.max(a.ratio, 1 / a.ratio) : 0;
          var rb = b.w && b.h ? Math.max(b.ratio, 1 / b.ratio) : 0;
          return rb - ra;
        });
        break;
      case 'ad':
        arr.sort(function (a, b) { return b.adScore - a.adScore; });
        break;
      case 'host':
        arr.sort(function (a, b) {
          var ha = hostOf(a.url), hb = hostOf(b.url);
          return ha === hb ? 0 : (ha < hb ? -1 : 1);
        });
        break;
      default:
        break; /* dom 顺序：items 本身即为收集顺序 */
    }
    return arr;
  }

  function computeCounts() {
    var c = { all: State.items.length, normal: 0, selected: 0, ad: 0, tall: 0, tiny: 0, blocked: 0, error: 0 };
    State.items.forEach(function (it) {
      if (it.selected) c.selected += 1;
      if (it.ad) c.ad += 1;
      if (it.tall) c.tall += 1;
      if (it.tiny) c.tiny += 1;
      if (it.blocked) c.blocked += 1;
      if (it.status === 'error') c.error += 1;
      if (!it.blocked && it.status !== 'error' && !it.ad && !it.tall && !it.tiny) c.normal += 1;
    });
    return c;
  }

  function updateChrome() {
    var n = State.items.length;
    var sel = State.items.filter(function (i) { return i.selected; }).length;
    var ad = State.items.filter(function (i) { return i.ad; }).length;
    var st = State.stats;

    State.els.sub.textContent = n
      ? '共 ' + n + ' 张 · 已勾选 ' + sel + ' 张 · 疑似广告 ' + ad + ' 张'
      : '准备中…';

    State.els.stat.innerHTML = n
      ? '<b>' + n + '</b> 张图片 · 已勾选 <b>' + sel + '</b> · 显示 ' + State.visible.length + ' 张'
      : '尚未扫描';

    State.els.dl.disabled = sel === 0 || State.busy;
    State.els.dltxt.textContent = exportLabel(sel);
    State.els.dl.title = State.canFolder
      ? '选择或新建一个文件夹，把勾选的图片逐张写进去（按模板重命名）'
      : '当前页面不支持写入文件夹，点击将打包为 ZIP';
    if (State.els.drawer && State.els.drawer.classList.contains('open')) renderNamePreview();

    var counts = computeCounts();
    State.els.filters.querySelectorAll('[data-n]').forEach(function (node) {
      var k = node.getAttribute('data-n');
      node.textContent = counts[k] || 0;
      var chip = node.parentElement;
      if (chip) {
        chip.style.opacity = (k !== 'all' && !counts[k]) ? '.5' : '1';
      }
    });

    /* 悬浮球角标：显示疑似广告数量，提示有可屏蔽项 */
    if (ad > 0) {
      State.els.fabbar.style.display = 'block';
      State.els.fabbar.textContent = ad > 99 ? '99+' : String(ad);
    } else {
      State.els.fabbar.style.display = 'none';
    }
  }

  function renderGrid() {
    var list = sortItems(State.items.filter(matchesFilter));
    State.visible = list;
    State.shown = 0;
    var grid = State.els.grid;
    State.laneBuf = {};
    grid.innerHTML = '';
    if (!list.length) {
      grid.innerHTML = emptyHtml();
      updateChrome();
      return;
    }
    var counts = {};
    list.forEach(function (it) {
      var k = laneOf(it);
      counts[k] = (counts[k] || 0) + 1;
    });
    var html = '<div class="lanes">';
    LANES.forEach(function (L) {
      if (!counts[L.id]) return;
      html += '<section class="lane" data-lane="' + L.id + '">' +
        '<div class="lane-hd">' +
          '<span class="tag">' + L.name + '</span>' +
          '<span class="rg">' + L.hint + '</span>' +
          '<span class="cnt">' + counts[L.id] + ' 张</span>' +
        '</div>' +
        '<div class="lane-grid" data-lane-grid="' + L.id + '" style="--lw:' + L.w + 'px"></div>' +
      '</section>';
    });
    html += '</div>';
    grid.innerHTML = html;
    LANES.forEach(function (L) {
      if (!counts[L.id]) return;
      State.laneBuf[L.id] = grid.querySelector('[data-lane-grid="' + L.id + '"]');
    });
    appendBatch(90);
    updateChrome();
  }

  function appendBatch(count) {
    var list = State.visible;
    var start = State.shown;
    var end = Math.min(list.length, start + (count || 90));
    if (start >= end) return;
    var bucket = {};
    for (var i = start; i < end; i++) {
      var k = laneOf(list[i]);
      (bucket[k] || (bucket[k] = [])).push(cardHtml(list[i]));
    }
    Object.keys(bucket).forEach(function (k) {
      var host = State.laneBuf && State.laneBuf[k];
      if (host) host.insertAdjacentHTML('beforeend', bucket[k].join(''));
    });
    State.shown = end;
  }

  function patchCard(it) {
    var el = State.els.grid.querySelector('[data-id="' + it.id + '"]');
    if (!el) return;
    var dim = el.querySelector('.dim');
    if (dim) dim.innerHTML = dimHtml(it);
    var badges = el.querySelector('.badges');
    if (badges) badges.innerHTML = badgesHtml(it);
    el.classList.toggle('ad', !!it.ad);
    el.classList.toggle('blocked', !!it.blocked);
    el.classList.toggle('failed', it.status === 'error');
  }

  function updateOneClass(it) {
    var el = State.els.grid.querySelector('[data-id="' + it.id + '"]');
    if (el) el.classList.toggle('sel', !!it.selected);
    updateChrome();
  }

  /* ============================================================
   * 14. Toast
   * ============================================================ */

  var toastTimer = null;
  function toast(msg, opts) {
    opts = opts || {};
    var els = State.els;
    if (!els.toast) return;
    els.toastmsg.textContent = msg;
    if (opts.undo) {
      els.toastundo.hidden = false;
      els.toastundo.onclick = function () {
        hideToast();
        opts.undo();
      };
    } else {
      els.toastundo.hidden = true;
      els.toastundo.onclick = null;
    }
    els.toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, opts.duration || 3600);
  }

  function hideToast() {
    if (State.els.toast) State.els.toast.classList.remove('on');
    clearTimeout(toastTimer);
  }

  /* ============================================================
   * 15. 广告标记 / 黑名单操作
   * ============================================================ */

  function applyBlocklistTo(item) {
    item.blocked = matchBlocklist(item.url, State.blocklist);
    if (item.blocked) {
      item.selected = false;
      /* 命中黑名单时至少标为广告，避免用户在「已屏蔽」里看到干净的图 */
      if (!item.ad) {
        item.ad = true;
        item.adScore = Math.max(item.adScore, 70);
        if (item.adReasons.indexOf('图床已在黑名单') < 0) item.adReasons.unshift('图床已在黑名单');
      }
    }
    return item.blocked;
  }

  /* 盾牌菜单：选择屏蔽范围，避免同一图床的正常图被一起误伤 */
  function closeBlockMenu() {
    var old = State.els.grid && State.els.grid.querySelector('[data-role="bmenu"]');
    if (old) old.remove();
    if (State.bmenuOff) {
      try { State.bmenuOff.root.removeEventListener('click', State.bmenuOff.fn, true); } catch (e) {}
      State.bmenuOff = null;
    }
    State.blockTarget = null;
  }

  function openBlockMenu(it, anchor) {
    closeBlockMenu();
    if (!it) return;
    var u = safeURL(it.url);
    if (!u) { toast('这不是可屏蔽的网络地址'); return; }
    var host = u.hostname.toLowerCase();
    var p = u.pathname || '/';
    var dirs = p.split('/').filter(Boolean).slice(0, -1);
    var dirPath = dirs.length ? '/' + dirs.join('/') + '/' : '/';
    function short(x) { return x.length > 44 ? '…' + x.slice(-43) : x; }

    var m = document.createElement('div');
    m.className = 'bmenu';
    m.setAttribute('data-role', 'bmenu');
    m.innerHTML =
      '<div class="bmenu-h">标记为广告 · 选择屏蔽范围</div>' +
      '<button data-act="bl-gran" data-gran="exact"><b>仅这张图</b><span>' + esc(short(p)) + '</span></button>' +
      '<button data-act="bl-gran" data-gran="prefix"><b>这个目录</b><span>' + esc(short(host + dirPath)) + '</span></button>' +
      '<button data-act="bl-gran" data-gran="host"><b>整个域名</b><span>' + esc(host) + '</span></button>';

    var r = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    State.els.grid.appendChild(m);
    var W = 248, H = m.offsetHeight || 156;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = r ? r.left - W + r.width : vw - W - 24;
    var top = r ? r.bottom + 8 : 90;
    left = Math.max(10, Math.min(left, vw - W - 10));
    if (top + H > vh - 10) top = Math.max(10, (r ? r.top - H - 8 : 90));
    m.style.left = left + 'px';
    m.style.top = top + 'px';
    State.blockTarget = it;

    var sr = m.getRootNode();
    var fn = function (ev) {
      var path = ev.composedPath ? ev.composedPath() : [];
      if (path.indexOf(m) >= 0) return;
      closeBlockMenu();
    };
    State.bmenuOff = { root: sr, fn: fn };
    setTimeout(function () { sr.addEventListener('click', fn, true); }, 0);
  }

  function blockItem(it, gran) {
    var mode = gran || State.settings.granularity || 'auto';
    var entry = makeBlockEntry(it.url, mode);
    if (!entry) { toast('这不是可屏蔽的网络地址'); return; }
    var dup = State.blocklist.filter(function (e) { return e.type === entry.type && e.host === entry.host && e.path === entry.path; });
    if (!dup.length) {
      State.blocklist.unshift(entry);
      saveBlocklist();
    }
    State.lastBlock = entry;

    var affected = 0;
    State.items.forEach(function (x) {
      if (matchBlocklist(x.url, [entry])) {
        affected += 1;
        x.blocked = matchBlocklist(x.url, State.blocklist) || entry;
        x.selected = false;
        if (!x.ad) {
          x.ad = true;
          x.adScore = Math.max(x.adScore, 70);
          x.adReasons.unshift('图床已在黑名单');
        }
        patchCard(x);
      }
    });

    var label = entry.label;
    toast('已屏蔽 ' + label + '，影响本页 ' + affected + ' 张图', {
      undo: function () {
        State.blocklist = State.blocklist.filter(function (e) { return e.id !== entry.id; });
        saveBlocklist();
        State.items.forEach(function (x) {
          if (x.blocked && x.blocked.id === entry.id) {
            x.blocked = matchBlocklist(x.url, State.blocklist);
            if (!x.blocked) { x.ad = false; x.adScore = 0; x.adReasons = []; analyzeItem(x, State.settings); }
            patchCard(x);
          }
        });
        renderGrid();
        renderBlocklist();
        toast('已撤销屏蔽');
      }
    });
  }

  function renderBlocklist() {
    var host = State.els.bl;
    if (!host) return;
    if (!State.blocklist.length) {
      host.innerHTML = '<div class="note" style="padding:4px 2px">' +
        '还没有屏蔽任何图床。<br>点图片上的盾牌按钮即可把它加入黑名单。</div>';
      return;
    }
    host.innerHTML = State.blocklist.map(function (e) {
      return '<div class="bl-item" data-blid="' + esc(e.id) + '">' +
        '<span class="k">' + (e.type === 'host' ? '域名' : (e.type === 'url' ? '单图' : '目录')) + '</span>' +
        '<span class="l" title="' + esc(e.label) + '">' + esc(e.label) + '</span>' +
        '<button data-act="bl-del" title="移除">' + ICON.trash + '</button>' +
      '</div>';
    }).join('');
  }

  function addBlockFromInput(raw) {
    var text = String(raw || '').trim();
    if (!text) return;
    var url = /^[a-z]+:\/\//i.test(text) ? text : (text.indexOf('/') >= 0 ? 'http://' + text : 'http://' + text + '/');
    var entry = makeBlockEntry(url, State.settings.granularity);
    if (!entry) { toast('无法识别这个地址'); return; }
    var dup = State.blocklist.some(function (e) { return e.type === entry.type && e.host === entry.host && e.path === entry.path; });
    if (dup) { toast('黑名单里已经有它了'); return; }
    State.blocklist.unshift(entry);
    saveBlocklist();
    renderBlocklist();
    var hit = 0;
    State.items.forEach(function (x) {
      if (!x.blocked && matchBlocklist(x.url, State.blocklist)) {
        x.blocked = entry;
        x.selected = false;
        x.ad = true;
        x.adScore = Math.max(x.adScore, 70);
        hit += 1;
        patchCard(x);
      }
    });
    if (hit) renderGrid();
    else updateChrome();
    toast('已添加 ' + entry.label);
  }/* ============================================================
   * 16. 扫描 / 判定 / 尺寸补全
   * ============================================================ */

  var probePool = createPool(6);
  var probing = Object.create(null);

  function reanalyze(it) {
    var wasBlocked = it.blocked;
    analyzeItem(it, State.settings);
    if (wasBlocked) {
      it.blocked = matchBlocklist(it.url, State.blocklist);
      if (it.blocked) {
        it.ad = true;
        it.adScore = Math.max(it.adScore, 70);
        if (it.adReasons.indexOf('图床已在黑名单') < 0) it.adReasons.unshift('图床已在黑名单');
        it.selected = false;
      }
    }
    return it;
  }

  function reanalyzeAll() {
    State.items.forEach(function (it, idx) {
      it._order = idx;
      it.blocked = matchBlocklist(it.url, State.blocklist);
      reanalyze(it);
    });
  }

  var PROBE_LIMIT = 400; /* 极端页面兜底：最多补探 400 张，避免拖慢浏览器 */

  function probePending() {
    var budget = PROBE_LIMIT;
    State.items.forEach(function (it) {
      if (budget <= 0) return;
      if ((it.w > 0 && it.h > 0) || it.status === 'probing' || probing[it.id]) return;
      budget -= 1;
      probing[it.id] = true;
      it.status = 'probing';
      var target = it;
      probePool(function () {
        return probeSize(target.url, 10000);
      }).then(function (res) {
        delete probing[target.id];
        if (res) {
          target.w = res.w;
          target.h = res.h;
          target.status = 'ok';
        } else {
          target.status = 'error';
        }
        reanalyze(target);
        patchCard(target);
        updateChrome();
      })['catch'](function () {
        delete probing[target.id];
        target.status = 'error';
        patchCard(target);
      });
    });
  }

  function applyAutoSelect() {
    var mode = State.settings.autoSelect;
    State.items.forEach(function (it) {
      /* 与「正常图」判定完全一致：排除 广告 / 细长 / 小图标 / 已屏蔽 / 取图失败 */
      it.selected = mode === 'none' ? false
        : (!it.blocked && it.status !== 'error' && !it.ad && !it.tall && !it.tiny);
    });
  }

  function scanPage() {
    if (State.scanning) return;
    State.scanning = true;
    if (State.els.sub) State.els.sub.textContent = '正在扫描页面图片…';
    if (State.els.grid && !State.items.length) {
      State.els.grid.innerHTML = '<div class="empty"><div class="big">' + ICON.refresh + '</div>' +
        '<h3>正在扫描…</h3><p>正在遍历页面的 img / srcset / 懒加载属性 / 背景图 / 直链缩略图。</p></div>';
    }

    setTimeout(function () {
      var res;
      try {
        res = collectImages();
      } catch (e) {
        res = { items: [], stats: { img: 0, link: 0, background: 0, meta: 0, total: 0 } };
      }
      State.items = res.items || [];
      State.stats = res.stats || {};
      reanalyzeAll();
      applyAutoSelect();
      State.scanning = false;
      renderGrid();
      probePending();

      var picked = State.items.filter(function (i) { return i.selected; }).length;
      if (State.items.length && !picked) {
        toast('扫到 ' + State.items.length + ' 张图，但没有可自动勾选的「正常图」——可能都是广告或已屏蔽。可手动点选。');
      }
    }, 20);
  }

  /* ============================================================
   * 17. 勾选
   * ============================================================ */

  var lastClickIndex = -1;

  function toggleItem(it, shift) {
    var idx = State.visible.indexOf(it);
    if (shift && lastClickIndex >= 0 && idx >= 0) {
      var a = Math.min(lastClickIndex, idx);
      var b = Math.max(lastClickIndex, idx);
      var target = !it.selected;
      for (var i = a; i <= b; i++) {
        var x = State.visible[i];
        if (!x) continue;
        x.selected = target;
        updateOneClass(x);
      }
    } else {
      it.selected = !it.selected;
      updateOneClass(it);
    }
    if (idx >= 0) lastClickIndex = idx;
    updateChrome();
  }

  function setAllVisibleSelected(value) {
    var list = State.visible;
    list.forEach(function (it) { it.selected = value; });
    syncVisibleSelection();
    toast((value ? '已勾选 ' : '已取消 ') + list.length + ' 张（当前筛选结果）');
  }

  /* 批量改选中后统一刷新 DOM 与统计，避免逐张调用 updateChrome 造成卡顿 */
  function syncVisibleSelection() {
    State.visible.forEach(function (it) {
      var el = State.els.grid.querySelector('[data-id="' + it.id + '"]');
      if (el) el.classList.toggle('sel', !!it.selected);
    });
    updateChrome();
  }

  /* 「勾选正常图」：排除 广告 / 细长 / 小图标 / 已屏蔽 / 取图失败（与正常图判定一致） */
  function selectSafeImages() {
    var n = 0;
    var bad = 0;
    State.visible.forEach(function (it) {
      var safe = !it.blocked && it.status !== 'error' && !it.ad && !it.tall && !it.tiny;
      it.selected = safe;
      if (safe) n += 1; else bad += 1;
    });
    syncVisibleSelection();
    toast('已勾选 ' + n + ' 张正常图，跳过 ' + bad + ' 张（广告 / 细长 / 小图标 / 已屏蔽 / 取图失败）');
  }

  /* 清空所有分类里的勾选，不只是当前筛选结果 */
  function deselectAll() {
    var n = 0;
    State.items.forEach(function (it) {
      if (it.selected) n += 1;
      it.selected = false;
    });
    syncVisibleSelection();
    toast(n ? ('已取消全部 ' + n + ' 张的勾选') : '当前没有任何勾选');
  }

  /* ============================================================
   * 18. 灯箱
   * ============================================================ */

  /* 灯箱滚轮切图：向下滚下一张、向上滚上一张（240ms 节流，避免一滚跳过头） */
  function onLbWheel(ev) {
    if (!State.els.lb.classList.contains('on')) return;
    if (ev.preventDefault) ev.preventDefault();
    var now = Date.now();
    if (now - (State.lbWheelAt || 0) < 240) return;
    State.lbWheelAt = now;
    stepLightbox(ev.deltaY > 0 ? 1 : -1);
  }

  /* 单张下载：复用批量用的三级取图，失败则打开原图让用户右键另存 */
  function downloadOne(it) {
    if (!it) return;
    var fmt = State.settings.outFormat || 'orig';
    toast('正在取图…', 2200);
    fetchImage(it.url, null).then(function (res) {
      return convertImage(res.data, res.mime, fmt).then(function (out) {
        var wantExt = fmt === 'jpg' ? 'jpg' : (fmt === 'png' ? 'png' : null);
        var name = buildFileName(it, 0, { ext: (wantExt && !out.failed) ? wantExt : undefined });
        var blob = new Blob([out.data], { type: out.mime || 'application/octet-stream' });
        saveBlob(blob, name);
        toast('已下载 ' + name + (out.failed ? '（格式转换失败，已按原格式保存）' : ''), 4000);
      });
    }).catch(function (e) {
      var msg = (e && e.message) ? e.message : '跨域限制';
      try {
        window.open(it.url, '_blank', 'noopener');
        toast('取图失败（' + msg + '），已打开原图，可右键另存', 6000);
      } catch (e2) {
        toast('下载失败：' + msg, 5000);
      }
    });
  }

  function openLightbox(it) {
    var list = State.visible;
    var idx = list.indexOf(it);
    State.lbIndex = idx < 0 ? 0 : idx;
    State.els.lb.classList.add('on');
    showLightbox();
    if (!State.lbWheelBound && State.els.lb) {
      State.els.lb.addEventListener('wheel', onLbWheel, { passive: false });
      State.lbWheelBound = true;
    }
  }

  function showLightbox() {
    var list = State.visible;
    if (!list.length) return;
    var idx = clamp(State.lbIndex, 0, list.length - 1);
    State.lbIndex = idx;
    var it = list[idx];
    var img = State.els.lbimg;
    img.onerror = function () {
      if (img.getAttribute('src') !== it.preview) {
        img.src = it.preview || it.url;
      }
    };
    img.src = it.url;
    var host = hostOf(it.url) || 'data URI';
    img.title = it.url;
    State.els.lbtitle.textContent = '第 ' + (idx + 1) + ' / ' + list.length + ' 张 · ' + host;
    State.els.lbmeta.textContent = (it.w && it.h) ? (it.w + ' × ' + it.h) : '尺寸未知';
    State.els.lbinfo.textContent = it.url;
    State.els.lbsize.textContent = it.bytes ? fmtKB(it.bytes) : '';
    State.els.lbinfo.title = it.url;
  }

  function stepLightbox(delta) {
    var n = State.visible.length;
    if (!n) return;
    State.lbIndex = (State.lbIndex + delta + n) % n;
    showLightbox();
  }

  function closeLightbox() {
    State.els.lb.classList.remove('on');
    State.els.lbimg.removeAttribute('src');
  }

  function currentLightboxItem() {
    return State.visible[State.lbIndex] || null;
  }

  /* ============================================================
   * 19. 设置抽屉
   * ============================================================ */

  function syncDrawerValues() {
    var d = State.els.drawer;
    if (!d) return;
    var s = State.settings;
    d.querySelectorAll('[data-set]').forEach(function (el) {
      var k = el.getAttribute('data-set');
      if (s[k] === undefined) return;
      el.value = String(s[k]);
      var val = d.querySelector('[data-val="' + k + '"]');
      if (val) val.textContent = (k === 'ratio' ? fmtRatio(s[k]) : s[k]);
    });
    d.querySelectorAll('[data-toggle]').forEach(function (el) {
      var k = el.getAttribute('data-toggle');
      el.setAttribute('aria-checked', String(!!s[k]));
    });
    if (State.els.cap) {
      State.els.cap.textContent = State.canFolder ? '可用 · 逐张写入目录' : '不可用 · 会改用 ZIP';
      State.els.cap.className = 'hint ' + (State.canFolder ? 'ok' : 'no');
    }
    renderBlocklist();
    renderNamePreview();
  }

  function toggleDrawer(force) {
    var open = typeof force === 'boolean' ? force : !State.els.drawer.classList.contains('open');
    State.els.drawer.classList.toggle('open', open);
    if (open) syncDrawerValues();
  }

  function closeDrawer() {
    if (State.els.drawer) State.els.drawer.classList.remove('open');
  }

  var heavyTimer = null;
  function scheduleHeavy(fn) {
    clearTimeout(heavyTimer);
    heavyTimer = setTimeout(fn, 220);
  }

  function applySettingChange(key, value) {
    var s = State.settings;
    if (key === 'ratio') value = clamp(value, 1.5, 20);
    if (key === 'concurrency') value = clamp(value, 1, 8);
    if (key === 'tiny') value = clamp(value, 0, 400);
    if (key === 'minW' || key === 'minH') value = clamp(value, 0, 4000);
    if (key === 'seqPad') value = clamp(value, 1, 6);
    if (key === 'seqStart') value = clamp(value, 0, 9999);
    if (key === 'nameTemplate') value = String(value).slice(0, 120);

    s[key] = value;
    scheduleSave();

    var valEl = State.els.drawer.querySelector('[data-val="' + key + '"]');
    if (valEl) valEl.textContent = (key === 'ratio' ? fmtRatio(value) : value);

    if (key === 'nameTemplate' || key === 'seqPad' || key === 'seqStart') {
      renderNamePreview();
    }

    if (key === 'ratio' || key === 'tiny') {
      scheduleHeavy(function () {
        reanalyzeAll();
        renderGrid();
      });
    } else if (key === 'minW' || key === 'minH' || key === 'hideTiny') {
      renderGrid();
    }
  }

  /* ============================================================
   * 19.5 导出到文件夹 / 批量重命名
   * ------------------------------------------------------------
   * 用 File System Access API 让用户选一个目录，把图片逐张写进去；
   * 不支持（Firefox / Safari / 非 https 页面）时自动降级为 ZIP。
   * ============================================================ */

  var saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSettings, 400);
  }

  function getPageWindow() {
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
    } catch (e) { /* ignore */ }
    return window;
  }

  function detectFolderSupport() {
    try {
      var win = getPageWindow();
      if (!win || typeof win.showDirectoryPicker !== 'function') return false;
      if (win.isSecureContext === false) return false;
      return true;
    } catch (e) { return false; }
  }

  function sanitizeFileName(raw, allowUnicode) {
    var s = String(raw === null || raw === undefined ? '' : raw);
    s = s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_');
    if (!allowUnicode) s = s.replace(/[^A-Za-z0-9._-]+/g, '_');
    s = s.replace(/[_\s]{2,}/g, '_').replace(/^[._\-\s]+/, '').replace(/[._\-\s]+$/, '');
    if (s === '.' || s === '..') s = '';
    return s;
  }

  /* 批量重命名核心：按模板拼出最终文件名 */
  function buildFileName(it, index, opts) {
    opts = opts || {};
    var s = State.settings;
    var ext = (opts && opts.ext) ? opts.ext : extOf(it.url, it.mime);
    var rawName = basenameOf(it.url).replace(/\.[a-z0-9]{2,5}$/i, '');
    var domain = (hostOf(it.url) || 'image').replace(/^www\./, '');
    var pad = clamp(s.seqPad === undefined ? 3 : s.seqPad, 1, 6);
    var start = clamp(s.seqStart === undefined ? 1 : s.seqStart, 0, 999999);
    var seq = String(start + (index || 0)).padStart(pad, '0');
    var tpl = String(s.nameTemplate || '').trim() || DEFAULT_SETTINGS.nameTemplate;

    var out = tpl
      .replace(/\{seq\}/gi, seq)
      .replace(/\{name\}/gi, rawName)
      .replace(/\{domain\}/gi, domain)
      .replace(/\{w\}/gi, it.w ? String(it.w) : '')
      .replace(/\{h\}/gi, it.h ? String(it.h) : '')
      .replace(/\{ext\}/gi, ext)
      .replace(/\{date\}/gi, fileStamp(new Date()));

    out = sanitizeFileName(out, opts.allowUnicode !== false);
    if (!out) out = seq || 'image';
    if (!/\.[a-z0-9]{2,5}$/i.test(out)) out += '.' + ext;
    return out.slice(0, 120);
  }

  function renderNamePreview() {
    var box = State.els.npreview;
    if (!box) return;
    var picked = State.items.filter(function (i) { return i.selected; }).slice(0, 3);
    if (!picked.length) picked = State.items.slice(0, 3);
    if (!picked.length) {
      box.innerHTML = '<div class="np-row"><span class="np-i">·</span>' +
        '<span class="np-n">扫描到图片后这里会显示文件名预览</span></div>';
      return;
    }
    var pvFmt = State.settings.outFormat || 'orig';
    var pvExt = pvFmt === 'jpg' ? 'jpg' : (pvFmt === 'png' ? 'png' : null);
    box.innerHTML = picked.map(function (it, i) {
      var name = buildFileName(it, i, { allowUnicode: true, ext: pvExt || undefined });
      return '<div class="np-row"><span class="np-i">' + (i + 1) + '</span>' +
        '<span class="np-n" title="' + esc(name) + '">' + esc(name) + '</span></div>';
    }).join('');
  }

  function exportLabel(sel) {
    var narrow = (window.innerWidth || 1200) < 1180;
    var base;
    if (State.canFolder) base = narrow ? '导出' : '保存到文件夹';
    else base = narrow ? 'ZIP' : '打包 ZIP';
    return sel ? base + '（' + sel + '）' : base;
  }

  function pickDirectory() {
    var win = getPageWindow();
    if (!win || typeof win.showDirectoryPicker !== 'function') return Promise.resolve(null);

    var cached = State.dirHandle;
    if (cached) {
      return Promise.resolve()
        .then(function () {
          return (typeof cached.queryPermission === 'function')
            ? cached.queryPermission({ mode: 'readwrite' }) : 'granted';
        })
        .then(function (perm) {
          if (perm === 'granted') return cached;
          if (typeof cached.requestPermission === 'function') {
            return cached.requestPermission({ mode: 'readwrite' }).then(function (p2) {
              return p2 === 'granted' ? cached : null;
            });
          }
          return null;
        })
        ['catch'](function () { return null; })
        .then(function (handle) {
          if (handle) return handle;
          State.dirHandle = null;
          return askDirectory(win);
        });
    }
    return askDirectory(win);
  }

  function askDirectory(win) {
    return win.showDirectoryPicker({ id: 'igg-export', mode: 'readwrite' })
      .then(function (handle) {
        State.dirHandle = handle;
        return handle;
      }, function (e) {
        if (e && (e.name === 'AbortError' || e.name === 'SecurityError')) return null;
        throw e;
      });
  }

  function writeFileToDir(dir, name, data) {
    return dir.getFileHandle(name, { create: true }).then(function (fh) {
      return fh.createWritable().then(function (writable) {
        return writable.write(data instanceof Blob ? data : new Blob([data]))
          .then(function () { return writable.close(); })
          ['catch'](function (e) {
            try { writable.abort(); } catch (e2) { /* ignore */ }
            throw e;
          });
      });
    });
  }

  /* 同名不覆盖：磁盘已有的自动改名 -2 / -3…；used 同时负责批内并发去重 */
  function reserveName(dir, name, used) {
    var m = /(\.[a-z0-9]{2,5})$/i.exec(name);
    var ext = m ? m[1] : '';
    var base = m ? name.slice(0, m.index) : name;

    function tryAt(i) {
      if (i >= 400) {
        var fallback = base + '-' + Date.now() + ext;
        used.add(fallback.toLowerCase());
        return Promise.resolve(fallback);
      }
      var candidate = i === 0 ? name : base + '-' + (i + 1) + ext;
      var key = candidate.toLowerCase();
      if (used.has(key)) return tryAt(i + 1);
      used.add(key);
      return dir.getFileHandle(candidate).then(function () {
        return tryAt(i + 1);            /* 已存在，试下一个 */
      }, function (e) {
        if (e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return candidate;
        throw e;
      });
    }
    return tryAt(0);
  }

  function runFolderExport(dir, picked) {
    var total = picked.length;
    var done = 0;
    var ok = 0;
    var fail = 0;
    var stopped = { value: false };
    var used = new Set();
    var convFail = 0;

    State.busy = true;
    State.stopped = stopped;
    if (State.els.dl) State.els.dl.disabled = true;
    setProgress(true, 0, total, '准备写入「' + dir.name + '」…');
    updateChrome();

    var pool = createPool(clamp(State.settings.concurrency, 1, 8));

    var jobs = picked.map(function (it, i) {
      return pool(function () {
        if (stopped.value) { done += 1; return null; }
        var src = it.data
          ? Promise.resolve({ data: it.data, mime: it.mime })
          : fetchImage(it.url, null);
        return src.then(function (r) {
          it.data = r.data;
          it.mime = r.mime;
          it.bytes = r.data.byteLength;
          it.status = 'ok';
          var fmt = State.settings.outFormat || 'orig';
          return convertImage(r.data, r.mime, fmt).then(function (out) {
            if (out.failed) convFail += 1;
            var wantExt = fmt === 'jpg' ? 'jpg' : (fmt === 'png' ? 'png' : null);
            var wanted = buildFileName(it, i, {
              allowUnicode: true,
              ext: (wantExt && !out.failed) ? wantExt : undefined
            });
            return reserveName(dir, wanted, used).then(function (name) {
              return writeFileToDir(dir, name, out.data).then(function () {
                ok += 1;
                it.savedAs = name;
              });
            });
          });
        })['catch'](function (e) {
          fail += 1;
          it.status = 'error';
          it.failReason = (e && e.message) || '写入失败';
          patchCard(it);
        }).then(function () {
          done += 1;
          setProgress(true, done, total,
            '已写入 ' + ok + ' / ' + total + (fail ? '（失败 ' + fail + '）' : ''));
        });
      });
    });

    Promise.all(jobs).then(function () {
      State.busy = false;
      setProgress(false);
      updateChrome();
      renderNamePreview();
      var msg = ok ? ('已把 ' + ok + ' 张图片写入「' + dir.name + '」') : '没有图片写入成功';
      if (fail) msg += '，' + fail + ' 张失败';
      if (convFail) msg += '，' + convFail + ' 张转换失败已存原格式';
      toast(msg, { duration: 5600 });
    })['catch'](function (e) {
      State.busy = false;
      setProgress(false);
      updateChrome();
      toast('写入文件夹出错：' + (e && e.message ? e.message : e));
    });
  }

  function exportToFolder() {
    if (State.busy) { toast('正在导出中，请稍候'); return; }
    var picked = State.items.filter(function (it) { return it.selected; });
    if (!picked.length) { toast('还没有勾选图片 —— 点图片右上角的方框即可勾选'); return; }
    if (!State.canFolder) {
      toast('当前页面不支持「写入文件夹」（需 Chrome/Edge + https），已改用 ZIP 打包');
      downloadSelected();
      return;
    }
    pickDirectory().then(function (dir) {
      if (!dir) { toast('已取消选择文件夹'); return; }
      runFolderExport(dir, picked);
    })['catch'](function (e) {
      toast('无法打开文件夹选择器：' + (e && e.message ? e.message : e));
    });
  }

  /* ============================================================
   * 20. 下载
   * ============================================================ */

  function setProgress(on, done, total, text) {
    var p = State.els.prog;
    if (!p) return;
    p.classList.toggle('on', !!on);
    if (!on) return;
    var pct = total ? Math.round((done / total) * 100) : 0;
    State.els.bar.style.width = pct + '%';
    State.els.ptxt.textContent = text || (done + ' / ' + total + '（' + pct + '%）');
  }

  function uniqueName(name, used) {
    var out = name;
    var n = 1;
    while (used.has(out)) {
      n += 1;
      var dot = name.lastIndexOf('.');
      out = dot > 0 ? name.slice(0, dot) + '_' + n + name.slice(dot) : name + '_' + n;
    }
    used.add(out);
    return out;
  }

  function fileStamp(d) {
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function downloadSelected() {
    if (State.busy) {
      toast('正在下载中，请稍候');
      return;
    }
    var picked = State.items.filter(function (it) { return it.selected; });
    if (!picked.length) {
      toast('还没有勾选图片 —— 点击图片右上角的方框即可勾选');
      return;
    }

    var total = picked.length;
    var done = 0;
    var fail = 0;
    var results = new Array(total);
    var stopped = { value: false };

    State.busy = true;
    State.stopped = stopped;
    State.els.dl.disabled = true;
    setProgress(true, 0, total, '准备中…');
    updateChrome();

    var pool = createPool(clamp(State.settings.concurrency, 1, 8));

    var jobs = picked.map(function (it, i) {
      return pool(function () {
        if (stopped.value) {
          done += 1;
          setProgress(true, done, total);
          return null;
        }
        if (it.data) {
          it.bytes = it.data.byteLength || it.data.length;
          results[i] = { it: it, data: it.data, mime: it.mime };
          done += 1;
          setProgress(true, done, total, '已取图 ' + done + '/' + total + (fail ? '（失败 ' + fail + '）' : ''));
          return null;
        }
        return fetchImage(it.url, null).then(function (r) {
          it.data = r.data;
          it.mime = r.mime;
          it.bytes = r.data.byteLength;
          it.status = 'ok';
          results[i] = { it: it, data: r.data, mime: r.mime };
        })['catch'](function (e) {
          fail += 1;
          it.status = 'error';
          it.failReason = (e && e.message) || '失败';
          patchCard(it);
        }).then(function () {
          done += 1;
          setProgress(true, done, total, '已取图 ' + done + '/' + total + (fail ? '（失败 ' + fail + '）' : ''));
        });
      });
    });

    var outFmt = State.settings.outFormat || 'orig';
    Promise.all(jobs).then(function () {
      return Promise.all(results.map(function (r) {
        if (!r) return null;
        return convertImage(r.data, r.mime, outFmt).then(function (out) { r.out = out; });
      }));
    }).then(function () {
      var files = [];
      var used = new Set();
      var convFail = 0;
      results.forEach(function (r, i) {
        if (!r) return;
        var out = r.out || { data: r.data, mime: r.mime, failed: false };
        if (out.failed) convFail += 1;
        var wantExt = outFmt === 'jpg' ? 'jpg' : (outFmt === 'png' ? 'png' : null);
        /* ZIP 内文件名强制 ASCII：中文名在部分解压工具（如 Info-ZIP）下会乱码甚至解不出来 */
        var name = uniqueName(buildFileName(r.it, i, {
          allowUnicode: false,
          ext: (wantExt && !out.failed) ? wantExt : undefined
        }), used);
        files.push({ name: name, data: out.data instanceof Uint8Array ? out.data : new Uint8Array(out.data) });
      });
      State.zipConvFail = convFail;

      if (!files.length) {
        finishDownload();
        toast('全部取图失败：目标站点可能做了防盗链。可在原页面右键「图片另存为」，或换个浏览器策略重试。');
        return;
      }

      var blob;
      try {
        blob = new Blob([buildZip(files)], { type: 'application/zip' });
      } catch (e) {
        finishDownload();
        toast('打包 ZIP 失败：' + (e && e.message ? e.message : '内存不足'));
        return;
      }

      var pageHost = (hostOf(location.href) || 'page').replace(/^www\./, '').replace(/[:.]/g, '-');
      var fname = 'images_' + pageHost + '_' + fileStamp(new Date()) + '.zip';
      saveBlob(blob, fname);
      finishDownload();
      toast('已打包 ' + files.length + ' 张图片 → ' + fname + (fail ? '（' + fail + ' 张取图失败）' : '') +
        (State.zipConvFail ? '（' + State.zipConvFail + ' 张转换失败已存原格式）' : ''),
        { duration: 5200 });
    })['catch'](function (e) {
      finishDownload();
      toast('下载出错：' + (e && e.message ? e.message : e));
    });

    function finishDownload() {
      State.busy = false;
      setProgress(false);
      updateChrome();
    }
  }

  /* ============================================================
   * 21. 懒加载触发
   * ============================================================ */

  function autoScrollAndRescan() {
    var startY = window.pageYOffset || document.documentElement.scrollTop || 0;
    var vh = window.innerHeight || 800;
    var docH = Math.max(
      document.documentElement.scrollHeight || 0,
      document.body ? document.body.scrollHeight : 0
    );
    var maxY = Math.max(0, docH - vh);
    if (maxY <= 4) {
      scanPage();
      toast('页面本来就没有滚动区，已重新扫描');
      return;
    }
    var y = startY;
    var step = Math.max(260, Math.floor(vh * 0.75));
    var guard = 0;
    toast('正在自动滚动触发懒加载…');
    var timer = setInterval(function () {
      guard += 1;
      y = Math.min(maxY, y + step);
      window.scrollTo(0, y);
      if (y >= maxY || guard > 80) {
        clearInterval(timer);
        setTimeout(function () {
          window.scrollTo(0, startY);
          scanPage();
          toast('懒加载触发完毕，已重新扫描页面');
        }, 800);
      }
    }, 200);
  }

  /* ============================================================
   * 22. 复制
   * ============================================================ */

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast('链接已复制');
    } catch (e) {
      toast('复制失败，请手动选择链接');
    }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('链接已复制'); }, function () { fallbackCopy(text); });
    } else {
      fallbackCopy(text);
    }
  }

  /* ============================================================
   * 23. 面板开关
   * ============================================================ */

  function openPanel() {
    if (!State.els.panel) return;
    if (State.els.panel.classList.contains('open')) return;
    State.els.panel.classList.add('open');
    if (!State.items.length) scanPage();
  }

  function closePanel() {
    if (!State.els.panel) return;
    if (State.els.lb.classList.contains('on')) { closeLightbox(); return; }
    if (State.els.drawer.classList.contains('open')) { closeDrawer(); return; }
    State.els.panel.classList.remove('open');
  }

  window.__IGG_OPEN__ = openPanel;

  /* ============================================================
   * 24. 事件绑定
   * ============================================================ */

  function bindEvents(shadow) {
    shadow.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('[data-act],[data-toggle],[data-filter]') : null;
      if (!t) return;

      /* 设置里的开关 */
      var swKey = t.getAttribute('data-toggle');
      if (swKey) {
        State.settings[swKey] = !State.settings[swKey];
        t.setAttribute('aria-checked', String(State.settings[swKey]));
        saveSettings();
        renderGrid();
        return;
      }

      /* 筛选 chip */
      var filter = t.getAttribute('data-filter');
      if (filter) {
        State.filter = filter;
        State.els.filters.querySelectorAll('[data-filter]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.getAttribute('data-filter') === filter));
        });
        lastClickIndex = -1;
        renderGrid();
        return;
      }

      var act = t.getAttribute('data-act');
      var card = t.closest('.card');
      var it = card ? findItem(card.getAttribute('data-id')) : null;

      switch (act) {
        case 'open': openPanel(); break;
        case 'close': closePanel(); break;
        case 'settings': toggleDrawer(); break;
        case 'drawer-close': closeDrawer(); break;
        case 'rescan': scanPage(); toast('已重新扫描页面'); break;
        case 'lazy': autoScrollAndRescan(); break;
        case 'select-all': setAllVisibleSelected(true); break;
        case 'invert':
          var flipped = 0;
          State.visible.forEach(function (x) { x.selected = !x.selected; if (x.selected) flipped += 1; });
          syncVisibleSelection();
          toast('已反选，当前勾选 ' + flipped + ' 张');
          break;
        case 'select-safe': selectSafeImages(); break;
        case 'deselect-all': deselectAll(); break;
        case 'download': downloadSelected(); break;
        case 'export': exportToFolder(); break;
        case 'cancel-download':
          if (State.stopped) { State.stopped.value = true; toast('已停止取图，正在打包已完成的部分'); }
          break;

        case 'toggle': if (it) toggleItem(it, e.shiftKey); break;
        case 'preview': if (it) openLightbox(it); break;
        
        case 'block':
          if (it) {
            if (e.shiftKey) blockItem(it, 'host');
            else if (e.altKey) blockItem(it, 'exact');
            else openBlockMenu(it, t);
          }
          break;
        case 'bl-gran':
          var bg = t.getAttribute('data-gran');
          var bt = State.blockTarget;
          closeBlockMenu();
          if (bt) blockItem(bt, bg || 'exact');
          break;
        case 'copy': if (it) copyText(it.url); break;

        case 'lb-close': closeLightbox(); break;
        case 'lb-prev': stepLightbox(-1); break;
        case 'lb-next': stepLightbox(1); break;
        case 'lb-toggle':
          var cur = currentLightboxItem();
          if (cur) { cur.selected = !cur.selected; updateOneClass(cur); toast(cur.selected ? '已勾选这张' : '已取消勾选'); }
          break;
        case 'lb-block':
          var curb = currentLightboxItem();
          if (curb) {
            if (e.shiftKey) blockItem(curb, 'host');
            else if (e.altKey) blockItem(curb, 'exact');
            else openBlockMenu(curb, t);
          }
          break;
        case 'lb-download':
          var cud = currentLightboxItem();
          if (cud) downloadOne(cud);
          break;
        case 'lb-open':
          var curo = currentLightboxItem();
          if (curo) window.open(curo.url, '_blank', 'noopener');
          break;

        case 'bl-add':
          addBlockFromInput(State.els.blinput.value);
          State.els.blinput.value = '';
          break;
        case 'bl-del':
          var row = t.closest('[data-blid]');
          if (row) {
            var bid = row.getAttribute('data-blid');
            State.blocklist = State.blocklist.filter(function (x) { return x.id !== bid; });
            saveBlocklist();
            State.items.forEach(function (x) {
              if (x.blocked && x.blocked.id === bid) {
                x.blocked = matchBlocklist(x.url, State.blocklist);
                x.ad = false;
                x.adScore = 0;
                x.adReasons = [];
                reanalyze(x);
                patchCard(x);
              }
            });
            renderBlocklist();
            renderGrid();
          }
          break;
        case 'clear-bl':
          if (State.blocklist.length && !window.confirm('确定清空全部 ' + State.blocklist.length + ' 条黑名单？')) break;
          State.blocklist = [];
          saveBlocklist();
          State.items.forEach(function (x) {
            if (x.blocked) { x.blocked = null; x.ad = false; x.adScore = 0; x.adReasons = []; reanalyze(x); }
          });
          renderBlocklist();
          renderGrid();
          toast('黑名单已清空');
          break;
        case 'reset-settings':
          State.settings = Object.assign({}, DEFAULT_SETTINGS);
          saveSettings();
          syncDrawerValues();
          reanalyzeAll();
          renderGrid();
          toast('已恢复默认设置');
          break;
        case 'toast-close': hideToast(); break;
        case 'toast-undo': hideToast(); break;
        default: break;
      }
    });

    shadow.addEventListener('input', function (e) {
      var el = e.target;
      if (!el || !el.getAttribute) return;
      var key = el.getAttribute('data-set');
      if (!key) return;
      var raw = el.value;
      var value = (el.tagName === 'SELECT') ? raw : Number(raw);
      if (el.tagName !== 'SELECT' && (!isFinite(value))) return;
      applySettingChange(key, value);
    });

    shadow.addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.getAttribute) return;
      if (el.tagName === 'SELECT' && el.getAttribute('data-set')) {
        applySettingChange(el.getAttribute('data-set'), el.value);
      }
      if (el.getAttribute && el.getAttribute('data-role') === 'sort') {
        State.sort = el.value;
        renderGrid();
      }
    });

    shadow.addEventListener('keydown', function (e) {
      if (!e.target || !e.target.getAttribute) return;
      if (e.target.getAttribute('data-role') === 'blinput' && e.key === 'Enter') {
        e.preventDefault();
        addBlockFromInput(e.target.value);
        e.target.value = '';
      }
      if (e.target.getAttribute('data-role') === 'q' && e.key === 'Escape') {
        e.target.value = '';
        State.query = '';
        renderGrid();
      }
    });

    /* 搜索防抖 */
    var searchTimer = null;
    shadow.addEventListener('input', function (e) {
      if (!e.target || e.target.getAttribute('data-role') !== 'q') return;
      var v = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        State.query = v;
        lastClickIndex = -1;
        renderGrid();
      }, 180);
    });

    /* 无限滚动加载更多卡片 */
    State.els.grid.addEventListener('scroll', function () {
      var g = State.els.grid;
      if (State.shown >= State.visible.length) return;
      if (g.scrollTop + g.clientHeight > g.scrollHeight - 700) appendBatch(90);
    }, { passive: true });

    /* 缩略图加载失败提示 */
    State.els.grid.addEventListener('error', function (e) {
      var img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      var thumb = img.parentElement;
      if (!thumb || thumb.querySelector('.err')) return;
      var tip = document.createElement('div');
      tip.className = 'err';
      tip.textContent = '缩略图加载失败';
      thumb.appendChild(tip);
    }, true);

    /* 点击遮罩区域关闭：抽屉打开时点面板空白处 */
    State.els.panel.addEventListener('mousedown', function (e) {
      if (!State.els.drawer.classList.contains('open')) return;
      var d = State.els.drawer;
      if (d.contains(e.target)) return;
      if (e.target.closest && e.target.closest('[data-act="settings"]')) return;
      closeDrawer();
    });

    document.addEventListener('keydown', onKeyDown, true);
  }

  function onKeyDown(e) {
    var panelOpen = State.els.panel && State.els.panel.classList.contains('open');

    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'i' || e.key === 'I' || e.code === 'KeyI')) {
      e.preventDefault();
      if (panelOpen) closePanel(); else openPanel();
      return;
    }
    if (!panelOpen) return;

    if (e.key === 'Escape') {
      var tn = e.target && e.target.tagName;
      if (tn === 'INPUT' || tn === 'TEXTAREA') return; /* 交给面板内控件自己处理 */
      e.preventDefault();
      e.stopPropagation();
      if (State.els.drawer.classList.contains('open')) { closeDrawer(); return; }
      if (State.els.lb.classList.contains('on')) { closeLightbox(); return; }
      State.els.panel.classList.remove('open');
      return;
    }
    if (State.els.lb.classList.contains('on')) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
      return;
    }
    if (e.key === 'a' || e.key === 'A') {
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setAllVisibleSelected(true);
      }
    }
  }

  function findItem(id) {
    for (var i = 0; i < State.items.length; i++) {
      if (State.items[i].id === id) return State.items[i];
    }
    return null;
  }

  /* ============================================================
   * 25. 初始化
   * ============================================================ */

  function init() {
    State.canFolder = detectFolderSupport();

    var host = document.createElement('div');
    host.setAttribute(ROOT_ATTR, '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483000;pointer-events:none;display:block;';

    var shadow;
    try {
      shadow = host.attachShadow({ mode: 'open' });
    } catch (e) {
      return;
    }

    var style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);

    var scene = document.createElement('div');
    shadow.appendChild(scene);

    buildPanel(scene);
    bindEvents(shadow);

    (document.body || document.documentElement).appendChild(host);

    try {
      window.addEventListener('resize', function () {
        if (State.els.panel && State.els.panel.classList.contains('open')) updateChrome();
      }, { passive: true });
    } catch (e) { /* ignore */ }

    if (State.blocklist.length === 0) {
      /* 首次使用：给一点引导 */
      setTimeout(function () {
        if (!State.els.panel.classList.contains('open')) {
          try { console.info('[图鉴] 已就绪：右下角图标或 Alt+I 打开图片面板'); } catch (e) { /* ignore */ }
        }
      }, 600);
    }

    if (hasGM.menu) {
      try {
        GM_registerMenuCommand('图鉴 · 打开图片面板', openPanel);
        GM_registerMenuCommand('图鉴 · 重新扫描页面', function () { openPanel(); scanPage(); });
      } catch (e) { /* ignore */ }
    }

    /* 供高级用户 / 自动化测试使用 */
    window.__IGG__ = {
      version: VERSION,
      state: State,
      open: openPanel,
      close: function () { State.els.panel.classList.remove('open'); },
      scan: scanPage,
      collect: collectImages,
      buildZip: buildZip,
      analyze: analyzeItem,
      blockItem: blockItem,
      makeBlockEntry: makeBlockEntry,
      matchBlocklist: matchBlocklist,
      download: downloadSelected,
      exportToFolder: exportToFolder,
      buildFileName: buildFileName,
      render: renderGrid
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();