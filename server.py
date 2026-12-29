"""
DriveFace Studio — Hardened Zero-Dependency Server

Features:
  - Strict static file allowlist (blocks server.py, data/, dotfiles, directory listings)
  - Security headers (CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, X-Robots-Tag)
  - Same-origin API enforcement + per-IP sliding-window rate limiting
  - Optional Admin Password protection via ADMIN_PASSWORD env var (HMAC-SHA256 HttpOnly cookie)
  - Public Google Drive proxy (zero API key required, strict ID & size validation)
  - Shared cross-device client gallery store (DATA_DIR/clients.json, thread-safe atomic writes)
"""

import hashlib
import hmac
import html
import json
import mimetypes
import os
import posixpath
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8090"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(BASE_DIR, "data"))
CLIENTS_FILE = os.path.join(DATA_DIR, "clients.json")
CLIENTS_LOCK = threading.Lock()

# Optional admin password lock (set ADMIN_PASSWORD in Render Environment Variables)
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "").strip()
SESSION_SECRET = (os.environ.get("SESSION_SECRET", "").strip().encode("utf-8")) or secrets.token_bytes(32)
SESSION_COOKIE = "df_admin_session"
SESSION_TTL_SEC = 24 * 60 * 60  # 24 hours

MAX_BODY_BYTES = 512 * 1024       # 512 KB
MAX_IMAGE_BYTES = 25 * 1024 * 1024  # 25 MB
MAX_CLIENTS = 500

DRIVE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{10,120}$")
CLIENT_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{3,80}$")
SAFE_ASSET_RE = re.compile(r"^/(css|js)/[a-zA-Z0-9._-]+\.(css|js)$")
ENTRY_RE = re.compile(
    r'id="entry-([a-zA-Z0-9_-]+)".*?<a href="([^"]+)".*?class="flip-entry-title">([^<]+)<',
    re.S,
)

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif", ".avif", ".tif", ".tiff"
}

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

