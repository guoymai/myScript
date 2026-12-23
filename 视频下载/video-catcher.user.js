// ==UserScript==
// @name         视频嗅探 · 网页视频下载器（可选分辨率）
// @name:en      Video Catcher · Page Video Downloader
// @namespace    dumate.video-catcher
// @version      2.2.4
// @description  嗅探当前页面上的视频：读取 <video>、拦截已加载的 mp4/m3u8 请求，解析 HLS 主播放列表的分辨率档位，按你选定的分辨率下载成单个文件；对 x.com（X）做了专门适配：优先抓取「音视频合一」的 mp4 直链，音轨分离源在下载视频后自动附带音频轨，不再下载出无声视频；下载图标直接嵌入播放器控制栏按钮排（与全屏/分享并排，X 改版自动回退为悬浮按钮）；每 24 小时自动检查新版本，发现新版会在面板提示并可一键安装。
// @author       DuMate
// @license      MIT
// @match        *://*/*
// @exclude      *://chrome.google.com/webstore/*
// @exclude      *://chromewebstore.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        unsafeWindow
// @updateURL    https://raw.githubusercontent.com/guoymai/myScript/master/%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/video-catcher.user.js
// @downloadURL  https://raw.githubusercontent.com/guoymai/myScript/master/%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/video-catcher.user.js
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==

/* eslint-disable no-empty */

