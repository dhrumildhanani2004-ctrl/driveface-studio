"""
DriveFace Studio — Zero-Dependency Server + Public Google Drive Proxy + Shared Client Store

Serves static website files AND provides:
  - Public Google Drive endpoints (zero Google API Key required):
      GET  /api/health
      GET  /api/drive/folder?id=<folderId>&recursive=1
      GET  /api/drive/image?id=<fileId>&mode=scan|full
  - Shared cross-device client gallery store (syncs across phones & PCs):
      GET    /api/clients
      GET    /api/clients/<id>
      POST   /api/clients
      POST   /api/clients/sync
      PUT    /api/clients/<id>
      DELETE /api/clients/<id>
"""

import html
import json
import mimetypes
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8090"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("DATA_DIR", os.path.join(BASE_DIR, "data"))
CLIENTS_FILE = os.path.join(DATA_DIR, "clients.json")
CLIENTS_LOCK = threading.Lock()
MAX_BODY_BYTES = 1024 * 1024  # 1 MB safety limit

DRIVE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{10,120}$")
CLIENT_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{3,80}$")
ENTRY_RE = re.compile(
    r'id="entry-([a-zA-Z0-9_-]+)".*?<a href="([^"]+)".*?class="flip-entry-title">([^<]+)<',
    re.S,
)

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif", ".avif", ".tif", ".tiff"
}

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"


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
    ext = os.path.splitext((name or "").lower())[1]
    return ext in IMAGE_EXTS


def fetch_url(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(req, timeout=timeout)


def sanitize_client(raw):
    if not isinstance(raw, dict):
        return None
    cid = str(raw.get("id", "")).strip()
    folder_id = str(raw.get("folderId", "")).strip()
    if not CLIENT_ID_RE.match(cid) or not DRIVE_ID_RE.match(folder_id):
        return None
    name = str(raw.get("name", "")).strip()[:120] or "Client Gallery"
    folder_url = str(raw.get("folderUrl", "")).strip()[:500] or f"https://drive.google.com/drive/folders/{folder_id}"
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
        cleaned = []
        for item in data:
            c = sanitize_client(item)
            if c:
                cleaned.append(c)
        cleaned.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
        return cleaned
    except Exception:
        return []


def _write_clients_unlocked(clients):
    os.makedirs(DATA_DIR, exist_ok=True)
    clients.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
    tmp_path = CLIENTS_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(clients, f, ensure_ascii=False, indent=2)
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
            page = resp.read().decode("utf-8", errors="ignore")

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
                            "name": title,
                            "mimeType": guess_image_mime(title),
                            "folderId": fid,
                        }
                    )

    return {"folderId": root_folder_id, "foldersVisited": len(visited), "files": files}


class DriveFaceHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def end_headers(self):
        path = getattr(self, "path", "").split("?", 1)[0].lower()
        if path == "/" or path.endswith((".html", ".js", ".css")):
            self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def log_message(self, format, *args):
        path = args[0] if args else ""
        if "/api/drive/image" in str(path):
            return
        super().log_message(format, *args)

    def send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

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
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/api/health":
            self.send_json({"ok": True, "mode": "local-proxy", "sharedClients": True})
            return

        if parsed.path == "/api/clients":
            with CLIENTS_LOCK:
                clients = _read_clients_unlocked()
            self.send_json({"ok": True, "clients": clients})
            return

        if parsed.path.startswith("/api/clients/"):
            cid = parsed.path[len("/api/clients/"):].strip("/")
            if not CLIENT_ID_RE.match(cid):
                self.send_json({"error": "Invalid client ID."}, 400)
                return
            with CLIENTS_LOCK:
                clients = _read_clients_unlocked()
            match = next((c for c in clients if c["id"] == cid), None)
            if not match:
                self.send_json({"error": "Client gallery not found."}, 404)
                return
            self.send_json({"ok": True, "client": match})
            return

        if parsed.path == "/api/drive/folder":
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
                                'Google Drive me folder sharing "Anyone with the link → Viewer" set karein.'
                            )
                        },
                        e.code,
                    )
                else:
                    self.send_json({"error": f"Google Drive returned HTTP {e.code}."}, 502)
            except Exception as e:
                self.send_json({"error": f"Could not load Drive folder: {e}"}, 502)
            return

        if parsed.path == "/api/drive/image":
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
                    f"https://lh3.googleusercontent.com/d/{file_id}=w960",
                    f"https://drive.google.com/thumbnail?id={file_id}&sz=w960",
                ]

            last_err = None
            for url in candidates:
                try:
                    with fetch_url(url, timeout=25) as resp:
                        ctype = resp.headers.get("Content-Type", "image/jpeg")
                        if "text/html" in ctype.lower():
                            continue
                        data = resp.read()
                        if len(data) < 256:
                            continue
                        self.send_response(200)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(data)))
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.send_header("Cache-Control", "public, max-age=3600")
                        self.end_headers()
                        self.wfile.write(data)
                        return
                except Exception as e:
                    last_err = e

            self.send_json({"error": f"Could not fetch image: {last_err}"}, 502)
            return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path not in ("/api/clients", "/api/clients/sync"):
            self.send_json({"error": "Not found."}, 404)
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

        incoming = [c for c in (sanitize_client(item) for item in incoming_raw) if c]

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
        if not parsed.path.startswith("/api/clients/"):
            self.send_json({"error": "Not found."}, 404)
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
        if not parsed.path.startswith("/api/clients/"):
            self.send_json({"error": "Not found."}, 404)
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
    print(f"DriveFace Studio server running at http://localhost:{PORT}")
    print(f"Shared client store: {CLIENTS_FILE}")
    print("No-API-Key public Google Drive mode: ENABLED")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        server.server_close()
