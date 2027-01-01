"""Release Studio on the existing FTISU user service. Leaves AI and tunnel running."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import signal
import socket
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import time
from contextlib import closing
from dataclasses import dataclass
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

HOME = Path.home()
ROOT = Path(__file__).resolve().parents[1]
STATE = HOME / ".local/share/isemotalk-web"
DATA = HOME / "isemotalk-prod-data"
UNIT = "isemotalk-web.service"
DROP = HOME / ".config/systemd/user" / (UNIT + ".d") / "90-studio.conf"
NODE = HOME / ".local/isemotalk-node-24.24.0"
SHA = "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"
ORIGIN = "https://isemotalk.app"
LOCAL = "http://127.0.0.1:18301"
MARK = "# Managed by ISEmoTalk release_web.py\n"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        # Every release URL must work as-is. Never visit or log a redirect target.
        return None


HTTP = build_opener(ProxyHandler({}), NoRedirect())
ENTRY = re.compile(r"""<script\b[^>]*?\ssrc=["'](/assets/[A-Za-z0-9_.-]+\.js)["']""", re.I)


class ProbeError(RuntimeError):
    def __init__(self, message, retry=True):
        super().__init__(message)
        self.retry = retry


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def read(*args):
    return subprocess.check_output(args, text=True).strip()


def ctl(*args):
    run("systemctl", "--user", *args, timeout=100)


def prop(field):
    return read("systemctl", "--user", "show", UNIT, "-p", field, "--value")


def get(base, path, status=200, accept="application/json"):
    url = base + path
    request = Request(url, headers={"Accept": accept, "User-Agent": "ISEmoTalk-Release/1.0"})
    try:
        try:
            res = HTTP.open(request, timeout=6)
        except HTTPError as exc:
            res = exc  # The signed-out auth check expects HTTP 401.
        with res:
            if res.status != status or res.url != url:
                raise ProbeError(f"{path}: HTTP {res.status}, expected {status}",
                                 retry=res.status >= 500 or res.status == 404)
            if path.startswith("/assets/") and res.headers.get_content_type() not in (
                    "application/javascript", "text/javascript"):
                raise ProbeError(f"{path}: expected JavaScript")
            if accept == "text/html" and res.headers.get_content_type() != "text/html":
                raise ProbeError(f"{path}: expected HTML")
            return res.read(4_000_000)
    except (OSError, HTTPException) as exc:
        reason = exc.reason if isinstance(exc, URLError) else exc
        # Do not print response bodies, headers, redirects or raw network errors.
        if isinstance(reason, socket.gaierror):
            kind = "DNS lookup failed"
        elif isinstance(reason, ssl.SSLError):
            kind = "TLS handshake or certificate verification failed"
        elif isinstance(reason, TimeoutError):
            kind = "timeout"
        else:
            kind = type(reason).__name__
        raise ProbeError(f"{path}: {kind}") from None


def json_probe(base, path, status=200):
    try:
        payload = json.loads(get(base, path, status))
    except (ValueError, RecursionError):
        raise ProbeError(f"{path}: HTTP {status}, invalid JSON") from None
    if not isinstance(payload, dict):
        raise ProbeError(f"{path}: expected JSON object")
    return payload


# Vite emits one lazy module per page. Check the built release on disk
# (including older releases without a manifest), never URLs supplied by a proxy.
PAGES = ("StudyPage", "LivePage", "ComparePage", "CallsPage", "CallReviewPage", "AnalyticsPage")
SHELLS = ("/", "/index.html", "/study", "/live", "/compare", "/calls", "/analytics")


@dataclass(frozen=True)
class ReleaseAssets:
    entry: str
    hashes: dict[str, str]


def release_assets(release):
    match = ENTRY.search((release / "dist/index.html").read_text(encoding="utf-8"))
    require(match, "Cannot identify JS entry in dist/index.html")
    entry = match.group(1)
    hashes = {}
    for js in sorted((release / "dist/assets").glob("*.js")):
        require(re.fullmatch(r"[A-Za-z0-9_.-]+[.]js", js.name), "Unexpected JS filename")
        body = js.read_bytes()
        require(0 < len(body) < 4_000_000, f"Invalid JS size for {js.name}")
        hashes["/assets/" + js.name] = hashlib.sha256(body).hexdigest()
    require(entry in hashes, "Missing local JS entry")
    for page in PAGES:
        require(any(key.startswith("/assets/" + page + "-") for key in hashes),
                f"Missing local chunk for {page}")
    return ReleaseAssets(entry, hashes)


def verify(base, asset=None):
    if json_probe(base, "/api/health").get("status") != "ok":
        raise ProbeError("/api/health: API is not ready")
    if asset:
        for path in SHELLS:
            html = get(base, path, accept="text/html").decode("utf-8", "replace")
            if asset.entry not in ENTRY.findall(html):
                raise ProbeError(f"{path}: HTML does not load {asset.entry}")
        for path, expected in asset.hashes.items():
            body = get(base, path, accept="*/*")
            if hashlib.sha256(body).hexdigest() != expected:
                raise ProbeError(f"{path}: JavaScript differs from release")
        if json_probe(base, "/api/auth/me", 401).get("code") != "unauthenticated":
            raise ProbeError("/api/auth/me: unexpected 401 response", retry=False)


def verify_public(sha, asset):
    for attempt, delay in enumerate((2, 4, 8, 12, 0), 1):
        try:
            verify(ORIGIN, asset)
        except ProbeError as exc:
            print(f"[WARN] Public check {attempt}: {exc}", file=sys.stderr)
            if not delay or not exc.retry:
                raise SystemExit("[FAIL] Local release healthy. Public version unconfirmed. "
                                 "Retry without redeploy: python3 -u scripts/release_web.py verify") from None
            time.sleep(delay)
        else:
            print("[PASS] Published", ORIGIN, sha[:8])
            return


def verify_active():
    # Use the running release, even when main has advanced since the switch.
    require(prop("ActiveState") == "active", "Web service is not active")
    release = Path(prop("WorkingDirectory"))
    match = re.fullmatch(r"release-([0-9a-f]{8})-[A-Za-z0-9_-]+", release.name)
    require(release.parent == STATE and match, "Expected a managed Studio release")
    asset = release_assets(release)
    verify(LOCAL, asset)
    sha = match.group(1)
    print("[PASS] Local web", sha, asset.entry, len(asset.hashes), "JS files")
    verify_public(sha, asset)


def wait_web(base, asset, proc=None):
    for i in range(50):
        if proc is not None:
            require(proc.poll() is None, "Candidate stopped during preflight")
        try:
            verify(base, asset)
            return
        except (OSError, ValueError, RuntimeError, KeyError):
            if i == 49:
                raise
            time.sleep(0.5)


def runtime():
    if not (NODE / "bin/node").is_file():
        require(platform.machine() == "x86_64", "This Node archive is for Linux x64")
        with tempfile.TemporaryDirectory(dir=STATE) as tmp:
            archive = Path(tmp) / "node.tar.xz"
            run("curl", "-fsSL", "--retry", "2", "-o", archive,
                "https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz")
            require(hashlib.sha256(archive.read_bytes()).hexdigest() == SHA, "Node checksum failed")
            NODE.mkdir(parents=True, exist_ok=True)
            run("tar", "-xJf", archive, "--strip-components=1", "-C", NODE)
    require(read(NODE / "bin/node", "-v") == "v24.24.0", "Unexpected Node version")
    os.environ["PATH"] = str(NODE / "bin") + ":" + os.environ["PATH"]


def snapshot(target):
    source = DATA / "isemotalk.db"
    require(source.is_file() and source.stat().st_size, "Production DB missing")
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src:
        with closing(sqlite3.connect(target)) as dst:
            src.backup(dst)
            require(dst.execute("PRAGMA quick_check").fetchone() == ("ok",), "Bad backup")
            require(dst.execute("SELECT count(*) FROM users").fetchone()[0] >= 2, "Missing users")
            busy = dst.execute("SELECT 1 FROM calls WHERE status IN ('queued','processing') LIMIT 1").fetchone()
            require(not busy, "Wait for the current jobs to finish and retry")


def preflight(release, asset):
    with tempfile.TemporaryDirectory(dir=STATE) as tmp, socket.socket() as sock:
        snapshot(Path(tmp) / "isemotalk.db")
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        with subprocess.Popen(["/bin/bash", "scripts/serve-studio.sh", "preflight", tmp, str(port)],
                              cwd=release) as proc:
            try:
                wait_web(f"http://127.0.0.1:{port}", asset, proc)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(10)
                    except subprocess.TimeoutExpired:
                        proc.kill()
    print("[PASS] Worker health, DB copy, web, JS and auth guard")


def switch(content):
    if content is None:
        DROP.unlink(missing_ok=True)
    else:
        require(content.startswith(MARK), "Not a Studio drop-in")
        DROP.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=DROP.parent, delete=False) as tmp:
            tmp.write(content)
        os.replace(tmp.name, DROP)
    ctl("daemon-reload")


