# X 视频下载 · yt-dlp 本地桥接

在 X（x.com / twitter.com）的视频播放器控制栏里点一下下载按钮，由本机桥接服务调用 `yt-dlp` 下载视频；右下角悬浮按钮显示版本与实时进度，完成后可直接在访达定位文件。

```
Chrome (x.com)                        本机 127.0.0.1:8799                 macOS
┌─────────────────────────┐  GM_xhr   ┌──────────────────────┐  subprocess  ┌──────────────┐
│ x-ytdlp.user.js（油猴）  │ ───────▶ │ ytdlp-bridge.py      │ ──────────▶ │ yt-dlp       │
│  • 控制栏「下载」按钮    │ ◀─────── │  • 令牌 + Origin 校验 │ ◀────────── │  + ffmpeg    │
│  • 右下角进度面板        │  轮询进度 │  • 任务队列 / 取消    │  stdout 进度 │              │
└─────────────────────────┘           └──────────────────────┘              └──────────────┘
                                                                              ↓
                                                               ~/Downloads/X视频/*.mp4
```

## 目录结构

| 文件 | 作用 |
| --- | --- |
| `x-ytdlp.user.js` | 油猴脚本本体（含 `// ==UserScript==` 元数据） |
| `x-ytdlp-install.html` | 自包含安装说明页，内嵌脚本全文；「安装脚本 / 复制脚本 / 下载 .user.js」三个入口 |
| `preview.png` | 安装页首屏截图，仓库首页封面 |
| `ytdlp-bridge.py` | 本地桥接服务（Python 标准库，无第三方依赖），监听 `127.0.0.1:8799` |
| `启动桥接服务.command` | macOS 双击手动启动桥接服务（终端窗口开着才在线） |
| `安装后台常驻.command` | macOS 双击把桥接服务注册为 launchd 后台常驻（登录自启、崩溃自动拉起） |
| `安装到新Mac.command` | 新 Mac 一键准备：检查/安装 ffmpeg、venv 安装 yt-dlp、注册后台服务并打开状态页 |

## 安装

### 1. 准备本机桥接服务（必须）

需要 macOS、Python 3、`yt-dlp`、`ffmpeg`（以及 Chrome + Tampermonkey / Violentmonkey）。

```bash
python3 -m pip install -U yt-dlp
brew install ffmpeg                 # macOS；Linux 用系统包管理器
python3 ytdlp-bridge.py             # 前台运行；或双击「启动桥接服务.command」
# 设为后台常驻（推荐）：
python3 ytdlp-bridge.py --install-service
```

也可以直接双击 `安装到新Mac.command` 自动完成依赖安装与后台常驻。启动成功后访问 <http://127.0.0.1:8799/> 应能看到状态页。

### 2. 安装油猴脚本

两种方式任选，装的是同一份 `x-ytdlp.user.js`：

- **通过本目录的安装页**：打开 `x-ytdlp-install.html`，点「安装脚本」，在 Tampermonkey 安装页确认。脚本首次请求时会自动向本机桥接服务 `GET /client-config` 领取访问令牌与端口。
- **通过桥接服务状态页**：打开 <http://127.0.0.1:8799/>，点「安装 / 更新油猴脚本」，服务端会自动把令牌与端口注入脚本。

> 用 `file://` 打开安装页时，请在 Chrome 扩展详情页开启 Tampermonkey 的「允许访问文件网址」；若新标签被拦截或未弹出安装页，可点「复制脚本」手动粘贴，或点「下载 .user.js」。

### 3. 授权 Cookie（可选，登录可见内容需要）

Tampermonkey 设置 → 配置模式选「高级」→ 把「允许脚本访问 Cookie」改为「全部」。默认的 `!httponly` 会过滤 HttpOnly 的 `auth_token`，导致需要登录的推文只能访客解析而失败。

## 功能

- **控制栏下载按钮**：在 X 视频播放器控制栏（静音 / 设置 / 画中画之后、全屏之前）注入 32×32 下载箭头；React 重绘后自动补回；`stopPropagation` 避免误触发暂停 / 全屏。
- **右下角悬浮按钮**：显示版本号（当前 `v1.5.0`），按住可拖动并记住位置；面板跟随按钮弹出。
- **视频卡片列表**：缩略图 / 推文正文标题（检测到视频时立即从 `[data-testid="tweetText"]` 读取，取不到才回退 yt-dlp 标题或「X 视频 · 推文 ID」）/ `video.twimg.com · N 个档位` / 清晰度下拉框 / 复制推文链接 / 屏蔽（持久化）/ 黑色下载按钮。
- **下载状态**：卡片内进度条、速度、取消；完成后黑色按钮变「打开」（调用 `/reveal` 在访达定位文件），可「重新下载」；历史任务也会列出。
- **最高原画质**：默认 `quality: best`，桥接服务用 `-f "bv*+ba/b" -S "res,br" --merge-output-format mp4`，同分辨率取最高码率；HLS 音视频分离时自动配最佳音频轨并用 ffmpeg 合并；面板可临时改档（`maxHeight`）。
- **访客优先 Cookie 兜底**：先不带 Cookie 解析，失败后用油猴 `GM_cookie` 读取的 x.com / twitter.com Cookie 重试；桥接写入 0600 临时 Netscape cookie 文件，任务结束即删除，不写日志。

