#!/bin/bash
# 双击本文件：在另一台 Mac 上一键准备依赖并安装「X 视频下载」桥接服务
# 需要：macOS、能访问 x.com 的网络（如 Clash 系统代理）、已安装 Chrome + Tampermonkey
# 脚本会：检查/安装 ffmpeg（需 Homebrew）→ 创建独立 venv 安装 yt-dlp → 注册后台常驻服务 → 打开状态页

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

say() { echo ""; echo "== $1"; }
fail() { echo ""; echo "❌ $1"; read -r -p "按回车键退出…" _; exit 1; }

PY=""
for cand in /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3 "$(command -v python3 2>/dev/null)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then PY="$cand"; break; fi
done
if [ -z "$PY" ]; then
  fail "没有找到 python3。请先运行：xcode-select --install（或安装 Homebrew 后 brew install python）"
fi
say "使用 Python：$PY（$($PY --version 2>&1)）"

# ---------- ffmpeg ----------
FF_BIN="$(command -v ffmpeg 2>/dev/null || true)"
[ -n "$FF_BIN" ] || { [ -x /opt/homebrew/bin/ffmpeg ] && FF_BIN=/opt/homebrew/bin/ffmpeg; }
if [ -z "$FF_BIN" ]; then
  say "未找到 ffmpeg，尝试用 Homebrew 安装"
  if command -v brew >/dev/null 2>&1; then
    brew install ffmpeg || fail "ffmpeg 安装失败，请手动执行：brew install ffmpeg"
  else
    fail "未找到 ffmpeg 且未安装 Homebrew。请先安装 Homebrew（https://brew.sh），再执行：brew install ffmpeg"
  fi
else
  say "ffmpeg 已就绪：$FF_BIN"
fi

# ---------- yt-dlp（独立 venv，启动快） ----------
YTDLP="$HOME/.local/bin/yt-dlp"
if [ -x "$YTDLP" ] && "$YTDLP" --version >/dev/null 2>&1; then
  say "yt-dlp 已就绪：$("$YTDLP" --version 2>/dev/null)"
else
  say "正在为 yt-dlp 创建独立 Python 环境（首次下载约几十 MB，请稍候）"
  VENV="$HOME/.local/share/x-ytdlp/venv"
  mkdir -p "$HOME/.local/share" "$HOME/.local/bin"
  if [ ! -x "$VENV/bin/python" ]; then
    "$PY" -m venv "$VENV" || fail "创建 Python 虚拟环境失败"
  fi
  "$VENV/bin/python" -m pip install --upgrade pip >/dev/null 2>&1 || true
  "$VENV/bin/python" -m pip install --upgrade yt-dlp || fail "安装 yt-dlp 失败（可先打开代理/Clash 再重试）"
  ln -sf "$VENV/bin/yt-dlp" "$YTDLP"
  say "yt-dlp 安装完成：$("$YTDLP" --version 2>/dev/null)"
fi

# ---------- 注册后台常驻并启动 ----------
say "正在把桥接服务安装为后台常驻（登录自启、崩溃自动拉起）"
# 如已有手动启动的旧实例，先停掉交给 launchd
OLD=$(pgrep -f "ytdlp-bridge[.]py --no-open" || true)
if [ -n "$OLD" ] && ! launchctl print "gui/$(id -u)/com.local.x-ytdlp-bridge" >/dev/null 2>&1; then
  kill $OLD 2>/dev/null; sleep 1
fi
"$PY" "$DIR/ytdlp-bridge.py" --install-service || fail "安装后台服务失败"
sleep 1.5

# ---------- 验证 ----------
if curl -s --max-time 3 "http://127.0.0.1:8799/ping" | grep -q '"ok": *true'; then
  say "服务已启动，正在打开状态页"
  open "http://127.0.0.1:8799/"
  cat <<'TIP'

接下来在 Chrome 里完成两步（只需做一次）：
  1. 打开的状态页里点「安装 / 更新油猴脚本」，在 Tampermonkey 里点安装
  2. Tampermonkey 扩展设置 → 配置模式选「高级」→ 把「允许脚本访问 Cookie」改为「全部」
     （否则登录后才能看的视频可能下载失败；公开视频不受影响）
如提示「无法验证开发者」：右键本文件选「打开」，或在终端执行
  xattr -dr com.apple.quarantine "<本目录>"
TIP
else
  echo "⚠️ 服务没有响应，请查看日志：~/Library/Logs/x-ytdlp-bridge.log"
fi
echo ""
read -r -p "按回车键关闭本窗口…" _
