"""The bare address and missing addresses, served as GitHub Pages would.

    python tests/test_pages.py
"""
import http.server, pathlib, re, subprocess, sys, tempfile, threading

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from run_tests import CHROME  # noqa: E402


class Pages(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        file = ROOT / "docs" / path[len("/IronLog/"):] if path.startswith("/IronLog/") else None
        if file and file.is_dir():
            file = file / "index.html"
        found = bool(file and file.is_file())
        body = (file if found else ROOT / "docs" / "404.html").read_bytes()
        self.send_response(200 if found else 404)
        self.send_header("Content-Type", "text/javascript" if path.endswith(".js") else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def main():
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def show(path, wait=2000):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
            return subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={profile}",
                                   f"--virtual-time-budget={wait}", "--dump-dom", f"http://127.0.0.1:{server.server_port}{path}"],
                                  capture_output=True, text=True, encoding="utf-8", timeout=90).stdout

    title = lambda dom: (re.findall(r'<h1 id="title">([^<]*)', dom) or [""])[0]
    app = lambda dom: 'const CLIENT_MODE = true;' in dom
    checks = {"bare address opens the client app": app(show("/IronLog/"))}
    for path in ("/IronLog/admin", "/IronLog/ADMIN/", "/IronLog/aDmIn/users"):
        checks[path + " is turned away"] = title(show(path)) == "Nice try."
    checks["turned away, then sent to the app"] = app(show("/IronLog/Admin", 9000))
    other = show("/IronLog/nothing-here")
    checks["other missing pages stay neutral"] = title(other) == "Page not found" and 'href="/IronLog/client/"' in other
    server.shutdown()
    for name, ok in checks.items():
        print("pass" if ok else "FAIL", name)
    sys.exit(0 if all(checks.values()) else 1)


if __name__ == "__main__":
    main()
