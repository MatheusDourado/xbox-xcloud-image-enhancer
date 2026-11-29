from pathlib import Path

# Spec 4: the WebGPU renderer against the shipped WebGL2 engine, on the same input bytes, for every path the
# WebGPU renderer draws. Both read back as WebGL2 readPixels does (bottom row first). Without a WebGPU
# adapter the suite reports itself skipped (run-browser-tests.py launches it with the SwiftShader adapter).
html = r'''<!doctype html><meta charset="utf-8"><pre id="result">Running</pre>
<script src="../restoration.bundle.js"></script><script>
(async()=>{
 const checks=[],failures=[],report={};
 function check(ok,name,details){(ok?checks:failures).push({name,details});}
 const done=extra=>{document.getElementById('result').textContent=JSON.stringify({passed:checks,failures,...extra});};
 try{
 const adapter=navigator.gpu&&await navigator.gpu.requestAdapter();
 if(!adapter){check(true,'WebGPU unavailable here: suite skipped');done({skipped:true,reason:'no adapter'});return;}
 const W=128,H=96,OW=192,OH=144;
 const input=document.createElement('canvas');input.width=W;input.height=H;const ctx=input.getContext('2d');
 {const img=ctx.createImageData(W,H);let seed=7;const rnd=()=>(seed=(seed*1103515245+12345)&0x7fffffff)/0x7fffffff;
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=(y*W+x)*4,ramp=40+x*.6+y*.2;let r=ramp,g=ramp+10,b=ramp*1.2;
   if(x>=64&&x<96){r=x%9<4?200:40;g=y%7<3?60:180;b=90;}if(x>=96){const n=rnd()*24-12;r=120+n;g=110+(y%4)*3+n;b=100+(x%3)*5;}if(x%17===0){r+=6;g-=4;}
   if(y>70&&x<40){r=g=b=x<20?50:62;}
   img.data[i]=r;img.data[i+1]=g;img.data[i+2]=b;img.data[i+3]=255;}
  ctx.putImageData(img,0,0);}
 const glc=document.createElement('canvas'),gl=glc.getContext('webgl2',{preserveDrawingBuffer:true,antialias:false});
 const glE=new BxRestoration.Engine(gl,BxShaders,{spatialPrecision:'highp'});
 const gpc=document.createElement('canvas');gpc.width=OW;gpc.height=OH;
 const t0=performance.now();let gpu;
 try{gpu=await BxWebGPU.create(gpc,{readable:true});}catch(e){if(!e.unavailable)throw e;check(true,'WebGPU device unavailable here: suite skipped');done({skipped:true,reason:String(e.message)});return;}
 report.createMs=Math.round(performance.now()-t0);
 report.adapter=gpu.adapter;report.gl=gl.getParameter((gl.getExtension('WEBGL_debug_renderer_info')||{}).UNMASKED_RENDERER_WEBGL||gl.RENDERER);report.format=gpu.format;report.timestamps=gpu.timestamps;
 const errors=[];gpu.onfail=r=>errors.push(r);
 const glRead=(name)=>{const t=name?glE.targets[name]:null;gl.bindFramebuffer(gl.FRAMEBUFFER,t?t.fbo:null);const w=t?t.w:glc.width,h=t?t.h:glc.height,p=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,p);gl.bindFramebuffer(gl.FRAMEBUFFER,null);return p;};
 const diff=(a,b)=>{if(a.length!==b.length)return {size:[a.length,b.length]};let max=0,sum=0,over1=0,n=0;for(let i=0;i<a.length;i++){if((i&3)===3)continue;const d=Math.abs(a[i]-b[i]);n++;sum+=d;if(d>max)max=d;if(d>1)over1++;}return {max,mean:+(sum/n).toFixed(5),over1Pct:+(over1*100/n).toFixed(4)};};
 // Tolerance: what the WebGL2 renderer already ships with. Spec 3 accepted mediump on the Adreno 825 with
 // the whole render() up to 0.47% of values above 1 level from highp (docs/historico/spec3-implementacao.md, item 2):
 // here at most 0.5% above 1 level and a mean of 0.05 level. The WGSL ports are f32 and the GL side highp, so
 // on the Iris Xe they match almost byte for byte; on the Adreno 825 the Vulkan and GLES compilers round
 // differently (worst measured: mean 0.025 level, 0.16% above 1 level). Different devices (headless Chromium
 // exposes WebGPU only as SwiftShader next to a real GPU for WebGL2): filtering differs too, mean up to 0.1.
 const glName=String(report.gl||''),sameDevice=/swiftshader/i.test(glName)===(gpu.adapter.architecture==='swiftshader');report.sameDevice=sameDevice;
 const close=d=>d.size===undefined&&d.mean<=(sameDevice?.05:.1)&&d.over1Pct<=.5;
 const base={gpuBudget:0,cleanup:0,deband:0,chroma:0,detail:0,sharpness:2};
 const cases=[['Spec 3 defaults, native',{deband:.6,chroma:.75},'native'],['v9 defaults, native',{cleanup:.5,deband:.3,chroma:.75,detail:.2,sharpness:3},'native'],
  ['all spatial filters + fused AA',{cleanup:.5,deband:.6,chroma:.75,detail:.2,antialias:.5},'native'],['legacy spatial mode',{cleanup:.5,deband:.6,spatialMode:'legacy'},'native'],
  ['EASU + casFiltered',{deband:.6,chroma:.75},'144'],['SGSR',{deband:.6,chroma:.75,scaler:'sgsr'},'144'],['SGSR from the upload',{scaler:'sgsr'},'144'],
  ['CAS method',{deband:.3,processing:'cas',sharpening:'native'},'native'],['Quality mode (16F targets)',{deband:.6,chroma:.75,processingMode:'quality'},'144'],
  ['RCAS',{sharpening:'rcas',sharpness:5,deband:.3},'144'],['CAS-only reference',{mode:'cas',sharpness:3},'144'],['original',{mode:'original'},'native'],
  ['diagnostic tint',{deband:.3},'144',true],['nothing to do',{},'native'],['sharpness 0',{sharpness:0,deband:.6},'native'],['luma off, USM 6',{sharpness:6,lumaSharpen:false,chroma:.75},'native']];
 report.cases={};
 for(const [name,s,output,diag] of cases){const o=BxRestoration.outputSize(W,H,output);glc.width=gpc.width=o.width;glc.height=gpc.height=o.height;const st={...base,...s,output};
  glE.render(input,o.width,o.height,st,1,!!diag);const a=glRead();
  const ok=gpu.render(input,o.width,o.height,st,1,!!diag);const b=ok?await gpu.read('canvas'):new Uint8Array(0);
  const d=diff(a,b);report.cases[name]=d;check(ok&&close(d),'WebGPU matches WebGL2: '+name,d);}
 // Fluidez: the last pass deferred to present(), straight to the canvas, through the pacer slots.
 {const o=BxRestoration.outputSize(W,H,'144');glc.width=gpc.width=o.width;glc.height=gpc.height=o.height;const st={...base,deband:.6,chroma:.75,output:'144'};
  const bad=[];for(let f=0;f<6;f++){glE.render(input,o.width,o.height,st,1+f/30,false,'pacedG'+(f%3),true);glE.present('pacedG'+(f%3));const a=glRead();
   gpu.render(input,o.width,o.height,st,1+f/30,false,'paced'+(f%3),true);gpu.present('paced'+(f%3));const d=diff(a,await gpu.read('canvas'));if(!close(d))bad.push({f,d});}
  check(!bad.length,'Deferred last pass in present() matches WebGL2 across pacer slots',bad);
  check(Object.keys(gpu.targets).filter(k=>k.startsWith('paced')).length===3,'Pacer slots survive reuse',Object.keys(gpu.targets));
  gpu.releasePaced();glE.releasePaced();}
 // Decoded-frame path: a VideoFrame imported without a copy (texture_external). With spatial filters the fused
 // compute pass reads it into workgroup tiles; without them, or with compute off, the copy pass converts it once.
 if(typeof VideoFrame==='function'){const bad=[];report.videoFrame={};await gpu.warmCompute();
  for(const [name,s,output] of [['Spec 3 defaults',{deband:.6,chroma:.75},'native'],['v9 defaults',{cleanup:.5,deband:.3,chroma:.75,detail:.2,sharpness:3},'native'],
   ['all filters + AA',{cleanup:.5,deband:1,chroma:.75,detail:.2,antialias:.5},'native'],['EASU',{deband:.6,chroma:.75},'144'],['Quality',{deband:.6,processingMode:'quality'},'144'],['no spatial',{},'144']]){
   const o=BxRestoration.outputSize(W,H,output);glc.width=gpc.width=o.width;glc.height=gpc.height=o.height;const st={...base,...s,output};
   glE.render(input,o.width,o.height,st,1);const a=glRead();
   for(const compute of [true,false]){gpu.computeSpatial=compute;const frame=new VideoFrame(input,{timestamp:0});const ok=gpu.render(frame,o.width,o.height,st,1);frame.close();
    const d=diff(a,ok?await gpu.read('canvas'):new Uint8Array(0));report.videoFrame[name+(compute?' compute':' copy')]=d;if(!ok||!close(d))bad.push({name,compute,d});}}
  gpu.computeSpatial=false;check(!bad.length,'VideoFrame through importExternalTexture (compute tile and copy) matches the canvas upload',bad);}
 // Frames the WebGPU renderer hands back: neural restoration stays in WebGL2.
 {const st={...base,neural:1,output:'native'};check(!gpu.supports(st,W,H,W,H)&&!gpu.render(input,W,H,st,1),'WebGPU hands back neural',st);}
 // Audit 10.2.4: temporal (zero-vector blend with the history) and the separate AA after it, frame by frame against WebGL2, on a
 // moving input. The temporal pipelines compile on first use; until then supports() is false and WebGL2 draws.
 {const until=async f=>{for(let i=0;i<250&&!f();i++)await new Promise(r=>setTimeout(r,20));return f();};
  check(await until(()=>gpu.temporalReady()),'Temporal pipelines compile');
  const seq=document.createElement('canvas');seq.width=W;seq.height=H;const sc=seq.getContext('2d');
  const paint=f=>{sc.drawImage(input,0,0);sc.fillStyle='#e0d020';for(let i=0;i<6;i++)sc.fillRect((i*21+f*2)%W,(i*13+f)%H,7,4);sc.fillStyle='#102040';sc.fillRect(20+f*3,30,12,12);};
  const bad=[];report.temporal={};
  for(const [name,s,output,paced] of [['temporal',{deband:.6,chroma:.75,temporal:.5},'native'],['temporal + AA + EASU',{deband:.3,temporal:.8,antialias:.5,cleanup:.5,detail:.2},'144'],
   ['temporal, Quality',{deband:.6,temporal:.5,processingMode:'quality'},'144'],['temporal + Fluidez slots',{deband:.6,chroma:.75,temporal:.5},'144',true],['temporal + Fluidez, native (history copied into a 16F slot)',{temporal:.5},'native',true],['temporal + AA, no spatial',{temporal:.5,antialias:.5},'native']]){
   const o=BxRestoration.outputSize(W,H,output);glc.width=gpc.width=o.width;glc.height=gpc.height=o.height;const st={...base,...s,output};glE.resetHistory();gpu.resetHistory();
   for(let f=0;f<6;f++){paint(f);const t=1+f/30;
    if(paced){glE.render(seq,o.width,o.height,st,t,false,'pacedG'+(f%3),true);glE.present('pacedG'+(f%3));}else glE.render(seq,o.width,o.height,st,t);const a=glRead();
    const ok=paced?gpu.render(seq,o.width,o.height,st,t,false,'paced'+(f%3),true)&&gpu.present('paced'+(f%3)):gpu.render(seq,o.width,o.height,st,t);
    const d=diff(a,ok?await gpu.read('canvas'):new Uint8Array(0));report.temporal[name+' #'+f]=d;if(!ok||!close(d))bad.push({name,f,d});}
   if(paced){const slots=Object.keys(gpu.targets).filter(k=>k.startsWith('paced'));check(!slots.some(k=>gpu.targets[k]===gpu.targets.history0||gpu.targets[k]===gpu.targets.history1),'The temporal history never becomes a pacer slot: '+name);
    if(output==='native')check(slots.length&&slots.every(k=>gpu.targets[k].format==='rgba16float'),'Without an upscale the history is copied into 16F slots (as WebGL2), not quantized',slots.map(k=>gpu.targets[k].format));
    gpu.releasePaced();glE.releasePaced();}}
  check(!bad.length,'Temporal and the separate AA match WebGL2 frame by frame (history, Quality, Fluidez slots)',bad);
  // The comparison exercises the blend: on this moving input the temporal frame differs from the same frame without it.
  {glc.width=gpc.width=W;glc.height=gpc.height=H;const st={...base,deband:.6,chroma:.75,temporal:1,output:'native'};glE.resetHistory();for(let f=0;f<6;f++){paint(f);glE.render(seq,W,H,st,1+f/30);}
   const a=glRead();glE.resetHistory();glE.render(seq,W,H,{...st,temporal:0},2);const d=diff(a,glRead());check(d.mean>.01&&d.max>=2,'Temporal changes the moving image (the test is not comparing two pass-throughs)',d);}
  check(gpu.supports({...base,temporal:.5,output:'native'},W,H,W,H),'WebGPU draws temporal frames');}
 check(gpu.supports({...base,deband:.6,output:'native'},W,H,W,H),'WebGPU draws the default frame');
 // Pipeline variants: a new spatial profile draws with the generic pipeline until its variant is ready, same bytes.
 {glc.width=gpc.width=W;glc.height=gpc.height=H;const st={...base,deband:.3,detail:.1,cleanup:.2,output:'native'};
  glE.render(input,W,H,st,1);const a=glRead();gpu.render(input,W,H,st,1);const g=await gpu.read('canvas');
  await new Promise(r=>setTimeout(r,300));gpu.render(input,W,H,st,1);const v=await gpu.read('canvas');
  check(close(diff(a,g))&&close(diff(a,v)),'Generic spatial pipeline and its variant both match WebGL2',{generic:diff(a,g),variant:diff(a,v)});}
 // GPU time from timestamp-query feeds the budget like the WebGL2 timer.
 if(gpu.timestamps){const st={...base,deband:.6,output:'native',gpuBudget:3};for(let i=0;i<8;i++){gpu.render(input,W,H,st,1);await new Promise(r=>setTimeout(r,20));}
  gpu.poll();check(gpu.budget.values.length>0&&gpu.budget.values.every(v=>v>=0&&v<100),'timestamp-query samples reach the budget',gpu.budget.values.slice(0,4));}
 // Audit 10.2.4 E1: frames submitted and not yet done count as in flight; two make the renderer busy until the queue drains.
 {glc.width=gpc.width=W;glc.height=gpc.height=H;const st={...base,deband:.6,output:'native'};await gpu.device.queue.onSubmittedWorkDone();await new Promise(r=>setTimeout(r,0));
  const idle=gpu.inFlight;gpu.render(input,W,H,st,1);const one=gpu.busy();gpu.render(input,W,H,st,1);const two=gpu.busy(),n=gpu.inFlight;
  await gpu.device.queue.onSubmittedWorkDone();await new Promise(r=>setTimeout(r,0));
  check(idle===0&&!one&&two&&n===2&&!gpu.busy()&&gpu.inFlight===0,'busy() holds two frames in flight and clears when the queue drains',{idle,one,two,n,after:gpu.inFlight});}
 // A validation error stops the renderer (the owner falls back to WebGL2): no silent drawing after it.
 check(!errors.length,'No WebGPU errors',errors);
 {const failed=[];const e2c=document.createElement('canvas');e2c.width=W;e2c.height=H;const e2=await BxWebGPU.create(e2c);e2.onfail=r=>failed.push(r);e2.fail('test');
  check(failed.length===1&&!e2.render(input,W,H,{...base,output:'native'},1),'A failed WebGPU renderer reports once and stops drawing',failed);e2.destroy();}
 gpu.destroy();glE.destroy();
 done({report});
 }catch(e){failures.push({name:'exception',details:String(e&&e.stack||e)});done({report});}
})();
</script>'''
Path('output/playwright').mkdir(parents=True, exist_ok=True)
Path('output/playwright/webgpu-equivalence.html').write_text(html, encoding='utf-8')