def rollback(old):
    switch(old)
    ctl("restart", UNIT)
    wait_web(LOCAL, None)
    print("[ROLLBACK] Previous web service is responding. Live data retained.")


def deploy(old):
    require(read("git", "branch", "--show-current") == "main", "Run from main")
    sha = read("git", "rev-parse", "HEAD")
    require(sha == read("git", "rev-parse", "origin/main"), "Pull main first")
    require(not read("git", "status", "--porcelain", "--untracked-files=no"), "Tracked files changed")
    require(re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(HOME)), "Unsupported home path")
    require(prop("ActiveState") == "active", "Existing service is not active")
    current = Path(prop("WorkingDirectory"))
    require(current == HOME / "1203_ISEMOTALK_KLTN" or
            (old and current.parent == STATE), "Unexpected active directory")
    verify(LOCAL)
    runtime()
    release = Path(tempfile.mkdtemp(prefix=f"release-{sha[:8]}-", dir=STATE))
    print("Release", release)
    with tempfile.TemporaryFile() as buf:
        run("git", "archive", sha, stdout=buf)
        buf.seek(0)
        run("tar", "-xf", "-", "-C", release, stdin=buf)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ISEMO_", "INFERENCE_", "VITE_", "NODE_"))}
    env.update(npm_config_nodedir=str(NODE), OMP_NUM_THREADS="1", RAYON_NUM_THREADS="2")
    run("npm", "ci", "--include=dev", "--no-audit", "--no-fund", env=env, cwd=release)
    run("npm", "run", "check", env=env, cwd=release)
    asset = release_assets(release)
    preflight(release, asset)
    backup = Path(tempfile.mkdtemp(prefix="backup-", dir=STATE))
    if old is not None:
        (backup / "previous.conf").write_text(old)
    print("Backup", backup)
    # Keep recordings and operator configuration outside the code checkout.
    if (DATA / "uploads").is_dir():
        run("cp", "-a", "--reflink=auto", DATA / "uploads", backup / "uploads")
    new = MARK + f"[Service]\nWorkingDirectory={release}\nExecStart=\nExecStart=/bin/bash {release}/scripts/serve-studio.sh\n"
    require(prop("ActiveState") == "active" and Path(prop("WorkingDirectory")) == current, "Service changed")
    require((DROP.read_text() if DROP.exists() else None) == old, "Drop-in changed")
    try:
        ctl("stop", UNIT)
        snapshot(backup / "isemotalk.db")
        if (DATA / "uploads").is_dir():
            run("cp", "-au", "--reflink=auto", str(DATA / "uploads") + "/.", backup / "uploads")
        switch(new)
        ctl("start", UNIT)
        wait_web(LOCAL, asset)
        require(Path(prop("WorkingDirectory")) == release, "Unexpected working directory")
        (backup / "deployed.conf").write_text(new)
        (STATE / "last-backup").write_text(backup.name)
    except BaseException:
        rollback(old)
        raise
    print("[PASS] Local web", sha[:8], asset.entry, len(asset.hashes), "JS files")
    print("[INFO] To undo the web switch: python3 scripts/release_web.py rollback")
    verify_public(sha, asset)


