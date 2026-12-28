"""Private Compose bridge. Expose only a fresh, operator-generated snapshot."""

import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SOURCE = Path("/snapshot/metrics")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/metrics":
            self.send_error(404)
            return
        try:
            if (
                not SOURCE.is_file()
                or SOURCE.is_symlink()
                or not 0 <= time.time() - SOURCE.stat().st_mtime < 90
            ):
                raise OSError
            payload = SOURCE.read_bytes()
        except OSError:
            self.send_error(503, "No fresh metrics")
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
