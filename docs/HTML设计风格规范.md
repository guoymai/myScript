# HTML 设计风格规范（本仓库统一视觉）

本仓库的页面（首页 `index.html`、各脚本的 `*-install.html`）共用一套深色视觉语言。
新增页面照此实现，避免每个脚本各写一套样式、越做越花。

本文从现有 [首页](index.html)、[视频下载说明页](视频下载/video-catcher-install.html)、
[图鉴说明页](图鉴/image-gallery-grabber-install.html) 归纳而来。与
[脚本交付规范.md](脚本交付规范.md) 配套使用；仓库级铁律见 [AGENTS.md](../AGENTS.md)。

## 1. 设计基调

- 深色底、蓝紫主色、细描边、柔和光晕，克制不花哨。
- 中文优先，系统字体栈，不引入任何外部字体 / CDN / 图标库。
- 单文件自包含：CSS 内联在 `<style>`，交互 JS 内联在 `<script>`。

## 2. 设计令牌（CSS 变量）

统一写在 `:root`。安装页与首页的变量名略有差异，下表左侧为**基准命名**（以安装页为准，
首页的等价名单列注明）。新页面一律用基准名，不要沿用首页的 `--panel / --accent` 旧名。

| 变量 | 基准值 | 用途 | 首页等价名 / 值 |
|---|---|---|---|
| `--bg` | `#070910` | 页面底色 | `#0a0d13` |
| `--card` | `#12161f` | 卡片 / 面板底 | `--panel:#11151d` |
| `--card2` | `#0e121a` | 卡片渐变深色端 | — |
| `--line` | `rgba(255,255,255,.08)` | 通用描边 | `rgba(255,255,255,.09)` |
| `--txt` | `#e8ecf3` | 主文字 | `#e8ecf4` |
| `--dim` | `#8b94a5` | 次要文字 | `#8c95a6` |
| `--dim2` | `#687182` | 更弱文字 / 脚注 | — |
| `--blue` | `#5b8def` | 主色 | `--accent:#5b8def` |
| `--pur` | `#8b6ef2` | 辅色（渐变另一端） | — |
| `--ok` | `#57c98a` | 成功态 | — |
| `--mono` | `ui-monospace,SFMono-Regular,Menlo,Consolas,monospace` | 代码 / 版本 / 数字 | 同 |

蓝 `--blue` 与紫 `--pur` 的渐变是本仓库的视觉签名，务必成对出现。

## 3. 字体与文字

```css
body{
  font:15px/1.65 -apple-system,BlinkMacSystemFont,"SF Pro Text",
       "PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
}
```

- 正文 15px / 行高 1.65，中文优先，macOS 上以 `SF Pro Text` 打头。
- 代码、版本号、文件名、尺寸、数字一律 `var(--mono)`。
- 字重：标题 700，正文 400，标签 / 强调 600。

## 4. 背景与光晕

```css
body{
  background:var(--bg);
  background-image:
    radial-gradient(1100px 520px at 12% -8%,rgba(91,141,239,.16),transparent 62%),
    radial-gradient(900px 480px at 92% 2%,rgba(139,110,242,.14),transparent 58%);
  background-repeat:no-repeat;
}
```

左上蓝光 + 右上紫光，透明度控制在 .14~.16，只做氛围不抢内容。
首页用单个顶部居中光晕（`radial-gradient(900px 420px at 50% -10%,…)`）亦可。

## 5. 主色渐变

主按钮、logo、章节标题竖条、步骤序号、进度条统一用蓝紫渐变：

```css
background:linear-gradient(135deg,var(--blue),var(--pur));
```

大按钮配蓝色投影 `box-shadow:0 12px 30px rgba(91,141,239,.4)`；
成功态改用 `--ok` 绿色渐变（`linear-gradient(135deg,#3fae74,var(--ok))`）。

## 6. 圆角与描边

| 元素 | 圆角 |
|---|---|
| 主按钮 / 大按钮 | 12px |
| 卡片 / 面板 | 13px |
| 大区块 / 界面示意窗 | 16px |
| 版本徽章 / 小标签 | 6–7px |
| 胶囊标签（chip） | 999px |
| 输入框 | 11px |

描边一律 `1px solid var(--line)`；悬停时提亮到 `rgba(255,255,255,.2)`。

## 7. 常用组件

### 按钮

```css
.btn{height:46px;padding:0 20px;border-radius:12px;font-size:14.5px;font-weight:600;
     border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.055);}
.btn.primary{background:linear-gradient(135deg,var(--blue),var(--pur));border-color:transparent;}
```

说明页固定三档：主按钮「安装脚本」（primary）、次按钮「复制脚本」「下载 .user.js」；
语义与安装判定见 [脚本交付规范.md](脚本交付规范.md) 第 2、3 节。

### 卡片

```css
.card{border:1px solid var(--line);border-radius:13px;
      background:linear-gradient(180deg,var(--card),var(--card2));padding:15px 16px;}
```

hover：`translateY(-4px)` + 边框提亮 + `0 18px 40px rgba(0,0,0,.5)`。

### 章节标题

