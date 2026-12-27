"""Private loopback web server for reconstruction and prior diagnostic page."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import mimetypes,webbrowser,os,json
from urllib.parse import urlparse
ROOT=Path(__file__).resolve().parent
BASE=ROOT/".local"
# The renderer and worker must use exactly the same per-place cache.
import pipeline as p
from reconstruction import OUT,GEMINI
OLD=p.OUT
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path=urlparse(self.path).path
        if path=="/reconstruction/details.json":
            try:
                from historical_details import load_details
                details=load_details(OUT)
                print(f"Kataster ({p.PLACE}): {sum(bool(b.get('number')) for b in details['buildings'])} Hausnummern, {len(details['parcels'])} Flurstücke an Browser gesendet.",flush=True)
                body=json.dumps(details,ensure_ascii=False).encode()
            except Exception as exc:
                print(f"Kataster konnte nicht geladen werden: {exc}",flush=True)
                self.send_error(500,"Katasterdaten konnten nicht geladen werden");return
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
        if path=="/live-status":
            if GEMINI:
                stage="Vorbereitung: moderne Geodaten werden geladen …"
                try:stage=json.loads((OUT/"gemini-status.json").read_text())["stage"]
                except (OSError,ValueError,KeyError):pass
                body=json.dumps({"mode":"gemini","place":p.TITLE,"stage":stage,"mask":(OUT/"gemini-raw.png").exists(),"ready":(OUT/"scene.json").exists() and (OUT/"manifest.json").exists()}).encode()
                self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
            tiles=[]
            for phase,folder in [("Gebäude",OUT.parent/"reconstruction-castle-v6"/"qwen-grounding"),("Gebäude",OUT/"qwen-grounding"),("Flächen",OUT/"qwen-landuse")]:
                if not folder.exists():continue
                for img in sorted(folder.glob("*.png"),key=lambda x:x.stat().st_mtime):
                    result=img.with_suffix(".json")
                    tiles.append({"phase":phase,"image":"/live-tile/"+str(img.relative_to(BASE)),"done":result.exists(),"result":json.loads(result.read_text()) if result.exists() else None})
            body=json.dumps({"tiles":tiles,"ready":(OUT/"scene.json").exists() and (OUT/"manifest.json").exists()}).encode()
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
        if path.startswith("/live-tile/"):
            f=(BASE/path[len("/live-tile/"):]).resolve()
            if not f.is_relative_to(BASE.resolve()) or f.suffix!=".png" or f.parent.name not in ("qwen-grounding","qwen-landuse"):self.send_error(404);return
        elif path in ("/","/reconstruction.html"):f=ROOT/("reconstruction.html" if (OUT/"scene.json").exists() and (OUT/"manifest.json").exists() else "live-preview.html")
        elif path=="/historical-map-test.html":f=ROOT/"historical-map-test.html"
        elif path in ("/historical-scene.js","/cadastre-preview.js"):f=ROOT/path[1:]
        elif path.startswith("/data/") and path[6:] in {"manifest.json","historic.png","dop.png","terrain.png","terrain.tif","mask.png","vectors.geojson","mask.tif","mask.pgw"}:f=OLD/path[6:]
        elif path.startswith("/reconstruction/") and path[16:] in {"manifest.json","scene.json","mask.png","registered.png","difference.png","ground.png","vectors.geojson","target.png","modern-land.png","gemini-raw.png","gemini-meta.json","parcel-boundaries.png"}:f=OUT/path[16:]
        elif path.startswith("/vendor/") and path[8:] in {"three.module.js","OrbitControls.js"}:f=BASE/"raw"/"vendor"/path[8:]
        else:self.send_error(404);return
        if not f.is_file():self.send_error(404);return
        typ="application/geo+json" if f.suffix==".geojson" else mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        self.send_response(200);self.send_header("Content-Type",typ);self.send_header("Content-Length",str(f.stat().st_size));self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers()
        try:
            with f.open("rb") as h:
                while chunk:=h.read(65536):self.wfile.write(chunk)
        except (BrokenPipeError,ConnectionResetError):pass
    def log_message(self,*args):pass
if __name__=="__main__":
    server=ThreadingHTTPServer(("127.0.0.1",8765),Handler)
    print("Private 3D-Rekonstruktion: http://127.0.0.1:8765",flush=True)
    webbrowser.open("http://127.0.0.1:8765");server.serve_forever()


