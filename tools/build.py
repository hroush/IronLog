"""Builds the client copy and the two folders that get published.

Run from anywhere:  python tools/build.py
Edit iron-log.html only; everything this writes is generated.
"""
import json
import pathlib
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
FLAG = b"const CLIENT_MODE = false;"
ON = b"const CLIENT_MODE = true;"
ICONS = ["icon-192.png", "icon-512.png", "maskable-512.png", "apple-touch-icon.png"]
APPS = {"client": "Iron Log", "trainer": "Iron Log Trainer"}


def manifest(name):
    return json.dumps({
        "name": name, "short_name": name, "start_url": "./", "scope": "./",
        "display": "standalone", "background_color": "#1C1B1A", "theme_color": "#1C1B1A",
        "icons": [
            {"src": "icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
        ],
    }, indent=2).encode() + b"\n"


def build(out_root=ROOT):
    source = (ROOT / "iron-log.html").read_bytes()
    assert source.count(FLAG) == 1, "CLIENT_MODE flag not found exactly once"
    assert source.rstrip().endswith(b"<!--iron-log-app-end-->"), "end marker missing"
    client = source.replace(FLAG, ON)
    assert client.replace(ON, FLAG) == source
    (out_root / "iron-log-client.html").write_bytes(client)
    template = (ROOT / "tools" / "sw.template.js").read_bytes()
    for folder, name in APPS.items():
        out = out_root / "docs" / folder
        (out / "icons").mkdir(parents=True, exist_ok=True)
        (out / "index.html").write_bytes(client if folder == "client" else source)
        (out / "sw.js").write_bytes(template.replace(b"__BUILD__", folder.encode()))
        (out / "manifest.webmanifest").write_bytes(manifest(name))
        for icon in ICONS:
            shutil.copyfile(ROOT / "assets" / "icons" / icon, out / "icons" / icon)
    # The bare address goes to the client app; missing addresses (/admin) get 404.html.
    shutil.copyfile(ROOT / "tools" / "root.html", out_root / "docs" / "index.html")
    shutil.copyfile(ROOT / "tools" / "404.html", out_root / "docs" / "404.html")
    (out_root / "docs" / ".nojekyll").write_bytes(b"")


if __name__ == "__main__":
    build()
    print("Built iron-log-client.html, docs/client and docs/trainer")