def main():
    os.umask(0o077)
    if sys.argv[1:] == ["verify"]:
        try:
            with (STATE / "lock").open("rb") as lock:
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
                verify_active()
        except BlockingIOError:
            sys.exit("[FAIL] Release operation in progress. Retry verification later.")
        except RuntimeError as exc:
            sys.exit(f"[FAIL] Local check: {exc}")
        except (OSError, subprocess.SubprocessError) as exc:
            sys.exit(f"[FAIL] Cannot inspect active release ({type(exc).__name__})")
        return
    os.chdir(ROOT)
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    require(STATE.stat().st_uid == os.getuid() and not STATE.stat().st_mode & 0o077, "Private state directory required")
    with (STATE / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        old = DROP.read_text() if DROP.exists() else None
        require(old is None or old.startswith(MARK), "Existing unrelated drop-in")
        if sys.argv[1:] == ["rollback"]:
            previous = STATE / (STATE / "last-backup").read_text()
            require(previous.parent == STATE and old == (previous / "deployed.conf").read_text(),
                    "Service changed since deployment")
            path = previous / "previous.conf"
            rollback(path.read_text() if path.exists() else None)
        elif sys.argv[1:] == ["deploy"]:
            deploy(old)
        else:
            sys.exit("Usage: python3 -u scripts/release_web.py deploy|verify|rollback")


def interrupted(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGHUP, interrupted)
    main()
