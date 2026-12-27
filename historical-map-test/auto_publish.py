"""Called only by the explicitly confirmed local dashboard job."""
import importlib.util,json,os,sys
from place_registry import ROOT,reconstruction_dir
spec=importlib.util.spec_from_file_location("publisher",ROOT/"publish-reconstruction.py")
publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)
slug=sys.argv[1]
key=os.environ["SUPABASE_SECRET_KEY"]
out=reconstruction_dir(slug)
publisher.ensure_bucket(key)
publisher.publish(slug,1830,key,selected=out)
(out/"auto-published.json").write_text(json.dumps({"slug":slug,"published":True}))
