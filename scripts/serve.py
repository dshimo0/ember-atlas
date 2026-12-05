"""Serve the static site with the same explicit route fallbacks as Vercel."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1] / "web"


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        url = urlsplit(path)
        route = url.path.rstrip("/")
        query = parse_qs(url.query)
        if not route:
            return str(ROOT / "monthly.html")
        if route in ("/discover", "/index.html"):
            return str(ROOT / "discover.html")
        if route == "/about":
            return str(ROOT / "about.html")
        if route == "/explore":
            return str(ROOT / "workspace.html")
        legacy = {
            "/demo": ("region", "step", "view", "benchmark", "month", "mode", "area", "sensor", "encoding"),
            "/pitch": ("slide",),
            "/methods": ("detail", "region", "mode", "month", "view", "area", "sensor", "encoding"),
        }
        if route in legacy:
            filename = "workspace.html" if any(key in query for key in legacy[route]) else "monthly.html"
            return str(ROOT / filename)
        return super().translate_path(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--bind", default="127.0.0.1")
    args = parser.parse_args()
    print(f"Ember Atlas serving http://{args.bind}:{args.port}/", flush=True)
    ThreadingHTTPServer((args.bind, args.port), partial(Handler, directory=str(ROOT))).serve_forever()
