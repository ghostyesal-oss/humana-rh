"""Serveur local calqué sur Caddy : /planning sert web/planning.html."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
import urllib.parse

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
os.chdir(ROOT)

KEEP_PREFIXES = ("js/", "css/", "pages/", "assets/", "web/")
KEEP_FILES = {"config.js"}


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        self._maybe_redirect() or super().do_GET()

    def do_HEAD(self):
        self._maybe_redirect() or super().do_HEAD()

    def _maybe_redirect(self):
        parsed = urllib.parse.urlsplit(self.path)
        target = redirect_target(parsed.path)
        if not target:
            return False
        if parsed.query:
            target += "?" + parsed.query
        self.send_response(301)
        self.send_header("Location", target)
        self.end_headers()
        return True

    def translate_path(self, path):
        parsed = urllib.parse.urlsplit(path)
        rel = urllib.parse.unquote(parsed.path).lstrip("/")
        mapped = map_path(rel)
        if not mapped:
            return os.path.join(ROOT, "web", "missing")
        candidate = os.path.normpath(os.path.join(ROOT, mapped))
        if not inside(ROOT, candidate):
            return os.path.join(ROOT, "web", "missing")
        return candidate


def redirect_target(path):
    if path in ("/index.html", "/web/index.html"):
        return "/"
    if path.startswith("/web/") and path.endswith(".html"):
        name = path[len("/web/"):-len(".html")]
        if name and "/" not in name:
            return "/" + name
    if path.endswith(".html") and path.count("/") == 1 and not path.startswith("/web/"):
        return path[:-len(".html")] or "/"
    return ""


def inside(root, candidate):
    base = os.path.normcase(os.path.abspath(root))
    target = os.path.normcase(os.path.abspath(candidate))
    return target == base or target.startswith(base + os.sep)


def map_path(rel):
    rel = rel.replace("\\", "/").lstrip("/")
    if not rel or ".." in rel.split("/"):
        return "web/index.html" if not rel else ""
    if rel == "sw.js":
        return "js/sw.js"
    if rel in ("favicon.ico", "manifest.webmanifest"):
        return "web/" + rel
    if rel in KEEP_FILES:
        return rel
    for prefix in KEEP_PREFIXES:
        if rel.startswith(prefix):
            candidate = os.path.join(ROOT, rel)
            if inside(os.path.join(ROOT, prefix.rstrip("/")), candidate) and os.path.isfile(candidate):
                return rel
            return ""
    html = os.path.join("web", rel + ".html")
    if os.path.isfile(os.path.join(ROOT, html)):
        return html.replace("\\", "/")
    plain = os.path.join("web", rel)
    if os.path.isfile(os.path.join(ROOT, plain)):
        return plain.replace("\\", "/")
    return ""


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8765"))
    print(f"http://127.0.0.1:{port}/", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
