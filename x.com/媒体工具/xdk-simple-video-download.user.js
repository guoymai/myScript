// ==UserScript==
// @name         X 视频下载 · 简易版
// @namespace    xdesk.simple-dl
// @version      1.0.1
// @description  只做三件事：在播放器控制栏加一个下载按钮；点开弹出小卡片选择下载源（分辨率 / 有声）；下载后合并成单个文件直接保存到相册（命名：推文文案@作者.mp4，与完整版一致）
// @author       XDesk
// @match        *://*.x.com/*
// @match        *://x.com/*
// @match        *://*.twitter.com/*
// @match        *://twitter.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// ==/UserScript==

(function () {
  'use strict';
  if (window.__xdkSimpleDl) return;
  window.__xdkSimpleDl = true;
  /* 只服务顶层页面：全屏评论等内嵌 iframe 里不需要下载按钮 */
  if (window.top !== window.self) return;

  /* ============================================================
   * 0. 常量
   * ============================================================ */
  var MEDIA_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|flv|m3u8)(?:$|[?#])/i;
  var SKIP_URL_RE = /(\/thumb\/|\/poster\/|\.vtt(?:$|[?#])|\.srt(?:$|[?#])|\/tile\/|sprite|preview\.mp4|sample\.mp4)/i;
  var TW_HOST_RE = /(^|\.)(x|twitter)\.com$/i;
  var TW_MEDIA_HOST_RE = /(^|\.)video\.twimg\.com$/i;
  var TW_PATH_ID_RE = /\/(amplify_video|ext_tw_video)\/(\d+)/i;
  var TW_RES_IN_PATH_RE = /\/(\d{2,5})x(\d{2,5})\//;
  /* x.com 视频封面：pbs.twimg.com/(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)/<媒体ID>/ */
  var TW_THUMB_PATH_RE = /\/(amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/(\d+)\//i;
  var TW_AUDIO_PATH_RE = /\/audio(?:\/|[^/]*\.m3u8)/i;
  var GRAPHQL_URL_RE = /\/i\/api\/graphql\/|(?:api\.)?(?:x|twitter)\.com\/(?:1\.1\/)?graphql\//i;
  /* X 静态资源域（动态 emoji / 界面动效），不是推文正片 */
  var BLOCK_HOSTS = ['abs.twimg.com', 'abs-0.twimg.com', 'ton.twimg.com'];

  var hasGM = {
    xhr: typeof GM_xmlhttpRequest === 'function',
    open: typeof unsafeWindow !== 'undefined'
  };

  /* ============================================================
   * 1. 工具函数
   * ============================================================ */
  function noop() {}
  function resolveUrl(href, base) {
    if (!href) return '';
    try { return new URL(href, base || (typeof location !== 'undefined' ? location.href : undefined)).href; }
    catch (e) { return href; }
  }
  function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; } }
  function shortSide(v) {
    var w = (v && (v.width || v.w)) || 0, h = (v && (v.height || v.h)) || 0;
    return Math.min(w || h || 0, h || w || 0) || 0;
  }
  function fmtBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function isBlockedHost(host) {
    if (!host) return false;
    for (var i = 0; i < BLOCK_HOSTS.length; i++) {
      var b = BLOCK_HOSTS[i];
      if (host === b || host.slice(-(b.length + 1)) === '.' + b) return true;
    }
    return false;
  }
  function isMediaUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (/^(blob|data|mediastream):/i.test(url)) return false;
    if (!/^https?:/i.test(url)) return false;
    if (SKIP_URL_RE.test(url)) return false;
    return MEDIA_EXT_RE.test(url);
  }
  function classifyUrl(url) {
    if (/\.m3u8(?:$|[?#])/i.test(url)) return 'hls';
    if (/\.(mp4|m4v|mov|webm|mkv|flv)(?:$|[?#])/i.test(url)) return 'mp4';
    return 'other';
  }
  function mediaKeyOf(url) {
    var m = TW_PATH_ID_RE.exec(url || '');
    if (m && TW_MEDIA_HOST_RE.test(hostOf(url))) return 'tw:' + m[2];
    var host = hostOf(url);
    var path = '';
    try { path = new URL(url).pathname; } catch (e) { path = url; }
    path = path.replace(/\/vid\/[^/]+\/\d+x\d+\//i, '/vid/').replace(/\/[^/]*\.(mp4|m3u8)$/i, '');
    return host + '|' + path;
  }
  function resFromUrl(url) {
    var m = TW_RES_IN_PATH_RE.exec(url || '');
    if (!m) return null;
    var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
    if (!a || !b) return null;
    return { width: a, height: b };
  }
  function thumbKeyOf(url) {
    if (!url || url.indexOf('twimg.com') < 0) return '';
    var m = TW_THUMB_PATH_RE.exec(url);
    return m ? 'tw:' + m[2] : '';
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

  /* 文件名：与完整版（视频嗅探）一致 —— 推文文案前 30 字 + @作者，无文案时 @作者 */
  function sanitizeName(name) {
    var s = String(name || 'video');
    s = s.replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/\s+/g, '_');
    s = s.replace(/^[_.\-]+|[_.\-]+$/g, '');
    if (s.length > 120) s = s.slice(0, 120);
    return s || 'video';
  }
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
      var text = '';
      if (info.title) {
        text = String(info.title).replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
        if (text.length > 30) text = text.slice(0, 30).trim();
      }
      var name = text ? text + '@' + author : '@' + author;
      if (info.seq) name += '_' + String(info.seq);
      name = sanitizeNameLoose(name);
      return /\.[a-z0-9]+$/i.test(name) ? name : (name + '.' + ext);
    }
    var site = info.site || (hostOf(info.url) || 'video');
    site = site.replace(/^www\./i, '');
    var head = site.split('.')[0] || site;
    var resPart = '';
    if (info.width || info.height) resPart = Math.min(info.width || info.height, info.height || info.width) + 'p';
    var idPart = info.mediaId || '';
    var bits = [sanitizeName(head)];
    if (idPart) bits.push(idPart);
    if (resPart) bits.push(resPart);
    if (info.seq) bits.push(String(info.seq));
    var name2 = sanitizeName(bits.join('_'));
    return /\.[a-z0-9]+$/i.test(name2) ? name2 : (name2 + '.' + ext);
  }

  /* ============================================================
   * 2. m3u8 解析（主列表档位 / 媒体列表分片）
   * ============================================================ */
  function parseAttributes(line) {
    var out = {};
    var idx = line.indexOf(':');
    var body = idx >= 0 ? line.slice(idx + 1) : '';
    var re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi, m;
    while ((m = re.exec(body))) {
      var key = m[1].toUpperCase(), val = m[2] || '';
      if (val.charAt(0) === '"') val = val.slice(1, -1);
      out[key] = val;
    }
    return out;
  }
  function hasPrefix(line, prefix) { return line.slice(0, prefix.length) === prefix; }
  function parsePlaylist(text, baseUrl) {
    var res = { isMaster: false, isMedia: false, encrypted: false, variants: [], audioGroups: [], segments: [], initUrl: null };
    if (!text || typeof text !== 'string') return res;
    var lines = text.split(/\r?\n/);
    var pendingInf = null, pendingDur = 0, i, line, raw, attrs;
    for (i = 0; i < lines.length; i++) {
      raw = lines[i]; line = raw.trim();
      if (!line) continue;
      if (hasPrefix(line, '#EXT-X-STREAM-INF:')) { res.isMaster = true; pendingInf = parseAttributes(line); continue; }
      if (hasPrefix(line, '#EXT-X-MEDIA:')) {
        attrs = parseAttributes(line);
        if ((attrs.TYPE || '').toUpperCase() === 'AUDIO') {
          res.audioGroups.push({
            groupId: attrs['GROUP-ID'] || '',
            url: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : '',
            name: attrs.NAME || '', lang: attrs.LANGUAGE || '',
            def: (attrs.DEFAULT || '').toUpperCase() === 'YES'
          });
        }
        continue;
      }
      if (hasPrefix(line, '#EXT-X-MAP:')) { attrs = parseAttributes(line); if (attrs.URI) res.initUrl = resolveUrl(attrs.URI, baseUrl); continue; }
      if (hasPrefix(line, '#EXT-X-KEY:')) { attrs = parseAttributes(line); if ((attrs.METHOD || '').toUpperCase() !== 'NONE') res.encrypted = true; continue; }
      if (hasPrefix(line, '#EXTINF:')) { pendingDur = parseFloat(line.slice(8)) || 0; continue; }
      if (line.charAt(0) === '#') continue;
      var abs = resolveUrl(line, baseUrl);
      if (pendingInf) {
        var w = 0, h = 0;
        if (pendingInf.RESOLUTION) { var mm = /^(\d+)x(\d+)$/.exec(pendingInf.RESOLUTION); if (mm) { w = parseInt(mm[1], 10); h = parseInt(mm[2], 10); } }
        var codecs = pendingInf.CODECS || '';
        var hasVideo = !!w || /avc1|avc3|hvc1|hev1|vp0?8|vp0?9|av01|mp4v|dvh/i.test(codecs);
        res.variants.push({
          url: abs, bandwidth: parseInt(pendingInf.BANDWIDTH, 10) || 0,
          width: w, height: h, codecs: codecs, hasVideo: hasVideo,
          audioGroup: pendingInf.AUDIO || ''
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
    var videoList = list.filter(function (v) { return v.hasVideo !== false; });
    if (videoList.length) list = videoList;
    if (pref === 'min') return list[0];
    return list[list.length - 1];
  }

  /* ============================================================
   * 3. 网络请求（GM_xmlhttpRequest 优先，fetch 兜底）
   * ============================================================ */
  function fetchGet(opts) {
    return fetch(opts.url, { credentials: 'include', referrerPolicy: 'no-referrer-when-downgrade' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return opts.type === 'text' ? r.text() : r.arrayBuffer();
    });
  }
  function httpGet(opts) {
    var url = opts.url, wantText = opts.type === 'text', timeout = opts.timeout || 60000;
    if (hasGM.xhr) {
      return new Promise(function (resolve, reject) {
        var done = false;
        GM_xmlhttpRequest({
          method: 'GET', url: url, responseType: wantText ? 'text' : 'arraybuffer', timeout: timeout,
          headers: opts.headers || {},
          onprogress: function (e) { if (opts.onprogress && e) opts.onprogress(e.loaded || 0, e.total || 0); },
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

  /* ============================================================
   * 4. 采集：网络资源 + 推文接口（video_info.variants 有声直链）+ DOM
   * ============================================================ */
  var State = {
    groups: Object.create(null),
    order: [],
    covers: Object.create(null),
    parsing: Object.create(null),
    seq: 0,
    busy: false
  };

  function ensureGroup(key, seedUrl) {
    var g = State.groups[key];
    if (!g) {
      g = State.groups[key] = {
        key: key, site: 'x', mediaId: '', host: hostOf(seedUrl || ''), title: '',
        cover: State.covers[key] || '', author: '', snippet: '', handle: '', tweetId: '',
        variants: [], variantUrls: Object.create(null), parsedMaster: false,
        audioGroups: [], audioUrl: '', hasMuxed: false
      };
      var m = TW_PATH_ID_RE.exec(seedUrl || '');
      if (m) g.mediaId = m[2];
      State.order.push(key);
    }
    return g;
  }
  function addVariant(group, v) {
    if (!v || !v.url) return;
    var clean = v.url.split('#')[0];
    if (group.variantUrls[clean]) {
      var old = group.variantUrls[clean];
      if (!old.width && v.width) { old.width = v.width; old.height = v.height; }
      if (!old.bandwidth && v.bandwidth) old.bandwidth = v.bandwidth;
      if (old.hasVideo === undefined && v.hasVideo !== undefined) old.hasVideo = v.hasVideo;
      if (!old.audio && v.audio) old.audio = true;
      return;
    }
    var item = {
      url: clean, kind: v.kind || classifyUrl(clean),
      width: v.width || 0, height: v.height || 0, bandwidth: v.bandwidth || 0,
      hasVideo: v.hasVideo, audio: !!v.audio, audioGroup: v.audioGroup || '', from: v.from || 'net'
    };
    if (item.audio) group.hasMuxed = true;
    if (!item.width) { var r = resFromUrl(clean); if (r) { item.width = r.width; item.height = r.height; } }
    group.variantUrls[clean] = item;
    group.variants.push(item);
  }

  function ingest(url, via) {
    if (!isMediaUrl(url)) return;
    var clean = url.split('#')[0];
    if (isBlockedHost(hostOf(clean))) return;
    /* HLS fMP4 的初始化分段（…/vid|aud/<编码>/0/0/…，不足 1KB）：不是完整视频 */
    if (/\/(?:vid|aud)\/[^/]+\/0\/0\//.test(clean)) return;
    var key = mediaKeyOf(clean);
    var group = ensureGroup(key, clean);
    var kind = classifyUrl(clean);
    if (kind === 'hls') {
      if (TW_MEDIA_HOST_RE.test(hostOf(clean)) && TW_AUDIO_PATH_RE.test(clean)) {
        if (!group.audioUrl) group.audioUrl = clean;
        return;
      }
      addVariant(group, { url: clean, kind: 'hls' });
      parseMaster(group, clean);
    } else {
      addVariant(group, { url: clean, kind: kind === 'mp4' ? 'mp4' : 'other' });
    }
    scheduleUI();
  }

  function parseMaster(group, masterUrl) {
    if (State.parsing[masterUrl]) return;
    State.parsing[masterUrl] = true;
    httpGet({ url: masterUrl, type: 'text', timeout: 30000 }).then(function (text) {
      var res = parsePlaylist(text, masterUrl);
      if (res.isMaster && res.variants.length) {
        group.parsedMaster = true;
        var mv = group.variantUrls[masterUrl];
        if (mv) {
          var idx = group.variants.indexOf(mv);
          if (idx >= 0) group.variants.splice(idx, 1);
          delete group.variantUrls[masterUrl];
        }
        for (var i = 0; i < res.variants.length; i++) {
          var v = res.variants[i];
          addVariant(group, {
            url: v.url, kind: classifyUrl(v.url), width: v.width, height: v.height,
            bandwidth: v.bandwidth, hasVideo: v.hasVideo, audioGroup: v.audioGroup, from: 'hls'
          });
        }
        if (res.audioGroups.length) group.audioGroups = res.audioGroups;
      } else if (res.isMedia) {
        var mv2 = group.variantUrls[masterUrl];
        if (mv2) { mv2.kind = 'hls-media'; mv2.encrypted = res.encrypted; }
      }
      scheduleUI();
    }).catch(function () { scheduleUI(); });
  }

  function looksTwGraphql(url) {
    try { if (!TW_HOST_RE.test(hostOf(location.href))) return false; } catch (e) { return false; }
    return GRAPHQL_URL_RE.test(url || '');
  }
  function ingestGraphqlText(text) {
    if (!text || typeof text !== 'string' || text.length > 8000000) return;
    if (text.indexOf('video_info') < 0) return;
    var data;
    try { data = JSON.parse(text); } catch (e) { return; }
    walkVideoInfo(data, 0);
  }
  function walkVideoInfo(node, depth) {
    if (!node || typeof node !== 'object' || depth > 26) return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) walkVideoInfo(node[i], depth + 1);
      return;
    }
    var vi = node.video_info || node.videoInfo;
    if (vi && Array.isArray(vi.variants) && vi.variants.length) {
      for (var k = 0; k < vi.variants.length; k++) {
        var va = vi.variants[k];
        if (!va || va.content_type !== 'video/mp4' || !va.url) continue;
        var idm = TW_PATH_ID_RE.exec(va.url);
        var key = (idm && TW_MEDIA_HOST_RE.test(hostOf(va.url))) ? 'tw:' + idm[2] : mediaKeyOf(va.url);
        var group = ensureGroup(key, va.url);
        var r = resFromUrl(va.url);
        addVariant(group, {
          url: va.url, kind: 'mp4', width: r ? r.width : 0, height: r ? r.height : 0,
          bandwidth: parseInt(va.bitrate, 10) || 0, audio: true, from: 'api'
        });
        if (idm && !group.mediaId) group.mediaId = idm[2];
      }
      return;
    }
    for (var k2 in node) {
      if (Object.prototype.hasOwnProperty.call(node, k2)) walkVideoInfo(node[k2], depth + 1);
    }
  }

  function onResource(url) {
    if (!url) return;
    var clean = String(url).split('#')[0];
    var tk = thumbKeyOf(clean);
    if (tk) {
      State.covers[tk] = clean;
      var g = State.groups[tk];
      if (g && !g.cover) g.cover = clean;
      return;
    }
    if (isMediaUrl(clean) && !isBlockedHost(hostOf(clean))) ingest(clean, 'perf');
  }

  function pageWindow() {
    try { if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow; } catch (e) {}
    return typeof window !== 'undefined' ? window : null;
  }
  function hookNetwork() {
    var W = pageWindow();
    if (!W) return;
    /* PerformanceObserver：所有已加载资源 */
    try {
      if (typeof PerformanceObserver === 'function') {
        var po = new PerformanceObserver(function (list) {
          var ents = list.getEntries() || [];
          for (var i = 0; i < ents.length; i++) if (ents[i] && ents[i].name) onResource(ents[i].name);
        });
        po.observe({ entryTypes: ['resource'] });
      }
    } catch (e) {}
    /* fetch：媒体请求 + x.com GraphQL 响应正文（video_info.variants） */
    try {
      var origFetch = W.fetch;
      if (typeof origFetch === 'function' && !origFetch.__xdlHooked) {
        var wrapped = function (input) {
          var abs = '';
          try {
            var u = (typeof input === 'string') ? input : (input && input.url);
            if (u) { abs = resolveUrl(u); onResource(abs); }
          } catch (e) {}
          var p = origFetch.apply(this, arguments);
          try {
            if (abs && looksTwGraphql(abs)) {
              p.then(function (r) {
                try { if (r && typeof r.clone === 'function') r.clone().text().then(ingestGraphqlText, noop).catch(noop); } catch (e) {}
              }).catch(noop);
            }
          } catch (e) {}
          return p;
        };
        wrapped.__xdlHooked = true;
        W.fetch = wrapped;
      }
    } catch (e) {}
    /* XMLHttpRequest */
    try {
      var X = W.XMLHttpRequest;
      if (X && X.prototype && !X.prototype.open.__xdlHooked) {
        var origOpen = X.prototype.open;
        var newOpen = function (method, url) {
          try { if (url) onResource(resolveUrl(url)); } catch (e) {}
          return origOpen.apply(this, arguments);
        };
        newOpen.__xdlHooked = true;
        X.prototype.open = newOpen;
      }
      if (X && X.prototype && X.prototype.send && !X.prototype.send.__xdlHooked) {
        var origSend = X.prototype.send;
        var newSend = function () {
          var x = this;
          try {
            x.addEventListener('load', function () {
              try {
                var u2 = x.responseURL || '';
                if (u2 && looksTwGraphql(u2) && (!x.responseType || x.responseType === 'text' || x.responseType === 'json')) {
                  var txt = x.responseType === 'json' ? (x.response ? JSON.stringify(x.response) : '') : x.responseText;
                  ingestGraphqlText(txt);
                }
              } catch (e) {}
            });
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
        newSend.__xdlHooked = true;
        X.prototype.send = newSend;
      }
    } catch (e) {}
  }

  /* ---------- 推文信息（作者 / 文案 / 封面） ---------- */
  function tweetInfoOf(v) {
    var info = { handle: '', tweetId: '' };
    if (!v || typeof document === 'undefined') return info;
    var scope = null;
    try { scope = v.closest ? (v.closest('div[role="article"]') || v.closest('[role="article"]') || v.closest('article')) : null; } catch (e) { scope = null; }
    var re = /^\/?([A-Za-z0-9_]{1,20})\/status\/(\d+)/;
    if (scope) {
      try {
        var as = scope.querySelectorAll('a[href*="/status/"]');
        var first = null, m = null;
        for (var i = 0; i < as.length; i++) {
          var hm = re.exec(as[i].getAttribute('href') || '');
          if (!hm) continue;
          if (!first) first = hm;
          if (as[i].querySelector('time')) { m = hm; break; }
        }
        m = m || first;
        if (m) { info.handle = m[1]; info.tweetId = m[2]; }
      } catch (e) {}
    }
    try {
      if (!info.handle && TW_HOST_RE.test(hostOf(location.href))) {
        var m0 = re.exec(location.pathname || '');
        if (m0) { info.handle = m0[1]; info.tweetId = m0[2]; }
      }
    } catch (e) {}
    return info;
  }
  function collectMeta(v) {
    var meta = { author: '', handle: '', snippet: '', cover: '' };
    if (!v || typeof document === 'undefined') return meta;
    var scope = null;
    try { scope = v.closest ? (v.closest('div[role="article"]') || v.closest('[role="article"]') || v.closest('article')) : null; } catch (e) { scope = null; }
    if (!scope) scope = v.parentElement || null;
    if (scope && scope.querySelector) {
      var tw = tweetInfoOf(v);
      meta.handle = tw.handle || '';
      if (meta.handle) {
        var profs = scope.querySelectorAll('a[href="/' + meta.handle + '"]');
        for (var k = 0; k < profs.length; k++) {
          var tt = (profs[k].textContent || '').trim();
          if (tt && tt.charAt(0) !== '@') { meta.author = tt; break; }
        }
      }
      if (!meta.author && meta.handle) meta.author = meta.handle;
      var textEl = scope.querySelector('[data-testid="tweetText"]') || scope.querySelector('div[lang]') || scope.querySelector('[lang]');
      if (textEl && textEl.textContent) meta.snippet = textEl.textContent.replace(/\s+/g, ' ').trim().slice(0, 70);
      var img = scope.querySelector('img[src*="amplify_video_thumb"], img[src*="ext_tw_video_thumb"], img[src*="tweet_video_thumb"]');
      if (img) meta.cover = img.currentSrc || img.src || '';
    }
    if (!meta.cover && v.poster) meta.cover = v.poster;
    return meta;
  }
  function scanDom() {
    if (typeof document === 'undefined' || !document.body) return;
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      var src = v.currentSrc || v.getAttribute('src') || '';
      if (src && !/^blob:/i.test(src)) ingest(src, 'dom');
      var meta = collectMeta(v);
      var key = '';
      if (src && !/^blob:/i.test(src)) key = mediaKeyOf(src);
      if (!key && meta.cover) key = thumbKeyOf(meta.cover);
      if (!key && v.poster) key = thumbKeyOf(v.poster);
      var g = key ? State.groups[key] : null;
      if (g) {
        if (meta.handle && !g.handle) g.handle = meta.handle;
        if (meta.author && !g.author) g.author = meta.author;
        if (meta.snippet && !g.snippet) g.snippet = meta.snippet;
        if (meta.cover && !g.cover) { g.cover = meta.cover; State.covers[key] = meta.cover; }
      }
    }
  }
  function groupFor(video) {
    if (!video) return null;
    var src = video.currentSrc || video.getAttribute('src') || '';
    var meta = collectMeta(video);
    var key = '';
    if (src && !/^blob:/i.test(src)) key = mediaKeyOf(src);
    if (!key && meta.cover) key = thumbKeyOf(meta.cover);
    if (!key && video.poster) key = thumbKeyOf(video.poster);
    var g = key ? State.groups[key] : null;
    if (g) {
      if (meta.handle && !g.handle) g.handle = meta.handle;
      if (meta.author && !g.author) g.author = meta.author;
      if (meta.snippet && !g.snippet) g.snippet = meta.snippet;
      if (meta.cover && !g.cover) { g.cover = meta.cover; State.covers[g.key] = meta.cover; }
    }
    if (!g || !g.variants.length) return null;
    return g;
  }
  function guessAuthor() {
    try {
      if (TW_HOST_RE.test(hostOf(location.href))) {
        var el = document.querySelector('[data-testid="User-Name"] a[role="link"] span');
        if (el && el.textContent) return el.textContent.trim().replace(/^@/, '');
      }
    } catch (e) {}
    return '';
  }

  /* ============================================================
   * 5. 下载：mp4 直链 / HLS 分片合并 → blob → 相册
   * ============================================================ */
  function pickConcurrency(n) { n = parseInt(n, 10) || 3; return Math.max(1, Math.min(6, n)); }
  function fetchSegments(segs, onProgress) {
    var limit = pickConcurrency(3);
    var results = new Array(segs.length), next = 0, done = 0;
    function worker() {
      if (next >= segs.length) return Promise.resolve();
      var i = next++;
      return httpGet({ url: segs[i].url, type: 'binary', timeout: 120000 }).then(function (buf) {
        results[i] = new Uint8Array(buf);
        done++;
        if (onProgress) onProgress(done, segs.length);
        return worker();
      });
    }
    var workers = [];
    for (var k = 0; k < Math.min(limit, segs.length); k++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }
  function concatChunks(chunks) {
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].byteLength;
    var out = new Uint8Array(total), off = 0;
    for (i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].byteLength; }
    return out;
  }
  function downloadMp4(url, onProgress) {
    return httpGet({ url: url, type: 'binary', timeout: 600000, onprogress: onProgress }).then(function (buf) {
      return { data: new Uint8Array(buf), ext: 'mp4', mime: 'video/mp4', bytes: buf.byteLength };
    });
  }
  function downloadHlsMedia(mediaUrl, onProgress) {
    return httpGet({ url: mediaUrl, type: 'text', timeout: 30000 }).then(function (text) {
      var pl = parsePlaylist(text, mediaUrl);
      if (!pl.isMedia) throw new Error('不是媒体播放列表');
      if (pl.encrypted) throw new Error('该 HLS 使用 AES-128 加密，暂不支持解密');
      if (!pl.segments.length) throw new Error('播放列表没有分片');
      var ext = /\.ts(?:$|[?#])/i.test(pl.segments[0].url) ? 'ts' : 'mp4';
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
        return { data: data, ext: ext, mime: ext === 'ts' ? 'video/mp2t' : 'video/mp4', bytes: data.byteLength };
      });
    });
  }
  function runDownload(group, variant, onProgress) {
    if (!variant) return Promise.reject(new Error('没有可下载的档位'));
    if (variant.kind === 'mp4' || variant.kind === 'other') return downloadMp4(variant.url, onProgress);
    if (variant.kind === 'hls-media') return downloadHlsMedia(variant.url, onProgress);
    if (variant.kind === 'hls') {
      /* 还没解析过的 m3u8：先看它是不是主列表 */
      return httpGet({ url: variant.url, type: 'text', timeout: 30000 }).then(function (text) {
        var pl = parsePlaylist(text, variant.url);
        if (pl.isMaster) {
          var best = pickVariant(pl.variants, 'max');
          if (!best) throw new Error('主列表里没有可用档位');
          if (/\.m3u8(?:$|[?#])/i.test(best.url)) return downloadHlsMedia(best.url, onProgress);
          return downloadMp4(best.url, onProgress);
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
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(function () {
      try { a.remove(); } catch (e) {}
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 30000);
    }, 1000);
    return blob.size;
  }

  function startDownload(group, variant) {
    if (State.busy) { toast('正在下载中，请稍候…', 1500); return; }
    State.busy = true;
    closeCard();
    toast('开始下载：' + variantLabel(variant), 0);
    runDownload(group, variant, function (loaded, total) {
      if (total > 0) toast('下载中 ' + Math.min(99, Math.round(loaded / total * 100)) + '%', 0);
      else toast('下载中…', 0);
    }).then(function (out) {
      State.busy = false;
      State.seq += 1;
      var name = buildFileName({
        site: group.site || 'x',
        url: variant.url,
        mediaId: group.mediaId,
        title: group.snippet,
        width: variant.width || out.width,
        height: variant.height || out.height,
        ext: out.ext,
        seq: State.seq > 1 ? State.seq : 0,
        author: group.handle || group.author || guessAuthor()
      });
      var size = saveBlob(out.data, name, out.mime);
      toast('已保存到相册：' + name + '（' + fmtBytes(size) + '）', 4200);
    }).catch(function (e) {
      State.busy = false;
      toast('下载失败：' + (e && e.message ? e.message : '未知错误'), 4500);
    });
  }

  /* ============================================================
   * 6. 界面：控制栏下载按钮 + 下载源小卡片 + 轻提示
   * ============================================================ */
  function hostEl() { try { return document.fullscreenElement || document.body || document.documentElement; } catch (e) { return document.documentElement; } }
  function addStyle(css) {
    try {
      if (document.getElementById('__xddl_style')) return;
      var s = document.createElement('style');
      s.id = '__xddl_style';
      s.textContent = css;
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {}
  }
  addStyle([
    '@keyframes xddlIn{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}',
    '[data-xddl-card]{position:fixed;z-index:2147483644;width:264px;max-width:calc(100vw - 20px);max-height:62vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;background:#fff;color:#0f1419;border-radius:16px;box-shadow:0 14px 44px rgba(0,0,0,.38),0 2px 8px rgba(0,0,0,.14);font:400 13px/1.35 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;padding:6px;animation:xddlIn .14s ease-out;box-sizing:border-box}',
    '[data-xddl-card] *{box-sizing:border-box}',
    '[data-xddl-card] .hd{padding:8px 10px 7px;font-size:12px;font-weight:600;color:#536471;letter-spacing:.02em;display:flex;justify-content:space-between;gap:8px}',
    '[data-xddl-card] .hd .cn{color:#8b98a5;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '[data-xddl-card] .it{display:flex;align-items:center;gap:7px;width:100%;border:0;background:transparent;padding:10px 10px;border-radius:11px;font:inherit;color:#0f1419;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}',
    '[data-xddl-card] .it:active{background:#eaf3fd}',
    '[data-xddl-card] .res{font-weight:700;font-size:14px;flex:none}',
    '[data-xddl-card] .dim{color:#536471;font-size:12px;flex:none}',
    '[data-xddl-card] .kb{color:#8b98a5;font-size:11.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '[data-xddl-card] .tag{flex:none;font-size:11px;font-weight:700;padding:2px 7px;border-radius:999px}',
    '[data-xddl-card] .tag.a{background:#e6f7ec;color:#0a7a3d}',
    '[data-xddl-card] .tag.m{background:#f1f3f5;color:#6b7a8a}',
    '[data-xddl-card] .empty{padding:14px 12px;color:#536471;font-size:13px}',
    '[data-xddl-toast]{position:fixed;left:50%;bottom:112px;transform:translateX(-50%) translateY(6px);z-index:2147483647;background:rgba(15,20,25,.9);color:#fff;font:600 13px/1.35 -apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC",sans-serif;padding:9px 16px;border-radius:999px;max-width:88vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0;transition:opacity .16s ease,transform .16s ease;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.3)}',
    '[data-xddl-toast].on{opacity:1;transform:translateX(-50%) translateY(0)}'
  ].join('\n'));

  var toastEl = null, toastTimer = 0;
  function toast(text, ms) {
    try {
      var host = hostEl();
      if (!toastEl) {
        toastEl = document.createElement('div');
        toastEl.setAttribute('data-xddl-toast', '');
      }
      if (toastEl.parentNode !== host) host.appendChild(toastEl);
      toastEl.textContent = text;
      toastEl.classList.add('on');
      clearTimeout(toastTimer);
      if (ms) toastTimer = setTimeout(function () { try { toastEl.classList.remove('on'); } catch (e) {} }, ms);
    } catch (e) {}
  }

  var BAR_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7 9.5 5 5 5-5"/><path d="M5 20h14"/></svg>';
  var VIDEO_HOST_SELECTOR = '[data-testid="videoPlayer"], [data-testid="videoComponent"]';
  var FULLSCREEN_RE = /full\s?-?screen|全屏|全螢幕|expand/i;
  var SETTINGS_RE = /settings|设置|設定/i;

  function findControlRow(video) {
    var host = null;
    try { host = video.closest(VIDEO_HOST_SELECTOR); } catch (e) { host = null; }
    if (!host) {
      var pp = video.parentElement, d = 0;
      while (pp && d < 4) {
        try { if (pp.querySelector('button[aria-label]')) { host = pp; break; } } catch (e) {}
        pp = pp.parentElement; d++;
      }
    }
    if (!host) return null;
    var all;
    try { all = Array.prototype.slice.call(host.querySelectorAll('button, [role="button"]')); } catch (e) { return null; }
    var buttons = all.filter(function (b) {
      if (b.hasAttribute('data-xddl-btn') || b.hasAttribute('data-vc-cbar')) return false;
      return !!b.querySelector('svg') || !!b.getAttribute('aria-label');
    });
    if (!buttons.length) return null;
    var labelOf = function (b) { return ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).toLowerCase(); };
    var anchor = null, i;
    for (i = 0; i < buttons.length; i++) if (FULLSCREEN_RE.test(labelOf(buttons[i]))) { anchor = buttons[i]; break; }
    if (!anchor) for (i = 0; i < buttons.length; i++) if (SETTINGS_RE.test(labelOf(buttons[i]))) { anchor = buttons[i]; break; }
    if (!anchor) return null;
    var row = anchor.parentElement, best = null, fallback2 = null;
    for (var depth = 0; row && depth < 8 && row !== host.parentElement; depth++, row = row.parentElement) {
      try {
        var n = row.querySelectorAll('button, [role="button"]').length;
        if (n >= 3) { best = row; break; }
        if (n >= 2 && !fallback2) fallback2 = row;
      } catch (e) {}
    }
    if (!best) best = fallback2;
    if (!best || !host.contains(best) || !best.contains(anchor)) return null;
    var anchorChild = anchor;
    while (anchorChild && anchorChild.parentElement !== best) anchorChild = anchorChild.parentElement;
    return { row: best, anchorChild: anchorChild };
  }

  function createButton(video) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-xddl-btn', '');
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
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      var g = groupFor(video);
      if (!g) { toast('未发现可下载源', 1600); return; }
      openCard(g, btn);
    }, true);
    return btn;
  }

  /* 把按钮插到每个视频的控制栏里（控制栏是挂载/卸载的，周期扫描补回） */
  function syncButtons() {
    if (typeof document === 'undefined' || !document.body) return;
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      var g = groupFor(v);
      if (!g) continue;
      // already present in the video's own host?
      var host = null;
      try { host = v.closest(VIDEO_HOST_SELECTOR); } catch (e) { host = null; }
      var scope = host || v.parentElement;
      if (!scope || scope.querySelector('[data-xddl-btn]')) continue;
      var info = findControlRow(v);
      if (!info || !info.row) continue;
      if (info.row.querySelector('[data-xddl-btn]')) continue;
      var icon = createButton(v);
      try {
        if (info.anchorChild) info.row.insertBefore(icon, info.anchorChild);
        else info.row.appendChild(icon);
      } catch (e) {}
    }
  }

  /* ---------- 下载源小卡片 ---------- */
  var cardEl = null, cardOutside = null, cardGroup = null;
  function closeCard() {
    if (cardEl && cardEl.parentNode) { try { cardEl.parentNode.removeChild(cardEl); } catch (e) {} }
    cardEl = null; cardGroup = null;
    if (cardOutside) { try { document.removeEventListener('click', cardOutside, true); } catch (e) {} cardOutside = null; }
    try { document.removeEventListener('fullscreenchange', closeCard); } catch (e) {}
  }
  function cardVariants(group) {
    var allV = group.variants.filter(function (v) { return v.hasVideo !== false; });
    if (!allV.length) allV = group.variants.slice();
    return allV.slice().sort(function (a, b) {
      var d = (shortSide(b) || 0) - (shortSide(a) || 0); if (d) return d;
      d = (b.audio ? 1 : 0) - (a.audio ? 1 : 0); if (d) return d;
      return (b.bandwidth || 0) - (a.bandwidth || 0);
    });
  }
  function openCard(group, btn) {
    closeCard();
    var host = hostEl();
    var card = document.createElement('div');
    card.setAttribute('data-xddl-card', '');
    var hd = document.createElement('div');
    hd.className = 'hd';
    var list = cardVariants(group);
    var titleTxt = document.createElement('span');
    titleTxt.textContent = '选择下载源';
    var cnt = document.createElement('span');
    cnt.className = 'cn';
    cnt.textContent = (group.handle ? '@' + group.handle + ' · ' : '') + list.length + ' 个源';
    hd.appendChild(titleTxt); hd.appendChild(cnt);
    card.appendChild(hd);
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '未发现可下载源';
      card.appendChild(empty);
    }
    list.forEach(function (v) {
      var it = document.createElement('button');
      it.type = 'button';
      it.className = 'it';
      var res = document.createElement('span');
      res.className = 'res';
      res.textContent = resLabel(v.width, v.height);
      it.appendChild(res);
      if (v.width && v.height) {
        var dim = document.createElement('span');
        dim.className = 'dim';
        dim.textContent = v.width + '×' + v.height;
        it.appendChild(dim);
      }
      var kb = document.createElement('span');
      kb.className = 'kb';
      kb.textContent = v.bandwidth ? (Math.round(v.bandwidth / 1000) + ' kbps') : '';
      it.appendChild(kb);
      var tag = document.createElement('span');
      tag.className = 'tag ' + (v.audio ? 'a' : 'm');
      tag.textContent = v.audio ? '有声' : '无声';
      it.appendChild(tag);
      ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick'].forEach(function (type) {
        it.addEventListener(type, function (e) { e.stopPropagation(); }, true);
      });
      it.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        startDownload(group, v);
      }, true);
      card.appendChild(it);
    });
    host.appendChild(card);
    cardEl = card; cardGroup = group;
    /* 位置：按钮上方（放不下就放下方），限制在视口内 */
    try {
      var br = btn.getBoundingClientRect();
      var vw = document.documentElement.clientWidth || 407;
      var vh = document.documentElement.clientHeight || 904;
      var cw = card.offsetWidth || 264, ch = card.offsetHeight || 200;
      var left = Math.max(8, Math.min(br.right - cw, vw - cw - 8));
      var top = br.top - ch - 8;
      if (top < 8) top = Math.min(vh - ch - 8, br.bottom + 8);
      card.style.left = Math.round(left) + 'px';
      card.style.top = Math.round(top) + 'px';
    } catch (e) {}
    /* 点卡片外面关闭（下一拍再挂，避免本次点击立即关掉） */
    cardOutside = function (e) {
      if (cardEl && e.target && cardEl.contains(e.target)) return;
      if (e.target && e.target.closest && e.target.closest('[data-xddl-btn]')) return;
      closeCard();
    };
    setTimeout(function () {
      if (!cardEl) return;
      document.addEventListener('click', cardOutside, true);
      document.addEventListener('fullscreenchange', closeCard);
    }, 30);
  }

  /* ---------- 定时采集 / 补按钮 ---------- */
  var uiTimer = 0;
  function scheduleUI() {
    if (uiTimer) return;
    uiTimer = setTimeout(function () { uiTimer = 0; try { scanDom(); syncButtons(); } catch (e) {} }, 160);
  }
  function boot() {
    if (typeof document === 'undefined' || !document.body) return;
    if (window.__xdlBooted) return;
    window.__xdlBooted = true;
    hookNetwork();
    /* 页面内已有的资源（脚本晚启动时） */
    try {
      var entries = performance.getEntriesByType('resource') || [];
      for (var i = 0; i < entries.length; i++) if (entries[i].name) onResource(entries[i].name);
    } catch (e) {}
    scanDom();
    syncButtons();
    setInterval(function () { try { scanDom(); syncButtons(); } catch (e) {} }, 500);
    document.addEventListener('fullscreenchange', function () { setTimeout(function () { try { scanDom(); syncButtons(); } catch (e) {} }, 80); setTimeout(function () { try { scanDom(); syncButtons(); } catch (e) {} }, 350); });
    var lastHref = location.href;
    setInterval(function () {
      if (location.href !== lastHref) { lastHref = location.href; try { scanDom(); syncButtons(); } catch (e) {} }
    }, 800);
    /* 对外接口：其他脚本（如抖音模式）可对任意 <video> 打开该视频的下载源卡片 */
    try {
      window.__xdkDl = {
        openFor: function (video, anchor) {
          try { scanDom(); } catch (e) {}
          var g = groupFor(video);
          if (!g) { toast('未发现可下载源', 1600); return false; }
          openCard(g, anchor || video);
          return true;
        },
        busy: function () { return !!State.busy; }
      };
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
