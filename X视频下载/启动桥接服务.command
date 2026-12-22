#!/bin/bash
# 双击本文件即可启动「X 视频下载桥接服务」
# （macOS 会用「终端」打开并运行；窗口保持打开期间服务在线，关闭窗口或按 Ctrl+C 即停止）

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1

PY=""
for cand in /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3 "$(command -v python3 2>/dev/null)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then PY="$cand"; break; fi
done

if [ -z "$PY" ]; then
  echo "没有找到 python3，请先安装 Python 3 或运行：brew install python"
  read -r -p "按回车键退出…" _
  exit 1
fi

# 若已在运行，直接打开状态页
if curl -s --max-time 2 "http://127.0.0.1:8799/ping" 2>/dev/null | grep -q '"ok": *true'; then
  echo "桥接服务已在运行，正在打开状态页…"
  open "http://127.0.0.1:8799/"
  sleep 1
  exit 0
fi

echo "正在启动 X 视频下载桥接服务（关闭本窗口即停止服务）…"
"$PY" "$DIR/ytdlp-bridge.py"
RC=$?
if [ $RC -ne 0 ]; then
  echo ""
  echo "服务异常退出（退出码 $RC），请查看上面的日志。"
  read -r -p "按回车键退出…" _
fi
exit $RC