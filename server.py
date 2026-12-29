"""
DriveFace Studio — Zero-Dependency Local Server + Public Google Drive Proxy

Serves static website files AND provides two read-only endpoints for PUBLIC
Google Drive folders so users can scan & download photos WITHOUT needing a
Google Cloud API Key during local use:

  GET /api/health
  GET /api/drive/folder?id=<folderId>&recursive=1
  GET /api/drive/image?id=<fileId>&mode=scan|full
"""

import html
import json
import mimetypes
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8090"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

DRIVE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{10,120}$")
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

    def log_message(self, format, *args):
        # Keep console logs concise
        path = args[0] if args else ""
        if "/api/drive/image" in str(path):
            return
        super().log_message(format, *args)

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/api/health":
            self.send_json({"ok": True, "mode": "local-proxy"})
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

            # Use fast resized CDN for face scanning; full export for downloading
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
                        # Skip HTML virus-scan warning pages on large files and try next candidate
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


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), DriveFaceHandler)
    print(f"DriveFace Studio server running at http://localhost:{PORT}")
    print("No-API-Key public Google Drive mode: ENABLED")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
        server.server_close()
