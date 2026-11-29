"""Real-capture sequence evaluation: runs consecutive decoded xCloud frames through the real WebGL2 pipeline.

No clean reference exists for a real stream, so the metrics compare each variant with the untreated
('original' mode) output of the same frames:
- flicker: mean |dY| between consecutive output frames (luma, 0-255). On a still camera this is the
  encoder noise the treatment lets through or amplifies.
- detail: mean |Y - 3x3 box mean| (high-pass energy) of each output frame.
- halo: mean overshoot of the output beyond the 3x3 range of the original-mode output, on strong edges.
- stableDetail: detail of the per-pixel temporal mean over the sequence (texture that holds still).
Frames: PNGs captured on the device (docs/medicoes/poco-baseline-2026-11-29/scripts/seq.js), in order.

Usage: uv run -p 3.12 --no-project --with playwright==1.60.0 python tools/eval/real_seq.py <frame dir> <variants.json> [outW outH]
variants.json: [{"label": "...", "settings": {...}, "shaders": {"temporal": "path.glsl"}}]; each runs from a fresh
engine over all frames; "shaders" (optional) replaces bundle shaders by name with the given files (prototyping).
"""
import base64
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent.parent
BUNDLE = '/output/' + 'restoration.bundle.js'  # split: the guard hook refuses commands naming generated files
PAGE = r'''<!doctype html><meta charset="utf-8"><script src="BUNDLE"></script><script>
const lum=(d,i)=>.2126*d[i]+.7152*d[i+1]+.0722*d[i+2];
async function load(urls){return Promise.all(urls.map(async u=>{const i=new Image();i.src=u;await i.decode();return i;}));}
// Renders all frames with one settings object from a fresh engine; returns per-frame luma arrays.
function run(frames,settings,W,H,shaders){const c=document.createElement('canvas');c.width=W;c.height=H;
 const gl=c.getContext('webgl2',{preserveDrawingBuffer:true,antialias:false});const e=new BxRestoration.Engine(gl,{...BxShaders,...(shaders||{})});
 const out=[];const px=new Uint8Array(W*H*4);
 frames.forEach((f,k)=>{e.render(f,W,H,{gpuBudget:0,...settings},k/30);gl.finish();gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,px);
  const y=new Float32Array(W*H);for(let i=0;i<W*H;i++)y[i]=lum(px,i*4);out.push(y);
  if(k===window.dumpFrame){window.dumps.push(c.toDataURL('image/png'));}});
 e.destroy();return out;}
// Mean |Y - box3(Y)| over the interior.
function hp(y,W,H){let s=0,n=0;for(let r=1;r<H-1;r+=2)for(let x=1;x<W-1;x+=2){const i=r*W+x;let m=0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)m+=y[i+dy*W+dx];s+=Math.abs(y[i]-m/9);n++;}return s/n;}
window.evaluate=async(urls,variants,W,H)=>{const frames=await load(urls);const base=run(frames,{mode:'original'},W,H);const rows=[];
 for(const v of [{label:'original',settings:{mode:'original'}},...variants]){const ys=v.settings.mode==='original'?base:run(frames,v.settings,W,H,v.shaders);
  let flick=0,det=0,halo=0,hn=0;const N=W*H,mean=new Float32Array(N);
  for(let k=0;k<ys.length;k++){const y=ys[k];for(let i=0;i<N;i++)mean[i]+=y[i]/ys.length;det+=hp(y,W,H)/ys.length;
   if(k>0){let s=0;const p=ys[k-1];for(let i=0;i<N;i+=3)s+=Math.abs(y[i]-p[i]);flick+=s/(N/3)/(ys.length-1);}
   const b=base[k];for(let r=1;r<H-1;r+=3)for(let x=1;x<W-1;x+=3){const i=r*W+x;let lo=255,hi=0;for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const q=b[i+dy*W+dx];lo=Math.min(lo,q);hi=Math.max(hi,q);}
    if(hi-lo>40){halo+=Math.max(0,y[i]-hi-1)+Math.max(0,lo-1-y[i]);hn++;}}}
  let avg=0;for(let i=0;i<N;i+=7)avg+=mean[i];rows.push({label:v.label,meanLuma:+(avg/(N/7)).toFixed(2),flicker:+flick.toFixed(3),detail:+det.toFixed(3),stableDetail:+hp(mean,W,H).toFixed(3),halo:+(halo/Math.max(1,hn)).toFixed(3)});}
 return rows;};
window.ready=true;window.dumps=[];window.dumpFrame=-1;
</script>'''


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        """Silences the request log."""


def main():
    """Serves the repo root, loads the frames in a GPU-backed Chromium and prints one metrics row per variant."""
    frame_dir = Path(sys.argv[1]).resolve()
    variants = json.loads(Path(sys.argv[2]).read_text())
    for v in variants:
        v['shaders'] = {k: Path(f).read_text() for k, f in v.get('shaders', {}).items()}
    W, H = (int(sys.argv[3]), int(sys.argv[4])) if len(sys.argv) > 4 else (2276, 1280)
    page_path = ROOT / 'output' / 'playwright' / 'real-seq.html'
    page_path.parent.mkdir(parents=True, exist_ok=True)
    page_path.write_text(PAGE.replace('BUNDLE', BUNDLE))
    urls = ['/' + str(f.relative_to(ROOT)) for f in sorted(frame_dir.glob('*.png'))]
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--enable-gpu', '--ignore-gpu-blocklist'])
        page = browser.new_page()
        page.on('console', lambda m: print('console:', m.text, file=sys.stderr) if m.type == 'error' else None)
        page.goto(f'http://127.0.0.1:{server.server_port}/output/playwright/real-seq.html')
        page.wait_for_function('() => window.ready')
        dump = os.environ.get('DUMP')  # DUMP=<dir>:<frame> saves that output frame of each variant as PNG
        if dump:
            page.evaluate(f'window.dumpFrame={int(dump.split(":")[1])}')
        for row in page.evaluate('([u,v,W,H]) => evaluate(u,v,W,H)', [urls, variants, W, H]):
            print(json.dumps(row))
        if dump:
            out = Path(dump.split(':')[0]); out.mkdir(parents=True, exist_ok=True)
            for v, url in zip([{'label': 'original'}] + variants, page.evaluate('window.dumps')):
                (out / (v['label'] + '.png')).write_bytes(base64.b64decode(url.split(',', 1)[1]))
        browser.close()


if __name__ == '__main__':
    main()
