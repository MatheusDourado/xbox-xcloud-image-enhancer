from pathlib import Path
# Deterministic motion/noise fixture. Compare against the same CAS applied to clean frames.
html=r'''<!doctype html><meta charset="utf-8"><pre id="result">Running motion-quality check</pre><script src="../restoration.bundle.js"></script><script>
(async()=>{
 const width=128,height=96;
 function engine(){const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const gl=canvas.getContext('webgl2',{preserveDrawingBuffer:true,antialias:false});return {gl,engine:new BxRestoration.Engine(gl,BxShaders)};}
 const truth=engine(),spatial=engine(),temporal=engine();
 const source=document.createElement('canvas');source.width=width;source.height=height;const ctx=source.getContext('2d');
 // Paints frame `frame` of an 8x8 block texture moving `movement` px/frame. contrast: 'high' (codes 45-134) or
 // 'low' (100-111); seed changes the texture (scene cut); lift adds a uniform level (fade); noisy adds +/-4 codes.
 function image(frame,noisy,{movement=0,contrast='high',seed=0,lift=0}={}){const data=ctx.createImageData(width,height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const px=x+frame*movement;let hash=(Math.imul(Math.floor(px/8)+seed*977,374761393)+Math.imul(Math.floor(y/8),668265263))>>>0;hash=Math.imul(hash^(hash>>>13),1274126177)>>>0;
   const base=(contrast==='low'?100+(hash%12):45+(hash%90))+lift;
   const noise=noisy?(((Math.floor(px/4)*17+Math.floor(y/4)*31+frame*13)%9)-4):0;
   const i=(y*width+x)*4;data.data[i]=base+noise;data.data[i+1]=base+noise;data.data[i+2]=base+noise;data.data[i+3]=255;
  }ctx.putImageData(data,0,0);
 }
 function pixels(host){const data=new Uint8Array(width*height*4);host.gl.readPixels(0,0,width,height,host.gl.RGBA,host.gl.UNSIGNED_BYTE,data);return data;}
 function mse(a,b){let total=0,count=0;for(let y=8;y<height-8;y++)for(let x=16;x<width-16;x++){const i=(y*width+x)*4;total+=(a[i]-b[i])**2;count++;}return total/count;}
 const options=BxRestoration.normalize({cleanup:0,deband:0,temporal:0,upscale:false,sharpness:3,detail:.2});
 // Renders frames 0..frames-1 of scene(frame) through truth (clean), spatial and temporal (noisy); returns per-frame MSE pairs.
 function run(frames,scene,noisy=true){for(const host of [truth,spatial,temporal])host.engine.resetBudget();const out=[];
  for(let frame=0;frame<frames;frame++){
   image(frame,false,scene(frame));truth.engine.render(source,width,height,options,frame/60);const target=pixels(truth);
   image(frame,noisy,scene(frame));spatial.engine.render(source,width,height,options,frame/60);temporal.engine.render(source,width,height,{...options,temporal:1},frame/60);
   out.push({spatial:mse(pixels(spatial),target),temporal:mse(pixels(temporal),target)});
  }return out;}
 // MSE reduction of temporal over spatial per speed, frames 5..29.
 function sweep(contrast){return [0,1,2,3,4,5,6,7,8,16,32].map(speed=>{const r=run(30,()=>({movement:speed,contrast})).slice(5);
  const before=r.reduce((s,x)=>s+x.spatial,0),after=r.reduce((s,x)=>s+x.temporal,0);
  return {pixelsPerFrame:speed,frames:r.length,spatialMSE:before/r.length,temporalMSE:after/r.length,reductionPercent:100*(before-after)/before};});}
 const cases=sweep('high'),lowCases=sweep('low');
 // Scene cut at frame 15 (another texture, still camera): the first frame after it must not blend the old scene.
 const cutRun=run(20,frame=>({seed:frame<15?0:1}))[15],cut={frame:15,spatialMSE:cutRun.spatial,temporalMSE:cutRun.temporal};
 // Fade: still noiseless scene brightening 3 codes per frame; the temporal output must follow within 2 codes.
 const fadeRun=run(20,frame=>({lift:3*frame}),false).slice(1),fade={meanAbsError:Math.sqrt(fadeRun.reduce((s,x)=>s+x.temporal,0)/fadeRun.length)};
 const errors=[];
 if(cases.some(r=>r.pixelsPerFrame<=2&&r.reductionPercent<15||r.reductionPercent<-3))errors.push('high contrast: below 15% up to 2 px/frame or worse than -3%');
 if(lowCases.some(r=>r.pixelsPerFrame<=2&&r.reductionPercent<25||r.reductionPercent<-10))errors.push('low contrast: below 25% up to 2 px/frame or worse than -10%');
 if(cut.temporalMSE>1.05*cut.spatialMSE)errors.push('scene cut blends the previous scene');
 if(fade.meanAbsError>2)errors.push('fade lags more than 2 codes');
 const result={passed:!errors.length,fixture:'128x96 translated block texture (high and low contrast), deterministic +/-4 code-value noise; scene cut; fade',cases,lowCases,cut,fade};
 if(errors.length)throw new Error(errors.join('; ')+': '+JSON.stringify(result));
 for(const host of [truth,spatial,temporal])host.engine.destroy();
 document.querySelector('#result').textContent=JSON.stringify(result);
})().catch(error=>{document.querySelector('#result').textContent=JSON.stringify({error:error.message});console.error(error);});
</script>'''
Path('output/playwright/motion-quality.html').write_text(html)
