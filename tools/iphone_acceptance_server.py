#!/usr/bin/env python3
"""Serve only the disposable iPhone test, behind a private loopback proxy."""
import argparse
import json
import mimetypes
import os
from pathlib import Path
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "/iphone-acceptance/"
FILES = frozenset((
    "private-workout-preview.html", "private-workout-ui.mjs", "private-workout.mjs",
    "encrypted-editor-storage.mjs", "encrypted-editor.mjs", "stage6b-vault-core.mjs",
    "auth-config.js", "iphone-test-signin.html", "iphone-test-signin.mjs",
    "iphone-offline-fallback.js",
))
HOST_PATTERN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.){2}ts\.net")
CSP = ("default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; "
       "connect-src 'self' https://jarhehbbjcehbotfocbd.supabase.co; style-src 'unsafe-inline'; "
       "worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


def handler_for(host, email):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send_content(self, status, body, content_type, head=False):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Robots-Tag", "noindex, nofollow")
            self.end_headers()
            if not head:
                self.wfile.write(body)

        def do_HEAD(self):
            self.do_GET(head=True)

        def do_GET(self, head=False):
            path = urlsplit(self.path).path
            request_host = self.headers.get("Host")
            if path == "/health" and request_host in (f"127.0.0.1:{self.server.server_port}", host):
                self.send_content(200, b"Private iPhone acceptance backend\n", "text/plain", head)
                return
            if request_host != host:
                self.send_content(421, b"Wrong acceptance host\n", "text/plain", head)
                return
            name = path.removeprefix(PREFIX) if path.startswith(PREFIX) else ""
            if name == "iphone-acceptance-config.js":
                config = json.dumps({"origin": f"https://{host}", "email": email})
                body = f"window.LIFT_JOURNAL_IPHONE_TEST = Object.freeze({config});\n".encode()
                kind = "text/javascript"
            elif name in FILES:
                body = (ROOT / name).read_bytes()
                kind = "text/javascript" if name.endswith((".mjs", ".js")) else mimetypes.guess_type(name)[0]
                if name.endswith(".html"):
                    body = body.replace(b'<script src="./auth-config.js">',
                        b'<script src="./iphone-acceptance-config.js"></script>\n<script src="./auth-config.js">')
                if name == "private-workout-preview.html":
                    body = body.replace(b"Fictional localhost preview.", b"Fictional private iPhone acceptance.")
                    body = body.replace(b"./private-preview.html", b"./iphone-test-signin.html")
                    body = body.replace(b' \xc2\xb7 <a href="./encrypted-restore-test.html">Backup recovery rehearsal</a>', b"")
                    body = body.replace(b"style-src 'unsafe-inline'; base-uri", b"style-src 'unsafe-inline'; worker-src 'self'; base-uri")
            else:
                self.send_content(404, b"Route unavailable in this acceptance test\n", "text/plain", head)
                return
            self.send_content(200, body, kind, head)

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="Exact Tailscale Serve MagicDNS hostname")
    parser.add_argument("--port", type=int, default=8765, help="Loopback backend port")
    args = parser.parse_args()
    if not HOST_PATTERN.fullmatch(args.host) or any(len(label) > 63 for label in args.host.split(".")):
        parser.error("use the exact machine.tailnet.ts.net hostname, without scheme or path")
    email = os.environ.get("LJ_IPHONE_TEST_EMAIL", "").strip().lower()
    if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+", email):
        parser.error("set LJ_IPHONE_TEST_EMAIL to the designated fictional test account email")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(args.host, email))
    print(f"Loopback backend: http://127.0.0.1:{server.server_port}/health", flush=True)
    print(f"Private target: https://{args.host}{PREFIX}private-workout-preview.html", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
