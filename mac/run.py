#!/usr/bin/env python3
"""
Live Interpreter — 100% Air-Gapped Offline Launcher for macOS (Apple Silicon)
Uses ONLY Python 3 Standard Library (zero pip install, zero internet, zero .dmg required).

Automatically starts:
1. Bundled llama-server (Apple Metal GPU) with SCB 10X Typhoon 2.1 (4B / 12B) GGUF
2. Local HTTP server (http://localhost:8080) serving Sherpa-ONNX Kroko WASM Web App
   + local /api/offline-translate and /api/offline-summarize endpoints
"""

import atexit
import http.server
import json
import mimetypes
import os
import pathlib
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

ROOT_DIR = pathlib.Path(__file__).resolve().parent
BIN_DIR = ROOT_DIR / "bin"
MODELS_DIR = ROOT_DIR / "models"
WEB_DIR = ROOT_DIR / "web"
LOG_FILE = ROOT_DIR / "llama-server.log"

TRANSLATION_SYSTEM_PROMPT = (
    "คุณคือล่ามแปลภาษาสำหรับการประชุมและวิดีโอ แปลข้อความภาษาอังกฤษเป็นภาษาไทยให้เป็นธรรมชาติ "
    "กระชับ อ่านเข้าใจง่าย คงคำศัพท์เทคนิค IT หรือชื่อเฉพาะภาษาอังกฤษไว้ "
    "และแปลงคำอ่านตัวเลขหรือปี ค.ศ. เป็นตัวเลขอารบิก (เช่น twenty twenty seven -> 2027) "
    "ตอบกลับเฉพาะคำแปลภาษาไทยเท่านั้น ห้ามอธิบายเพิ่มเติม"
)

llama_proc = None
llama_port = 18081
active_model_label = "SCB 10X Typhoon 2.1 (Offline Mac GPU)"


