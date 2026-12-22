#!/bin/bash
# 双击本文件：把「X 视频下载桥接服务」安装为 macOS 后台常驻服务（登录自动启动、崩溃自动拉起）
# 卸载方法：在终端执行  /opt/homebrew/bin/python3.12 "<本目录>/ytdlp-bridge.py" --uninstall-service
#           （或在项目目录执行： /opt/homebrew/bin/python3.12 ytdlp-bridge.py --uninstall-service ）

DIR="$(cd "$(dirname "$0")" && pwd)"
PY="/opt/homebrew/bin/python3.12"
[ -x "$PY" ] || PY="/usr/bin/python3"

# 如果当前已有手动启动的实例占着端口，先停掉它，交给 launchd 接管
OLD=$(pgrep -f "ytdlp-bridge[.]py --no-open" || true)
if [ -n "$OLD" ] && ! launchctl print "gui/$(id -u)/com.local.x-ytdlp-bridge" >/dev/null 2>&1; then
  echo "检测到手动运行的桥接服务，正在停止并交由后台服务接管…"
  kill $OLD 2>/dev/null
  sleep 1
fi

"$PY" "$DIR/ytdlp-bridge.py" --install-service
RC=$?
if [ $RC -eq 0 ]; then
  sleep 1.5
  echo ""
  echo "状态页：http://127.0.0.1:8799/"
  open "http://127.0.0.1:8799/"
fi
echo ""
read -r -p "按回车键关闭本窗口…" _
exit $RC