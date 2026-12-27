"""One MLX model, local only. Called in a separate Python environment."""
import json,sys
from pathlib import Path
from mlx_vlm import load,generate
from mlx_vlm.prompt_utils import apply_chat_template
import mlx.core as mx

MODEL='mlx-community/Qwen3-VL-8B-Instruct-4bit'

def parse(text,kind="buildings"):
    decoder=json.JSONDecoder()
    keys=('meadow','field','forest','water','yard','roads') if kind=='landuse' else ('keep','reject','new','forest')
    for i,c in enumerate(text):
        if c!='{':continue
        try:
            value,_=decoder.raw_decode(text[i:])
            if isinstance(value,dict) and all(isinstance(value.get(k),list) for k in keys):return value
        except ValueError:pass
    raise ValueError('Qwen did not return valid map-grounding JSON')

def main():
    jobs=json.loads(Path(sys.argv[1]).read_text())
    if not jobs:return
    print('Lade lokales Qwen3-VL 8B, 4-bit (einmaliger Modellabruf, ca. 5.8 GB).',flush=True)
    model,processor=load(MODEL)
    if hasattr(mx,'set_cache_limit'):mx.set_cache_limit(512*1024*1024)
    for i,j in enumerate(jobs,1):
        print(f'Lokale Kartenerkennung: Kachel {i}/{len(jobs)}',flush=True)
        prompt=apply_chat_template(processor,model.config,j['prompt'],num_images=1)
        result=generate(model,processor,prompt,image=[j['image']],max_tokens=2600,temperature=0.0,verbose=False)
        text=result.text if hasattr(result,'text') else str(result)
        try: data=parse(text,j.get("kind","buildings"))
        except ValueError:
            Path(j['output']+'.error.txt').write_text(text,encoding='utf-8');raise
        tmp=Path(j['output']+'.tmp');tmp.write_text(json.dumps(data),encoding='utf-8');tmp.replace(j['output'])
        del result
        if hasattr(mx,'clear_cache'):mx.clear_cache()

if __name__=='__main__':main()
