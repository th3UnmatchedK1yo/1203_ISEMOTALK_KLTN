"""Offline tests: python3 -m unittest discover -s scripts -p test_release_web.py"""

import fcntl
import hashlib
import io
import socket
import ssl
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

import release_web as web

ASSET = "/assets/index-D7ws98Vv.js"
INDEX = f'<script type="module" crossorigin src="{ASSET}"></script>'
HEALTH = "/api/health"
AUTH = "/api/auth/me"


class ReleaseChecks(unittest.TestCase):
    def setUp(self):
        self.responses = {
            HEALTH: (200, "application/json", '{"status":"ok","service":"isemotalk"}'),
            "/": (200, "text/html", INDEX),
            ASSET: (200, "text/javascript", "x" * 1300),
            AUTH: (401, "application/json", '{"code":"unauthenticated"}'),
        }
        for route in web.SHELLS:
            self.responses[route] = self.responses["/"]
        for page in web.PAGES:
            self.responses[f"/assets/{page}-abc123.js"] = (200, "application/javascript", "export {}")
        self.assets = web.ReleaseAssets(ASSET, {
            key: hashlib.sha256(response[2].encode()).hexdigest()
            for key, response in sorted(self.responses.items()) if key.startswith("/assets/")
        })
        self.paths = []
        test = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                test.paths.append(self.path)
                status, mime, body = test.responses.get(self.path, (404, "text/plain", "missing"))
                self.send_response(status)
                self.send_header("Content-Type", mime)
                if status == 302:
                    self.send_header("Location", "/private?value=DO-NOT-PRINT")
                self.end_headers()
                self.wfile.write(body.encode())

        srv = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=srv.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(srv.shutdown)
        self.base = "http://127.0.0.1:%d" % srv.server_port
        self.out = io.StringIO()
        self.err = io.StringIO()
        for context in (patch.object(web, "ORIGIN", self.base),
                        patch.object(web, "LOCAL", self.base),
                        redirect_stdout(self.out), redirect_stderr(self.err)):
            context.__enter__()
            self.addCleanup(context.__exit__, None, None, None)

    def test_verify_reads_active_release_and_never_redeploys(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "lock").touch()
            active = state / "release-4972d86c-abc123"
            (active / "dist").mkdir(parents=True)
            (active / "dist/index.html").write_text(INDEX)
            (active / "dist/assets").mkdir()
            for url in self.assets.hashes:
                (active / "dist" / url[1:]).write_text(self.responses[url][2])
            props = {"ActiveState": "active", "WorkingDirectory": str(active)}
            with patch.object(web, "STATE", state), patch.object(web, "prop", side_effect=props.get), \
                    patch.object(sys, "argv", ["release_web.py", "verify"]), \
                    patch.object(web, "run", side_effect=AssertionError), \
                    patch.object(web, "deploy", side_effect=AssertionError), \
                    patch.object(web, "rollback", side_effect=AssertionError):
                web.main()
                with (state / "lock").open("rb") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX)
                    with self.assertRaisesRegex(SystemExit, "in progress"):
                        web.main()
        self.assertEqual(self.paths, [HEALTH, *web.SHELLS, *self.assets.hashes, AUTH] * 2)
        self.assertIn("[PASS] Published " + self.base + " 4972d86c", self.out.getvalue())

    def test_stale_shell_or_failed_lazy_module_never_passes(self):
        chunk = "/assets/StudyPage-abc123.js"
        for url, response in (
            ("/study", (200, "text/html", "<html>old</html>")),
            ("/index.html", (200, "text/plain", INDEX)),
            (chunk, (200, "text/html", INDEX)),
            (chunk, (404, "text/plain", "DO-NOT-PRINT")),
            (chunk, (200, "application/javascript", "export {x}")),
        ):
            with self.subTest(url=url), patch.dict(self.responses, {url: response}), patch.object(web.time, "sleep"):
                with self.assertRaisesRegex(SystemExit, "unconfirmed"):
                    web.verify_public("4972d86c", self.assets)
                self.assertIn(url, self.err.getvalue())
                self.assertNotIn("Published", self.out.getvalue())
                self.assertNotIn("DO-NOT-PRINT", self.err.getvalue())

    def test_missing_local_page_rejected_before_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "dist/assets").mkdir(parents=True)
            (root / "dist/index.html").write_text(INDEX)
            (root / "dist" / ASSET[1:]).write_text("export {}")
            with self.assertRaisesRegex(RuntimeError, "StudyPage"):
                web.release_assets(root)

    def test_stale_html_then_correct_release(self):
        self.responses["/"] = (200, "text/html", '<script src="/assets/old.js"></script>')
        def recover(delay):
            self.responses["/"] = (200, "text/html", INDEX)
        with patch.object(web.time, "sleep", side_effect=recover) as sleep:
            web.verify_public("4972d86c", self.assets)
        sleep.assert_called_once_with(2)
        self.assertIn("HTML does not load", self.err.getvalue())
        self.assertIn("[PASS] Published", self.out.getvalue())

    def test_bad_status_stops_without_leaking_headers_or_body(self):
        for status in (302, 403, 429):
            with self.subTest(status=status):
                self.paths.clear()
                self.responses[HEALTH] = (status, "text/html", "DO-NOT-PRINT")
                with patch.object(web.time, "sleep") as sleep:
                    with self.assertRaisesRegex(SystemExit, "unconfirmed"):
                        web.verify_public("4972d86c", self.assets)
                sleep.assert_not_called()
                self.assertEqual(self.paths, [HEALTH])
                self.assertIn(f"/api/health: HTTP {status}", self.err.getvalue())
                self.assertNotIn("DO-NOT-PRINT", self.err.getvalue())
                self.assertNotIn("Published", self.out.getvalue())

    def test_persistent_server_error_stays_failed(self):
        self.responses[ASSET] = (502, "text/html", "DO-NOT-PRINT")
        with patch.object(web.time, "sleep") as sleep:
            with self.assertRaisesRegex(SystemExit, "unconfirmed"):
                web.verify_public("4972d86c", self.assets)
        self.assertEqual(sleep.call_count, 4)
        self.assertIn(ASSET + ": HTTP 502", self.err.getvalue())
        self.assertNotIn("DO-NOT-PRINT", self.err.getvalue())
        self.assertNotIn("Published", self.out.getvalue())

    def test_an_html_fallback_or_wrong_auth_response_cannot_pass(self):
        for path, status, mime, body in (
                (HEALTH, 200, "text/html", "<html>DO-NOT-PRINT</html>"),
                (ASSET, 200, "text/html", "<html>" + "x" * 1200),
                (ASSET, 200, "application/javascript", "x"),
                (AUTH, 200, "application/json", "{}"),
                (AUTH, 401, "application/json", '{"error":"DO-NOT-PRINT"}')):
            with self.subTest(path=path), patch.dict(self.responses, {path: (status, mime, body)}):
                with self.assertRaises(web.ProbeError) as caught:
                    web.verify(self.base, self.assets)
                self.assertIn(path, str(caught.exception))
                self.assertNotIn("DO-NOT-PRINT", str(caught.exception))

    def test_transport_failures_are_identified_without_raw_errors(self):
        for exc, label in ((socket.gaierror, "DNS"), (ssl.SSLError, "TLS"), (TimeoutError, "timeout")):
            with self.subTest(label=label), patch.object(web.HTTP, "open", side_effect=URLError(exc("DO-NOT-PRINT"))):
                with self.assertRaises(web.ProbeError) as caught:
                    web.verify(self.base, self.assets)
                self.assertIn(label, str(caught.exception))
                self.assertNotIn("DO-NOT-PRINT", str(caught.exception))
