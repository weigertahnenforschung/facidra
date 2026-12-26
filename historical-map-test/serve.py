"""Loopback-only static server: allowlist of public HTML and generated test files."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
import mimetypes, webbrowser
ROOT=Path(__file__).resolve().parent
OUT=ROOT/".local"/"kallmuenz"/"phase1-3-v1"
FILES={"manifest.json","historic.png","dop.png","terrain.png","terrain.tif","mask.png","vectors.geojson","mask.tif","mask.pgw"}
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path=urlparse(self.path).path
        if path in ("/","/historical-map-test.html"):
            file=ROOT/"historical-map-test.html"
        elif path.startswith("/data/") and path[6:] in FILES:
            file=OUT/path[6:]
        else:
            self.send_error(404); return
        if not file.is_file():
            self.send_error(404); return
        mime="application/geo+json" if file.suffix==".geojson" else mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.send_response(200);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(file.stat().st_size));self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers()
        with file.open("rb") as f:
            while chunk:=f.read(65536): self.wfile.write(chunk)
if __name__=="__main__":
    server=ThreadingHTTPServer(("127.0.0.1",8765),Handler)
    print("Private test: http://127.0.0.1:8765",flush=True)
    webbrowser.open("http://127.0.0.1:8765")
    server.serve_forever()