def find_free_port(preferred: int) -> int:
    for port in range(preferred, preferred + 30):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def prepare_macos_binaries() -> None:
    """Clear macOS Finder quarantine xattr & ensure +x permissions without needing sudo."""
    if sys.platform == "darwin":
        subprocess.run(["xattr", "-cr", str(ROOT_DIR)], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    if BIN_DIR.exists():
        for p in BIN_DIR.iterdir():
            if p.is_file() and not p.is_symlink():
                try:
                    p.chmod(p.stat().st_mode | 0o755)
                except OSError:
                    pass


def pick_gguf_model() -> pathlib.Path:
    if not MODELS_DIR.exists():
        raise FileNotFoundError(f"ไม่พบโฟลเดอร์ models ที่ {MODELS_DIR}")
    ggufs = sorted(MODELS_DIR.glob("*.gguf"))
    if not ggufs:
        raise FileNotFoundError(f"ไม่พบไฟล์โมเดล .gguf ใน {MODELS_DIR}")
    # Prefer 12B if user placed one alongside 4B
    for g in ggufs:
        if "12b" in g.name.lower():
            return g
    return ggufs[0]


def start_llama_server(model_path: pathlib.Path, port: int) -> subprocess.Popen:
    llama_bin = BIN_DIR / "llama-server"
    if not llama_bin.exists():
        raise FileNotFoundError(f"ไม่พบไฟล์เอนจิน {llama_bin}")

    env = os.environ.copy()
    env["DYLD_LIBRARY_PATH"] = f"{BIN_DIR}:{env.get('DYLD_LIBRARY_PATH', '')}".rstrip(":")
    env["DYLD_FALLBACK_LIBRARY_PATH"] = f"{BIN_DIR}:{env.get('DYLD_FALLBACK_LIBRARY_PATH', '')}".rstrip(":")

    threads = max(2, min(8, (os.cpu_count() or 4) // 2))
    cmd = [
        str(llama_bin),
        "-m", str(model_path),
        "--host", "127.0.0.1",
        "--port", str(port),
        "-ngl", "99",
        "-c", "16384",
        "-t", str(threads),
    ]

    log_fp = open(LOG_FILE, "w", encoding="utf-8")
    proc = subprocess.Popen(
        cmd,
        cwd=str(BIN_DIR),
        env=env,
        stdout=log_fp,
        stderr=subprocess.STDOUT,
    )
    return proc


def is_llama_ready(port: int) -> bool:
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/health", method="GET")
        with urllib.request.urlopen(req, timeout=1.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def call_llama_chat(messages: list, max_tokens: int = 256, temperature: float = 0.15) -> str:
    payload = json.dumps({
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }).encode("utf-8")

    req = urllib.request.Request(
        f"http://127.0.0.1:{llama_port}/v1/chat/completions",
        data=payload,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        raw = json.loads(resp.read().decode("utf-8"))
        content = (
            raw.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
            .strip()
        )
        # Strip accidental wrapping quotes if any
        if len(content) >= 2 and content[0] == '"' and content[-1] == '"':
            content = content[1:-1].strip()
        return content


class OfflineInterpreterHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **mimetypes.types_map,
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".wasm": "application/wasm",
        ".data": "application/octet-stream",
        ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json",
        ".json": "application/json; charset=utf-8",
    }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, format, *args):
        # Keep terminal clean during 60-minute meetings
        pass

    def _send_json(self, status: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/health"):
            ready = is_llama_ready(llama_port)
            self._send_json(200, {
                "ok": True,
                "offlineBundle": True,
                "llamaReady": ready,
                "modelLabel": active_model_label,
            })
            return
        super().do_GET()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length) if length > 0 else b"{}"
        try:
            data = json.loads(raw_body.decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "Invalid JSON"})
            return

        if self.path.startswith("/api/offline-translate"):
            text = (data.get("text") or "").strip()
            prev = (data.get("previousContext") or "").strip()
            if not text:
                self._send_json(200, {"translatedText": ""})
                return

            if not is_llama_ready(llama_port):
                self._send_json(503, {"error": "Model still loading into Metal GPU"})
                return

            user_prompt = (
                f"บริบทประโยคก่อนหน้า (ห้ามแปลซ้ำ ใช้เพื่อเข้าใจคำสรรพนามเท่านั้น): {prev}\n\n"
                f"แปลประโยคนี้เป็นภาษาไทย: {text}"
                if prev else
                f"แปลประโยคนี้เป็นภาษาไทย: {text}"
            )

            try:
                translated = call_llama_chat(
                    messages=[
                        {"role": "system", "content": TRANSLATION_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                    max_tokens=256,
                    temperature=0.15,
                )
                self._send_json(200, {
                    "translatedText": translated,
                    "engineUsed": active_model_label,
                })
            except Exception as e:
                self._send_json(500, {"error": str(e)})
            return

        if self.path.startswith("/api/offline-summarize"):
            transcript = (data.get("transcript") or "").strip()
            if not transcript:
                self._send_json(400, {"error": "Empty transcript"})
                return

            if not is_llama_ready(llama_port):
                self._send_json(503, {"error": "Model still loading"})
                return

            summary_prompt = (
                "ช่วยสรุปบันทึกการประชุม/วิดีโอต่อไปนี้เป็นภาษาไทยให้อ่านง่าย แบ่งหัวข้อเป็น:\n"
                "1. สรุปภาพรวม (Executive Summary)\n"
                "2. ประเด็นสำคัญ (Key Takeaways)\n"
                "3. สิ่งที่ต้องทำต่อ (Action Items)\n"
                "คงคำศัพท์เทคนิคภาษาอังกฤษที่สำคัญไว้:\n\n"
                f"{transcript}"
            )
            try:
                summary = call_llama_chat(
                    messages=[
                        {"role": "system", "content": "คุณคือผู้ช่วยสรุปการประชุมสายธุรกิจและ IT มืออาชีพ"},
                        {"role": "user", "content": summary_prompt},
                    ],
                    max_tokens=1536,
                    temperature=0.25,
                )
                self._send_json(200, {"summary": summary})
            except Exception as e:
                self._send_json(500, {"error": str(e)})
            return

        self._send_json(404, {"error": "Not found"})


class ThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def open_preferred_browser(url: str):
    time.sleep(1.0)
    if sys.platform == "darwin":
        for app in ("/Applications/Google Chrome.app", "/Applications/Microsoft Edge.app"):
            if os.path.exists(app):
                subprocess.run(["open", "-a", app, url], check=False)
                return
    webbrowser.open(url)


def shutdown_llama():
    global llama_proc
    if llama_proc and llama_proc.poll() is None:
        try:
            llama_proc.terminate()
            llama_proc.wait(timeout=4)
        except Exception:
            try:
                llama_proc.kill()
            except Exception:
                pass
    llama_proc = None


def main():
    global llama_proc, llama_port, active_model_label

    print("==========================================================")
    print("  Live Interpreter — 100% Offline Mac Edition (Typhoon 2.1)")
    print("==========================================================")

    prepare_macos_binaries()
    model_path = pick_gguf_model()
    size_gb = model_path.stat().st_size / (1024 ** 3)
    is_12b = "12b" in model_path.name.lower()
    active_model_label = "Typhoon 2.1 12B (Offline)" if is_12b else "Typhoon 2.1 4B (Offline)"

    llama_port = find_free_port(18081)
    web_port = find_free_port(8080)

    print(f"[1/3] โมเดลแปลภาษา : {model_path.name} ({size_gb:.2f} GB)")
    print(f"[2/3] กำลังปลุกเอนจิน Apple Metal GPU (พอร์ตภายใน 127.0.0.1:{llama_port})...")
    llama_proc = start_llama_server(model_path, llama_port)
    atexit.register(shutdown_llama)

    url = f"http://localhost:{web_port}"
    print(f"[3/3] เปิดหน้าเว็บแอปที่ : {url}")
    print("----------------------------------------------------------")
    print("• ทำงาน Offline ในเครื่อง 100% (ไม่ออกอินเทอร์เน็ต)")
    print("• แนะนำให้ใช้คู่กับ Google Chrome หรือ Microsoft Edge บน Mac")
    print("• กด Ctrl + C ในหน้าต่างนี้เมื่อเลิกใช้งาน เพื่อปิดเอนจิน AI")
    print("----------------------------------------------------------")

    threading.Thread(target=open_preferred_browser, args=(url,), daemon=True).start()

    server = ThreadingHTTPServer(("127.0.0.1", web_port), OfflineInterpreterHandler)

    def handle_sig(signum, frame):
        print("\nกำลังปิดระบบ Live Interpreter Offline...")
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    try:
        server.serve_forever()
    finally:
        server.server_close()
        shutdown_llama()
        print("ปิดระบบเรียบร้อยแล้ว")


if __name__ == "__main__":
    main()

