#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
X 视频下载本地桥接服务（x-ytdlp-bridge）

作用：在 127.0.0.1 上提供一组本地 HTTP 接口，供油猴脚本调用；
收到 x.com 推文链接后启动 yt-dlp 下载视频，并向外汇报进度。

只用 Python 标准库，无第三方依赖。
"""

from __future__ import annotations

import hmac
import json
import os
import queue
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

APP_NAME = "x-ytdlp-bridge"
APP_TITLE = "X 视频下载桥接服务"
VERSION = "1.1.0"
HOME = Path.home()
IS_MAC = sys.platform == "darwin"

CONFIG_DIR = HOME / ("Library/Application Support/" + APP_NAME) if IS_MAC else HOME / ".config" / APP_NAME
CONFIG_FILE = CONFIG_DIR / "config.json"
LOG_FILE = HOME / ("Library/Logs/" + APP_NAME + ".log") if IS_MAC else HOME / ".local/state" / APP_NAME / "bridge.log"
SCRIPT_DIR = Path(__file__).resolve().parent
USERSCRIPT_FILE = SCRIPT_DIR / "x-ytdlp.user.js"

DEFAULT_CONFIG = {
    "port": 8799,
    "outDir": "~/Downloads/X视频",
    "ytdlp": "",
    "ffmpeg": "",
    "proxy": "auto",                 # auto=自动读取 macOS 系统代理；""=不使用代理；或填写 http://127.0.0.1:7897
    "cookiesFromBrowser": "auto",    # auto=先不带 Cookie，失败后用油猴传来的 Cookie 重试；""=禁用；也可填 "chrome" / "chrome:Default"
    "quality": "best",               # best=最高画质（默认）；也可填 2160p / 1440p / 1080p / 720p / 480p / 360p 限制最高分辨率
    "maxConcurrent": 2,
    "token": "",
}

ALLOWED_ORIGINS = {
    "https://x.com",
    "https://twitter.com",
    "https://mobile.twitter.com",
    "https://mobile.x.com",
}
ALLOWED_ORIGIN_PREFIXES = ("chrome-extension://", "moz-extension://", "safari-web-extension://")
ALLOWED_HOSTS = {"x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"}

PROGRESS_PREFIX = "__PROG__|"
TITLE_PREFIX = "__TITLE__|"
META_PREFIX = "__META__|"
FILE_PREFIX = "__FILE__|"
PROGRESS_TEMPLATE = (
    "download:" + PROGRESS_PREFIX
    + "%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s"
)

OUTPUT_TEMPLATE = "%(uploader_id,uploader,id)s - %(upload_date>%Y%m%d)s - %(title).50s [%(id)s].%(ext)s"


# --------------------------------------------------------------------------- #
# 日志与配置
# --------------------------------------------------------------------------- #

_log_lock = threading.Lock()


def log(msg: str) -> None:
    line = "[%s] %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with _log_lock:
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                f.write(line + "\n")
    except Exception:
        pass
    try:
        print(line, flush=True)
    except Exception:
        pass


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_FILE.exists():
        try:
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cfg.update({k: v for k, v in data.items() if k in DEFAULT_CONFIG})
        except Exception as e:
            log("读取配置失败，使用默认配置: %s" % e)
    changed = not CONFIG_FILE.exists()
    if not cfg.get("token"):
        cfg["token"] = secrets.token_hex(16)
        changed = True
    cfg["port"] = int(cfg.get("port") or DEFAULT_CONFIG["port"])
    if changed:
        try:
            CONFIG_DIR.mkdir(parents=True, exist_ok=True)
            CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
            os.chmod(CONFIG_FILE, 0o600)
        except Exception as e:
            log("写入配置失败: %s" % e)
    return cfg


def save_config(cfg: dict) -> None:
    try:
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        os.chmod(CONFIG_FILE, 0o600)
    except Exception as e:
        log("保存配置失败: %s" % e)


def resolve_out_dir(cfg: dict) -> Path:
    return Path(os.path.expanduser(cfg.get("outDir") or DEFAULT_CONFIG["outDir"])).resolve()


def find_ytdlp(cfg: dict) -> str:
    cands = [
        cfg.get("ytdlp") or "",
        shutil.which("yt-dlp") or "",
        str(HOME / ".local/bin/yt-dlp"),
        "/opt/homebrew/bin/yt-dlp",
        "/usr/local/bin/yt-dlp",
    ]
    for c in cands:
        if c and Path(c).expanduser().exists():
            return str(Path(c).expanduser())
    return ""


def find_ffmpeg(cfg: dict) -> str:
    cands = [cfg.get("ffmpeg") or "", shutil.which("ffmpeg") or "", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]
    for c in cands:
        if c and Path(c).expanduser().exists():
            return str(Path(c).expanduser())
    return ""


def ytdlp_version(path: str) -> str:
    if not path:
        return ""
    try:
        out = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=15)
        return (out.stdout or out.stderr).strip().splitlines()[0] if (out.stdout or out.stderr).strip() else ""
    except Exception:
        return ""


def detect_proxy(cfg: dict) -> str:
    mode = str(cfg.get("proxy") or "").strip()
    if mode and mode != "auto":
        return mode
    if mode == "":
        return ""
    if IS_MAC:
        try:
            out = subprocess.run(["scutil", "--proxy"], capture_output=True, text=True, timeout=5).stdout
            if re.search(r"HTTPEnable\s*:\s*1", out):
                host = re.search(r"HTTPProxy\s*:\s*(\S+)", out)
                port = re.search(r"HTTPPort\s*:\s*(\d+)", out)
                if host and port:
                    return "http://%s:%s" % (host.group(1), port.group(1))
            if re.search(r"SOCKSEnable\s*:\s*1", out):
                host = re.search(r"SOCKSProxy\s*:\s*(\S+)", out)
                port = re.search(r"SOCKSPort\s*:\s*(\d+)", out)
                if host and port:
                    return "socks5h://%s:%s" % (host.group(1), port.group(1))
        except Exception:
            pass
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        val = os.environ.get(key)
        if val:
            return val
    return ""


def chrome_cookies_available() -> bool:
    if IS_MAC:
        base = HOME / "Library/Application Support/Google/Chrome"
    elif sys.platform.startswith("linux"):
        base = HOME / ".config/google-chrome"
    else:
        return False
    return (base / "Default" / "Cookies").exists()


# --------------------------------------------------------------------------- #
# 任务存储
# --------------------------------------------------------------------------- #

class JobStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.jobs: dict[str, dict] = {}
        self.order: list[str] = []
        self.max_history = 100

    def create(self, url: str, mode: str, cookies: list | None = None, max_height: int | None = None) -> dict:
        with self.lock:
            job_id = uuid.uuid4().hex[:12]
            job = {
                "id": job_id,
                "url": url,
                "mode": mode,
                "status": "queued",
                "stage": "排队中",
                "title": "",
                "uploader": "",
                "duration": None,
                "resolution": "",
                "formatId": "",
                "maxHeight": max_height,
                "percent": 0.0,
                "downloaded": None,
                "total": None,
                "speed": None,
                "eta": None,
                "file": "",
                "files": [],
                "error": "",
                "createdAt": time.time(),
                "startedAt": None,
                "finishedAt": None,
                "_proc": None,
                "_cancelled": False,
                "_cookies": cookies or [],
                "_log_tail": [],
                "_lock": threading.Lock(),
            }
            self.jobs[job_id] = job
            self.order.append(job_id)
            self._trim_locked()
            return job

    def _trim_locked(self) -> None:
        while len(self.order) > self.max_history:
            old_id = self.order[0]
            old = self.jobs.get(old_id)
            if old and old.get("status") in ("queued", "running"):
                break
            self.order.pop(0)
            self.jobs.pop(old_id, None)

    def get(self, job_id: str) -> dict | None:
        with self.lock:
            return self.jobs.get(job_id)

    def all_public(self) -> list[dict]:
        with self.lock:
            out = [job_public(self.jobs[j]) for j in reversed(self.order) if j in self.jobs]
        return out

    def counts(self) -> tuple[int, int]:
        with self.lock:
            running = sum(1 for j in self.jobs.values() if j.get("status") == "running")
            queued = sum(1 for j in self.jobs.values() if j.get("status") == "queued")
        return running, queued


def job_public(job: dict) -> dict:
    return {
        "id": job["id"],
        "url": job["url"],
        "mode": job["mode"],
        "status": job["status"],
        "stage": job.get("stage") or "",
        "title": job.get("title") or "",
        "uploader": job.get("uploader") or "",
        "duration": job.get("duration"),
        "resolution": job.get("resolution") or "",
        "formatId": job.get("formatId") or "",
        "maxHeight": job.get("maxHeight"),
        "percent": round(float(job.get("percent") or 0.0), 1),
        "downloaded": job.get("downloaded"),
        "total": job.get("total"),
        "speed": job.get("speed"),
        "eta": job.get("eta"),
        "file": job.get("file") or "",
        "files": list(job.get("files") or []),
        "error": job.get("error") or "",
        "createdAt": job.get("createdAt"),
        "startedAt": job.get("startedAt"),
        "finishedAt": job.get("finishedAt"),
    }


# --------------------------------------------------------------------------- #
# 下载执行
# --------------------------------------------------------------------------- #

def _num(value: str):
    if value is None:
        return None
    v = value.strip()
    if v in ("", "NA", "None", "none", "N/A"):
        return None
    try:
        return float(v)
    except ValueError:
        return None


def update_progress(job: dict, line: str) -> None:
    parts = line[len(PROGRESS_PREFIX):].split("|")
    if len(parts) < 5:
        return
    downloaded = _num(parts[0])
    total = _num(parts[1])
    total_est = _num(parts[2])
    speed = _num(parts[3])
    eta = _num(parts[4])
    if total is None:
        total = total_est
    percent = job.get("percent") or 0.0
    if downloaded is not None and total and total > 0:
        percent = min(100.0, downloaded * 100.0 / total)
    with job["_lock"]:
        job["downloaded"] = downloaded
        job["total"] = total
        job["speed"] = speed
        job["eta"] = eta
        job["percent"] = percent
        if job.get("status") == "running":
            job["stage"] = "下载中"


def handle_output_line(job: dict, line: str) -> None:
    if line.startswith(PROGRESS_PREFIX):
        update_progress(job, line)
        return
    if line.startswith(TITLE_PREFIX):
        parts = line[len(TITLE_PREFIX):].split("|")
        with job["_lock"]:
            job["title"] = (parts[0] if len(parts) > 0 else "").strip()
            job["uploader"] = (parts[1] if len(parts) > 1 else "").strip()
            dur = _num(parts[2]) if len(parts) > 2 else None
            if dur:
                job["duration"] = dur
        return
    if line.startswith(META_PREFIX):
        parts = line[len(META_PREFIX):].split("|")
        res = (parts[0] if len(parts) > 0 else "").strip()
        fid = (parts[1] if len(parts) > 1 else "").strip()
        with job["_lock"]:
            if res and res not in ("NA", "None"):
                job["resolution"] = res
            if fid and fid not in ("NA", "None"):
                job["formatId"] = fid
        return
    if line.startswith(FILE_PREFIX):
        filepath = line[len(FILE_PREFIX):].strip()
        with job["_lock"]:
            if filepath:
                job["file"] = filepath
                if filepath not in job["files"]:
                    job["files"].append(filepath)
            job["percent"] = 100.0
            job["stage"] = "已完成"
        return
    if line.startswith("[Merger]") or line.startswith("[Muxer]"):
        with job["_lock"]:
            job["stage"] = "合并音视频中"
        return
    if line.startswith("[ExtractAudio]") or line.startswith("[ffmpeg]"):
        with job["_lock"]:
            job["stage"] = "转换音频中"
        return
    if line.startswith("ERROR:"):
        with job["_lock"]:
            job["error"] = line
    tail = job["_log_tail"]
    tail.append(line)
    if len(tail) > 30:
        del tail[:-30]


def write_cookie_file(cookies: list, job_id: str) -> str:
    """把油猴脚本从 Chrome 取到的 x.com Cookie 写成 yt-dlp 可读的 Netscape 格式临时文件。"""
    runtime_dir = CONFIG_DIR / "runtime"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(runtime_dir, 0o700)
    except Exception:
        pass
    path = runtime_dir / ("cookies-%s.txt" % job_id)
    lines = ["# Netscape HTTP Cookie File", "# Temporary file generated by x-ytdlp-bridge; deleted after the job."]
    for c in cookies:
        if not isinstance(c, dict):
            continue
        name = str(c.get("name") or "").strip()
        if not name or any(ch in name for ch in "\t\r\n"):
            continue
        value = str(c.get("value") if c.get("value") is not None else "")
        value = value.replace("\t", "").replace("\r", "").replace("\n", "")
        domain = str(c.get("domain") or "").strip().lower()
        if not domain:
            continue
        bare = domain.lstrip(".")
        if bare not in ("x.com", "twitter.com"):
            continue
        host_only = bool(c.get("hostOnly")) if c.get("hostOnly") is not None else not domain.startswith(".")
        flag = "FALSE" if host_only else "TRUE"
        path_val = str(c.get("path") or "/")
        secure = "TRUE" if c.get("secure", True) else "FALSE"
        exp = c.get("expirationDate") or c.get("expires") or 0
        try:
            exp = int(float(exp)) if exp else 0
        except Exception:
            exp = 0
        prefix = "#HttpOnly_" if c.get("httpOnly") else ""
        lines.append("\t".join([prefix + domain, flag, path_val, secure, str(exp), name, value]))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except Exception:
        pass
    return str(path)


def cleanup_cookie_file(job_id: str) -> None:
    try:
        p = CONFIG_DIR / "runtime" / ("cookies-%s.txt" % job_id)
        if p.exists():
            p.unlink()
    except Exception:
        pass


def video_format_selector(cfg: dict, max_height: int | None = None) -> str:
    """最高画质：同分辨率下取最高码率，必要时用最佳视频轨 + 最佳音频轨合并（ffmpeg）。
    max_height（面板里选的清晰度档位）优先；否则看配置 quality（best 或 1080p/720p 等）。"""
    h = None
    if max_height:
        try:
            h = int(max_height)
        except Exception:
            h = None
    if not h:
        q = str(cfg.get("quality") or "best").strip().lower()
        m = re.match(r"^(\d{3,4})p?$", q)
        if m:
            h = int(m.group(1))
    if h:
        return "bv*[height<=%d]+ba/b[height<=%d]/b[height<=%d]" % (h, h, h)
    return "bv*+ba/b"


def build_command(job: dict, cfg: dict, ytdlp: str, cookie_args: list[str]) -> list[str]:
    out_dir = resolve_out_dir(cfg)
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        ytdlp,
        "--ignore-config",
        "--newline",
        "--no-color",
        "--no-simulate",
        "--progress",
        "--progress-template", PROGRESS_TEMPLATE,
        "--print", "before_dl:" + TITLE_PREFIX + "%(title)s|%(uploader)s|%(duration)s",
        "--print", "before_dl:" + META_PREFIX + "%(resolution)s|%(format_id)s",
        "--print", "after_move:" + FILE_PREFIX + "%(filepath)s",
        "-P", str(out_dir),
        "-o", OUTPUT_TEMPLATE,
    ]
    if job["mode"] == "audio":
        cmd += ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
    else:
        cmd += [
            "-f", video_format_selector(cfg, job.get("maxHeight")),
            "-S", "res,br",
            "--merge-output-format", "mp4",
        ]
    ffmpeg = find_ffmpeg(cfg)
    if ffmpeg:
        cmd += ["--ffmpeg-location", str(Path(ffmpeg).parent)]
    proxy = detect_proxy(cfg)
    if proxy:
        cmd += ["--proxy", proxy]
    if cookie_args:
        cmd += cookie_args
    cmd += [job["url"]]
    return cmd


def run_one_attempt(job: dict, cmd: list[str]) -> int:
    log("[%s] 执行: %s" % (job["id"], " ".join(cmd)))
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        start_new_session=True,
    )
    with job["_lock"]:
        job["_proc"] = proc
    try:
        assert proc.stdout is not None
        for raw in proc.stdout:
            line = raw.rstrip("\r\n")
            if not line:
                continue
            handle_output_line(job, line)
            if job.get("_cancelled"):
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                except Exception:
                    pass
                break
        rc = proc.wait()
    finally:
        with job["_lock"]:
            job["_proc"] = None
    return rc


def run_job(job: dict, cfg: dict, store: JobStore) -> None:
    ytdlp = find_ytdlp(cfg)
    with job["_lock"]:
        job["status"] = "running"
        job["startedAt"] = time.time()
        job["stage"] = "解析链接"
    if not ytdlp:
        with job["_lock"]:
            job["status"] = "error"
            job["error"] = "未找到 yt-dlp，请先安装（brew install yt-dlp 或放到 ~/.local/bin/yt-dlp）"
            job["finishedAt"] = time.time()
            job["stage"] = "失败"
        log("[%s] 未找到 yt-dlp" % job["id"])
        return

    cookie_mode = str(cfg.get("cookiesFromBrowser") or "").strip().lower()
    job_cookies = job.get("_cookies") or []
    attempts: list[dict] = []
    if cookie_mode == "auto":
        attempts.append({"label": "不使用 Cookie", "args": []})
        if job_cookies:
            cookie_file = write_cookie_file(job_cookies, job["id"])
            attempts.append({"label": "油猴提供的 Chrome Cookie", "args": ["--cookies", cookie_file]})
        elif chrome_cookies_available():
            attempts.append({"label": "读取 Chrome Cookie", "args": ["--cookies-from-browser", "chrome"]})
    elif cookie_mode:
        attempts.append({"label": "读取 Chrome Cookie", "args": ["--cookies-from-browser", cookie_mode]})
        if job_cookies:
            cookie_file = write_cookie_file(job_cookies, job["id"])
            attempts.append({"label": "油猴提供的 Chrome Cookie", "args": ["--cookies", cookie_file]})
    else:
        attempts.append({"label": "不使用 Cookie", "args": []})

    rc = 1
    last_err = ""
    has_auth_cookie = any(isinstance(c, dict) and c.get("name") == "auth_token" and c.get("value") for c in job_cookies)
    missing_auth_hint = (
        "；Cookie 中缺少 auth_token（HttpOnly）：请在 Tampermonkey 设置 → 配置模式选「高级」→ "
        "把「允许脚本访问 Cookie」改为「全部」，保存后刷新 x.com 页面重试"
    )
    for idx, att in enumerate(attempts):
        job["_cancelled"] = False
        job["error"] = ""
        job["_log_tail"].clear()
        if idx > 0:
            log("[%s] 上一次尝试失败（%s），改用「%s」重试" % (job["id"], last_err or "未知原因", att["label"]))
            with job["_lock"]:
                job["stage"] = "用%s重试" % att["label"]
                job["status"] = "running"
                job["error"] = ""
                job["percent"] = 0.0
                job["downloaded"] = None
                job["total"] = None
                job["speed"] = None
                job["eta"] = None
        cmd = build_command(job, cfg, ytdlp, att["args"])
        try:
            rc = run_one_attempt(job, cmd)
        except Exception as e:
            rc = 1
            with job["_lock"]:
                job["error"] = "启动 yt-dlp 失败: %s" % e
        if job.get("_cancelled"):
            break
        if rc == 0 and job.get("files"):
            break
        if rc == 0 and not job.get("files"):
            # 例如：只有图片、或链接已删除
            if not job.get("error"):
                job["error"] = "没有找到可下载的视频（可能该推文只有图片/已被删除/需要登录）"
            rc = 1
            break
        tail = [l.strip() for l in job["_log_tail"] if l.strip()]
        last_err = job.get("error") or (tail[-1] if tail else "")
        if "could not find chrome cookies database" in last_err:
            last_err = ("后台服务无权读取 Chrome 的 Cookie 目录（macOS 隐私保护）；"
                        "请更新油猴脚本到最新版后重试，由油猴把当前登录 Cookie 传给桥接服务")
        if "No video could be found in this tweet" in last_err and job_cookies and not has_auth_cookie:
            last_err += missing_auth_hint
        with job["_lock"]:
            job["error"] = last_err or job.get("error") or ""

    cleanup_cookie_file(job["id"])
    job["_cookies"] = []

    with job["_lock"]:
        job["finishedAt"] = time.time()
        if job.get("_cancelled"):
            job["status"] = "cancelled"
            job["stage"] = "已取消"
        elif rc == 0 and job.get("files"):
            job["status"] = "done"
            job["stage"] = "已完成"
            job["percent"] = 100.0
        else:
            job["status"] = "error"
            job["stage"] = "失败"
            if not job.get("error"):
                tail = [l for l in job["_log_tail"] if l.strip()]
                job["error"] = tail[-1] if tail else ("yt-dlp 退出码 %s" % rc)
    log("[%s] 结束: status=%s error=%s" % (job["id"], job["status"], job.get("error") or "-"))


FORMATS_CACHE: dict[str, tuple[float, dict]] = {}
FORMATS_CACHE_LOCK = threading.Lock()
FORMATS_TTL = 600.0


def _parse_formats_json(stdout: str, url: str) -> dict:
    payload = None
    for line in stdout.splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                payload = json.loads(line)
                break
            except Exception:
                continue
    if not isinstance(payload, dict):
        raise RuntimeError("yt-dlp 没有返回可解析的视频信息")
    entries = payload.get("entries")
    if isinstance(entries, list) and entries:
        payload = entries[0] or {}
    raw_formats = payload.get("formats") or []
    by_height: dict[int, dict] = {}
    for f in raw_formats:
        if not isinstance(f, dict):
            continue
        vcodec = f.get("vcodec")
        if vcodec == "none":
            continue
        height = f.get("height")
        width = f.get("width")
        try:
            height = int(height) if height else 0
            width = int(width) if width else 0
        except Exception:
            height = 0
        if height <= 0:
            continue
        tbr = f.get("tbr")
        try:
            tbr = float(tbr) if tbr else 0.0
        except Exception:
            tbr = 0.0
        cur = by_height.get(height)
        if cur is None or tbr > cur["tbr"]:
            by_height[height] = {
                "height": height,
                "width": width,
                "tbr": round(tbr, 1),
                "formatId": str(f.get("format_id") or ""),
            }
    options = []
    for h in sorted(by_height.keys(), reverse=True):
        o = by_height[h]
        label = "%dp" % o["height"]
        if o["width"]:
            label += " · %dx%d" % (o["width"], o["height"])
        o["label"] = label
        options.append(o)
    if not options:
        raise RuntimeError("没有解析到可下载的视频档位（可能只有图片 / 需要登录 / 已被删除）")
    return {
        "url": url,
        "title": payload.get("title") or "",
        "uploader": payload.get("uploader") or payload.get("uploader_id") or "",
        "duration": payload.get("duration"),
        "count": len(options),
        "options": options,
    }


def fetch_formats(url: str, cookies: list, cfg: dict) -> dict:
    """调用 yt-dlp -j 读取一条推文的全部清晰度档位（带缓存；必要时用油猴传来的 Cookie 重试）。"""
    now = time.time()
    with FORMATS_CACHE_LOCK:
        hit = FORMATS_CACHE.get(url)
        if hit and now - hit[0] < FORMATS_TTL:
            return hit[1]
    ytdlp = find_ytdlp(cfg)
    if not ytdlp:
        raise RuntimeError("未找到 yt-dlp，请先安装")
    base_cmd = [
        ytdlp, "--ignore-config", "--no-warnings", "--no-color",
        "--skip-download", "--no-playlist", "-j",
    ]
    ffmpeg = find_ffmpeg(cfg)
    proxy = detect_proxy(cfg)
    cookie_mode = str(cfg.get("cookiesFromBrowser") or "").strip().lower()
    cid = "fmt" + uuid.uuid4().hex[:8]
    attempts: list[dict] = [{"label": "不使用 Cookie", "args": []}]
    cookie_file = None
    if cookie_mode == "auto":
        if cookies:
            cookie_file = write_cookie_file(cookies, cid)
            attempts.append({"label": "油猴提供的 Chrome Cookie", "args": ["--cookies", cookie_file]})
        elif chrome_cookies_available():
            attempts.append({"label": "读取 Chrome Cookie", "args": ["--cookies-from-browser", "chrome"]})
    elif cookie_mode:
        attempts.append({"label": "读取 Chrome Cookie", "args": ["--cookies-from-browser", cookie_mode]})
        if cookies:
            cookie_file = write_cookie_file(cookies, cid)
            attempts.append({"label": "油猴提供的 Chrome Cookie", "args": ["--cookies", cookie_file]})
    last_err = "解析失败"
    try:
        for idx, att in enumerate(attempts):
            cmd = base_cmd + ([] if not ffmpeg else ["--ffmpeg-location", str(Path(ffmpeg).parent)]) + ([] if not proxy else ["--proxy", proxy]) + att["args"] + [url]
            try:
                proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                                      text=True, encoding="utf-8", errors="replace", timeout=60)
            except Exception as e:
                last_err = "调用 yt-dlp 失败: %s" % e
                continue
            if proc.returncode == 0 and proc.stdout.strip():
                try:
                    info = _parse_formats_json(proc.stdout, url)
                    with FORMATS_CACHE_LOCK:
                        FORMATS_CACHE[url] = (time.time(), info)
                    return info
                except Exception as e:
                    last_err = str(e)
                    continue
            err_lines = [l.strip() for l in ((proc.stderr or "") + "\n" + (proc.stdout or "")).splitlines() if "ERROR:" in l or l.strip().startswith("ERROR")]
            last_err = err_lines[-1] if err_lines else ("yt-dlp 退出码 %s" % proc.returncode)
            if "could not find chrome cookies database" in last_err:
                last_err = "读取 Chrome Cookie 被系统拦截，请更新油猴脚本并允许它访问 Cookie"
            if idx == len(attempts) - 1 and cookies and not any(isinstance(c, dict) and c.get("name") == "auth_token" for c in cookies):
                last_err += "；缺少 auth_token，可在 Tampermonkey 设置里把允许脚本访问 Cookie 改为「全部」"
    finally:
        cleanup_cookie_file(cid)
    raise RuntimeError(last_err)


class WorkerPool:
    def __init__(self, cfg: dict, store: JobStore) -> None:
        self.cfg = cfg
        self.store = store
        self.q: queue.Queue = queue.Queue()
        n = max(1, int(cfg.get("maxConcurrent") or 2))
        self.threads = []
        for i in range(n):
            t = threading.Thread(target=self._loop, name="ytdlp-worker-%d" % i, daemon=True)
            t.start()
            self.threads.append(t)

    def submit(self, job: dict) -> None:
        self.q.put(job)

    def _loop(self) -> None:
        while True:
            job = self.q.get()
            if job is None:
                return
            try:
                run_job(job, self.cfg, self.store)
            except Exception as e:  # 兜底，防止工作线程退出
                log("工作线程异常: %r" % e)
                with job["_lock"]:
                    job["status"] = "error"
                    job["error"] = "内部错误: %s" % e
                    job["finishedAt"] = time.time()


def cancel_job(job: dict) -> bool:
    with job["_lock"]:
        if job.get("status") not in ("queued", "running"):
            return False
        job["_cancelled"] = True
        proc = job.get("_proc")
        if proc and proc.poll() is None:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except Exception:
                try:
                    proc.terminate()
                except Exception:
                    pass
        if job.get("status") == "queued":
            job["status"] = "cancelled"
            job["stage"] = "已取消"
            job["finishedAt"] = time.time()
    return True


# --------------------------------------------------------------------------- #
# HTTP 服务
# --------------------------------------------------------------------------- #

STATE: dict = {}


def origin_allowed(origin: str | None) -> bool:
    if not origin:
        return True  # 非浏览器请求（curl / GM_xmlhttpRequest 有时不带 Origin），仍受 token 保护
    if origin in ALLOWED_ORIGINS:
        return True
    if origin.startswith(ALLOWED_ORIGIN_PREFIXES):
        return True
    if origin.startswith("http://127.0.0.1") or origin.startswith("http://localhost"):
        return True
    return False


def valid_url(url: str) -> bool:
    try:
        p = urlparse(url.strip())
        if p.scheme not in ("http", "https"):
            return False
        host = (p.hostname or "").lower()
        return host in ALLOWED_HOSTS
    except Exception:
        return False


class Handler(BaseHTTPRequestHandler):
    server_version = "XYtdlpBridge/" + VERSION
    protocol_version = "HTTP/1.0"

    # ---- helpers ---------------------------------------------------------- #

    def _cors_headers(self) -> dict:
        origin = self.headers.get("Origin")
        headers = {"Cache-Control": "no-store"}
        if origin and origin_allowed(origin):
            headers["Access-Control-Allow-Origin"] = origin
            headers["Vary"] = "Origin"
            headers["Access-Control-Allow-Headers"] = "Content-Type, X-Bridge-Token"
            headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
            headers["Access-Control-Max-Age"] = "600"
            if self.headers.get("Access-Control-Request-Private-Network", "").lower() == "true":
                headers["Access-Control-Allow-Private-Network"] = "true"
        return headers

    def _send(self, code: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        headers = {"Content-Type": content_type, "Content-Length": str(len(body)), "Cache-Control": "no-store"}
        headers.update(self._cors_headers())
        if extra:
            headers.update(extra)
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, code: int, obj: dict) -> None:
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def _error(self, code: int, message: str) -> None:
        self._json(code, {"ok": False, "error": message})

    def _check_token(self) -> bool:
        token = STATE["cfg"]["token"]
        got = self.headers.get("X-Bridge-Token", "")
        if got and hmac.compare_digest(got, token):
            return True
        return False

    def _read_body(self) -> bytes | None:
        te = (self.headers.get("Transfer-Encoding") or "").lower()
        if "chunked" in te:
            parts: list[bytes] = []
            total = 0
            while True:
                line = self.rfile.readline(65536)
                if not line:
                    break
                try:
                    size = int(line.strip().split(b";")[0], 16)
                except ValueError:
                    break
                if size == 0:
                    self.rfile.readline(65536)
                    break
                total += size
                if total > 1024 * 1024:
                    return None
                parts.append(self.rfile.read(size))
                self.rfile.readline(65536)
            return b"".join(parts)
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if length <= 0 or length > 1024 * 1024:
            return None
        return self.rfile.read(length)

    def _read_json(self) -> dict | None:
        raw = self._read_body()
        if not raw:
            return None
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            return None
        return data if isinstance(data, dict) else None

    # ---- HTTP methods ----------------------------------------------------- #

    def do_OPTIONS(self) -> None:  # noqa: N802
        origin = self.headers.get("Origin")
        if origin and not origin_allowed(origin):
            self._error(403, "origin not allowed")
            return
        self._send(204, b"", "text/plain")

    def do_GET(self) -> None:  # noqa: N802
        origin = self.headers.get("Origin")
        if origin and not origin_allowed(origin):
            self._error(403, "origin not allowed")
            return
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/ping":
            self._json(200, {"ok": True, "app": APP_NAME, "version": VERSION})
            return

        if path in ("/", "/index.html"):
            self._send(200, render_home_page(STATE).encode("utf-8"), "text/html; charset=utf-8")
            return

        if path in ("/x-ytdlp.user.js", "/install.user.js"):
            self._serve_userscript()
            return

        if path == "/client-config":
            # 供从仓库 / 安装页直接安装的油猴脚本首次领取本机令牌与端口。
            # 入口已在 do_GET 顶部做 Origin 白名单校验；非浏览器本地进程本就能读配置文件。
            self._json(200, {
                "ok": True,
                "port": int(STATE["cfg"]["port"]),
                "token": STATE["cfg"]["token"],
            })
            return

        if path == "/favicon.ico":
            self._send(204, b"", "image/x-icon")
            return

        if not self._check_token():
            self._error(401, "缺少或错误的 X-Bridge-Token")
            return

        if path == "/jobs":
            self._json(200, {"ok": True, "jobs": STATE["store"].all_public()})
            return

        if path in ("/job", "/job/"):
            job_id = (qs.get("id") or [""])[0]
            job = STATE["store"].get(job_id)
            if not job:
                self._error(404, "任务不存在")
                return
            self._json(200, {"ok": True, "job": job_public(job)})
            return

        self._error(404, "not found")

    def do_POST(self) -> None:  # noqa: N802
        origin = self.headers.get("Origin")
        if origin and not origin_allowed(origin):
            self._error(403, "origin not allowed")
            return
        if not self._check_token():
            self._error(401, "缺少或错误的 X-Bridge-Token")
            return
        path = urlparse(self.path).path
        data = self._read_json() or {}

        if path == "/download":
            url = str(data.get("url") or "").strip()
            mode = str(data.get("mode") or "video").strip().lower()
            if mode not in ("video", "audio"):
                mode = "video"
            if not valid_url(url):
                self._error(400, "只支持 x.com / twitter.com 的链接")
                return
            store: JobStore = STATE["store"]
            raw_cookies = data.get("cookies")
            cookies = [c for c in raw_cookies[:200] if isinstance(c, dict)] if isinstance(raw_cookies, list) else []
            max_height = None
            if data.get("maxHeight") not in (None, ""):
                try:
                    mh = int(data.get("maxHeight"))
                    if 144 <= mh <= 10000:
                        max_height = mh
                except Exception:
                    max_height = None
            job = store.create(url, mode, cookies, max_height)
            STATE["pool"].submit(job)
            cookie_names = ",".join(sorted({str(c.get("name") or "") for c in cookies if c.get("name")})[:40])
            log("[%s] 新任务: %s (%s, 清晰度上限: %s, 携带 Cookie: %d 个%s)" % (
                job["id"], url, mode, ("%dp" % max_height) if max_height else "最高", len(cookies), (" [" + cookie_names + "]") if cookie_names else ""))
            self._json(200, {"ok": True, "jobId": job["id"], "job": job_public(job)})
            return

        if path == "/formats":
            url = str(data.get("url") or "").strip()
            if not valid_url(url):
                self._error(400, "只支持 x.com / twitter.com 的链接")
                return
            raw_cookies = data.get("cookies")
            cookies = [c for c in raw_cookies[:200] if isinstance(c, dict)] if isinstance(raw_cookies, list) else []
            try:
                info = fetch_formats(url, cookies, STATE["cfg"])
                self._json(200, {"ok": True, **info})
            except Exception as e:
                self._error(502, str(e))
            return

        if path == "/cancel":
            job_id = str(data.get("id") or "")
            job = STATE["store"].get(job_id)
            if not job:
                self._error(404, "任务不存在")
                return
            ok = cancel_job(job)
            self._json(200, {"ok": True, "cancelled": ok, "job": job_public(job)})
            return

        if path == "/reveal":
            job_id = str(data.get("id") or "")
            job = STATE["store"].get(job_id)
            if not job:
                self._error(404, "任务不存在")
                return
            target = job.get("file") or (job.get("files") or [""])[-1]
            if not target or not Path(target).exists():
                self._error(404, "文件不存在")
                return
            try:
                if IS_MAC:
                    subprocess.Popen(["open", "-R", target])
                elif sys.platform.startswith("linux"):
                    subprocess.Popen(["xdg-open", str(Path(target).parent)])
                else:
                    subprocess.Popen(["explorer", "/select,", target])
                self._json(200, {"ok": True})
            except Exception as e:
                self._error(500, "打开文件夹失败: %s" % e)
            return

        if path == "/open-folder":
            out_dir = resolve_out_dir(STATE["cfg"])
            out_dir.mkdir(parents=True, exist_ok=True)
            try:
                if IS_MAC:
                    subprocess.Popen(["open", str(out_dir)])
                elif sys.platform.startswith("linux"):
                    subprocess.Popen(["xdg-open", str(out_dir)])
                else:
                    os.startfile(str(out_dir))  # type: ignore[attr-defined]
                self._json(200, {"ok": True, "outDir": str(out_dir)})
            except Exception as e:
                self._error(500, "打开文件夹失败: %s" % e)
            return

        self._error(404, "not found")

    # ---- userscript ------------------------------------------------------- #

    def _serve_userscript(self) -> None:
        if not USERSCRIPT_FILE.exists():
            self._error(404, "同目录下找不到 x-ytdlp.user.js")
            return
        try:
            text = USERSCRIPT_FILE.read_text(encoding="utf-8")
        except Exception as e:
            self._error(500, "读取脚本失败: %s" % e)
            return
        token = STATE["cfg"]["token"]
        port = int(STATE["cfg"]["port"])
        text = text.replace("__BRIDGE_TOKEN__", token)
        text = re.sub(r"(?:const|let) BRIDGE_PORT = \d+;", "let BRIDGE_PORT = %d;" % port, text, count=1)
        self._send(200, text.encode("utf-8"), "application/javascript; charset=utf-8")

    def log_message(self, fmt: str, *args) -> None:  # 静默默认访问日志
        return


# --------------------------------------------------------------------------- #
# 首页（状态面板）
# --------------------------------------------------------------------------- #

def render_home_page(state: dict) -> str:
    cfg = state["cfg"]
    token = cfg["token"]
    port = cfg["port"]
    ytdlp = state.get("ytdlp") or ""
    ver = state.get("ytdlpVersion") or ""
    out_dir = str(resolve_out_dir(cfg))
    proxy = detect_proxy(cfg) or "（直连）"
    cookie_mode = cfg.get("cookiesFromBrowser") or "（禁用）"
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{APP_TITLE}</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{ margin:0; background:#0f1115; color:#e7e9ea; font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif; }}
  .wrap {{ max-width:860px; margin:0 auto; padding:32px 20px 60px; }}
  h1 {{ font-size:22px; margin:0 0 4px; }}
  .sub {{ color:#8b98a5; margin-bottom:24px; }}
  .card {{ background:#16181c; border:1px solid #2f3336; border-radius:14px; padding:18px 20px; margin-bottom:16px; }}
  .row {{ display:flex; gap:10px; padding:4px 0; }}
  .k {{ color:#8b98a5; width:150px; flex:none; }}
  .v {{ word-break:break-all; }}
  .ok {{ color:#00ba7c; }}
  .bad {{ color:#f4212e; }}
  a.btn {{ display:inline-block; background:#1d9bf0; color:#fff; text-decoration:none; font-weight:600; padding:10px 18px; border-radius:999px; margin-right:10px; }}
  a.btn.alt {{ background:#2f3336; }}
  code {{ background:#1e2126; padding:1px 6px; border-radius:5px; }}
  .job {{ border-top:1px solid #2f3336; padding:10px 0; }}
  .job:first-child {{ border-top:none; }}
  .jt {{ font-weight:600; word-break:break-all; }}
  .jm {{ color:#8b98a5; font-size:12px; margin-top:2px; word-break:break-all; }}
  .bar {{ height:5px; background:#2f3336; border-radius:99px; overflow:hidden; margin-top:6px; }}
  .fill {{ height:100%; background:#1d9bf0; width:0; }}
  .empty {{ color:#8b98a5; }}
</style>
</head>
<body>
<div class="wrap">
  <h1>🎬 {APP_TITLE} <span class="ok" style="font-size:13px">● 运行中</span></h1>
  <div class="sub">版本 {VERSION} · 仅监听本机 127.0.0.1:{port}</div>

  <div class="card">
    <div class="row"><div class="k">第一步：安装油猴脚本</div><div class="v">
      <a class="btn" href="http://127.0.0.1:{port}/x-ytdlp.user.js">安装 / 更新油猴脚本</a>
      <div class="sub" style="margin:8px 0 0">点击后 Tampermonkey 会弹出安装页，点「安装」即可（脚本里已自动带上本机令牌，无需手动复制）。</div>
    </div></div>
    <div class="row"><div class="k">第二步：使用</div><div class="v">打开 <a href="https://x.com/" style="color:#1d9bf0">x.com</a>，带视频的推文操作栏会出现「下载」按钮，点击即可。</div></div>
  </div>

  <div class="card">
    <div class="row"><div class="k">yt-dlp</div><div class="v">{ytdlp or '<span class="bad">未找到</span>'} <span class="ok">{ver}</span></div></div>
    <div class="row"><div class="k">下载目录</div><div class="v">{out_dir}</div></div>
    <div class="row"><div class="k">代理</div><div class="v">{proxy}</div></div>
    <div class="row"><div class="k">画质</div><div class="v">{cfg.get("quality") or "best"}</div></div>
    <div class="row"><div class="k">Cookie 策略</div><div class="v">{cookie_mode}</div></div>
    <div class="row"><div class="k">配置文件</div><div class="v">{CONFIG_FILE}</div></div>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <b>任务列表</b>
      <span><a class="btn alt" style="padding:6px 14px;font-size:13px" href="http://127.0.0.1:{port}/" onclick="return false">自动刷新中</a></span>
    </div>
    <div id="jobs"><div class="empty">加载中…</div></div>
  </div>
</div>
<script>
const TOKEN = {json.dumps(token)};
const BASE = "http://127.0.0.1:{port}";
function fmtBytes(n) {{
  if (n === null || n === undefined) return "";
  const u = ["B","KB","MB","GB"]; let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) {{ v /= 1024; i++; }}
  return v.toFixed(i ? 1 : 0) + " " + u[i];
}}
function fmtTime(s) {{
  if (s === null || s === undefined) return "";
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60), sec = s % 60;
  return String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
}}
function esc(s) {{ return String(s || "").replace(/[&<>"]/g, c => ({{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}}[c])); }}
async function refresh() {{
  try {{
    const r = await fetch(BASE + "/jobs", {{ headers: {{ "X-Bridge-Token": TOKEN }} }});
    const data = await r.json();
    const box = document.getElementById("jobs");
    if (!data.jobs || !data.jobs.length) {{ box.innerHTML = '<div class="empty">还没有任务。去 x.com 点推文上的「下载」按钮吧。</div>'; return; }}
    box.innerHTML = data.jobs.map(j => {{
      let meta = "";
      if (j.status === "running") meta = (j.stage || "下载中") + " " + j.percent.toFixed(1) + "%" + (j.speed ? " · " + fmtBytes(j.speed) + "/s" : "") + (j.eta ? " · 剩 " + fmtTime(j.eta) : "");
      else if (j.status === "done") meta = "已完成 · " + esc(j.file);
      else if (j.status === "error") meta = "失败：" + esc(j.error);
      else if (j.status === "cancelled") meta = "已取消";
      else meta = "排队中";
      return '<div class="job"><div class="jt">' + esc(j.title || j.url) + '</div><div class="jm">' + meta + '</div>' +
        (j.status === "running" ? '<div class="bar"><div class="fill" style="width:' + j.percent + '%"></div></div>' : '') + '</div>';
    }}).join("");
  }} catch (e) {{
    document.getElementById("jobs").innerHTML = '<div class="empty bad">无法连接服务</div>';
  }}
}}
refresh(); setInterval(refresh, 1500);
</script>
</body>
</html>
"""