(function () {
  'use strict';

  var VERSION = '2.2.4';

  /* ============================================================
   * 0. 常量与默认配置
   * ============================================================ */

  var STORE_KEY = { settings: 'vc.settings.v1', upd: 'vc.upd.v1', panelPos: 'vc.panelPos.v1' };

  /* pref：默认画质偏好
   *   max  最高可用
   *   min  最低可用
   *   1080 / 720 / 480 / 360  目标「短边」像素（竖屏 720x1280 也算 720p）
   * 规则：命中同档取最高码率；未命中取「不超过目标的最大档」；全部高于目标时取最低档。 */
  /* 默认屏蔽的来源域名：X 的静态资源域（动态 emoji / 界面动效的 mp4、m3u8），不是推文正片 */
  var DEFAULT_BLOCK_HOSTS = ['abs.twimg.com', 'abs-0.twimg.com', 'ton.twimg.com'];

  var DEFAULT_SETTINGS = {
    pref: '720',
    concurrency: 3,     // HLS 分片并发数
    autoHls: true,      // 捕获到 m3u8 时自动解析档位
    blockHosts: DEFAULT_BLOCK_HOSTS.slice(), // 屏蔽的来源域名（按后缀匹配）
    mode: 'serial',     // 下载方式：serial 按序（一个一个来）| parallel 并行（多个同时）
    parallel: 3,        // 并行时同时下载的任务数
    autoPage: false,    // 本页下载完成后自动往下翻
    maxPages: 5,        // 自动翻页最多几页
    pinVideos: true,    // 视频旁按钮：找得到控制栏时嵌入控制栏（唯一形态），找不到时悬浮显示
    panelDrag: true     // 按住面板标题栏可拖动位置
  };

  var PREFS = ['max', '1080', '720', '480', '360', 'min'];

  /* 视为「视频资源」的后缀 */
  var MEDIA_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|flv|m3u8|mpd)(?:$|[?#])/i;
  /* 明显不是正片的资源（广告、预览切片、贴图） */
  var SKIP_URL_RE = /(\/thumb\/|\/poster\/|\.vtt(?:$|[?#])|\.srt(?:$|[?#])|\/tile\/|sprite|preview\.mp4|sample\.mp4)/i;
  /* 站点适配：x.com / twitter.com */
  var TW_HOST_RE = /(^|\.)(x|twitter)\.com$/i;
  var TW_MEDIA_HOST_RE = /(^|\.)video\.twimg\.com$/i;
  var TW_PATH_ID_RE = /\/(amplify_video|ext_tw_video)\/(\d+)/i;
  var TW_RES_IN_PATH_RE = /\/(\d{2,5})x(\d{2,5})\//;
  /* x.com 视频封面：pbs.twimg.com/(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)/<媒体ID>/ */
  var TW_THUMB_PATH_RE = /\/(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/(\d+)\//i;
  /* 页面里能拿到作者名的选择器（x.com） */
  var TW_AUTHOR_SEL = '[data-testid="User-Name"] a[role="link"] span';
  /* x.com 音轨分离的音频媒体列表（…/audio/…m3u8），单独识别，不当作画质档位 */
  var TW_AUDIO_PATH_RE = /\/audio(?:\/|[^/]*\.m3u8)/i;
  /* x.com GraphQL 接口（推文详情等）响应里带 video_info.variants 的 mp4 直链 */
  var GRAPHQL_URL_RE = /\/i\/api\/graphql\//i;

  var hasGM = {
    xhr: typeof GM_xmlhttpRequest === 'function',
    get: typeof GM_getValue === 'function',
    set: typeof GM_setValue === 'function',
    menu: typeof GM_registerMenuCommand === 'function',
    openTab: typeof GM_openInTab === 'function'
  };

  /* ============================================================
   * 1. 基础工具
   * ============================================================ */

  function noop() {}

  function resolveUrl(href, base) {
    if (!href) return '';
    try {
      var u = new URL(href, base || (typeof location !== 'undefined' ? location.href : undefined));
      return u.href;
    } catch (e) {
      return href;
    }
  }

  function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }

  function shortSide(v) {
    var w = v && (v.width || v.w) || 0;
    var h = v && (v.height || v.h) || 0;
    return Math.min(w || h || 0, h || w || 0) || 0;
  }

  function fmtBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function sanitizeName(name) {
    var s = String(name || 'video');
    s = s.replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/\s+/g, '_');
    s = s.replace(/^[_.\-]+|[_.\-]+$/g, '');
    if (s.length > 120) s = s.slice(0, 120);
    return s || 'video';
  }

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
        var ls = typeof localStorage !== 'undefined' ? localStorage.getItem('vc:' + key) : null;
        return ls ? JSON.parse(ls) : fallback;
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      var raw;
      try { raw = JSON.stringify(value); } catch (e) { return; }
      try {
        if (hasGM.set) { GM_setValue(key, raw); return; }
      } catch (e) { /* ignore */ }
      try { localStorage.setItem('vc:' + key, raw); } catch (e) { /* ignore */ }
    }
  };

  function loadSettings() {
    var s = Store.get(STORE_KEY.settings, null);
    var out = {};
    var k;
    for (k in DEFAULT_SETTINGS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
        out[k] = (s && s[k] !== undefined) ? s[k] : DEFAULT_SETTINGS[k];
      }
    }
    if (PREFS.indexOf(out.pref) < 0) out.pref = DEFAULT_SETTINGS.pref;
    if (!Array.isArray(out.blockHosts)) out.blockHosts = DEFAULT_BLOCK_HOSTS.slice();
    out.blockHosts = out.blockHosts
      .filter(function (h) { return typeof h === 'string' && h; })
      .map(function (h) { return h.toLowerCase().replace(/^\./, ''); });
    if (out.mode !== 'parallel') out.mode = 'serial';
    out.parallel = Math.max(1, Math.min(8, parseInt(out.parallel, 10) || DEFAULT_SETTINGS.parallel));
    out.autoPage = !!out.autoPage;
    out.maxPages = Math.max(1, Math.min(50, parseInt(out.maxPages, 10) || DEFAULT_SETTINGS.maxPages));
    out.pinVideos = out.pinVideos !== false;
    out.panelDrag = out.panelDrag !== false;
    return out;
  }

  /* ============================================================
   * 2. 核心：URL 识别、分组、分辨率解析
   * ============================================================ */

  function hostOf(url) {
    try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
  }

  /* host 是否命中屏蔽列表（精确匹配或子域） */
  function isBlockedHost(host, list) {
    if (!host) return false;
    var arr = list || (State.settings && State.settings.blockHosts) || [];
    for (var i = 0; i < arr.length; i++) {
      var b = arr[i];
      if (!b) continue;
      if (host === b || host.slice(-(b.length + 1)) === '.' + b) return true;
    }
    return false;
  }

  /* 该 URL 是否值得当作视频资源收集 */
  function isMediaUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (/^(blob|data|mediastream):/i.test(url)) return false;
    if (!/^https?:/i.test(url)) return false;
    if (SKIP_URL_RE.test(url)) return false;
    return MEDIA_EXT_RE.test(url);
  }

  /* 'hls' | 'mp4' | 'other' */
  function classifyUrl(url) {
    if (/\.m3u8(?:$|[?#])/i.test(url)) return 'hls';
    if (/\.(mp4|m4v|mov)(?:$|[?#])/i.test(url)) return 'mp4';
    if (/\.(webm|mkv|flv)(?:$|[?#])/i.test(url)) return 'mp4';
    return 'other';
  }

  /* x.com 的媒体 ID：同一段视频的多种码率会归到一组 */
  function mediaKeyOf(url) {
    var m = TW_PATH_ID_RE.exec(url || '');
    if (m && TW_MEDIA_HOST_RE.test(hostOf(url))) return 'tw:' + m[2];
    var host = hostOf(url);
    var path = '';
    try { path = new URL(url).pathname; } catch (e) { path = url; }
    /* 去掉码率/分片路径，让同一视频的多个档位尽量合并 */
    path = path.replace(/\/vid\/[^/]+\/\d+x\d+\//i, '/vid/').replace(/\/[^/]*\.(mp4|m3u8)$/i, '');
    return host + '|' + path;
  }

  /* 从 URL 路径里读分辨率：.../vid/avc1/1280x720/xxx.mp4 */
  function resFromUrl(url) {
    var m = TW_RES_IN_PATH_RE.exec(url || '');
    if (!m) return null;
    var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    if (!a || !b) return null;
    return { width: a, height: b };
  }

  function resLabel(width, height) {
    if (!width && !height) return '未知画质';
    var short = Math.min(width || height, height || width);
    return short + 'p';
  }

  function variantLabel(v) {
    var label = resLabel(v.width, v.height);
    var dims = (v.width && v.height) ? (v.width + '×' + v.height) : '';
    var kbps = v.bandwidth ? (Math.round(v.bandwidth / 1000) + ' kbps') : '';
    var parts = [label];
    if (dims) parts.push(dims);
    if (kbps) parts.push(kbps);
    if (v.audio) parts.push('有声');
    return parts.join(' · ');
  }

  /* ============================================================
   * 3. 核心：m3u8 解析（#EXT-X-STREAM-INF 档位 + 媒体播放列表分片）
   * ============================================================ */

  /* 解析 '#EXT-X-STREAM-INF:BANDWIDTH=123,RESOLUTION=1280x720,CODECS="a,b"' */
  function parseAttributes(line) {
    var out = {};
    var idx = line.indexOf(':');
    var body = idx >= 0 ? line.slice(idx + 1) : '';
    var re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
    var m;
    while ((m = re.exec(body))) {
      var key = m[1].toUpperCase();
      var val = m[2] || '';
      if (val.charAt(0) === '"') val = val.slice(1, -1);
      out[key] = val;
    }
    return out;
  }

  /**
   * 解析 m3u8 文本。
   * 返回：
   * {
   *   isMaster, isMedia, encrypted,
   *   variants: [{url, bandwidth, width, height, codecs, audioGroup, frameRate}],
   *   audioGroups: [{groupId, url, name, lang, def}],
   *   segments: [{url, duration}], initUrl, targetDuration
   * }
   */
  function hasPrefix(line, prefix) {
    return line.slice(0, prefix.length) === prefix;
  }

  function parsePlaylist(text, baseUrl) {
    var res = {
      isMaster: false, isMedia: false, encrypted: false,
      variants: [], audioGroups: [], segments: [], initUrl: null, targetDuration: 0
    };
    if (!text || typeof text !== 'string') return res;
    var lines = text.split(/\r?\n/);
    var pendingInf = null;
    var pendingDur = 0;
    var i, line, raw, attrs;

    for (i = 0; i < lines.length; i++) {
      raw = lines[i];
      line = raw.trim();
      if (!line) continue;

      if (hasPrefix(line, '#EXT-X-STREAM-INF:')) {
        res.isMaster = true;
        pendingInf = parseAttributes(line);
        continue;
      }
      if (hasPrefix(line, '#EXT-X-MEDIA:')) {
        attrs = parseAttributes(line);
        if ((attrs.TYPE || '').toUpperCase() === 'AUDIO') {
          res.audioGroups.push({
            groupId: attrs['GROUP-ID'] || '',
            url: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
            name: attrs.NAME || '',
            lang: attrs.LANGUAGE || '',
            def: (attrs.DEFAULT || '').toUpperCase() === 'YES'
          });
        }
        continue;
      }
      if (hasPrefix(line, '#EXT-X-MAP:')) {
        attrs = parseAttributes(line);
        if (attrs.URI) res.initUrl = resolveUrl(attrs.URI, baseUrl);
        continue;
      }
      if (hasPrefix(line, '#EXT-X-KEY:')) {
        attrs = parseAttributes(line);
        if ((attrs.METHOD || '').toUpperCase() !== 'NONE') res.encrypted = true;
        continue;
      }
      if (hasPrefix(line, '#EXTINF:')) {
        pendingDur = parseFloat(line.slice(8)) || 0;
        continue;
      }
      if (hasPrefix(line, '#EXT-X-TARGETDURATION:')) {
        res.targetDuration = parseFloat(line.slice(22)) || 0;
        continue;
      }
      if (line.charAt(0) === '#') continue;

      /* URI 行 */
      var abs = resolveUrl(line, baseUrl);
      if (pendingInf) {
        var w = 0, h = 0;
        if (pendingInf.RESOLUTION) {
          var mm = /^(\d+)x(\d+)$/.exec(pendingInf.RESOLUTION);
          if (mm) { w = parseInt(mm[1], 10); h = parseInt(mm[2], 10); }
        }
        var codecs = pendingInf.CODECS || '';
        /* 只有音频的档位（如 Apple 示例里的 gear0）不该出现在「分辨率」里 */
        var hasVideo = !!w || /avc1|avc3|hvc1|hev1|vp0?8|vp0?9|av01|mp4v|dvh/i.test(codecs);
        res.variants.push({
          url: abs,
          bandwidth: parseInt(pendingInf.BANDWIDTH, 10) || 0,
          width: w,
          height: h,
          codecs: codecs,
          hasVideo: hasVideo,
          audioGroup: pendingInf.AUDIO || '',
          frameRate: parseFloat(pendingInf['FRAME-RATE']) || 0
        });
        pendingInf = null;
      } else {
        res.segments.push({ url: abs, duration: pendingDur });
        pendingDur = 0;
      }
    }
    res.isMedia = !res.isMaster && res.segments.length > 0;
    return res;
  }

  /* ============================================================
   * 4. 核心：按偏好选档（分辨率参数的核心规则）
   * ============================================================ */

  /* 档位排序：分辨率升序；同分辨率「有声（音视频合一）」优先，再比码率 */
  function variantCmp(a, b) {
    var d = shortSide(a) - shortSide(b);
    if (d) return d;
    d = (a.audio ? 1 : 0) - (b.audio ? 1 : 0);
    if (d) return d;
    return (a.bandwidth || 0) - (b.bandwidth || 0);
  }

  function pickVariant(variants, pref) {
    var list = (variants || []).filter(function (v) { return v && v.url; });
    if (!list.length) return null;
    list = list.slice().sort(variantCmp);
    /* 混在档位里的纯音频流不算「画质」，选档时排除（未知信息的一律当视频） */
    var videoList = list.filter(function (v) { return v.hasVideo !== false; });
    if (videoList.length) list = videoList;

    if (pref === 'max') return list[list.length - 1];
    if (pref === 'min') return list[0];
    var target = parseInt(pref, 10);
    if (!target) target = 720;

    var exact = list.filter(function (v) { return shortSide(v) === target; });
    if (exact.length) return exact[exact.length - 1];           /* 同档取最高码率 */

    var lower = list.filter(function (v) { return shortSide(v) && shortSide(v) <= target; });
    if (lower.length) return lower[lower.length - 1];            /* 不超过目标的最大档 */

    return list[0];                                             /* 全部高于目标：取最低档 */
  }

  function prefLabel(pref) {
    if (pref === 'max') return '最高画质';
    if (pref === 'min') return '最低画质';
    return parseInt(pref, 10) + 'p 优先';
  }

  /* ============================================================
   * 5. 核心：文件命名
   * ============================================================ */

  /* 文件名宽松清理：去掉文件系统非法字符，保留空格与中文
   （命名形如「ktv 美女@joohyun520.mp4」，空格是内容的一部分） */
  function sanitizeNameLoose(s) {
    s = String(s || '').replace(/[\\/:*?"<>|#]+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, '');
    if (s.length > 80) s = s.slice(0, 80).trim();
    return s;
  }

  function buildFileName(info) {
    info = info || {};
    var ext = info.ext || 'mp4';
    var author = info.author ? String(info.author).replace(/^@/, '') : '';

    if (author) {
      /* 用户偏好命名：推文内容开头 + @作者，如「ktv 美女@joohyun520.mp4」 */
      var text = '';
      if (info.title) {
        text = String(info.title)
          .replace(/https?:\/\/\S+/g, '')      /* 推文里的链接剔除 */
          .replace(/\s+/g, ' ')
          .trim();
        if (text.length > 30) text = text.slice(0, 30).trim();
      }
      var name = text ? text + '@' + author : '@' + author;
      if (info.seq) name += '_' + String(info.seq);
      name = sanitizeNameLoose(name);
      return /\.[a-z0-9]+$/i.test(name) ? name : (name + '.' + ext);
    }

    /* 非 X 或信息不全：回退站点_媒体ID_画质 */
    var site = info.site || (hostOf(info.url) || 'video');
    site = site.replace(/^www\./i, '');
    var head = site.split('.')[0] || site;
    var resPart = '';
    if (info.width || info.height) {
      resPart = Math.min(info.width || info.height, info.height || info.width) + 'p';
    }
    var idPart = info.mediaId || '';
    var bits = [sanitizeName(head)];
    if (idPart) bits.push(idPart);
    if (resPart) bits.push(resPart);
    if (info.seq) bits.push(String(info.seq));
    var name2 = sanitizeName(bits.join('_'));
    return /\.[a-z0-9]+$/i.test(name2) ? name2 : (name2 + '.' + ext);
  }

  /* ============================================================
   * 6. 网络嗅探：PerformanceObserver + fetch/XHR 钩子
   * ============================================================ */

  var Net = {
    seen: Object.create(null),
    order: [],
    handlers: [],
    seenCount: 0,
    on: function (fn) { if (typeof fn === 'function') this.handlers.push(fn); },
    add: function (url, via, gen) {
      if (!url) return;
      var clean = url.split('#')[0];
      var thumbKey = thumbKeyOf(clean);
      if (!thumbKey && (!isMediaUrl(clean) || isBlockedHost(hostOf(clean)))) return;
      /* 去重按「URL + 世代」：同一个地址在新页面要能重新采集，
       * 但同一世代内重复上报不重复处理 */
      var g = (gen === undefined ? State.gen : gen);
      var seenKey = g + '|' + clean;
      if (this.seen[seenKey]) return;
      this.seen[seenKey] = { url: clean, via: via || 'net', thumbKey: thumbKey, at: Date.now(), gen: g };
      this.order.push(seenKey);
      this.seenCount++;
      /* seen 表跨世代保留，用久了会涨；超量时丢掉最老的一批（Object 插入序即时间序） */
      if (this.seenCount > 4000) {
        var oldest = this.order.slice(0, 1500);
        for (var k = 0; k < oldest.length; k++) {
          if (this.seen[oldest[k]]) { delete this.seen[oldest[k]]; this.seenCount--; }
        }
        this.order = this.order.slice(1500);
      }
      for (var i = 0; i < this.handlers.length; i++) {
        try { this.handlers[i](this.seen[seenKey]); } catch (e) { /* ignore */ }
      }
    }
  };

  function pageWindow() {
    try {
      if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
    } catch (e) { /* ignore */ }
    return typeof window !== 'undefined' ? window : null;
  }

  function hookNetwork() {
    var W = pageWindow();
    if (!W) return;

    /* 6.1 PerformanceObserver：不碰页面对象，拿到所有已加载的资源 */
    try {
      if (typeof PerformanceObserver === 'function') {
        var po = new PerformanceObserver(function (list) {
          var ents = list.getEntries() || [];
          /* 记录上报时的页面世代：观察者可能延迟上报，切页后这些条目属于旧页面 */
          var gen = State.gen;
          for (var i = 0; i < ents.length; i++) {
            if (ents[i] && ents[i].name) Net.add(ents[i].name, 'perf', gen);
          }
        });
        po.observe({ entryTypes: ['resource'] });
      }
    } catch (e) { /* ignore */ }

    /* 6.2 钩住 fetch：视频站点多数用 fetch/XHR 取 m3u8；
     * x.com 的 GraphQL 响应额外读一遍正文，抓「音视频合一」的 mp4 直链 */
    try {
      var origFetch = W.fetch;
      if (typeof origFetch === 'function' && !origFetch.__vcHooked) {
        var wrapped = function (input) {
          var abs = '';
          try {
            var u = (typeof input === 'string') ? input : (input && input.url);
            if (u) {
              abs = resolveUrl(u);
              Net.add(abs, 'fetch', State.gen);
            }
          } catch (e) { /* ignore */ }
          var p = origFetch.apply(this, arguments);
          try {
            if (abs && looksTwGraphql(abs)) {
              /* 记下发起请求时的世代：响应回来可能已经切过页了，
               * 那时这份 GraphQL 属于旧页面，不该混进新列表 */
              var gen = State.gen;
              p.then(function (r) {
                try {
                  if (r && typeof r.clone === 'function') {
                    r.clone().text().then(function (txt) { ingestGraphqlText(txt, gen); }, noop).catch(noop);
                  }
                } catch (e) { /* ignore */ }
              }).catch(noop);
            }
          } catch (e) { /* ignore */ }
          return p;
        };
        wrapped.__vcHooked = true;
        W.fetch = wrapped;
      }
    } catch (e) { /* ignore */ }

    /* 6.3 钩住 XMLHttpRequest.open / send */
    try {
      var X = W.XMLHttpRequest;
      if (X && X.prototype && !X.prototype.open.__vcHooked) {
        var origOpen = X.prototype.open;
        var newOpen = function (method, url) {
          try { if (url) Net.add(resolveUrl(url), 'xhr', State.gen); } catch (e) { /* ignore */ }
          return origOpen.apply(this, arguments);
        };
        newOpen.__vcHooked = true;
        X.prototype.open = newOpen;
      }
      if (X && X.prototype && X.prototype.send && !X.prototype.send.__vcHooked) {
        var origSend = X.prototype.send;
        var newSend = function () {
          var x = this;
          try {
            /* 记下发起请求时的世代：响应回来可能已经切过页了 */
            var gen = State.gen;
            x.addEventListener('load', function () {
              try {
                var u2 = x.responseURL || '';
                if (u2 && looksTwGraphql(u2) && (!x.responseType || x.responseType === 'text' || x.responseType === 'json')) {
                  var txt = x.responseType === 'json'
                    ? (x.response ? JSON.stringify(x.response) : '')
                    : x.responseText;
                  ingestGraphqlText(txt, gen);
                }
              } catch (e) { /* ignore */ }
            });
          } catch (e) { /* ignore */ }
          return origSend.apply(this, arguments);
        };
        newSend.__vcHooked = true;
        X.prototype.send = newSend;
      }
    } catch (e) { /* ignore */ }
  }

  /* ============================================================
   * 6.5 x.com GraphQL 响应：提取「音视频合一」的 mp4 直链
   * x.com 网页播放器走 HLS 音轨分离流（variant 只有视频分片，直接下载无声）；
   * 推文接口响应里另有带音频的 mp4 直链（video_info.variants），
   * 在这里捕获并并入同一组，选档时优先使用。
   * ============================================================ */

  function looksTwGraphql(url) {
    try {
      if (!TW_HOST_RE.test(hostOf(location.href))) return false;
    } catch (e) { return false; }
    return GRAPHQL_URL_RE.test(url || '');
  }

  function ingestGraphqlText(text, gen) {
    if (!text || typeof text !== 'string' || text.length > 8000000) return;
    if (text.indexOf('video_info') < 0) return;
    var data;
    try { data = JSON.parse(text); } catch (e) { return; }
    walkVideoInfo(data, 0, gen);
  }

  function walkVideoInfo(node, depth, gen) {
    if (!node || typeof node !== 'object' || depth > 26) return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) walkVideoInfo(node[i], depth + 1, gen);
      return;
    }
    var vi = node.video_info || node.videoInfo;
    if (vi && Array.isArray(vi.variants) && vi.variants.length) {
      for (var k = 0; k < vi.variants.length; k++) {
        var va = vi.variants[k];
        if (!va || va.content_type !== 'video/mp4' || !va.url) continue;
        var idm = TW_PATH_ID_RE.exec(va.url);
        var key = (idm && TW_MEDIA_HOST_RE.test(hostOf(va.url))) ? 'tw:' + idm[2] : mediaKeyOf(va.url);
        var group = ensureGroup(key, { url: va.url }, gen);
        var r = resFromUrl(va.url);
        addVariant(group, {
          url: va.url,
          kind: 'mp4',
          width: r ? r.width : 0,
          height: r ? r.height : 0,
          bandwidth: parseInt(va.bitrate, 10) || 0,
          audio: true,
          from: 'api'
        });
        if (idm && !group.mediaId) group.mediaId = idm[2];
      }
      return;
    }
    for (var key2 in node) {
      if (Object.prototype.hasOwnProperty.call(node, key2)) walkVideoInfo(node[key2], depth + 1, gen);
    }
  }

  /* ============================================================
   * 7. 采集：DOM 视频 + 网络资源 → 分组
   * ============================================================ */

  var State = {
    settings: null,
    groups: Object.create(null),
    covers: Object.create(null),
    order: [],
    parsing: Object.create(null),
    panelOpen: false,
    ui: null,
    scanTimer: 0,
    downloadSeq: 0,
    /* 页面世代：每次 SPA 路由切换 +1。
     * 采集到的每条视频都带上「发现时属于第几代」，
     * 渲染时只保留当前代的条目——切页后上一页的残留不会回流。 */
    gen: 0
  };

  function siteTag() {
    var host = hostOf(typeof location !== 'undefined' ? location.href : '');
    if (TW_HOST_RE.test(host)) return 'x';
    return host.replace(/^www\./i, '');
  }

  function guessAuthor() {
    if (typeof document === 'undefined') return '';
    try {
      if (TW_HOST_RE.test(hostOf(location.href))) {
        var el = document.querySelector(TW_AUTHOR_SEL);
        if (el && el.textContent) return el.textContent.trim().replace(/^@/, '');
      }
      var og = document.querySelector('meta[property="og:site_name"]');
      if (og && og.content) return og.content;
    } catch (e) { /* ignore */ }
    return '';
  }

  function ensureGroup(key, seed, gen) {
    var g = State.groups[key];
    /* 采集来源自带世代标记：来源说这条数据属于第几代，就归第几代。
     * 旧页面的残留数据带着旧标记回流时，分组仍是旧世代，渲染时被挡掉；
     * 新页面确实又出现这个视频时，来源带当前世代，分组随之升级。 */
    var g2 = (gen === undefined ? State.gen : gen);
    if (!g) {
      g = State.groups[key] = {
        key: key,
        site: siteTag(),
        mediaId: '',
        host: hostOf(seed.url),
        title: '',
        cover: State.covers[key] || '',
        author: '',
        snippet: '',
        variants: [],
        variantUrls: Object.create(null),
        parsedMaster: false,
        audioGroups: [],
        audioUrl: '',
        hasMuxed: false,
        note: '',
        handle: '',
        tweetId: '',
        /* 发现这条视频时的页面世代；渲染时只认当前代的条目 */
        gen: g2
      };
      var m = TW_PATH_ID_RE.exec(seed.url || '');
      if (m) g.mediaId = m[2];
      State.order.push(key);
    } else if (g2 > g.gen) {
      g.gen = g2;
    }
    return g;
  }

  /* 标记该组有「音视频合一」直链：选档优先它，并撤销「音轨独立」提示 */
  function markMuxed(group) {
    if (!group || group.hasMuxed) return;
    group.hasMuxed = true;
    if (group.note && group.note.indexOf('音轨独立') >= 0) group.note = '';
    renderSoon();
  }

  function addVariant(group, v) {
    if (!v || !v.url) return;
    var clean = v.url.split('#')[0];
    if (group.variantUrls[clean]) {
      /* 同一 URL 只升级信息（比如后来补到了分辨率） */
      var old = group.variantUrls[clean];
      if (!old.width && v.width) { old.width = v.width; old.height = v.height; }
      if (!old.bandwidth && v.bandwidth) { old.bandwidth = v.bandwidth; }
      if (old.hasVideo === undefined && v.hasVideo !== undefined) old.hasVideo = v.hasVideo;
      if (!old.audio && v.audio) { old.audio = true; markMuxed(group); }
      return;
    }
    var item = {
      url: clean,
      kind: v.kind || classifyUrl(clean),
      width: v.width || 0,
      height: v.height || 0,
      bandwidth: v.bandwidth || 0,
      hasVideo: v.hasVideo,
      audio: !!v.audio,
      audioGroup: v.audioGroup || '',
      from: v.from || 'net'
    };
    if (item.audio) markMuxed(group);
    if (!item.width) {
      var r = resFromUrl(clean);
      if (r) { item.width = r.width; item.height = r.height; }
    }
    group.variantUrls[clean] = item;
    group.variants.push(item);
  }

  /* 封面图 → 媒体 key；非 x.com 封面返回空串 */
  function thumbKeyOf(url) {
    if (!url || url.indexOf('twimg.com') < 0) return '';
    var m = TW_THUMB_PATH_RE.exec(url);
    return m ? 'tw:' + m[2] : '';
  }

  /* 把 <video> 所在推文（或容器）里的作者、文案、封面捡出来 */
  /* 从视频所在的推文卡片提取作者 handle 与推文 ID：
 * 优先 article 里的时间戳链接（/用户/status/ID），弹窗场景回退地址栏 */
  function tweetInfoOf(v) {
    var info = { handle: '', tweetId: '' };
    if (!v || typeof document === 'undefined') return info;
    var art = null;
    try { art = v.closest ? v.closest('article[data-testid="tweet"]') : null; } catch (e) { art = null; }
    var link = null;
    if (art) {
      try {
        var as = art.querySelectorAll('a[href*="/status/"]');
        for (var i = 0; i < as.length; i++) {
          if (!link || as[i].querySelector('time')) { link = as[i]; if (as[i].querySelector('time')) break; }
        }
      } catch (e) { }
    }
    var href = '';
    try { href = (link && link.getAttribute('href')) || ''; } catch (e) { }
    var re = /^\/?([A-Za-z0-9_]{1,20})\/status\/(\d+)/;
    var m = re.exec(href || '');
    if (m) { info.handle = m[1]; info.tweetId = m[2]; return info; }
    /* 弹窗 / 详情页：回退当前地址栏 */
    try {
      if (TW_HOST_RE.test(hostOf(location.href))) {
        var m0 = re.exec(location.pathname || '');
        if (m0) { info.handle = m0[1]; info.tweetId = m0[2]; }
      }
    } catch (e) { }
    return info;
  }

  /* collectMeta 的轻量缓存：同一 video 10s 内不重复查 DOM（轮询每 400ms 调用） */
  function collectMetaCached(v) {
    try {
      var now = Date.now();
      if (v.__vcMeta && (now - v.__vcMetaAt) < 10000) return v.__vcMeta;
      var meta = collectMeta(v);
      v.__vcMeta = meta;
      v.__vcMetaAt = now;
      return meta;
    } catch (e) { return collectMeta(v); }
  }

  function collectMeta(v) {
    var meta = { author: '', snippet: '', cover: '', handle: '', tweetId: '' };
    if (!v || typeof document === 'undefined') return meta;
    var scope = null;
    try { scope = v.closest ? (v.closest('article') || v.closest('[data-testid="tweet"]')) : null; } catch (e) { scope = null; }
    if (!scope) scope = v.parentElement || null;
    if (scope && scope.querySelector) {
      var nameEl = scope.querySelector(TW_AUTHOR_SEL) || scope.querySelector('[data-testid="User-Name"] span');
      if (nameEl && nameEl.textContent) meta.author = nameEl.textContent.trim().replace(/^@/, '');
      var tw = tweetInfoOf(v);
      if (tw.handle) meta.handle = tw.handle;
      if (tw.tweetId) meta.tweetId = tw.tweetId;
      var textEl = scope.querySelector('[data-testid="tweetText"]');
      if (textEl && textEl.textContent) {
        meta.snippet = textEl.textContent.replace(/\s+/g, ' ').trim().slice(0, 70);
      }
      var img = scope.querySelector('img[src*="amplify_video_thumb"], img[src*="ext_tw_video_thumb"], img[src*="tweet_video_thumb"]');
      if (img) meta.cover = img.currentSrc || img.src || '';
    }
    if (!meta.cover && v.poster) meta.cover = v.poster;
    return meta;
  }

  /* 同源视频抓一帧当封面（跨域的 canvas 会被拒绝，失败就静默） */
  function frameFromVideo(v) {
    try {
      var src = v.currentSrc || v.src || '';
      if (!src || !v.videoWidth) return '';
      if (new URL(src, location.href).origin !== location.origin) return '';
      var c = document.createElement('canvas');
      var w = 168;
      var h = Math.round(w * (v.videoHeight || 9) / (v.videoWidth || 16)) || 94;
      c.width = w;
      c.height = h;
      c.getContext('2d').drawImage(v, 0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.72);
    } catch (e) { return ''; }
  }

  /* 网络里出现封面图时，按媒体 ID 补到对应视频 */
  function applyCover(key, url, gen) {
    if (!key || !url) return;
    /* 封面同样带上世代：旧页面延迟上报的封面不落到新页面的分组上 */
    var g2 = (gen === undefined ? State.gen : gen);
    State.covers[key] = url;
    var g = State.groups[key];
    if (g && g2 >= g.gen) {
      if (g2 > g.gen) g.gen = g2;
      if (!g.cover) { g.cover = url; renderSoon(); }
    }
  }

  function ingest(url, via, gen) {
    if (!isMediaUrl(url)) return;
    var clean = url.split('#')[0];
    if (isBlockedHost(hostOf(clean))) return;
    var key = mediaKeyOf(clean);
    var group = ensureGroup(key, { url: clean }, gen);
    var kind = classifyUrl(clean);

    if (kind === 'hls') {
      /* x.com 的音频媒体列表（…/audio/…）：只记为音频源，不当作画质档位 */
      if (TW_MEDIA_HOST_RE.test(hostOf(clean)) && TW_AUDIO_PATH_RE.test(clean)) {
        if (!group.audioUrl) { group.audioUrl = clean; renderSoon(); }
        return;
      }
      addVariant(group, { url: clean, kind: 'hls' });
      if (State.settings && State.settings.autoHls) parseMaster(group, clean);
    } else {
      addVariant(group, { url: clean, kind: kind === 'mp4' ? 'mp4' : 'other' });
    }
    renderSoon();
  }

  /* 取某个 <video> 元素所属的页面世代。
   * 元素首次出现时打上当前世代；之后只要它承载的媒体没变，就一直沿用这个世代。
   * 这样切页后 React 尚未替换掉的旧 <video>（旧媒体）仍属于旧世代，
   * 不会被当成新页面的内容；而 React 复用节点换了媒体时，会重新按当前世代认定。 */
  function videoGen(v, src) {
    var g = (v.__vcGen === undefined) ? State.gen : v.__vcGen;
    if (v.__vcSrc !== src) {
      /* 媒体换了（React 复用节点、或同一个播放器换片）→ 视作当前页面的内容 */
      v.__vcGen = State.gen;
      v.__vcSrc = src;
      g = State.gen;
    }
    return g;
  }

  function scanDom() {
    if (typeof document === 'undefined') return;
    var vids = document.querySelectorAll('video');
    var i, j, v, src, r;
    for (i = 0; i < vids.length; i++) {
      v = vids[i];
      src = v.currentSrc || v.getAttribute('src') || '';
      var meta = collectMeta(v);
      /* 元素自己的世代：旧 <video> 在 React 摘掉之前仍属旧世代，不会被算进新页面 */
      var gen = videoGen(v, src);
      if (src && !/^blob:/i.test(src)) ingest(src, 'dom', gen);
      var sources = v.querySelectorAll ? v.querySelectorAll('source') : [];
      for (j = 0; j < sources.length; j++) {
        if (sources[j].src) ingest(sources[j].src, 'dom', gen);
      }
      /* 用视频 src 或它旁边的封面图，认出这是哪一条视频 */
      var key = '';
      if (src && !/^blob:/i.test(src)) key = mediaKeyOf(src);
      if (!key && meta.cover) key = thumbKeyOf(meta.cover);
      var g = key ? State.groups[key] : null;
      if (g) {
        if (meta.handle && !g.handle) g.handle = meta.handle;
        if (meta.tweetId && !g.tweetId) g.tweetId = meta.tweetId;
        if ((meta.handle || meta.author) && !g.author) g.author = meta.handle || meta.author;
        if (meta.snippet && !g.snippet) g.snippet = meta.snippet;
        if (meta.cover && !g.cover) { g.cover = meta.cover; State.covers[key] = meta.cover; }
        if (!g.cover) {
          var frame = frameFromVideo(v);
          if (frame) g.cover = frame;
        }
        /* 只有 <video> 播放的才是正片：用它补分辨率 */
        if (src && v.videoWidth) {
          r = { width: v.videoWidth, height: v.videoHeight };
          for (j = 0; j < g.variants.length; j++) {
            if (g.variants[j].url === src.split('#')[0] && !g.variants[j].width) {
              g.variants[j].width = r.width;
              g.variants[j].height = r.height;
            }
          }
        }
      }
    }
    /* 页面内联的媒体地址（JSON 状态、data 属性）兜底扫一遍。
     * 注意：这里读的是整份 innerHTML，SPA 切页后旧页面的片段还留在里面，
     * 直接扫会把上一条推文的 mp4 又收一遍（切页后列表里堆着旧视频）。
     * 因此只兜底「当前 DOM 里没有任何 <video>」的页面——
     * 有 <video> 时走上面的 DOM 扫描即可拿到准确结果。 */
    if (!vids.length) {
      try {
        /* 扫整页 HTML，但先摘掉脚本自己的面板与悬浮按钮：
         * 它们会渲染出视频直链，扫到等于把自己的界面当成页面内容收一遍 */
        var src = document.documentElement;
        var text = '';
        if (src) {
          var body = src.cloneNode(true);
          var junk = body.querySelectorAll('[data-vc-root],[data-vc-pins]');
          for (var ji = 0; ji < junk.length; ji++) {
            try { junk[ji].parentNode.removeChild(junk[ji]); } catch (e) { }
          }
          text = body.innerHTML;
        }
        var re = /https?:\/\/[^\s"'<>\\]+\.(?:mp4|m3u8)(?:\?[^\s"'<>\\]*)?/gi;
        var m, n = 0;
        while ((m = re.exec(text)) && n < 40) {
          n++;
          ingest(m[0].replace(/&amp;/g, '&'), 'inline');
        }
      } catch (e) { /* ignore */ }
    }
  }

  /* ============================================================
   * 8. 网络请求封装（GM 优先，fetch 兜底）
   * ============================================================ */

  function httpGet(opts) {
    var url = opts.url;
    var wantText = opts.type === 'text';
    var timeout = opts.timeout || 60000;

    if (hasGM.xhr) {
      return new Promise(function (resolve, reject) {
        var done = false;
        GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          responseType: wantText ? 'text' : 'arraybuffer',
          timeout: timeout,
          headers: opts.headers || {},
          onprogress: function (e) {
            if (opts.onprogress && e) opts.onprogress(e.loaded || 0, e.total || 0);
          },
          onload: function (res) {
            if (done) return;
            done = true;
            var ok = (res.status >= 200 && res.status < 300) || res.status === 304 || res.status === 0;
            if (!ok) { reject(new Error('HTTP ' + res.status)); return; }
            if (wantText) { resolve(res.responseText || ''); return; }
            var buf = res.response;
            if (!buf || !buf.byteLength) { reject(new Error('空响应')); return; }
            resolve(buf instanceof ArrayBuffer ? buf : new Uint8Array(buf).buffer);
          },
          onerror: function () { if (!done) { done = true; reject(new Error('网络错误')); } },
          ontimeout: function () { if (!done) { done = true; reject(new Error('请求超时')); } }
        });
      }).catch(function (err) {
        if (opts.noFallback) throw err;
        return fetchGet(opts);
      });
    }
    return fetchGet(opts);
  }

  function fetchGet(opts) {
    var p = fetch(opts.url, { credentials: 'include', referrerPolicy: 'no-referrer-when-downgrade' });
    return p.then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return opts.type === 'text' ? r.text() : r.arrayBuffer();
    });
  }

  /* ============================================================
   * 9. 解析 HLS 主播放列表 → 档位
   * ============================================================ */

  function parseMaster(group, masterUrl) {
    if (State.parsing[masterUrl]) return State.parsing[masterUrl];
    var p = httpGet({ url: masterUrl, type: 'text', timeout: 30000 }).then(function (text) {
      var res = parsePlaylist(text, masterUrl);
      if (res.isMaster && res.variants.length) {
        group.parsedMaster = true;
        /* 主列表本身不是可下载的正片，解析成功后从候选里摘掉，只留各档位 */
        var masterVariant = group.variantUrls[masterUrl];
        if (masterVariant) {
          var idx = group.variants.indexOf(masterVariant);
          if (idx >= 0) group.variants.splice(idx, 1);
          delete group.variantUrls[masterUrl];
        }
        for (var i = 0; i < res.variants.length; i++) {
          var v = res.variants[i];
          addVariant(group, {
            url: v.url,
            kind: classifyUrl(v.url),
            width: v.width,
            height: v.height,
            bandwidth: v.bandwidth,
            hasVideo: v.hasVideo,
            audioGroup: v.audioGroup,
            from: 'hls'
          });
        }
        if (res.audioGroups.length) {
          /* 声明了 AUDIO 组即音轨独立（x.com 的档位 CODECS 虽写着 mp4a，variant 实际只有视频分片）。
           * 下载视频后由 maybeSaveAudioSidecar 自动附带音频轨，不再只给提示。 */
          group.audioGroups = res.audioGroups;
          if (!group.hasMuxed) {
            group.note = '该源音轨独立：下载视频时会自动附带音频轨（.audio.m4a）';
          }
        }
        renderSoon();
      } else if (res.isMedia) {
        /* 本身就是媒体列表：记为可分片合并的单档 */
        var mv = group.variantUrls[masterUrl];
        if (mv) {
          mv.kind = 'hls-media';
          mv.segments = res.segments.length;
          mv.encrypted = res.encrypted;
        }
        if (res.encrypted) group.note = '该 HLS 使用 AES-128 加密，脚本暂不支持解密';
        renderSoon();
      }
      return res;
    }).catch(function (e) {
      group.note = '播放列表解析失败：' + (e && e.message ? e.message : '未知错误');
      renderSoon();
      throw e;
    });
    State.parsing[masterUrl] = p;
    return p;
  }

  /* ============================================================
   * 10. 下载引擎
   * ============================================================ */

  function pickConcurrency(n) {
    n = parseInt(n, 10);
    if (!n || n < 1) n = 1;
    if (n > 8) n = 8;
    return n;
  }

  /* 并发抓取分片，按原顺序拼装 */
  function fetchSegments(segs, onProgress) {
    var limit = pickConcurrency(State.settings && State.settings.concurrency);
    var results = new Array(segs.length);
    var next = 0;
    var done = 0;

    function worker() {
      if (next >= segs.length) return Promise.resolve();
      var i = next++;
      return httpGet({ url: segs[i].url, type: 'binary', timeout: 120000 })
        .then(function (buf) {
          results[i] = new Uint8Array(buf);
          done++;
          if (onProgress) onProgress(done, segs.length);
          return worker();
        });
    }

    var workers = [];
    for (var k = 0; k < Math.min(limit, segs.length); k++) workers.push(worker());
    return Promise.all(workers).then(function () {
      return results;
    });
  }

  function concatChunks(chunks) {
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
    var out = new Uint8Array(total);
    var off = 0;
    for (i = 0; i < chunks.length; i++) {
      out.set(chunks[i], off);
      off += chunks[i].byteLength;
    }
    return out;
  }

  /* 下载单文件 mp4（x.com 的 vid/avc1/.../xxx.mp4 走这里） */
  function downloadMp4(url, onProgress) {
    return httpGet({
      url: url,
      type: 'binary',
      timeout: 600000,
      onprogress: onProgress
    }).then(function (buf) {
      return { data: new Uint8Array(buf), ext: 'mp4', mime: 'video/mp4', bytes: buf.byteLength };
    });
  }

  /* 下载 HLS 媒体列表：拉分片 → 按序拼接（fMP4 先拼 init 段） */
  function downloadHlsMedia(mediaUrl, onProgress) {
    return httpGet({ url: mediaUrl, type: 'text', timeout: 30000 }).then(function (text) {
      var pl = parsePlaylist(text, mediaUrl);
      if (!pl.isMedia) throw new Error('不是媒体播放列表');
      if (pl.encrypted) throw new Error('该 HLS 使用 AES-128 加密，暂不支持解密');
      if (!pl.segments.length) throw new Error('播放列表没有分片');

      var ext = /\.(ts|m4s|mp4)(?:$|[?#])/i.test(pl.segments[0].url) ?
        (/\.ts(?:$|[?#])/i.test(pl.segments[0].url) ? 'ts' : 'mp4') : 'ts';

      return fetchSegments(pl.segments, onProgress).then(function (chunks) {
        if (pl.initUrl) {
          return httpGet({ url: pl.initUrl, type: 'binary', timeout: 60000 }).then(function (init) {
            chunks.unshift(new Uint8Array(init));
            return chunks;
          });
        }
        return chunks;
      }).then(function (all) {
        var data = concatChunks(all);
        return {
          data: data,
          ext: ext,
          mime: ext === 'ts' ? 'video/mp2t' : 'video/mp4',
          bytes: data.byteLength
        };
      });
    });
  }

  /* 把一层「下载进度 → UI」的胶水放在下载函数外面，核心函数保持纯粹 */
  function runDownload(group, variant, onProgress) {
    if (!variant) return Promise.reject(new Error('没有可下载的档位'));
    if (variant.kind === 'mp4' || variant.kind === 'other') {
      return downloadMp4(variant.url, onProgress);
    }
    if (variant.kind === 'hls-media') {
      return downloadHlsMedia(variant.url, onProgress);
    }
    if (variant.kind === 'hls') {
      /* 还没解析过的 m3u8：先看它是不是主列表 */
      return httpGet({ url: variant.url, type: 'text', timeout: 30000 }).then(function (text) {
        var pl = parsePlaylist(text, variant.url);
        if (pl.isMaster) {
          var best = pickVariant(pl.variants, State.settings.pref);
          if (!best) throw new Error('主列表里没有可用档位');
          var chosen = pl.variants.filter(function (v) { return v.url === best.url; })[0] || best;
          if (/\.m3u8(?:$|[?#])/i.test(chosen.url)) return downloadHlsMedia(chosen.url, onProgress);
          return downloadMp4(chosen.url, onProgress);
        }
        return downloadHlsMedia(variant.url, onProgress);
      });
    }
    return Promise.reject(new Error('不支持的资源类型'));
  }

  function saveBlob(data, filename, mime) {
    var blob = new Blob([data], { type: mime || 'application/octet-stream' });
    var url;
    try { url = URL.createObjectURL(blob); } catch (e) { url = ''; }
    if (!url) throw new Error('无法创建下载链接');
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) { /* ignore */ }
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 30000);
    }, 1000);
    return blob.size;
  }

  /* ============================================================
   * 10.4b 音轨附带：x.com 分离流保存视频后自动补一份音频（m4a）
   * ============================================================ */

  /* 分离流的音频源：EXT-X-MEDIA 声明的（DEFAULT 优先）→ 嗅探到的 /audio/ 媒体列表 */
  function audioSourceOf(group) {
    if (!group) return '';
    var ags = group.audioGroups || [];
    var i, best = '';
    for (i = 0; i < ags.length; i++) {
      var au = ags[i].url ? ags[i].url.split('#')[0] : '';
      if (au && /\.m3u8(?:$|[?#])/i.test(au)) {
        if (ags[i].def) return au;
        if (!best) best = au;
      }
    }
    if (best) return best;
    return group.audioUrl ? group.audioUrl.split('#')[0] : '';
  }

  function writeClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(noop, function () { fallbackCopy(text, noop); });
        return;
      }
    } catch (e) { /* ignore */ }
    fallbackCopy(text, noop);
  }

  /* 视频保存成功后调用：音轨独立的源自动下载音频轨并另存成 .audio.m4a，
   * 并把 ffmpeg 合并命令复制到剪贴板；直链 mp4（audio 标记）自带声音，直接跳过。 */
  function maybeSaveAudioSidecar(group, variant, videoName) {
    try {
      if (!group || typeof group.key !== 'string' || group.key.indexOf('tw:') !== 0) return;
      if (!variant || variant.kind === 'mp4' || variant.audio) return;
      var audioUrl = audioSourceOf(group);
      if (!audioUrl) return;
      var audioName = videoName.replace(/\.[a-z0-9]+$/i, '') + '.audio.m4a';
      toast('音轨独立：正在另外保存音频轨…', 3600);
      downloadHlsMedia(audioUrl, null).then(function (a) {
        try {
          saveBlob(a.data, audioName, 'audio/mp4');
          var base = videoName.replace(/\.[a-z0-9]+$/i, '');
          var cmd = 'ffmpeg -i "' + videoName + '" -i "' + audioName + '" -c copy "' + base + '.muxed.mp4"';
          writeClipboard(cmd);
          toast('音轨独立：音频已另存（' + audioName + '），ffmpeg 合并命令已复制到剪贴板', 7200);
        } catch (e) {
          toast('音频轨保存失败：这条视频没有声音，稍后可重试', 5200);
        }
      }).catch(function () {
        toast('音频轨保存失败：这条视频的 mp4 本身没有声音', 5200);
      });
    } catch (e) { /* ignore */ }
  }

  /* ============================================================
   * 10.5 下载队列：按序 / 并行
   * ============================================================ */

  function parallelLimitOf(settings) {
    if (!settings || settings.mode !== 'parallel') return 1;
    return pickConcurrency(settings.parallel);
  }

  function bestVariantOf(group) {
    var list = (group && group.variants || []).filter(function (v) { return v.hasVideo !== false; });
    return pickVariant(list.length ? list : (group.variants || []), State.settings.pref);
  }

  var Queue = {
    tasks: [],
    running: 0,
    serialGap: false,
    done: 0,
    failed: 0,
    batch: 0,
    batchDone: 0,
    batchFailed: 0,
    seq: 0,

    latest: function (groupKey) {
      for (var i = this.tasks.length - 1; i >= 0; i--) {
        if (this.tasks[i].groupKey === groupKey) return this.tasks[i];
      }
      return null;
    },

    activeTask: function (url) {
      for (var i = this.tasks.length - 1; i >= 0; i--) {
        var t = this.tasks[i];
        if (t.url === url && (t.status === 'queued' || t.status === 'running')) return t;
      }
      return null;
    },

    add: function (group, variant) {
      if (!group || !variant) return false;
      if (this.activeTask(variant.url)) return false;
      var task = {
        id: ++this.seq,
        group: group,
        groupKey: group.key,
        variant: variant,
        url: variant.url,
        status: 'queued',
        pct: 0,
        name: '',
        size: 0,
        error: ''
      };
      this.tasks.push(task);
      if (this.tasks.length > 120) this.tasks = this.tasks.slice(-80);
      this.pump();
      return true;
    },

    pump: function () {
      /* 串行模式：上一个任务刚触发浏览器保存（blob 落盘），
       * 稍等片刻再启动下一个，让 Chrome 下载列表呈现「第一个完全
       * 下载完后才开始第二个」，也避免保存高峰叠加热请求 */
      if (this.serialGap) return;
      var limit = parallelLimitOf(State.settings);
      while (this.running < limit) {
        var next = null;
        for (var i = 0; i < this.tasks.length; i++) {
          if (this.tasks[i].status === 'queued') { next = this.tasks[i]; break; }
        }
        if (!next) break;
        this.run(next);
      }
      this.render();
    },

    run: function (task) {
      var self = this;
      task.status = 'running';
      self.running++;
      var finishAndPump = function () {
        var serial = State.settings && State.settings.mode !== 'parallel';
        if (serial) {
          self.serialGap = true;
          setTimeout(function () { self.serialGap = false; self.pump(); }, 1200);
        } else {
          self.pump();
        }
      };
      runDownload(task.group, task.variant, function (loaded, total) {
        task.pct = total ? Math.min(96, Math.round(loaded / total * 100)) : Math.min(94, (task.pct || 0) + 2);
        self.render();
      }).then(function (out) {
        State.downloadSeq += 1;
        var name = buildFileName({
          site: task.group.site,
          url: task.variant.url,
          mediaId: task.group.mediaId,
          title: task.group.snippet,
          width: task.variant.width || out.width,
          height: task.variant.height || out.height,
          ext: out.ext,
          seq: State.downloadSeq > 1 ? State.downloadSeq : 0,
          author: task.group.handle || task.group.author || guessAuthor()
        });
        task.size = saveBlob(out.data, name, out.mime);
        task.name = name;
        task.status = 'done';
        task.pct = 100;
        self.done++;
        self.running--;
        finishAndPump();
        maybeSaveAudioSidecar(task.group, task.variant, name);
      }).catch(function (e) {
        task.status = 'failed';
        task.error = (e && e.message) ? e.message : '未知错误';
        self.failed++;
        self.running--;
        finishAndPump();
      });
    },

    stats: function () {
      var q = 0, r = 0;
      for (var i = 0; i < this.tasks.length; i++) {
        if (this.tasks[i].status === 'queued') q++;
        else if (this.tasks[i].status === 'running') r++;
      }
      return { queued: q, running: r };
    },

    idle: function () {
      var s = this.stats();
      return !s.queued && !s.running;
    },

    whenIdle: function (fn) {
      var self = this;
      var tries = 0;
      var tick = function () {
        if (self.idle()) { fn(); return; }
        tries++;
        if (tries > 3000) return;
        setTimeout(tick, 400);
      };
      setTimeout(tick, 200);
    },

    render: function () {
      if (!State.ui) return;
      var s = this.stats();
      if (State.ui.queueText) {
        var text = (s.queued || s.running)
          ? ('队列：' + s.running + ' 进行 · ' + s.queued + ' 排队')
          : '队列：空闲';
        if (this.done || this.failed) {
          text += ' · 已存 ' + this.done + (this.failed ? ' · 失败 ' + this.failed : '');
        }
        State.ui.queueText.textContent = text;
      }
      if (State.ui.rows) {
        for (var key in State.ui.rows) {
          if (!Object.prototype.hasOwnProperty.call(State.ui.rows, key)) continue;
          var ref = State.ui.rows[key];
          var task = this.latest(key);
          if (!ref || !task) continue;
          if (task.status === 'queued') {
            ref.dl.textContent = '排队中';
            ref.dl.disabled = true;
            ref.prog.style.display = 'block';
            ref.bar.style.width = '3%';
          } else if (task.status === 'running') {
            ref.dl.textContent = task.pct ? (task.pct + '%') : '下载中';
            ref.dl.disabled = true;
            ref.prog.style.display = 'block';
            ref.bar.style.width = Math.max(3, task.pct || 3) + '%';
          } else if (task.status === 'done') {
            /* 已保存：按钮禁用，避免误触重复下载（刷新页面可重置记录重下） */
            ref.dl.textContent = '已保存';
            ref.dl.disabled = true;
            ref.dl.title = '这条视频已保存过，不再重复下载；刷新页面可重新下载';
            ref.prog.style.display = 'none';
          } else if (task.status === 'failed') {
            ref.dl.textContent = '重试';
            ref.dl.disabled = false;
            ref.prog.style.display = 'none';
          }
        }
      }
      if (this.batch && this.idle()) {
        var okN = this.done - this.batchDone;
        var failN = this.failed - this.batchFailed;
        toast('队列完成：成功 ' + okN + (failN ? '，失败 ' + failN : ''), 5200);
        this.batch = 0;
      }
    }
  };

  function enqueueGroup(group, batch) {
    var v = bestVariantOf(group);
    if (!v) return 0;
    if (!Queue.add(group, v)) return 0;
    if (batch) {
      if (!Queue.batch) {
        Queue.batchDone = Queue.done;
        Queue.batchFailed = Queue.failed;
      }
      Queue.batch++;
    }
    return 1;
  }

  function enqueueAll(batch) {
    var added = 0;
    for (var i = 0; i < State.order.length; i++) {
      var g = State.groups[State.order[i]];
      if (!g || !g.variants.length) continue;
      /* 只处理当前页面世代的条目：上一代残留的旧视频不该被「全部下载」捎上 */
      if (g.gen !== State.gen) continue;
      /* 已保存过的不再重复入队（自动翻页反复调用时尤其重要） */
      var last = Queue.latest(g.key);
      if (last && last.status === 'done') continue;
      added += enqueueGroup(g, batch);
    }
    if (batch && added) toast('已加入队列 ' + added + ' 条', 2800);
    return added;
  }

  /* ============================================================
   * 10.6 自动翻页：本页下载完 → 往下滚 → 等新视频 → 继续
   * ============================================================ */

  var Pager = { active: false, page: 0, max: 5, emptyTries: 0 };

  function pagerLabel(text) {
    if (State.ui && State.ui.pagerNote) State.ui.pagerNote.textContent = text;
  }

  function startPager() {
    if (Pager.active) return;
    Pager.active = true;
    Pager.page = 0;
    Pager.emptyTries = 0;
    var max = parseInt(State.settings.maxPages, 10) || 5;
    Pager.max = Math.max(1, Math.min(50, max));
    State.settings.autoPage = true;
    Store.set(STORE_KEY.settings, State.settings);
    updateSettingsUI();
    /* 只启用模式，不立即下载：由「全部下载」触发，每页全部下载完后才翻页 */
    toast('自动翻页已开启（最多 ' + Pager.max + ' 页）：点「全部下载」开始，每页下载完后自动翻页', 4200);
  }

  function stopPager(reason) {
    var was = Pager.active;
    Pager.active = false;
    State.settings.autoPage = false;
    Store.set(STORE_KEY.settings, State.settings);
    updateSettingsUI();
    pagerLabel('');
    if (was) toast('自动翻页已停止' + (reason ? '：' + reason : ''), 3600);
  }

  /* 找实际滚动的时间线容器：X 主页面不是 window 滚动，
   * 时间线在 primaryColumn 的 overflow-y:auto 祖先里；
   * 普通站点回退 window（scrollingElement/body） */
  function findScrollEl() {
    try {
      var pc = document.querySelector('[data-testid="primaryColumn"]');
      var el = pc;
      while (el && el !== document.body) {
        var cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40) return el;
        el = el.parentElement;
      }
    } catch (e) { /* ignore */ }
    return document.scrollingElement || document.body;
  }

  function scrollMainToBottom() {
    var el = findScrollEl();
    try { if (el && el !== document.body) el.scrollTop = el.scrollHeight; } catch (e) { /* ignore */ }
    try { window.scrollTo(0, document.body ? document.body.scrollHeight : 0); } catch (e) { /* ignore */ }
    return el ? el.scrollHeight : 0;
  }

  function pagerStep() {
    if (!Pager.active) return;
    if (Pager.page >= Pager.max) { stopPager('已达页数上限'); return; }
    enqueueAll(true);
    pagerLabel('自动翻页：第 ' + Math.min(Pager.page + 1, Pager.max) + '/' + Pager.max + ' 页 · 等待下载完成');
    Queue.whenIdle(function () {
      if (!Pager.active) return;
      var scEl = findScrollEl();
      var beforeHeight = scEl ? scEl.scrollHeight : 0;
      var beforeCount = groupCount();
      Pager.page++;
      scrollMainToBottom();
      pagerLabel('自动翻页：第 ' + Pager.page + '/' + Pager.max + ' 页 · 等待加载');
      setTimeout(function () {
        if (!Pager.active) return;
        scanDom();
        var afterHeight = findScrollEl() ? findScrollEl().scrollHeight : 0;
        var grew = afterHeight > beforeHeight || groupCount() > beforeCount;
        if (!grew) {
          Pager.emptyTries++;
          if (Pager.emptyTries >= 2) { stopPager('页面没有更多视频'); return; }
        } else {
          Pager.emptyTries = 0;
        }
        if (State.panelOpen) renderList();
        pagerStep();
      }, 2600);
    });
  }

  /* ============================================================
   * 10.7 视频旁按钮：把「下载」pin 到页面里的每个视频上
   * ============================================================ */

  /* ============================================================
   * 10.7b 控制栏下载按钮（唯一形态，无开关）
   * 核心思路：不改 X 原有按钮、不依赖它随版本变化的 class；
   * 用「全屏 / 设置」的 aria-label 反推控制栏那一排容器，
   * 插入一个自绘样式（32×32 圆形、白色线框图标）的 <button>，
   * 与原生按钮同为 flex 子项，控制栏隐藏时跟着隐藏。
   * 控制栏被 React 重建时由三路兜底自动补回：
   * ① MutationObserver ② pointermove 节流扫描 ③ 2 秒轮询
   * ============================================================ */
  var BAR_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7 9.5 5 5 5-5"/><path d="M5 20h14"/></svg>';
  var VIDEO_HOST_SELECTOR = '[data-testid="videoPlayer"], [data-testid="videoComponent"]';
  var FULLSCREEN_RE = /full\s?-?screen|全屏|全螢幕|expand/i;
  var SETTINGS_RE = /settings|设置|設定/i;

  /* 以「全屏/设置」按钮为锚点，向上找包含 ≥3 个按钮的容器 = 控制栏那一排；
   * 返回 { row, anchorChild }：anchorChild 是锚点在 row 里的直接子元素，
   * 下载按钮插到它前面，保证全屏保持最右 */
  function findControlRow(video) {
    var host = null;
    try { host = video.closest(VIDEO_HOST_SELECTOR); } catch (e) { host = null; }
    if (!host) {
      var pp = video.parentElement, d = 0;
      while (pp && d < 4) {
        try { if (pp.querySelector('button[aria-label]')) { host = pp; break; } } catch (e) { }
        pp = pp.parentElement; d++;
      }
    }
    if (!host) return null;
    var all;
    try { all = Array.prototype.slice.call(host.querySelectorAll('button, [role="button"]')); } catch (e) { return null; }
    var buttons = all.filter(function (b) {
      if (b.hasAttribute('data-vc-cbar')) return false;
      return !!b.querySelector('svg') || !!b.getAttribute('aria-label');
    });
    if (!buttons.length) return null;
    var labelOf = function (b) {
      return ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).toLowerCase();
    };
    /* 锚点必须语义匹配全屏/设置：GIF 类短视频的控制栏只有静音（常在左上角），
     * 旧版兜底取「最后一个按钮」会把下载按钮插到左上角脱离控制栏——宁可不插 */
    var anchor = null, i;
    for (i = 0; i < buttons.length; i++) if (FULLSCREEN_RE.test(labelOf(buttons[i]))) { anchor = buttons[i]; break; }
    if (!anchor) for (i = 0; i < buttons.length; i++) if (SETTINGS_RE.test(labelOf(buttons[i]))) { anchor = buttons[i]; break; }
    if (!anchor) return null;

    /* 向上找控制栏那一排：优先 ≥3 个按钮；简陋控制栏降级 ≥2（必须含锚点且在 host 内） */
    var row = anchor.parentElement, best = null, fallback2 = null;
    for (var depth = 0; row && depth < 8 && row !== host.parentElement; depth++, row = row.parentElement) {
      try {
        var n = row.querySelectorAll('button, [role="button"]').length;
        if (n >= 3) { best = row; break; }
        if (n >= 2 && !fallback2) fallback2 = row;
      } catch (e) { }
    }
    if (!best) best = fallback2;
    if (!best || !host.contains(best) || !best.contains(anchor)) return null;
    var anchorChild = anchor;
    while (anchorChild && anchorChild.parentElement !== best) anchorChild = anchorChild.parentElement;
    return { row: best, anchorChild: anchorChild };
  }

  /* 自绘控制栏按钮：32×32 圆形、白色线框下载图标，hover 高亮；
   * 拦截全部事件冒泡（capture），避免触发播放器「暂停/全屏/隐藏控制栏」 */
  function createControlButton(video, group, openPop) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vc-ctl-btn';
    btn.setAttribute('data-vc-cbar', '');
    btn.setAttribute('aria-label', '下载视频');
    btn.title = '下载这条视频';
    btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;min-width:32px;padding:0;margin:0;background:transparent;border:none;border-radius:999px;color:#fff;cursor:pointer;flex:0 0 auto;line-height:0;position:relative;z-index:1;';
    btn.innerHTML = BAR_SVG;
    btn.addEventListener('mouseenter', function () { btn.style.background = 'rgba(255,255,255,.16)'; });
    btn.addEventListener('mouseleave', function () { btn.style.background = 'transparent'; });
    var block = function (e) { e.stopPropagation(); };
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick'].forEach(function (type) {
      btn.addEventListener(type, block, true);
    });
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      openPop(video, group, btn, true);
    }, true);
    return btn;
  }

  var BarIcon = {
    items: [],   /* { video, icon } */
    running: false,
    observer: null,
    timer: 0,
    moveTimer: 0,
    openPopFn: null,

    has: function (video) {
      for (var i = 0; i < this.items.length; i++) if (this.items[i].video === video) return true;
      return false;
    },

    ensure: function (video, group, openPop) {
      var exist = null;
      for (var i = 0; i < this.items.length; i++) if (this.items[i].video === video) exist = this.items[i];
      if (exist) {
        if (!document.contains(exist.icon)) { this.remove(video); exist = null; }
        else return true;
      }
      var info = findControlRow(video);
      if (!info || !info.row) return false;
      if (info.row.querySelector('[data-vc-cbar]')) return true; /* 该排已注入（换锚点场景） */

      var icon = createControlButton(video, group, openPop);
      try {
        if (info.anchorChild) info.row.insertBefore(icon, info.anchorChild);
        else info.row.appendChild(icon);
      } catch (e) { return false; }
      this.items.push({ video: video, icon: icon });
      /* 位置校验：若按钮脱离播放器可视范围（插进了隐藏/异常容器）则撤掉，回退悬浮按钮 */
      try {
        var self = this;
        var host = video.closest(VIDEO_HOST_SELECTOR) || video.parentElement;
        requestAnimationFrame(function () {
          try {
            if (!document.contains(icon)) return;
            var ir = icon.getBoundingClientRect();
            var hr = host ? host.getBoundingClientRect() : null;
            var inside = hr && ir.width > 0 && ir.height > 0 &&
              ir.right >= hr.left - 4 && ir.left <= hr.right + 4 &&
              ir.bottom >= hr.top - 4 && ir.top <= hr.bottom + 4;
            if (!inside) self.remove(video);
          } catch (e) { }
        });
      } catch (e) { }
      return true;
    },

    remove: function (video) {
      for (var i = this.items.length - 1; i >= 0; i--) {
        if (this.items[i].video === video) {
          try { this.items[i].icon.remove(); } catch (e) { }
          this.items.splice(i, 1);
        }
      }
    },

    clearAll: function () {
      for (var i = 0; i < this.items.length; i++) { try { this.items[i].icon.remove(); } catch (e) { } }
      this.items = [];
    },

    sync: function (video, group, openPop) {
      if (!State.settings || State.settings.pinVideos === false) { if (this.has(video)) this.remove(video); return; }
      if (!group || !group.variants.length) { this.remove(video); return; }
      this.ensure(video, group, openPop);
    },

    /* 扫描 root（或全文档）里的视频并补注入；被 React 冲掉的按钮在这里补回 */
    scan: function (root) {
      if (typeof document === 'undefined' || !document.body) return;
      if (!State.settings || State.settings.pinVideos === false) return;
      var vids;
      try { vids = (root || document).querySelectorAll('video'); } catch (e) { return; }
      for (var i = 0; i < vids.length; i++) {
        var g = Pins.groupFor(vids[i]);
        if (!g) continue;
        this.sync(vids[i], g, this.openPopFn || function (v, grp, icon) { Pins.openPop(v, grp, icon, true); });
      }
    },

    scheduleScan: function () {
      if (this.moveTimer) return;
      var self = this;
      this.moveTimer = setTimeout(function () { self.moveTimer = 0; self.scan(); }, 60);
    },

    /* 三路兜底启动：① DOM 变化 ② 鼠标移动 ③ 2 秒轮询 */
    start: function () {
      if (this.running || typeof document === 'undefined' || !document.body) return;
      this.running = true;
      var self = this;
      try {
        this.observer = new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var added = muts[i].addedNodes;
            for (var j = 0; j < added.length; j++) {
              var n = added[j];
              if (n.nodeType !== 1) continue;
              /* 新增节点涉及 video / 播放器容器 / 按钮时补扫（60ms 节流兜住频率） */
              if ((n.matches && (n.matches('video') || n.matches(VIDEO_HOST_SELECTOR) || n.matches('button'))) ||
                  (n.querySelector && (n.querySelector('video') || n.querySelector(VIDEO_HOST_SELECTOR) || n.querySelector('button')))) {
                self.scheduleScan();
              }
            }
          }
        });
        this.observer.observe(document.body, { childList: true, subtree: true });
      } catch (e) { }
      try {
        this.onMove = function (ev) {
          var t = ev.target;
          if (t && t.closest && t.closest(VIDEO_HOST_SELECTOR)) self.scheduleScan();
        };
        document.addEventListener('pointermove', this.onMove, true);
      } catch (e) { }
      this.timer = setInterval(function () { self.scan(); }, 2000);
      this.scan();
    }
  };

  var Pins = {
    root: null,
    items: [],
    pop: null,
    timer: 0,
    hoverVideo: null,
    popVideo: null,
    hideTimer: 0,

    ensureRoot: function () {
      if (this.root && document.contains(this.root)) return this.root;
      var root = el('div');
      root.setAttribute('data-vc-pins', '');
      root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147482990';
      document.body.appendChild(root);
      this.root = root;
      return root;
    },

    groupFor: function (video) {
      var src = video.currentSrc || video.getAttribute('src') || '';
      var key = '';
      if (src && !/^blob:/i.test(src)) key = mediaKeyOf(src);
      /* 推文信息（作者 handle / 推文 ID / 封面）总是采集一次：
       * 直链视频 mediaKey 不为空，之前只在 blob 源时才采集，
       * 导致文件名拿不到 @handle 与推文 ID */
      var meta = collectMetaCached(video);
      if (!key && meta.cover) key = thumbKeyOf(meta.cover);
      var g = key ? State.groups[key] : null;
      if (g) {
        if (meta.handle && !g.handle) g.handle = meta.handle;
        if (meta.tweetId && !g.tweetId) g.tweetId = meta.tweetId;
        if ((meta.handle || meta.author) && !g.author) g.author = meta.handle || meta.author;
        if (meta.snippet && !g.snippet) g.snippet = meta.snippet;
        if (meta.cover && !g.cover) { g.cover = meta.cover; State.covers[g.key] = meta.cover; }
      }
      if (!g || !g.variants.length) return null;
      return g;
    },

    attach: function (video, group) {
      for (var i = 0; i < this.items.length; i++) {
        if (this.items[i].video === video) return;
      }
      var self = this;
      var btn = el('button', 'vc-pin');
      btn.type = 'button';
      btn.setAttribute('data-vc-pin', '');
      btn.innerHTML = '<svg class="vc-pin-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7.5 10 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></svg><span class="vc-pin-label">下载</span>';
      btn.title = '下载这条视频' + (group.author ? '（@' + group.author + '）' : '') + ' · ' + group.variants.length + ' 个档位';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        /* 菜单已开着再点一次 = 收起 */
        if (self.pop && self.popVideo === video) { self.closePop(); return; }
        self.openPop(video, group, btn);
      });
      /* 悬停显示：鼠标进入视频才亮出按钮（tap 也会触发 mouseenter，触屏同样可用） */
      if (!video.__vcHover) {
        video.__vcHover = true;
        video.addEventListener('mouseenter', function () { self.showFor(video); });
        video.addEventListener('mouseleave', function () { self.scheduleHide(video); });
      }
      this.ensureRoot().appendChild(btn);
      this.items.push({ video: video, group: group, btn: btn });
      this.layout();
    },

    detach: function (item) {
      if (!item) return;
      if (item.btn && item.btn.parentNode) item.btn.parentNode.removeChild(item.btn);
      if (this.hoverVideo === item.video) this.hideAll();
      BarIcon.remove(item.video);
      this.closePop();
    },

    layout: function () {
      var vh = window.innerHeight || 800;
      var vw = window.innerWidth || 1000;
      for (var i = 0; i < this.items.length; i++) {
        var it = this.items[i];
        var r = null;
        try { r = it.video.getBoundingClientRect(); } catch (e) { r = null; }
        if (!r || r.width < 80 || r.height < 60 || r.bottom < 4 || r.top > vh - 4) {
          it.btn.style.display = 'none';
          continue;
        }
        if (BarIcon.has(it.video)) {
          it.btn.style.display = 'none'; /* 已嵌入控制栏（唯一形态），悬浮按钮退位 */
          continue;
        }
        /* 回退形态：找不到控制栏时悬浮视频显示，距视频右/上边缘各 10px */
        if (!it.btn.classList.contains('on')) it.btn.classList.add('on');
        var bw = it.btn.offsetWidth || 78;
        it.btn.style.left = Math.max(10, Math.min(r.right - bw - 10, vw - bw - 14)) + 'px';
        it.btn.style.top = Math.max(10, r.top + 10) + 'px';
      }
    },

    sync: function () {
      if (!State.settings || State.settings.pinVideos === false) { this.clearAll(); return; }
      if (typeof document === 'undefined' || !document.body) return;
      var vids = document.querySelectorAll('video');
      var alive = [];
      var self2 = this;
      for (var i = 0; i < vids.length; i++) {
        var g = this.groupFor(vids[i]);
        if (!g) continue;
        alive.push(vids[i]);
        this.attach(vids[i], g);
        BarIcon.sync(vids[i], g, function (v, grp, icon) { self2.openPop(v, grp, icon, true); });
      }
      for (var j = this.items.length - 1; j >= 0; j--) {
        var it = this.items[j];
        if (!document.contains(it.video) || alive.indexOf(it.video) < 0) {
          this.detach(it);
          this.items.splice(j, 1);
        } else {
          it.group = this.groupFor(it.video) || it.group;
        }
      }
      this.layout();
    },

    start: function () {
      if (this.timer) return;
      var self = this;
      this.timer = setInterval(function () {
        try { self.sync(); self.layout(); } catch (e) { /* ignore */ }
      }, 400);
      this.sync();
      BarIcon.start(); /* 控制栏按钮三路兜底：Observer + pointermove + 2s 轮询 */
    },

    stop: function () {
      if (this.timer) clearInterval(this.timer);
      this.timer = 0;
      this.clearAll();
    },

    clearAll: function () {
      for (var i = 0; i < this.items.length; i++) this.detach(this.items[i]);
      this.items = [];
      BarIcon.clearAll();
      this.closePop();
    },

    openPop: function (video, group, btn, embedded) {
      try {
        this._openPopInner(video, group, btn, embedded);
      } catch (e) {
        try { toast('打开档位菜单失败：' + (e && e.message ? e.message : '未知错误')); } catch (e2) { }
      }
    },

    _openPopInner: function (video, group, btn, embedded) {
      var self = this;
      this.closePop();
      this.popVideo = video; /* 菜单打开期间，对应按钮保持可见 */
      if (!embedded) this.showFor(video); /* 嵌入控制栏图标时悬浮按钮已隐藏，无需点亮 */
      /* 关联面板：打开面板、滚到对应条目、选中高亮（闪烁一下后保持背景） */
      if (group && group.key) {
        togglePanel(true);
        focusRow(group.key, true);
      }
      var pop = el('div', 'vc-pin-pop');
      pop.setAttribute('data-vc-pin-pop', '');
      var head = el('div', 'vc-pin-head');
      var allV = group.variants.filter(function (v) { return v.hasVideo !== false; });
      if (!allV.length) allV = group.variants.slice();
      allV.sort(variantCmp);
      /* 已知画质优先展示；识别不出分辨率的归为「备用源」，不占菜单前排 */
      var knownV = allV.filter(function (v) { return v.width || v.height; });
      var unknownN = allV.length - knownV.length;
      head.textContent = (group.author ? '@' + group.author + ' · ' : '') + allV.length + ' 个档位'
        + (unknownN ? '（' + unknownN + ' 个备用源）' : '');
      head.title = '点击关闭菜单';
      head.addEventListener('click', function (ev) {
        ev.stopPropagation();
        self.closePop();
      });
      pop.appendChild(head);

      var list = knownV.length ? knownV : allV;
      var pref = pickVariant(list, State.settings.pref);
      /* 默认档置顶，其余按画质排序跟在后面 */
      if (pref) {
        var di = -1;
        for (var d = 0; d < list.length; d++) if (list[d].url === pref.url) { di = d; break; }
        if (di > 0) { var dv = list.splice(di, 1)[0]; list.unshift(dv); }
      }
      var unknownV = allV.filter(function (v) { return !(v.width || v.height); });

      /* 滚动列表：限高 + 细滚动条（平时几乎隐形，悬停菜单时稍显） */
      var scroll = el('div', 'vc-pin-list');
      var addItem = function (v, dim, target) {
        var isDef = pref && v.url === pref.url;
        var item = el('button', 'vc-pin-item' + (dim ? ' dim' : ''));
        item.type = 'button';
        item.appendChild(el('span', 'vc-pin-txt', variantLabel(v)));
        if (isDef) item.appendChild(el('span', 'vc-pin-def', '默认'));
        item.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (Queue.add(group, v)) toast('已加入队列：' + variantLabel(v));
          self.closePop();
        });
        (target || scroll).appendChild(item);
      };
      for (var i = 0; i < list.length; i++) addItem(list[i], false);
      if (unknownV.length && knownV.length) {
        /* 备用源默认收起：点分组标题展开/收起 */
        var groupTitle = el('div', 'vc-pin-group');
        groupTitle.title = '点击展开/收起备用源';
        var groupBody = el('div', 'vc-pin-sub');
        groupBody.style.display = 'none';
        var setG = function (open) {
          groupTitle.textContent = (open ? '▾' : '▸') + ' 备用源（画质未知 · ' + unknownV.length + '）';
          groupBody.style.display = open ? '' : 'none';
        };
        setG(false);
        groupTitle.addEventListener('click', function (ev) {
          ev.stopPropagation();
          setG(groupBody.style.display === 'none');
        });
        for (var u = 0; u < unknownV.length; u++) addItem(unknownV[u], true, groupBody);
        scroll.appendChild(groupTitle);
        scroll.appendChild(groupBody);
      }
      pop.appendChild(scroll);

      var open = el('button', 'vc-pin-item vc-pin-open', '打开面板');
      open.type = 'button';
      open.addEventListener('click', function (ev) {
        ev.stopPropagation();
        self.closePop();
        togglePanel(true);
      });
      pop.appendChild(open);

      document.body.appendChild(pop);
      var br = btn.getBoundingClientRect();
      var vw = window.innerWidth || 1000;
      var vh = window.innerHeight || 800;
      var mw = pop.offsetWidth || 224;
      var mh = pop.offsetHeight || 220;
      /* 水平：右缘对齐按钮右缘，夹在视窗内 */
      pop.style.left = Math.max(6, Math.min(br.right - mw, vw - mw - 6)) + 'px';
      /* 垂直自适应：下方放得下就向下展开；视频靠下时自动向上弹；
       * 两头都放不下则贴视窗底部夹紧，保证菜单永远完整可见 */
      var below = br.bottom + 6;
      var above = br.top - 6 - mh;
      var top;
      if (below + mh <= vh - 6) top = below;
      else if (above >= 6) top = above;
      else top = Math.max(6, vh - mh - 6);
      pop.style.top = Math.round(Math.max(6, Math.min(top, vh - mh - 6))) + 'px';
      this.pop = pop;
      /* 菜单内部任何点击都不外冒：点标题栏、条目间隙不会误关菜单 */
      pop.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
      pop.addEventListener('click', function (ev) { ev.stopPropagation(); });

      setTimeout(function () {
        if (!self.pop) return;
        var closer = function (ev) {
          var tg = ev.target;
          /* 点在菜单或按钮内（含边缘）不关闭 */
          if (self.pop && (tg === self.pop || self.pop.contains(tg))) return;
          if (tg === btn || btn.contains(tg)) return;
          document.removeEventListener('click', closer);
          self._closer = null;
          self.closePop();
        };
        self._closer = closer;
        document.addEventListener('click', closer);
      }, 0);
    },

    closePop: function () {
      if (this._closer) { try { document.removeEventListener('click', this._closer); } catch (e) { /* ignore */ } this._closer = null; }
      if (this.pop && this.pop.parentNode) this.pop.parentNode.removeChild(this.pop);
      this.pop = null;
      this.popVideo = null;
      /* 菜单关闭后回到悬停逻辑：鼠标还留在视频上就保持显示 */
      var v = this.hoverVideo;
      this.hideAll();
      if (v) this.showFor(v);
    },

    /* 悬停显示：进入视频亮出按钮，离开 200ms 后隐藏（移到按钮/菜单上则保留） */
    showFor: function (video) {
      clearTimeout(this.hideTimer);
      this.hoverVideo = video;
      for (var i = 0; i < this.items.length; i++) {
        var it = this.items[i];
        if (it.video === video) {
          this.layout(); /* 显示前刷一次位置，防止滚动后错位 */
          it.btn.classList.add('on');
        } else {
          it.btn.classList.remove('on');
        }
      }
    },

    scheduleHide: function (video) {
      var self = this;
      if (this.hoverVideo !== video) return;
      clearTimeout(this.hideTimer);
      this.hideTimer = setTimeout(function () {
        if (self.pop && self.popVideo === video) return; /* 档位菜单开着，保持显示 */
        if (self.underCursor()) return; /* 鼠标停在按钮/菜单上，保持显示 */
        self.hideAll();
      }, 200);
    },

    hideAll: function () {
      clearTimeout(this.hideTimer);
      this.hoverVideo = null;
      for (var i = 0; i < this.items.length; i++) this.items[i].btn.classList.remove('on');
    },

    underCursor: function () {
      try {
        if (this.pop && this.pop.matches(':hover')) return true;
      } catch (e) { /* ignore */ }
      for (var i = 0; i < this.items.length; i++) {
        try { if (this.items[i].btn.matches(':hover')) return true; } catch (e) { /* ignore */ }
      }
      return false;
    }
  };

  /* ============================================================
   * 11. UI 面板
   * ============================================================ */

  var CSS = ''
    + '[data-vc-root]{position:fixed;right:18px;bottom:18px;z-index:2147483000;'
    + 'font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;'
    + 'color:#1f2328}'
    + '[data-vc-root] *{box-sizing:border-box}'
    + '.vc-fab{display:flex;align-items:center;gap:6px;border:0;border-radius:999px;padding:9px 16px;'
    + 'background:#111418;color:#fff;box-shadow:0 6px 20px rgba(0,0,0,.28);cursor:grab;font-size:13px;font-weight:600;'
    + 'touch-action:none;user-select:none;-webkit-user-select:none}'
    + '.vc-fab:active{cursor:grabbing}'
    + '.vc-fab:hover{background:#000}'
    + '.vc-fab[data-count="0"]{background:#5b636e}'
    + '.vc-fab .vc-dot{width:7px;height:7px;border-radius:50%;background:#31c48d}'
    + '.vc-panel{position:absolute;right:0;bottom:52px;width:390px;max-width:calc(100vw - 30px);max-height:70vh;display:none;flex-direction:column;'
    + 'background:#fff;border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.24);overflow:hidden}'
    + '.vc-panel.on{display:flex}'
    + '.vc-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #eceef2}'
    + '.vc-title{font-weight:700;font-size:13px}'
    + '.vc-panel[data-drag=\"1\"] .vc-head{cursor:move;user-select:none;-webkit-user-select:none;touch-action:none}'
    + '.vc-panel[data-drag=\"1\"] .vc-title::before{content:\"⋮⋮ \";opacity:.4;font-weight:400}'
    + '.vc-head-actions{display:flex;gap:6px}'
    + '.vc-mini{border:1px solid #dfe3ea;background:#fff;color:#3c4450;border-radius:8px;padding:4px 8px;'
    + 'font-size:12px;cursor:pointer}'
    + '.vc-mini:hover{background:#f4f6f9}'
    + '.vc-upd{color:#3b6fe0!important;border-color:#9db9f2!important;background:#eef3ff!important;font-weight:600}'
    + '.vc-upd:hover{background:#e2ebff!important}'
    + '.vc-settings{display:flex;flex-wrap:wrap;align-items:center;gap:6px 7px;padding:9px 12px;background:#f7f8fa;border-bottom:1px solid #eceef2;font-size:11.5px;color:#5b636e}'
    + '.vc-settings select{border:1px solid #dfe3ea;border-radius:8px;padding:3px 5px;font-size:11.5px;background:#fff;color:#1f2328}'
    + '.vc-seg{border:1px solid #dfe3ea;background:#fff;color:#3c4450;border-radius:7px;padding:3px 8px;font-size:11.5px;cursor:pointer}'
    + '.vc-seg.on{background:#111418;color:#fff;border-color:#111418}'
    + '.vc-seg:hover{background:#eef1f6}'
    + '.vc-seg.on:hover{background:#000}'
    + '.vc-toggle{display:inline-flex;align-items:center;gap:4px;color:#3c4450;cursor:pointer}'
    + '.vc-toggle input{width:13px;height:13px;margin:0}'
    + '.vc-parallel,.vc-pages{border:1px solid #dfe3ea;border-radius:8px;padding:3px 4px;font-size:11.5px;background:#fff;color:#2c333d}'
    + '.vc-queue{display:flex;justify-content:space-between;gap:8px;padding:5px 12px;background:#fff;border-bottom:1px solid #eceef2;font-size:11px;color:#8a929e}'
    + '.vc-pager-note{color:#3b5bdb}'
    + '.vc-pin{position:absolute;display:none;flex-direction:row!important;align-items:center!important;gap:6px!important;'
    + 'border:1px solid rgba(255,255,255,.2)!important;border-radius:999px!important;'
    + 'padding:7px 12px 7px 10px!important;white-space:nowrap!important;'
    + 'background:linear-gradient(135deg,#5b8def,#8b6ef2)!important;color:#fff!important;'
    + 'font-size:12px!important;font-weight:600!important;line-height:1!important;'
    + 'width:max-content!important;height:auto!important;min-width:0!important;box-sizing:border-box!important;'
    + 'letter-spacing:normal!important;word-break:normal!important;overflow-wrap:normal!important;'
    + 'writing-mode:horizontal-tb!important;text-orientation:mixed!important;text-shadow:none!important;'
    + 'cursor:pointer!important;'
    + 'opacity:0!important;pointer-events:none!important;'
    + 'backdrop-filter:blur(8px);box-shadow:0 6px 18px rgba(91,141,239,.4)!important;'
    + 'transition:transform .16s cubic-bezier(.2,.8,.3,1),box-shadow .16s,filter .16s,opacity .16s linear!important}'
    + '.vc-pin.on{opacity:1!important;pointer-events:auto!important}'
    + '.vc-pin:hover{transform:translateY(-2px);box-shadow:0 10px 26px rgba(91,141,239,.55);filter:brightness(1.08)}'
    + '.vc-pin:active{transform:translateY(0)}'
    + '.vc-pin-ico{display:block!important;width:14px!important;height:14px!important;flex:0 0 auto!important;margin:0!important;stroke:#fff!important}'
    + '.vc-pin-label{display:inline!important;white-space:nowrap!important;flex:0 0 auto!important;margin:0!important;padding:0!important;line-height:1!important;font-size:12px!important}'
    + '.vc-pin-pop{position:fixed;z-index:2147483002;width:224px;background:#fff;color:#1f2328;border:1px solid rgba(255,255,255,.12);'
    + 'border-radius:14px;box-sizing:border-box;box-shadow:0 16px 40px rgba(0,0,0,.34);'
    + 'overflow:hidden;font-size:12px;animation:vc-pin-in .16s cubic-bezier(.2,.8,.3,1)}'
    + '@keyframes vc-pin-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}'
    + '.vc-pin-head{padding:9px 12px;background:linear-gradient(135deg,#f2f5ff,#f6f2ff);color:#4a5a78;'
    + 'font-size:11px;font-weight:600;border-bottom:1px solid #eceef2}'
    + '.vc-pin-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;border:0;background:#fff;'
    + 'padding:9px 12px;font-size:11.5px;color:#1f2328;cursor:pointer;box-sizing:border-box;transition:background .14s,color .14s}'
    + '.vc-pin-txt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.vc-pin-def{flex:0 0 auto;font-size:10px;font-weight:700;color:#fff;background:linear-gradient(135deg,#5b8def,#8b6ef2);'
    + 'padding:2px 7px;border-radius:999px;line-height:1.4}'
    + '.vc-pin-item:hover{background:#eef3ff;color:#3b5bdb}'
    + '.vc-pin-open{color:#5b8def;font-weight:600;border-top:1px solid #eceef2;justify-content:center}'
    + '.vc-pin-list{max-height:300px;overflow-y:auto;overscroll-behavior:contain;'
    + 'scrollbar-width:thin;scrollbar-color:rgba(102,112,133,.22) transparent}'
    + '.vc-pin-list::-webkit-scrollbar{width:4px;height:4px}'
    + '.vc-pin-list::-webkit-scrollbar-track{background:transparent}'
    + '.vc-pin-list::-webkit-scrollbar-thumb{background:rgba(102,112,133,.18);border-radius:99px}'
    + '.vc-pin-list:hover::-webkit-scrollbar-thumb{background:rgba(102,112,133,.34)}'
    + '.vc-pin-group{padding:6px 12px 4px;font-size:10.5px;font-weight:600;color:#98a1b0;'
    + 'border-top:1px solid #eceef2;margin-top:2px;background:#fafbfd;cursor:pointer;user-select:none}'
    + '.vc-pin-group:hover{color:#5b8def;background:#f2f5ff}'
    + '.vc-pin-head{cursor:pointer;user-select:none}'
    + '.vc-pin-item.dim{color:#8a93a3}'
    + '.vc-list{overflow:auto;padding:8px 10px 12px}'
    + '.vc-row{display:flex;gap:9px;padding:8px;border-radius:10px}'
    + '.vc-row:hover{background:#f6f8fb}'
    + '.vc-row.vc-row-focus{background:rgba(91,141,239,.09);outline:1.5px solid #5b8def;outline-offset:-1.5px;'
    + 'animation:vcFocusFlash 1.1s ease-out 1}'
    + '@keyframes vcFocusFlash{0%{background:rgba(91,141,239,.05)}18%{background:rgba(91,141,239,.34)}'
    + '38%{background:rgba(91,141,239,.08)}58%{background:rgba(91,141,239,.30)}100%{background:rgba(91,141,239,.09)}}'
    + '.vc-row.vc-row-flash{animation:vcFocusFlash 1.1s ease-out 1}'
    + '.vc-thumb{position:relative;flex:0 0 auto;width:84px;height:52px;border-radius:8px;overflow:hidden;background:#eceff4}'
    + '.vc-thumb img{width:100%;height:100%;object-fit:cover;display:block;background:#eceff4}'
    + '.vc-thumb i{position:absolute;inset:0;display:grid;place-items:center;font-style:normal;font-size:15px;color:#98a1b0}'
    + '.vc-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}'
    + '.vc-row-top{display:flex;align-items:center;gap:8px}'
    + '.vc-badge{flex:0 0 auto;border-radius:6px;background:#eef2ff;color:#3b5bdb;font-size:11px;font-weight:700;padding:2px 6px;text-transform:uppercase}'
    + '.vc-row-title{flex:1;min-width:0;font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.vc-row-sub{font-size:11px;color:#8a929e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.vc-row-bottom{display:flex;align-items:center;gap:6px}'
    + '.vc-res{flex:1;min-width:0;border:1px solid #dfe3ea;border-radius:8px;padding:5px 6px;font-size:12px;background:#fff}'
    + '.vc-dl{border:0;border-radius:8px;padding:6px 12px;background:#111418;color:#fff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}'
    + '.vc-dl:hover{background:#000}'
    + '.vc-dl[disabled]{background:#b9c0ca;cursor:default}'
    + '.vc-progress{height:3px;border-radius:2px;background:#e9edf3;overflow:hidden}'
    + '.vc-progress i{display:block;height:100%;width:0;background:#3b5bdb;transition:width .2s}'
    + '.vc-empty{padding:22px 14px;text-align:center;color:#8a929e;font-size:12px;line-height:1.7}'
    + '.vc-note{padding:8px 14px 12px;color:#8a929e;font-size:11px;border-top:1px solid #eceef2}'
    + '.vc-toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#111418;color:#fff;'
    + 'padding:9px 14px;border-radius:10px;font-size:12px;z-index:2147483001;opacity:0;transition:opacity .2s;max-width:70vw}'
    + '.vc-toast.on{opacity:1}';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  var toastTimer = 0;
  function toast(msg, ms) {
    if (!State.ui || !State.ui.toast) return;
    var t = State.ui.toast;
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('on'); }, ms || 2600);
  }

  /* ============================================================
   * 9.8 悬浮球：文案带版本号 + 按住拖拽换位置（位置记忆）
   * ============================================================ */

  var FAB_POS_KEY = 'vc.fabPos.v1';

  /* 悬浮球文案：视频 N · v版本号 */
  function fabCountLabel(n) {
    return '视频 ' + n + ' · v' + VERSION;
  }

  /* 把悬浮球位置夹紧在视窗内：0 ≤ right ≤ vw-w，0 ≤ bottom ≤ vh-h */
  function clampFabPos(right, bottom, vw, vh, w, h) {
    var maxR = Math.max(0, Math.round((vw || 0) - (w || 0)));
    var maxB = Math.max(0, Math.round((vh || 0) - (h || 0)));
    function c(v, max) {
      var n = Number(v);
      if (!isFinite(n)) n = 0;
      n = Math.round(n);
      if (n < 0) n = 0;
      if (n > max) n = max;
      return n;
    }
    return { right: c(right, maxR), bottom: c(bottom, maxB) };
  }

  /* 拖拽实现：pointerdown 记起点，pointermove 超过 5px 判定为拖拽，
   * 松手时把位置写回存储；拖拽后的那次 click 由 justMoved 拦截，
   * 平时单击仍是打开/关闭面板。面板是 root 的绝对定位子元素，会跟着球一起走。 */
  var FabDrag = {
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    startRight: 0,
    startBottom: 0,
    load: function () {
      var pos = Store.get(FAB_POS_KEY, null);
      if (!pos || typeof pos !== 'object') return null;
      if (typeof pos.right !== 'number' || typeof pos.bottom !== 'number') return null;
      if (!isFinite(pos.right) || !isFinite(pos.bottom)) return null;
      return pos;
    },
    apply: function (pos) {
      if (!State.ui || !State.ui.root) return;
      var rect = State.ui.root.getBoundingClientRect();
      var vw = document.documentElement.clientWidth || window.innerWidth || 1200;
      var vh = document.documentElement.clientHeight || window.innerHeight || 800;
      var p = clampFabPos(pos.right, pos.bottom, vw, vh, rect.width || 110, rect.height || 44);
      State.ui.root.style.right = p.right + 'px';
      State.ui.root.style.bottom = p.bottom + 'px';
      if (State.ui.panel && State.ui.panel.classList.contains('on')) placePanel();
    },
    justMoved: function () { return this.moved; },
    init: function () {
      var self = this;
      if (!State.ui || !State.ui.fab || !State.ui.root) return;
      var saved = this.load();
      if (saved) this.apply(saved);
      var fab = State.ui.fab;
      var root = State.ui.root;
      fab.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        self.dragging = true;
        self.moved = false;
        self.startX = e.clientX;
        self.startY = e.clientY;
        var rect = root.getBoundingClientRect();
        self.startRight = (document.documentElement.clientWidth || window.innerWidth || 1200) - rect.right;
        self.startBottom = (document.documentElement.clientHeight || window.innerHeight || 800) - rect.bottom;
        try { if (fab.setPointerCapture) fab.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      });
      fab.addEventListener('pointermove', function (e) {
        if (!self.dragging) return;
        var dx = e.clientX - self.startX;
        var dy = e.clientY - self.startY;
        if (!self.moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        self.moved = true;
        fab.style.cursor = 'grabbing';
        self.apply({ right: self.startRight - dx, bottom: self.startBottom - dy });
      });
      var finish = function () {
        if (!self.dragging) return;
        self.dragging = false;
        fab.style.cursor = '';
        if (!self.moved) return;
        var rect = root.getBoundingClientRect();
        Store.set(FAB_POS_KEY, {
          right: Math.round((document.documentElement.clientWidth || window.innerWidth || 1200) - rect.right),
          bottom: Math.round((document.documentElement.clientHeight || window.innerHeight || 800) - rect.bottom)
        });
        toast('悬浮球位置已记住，下次打开还在这里');
      };
      fab.addEventListener('pointerup', finish);
      fab.addEventListener('pointercancel', finish);
      /* 窗口尺寸变化时按存档重新夹紧，避免球被留在视窗外 */
      window.addEventListener('resize', function () {
        var pos = self.load();
        if (pos) self.apply(pos);
        if (State.ui && State.ui.panel) placePanel();
      });
    }
  };

  function buildUI() {
    var root = el('div');
    root.setAttribute('data-vc-root', '');
    var style = el('style');
    style.textContent = CSS;
    root.appendChild(style);

    var fab = el('button', 'vc-fab');
    var dot = el('span', 'vc-dot');
    var fabText = el('span', '', fabCountLabel(0));
    fab.appendChild(dot);
    fab.appendChild(fabText);
    fab.title = '视频嗅探 v' + VERSION + '：点击查看页面上的视频（快捷键 Alt+V）；按住可拖动换位置';
    root.appendChild(fab);

    var panel = el('div', 'vc-panel');
    var head = el('div', 'vc-head');
    head.appendChild(el('div', 'vc-title', '视频嗅探'));
    var acts = el('div', 'vc-head-actions');
    var updBadge = el('button', 'vc-mini vc-upd');
    updBadge.style.display = 'none';
    updBadge.onclick = function () { updOpenInstallPage(); };
    var rescan = el('button', 'vc-mini', '重新扫描');
    var btnAll = el('button', 'vc-mini', '全部下载');
    btnAll.title = '把列出的视频按默认画质加入下载队列';
    var close = el('button', 'vc-mini', '关闭');
    close.title = '脱离窗口里点「关闭」会先收回面板再关闭';
    var detachBtn = el('button', 'vc-mini', '脱离');
    detachBtn.title = '把面板弹出到独立窗口（像调试工具），主页面继续嗅探';
    detachBtn.addEventListener('click', function () {
      if (Detach.isDetached()) Detach.recall(false);
      else Detach.detach();
    });
    acts.appendChild(updBadge);
    acts.appendChild(btnAll);
    acts.appendChild(rescan);
    acts.appendChild(detachBtn);
    acts.appendChild(close);
    head.appendChild(acts);
    panel.appendChild(head);

    var settings = el('div', 'vc-settings');
    settings.appendChild(el('span', '', '画质'));
    var prefSel = el('select');
    var prefOpts = [
      ['max', '最高画质'], ['1080', '1080p 优先'], ['720', '720p 优先'],
      ['480', '480p 优先'], ['360', '360p 优先'], ['min', '最低画质']
    ];
    for (var i = 0; i < prefOpts.length; i++) {
      var o = el('option', '', prefOpts[i][1]);
      o.value = prefOpts[i][0];
      prefSel.appendChild(o);
    }
    prefSel.value = State.settings.pref;
    settings.appendChild(prefSel);

    /* 下载方式：单按钮切换（按序 ↔ 并行），点一下即切，不会找不到关闭并行的入口 */
    var modeBtn = el('button', 'vc-seg');
    modeBtn.title = '点击切换下载方式：按序（一个下载完再下一个）↔ 并行（多个同时下载）';
    modeBtn.addEventListener('click', function () {
      State.settings.mode = State.settings.mode === 'parallel' ? 'serial' : 'parallel';
      Store.set(STORE_KEY.settings, State.settings);
      updateSettingsUI();
      Queue.pump();
      toast('下载方式：' + (State.settings.mode === 'parallel' ? '并行' : '按序'));
    });
    settings.appendChild(modeBtn);

    var parallelSel = el('select', 'vc-parallel');
    [2, 3, 4].forEach(function (n) {
      var opt = el('option', '', n + ' 路');
      opt.value = String(n);
      parallelSel.appendChild(opt);
    });
    parallelSel.title = '并行下载时同时进行的任务数（仅并行模式）';
    parallelSel.addEventListener('change', function () {
      State.settings.parallel = parseInt(parallelSel.value, 10) || 3;
      Store.set(STORE_KEY.settings, State.settings);
      Queue.pump();
    });
    settings.appendChild(parallelSel);

    /* 自动翻页：本页下载完往下翻 */
    var autoWrap = el('label', 'vc-toggle');
    var autoToggle = el('input');
    autoToggle.type = 'checkbox';
    autoToggle.title = '本页下载完成后自动往下翻，继续抓取并下载';
    autoToggle.addEventListener('change', function () {
      if (autoToggle.checked) startPager();
      else stopPager('手动关闭');
    });
    autoWrap.appendChild(autoToggle);
    autoWrap.appendChild(el('span', '', '自动翻页'));
    settings.appendChild(autoWrap);

    /* 视频旁按钮：把下载 pin 到页面里的每个视频上 */
    var pinWrap = el('label', 'vc-toggle');
    var pinToggle = el('input');
    pinToggle.type = 'checkbox';
    pinToggle.title = '在每个视频旁边显示「下载」按钮';
    pinToggle.addEventListener('change', function () {
      State.settings.pinVideos = pinToggle.checked;
      Store.set(STORE_KEY.settings, State.settings);
      if (pinToggle.checked) Pins.start(); else Pins.stop();
    });
    pinWrap.appendChild(pinToggle);
    pinWrap.appendChild(el('span', '', '视频旁按钮'));
    settings.appendChild(pinWrap);

    /* 标题栏拖拽：按住面板标题栏可把面板拖到任意位置 */
    var dragWrap = el('label', 'vc-toggle');
    var dragToggle = el('input');
    dragToggle.type = 'checkbox';
    dragToggle.title = '按住面板标题栏可拖动位置，位置会被记住';
    dragToggle.addEventListener('change', function () {
      State.settings.panelDrag = dragToggle.checked;
      Store.set(STORE_KEY.settings, State.settings);
      PanelDrag.applyState();
    });
    dragWrap.appendChild(dragToggle);
    dragWrap.appendChild(el('span', '', '标题栏拖拽'));
    settings.appendChild(dragWrap);

    /* 控制栏下载按钮：唯一形态（无开关），由 BarIcon 三路兜底维护；设置区不再提供切换 */

    var pagesSel = el('select', 'vc-pages');
    [3, 5, 10, 20].forEach(function (n) {
      var opt = el('option', '', '最多 ' + n + ' 页');
      opt.value = String(n);
      pagesSel.appendChild(opt);
    });
    pagesSel.title = '自动翻页的页数上限';
    pagesSel.addEventListener('change', function () {
      State.settings.maxPages = parseInt(pagesSel.value, 10) || 5;
      if (Pager.active) Pager.max = State.settings.maxPages;
      Store.set(STORE_KEY.settings, State.settings);
    });
    settings.appendChild(pagesSel);

    var blockBtn = el('button', 'vc-mini', '屏蔽 0');
    blockBtn.title = '管理屏蔽的来源域名：行内点「屏蔽」按来源隐藏';
    blockBtn.addEventListener('click', function () { clearBlockList(false); });
    settings.appendChild(blockBtn);
    panel.appendChild(settings);

    var queueBar = el('div', 'vc-queue');
    var queueText = el('span', 'vc-queue-text', '队列：空闲');
    var pagerNote = el('span', 'vc-pager-note', '');
    queueBar.appendChild(queueText);
    queueBar.appendChild(pagerNote);
    panel.appendChild(queueBar);

    var list = el('div', 'vc-list');
    panel.appendChild(list);

    var note = el('div', 'vc-note', '分辨率按播放列表档位显示；下载失败时可用「复制链接」交给其他工具。');
    panel.appendChild(note);

    var toastEl = el('div', 'vc-toast');
    root.appendChild(toastEl);
    root.appendChild(panel);
    document.body.appendChild(root);

    State.ui = {
      root: root, fab: fab, fabText: fabText, panel: panel, list: list, note: note,
      head: head, detachBtn: detachBtn, updBadge: updBadge,
      prefSel: prefSel, blockBtn: blockBtn, toast: toastEl,
      btnAll: btnAll, modeBtn: modeBtn, parallelSel: parallelSel,
      autoToggle: autoToggle, pagesSel: pagesSel, pinToggle: pinToggle, dragToggle: dragToggle,
      queueText: queueText, pagerNote: pagerNote,
      rows: Object.create(null)
    };
    updateBlockBtn();
    updateSettingsUI();

    fab.addEventListener('click', function () { if (FabDrag.justMoved()) return; togglePanel(); });
    close.addEventListener('click', function () { togglePanel(false); });
    rescan.addEventListener('click', function () { rescanAll(); });
    btnAll.addEventListener('click', function () {
      var n = enqueueAll(true);
      if (!n && !Pager.active) toast('没有可加入队列的视频（先让页面播放几秒）');
      /* 自动翻页开启时：本页全部下载完后自动翻下一页继续
       * （startPager 已置 Pager.active=true，这里直接进入循环） */
      if (State.settings.autoPage) pagerStep();
    });
    prefSel.addEventListener('change', function () {
      State.settings.pref = prefSel.value;
      Store.set(STORE_KEY.settings, State.settings);
      renderList();
      toast('默认画质已设为 ' + prefLabel(State.settings.pref));
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.altKey && (ev.key === 'v' || ev.key === 'V')) {
        ev.preventDefault();
        togglePanel();
      }
    });
  }

  /* 面板放置：默认向左展开（右缘对齐球右缘）；球被拖到屏幕左侧时自动右移、
   * 并始终夹紧在视窗内，保证拖到左下角面板也不会伸出屏幕 */
  /* ============================================================
   * 11.4 面板标题栏拖拽（页面内 fixed 自由定位）与脱离页面（独立窗口）
   * ============================================================ */

  var PanelDrag = {
    enabled: function () {
      return !!(State.settings && State.settings.panelDrag !== false) && !Detach.isDetached();
    },
    applyState: function () {
      if (!State.ui || !State.ui.panel) return;
      var p = State.ui.panel;
      if (this.enabled()) {
        p.setAttribute('data-drag', '1');
        if (State.panelOpen) this.restore();
      } else {
        p.removeAttribute('data-drag');
        this.dock();
        if (State.panelOpen) placePanel();
      }
    },
    /* 有存档且开关开启：面板打开时恢复到上次拖到的位置 */
    restore: function () {
      var p = State.ui.panel;
      var pos = Store.get(STORE_KEY.panelPos, null);
      if (!pos || typeof pos.left !== 'number' || typeof pos.top !== 'number') { this.dock(); return; }
      p.style.position = 'fixed';
      p.style.right = 'auto';
      p.style.bottom = 'auto';
      var c = this.clampPos(pos.left, pos.top);
      p.style.left = c.left + 'px';
      p.style.top = c.top + 'px';
    },
    /* 回到停靠模式（跟随悬浮球）：inline 定位全部清空，
     * 漏掉任何一个（如 top）都会残留错位，导致面板看起来「打不开」 */
    dock: function () {
      var p = State.ui.panel;
      p.style.position = '';
      p.style.left = '';
      p.style.top = '';
      p.style.right = '';
      p.style.bottom = '';
    },
    clampPos: function (left, top) {
      var p = State.ui.panel;
      var vw = document.documentElement.clientWidth || window.innerWidth || 1200;
      var vh = document.documentElement.clientHeight || window.innerHeight || 800;
      var w = p.offsetWidth || 390;
      var h = p.offsetHeight || 320;
      if (!isFinite(left) || left <= 0) left = vw - w - 18;
      if (!isFinite(top) || top <= 0) top = Math.max(6, vh - h - 90);
      left = Math.round(Math.min(Math.max(left, 6), Math.max(6, vw - w - 6)));
      top = Math.round(Math.min(Math.max(top, 6), Math.max(6, vh - h - 6)));
      return { left: left, top: top };
    },
    clampNow: function () {
      var p = State.ui.panel;
      if (!p || p.style.position !== 'fixed') return;
      var c = this.clampPos(parseFloat(p.style.left), parseFloat(p.style.top));
      p.style.left = c.left + 'px';
      p.style.top = c.top + 'px';
    },
    init: function () {
      var self = this;
      if (!State.ui || !State.ui.head || !State.ui.panel) return;
      State.ui.head.addEventListener('mousedown', function (ev) {
        if (!self.enabled() || ev.button !== 0) return;
        var tg = ev.target;
        if (tg && tg.closest && tg.closest('button, select, input, label')) return;
        var p = State.ui.panel;
        var rect = p.getBoundingClientRect();
        if (p.style.position !== 'fixed') {
          p.style.position = 'fixed';
          p.style.left = rect.left + 'px';
          p.style.top = rect.top + 'px';
          p.style.right = 'auto';
          p.style.bottom = 'auto';
        }
        var offX = ev.clientX - rect.left;
        var offY = ev.clientY - rect.top;
        var move = function (e2) {
          var c = self.clampPos(e2.clientX - offX, e2.clientY - offY);
          p.style.left = c.left + 'px';
          p.style.top = c.top + 'px';
        };
        var up = function () {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          try {
            Store.set(STORE_KEY.panelPos, { left: parseFloat(p.style.left), top: parseFloat(p.style.top) });
          } catch (e) { /* ignore */ }
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
        ev.preventDefault();
      });
    }
  };

  var Detach = {
    win: null,
    poll: 0,
    isDetached: function () { return !!(this.win && !this.win.closed); },
    detach: function () {
      if (this.isDetached()) { try { this.win.focus(); } catch (e) {} return; }
      if (!State.ui || !State.ui.panel || !State.ui.root) return;
      var w = null;
      try {
        w = window.open('', 'vc-detached', 'width=440,height=680,menubar=no,toolbar=no,location=no,status=no,resizable=yes');
      } catch (e) { w = null; }
      if (!w) { toast('弹窗被浏览器拦截：请允许本站弹出窗口后重试'); return; }
      this.win = w;
      try {
        var d = w.document;
        d.title = '视频嗅探 · 脱离模式';
        d.body.innerHTML = '';
        d.body.style.cssText = 'margin:0;background:#eef1f5;';
        var st = d.createElement('style');
        st.textContent = CSS;
        d.head.appendChild(st);
        var st2 = d.createElement('style');
        st2.textContent = '.vc-panel{position:static!important;width:100%!important;max-width:none!important;'
          + 'max-height:none!important;height:100vh!important;display:flex!important;border-radius:0!important;'
          + 'box-shadow:none!important}.vc-head{cursor:default!important}.vc-list{flex:1!important}';
        d.head.appendChild(st2);
        State.ui.panel.classList.add('on');
        d.body.appendChild(State.ui.panel);   /* 面板整体搬进独立窗口，嗅探/下载仍在主页面跑 */
        var btn = State.ui.detachBtn;
        if (btn) { btn.textContent = '收回'; btn.title = '把面板收回页面内'; }
        var self = this;
        this.poll = setInterval(function () {
          if (!self.win || self.win.closed) self.recall(true);
        }, 500);
        toast('面板已脱离到独立窗口');
      } catch (e) {
        this.win = null;
        try { w.close(); } catch (e2) { /* ignore */ }
        toast('脱离失败：' + (e && e.message ? e.message : '未知错误'));
      }
    },
    recall: function (auto) {
      if (this.poll) { clearInterval(this.poll); this.poll = 0; }
      var w = this.win;
      this.win = null;
      if (w && !w.closed) { try { w.close(); } catch (e) { /* ignore */ } }
      if (!State.ui || !State.ui.panel || !State.ui.root) return;
      if (State.ui.panel.ownerDocument !== document) {
        State.ui.root.appendChild(State.ui.panel);   /* 搬回页面 */
      }
      var btn = State.ui.detachBtn;
      if (btn) { btn.textContent = '脱离'; btn.title = '把面板弹出到独立窗口（像调试工具），主页面继续嗅探'; }
      State.ui.panel.classList.add('on');
      PanelDrag.applyState();
      if (State.panelOpen) placePanel();
      toast(auto ? '独立窗口已关闭，面板已收回' : '面板已收回页面内');
    }
  };

  function placePanel() {
    if (!State.ui || !State.ui.panel || !State.ui.root) return;
    if (Detach.isDetached()) return;
    var panel = State.ui.panel;
    if (panel.style.position === 'fixed') { PanelDrag.clampNow(); return; }
    if (!panel.classList.contains('on')) {
      panel.style.left = 'auto';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
      return;
    }
    var vw = document.documentElement.clientWidth || window.innerWidth || 1200;
    panel.style.left = 'auto';
    panel.style.right = '0px';
    var panelW = panel.getBoundingClientRect().width || 390;
    var rootRect = State.ui.root.getBoundingClientRect();
    var leftEdge = rootRect.right - panelW;
    var minLeft = 6;
    var maxLeft = Math.max(minLeft, vw - panelW - 6);
    var want = Math.min(Math.max(leftEdge, minLeft), maxLeft);
    panel.style.right = Math.round(rootRect.right - panelW - want) + 'px';
  }

  function togglePanel(force) {
    var open = (force === undefined) ? !State.panelOpen : !!force;
    /* 面板脱离在独立窗口时，先收回再处理开关 */
    if (Detach.isDetached()) Detach.recall(false);
    State.panelOpen = open;
    if (!State.ui) return;
    State.ui.panel.classList.toggle('on', open);
    if (open) {
      PanelDrag.applyState();
      placePanel();
      scanDom();
      renderList();
      startPolling();
    } else {
      stopPolling();
    }
  }

  function startPolling() {
    stopPolling();
    State.scanTimer = setInterval(function () {
      scanDom();
      renderList();
    }, 2000);
  }

  function stopPolling() {
    if (State.scanTimer) clearInterval(State.scanTimer);
    State.scanTimer = 0;
  }

  var renderTimer = 0;
  function renderSoon() {
    if (renderTimer) return;
    renderTimer = setTimeout(function () {
      renderTimer = 0;
      if (!State.ui) return;
      updateCount();
      if (State.panelOpen) renderList();
    }, 120);
  }

  function groupCount() {
    var n = 0;
    for (var k in State.groups) {
      if (Object.prototype.hasOwnProperty.call(State.groups, k)) {
        var g = State.groups[k];
        /* 只数当前页面世代的条目，与面板列表口径一致 */
        if (g.variants.length && g.gen === State.gen) n++;
      }
    }
    return n;
  }

  function updateCount() {
    if (!State.ui) return;
    var n = groupCount();
    State.ui.fabText.textContent = fabCountLabel(n);
    State.ui.fab.setAttribute('data-count', String(n));
  }

  function variantTitle(g, v) {
    var site = g.site || g.host;
    var label = variantLabel(v);
    return site + ' · ' + label;
  }

  function renderList() {
    if (!State.ui) return;
    var list = State.ui.list;
    /* 只渲染当前页面世代的条目：
     * 切页后上一页的残留（DOM 里还没被 React 替换掉的 <video>、
     * PerformanceObserver 延迟上报的资源、内联 HTML 里遗留的旧 URL）
     * 都带着旧世代标记，在这里被挡掉，不会回流到新页面列表。 */
    var keys = State.order.filter(function (k) {
      var g = State.groups[k];
      return g && g.variants.length && g.gen === State.gen;
    });
    /* 内容签名：嗅探与轮询会频繁触发重建，无变化时直接跳过，
     * 避免正在展开的画质下拉 <select> 被替换导致「一点就合上」 */
    var sigParts = [];
    for (var si = 0; si < keys.length; si++) {
      (function () {
        var sg = State.groups[keys[si]];
        /* 带上标题相关字段：切页后 <video> 渲染完才补得到推文摘要/作者，
         * 签名里没有它们的话，标题会一直停在「X 视频 · <id>」不更新 */
        sigParts.push(keys[si] + '|' + (sg.cover || '') + '|' + (sg.note || '') + '|' +
          (sg.snippet || '') + '|' + (sg.author || '') + '|' + sg.variants.map(function (v) {
            return [v.url, v.width, v.height, v.bandwidth, v.kind, v.audio ? 1 : 0, v.hasVideo].join(',');
          }).join(';'));
      })();
    }
    sigParts.push('pref=' + (State.settings.pref || ''));
    /* 带上世代：切页后即便条目集合恰好相同，也要重建一次列表 */
    sigParts.push('gen=' + State.gen);
    var sig = sigParts.join('\n');
    if (State.listSig === sig) return;
    State.listSig = sig;

    list.textContent = '';

    if (!keys.length) {
      var empty = el('div', 'vc-empty');
      empty.appendChild(el('div', '', '还没有发现视频'));
      empty.appendChild(el('div', '', '先让页面上的视频播放几秒，脚本会自动嗅探到 mp4 / m3u8。'));
      list.appendChild(empty);
      return;
    }

    keys.forEach(function (key) {
      var g = State.groups[key];
      if (!g.variants.length) return;

      var row = el('div', 'vc-row');

      /* 封面缩略图：一眼认出是哪条视频 */
      var thumb = el('div', 'vc-thumb');
      if (g.cover) {
        var thumbImg = el('img');
        thumbImg.src = g.cover;
        thumbImg.alt = '';
        thumbImg.loading = 'lazy';
        thumbImg.setAttribute('referrerpolicy', 'no-referrer');
        thumb.appendChild(thumbImg);
      } else {
        thumb.appendChild(el('i', '', '▶'));
      }
      row.appendChild(thumb);

      var body = el('div', 'vc-body');
      var top = el('div', 'vc-row-top');
      top.appendChild(el('span', 'vc-badge', g.mediaId ? 'x' : (classifyUrl(g.variants[0].url) === 'hls' ? 'hls' : 'mp4')));

      var textWrap = el('div');
      textWrap.style.flex = '1';
      textWrap.style.minWidth = '0';
      var title = el('div', 'vc-row-title');
      var titleText;
      if (g.snippet) titleText = g.snippet;
      else if (g.author) titleText = '@' + g.author + ' 的视频';
      else if (g.mediaId) titleText = 'X 视频 · ' + g.mediaId;
      else titleText = (g.site || '') + ' 视频';
      title.textContent = titleText;
      title.title = titleText + (g.mediaId ? '（' + g.mediaId + '）' : '');

      var sub = el('div', 'vc-row-sub');
      var count = g.variants.length;
      var subParts = [];
      if (g.author && g.snippet) subParts.push('@' + g.author);
      if (g.host) subParts.push(g.host);
      var unknownN = g.variants.filter(function (v) { return !(v.width || v.height); }).length;
      subParts.push(count + ' 个档位' + (unknownN ? '（' + unknownN + ' 个备用源）' : ''));
      if (g.note) subParts.push(g.note);
      sub.textContent = subParts.join(' · ');
      textWrap.appendChild(title);
      textWrap.appendChild(sub);
      top.appendChild(textWrap);
      body.appendChild(top);

      var bottom = el('div', 'vc-row-bottom');
      var sel = el('select', 'vc-res');
      var videoVariants = g.variants.filter(function (v) { return v.hasVideo !== false; });
      var allV = (videoVariants.length ? videoVariants : g.variants).slice().sort(function (a, b) {
        return (shortSide(a) - shortSide(b)) || ((a.bandwidth || 0) - (b.bandwidth || 0));
      });
      /* 已知画质的档位在前；识别不出分辨率的折进「备用源」分组，不再干扰选档 */
      var knownV = allV.filter(function (v) { return v.width || v.height; });
      var unknownV = allV.filter(function (v) { return !(v.width || v.height); });
      var i;
      var fillOpt = function (v) {
        var op = el('option');
        op.value = v.url;
        op._variant = v;
        op.textContent = variantLabel(v)
          + (v.hasVideo === false ? ' · 仅音频' : '')
          + (v.kind === 'hls' || v.kind === 'hls-media' ? ' · HLS' : '');
        return op;
      };
      for (i = 0; i < knownV.length; i++) sel.appendChild(fillOpt(knownV[i]));
      if (unknownV.length) {
        var og = document.createElement('optgroup');
        og.label = '备用源（画质未知）';
        for (i = 0; i < unknownV.length; i++) og.appendChild(fillOpt(unknownV[i]));
        sel.appendChild(og);
      }
      var preferred = pickVariant(knownV.length ? knownV : allV, State.settings.pref);
      if (preferred) sel.value = preferred.url;
      bottom.appendChild(sel);

      var copy = el('button', 'vc-mini', '复制');
      copy.title = '复制当前档位的直链';
      copy.addEventListener('click', function () {
        var chosen = sel.options[sel.selectedIndex];
        var u = chosen ? chosen.value : '';
        copyText(u);
      });
      bottom.appendChild(copy);

      var block = el('button', 'vc-mini', '屏蔽');
      block.title = '不再显示来自 ' + (g.host || '该来源') + ' 的视频';
      block.addEventListener('click', function () { blockHost(g.host); });
      bottom.appendChild(block);

      var dl = el('button', 'vc-dl', '下载');
      var prog = el('div', 'vc-progress');
      var bar = el('i');
      prog.appendChild(bar);
      prog.style.display = 'none';

      dl.addEventListener('click', function () {
        var chosen = sel.options[sel.selectedIndex];
        if (!chosen || !chosen._variant) return;
        /* 入队后由 Queue 按「按序 / 并行」设置调度 */
        if (!Queue.add(g, chosen._variant)) return;
        prog.style.display = 'block';
        bar.style.width = '3%';
      });

      bottom.appendChild(dl);
      body.appendChild(bottom);
      body.appendChild(prog);
      row.appendChild(body);
      list.appendChild(row);

      /* 记住行内控件，队列状态变化时直接改文案，不重建整张列表 */
      if (!State.ui.rows) State.ui.rows = Object.create(null);
      State.ui.rows[key] = { dl: dl, prog: prog, bar: bar, row: row };
    });
    /* 列表重建后清掉不再展示的行引用（切页后旧条目已从 DOM 移除，
     * 留着会让队列进度更新到看不见的节点上） */
    if (State.ui.rows) {
      for (var rk in State.ui.rows) {
        if (!Object.prototype.hasOwnProperty.call(State.ui.rows, rk)) continue;
        if (keys.indexOf(rk) < 0) delete State.ui.rows[rk];
      }
    }
    /* 恢复当前焦点行（数据重建后保持选中背景，不重复闪烁） */
    if (State.focusKey) {
      var fr = State.ui.rows[State.focusKey];
      if (fr && fr.row) {
        if (State.focusRow && State.focusRow !== fr.row) State.focusRow.classList.remove('vc-row-focus');
        State.focusRow = fr.row;
        fr.row.classList.add('vc-row-focus');
      } else {
        State.focusKey = null;
        State.focusRow = null;
      }
    }
    Queue.render();
  }

  /* 焦点定位：把面板列表滚到对应条目，加选中边框并闪烁一下后保持选中背景。
   * flash=false 用于数据重建后的恢复，只保背景不再闪 */
  function focusRow(key, flash) {
    if (!State.ui || !State.ui.rows) return;
    var ref = State.ui.rows[key];
    if (!ref || !ref.row) { State.focusKey = null; State.focusRow = null; return; }
    State.focusKey = key;
    var row = ref.row;
    if (State.focusRow && State.focusRow !== row) State.focusRow.classList.remove('vc-row-focus');
    State.focusRow = row;
    row.classList.add('vc-row-focus');
    if (flash) {
      /* 重启闪烁动画 */
      row.style.animation = 'none';
      void row.offsetHeight;
      row.style.animation = '';
    }
    try {
      row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      try { row.scrollIntoView(); } catch (e2) { /* ignore */ }
    }
  }

  function copyText(text) {
    if (!text) return;
    var done = function () { toast('链接已复制'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
        return;
      }
    } catch (e) { /* ignore */ }
    fallbackCopy(text, done);
  }

  function fallbackCopy(text, done) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      done();
    } catch (e) {
      toast('复制失败，请手动选择链接');
    }
  }

  /* 按来源域名屏蔽：立刻隐藏已有条目并写入设置（下次打开也生效） */
  function blockHost(host) {
    host = (host || '').toLowerCase();
    if (!host) return;
    if (!Array.isArray(State.settings.blockHosts)) State.settings.blockHosts = [];
    if (State.settings.blockHosts.indexOf(host) < 0) State.settings.blockHosts.push(host);
    Store.set(STORE_KEY.settings, State.settings);

    var removed = 0;
    var keep = [];
    for (var i = 0; i < State.order.length; i++) {
      var key = State.order[i];
      var g = State.groups[key];
      if (g && g.host === host) {
        delete State.groups[key];
        removed++;
      } else {
        keep.push(key);
      }
    }
    State.order = keep;
    updateBlockBtn();
    updateCount();
    if (State.panelOpen) renderList();
    toast('已屏蔽 ' + host + (removed ? '（移除 ' + removed + ' 条）' : ''));
  }

  /* 查看/清空屏蔽列表 */
  function clearBlockList(force) {
    var list = (State.settings && State.settings.blockHosts) || [];
    if (!list.length) {
      toast('屏蔽列表是空的：在每行点「屏蔽」按来源隐藏');
      return;
    }
    if (!force && typeof window !== 'undefined' && window.confirm) {
      if (!window.confirm('当前屏蔽 ' + list.length + ' 个来源：\n' + list.join('\n') + '\n\n点确定清空屏蔽列表？')) return;
    }
    State.settings.blockHosts = [];
    Store.set(STORE_KEY.settings, State.settings);
    updateBlockBtn();
    toast('已清空屏蔽列表');
  }

  function updateBlockBtn() {
    if (!State.ui || !State.ui.blockBtn) return;
    var n = (State.settings && State.settings.blockHosts) || [];
    State.ui.blockBtn.textContent = '屏蔽 ' + n.length;
  }

  /* 按设置刷新「下载方式 / 路数 / 自动翻页 / 页数」的显示状态 */
  function updateSettingsUI() {
    if (!State.ui || !State.settings) return;
    var parallel = State.settings.mode === 'parallel';
    if (State.ui.modeBtn) {
      State.ui.modeBtn.textContent = parallel ? '下载方式：并行' : '下载方式：按序';
      State.ui.modeBtn.classList.toggle('on', parallel);
    }
    if (State.ui.parallelSel) {
      State.ui.parallelSel.style.display = parallel ? '' : 'none';
      State.ui.parallelSel.value = String(State.settings.parallel);
    }
    if (State.ui.autoToggle) State.ui.autoToggle.checked = !!State.settings.autoPage;
    if (State.ui.pinToggle) State.ui.pinToggle.checked = State.settings.pinVideos !== false;
    if (State.ui.dragToggle) State.ui.dragToggle.checked = State.settings.panelDrag !== false;
    if (State.ui.pagesSel) {
      State.ui.pagesSel.value = String(State.settings.maxPages);
      State.ui.pagesSel.disabled = !State.settings.autoPage;
    }
  }

  /* 清空扫描状态（重新扫描 / SPA 路由切换共用）：
   * 只清嗅探与列表，进行中的下载任务不受影响。
   * Net.seen 保留：它是「URL+世代」的去重表，跨世代保留才能判断
   * 某个上报属于旧页面（而不是把旧地址当新资源重新收一遍）。 */
  function clearScanState() {
    Net.order.length = 0;
    State.groups = Object.create(null);
    State.order.length = 0;
    State.parsing = Object.create(null);
    State.covers = Object.create(null);
    State.focusKey = null;
    State.focusRow = null;
  }

  function rescanAll() {
    /* 手动重扫也算换了一代：否则重扫时旧条目会和新条目混在一起 */
    State.gen++;
    clearScanState();
    scanDom();
    renderList();
    toast('已重新扫描');
  }

  /* ============================================================
   * 10.9 SPA 路由监听：X 点进主页 / 切换页面不刷新（客户端路由），
   * pathname 变化即视为新页面——清空扫描状态重新开始；
   * 进行中的下载任务保留，自动翻页循环停止
   * ============================================================ */
  var LAST_PATH = '';

  function currentPath() {
    try { return location.pathname + location.search; } catch (e) { return ''; }
  }

  function handleRouteChange(newPath) {
    try {
      var hadVideos = Object.keys(State.groups).length > 0;
      /* 换一代：本次路由切换之后采集到的东西才算新页面的内容。
       * 上一代残留（未及清理的旧 <video>、观察者延迟上报的资源、
       * 内联 HTML 里的旧地址）都带着旧标记，渲染时会被挡掉。 */
      State.gen++;
      clearScanState();
      stopPager('页面已切换');
      scanDom();
      renderList();
      if (hadVideos) toast('已切换页面，重新扫描当前页视频');
    } catch (e) { /* ignore */ }
  }

  function initRouteWatch() {
    LAST_PATH = currentPath();
    setInterval(function () {
      var cur = currentPath();
      if (cur === LAST_PATH) return;
      LAST_PATH = cur;
      handleRouteChange(cur);
    }, 500);
  }

  /* ============================================================
   * 12. 启动
   * ============================================================ */

  function boot() {
    State.settings = loadSettings();
    updLoad();

    Net.on(function (item) {
      /* pbs.twimg.com 的视频封面（amplify_video_thumb/<id>）按媒体 ID 归给对应视频 */
      if (item.thumbKey) { applyCover(item.thumbKey, item.url, item.gen); return; }
      /* 带上「发现时的页面世代」：PerformanceObserver 可能延迟上报上一页的资源，
       * 不带世代标记的话，切页清空后旧视频会被重新加回列表 */
      ingest(item.url, item.via, item.gen);
    });
    hookNetwork();

    var init = function () {
      if (document.querySelector('[data-vc-root]')) return;
      if (!document.body) return;
      buildUI();
      FabDrag.init();
      PanelDrag.init();
      initRouteWatch();
      scanDom();
      renderUpdBadge();
      if (State.settings.pinVideos !== false) Pins.start();

      /* 页面内已有的资源（脚本晚启动时） */
      try {
        var entries = performance.getEntriesByType('resource') || [];
        var initGen = State.gen;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].name) Net.add(entries[i].name, 'perf-init', initGen);
        }
      } catch (e) { /* ignore */ }

      /* 每 24 小时静默检查一次更新；手动检查走菜单命令 */
      setTimeout(function () {
        try {
          if (Date.now() - ((Upd.data && Upd.data.lastCheck) || 0) > UPDATE_INTERVAL) checkUpdate(false);
        } catch (e) { /* ignore */ }
      }, 8000);

      if (hasGM.menu) {
        GM_registerMenuCommand('视频嗅探 · 打开面板', function () { togglePanel(true); });
        GM_registerMenuCommand('视频嗅探 · 检查更新', function () { checkUpdate(true); });
        GM_registerMenuCommand('视频嗅探 · 重新扫描', function () { togglePanel(true); rescanAll(); });
        GM_registerMenuCommand('视频嗅探 · 下载方式：' + (State.settings.mode === 'parallel' ? '并行' : '按序'), function () {
          State.settings.mode = State.settings.mode === 'parallel' ? 'serial' : 'parallel';
          Store.set(STORE_KEY.settings, State.settings);
          if (State.ui) updateSettingsUI();
          Queue.pump();
          toast('下载方式：' + (State.settings.mode === 'parallel' ? '并行' : '按序'));
        });
        GM_registerMenuCommand('视频嗅探 · 自动翻页：' + (State.settings.autoPage ? '开' : '关'), function () {
          if (Pager.active || State.settings.autoPage) stopPager('手动关闭');
          else startPager();
        });
        GM_registerMenuCommand('视频嗅探 · 视频旁按钮：' + (State.settings.pinVideos !== false ? '开' : '关'), function () {
          State.settings.pinVideos = State.settings.pinVideos === false;
          Store.set(STORE_KEY.settings, State.settings);
          updateSettingsUI();
          if (State.settings.pinVideos) Pins.start(); else Pins.stop();
          toast('视频旁按钮：' + (State.settings.pinVideos ? '开' : '关'));
        });
        GM_registerMenuCommand('视频嗅探 · 屏蔽的来源：' + ((State.settings.blockHosts || []).length), function () {
          clearBlockList(false);
        });
        GM_registerMenuCommand('视频嗅探 · 面板脱离页面', function () {
          if (Detach.isDetached()) Detach.recall(false);
          else { togglePanel(true); Detach.detach(); }
        });
        GM_registerMenuCommand('视频嗅探 · 当前默认画质：' + prefLabel(State.settings.pref), function () {
          var idx = PREFS.indexOf(State.settings.pref);
          State.settings.pref = PREFS[(idx + 1) % PREFS.length];
          Store.set(STORE_KEY.settings, State.settings);
          if (State.ui) State.ui.prefSel.value = State.settings.pref;
          renderList();
          toast('默认画质：' + prefLabel(State.settings.pref));
        });
      }

      /* x.com / SPA 路由变化后重新采集 */
      var lastHref = location.href;
      setInterval(function () {
        if (location.href !== lastHref) {
          lastHref = location.href;
          State.parsing = Object.create(null);
          scanDom();
          renderList();
        }
      }, 1500);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  /* ============================================================
   * 13. 自动检查更新（GitHub master 为唯一更新源）
   * ============================================================ */

  var UPDATE_URLS = [
    'https://raw.githubusercontent.com/guoymai/myScript/master/%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/video-catcher.user.js',
    'https://cdn.jsdelivr.net/gh/guoymai/myScript@master/%E8%A7%86%E9%A2%91%E4%B8%8B%E8%BD%BD/video-catcher.user.js'
  ];
  var UPDATE_INTERVAL = 24 * 3600 * 1000;   /* 24 小时静默检查一次 */
  var Upd = { data: { lastCheck: 0, latest: '', log: [] } };

  /* 版本比较：'1.10.0' > '1.9.9'；返回 -1/0/1 */
  function cmpVersion(a, b) {
    var pa = String(a || '').replace(/^v/i, '').split('.');
    var pb = String(b || '').replace(/^v/i, '').split('.');
    var n = Math.max(pa.length, pb.length);
    for (var i = 0; i < n; i++) {
      var x = parseInt(pa[i], 10) || 0;
      var y = parseInt(pb[i], 10) || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  /* 从脚本头部元数据块解析 @version */
  function parseVersionHead(text) {
    if (!text) return null;
    var lines = text.split(/\r?\n/).slice(0, 50);
    for (var i = 0; i < lines.length; i++) {
      var m = /@version\s+v?(\d+(?:\.\d+){1,3})\s*$/.exec(lines[i]);
      if (m) return m[1];
    }
    return null;
  }

  function updLoad() {
    var d = Store.get(STORE_KEY.upd, null);
    if (d && typeof d === 'object') {
      Upd.data = d;
      if (!Upd.data.log) Upd.data.log = [];
    }
    /* 本地版本已追上记录的最新版（用户装了新版）：清掉徽标数据 */
    if (Upd.data.latest && cmpVersion(VERSION, Upd.data.latest) >= 0) Upd.data.latest = '';
  }

  function updSave() { Store.set(STORE_KEY.upd, Upd.data); }

  /* 依次尝试各更新源，返回远端 @version；全部失败则 reject */
  function fetchRemoteVersion() {
    var i = 0;
    function tryNext() {
      if (i >= UPDATE_URLS.length) return Promise.reject(new Error('更新源不可达'));
      var url = UPDATE_URLS[i++];
      return httpGet({ url: url, type: 'text', timeout: 15000 }).then(function (text) {
        var v = parseVersionHead(text);
        if (!v) throw new Error('响应里没有版本号');
        return v;
      }).catch(function () { return tryNext(); });
    }
    return tryNext();
  }

  /* 打开 raw .user.js：脚本管理器会拦截并弹出更新安装 */
  function updOpenInstallPage() {
    try {
      if (hasGM.openTab) { GM_openInTab(UPDATE_URLS[0], { active: true }); return; }
    } catch (e) { /* ignore */ }
    try { window.open(UPDATE_URLS[0], '_blank'); } catch (e) { toast('请从脚本主页重新安装新版本'); }
  }

  function renderUpdBadge() {
    if (!State.ui || !State.ui.updBadge) return;
    var latest = Upd.data.latest;
    var b = State.ui.updBadge;
    if (!latest || cmpVersion(latest, VERSION) <= 0) { b.style.display = 'none'; return; }
    b.style.display = '';
    b.textContent = '新 v' + latest;
    b.title = '发现新版本 v' + latest + '（当前 v' + VERSION + '），点击打开安装页';
  }

  /* 记录：lastCheck 最后检查时间、latest 发现的新版本号、log 最近发现列表（去重，最多 8 条） */
  function applyUpdate(remoteV, manual) {
    var d = Upd.data;
    d.lastCheck = Date.now();
    if (remoteV) d.latest = remoteV;
    var newer = remoteV && cmpVersion(remoteV, VERSION) > 0;
    if (newer) {
      var seen = false;
      for (var i = 0; i < d.log.length; i++) { if (d.log[i].v === remoteV) { seen = true; break; } }
      if (!seen) {
        d.log.unshift({ v: remoteV, at: Date.now() });
        if (d.log.length > 8) d.log.length = 8;
        toast('发现新版本 v' + remoteV + (manual ? '，正在打开安装页' : '，面板右上角可安装'), 6000);
      } else if (manual) {
        toast('发现新版本 v' + remoteV + '，正在打开安装页', 5000);
      }
      if (manual) updOpenInstallPage();
    } else if (manual) {
      toast('已是最新版本 v' + VERSION, 4000);
    }
    updSave();
    renderUpdBadge();
  }

  function checkUpdate(manual) {
    fetchRemoteVersion().then(function (v) {
      applyUpdate(v, manual);
    }).catch(function (e) {
      if (manual) toast('检查更新失败：' + ((e && e.message) || '网络不通'), 5000);
    });
  }

  /* ============================================================
   * 14. 导出核心函数（供 Node 单测 / 控制台调试）
   * ============================================================ */

  var CORE = {
    VERSION: VERSION,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_BLOCK_HOSTS: DEFAULT_BLOCK_HOSTS,
    isBlockedHost: isBlockedHost,
    parallelLimitOf: parallelLimitOf,
    Queue: Queue,
    Pager: Pager,
    PanelDrag: PanelDrag,
    Detach: Detach,
    BarIcon: BarIcon,
    findControlRow: findControlRow,
    tweetInfoOf: tweetInfoOf,
    groupCount: groupCount,
    ensureGroup: ensureGroup,
    handleRouteChange: handleRouteChange,
    initRouteWatch: initRouteWatch,
    State: State,
    Net: Net,
    focusRow: focusRow,
    PREFS: PREFS,
    isMediaUrl: isMediaUrl,
    classifyUrl: classifyUrl,
    mediaKeyOf: mediaKeyOf,
    resFromUrl: resFromUrl,
    thumbKeyOf: thumbKeyOf,
    resLabel: resLabel,
    shortSide: shortSide,
    fabCountLabel: fabCountLabel,
    clampFabPos: clampFabPos,
    FabDrag: FabDrag,
    variantLabel: variantLabel,
    parseAttributes: parseAttributes,
    parsePlaylist: parsePlaylist,
    cmpVersion: cmpVersion,
    parseVersionHead: parseVersionHead,
    pickVariant: pickVariant,
    prefLabel: prefLabel,
    buildFileName: buildFileName,
    sanitizeName: sanitizeName,
    resolveUrl: resolveUrl,
    concatChunks: concatChunks,
    fetchSegments: fetchSegments,
    downloadMp4: downloadMp4,
    downloadHlsMedia: downloadHlsMedia,
    httpGet: httpGet
  };

  if (typeof window !== 'undefined') {
    try { window.__VC_CORE__ = CORE; } catch (e) { /* ignore */ }
  }
  if (typeof module === 'object' && module && module.exports) {
    module.exports = CORE;
  }

  if (typeof document === 'undefined') return;   /* Node 环境：只导出核心函数 */

  boot();
})();
