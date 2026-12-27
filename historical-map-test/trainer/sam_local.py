"""SAM 3 experiment: text-prompted pixel masks, entirely local after model download."""
import gc,os,time
import numpy as np
from PIL import Image
from dataset import DATA,CLASSES,IGNORE,SIZE,palette_mask,write_png,atomic_json
import json

PROMPTS=[
    (0,"building footprint"),(0,"black church footprint"),
    (1,"river or pond"),(2,"meadow"),(3,"agricultural field"),
    (4,"woodland"),(5,"garden or orchard"),(6,"road or path"),
    (7,"bridge"),(8,"courtyard or square"),
]

def run(ids,buildings_only,threshold,emit,stop):
    try:
        import torch
        from transformers import Sam3Model,Sam3Processor
    except ImportError as exc:
        raise RuntimeError("SAM 3 installieren: bash historical-map-test/start-training.sh --sam") from exc
    device=os.environ.get("FACIDRA_SAM_DEVICE","mps" if torch.backends.mps.is_available() else "cpu")
    emit(phase="sam",message="SAM 3 wird geladen – erster Start lädt ca. 3,44 GB",device=device,target=len(ids),completed=0)
    try:
        processor=Sam3Processor.from_pretrained("facebook/sam3")
        model=Sam3Model.from_pretrained("facebook/sam3",torch_dtype=torch.float16 if device=="mps" else torch.float32).to(device).eval()
    except Exception as exc:
        if any(s in str(exc).lower() for s in ("gated","401","403","access","authorized")):
            raise RuntimeError("SAM 3: Zugriff auf huggingface.co/facebook/sam3 beantragen und .venv-trainer/bin/hf auth login ausführen.") from exc
        raise RuntimeError("SAM 3 konnte nicht geladen werden: "+type(exc).__name__) from exc
    prompts=PROMPTS[:2] if buildings_only else PROMPTS
    try:
        for i,sid in enumerate(ids,1):
            if stop.is_set():break
            folder=DATA/"samples"/sid
            image=Image.open(folder/"map.png").convert("RGB")
            mask=np.full((SIZE,SIZE),IGNORE,np.uint8)
            best=np.zeros((SIZE,SIZE),np.float32)
            meta=json.loads((folder/"meta.json").read_text())
            meta["sam_complete"]=False
            atomic_json(folder/"meta.json",meta)
            emit(current_id=sid,preview_id=sid,completed=i-1,target=len(ids))
            for j,(label,prompt) in enumerate(prompts,1):
                if stop.is_set():break
                emit(message=f"SAM 3 · Kachel {i}/{len(ids)} · {CLASSES[label][1]} ({j}/{len(prompts)})",batch=j,batches=len(prompts))
                inputs=processor(images=image,text=prompt,return_tensors="pt")
                sizes=inputs["original_sizes"].tolist()
                inputs={k:(v.to(device,dtype=model.dtype) if torch.is_floating_point(v) else v.to(device)) if isinstance(v,torch.Tensor) else v for k,v in inputs.items()}
                with torch.inference_mode():
                    outputs=model(**inputs)
                    result=processor.post_process_instance_segmentation(outputs,threshold=threshold,mask_threshold=0.5,target_sizes=sizes)[0]
                    for m,score in zip(result["masks"],result["scores"]):
                        a=m.detach().cpu().numpy().squeeze()>0.5
                        if a.shape!=mask.shape:continue
                        score=float(score.detach().cpu())
                        # Only assign actual model masks; highest score wins overlaps.
                        take=a & (score>best)
                        mask[take]=label;best[take]=score
                del inputs,outputs,result
                write_png(folder/"sam-mask.png",Image.fromarray(mask,"L"))
                write_png(folder/"sam.png",palette_mask(mask))
            if stop.is_set():break
            meta.update(sam_complete=True,sam_coverage=float((mask!=IGNORE).mean()),sam_updated=time.time(),sam_buildings_only=buildings_only,sam_threshold=threshold)
            atomic_json(folder/"meta.json",meta)
            emit(completed=i,message=f"SAM 3 · Kachel {i}/{len(ids)} fertig ({meta['sam_coverage']:.1%} erkannt)")
    finally:
        del model,processor
        gc.collect()
        if device=="mps":torch.mps.empty_cache()
    emit(phase="stopped" if stop.is_set() else "done",message="SAM 3 angehalten" if stop.is_set() else "SAM 3 fertig – Kandidaten prüfen")