## 配置

配置文件：`~/Library/Application Support/x-ytdlp-bridge/config.json`（Linux：`~/.config/x-ytdlp-bridge/config.json`）。修改后重启服务生效。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `port` | `8799` | 本地监听端口；脚本会自动领取端口与令牌 |
| `outDir` | `~/Downloads/X视频` | 下载保存目录 |
| `ytdlp` | 空 | 留空自动查找（`~/.local/bin/yt-dlp`、Homebrew 等）；也可填绝对路径 |
| `ffmpeg` | 空 | 留空自动查找（`/opt/homebrew/bin/ffmpeg`） |
| `proxy` | `auto` | `auto` 读取 macOS 系统代理；`""` 直连；也可写死如 `http://127.0.0.1:7897` |
| `quality` | `best` | `best` = 最高画质；也可填 `2160p` / `1440p` / `1080p` / `720p` / `480p` / `360p` 限制最高分辨率 |
| `cookiesFromBrowser` | `auto` | `auto` = 访客优先，失败后用脚本传来的 Cookie 重试；`""` 禁用 Cookie |
| `maxConcurrent` | `2` | 同时下载的任务数 |
| `token` | 自动生成 | 油猴脚本访问桥接接口的令牌，勿外泄 |

## 桥接服务接口

除 `GET /ping`、`GET /`、`GET /x-ytdlp.user.js`、`GET /client-config` 外，其余接口都需要 `X-Bridge-Token` 请求头；浏览器请求还会校验 `Origin` 是否属于 x.com / twitter.com / 浏览器扩展。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/ping` | 健康检查 |
| GET | `/` | 状态页（可一键安装 / 更新油猴脚本） |
| GET | `/x-ytdlp.user.js` | 返回注入好 token 与端口的油猴脚本 |
| GET | `/client-config` | 返回本机端口与令牌，供从仓库直接安装的脚本首次领取 |
| GET | `/jobs` | 当前任务列表与进度 |
| POST | `/formats` | 解析推文可用清晰度档位 |
| POST | `/download` | 创建下载任务（支持 `maxHeight`、`mode`） |
| POST | `/cancel` | 取消任务 |
| POST | `/reveal` | 在访达定位已下载文件 |
| POST | `/open-folder` | 打开下载目录 |

## 常见问题

- **下载失败 / 提示需要登录**：确认 Chrome 已登录 x.com，并把 Tampermonkey「允许脚本访问 Cookie」设为「全部」；更新脚本到 v1.5.0 后刷新页面。
- **报错 `could not find chrome cookies database`**：这是旧版脚本没有把 Cookie 传给桥接服务，桥接服务自己读 Chrome 目录被 macOS TCC 拦截；更新到 v1.5.0 并重启桥接服务后重试。
- **页面提示「未检测到本地桥接服务」**：桥接服务未启动或端口被占用。运行 `python3 ytdlp-bridge.py`（或 `launchctl kickstart -k "gui/$(id -u)/com.local.x-ytdlp-bridge"`）后刷新页面。
- **yt-dlp 能防风控吗**：不能。本工具默认访客优先、低频低并发，账号 Cookie 仅在访客解析失败时临时使用，风险接近正常浏览；请勿高频批量抓取。
- **为什么不用页面直接「另存为」**：网页播放器通常只暴露当前档位的 HLS 分片流，码率未必最高且可能无音轨；交给 yt-dlp 才能按最高分辨率 + 最高码率 + 最佳音频轨合并输出。

## 已在本机验证

- `node --check x-ytdlp.user.js` 通过；
- 安装页内嵌脚本与 `x-ytdlp.user.js` 逐字符一致（`#userscript` 首个换行后比对）；
- 安装页交互已用 jsdom 覆盖：http 有脚本 / http 无脚本 / `file://` / 新标签被拦 / 复制脚本 / 下载 `.user.js` 六种路径，均符合安装流程规范；
- 从仓库直接安装（无注入令牌）时，脚本会自动请求 `/client-config` 并用领取到的令牌访问 `/jobs`。