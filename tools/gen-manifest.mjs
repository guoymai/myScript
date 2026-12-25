#!/usr/bin/env node
/* 生成首页用的静态脚本清单 manifest.json，避免访问首页时调用 GitHub API。
   新增/移动脚本后运行 `node tools/gen-manifest.mjs`，或由 GitHub Actions 自动更新。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COVER_NAMES = ['preview.png', 'cover.png', 'screenshot.png', 'banner.png', 'preview.jpg', 'cover.jpg'];
const SKIP_TOP = new Set(['node_modules', 'docs', 'doc', 'tools', '.github']);

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function parseUserscript(text) {
  const head = String(text || '').slice(0, 8000);
  const grab = (key) => {
    const m = new RegExp('@' + key + '\\s+([^\\r\\n]+)').exec(head);
    return m ? m[1].trim() : '';
  };
  const grabAll = (key) => {
    const re = new RegExp('@' + key + '\\s+([^\\r\\n]+)', 'g');
    const out = [];
    let m;
    while ((m = re.exec(head))) out.push(m[1].trim());
    return out;
  };
  return {
    name: grab('name'),
    desc: grab('description'),
    version: grab('version'),
    matches: grabAll('match')
  };
}

function siteLabel(matches) {
  const hosts = [];
  (matches || []).forEach((m) => {
    const mm = /^(\*|https?):\/\/([^/]+)/.exec(m);
    if (mm && mm[2]) hosts.push(mm[2]);
  });
  const uniq = [];
  hosts.forEach((h) => { if (uniq.indexOf(h) < 0) uniq.push(h); });
  if (!uniq.length) return '其他';
  if (uniq.length === 1 && uniq[0] === '*') return '通用';
  if (uniq.indexOf('twitter.com') >= 0 || uniq.indexOf('x.com') >= 0) return 'x.com';
  return uniq[0];
}

function rawPath(dir, file) {
  return './' + String(dir || '').split('/').filter(Boolean).map(encodeURIComponent).join('/') +
    '/' + encodeURIComponent(file);
}

const files = walk(ROOT);
const byDir = new Map();
for (const full of files) {
  const rel = path.relative(ROOT, full).split(path.sep).join('/');
  const parts = rel.split('/');
  if (parts.length < 2 || SKIP_TOP.has(parts[0])) continue;
  const dir = parts.slice(0, -1).join('/');
  if (!byDir.has(dir)) byDir.set(dir, []);
  byDir.get(dir).push({ name: parts[parts.length - 1], size: fs.statSync(full).size, full });
}

const cards = [];
for (const [dir, entries] of [...byDir.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const lower = entries.map((e) => ({ ...e, n: e.name.toLowerCase() }));
  const js = lower.find((x) => /\.user\.js$/.test(x.n));
  if (!js) continue;
  const html = lower.find((x) => /\.html?$/.test(x.n));
  const base = js.name.replace(/\.user\.js$/i, '');
  const coverCands = [(base.toLowerCase() + '-preview.png')].concat(COVER_NAMES);
  const cover = lower.find((x) => coverCands.indexOf(x.n) >= 0);
  const us = parseUserscript(fs.readFileSync(js.full, 'utf8'));
  const title = us.name || base;
  cards.push({
    title,
    desc: us.desc || '',
    href: html ? rawPath(dir, html.name) : 'https://github.com/guoymai/myScript/tree/master/' + dir.split('/').map(encodeURIComponent).join('/'),
    cover: cover ? rawPath(dir, cover.name) : '',
    version: us.version || '',
    size: html ? html.size : js.size,
    dir,
    site: siteLabel(us.matches)
  });
}

const out = path.join(ROOT, 'manifest.json');
fs.writeFileSync(out, JSON.stringify(cards, null, 2) + '\n', 'utf8');
console.log(`manifest.json: ${cards.length} 个脚本`);
