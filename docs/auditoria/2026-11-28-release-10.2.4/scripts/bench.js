// Audit bench (release 10.2.4): the shipped engines on a playing H.264 clip, as the userscript drives them.
// B.session(cfg): frames from requestVideoFrameCallback (video path) or MediaStreamTrackProcessor (direct
// capture), Fluidez optional (slot + present on rAF), an optional GPU stressor (heavy WebGL2 draw every rAF on
// another canvas). Per frame: submit interval, render() CPU time, submit-to-GPU-done latency and frames in flight
// (WebGPU onSubmittedWorkDone, WebGL2 fence polled without blocking), plus the engine's own GPU timing.
const video=document.getElementById('v'),glc=document.getElementById('gl'),gpc=document.getElementById('gpu'),sc=document.getElementById('stress');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// Count, mean, deviation and quantiles of a list of ms values (null when empty).
const stat=v=>{if(!v.length)return null;const q=[...v].sort((a,b)=>a-b),at=p=>q[Math.min(q.length-1,Math.floor(q.length*p))],m=v.reduce((a,b)=>a+b,0)/v.length;
 return {n:v.length,mean:+m.toFixed(3),sd:+Math.sqrt(v.reduce((a,b)=>a+(b-m)**2,0)/v.length).toFixed(3),p50:+at(.5).toFixed(3),p95:+at(.95).toFixed(3),p99:+at(.99).toFixed(3),max:+q[q.length-1].toFixed(3)};};
const gl=glc.getContext('webgl2',{antialias:false,alpha:false,depth:false,stencil:false,preserveDrawingBuffer:false});
let e=null,g=null,stressGl=null,stressProgram=null,stressN=0,stressRaf=0;
// Heavy fragment loop on its own WebGL2 canvas, drawn every animation frame: GPU contention like a weak or hot GPU.
function startStress(n){stressN=n;if(!n)return;if(!stressGl){stressGl=sc.getContext('webgl2',{antialias:false});const x=stressGl;
  const sh=(k,src)=>{const s=x.createShader(k);x.shaderSource(s,src);x.compileShader(s);return s;};stressProgram=x.createProgram();
  x.attachShader(stressProgram,sh(x.VERTEX_SHADER,'#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}'));
  x.attachShader(stressProgram,sh(x.FRAGMENT_SHADER,'#version 300 es\nprecision highp float;uniform float n;out vec4 o;void main(){vec2 p=gl_FragCoord.xy;float a=0.;for(float i=0.;i<n;i++){a=fract(sin(dot(p+i,vec2(12.9898,78.233))+a)*43758.5453);}o=vec4(a,a,a,1);}'));
  x.linkProgram(stressProgram);}
 const x=stressGl;const loop=()=>{if(!stressN)return;x.viewport(0,0,sc.width,sc.height);x.useProgram(stressProgram);x.uniform1f(x.getUniformLocation(stressProgram,'n'),stressN);x.drawArrays(x.TRIANGLES,0,3);x.flush();stressRaf=requestAnimationFrame(loop);};
 stressRaf=requestAnimationFrame(loop);}
function stopStress(){stressN=0;cancelAnimationFrame(stressRaf);}
// clip: ?clip= of the page (output/videos/<clip>.mp4), default reference (untagged colorimetry); tagged709 for BT.709 VUI.
async function ready(clip=new URLSearchParams(location.search).get('clip')||'reference'){
 video.src=`/output/videos/${clip}.mp4`;await video.play();await new Promise(r=>video.requestVideoFrameCallback(r));
 e=new BxRestoration.Engine(gl,BxShaders);try{g=await BxWebGPU.create(gpc,{});}catch(err){g=null;B.gpuError=String(err?.message||err);}
 return {ua:navigator.userAgent,gl:gl.getParameter((gl.getExtension('WEBGL_debug_renderer_info')||{}).UNMASKED_RENDERER_WEBGL||gl.RENDERER),timer:!!e.ext,fence:e.fenceTiming,
  gpu:g?{adapter:g.adapter,timestamps:g.timestamps,format:g.format}:null,gpuError:B.gpuError||null,bundle:globalThis.BxBuild||null};}