# --------------------------------------------------------------------------- #
# macOS launchd 后台常驻（可选）
# --------------------------------------------------------------------------- #

SERVICE_LABEL = "com.local.x-ytdlp-bridge"
PLIST_PATH = HOME / "Library" / "LaunchAgents" / (SERVICE_LABEL + ".plist")


def install_service() -> int:
    if not IS_MAC:
        print("开机自启目前只支持 macOS。")
        return 1
    python = sys.executable
    script = str(Path(__file__).resolve())
    plist = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>{SERVICE_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{python}</string>
        <string>{script}</string>
        <string>--no-open</string>
    </array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>StandardOutPath</key><string>{LOG_FILE}</string>
    <key>StandardErrorPath</key><string>{LOG_FILE}</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key><string>{HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>LANG</key><string>en_US.UTF-8</string>
    </dict>
</dict>
</plist>
"""
    try:
        PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
        PLIST_PATH.write_text(plist, encoding="utf-8")
        os.chmod(PLIST_PATH, 0o644)
        uid = os.getuid()
        subprocess.run(["launchctl", "bootout", f"gui/{uid}/{SERVICE_LABEL}"], capture_output=True, text=True)
        time.sleep(0.8)
        r = subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(PLIST_PATH)], capture_output=True, text=True)
        if r.returncode != 0:
            print("launchctl bootstrap 失败:", (r.stderr or r.stdout).strip())
            return 1
        print("已安装并启动后台常驻服务:", SERVICE_LABEL)
        print("  配置文件:", PLIST_PATH)
        print("  状态页: http://127.0.0.1:%d/" % int(load_config()["port"]))
        print("  卸载: python3 \"%s\" --uninstall-service" % script)
        return 0
    except Exception as e:
        print("安装后台服务失败:", e)
        return 1


def uninstall_service() -> int:
    if not IS_MAC:
        print("仅支持 macOS。")
        return 1
    uid = os.getuid()
    subprocess.run(["launchctl", "bootout", f"gui/{uid}/{SERVICE_LABEL}"], capture_output=True, text=True)
    try:
        if PLIST_PATH.exists():
            PLIST_PATH.unlink()
    except Exception as e:
        print("删除 plist 失败:", e)
        return 1
    print("已卸载后台常驻服务:", SERVICE_LABEL)
    return 0


# --------------------------------------------------------------------------- #
# 入口
# --------------------------------------------------------------------------- #

def main() -> int:
    if "--install-service" in sys.argv:
        return install_service()
    if "--uninstall-service" in sys.argv:
        return uninstall_service()
    cfg = load_config()
    port = int(cfg["port"])
    ytdlp = find_ytdlp(cfg)
    store = JobStore()
    STATE.update({"cfg": cfg, "store": store, "ytdlp": ytdlp, "ytdlpVersion": ytdlp_version(ytdlp)})
    STATE["pool"] = WorkerPool(cfg, store)

    server = None
    for attempt in range(3):
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError as e:
            if attempt == 0:
                log("端口 %d 绑定失败: %s" % (port, e))
            time.sleep(0.5)
    if server is None:
        log("无法监听 127.0.0.1:%d（可能已有实例在运行）。" % port)
        return 1

    log("%s v%s 已启动" % (APP_TITLE, VERSION))
    log("  地址: http://127.0.0.1:%d/" % port)
    log("  yt-dlp: %s (%s)" % (ytdlp or "未找到", STATE["ytdlpVersion"] or "?"))
    log("  下载目录: %s" % resolve_out_dir(cfg))
    log("  代理: %s" % (detect_proxy(cfg) or "（直连）"))
    log("  Cookie: %s" % (cfg.get("cookiesFromBrowser") or "（禁用）"))

    if "--no-open" not in sys.argv and IS_MAC:
        try:
            subprocess.Popen(["open", "http://127.0.0.1:%d/" % port])
        except Exception:
            pass

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("收到中断，正在退出…")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())