CSP_HEADER = (
    "default-src 'self'; "
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com https://accounts.google.com; "
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; "
    "font-src 'self' https://fonts.gstatic.com data:; "
    "img-src 'self' data: blob: https://*.googleusercontent.com https://drive.google.com; "
    "connect-src 'self' blob: data: https://cdn.jsdelivr.net https://unpkg.com https://www.googleapis.com https://accounts.google.com https://*.googleusercontent.com; "
    "frame-src https://accounts.google.com; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)

# Sliding-window per-IP rate limiter
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS = defaultdict(deque)


def check_rate_limit(key, max_requests, window_sec=60):
    now = time.monotonic()
    with _RATE_LOCK:
        dq = _RATE_BUCKETS[key]
        cutoff = now - window_sec
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= max_requests:
            return False
        dq.append(now)
        # Occasional cleanup to keep memory tiny
        if len(_RATE_BUCKETS) > 5000:
            stale = [k for k, v in _RATE_BUCKETS.items() if not v or v[-1] < cutoff]
            for k in stale:
                _RATE_BUCKETS.pop(k, None)
        return True


def make_session_token():
    exp = int(time.time()) + SESSION_TTL_SEC
    nonce = secrets.token_hex(12)
    payload = f"{exp}.{nonce}"
    sig = hmac.new(SESSION_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def verify_session_token(token):
    if not token or not isinstance(token, str):
        return False
    parts = token.split(".")
    if len(parts) != 3:
        return False
    exp_s, nonce, sig = parts
    try:
        exp = int(exp_s)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    payload = f"{exp_s}.{nonce}"
    expected = hmac.new(SESSION_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def guess_image_mime(name):
    ext = os.path.splitext(name.lower())[1]
    if ext in {".jpg", ".jpeg"}:
        return "image/jpeg"
    if ext == ".png":
        return "image/png"
    if ext == ".webp":
        return "image/webp"
    if ext == ".gif":
        return "image/gif"
    if ext == ".avif":
        return "image/avif"
    guessed, _ = mimetypes.guess_type(name)
    return guessed or "image/jpeg"


def is_image_name(name):
    return os.path.splitext((name or "").lower())[1] in IMAGE_EXTS


def fetch_url(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def sanitize_url(url, fallback):
    s = str(url or "").strip()[:500]
    if s.startswith("https://") or s.startswith("http://"):
        return s
    return fallback


def sanitize_client(raw):
    if not isinstance(raw, dict):
        return None
    cid = str(raw.get("id", "")).strip()
    folder_id = str(raw.get("folderId", "")).strip()
    if not CLIENT_ID_RE.match(cid) or not DRIVE_ID_RE.match(folder_id):
        return None
    name = str(raw.get("name", "")).strip()[:120] or "Client Gallery"
    default_url = f"https://drive.google.com/drive/folders/{folder_id}"
    folder_url = sanitize_url(raw.get("folderUrl"), default_url)
    date_note = str(raw.get("dateNote", "")).strip()[:120]
    recursive = raw.get("recursive", True) is not False
    try:
        created_at = int(raw.get("createdAt") or int(time.time() * 1000))
    except (TypeError, ValueError):
        created_at = int(time.time() * 1000)
    return {
        "id": cid,
        "name": name,
        "folderId": folder_id,
        "folderUrl": folder_url,
        "dateNote": date_note,
        "recursive": recursive,
        "createdAt": created_at,
    }


def _read_clients_unlocked():
    if not os.path.exists(CLIENTS_FILE):
        return []
    try:
        with open(CLIENTS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, list):
            return []
        cleaned = [c for c in (sanitize_client(item) for item in data) if c]
        cleaned.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
        return cleaned[:MAX_CLIENTS]
    except Exception:
        return []


def _write_clients_unlocked(clients):
    os.makedirs(DATA_DIR, exist_ok=True)
    clients.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
    trimmed = clients[:MAX_CLIENTS]
    tmp_path = CLIENTS_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(trimmed, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, CLIENTS_FILE)


def crawl_public_folder(root_folder_id, recursive=True, max_folders=50):
    queue = [root_folder_id]
    visited = {root_folder_id}
    files = []
    seen_files = set()

    while queue and len(visited) <= max_folders:
        fid = queue.pop(0)
        url = f"https://drive.google.com/embeddedfolderview?id={fid}#list"
        with fetch_url(url, timeout=20) as resp:
            page = resp.read(5 * 1024 * 1024).decode("utf-8", errors="ignore")

        for entry_id, href, raw_title in ENTRY_RE.findall(page):
            title = html.unescape(raw_title).strip()
            if "/folders/" in href:
                if recursive and entry_id not in visited and DRIVE_ID_RE.match(entry_id):
                    visited.add(entry_id)
                    queue.append(entry_id)
            else:
                if entry_id not in seen_files and is_image_name(title):
                    seen_files.add(entry_id)
                    files.append(
                        {
                            "id": entry_id,
                            "name": title[:200],
                            "mimeType": guess_image_mime(title),
                            "folderId": fid,
                        }
                    )

    return {"folderId": root_folder_id, "foldersVisited": len(visited), "files": files}


class DriveFaceHandler(SimpleHTTPRequestHandler):
    server_version = "DriveFace"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def client_ip(self):
        fwd = self.headers.get("X-Forwarded-For", "")
        if fwd:
            return fwd.split(",", 1)[0].strip()[:64]
        return (self.client_address[0] if self.client_address else "unknown")[:64]

    def is_https(self):
        proto = self.headers.get("X-Forwarded-Proto", "").lower()
        return proto == "https"

    def is_admin_authenticated(self):
        if not ADMIN_PASSWORD:
            return True
        raw_cookie = self.headers.get("Cookie", "")
        if raw_cookie:
            try:
                c = SimpleCookie()
                c.load(raw_cookie)
                if SESSION_COOKIE in c and verify_session_token(c[SESSION_COOKIE].value):
                    return True
            except Exception:
                pass
        return False

    def is_same_origin(self):
        origin = self.headers.get("Origin", "")
        if not origin:
            return True
        host = (self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or "").lower()
        parsed_origin = urllib.parse.urlparse(origin)
        return bool(host and parsed_origin.netloc.lower() == host)

    def list_directory(self, path):
        self.send_error(403, "Forbidden")
        return None

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.send_header("Content-Security-Policy", CSP_HEADER)
        if self.is_https():
            self.send_header("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        path = getattr(self, "path", "").split("?", 1)[0].lower()
        if path == "/" or path.endswith((".html", ".js", ".css")):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def log_message(self, format, *args):
        path = args[0] if args else ""
        if "/api/drive/image" in str(path):
            return
        super().log_message(format, *args)

    def send_json(self, payload, status=200, extra_headers=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def require_admin(self):
        if not self.is_admin_authenticated():
            self.send_json({"error": "Admin sign-in required."}, 401)
            return False
        if not self.is_same_origin():
            self.send_json({"error": "Cross-origin request blocked."}, 403)
            return False
        return True

    def read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None, "Invalid Content-Length header."
        if length < 0 or length > MAX_BODY_BYTES:
            return None, "Request payload too large."
        if length == 0:
            return {}, None
        try:
            raw = self.rfile.read(length)
            return json.loads(raw.decode("utf-8")), None
        except Exception:
            return None, "Invalid JSON body."

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        raw_path = urllib.parse.unquote(parsed.path)
        clean_path = posixpath.normpath(raw_path)
        if not clean_path.startswith("/"):
            clean_path = "/" + clean_path
        qs = urllib.parse.parse_qs(parsed.query)
        ip = self.client_ip()

        if clean_path == "/api/health":
            self.send_json({
                "ok": True,
                "mode": "local-proxy",
                "sharedClients": True,
                "authRequired": bool(ADMIN_PASSWORD),
            })
            return

        if clean_path == "/api/auth/status":
            self.send_json({
                "authRequired": bool(ADMIN_PASSWORD),
                "authenticated": self.is_admin_authenticated(),
            })
            return

        if clean_path == "/api/clients":
            if not self.require_admin():
                return
            with CLIENTS_LOCK:
                clients = _read_clients_unlocked()
            self.send_json({"ok": True, "clients": clients})
            return

        if clean_path.startswith("/api/clients/"):
            # Individual gallery lookup stays accessible so isolated client links work without login
            cid = clean_path[len("/api/clients/"):].strip("/")
            if not CLIENT_ID_RE.match(cid):
                self.send_json({"error": "Invalid client ID."}, 400)
                return
            if not check_rate_limit(f"cid:{ip}", 60, 60):
                self.send_json({"error": "Too many requests. Please slow down."}, 429)
                return
            with CLIENTS_LOCK:
                clients = _read_clients_unlocked()
            match = next((c for c in clients if c["id"] == cid), None)
            if not match:
                self.send_json({"error": "Client gallery not found."}, 404)
                return
            self.send_json({"ok": True, "client": match})
            return

        if clean_path == "/api/drive/folder":
            if not check_rate_limit(f"folder:{ip}", 20, 60):
                self.send_json({"error": "Too many folder requests. Please wait a moment."}, 429)
                return
            folder_id = (qs.get("id", [""])[0] or "").strip()
            recursive = qs.get("recursive", ["1"])[0] != "0"
            if not DRIVE_ID_RE.match(folder_id):
                self.send_json({"error": "Invalid Google Drive folder ID."}, 400)
                return
            try:
                result = crawl_public_folder(folder_id, recursive=recursive)
                self.send_json(result)
            except urllib.error.HTTPError as e:
                if e.code in (403, 404):
                    self.send_json(
                        {
                            "error": (
                                f"Drive folder access failed ({e.code}). "
                                'Set Google Drive folder sharing to "Anyone with the link → Viewer".'
                            )
                        },
                        e.code,
                    )
                else:
                    self.send_json({"error": f"Google Drive returned HTTP {e.code}."}, 502)
            except Exception as e:
                self.send_json({"error": f"Could not load Drive folder: {e}"}, 502)
            return

        if clean_path == "/api/drive/image":
            if not check_rate_limit(f"img:{ip}", 600, 60):
                self.send_json({"error": "Too many image requests. Please wait a moment."}, 429)
                return
            file_id = (qs.get("id", [""])[0] or "").strip()
            mode = (qs.get("mode", ["scan"])[0] or "scan").strip()
            if not DRIVE_ID_RE.match(file_id):
                self.send_json({"error": "Invalid Google Drive file ID."}, 400)
                return

            if mode == "full":
                candidates = [
                    f"https://drive.google.com/uc?export=download&id={file_id}",
                    f"https://lh3.googleusercontent.com/d/{file_id}=s0",
                    f"https://lh3.googleusercontent.com/d/{file_id}=w2400",
                ]
            else:
                candidates = [
                    f"https://lh3.googleusercontent.com/d/{file_id}=w1280",
                    f"https://drive.google.com/thumbnail?id={file_id}&sz=w1280",
                ]

            last_err = None
            for url in candidates:
                try:
                    with fetch_url(url, timeout=25) as resp:
                        ctype = resp.headers.get("Content-Type", "image/jpeg")
                        if "text/html" in ctype.lower():
                            continue
                        data = resp.read(MAX_IMAGE_BYTES + 1)
                        if len(data) < 256 or len(data) > MAX_IMAGE_BYTES:
                            continue
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(data)))
                        self.send_header("Cache-Control", "public, max-age=3600")
                        self.end_headers()
                        self.wfile.write(data)
                        return
                except Exception as e:
                    last_err = e

            self.send_json({"error": f"Could not fetch image: {last_err}"}, 502)
            return

        # Strict static file allowlist — NEVER expose server.py, data/, configs, or directory listings
        if clean_path in ("/", "/index.html", "/favicon.ico"):
            return super().do_GET()
        if SAFE_ASSET_RE.match(clean_path) and ".." not in raw_path and "/." not in raw_path:
            return super().do_GET()

        self.send_error(403, "Forbidden")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        ip = self.client_ip()

        if parsed.path == "/api/auth/login":
            if not check_rate_limit(f"login:{ip}", 8, 60):
                self.send_json({"error": "Too many login attempts. Please wait 1 minute."}, 429)
                return
            if not self.is_same_origin():
                self.send_json({"error": "Cross-origin request blocked."}, 403)
                return
            if not ADMIN_PASSWORD:
                self.send_json({"ok": True, "authRequired": False})
                return
            body, err = self.read_json_body()
            if err:
                self.send_json({"error": err}, 400)
                return
            pw = str(body.get("password", ""))
            if not hmac.compare_digest(pw, ADMIN_PASSWORD):
                self.send_json({"error": "Incorrect password."}, 401)
                return
            token = make_session_token()
            secure_attr = "; Secure" if self.is_https() else ""
            cookie = f"{SESSION_COOKIE}={token}; Path=/; Max-Age={SESSION_TTL_SEC}; HttpOnly; SameSite=Lax{secure_attr}"
            self.send_json({"ok": True, "authenticated": True}, extra_headers=[("Set-Cookie", cookie)])
            return

        if parsed.path == "/api/auth/logout":
            secure_attr = "; Secure" if self.is_https() else ""
            cookie = f"{SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{secure_attr}"
            self.send_json({"ok": True}, extra_headers=[("Set-Cookie", cookie)])
            return

        if parsed.path not in ("/api/clients", "/api/clients/sync"):
            self.send_json({"error": "Not found."}, 404)
            return

        if not self.require_admin():
            return
        if not check_rate_limit(f"write:{ip}", 30, 60):
            self.send_json({"error": "Too many changes. Please slow down."}, 429)
            return

        body, err = self.read_json_body()
        if err:
            self.send_json({"error": err}, 400)
            return

        if isinstance(body, dict) and "clients" in body and isinstance(body["clients"], list):
            incoming_raw = body["clients"]
        elif isinstance(body, dict) and "client" in body and isinstance(body["client"], dict):
            incoming_raw = [body["client"]]
        elif isinstance(body, dict) and body.get("id") and body.get("folderId"):
            incoming_raw = [body]
        elif isinstance(body, list):
            incoming_raw = body
        else:
            incoming_raw = []

        incoming = [c for c in (sanitize_client(item) for item in incoming_raw[:MAX_CLIENTS]) if c]

        with CLIENTS_LOCK:
            existing = _read_clients_unlocked()
            by_id = {c["id"]: c for c in existing}
            seen_folder_name = {(c["folderId"], c["name"].lower()) for c in existing}
            changed = False

            if parsed.path == "/api/clients/sync":
                for item in incoming:
                    sig = (item["folderId"], item["name"].lower())
                    if item["id"] not in by_id and sig not in seen_folder_name:
                        existing.append(item)
                        by_id[item["id"]] = item
                        seen_folder_name.add(sig)
                        changed = True
            else:
                if not incoming:
                    self.send_json({"error": "No valid client records provided."}, 400)
                    return
                for item in incoming:
                    if item["id"] in by_id:
                        for i, cur in enumerate(existing):
                            if cur["id"] == item["id"]:
                                item["createdAt"] = cur.get("createdAt", item["createdAt"])
                                existing[i] = item
                                break
                    else:
                        existing.append(item)
                    by_id[item["id"]] = item
                    changed = True

            if changed:
                _write_clients_unlocked(existing)
            existing.sort(key=lambda x: x.get("createdAt", 0), reverse=True)

        self.send_json({"ok": True, "clients": existing}, 200 if parsed.path.endswith("/sync") else 201)

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        ip = self.client_ip()
        if not parsed.path.startswith("/api/clients/"):
            self.send_json({"error": "Not found."}, 404)
            return
        if not self.require_admin():
            return
        if not check_rate_limit(f"write:{ip}", 30, 60):
            self.send_json({"error": "Too many changes. Please slow down."}, 429)
            return

        cid = parsed.path[len("/api/clients/"):].strip("/")
        if not CLIENT_ID_RE.match(cid):
            self.send_json({"error": "Invalid client ID."}, 400)
            return

        body, err = self.read_json_body()
        if err:
            self.send_json({"error": err}, 400)
            return

        body["id"] = cid
        updated = sanitize_client(body)
        if not updated:
            self.send_json({"error": "Invalid client fields."}, 400)
            return

        with CLIENTS_LOCK:
            existing = _read_clients_unlocked()
            found = False
            for i, cur in enumerate(existing):
                if cur["id"] == cid:
                    updated["createdAt"] = cur.get("createdAt", updated["createdAt"])
                    existing[i] = updated
                    found = True
                    break
            if not found:
                existing.append(updated)
            _write_clients_unlocked(existing)
            existing.sort(key=lambda x: x.get("createdAt", 0), reverse=True)

        self.send_json({"ok": True, "clients": existing})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        ip = self.client_ip()
        if not parsed.path.startswith("/api/clients/"):
            self.send_json({"error": "Not found."}, 404)
            return
        if not self.require_admin():
            return
        if not check_rate_limit(f"write:{ip}", 30, 60):
            self.send_json({"error": "Too many changes. Please slow down."}, 429)
            return

        cid = parsed.path[len("/api/clients/"):].strip("/")
        if not CLIENT_ID_RE.match(cid):
            self.send_json({"error": "Invalid client ID."}, 400)
            return

        with CLIENTS_LOCK:
            existing = _read_clients_unlocked()
            next_list = [c for c in existing if c["id"] != cid]
            if len(next_list) != len(existing):
                _write_clients_unlocked(next_list)

        self.send_json({"ok": True, "clients": next_list})


if __name__ == "__main__":
    os.makedirs(DATA_DIR, exist_ok=True)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), DriveFaceHandler)
    mode_lbl = "PROTECTED (ADMIN_PASSWORD)" if ADMIN_PASSWORD else "OPEN (set ADMIN_PASSWORD env var to lock dashboard)"
    print(f"DriveFace Studio hardened server running on port {PORT}")
    print(f"Admin Dashboard Auth: {mode_lbl}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        server.server_close()
