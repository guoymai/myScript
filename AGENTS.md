# AGENTS.md · myScript 仓库约定（写脚本前必读）

本仓库是个人油猴脚本合集，首页 `index.html` 会自动扫描顶层目录生成卡片。
新增或修改脚本前，先读本文件；细节见 [docs/脚本交付规范.md](docs/脚本交付规范.md)，可运行范例见 [视频下载/](视频下载/)。

## 铁律（Must，缺一不可）

1. **一个脚本 = 一个顶层目录 + 三件套**
   - `xxx.user.js`：脚本本体，含 `// ==UserScript==` 元数据；
   - `xxx-install.html`：自包含安装说明页，内嵌脚本全文；
   - `preview.png`：说明页首屏截图，自动作为首页封面。

2. **安装页必须自包含**：CSS / JS 内联，无外部 CDN、无构建步骤、无服务端依赖。
   脚本全文放在 `<script id="userscript" type="text/plain">` 中，且与目录里的 `xxx.user.js`
   **逐字符一致**（提交前用 diff / md5 核对）。

3. **主按钮固定叫「安装脚本」**，行为按打开协议分叉：
   - `http(s)`：先 HEAD 探测同目录同名 `xxx.user.js`，存在才发起安装；探测失败只给提示。
   - `file://`：**禁止**用 fetch 探测（本地文件一定被 CORS 拦），必须直接请求 `./xxx.user.js`；
     前提是脚本管理器已开启「允许访问文件网址」，首屏提示里要写明这一点。

4. **安装流程不得自动弹出手动安装面板**。只有用户主动点「复制脚本」才可打开代码面板；
   新标签被拦、探测失败、管理器未接管，一律只用提示文案 + toast。

5. **必须保留兜底入口**：「复制脚本」（复制全文并打开面板）与「下载 .user.js」
   （从内嵌文本生成 Blob 下载），保证离线、无管理器时也能用。

6. **交付前必须自检**：语法检查、内嵌脚本一致性、三种打开方式（http 有脚本 / http 无脚本 /
   file://）的按钮行为、下载文件名、首屏渲染。清单见 [docs/脚本交付规范.md](docs/脚本交付规范.md) 第 4 节。

## 目录与首页

- 首页 `index.html` 自动扫描**顶层目录**：目录内出现 `*.user.js` / `*-install.html` /
  `preview.png` 即生成卡片，不需改首页。
- 卡片标题取 userscript 的 `@name`，描述取 `@description`，版本取 `@version`。
- 卡片链接指向目录内的说明页，`target=_blank` 打开；封面用 `preview.png`。
- 首页扫描排除隐藏目录、`node_modules` 与 `docs` / `doc`（规范文档目录，不是脚本）。

## 索引

- 详细规范：[docs/脚本交付规范.md](docs/脚本交付规范.md)
- HTML 设计风格：[docs/HTML设计风格规范.md](docs/HTML设计风格规范.md)
- 安装页参考实现：[视频下载/video-catcher-install.html](视频下载/video-catcher-install.html)
- 脚本本体参考：[视频下载/video-catcher.user.js](视频下载/video-catcher.user.js)