```css
h2{font-size:19.5px;font-weight:700;display:flex;align-items:center;gap:9px;}
h2::before{content:"";width:4px;height:18px;border-radius:2px;
           background:linear-gradient(180deg,var(--blue),var(--pur));}
```

标题左侧一条蓝紫竖条，是各区块的统一标记。

### 步骤（steps）

三列网格（移动端单列），用 `counter-reset / counter-increment` 在左上角生成
24px 圆角渐变序号块，无需手写数字。

### 表格

`border-collapse:collapse`；表头底色 `rgba(255,255,255,.03)`、字色 `#a4adbe`；
每行下边框 `1px solid var(--line)`；行内 `code` 用蓝色胶囊
（`rgba(91,141,239,.12)` 底、`#9fb4e8` 字）。

### 提示框（note）

暖色，用于「已知限制 / 注意事项」：

```css
border:1px solid rgba(240,195,126,.26);
background:rgba(240,195,126,.08);color:#f0c37e;
```

### 折叠问答（details / summary）

`border:1px solid var(--line);border-radius:11px;background:var(--card2)`，
`summary` 光标可点、字重 600，展开后正文用 `var(--dim)`。

### 首页卡片封面

16:10 比例；有 `preview.png` 时显示图片，否则用渐变占位 + 标题首字大写字母
（`linear-gradient(135deg,var(--c1),var(--c2))`，色板循环取）。
左上「油猴脚本」标签，右上版本角标，底部为标题、描述、目录名与体积。

### 骨架屏

`.skel` 叠加 `::after` 扫光：

```css
background:linear-gradient(100deg,transparent 20%,rgba(255,255,255,.06) 42%,transparent 62%);
animation:sweep 1.25s infinite;
```

加载中先渲染 3 张骨架，失败时显示带「重新扫描」按钮的空态。

## 8. 图标

一律内联 SVG，`stroke:currentColor;stroke-width:1.7~1.8;stroke-linecap:round;
stroke-linejoin:round;fill:none`（实心图标如 GitHub 徽标用 `fill:currentColor`），
尺寸 15~22px。禁止外链图标字体或 CDN 图标。

## 9. 容器与响应式

- 容器：说明页 `max-width:980px`，首页 `max-width:1080px`，居中，
  `padding:46px 22px 70px`。
- 断点：

| 断点 | 规则 |
|---|---|
| ≤760px | 界面示意 mock 双列 → 单列，隐藏侧栏 |
| ≤720px | 卡片网格、步骤、数据指标 → 单列 |
| ≤560px | 首页缩小内边距与 h1，网格单列 |

## 10. 动效

- 过渡统一 `.16s~.18s cubic-bezier(.2,.8,.3,1)`，仅用于 hover / 焦点。
- 仅骨架屏扫光做无限循环，其余动画克制。
- 正文必须在不执行 JS 时也可见（渐进增强），不要用脚本控制内容显隐作为默认态。

## 11. 说明页区块顺序（推荐）

1. hero：logo + 标题 + 版本徽章 + tagline + 元信息 chips + 三个按钮 + 安装前提提示
2. 界面示意 mock（窗口栏 + 明暗对比）
3. 「它能做什么」——卡片网格
4. 「三步用起来」——步骤
5. 参数 / 分辨率表
6. 实测数据——facts 数字卡
7. 已知限制 / 注意事项——note
8. 常见问题——details 折叠
9. footer

## 12. 首页结构

顶部导航（logo + 标题 + GitHub 链接）→ 搜索框 + 计数 → **网站分组区块** →
骨架屏 / 空态 / 失败态 → footer。

每个分组区块 = 分组头（网站名 + 数量角标，右上角可带目录路径）+ 卡片网格；
分组按脚本数量从多到少排列，搜索命中为空的分组整组隐藏。

卡片来自 `index.html` 读取仓库根目录的静态 `manifest.json`（由 `tools/gen-manifest.mjs`
从目录自动生成、GitHub Actions 在 push 后更新），含 `*.user.js` 的目录即一个独立工具目录
（一个工具一个文件夹）；**排除隐藏目录、`node_modules`，以及 `docs` / `doc` 规范文档目录**（后者不是脚本）。
清单读取失败时依次退回 Pages 清单、Git Trees API 与浏览器本地缓存，页面不因 API 限流而空白。
分组标签由脚本 `@match` 推导：`x.com` / `twitter.com` 归为 `x.com`，
`*://*/*` 归入「通用」。封面优先取 `<脚本名>-preview.png`，找不到退回 `preview.png`。

## 13. 验收清单

- [ ] `:root` 变量按第 2 节基准命名，色值一致
- [ ] 字体栈、字重、行高符合第 3 节
- [ ] 主按钮蓝紫渐变、圆角 12px、语义为「安装脚本」
- [ ] 卡片 / 章节标题 / 步骤 / 表格 / 提示框 / FAQ 符合第 7 节
- [ ] 图标为内联 SVG，无外链
- [ ] 三个响应式断点已覆盖
- [ ] 正文不依赖 JS 即可见
- [ ] 无外部 CDN / 字体 / 接口
- [ ] 首屏渲染为 `preview.png`，目视无溢出、无乱码
- [ ] 交付前按 [脚本交付规范.md](脚本交付规范.md) 第 4 节再走一遍安装自检
