"""Runs tests/suite.js against both builds in headless Chrome.

    python tests/run_tests.py            both builds
    python tests/run_tests.py --app X    test another copy of iron-log.html
No third-party packages; needs Google Chrome or Edge-compatible Chromium.
"""
import argparse, http.server, json, os, pathlib, shutil, subprocess, sys, tempfile, threading

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import build  # noqa: E402

CHROME = next((p for p in [os.environ.get("CHROME", ""), r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                           shutil.which("chrome") or "", shutil.which("chromium") or ""] if p and os.path.exists(p)), None)
STATE = {"down": False, "portal": False, "release": "", "published": None, "result": None, "done": threading.Event()}
FIXTURE = (ROOT / "tests" / "fixture_list.json").read_bytes().strip()


def with_list(source):
    """The app holding a fixed exercise list, so publishing a change never breaks tests."""
    start = source.index(b"const PUBLISHED = ", source.find(b"/*PUBLISHED-START*/")) + len(b"const PUBLISHED = ")
    end = source.index(b";\n/*PUBLISHED-END*/", start)
    return source[:start] + (STATE["published"] or FIXTURE) + source[end:]


def maybe(source):
    return with_list(source) if b"/*PUBLISHED-START*/" in source else source


def make_handler(site, app_path):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, body, kind="text/html; charset=utf-8", code=200):
            self.send_response(code)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            # The published folders get what GitHub Pages sends; tests swap the others.
            self.send_header("Cache-Control", "max-age=600" if self.path.startswith("/repo/") else "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.path == "/__published":       # a test standing in for an app update
                STATE["published"] = body or None
                return self.send(b"ok", "text/plain")
            STATE["result"] = json.loads(body)
            self.send(b"ok", "text/plain")
            STATE["done"].set()

        def do_GET(self):
            path = self.path.split("?")[0]
            if path.startswith("/__mode/"):
                key, value = path[8:].split("=")
                STATE[key] = value if key == "release" else value == "1"
                return self.send(b"ok", "text/plain")
            if path == "/__test__/run.html":
                return self.send(b'<!DOCTYPE html><meta charset="utf-8"><body><script src="suite.js"></script><script src="suite_library.js"></script><script src="suite_update.js"></script><script>runAll()</script>')
            if path in ("/__test__/suite.js", "/__test__/suite_library.js", "/__test__/suite_update.js"):
                return self.send((ROOT / "tests" / path.split("/")[-1]).read_bytes(), "text/javascript; charset=utf-8")
            if path == "/__test__/list.json":
                return self.send(FIXTURE, "application/json")
            if path.startswith("/repo/"):               # the published folders
                if STATE["down"]:
                    self.close_connection = True
                    return
                file = site / "docs" / path[6:]
                if file.is_dir():
                    file = file / "index.html"
                if not file.is_file():
                    return self.send(b"no", code=404)
                if STATE["portal"] and file.name == "index.html":
                    return self.send(b"<html><body>Sign in to gym wifi</body></html>")
                body = file.read_bytes()
                if STATE["release"] and file.name == "index.html":
                    body = body.replace(b'const APP_VERSION = "', b'const APP_VERSION = "' + STATE["release"].encode())
                kinds = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png",
                         ".webmanifest": "application/manifest+json"}
                return self.send(body, kinds.get(file.suffix, "application/octet-stream"))
            if path == "/app/full.html":
                return self.send(maybe(app_path.read_bytes()))
            if path == "/app/client.html":
                return self.send(maybe(app_path.read_bytes()).replace(build.FLAG, build.ON))
            self.send(b"no", code=404)
    return Handler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default=str(ROOT / "iron-log.html"))
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    if not CHROME:
        sys.exit("Chrome not found. Set CHROME to its full path.")
    failed = 0
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        site = pathlib.Path(tmp) / "site"
        site.mkdir()
        build.build(site)
        # What is committed must be what the source builds.
        if pathlib.Path(args.app).resolve() == ROOT / "iron-log.html":
            stale = [str(p.relative_to(site)) for p in site.rglob("*") if p.is_file()
                     and (not (ROOT / p.relative_to(site)).is_file() or (ROOT / p.relative_to(site)).read_bytes() != p.read_bytes())]
            if stale:
                failed += 1
                print("STALE BUILD - run python tools/build.py:", ", ".join(stale))
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_handler(site, pathlib.Path(args.app)))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for kind in ("full", "client"):
            STATE.update(down=False, portal=False, release="", published=None, result=None)
            STATE["done"].clear()
            url = f"http://127.0.0.1:{server.server_port}/__test__/run.html?build={kind}&only={args.only}"
            chrome = subprocess.Popen([CHROME, "--headless=new", "--disable-gpu", "--no-first-run",
                                       f"--user-data-dir={tmp}/profile-{kind}", url],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            finished = STATE["done"].wait(120)
            chrome.terminate()
            chrome.wait(timeout=20)
            if not finished:
                print(f"{kind}: TIMED OUT")
                failed += 1
                continue
            results = STATE["result"]
            bad = [r for r in results if not r["ok"]]
            failed += len(bad)
            print(f"{kind}: {len(results) - len(bad)}/{len(results)} passed")
            for r in bad:
                print(f"   FAIL {r['name']}: {r['error']}")
        server.shutdown()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