// One run. renderer 'gl' | 'gpu'; path 'video' | 'direct'; fluid: Fluidez slots; stress: iterations of the stressor;
// limit: skip a frame when the engine reports frames still in flight (engine.busy, absent in the shipped build).
// flush: whether the bench flushes after its own WebGL2 fence (false leaves the flush to the engine, as in production).
async function session({renderer='gl',path='video',seconds=6,overrides={},ow=2560,oh=1440,fluid=false,stress=0,limit=false,flush=true}={}){
 const engine=renderer==='gpu'?g:e;if(!engine)return {error:'no engine'};
 glc.width=gpc.width=ow;glc.height=gpc.height=oh;glc.style.visibility=renderer==='gl'?'':'hidden';gpc.style.visibility=renderer==='gpu'?'':'hidden';
 const s={...BxRestoration.defaults,mode:'filtered',gpuBudget:0,output:String(oh),...overrides};
 engine.releasePaced();engine.resetBudget();engine.budget.limitMs=0;engine.diagnostics.start({bench:true});startStress(stress);await sleep(300);
 const intervals=[],cpu=[],latency=[],q0=video.getVideoPlaybackQuality();let frames=0,refused=0,busySkipped=0,inFlight=0,maxInFlight=0,lastAt=null,slot=0,pending=null,raf=0,done=false,presented=null,videoSkipped=0;
 const fences=[];
 // GPU completion of the work submitted so far: one promise (WebGPU) or one fence (WebGL2) per frame.
 const track=at=>{inFlight++;maxInFlight=Math.max(maxInFlight,inFlight);
  if(renderer==='gpu')g.device.queue.onSubmittedWorkDone().then(()=>{inFlight--;latency.push(performance.now()-at);});
  else{const f=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(flush)gl.flush();fences.push({f,at});}};
 const pollFences=()=>{for(let i=0;i<fences.length;i++){const x=fences[i];if(gl.getSyncParameter(x.f,gl.SYNC_STATUS)===gl.SIGNALED){latency.push(performance.now()-x.at);gl.deleteSync(x.f);fences.splice(i--,1);inFlight--;}}};
 const poller=setInterval(()=>{if(renderer==='gl')pollFences();},1);
 const tick=()=>{if(done)return;if(renderer==='gl')pollFences();if(pending){engine.present(pending);pending=null;}raf=requestAnimationFrame(tick);};
 if(fluid)raf=requestAnimationFrame(tick);
 const draw=src=>{const now=performance.now();if(lastAt!==null)intervals.push(now-lastAt);lastAt=now;
  if(limit&&engine.busy?.()){busySkipped++;return;}
  const target=fluid?'paced'+(slot=(slot+1)%5):null,a=performance.now();
  const ok=engine.render(src,ow,oh,s,performance.now()/1000,false,target,fluid);cpu.push(performance.now()-a);
  if(!ok){refused++;return;}frames++;track(a);if(fluid)pending=target;};
 const end=performance.now()+seconds*1000;let reader=null,mt=null;
 await new Promise(res=>{
  if(path==='direct'){mt=video.captureStream().getVideoTracks()[0];reader=new MediaStreamTrackProcessor({track:mt}).readable.getReader();
   (async()=>{for(;;){const {value,done:d}=await reader.read();if(d)break;try{if(performance.now()>end){reader.cancel();break;}draw(value);}finally{value.close();}}res();})();}
  else{const cb=(t,meta)=>{if(performance.now()>end){res();return;}video.requestVideoFrameCallback(cb);if(presented!==null&&meta.presentedFrames-presented>1)videoSkipped+=meta.presentedFrames-presented-1;presented=meta.presentedFrames;draw(video);};video.requestVideoFrameCallback(cb);}
 });
 done=true;cancelAnimationFrame(raf);stopStress();mt?.stop();
 for(let i=0;i<50&&inFlight>0;i++){await sleep(20);if(renderer==='gl')pollFences();}clearInterval(poller);
 engine.poll();engine.diagnostics.stop();const report=engine.diagnostics.report(),seg=report.segments,gpuMs=seg.flatMap(x=>x.gpu.samplesMs),q=video.getVideoPlaybackQuality();
 const passes={};for(const x of seg)for(const p of x.passes)passes[p.sequence]=(passes[p.sequence]||0)+p.frames;
 engine.releasePaced();
 return {renderer,path,fluid,stress,limit,flush,overrides,output:[ow,oh],seconds,frames,fps:+(frames/seconds).toFixed(2),refused,busySkipped,videoSkipped,decoded:q.totalVideoFrames-q0.totalVideoFrames,
  interval:stat(intervals),cpu:stat(cpu),latency:stat(latency),maxInFlight,gpu:{method:seg.map(x=>x.gpu.method).find(Boolean)||null,...stat(gpuMs)},passes};}
// Mean absolute luma Laplacian of an RGBA image (w x h): the edge energy, higher = sharper.
function laplacian(p,w,h){let sum=0,n=0;const y=i=>.2126*p[i]+.7152*p[i+1]+.0722*p[i+2];
 for(let r=1;r<h-1;r++)for(let c=1;c<w-1;c++){const i=(r*w+c)*4;sum+=Math.abs(4*y(i)-y(i-4)-y(i+4)-y(i-w*4)-y(i+w*4));n++;}return +(sum/n).toFixed(4);}
// Pixel difference of two RGBA images (alpha skipped), in levels of 0-255.
function diff(a,b){let max=0,sum=0,over1=0,n=0;for(let i=0;i<a.length;i++){if((i&3)===3)continue;const d=Math.abs(a[i]-b[i]);n++;sum+=d;if(d>max)max=d;if(d>1)over1++;}return {max,mean:+(sum/n).toFixed(4),over1Pct:+(over1*100/n).toFixed(3)};}
// Sharpness of the final image of both renderers on the same decoded frame (paused at `at` s): Laplacian energy of
// each and their pixel difference. Same input conversion on this machine, so a gap here would be the shaders'.
async function sharpness({at=2,overrides={},ow=2560,oh=1440}={}){if(!g)return {error:'no WebGPU'};
 video.pause();video.currentTime=at;await new Promise(r=>video.addEventListener('seeked',r,{once:true}));await sleep(300);
 const s={...BxRestoration.defaults,mode:'filtered',gpuBudget:0,output:String(oh),...overrides};
 e.render(video,ow,oh,s,1,false,'pacedS');const t=e.targets.pacedS,a=new Uint8Array(t.w*t.h*4);gl.bindFramebuffer(gl.FRAMEBUFFER,t.fbo);gl.readPixels(0,0,t.w,t.h,gl.RGBA,gl.UNSIGNED_BYTE,a);gl.bindFramebuffer(gl.FRAMEBUFFER,null);
 let ok=false;for(let i=0;i<50&&!ok;i++){ok=g.render(video,ow,oh,s,1,false,'pacedS');if(!ok)await sleep(50);}const b=ok?await g.read('pacedS'):null;
 e.releasePaced();g.releasePaced();await video.play();
 return {kind:'sharpness',overrides,output:[t.w,t.h],gl:laplacian(a,t.w,t.h),gpu:b?laplacian(b,t.w,t.h):null,diff:b?diff(a,b):null};}
window.B={ready,session,sharpness,stat,get e(){return e;},get g(){return g;}};
