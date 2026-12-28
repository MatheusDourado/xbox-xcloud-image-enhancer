from pathlib import Path
# play.xbox.com userscript on a page with the new site's stream structure (docs/play-xbox-com.md):
# div[data-testid=media-container] > video, srcObject set from a WebRTC loopback on ontrack, as
# WebRtcStreamV1 does. Loads the built xcloud-enhanced.user.js as is.
probe=r'''
(async()=>{
 const checks=[];function check(ok,label){if(!ok)throw new Error(label);checks.push(label);}
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async(test,ms,label)=>{const end=performance.now()+ms;while(performance.now()<end){if(test())return;await wait(50);}throw new Error('Timeout: '+label);};
 const api=window.BxImageFilter,host=api.playHost,canvasCount=()=>document.querySelectorAll('canvas.bxif-play-canvas').length;
 check(RTCPeerConnection.bxTracked&&typeof RTCPeerConnection.generateCertificate==='function','RTCPeerConnection is tracked at document-start and keeps its statics');
 // A video without a WebRTC stream (trailer, hero) is never treated.
 const decoy=document.createElement('video');decoy.muted=true;document.body.append(decoy);
 await wait(1200);check(!host.player()&&!document.querySelector('canvas.bxif-play-canvas'),'Nothing is attached without a stream');
 // The button shows on every page, so the user can see the script runs; the panel says no game is running.
 let launch=document.querySelector('.bxif-play-launch');
 check(launch&&launch.isConnected&&!launch.hasAttribute('data-stream')&&getComputedStyle(launch).opacity>0.5,'Panel button is visible without a game');
 launch.click();await until(()=>api.panelOpen,2000,'panel visible without a game');
 check(/Nenhum jogo em andamento/.test(document.querySelector('.bxif-play-diag').textContent)&&document.querySelector('.bxif-play-dialog .bxif-panel'),'Panel opens without a game and says none is running');
 // Review of v10.1.0: before the first frame the measurement kind is unknown, so the GPU label and the Aliviar GPU
 // hint stay neutral instead of claiming the browser has no GPU timer.
 {const dialog=document.querySelector('.bxif-play-dialog');await wait(700);const hint=dialog.querySelector('input[data-bxif-key=gpuBudget]').closest('.bxif-row').querySelector('.bxif-hint').textContent;
  check(api.status.mode==='waiting'&&!/Sem cronômetro/.test(hint)&&/Equilíbrio padrão/.test(hint)&&/Tratamento \(GPU p95\)/.test(dialog.textContent)&&!/≈ fence/.test(dialog.textContent),'Without a game the GPU label and the budget hint do not claim the browser lacks a GPU timer');}
 launch.click();await until(()=>!api.panelOpen,2000,'panel closed');
 // React hydration may drop nodes it did not render: the button comes back.
 launch.remove();await wait(1200);launch=document.querySelector('.bxif-play-launch');check(launch&&launch.isConnected,'Removed button is put back');
 const src=document.createElement('canvas');src.width=320;src.height=180;const ctx=src.getContext('2d');
 const stream=src.captureStream(30),track=stream.getVideoTracks()[0];
 let produced=0,running=true;(async()=>{while(running){ctx.fillStyle=`rgb(${(produced*37)%256},${(produced*91)%256},90)`;ctx.fillRect(0,0,320,180);ctx.fillStyle='#fff';ctx.fillRect((produced*7)%300,60,20,60);produced++;await wait(33);}})();
 const a=new RTCPeerConnection(),b=new RTCPeerConnection();
 check(a instanceof RTCPeerConnection&&Object.getPrototypeOf(RTCPeerConnection.prototype)===RTCPeerConnection.__proto__.prototype,'Tracked connections are real RTCPeerConnections');
 a.onicecandidate=e=>e.candidate&&b.addIceCandidate(e.candidate);b.onicecandidate=e=>e.candidate&&a.addIceCandidate(e.candidate);
 a.addTrack(track,stream);
 const root=document.createElement('div');root.dataset.testid='root-container';root.style.cssText='width:640px;height:360px';
 const container=document.createElement('div');container.dataset.testid='media-container';container.className='w-full h-full';container.style.cssText='width:100%;height:100%';
 root.append(container);document.body.append(root);
 // WebRtcStreamV1.connectAsync: the render target and its attributes.
 const makeVideo=()=>{const v=document.createElement('video');v.style.width='100%';v.style.height='100%';v.style.objectFit='contain';v.autoplay=true;v.playsInline=true;v.muted=true;v.tabIndex=0;container.append(v);return v;};
 let video=makeVideo();
 b.ontrack=e=>{if(e.track.kind==='video'){video.srcObject=e.streams[0];video.play().catch(()=>{});}};
 await a.setLocalDescription();await b.setRemoteDescription(a.localDescription);await b.setLocalDescription();await a.setRemoteDescription(b.localDescription);
 await until(()=>STATES.currentStream.peerConnection===b,3000,'receiving connection recorded');
 check(true,'The connection that receives video is the one used for telemetry');
 await until(()=>host.player()&&api.status.frames>10,6000,'player attached and rendering');
 const player=host.player(),canvas=player.$canvas;
 check(player.$video===video&&canvas.previousElementSibling===video&&canvas.classList.contains('bxif-play-canvas'),'Canvas is placed right after the stream video');
 check(video.classList.contains('bxif-play-source')&&getComputedStyle(video).opacity==='0'&&getComputedStyle(video).display!=='none','Video stays in place (input, focus) but transparent');
 check(getComputedStyle(canvas).pointerEvents==='none'&&getComputedStyle(container).position!=='static','Canvas lets pointer input through and covers the container');
 check(['filtered','original','cas'].includes(api.status.mode)&&player.gl.getError()===player.gl.NO_ERROR,`Treatment renders without GL errors (${api.status.mode}, ${api.status.resolution})`);
 const r=canvas.getBoundingClientRect();check(Math.abs(r.width-640)<2&&Math.abs(r.height-360)<2,`Canvas covers the stream area (${r.width}×${r.height})`);
 const f0=api.status.frames;await wait(1000);check(api.status.frames-f0>=15,`Frames keep coming (${api.status.frames-f0} in 1 s)`);
 // Panel: launcher button and Alt+Shift+F, keys inside it do not reach the page.
 {const b=launch.getBoundingClientRect();check(launch.hasAttribute('data-stream')&&b.left>innerWidth/2&&b.top>=64,`Panel widget sits on the right edge during the game, below the site's top bar (${Math.round(b.left)},${Math.round(b.top)})`);}
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'F',code:'KeyF',altKey:true,shiftKey:true,bubbles:true}));
 const dialog=document.querySelector('.bxif-play-dialog');
 await until(()=>api.panelOpen,2000,'panel visible');
 check(dialog&&!dialog.hidden&&dialog.querySelector('.bxif-panel'),'Alt+Shift+F opens the panel with the treatment controls');
 check(/Tratamento ligado ao vídeo do jogo/.test(document.querySelector('.bxif-play-diag').textContent),'Panel says the treatment is bound to the game video');
 let leaked=0;const spy=()=>leaked++;window.addEventListener('keydown',spy);
 dialog.querySelector('.bxif-panel button')?.dispatchEvent(new KeyboardEvent('keydown',{key:'a',bubbles:true}));
 window.removeEventListener('keydown',spy);check(leaked===0,'Keys typed in the panel do not reach the game');
 // Método has three options: USM, CAS and RCAS.
 {const m=dialog.querySelector('input[data-bxif-key=sharpening]'),pick=i=>{m.value=String(i);m.dispatchEvent(new InputEvent('input'));};
  pick(2);check(api.settings.sharpening==='rcas'&&m.max==='2','Método offers USM, CAS and RCAS only');
  pick(0);check(api.settings.sharpening==='usm','Método back to USM');}
 await until(()=>api.status.net&&api.status.net.fpsReceived>0,5000,'telemetry from getStats');
 check(true,`Stream telemetry reads the tracked connection (${api.status.net.codec}, ${Math.round(api.status.net.fpsReceived)} FPS)`);
 dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 check(dialog.hidden,'Escape closes the panel');await until(()=>!api.panelOpen,2000,'panel hidden');
 launch.click();check(!dialog.hidden,'The button opens the panel');launch.click();check(dialog.hidden,'The button closes it');
 // Teardown as WebRtcStreamV1 does it: srcObject cleared and the video removed.
 video.srcObject=null;video.remove();
 await until(()=>!host.player(),3000,'detach after teardown');
 check(!document.querySelector('canvas.bxif-play-canvas')&&!launch.hasAttribute('data-stream')&&launch.isConnected&&api.status.mode==='waiting','Teardown removes the canvas; the button returns to the corner');
 // Reconnect: a new video element and a new track.
 video=makeVideo();b.ontrack=null;video.srcObject=new MediaStream([b.getReceivers().find(x=>x.track.kind==='video').track]);video.play().catch(()=>{});
 await until(()=>host.player()&&host.player().$video===video&&api.status.frames>5,6000,'re-attach on reconnect');
 check(!video.nextElementSibling||video.nextElementSibling.classList.contains('bxif-play-canvas'),'A new stream video gets the treatment again');
 check(document.querySelectorAll('canvas.bxif-play-canvas').length===1,'Only one canvas exists');
 // Renderer WebGPU (audit R3): on the new site the canvas is positioned by the bxif-play-canvas class, so the
 // WebGPU canvas inherits the classes of the WebGL2 one. Headless Chromium has no WebGPU here: the engine
 // creation is stubbed to stay 'starting', the state in which the canvas is already placed and synced.
 {const gpu=globalThis.BxWebGPU,real={supported:gpu.supported,create:gpu.create};gpu.supported=()=>true;gpu.create=()=>new Promise(()=>{});
  const gpuCanvas=()=>document.querySelector('canvas[data-bx-renderer=webgpu]');
  api.update({renderer:'webgpu'});await until(gpuCanvas,3000,'WebGPU canvas created');
  const g=gpuCanvas(),c=host.player().$canvas,rg=g.getBoundingClientRect(),rc=c.getBoundingClientRect(),cs=getComputedStyle(g);
  check(g.nextElementSibling===c&&g.classList.contains('bxif-play-canvas')&&g.getAttribute('aria-hidden')==='true','WebGPU canvas sits under the WebGL2 canvas with its classes and aria-hidden');
  check(cs.position==='absolute'&&cs.pointerEvents==='none'&&rg.width>100&&['left','top','width','height'].every(k=>Math.abs(rg[k]-rc[k])<1),`WebGPU canvas covers the WebGL2 canvas rectangle (${rg.width}×${rg.height} at ${rg.left},${rg.top})`);
  check(api.status.renderer.state==='starting'&&api.status.renderer.active==='webgl2'&&g.style.visibility==='hidden','WebGL2 keeps drawing while WebGPU starts');
  c.classList.add('bxif-probe');await until(()=>g.classList.contains('bxif-probe'),2000,'class added on the WebGPU canvas');
  c.classList.remove('bxif-probe');await until(()=>!g.classList.contains('bxif-probe'),2000,'class removed from the WebGPU canvas');
  check(true,'Class changes on the WebGL2 canvas reach the WebGPU canvas');
  api.update({renderer:'auto'});await until(()=>!gpuCanvas(),3000,'WebGPU canvas removed');
  check(document.querySelectorAll('canvas.bxif-play-canvas').length===1&&api.status.renderer.state==='webgl2','Back to Auto removes the WebGPU canvas');
  Object.assign(gpu,real);}
 // v11.0.1: what is on screen when the WebGL2 context is lost. The original video used to keep playing invisible under
 // a blank canvas until the context came back.
 {const on=v=>v.classList.contains('bxif-play-source');
  // What the page shows now: opacity of the video and visibility of the canvas.
  const screen=()=>{const p=host.player(),c=p?.$canvas;return `video ${getComputedStyle(video).opacity}, canvas ${c?getComputedStyle(c).visibility:'none'}`;};
  // Every time the class that picks the picture changes: [time, shown, time of the last frame on the canvas].
  const follow=v=>{const log=[];new MutationObserver(()=>{if(on(v)!==(log.at(-1)?.[1]??false))log.push([performance.now(),on(v),host.player()?.bxTiming?.lastShown??0]);}).observe(v,{attributes:true,attributeFilter:['class']});return log;};
  // Reads the canvas in the task that draws it: whether it has a picture.
  const lit=p=>{p.bxLastFrame=null;p.updateFrame();const gl=p.gl,b=new Uint8Array(p.$canvas.width*p.$canvas.height*4);gl.readPixels(0,0,p.$canvas.width,p.$canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,b);let n=0;for(let i=0;i<b.length;i+=4)if(b[i]+b[i+1]+b[i+2]>30)n++;return n>b.length/8;};
  // A leftover <video> beside the game's one must not decide.
  container.prepend(document.createElement('video'));
  const p=host.player(),lose=p.gl.getExtension('WEBGL_lose_context');
  check(screen()==='video 0, canvas visible'&&lit(p),`Treatment on screen before the loss (${screen()})`);
  let left=0;const watch=new MutationObserver(()=>{if(!on(video))left++;});watch.observe(video,{attributes:true,attributeFilter:['class']});
  let t0=performance.now(),f0=p.bxTiming.lastShown;lose.loseContext();await wait(300);lose.restoreContext();
  await until(()=>p.bxTiming.lastShown>f0+300,5000,'frames after a short loss');const blank=p.bxTiming.lastShown-t0;await wait(1200);watch.disconnect();
  check((left===0||blank>1000)&&screen()==='video 0, canvas visible',`A short loss (${Math.round(blank)} ms without frames) changes nothing on screen (${left} changes)`);
  t0=performance.now();lose.loseContext();await until(()=>!on(video),4000,'original video back after a lasting loss');const took=performance.now()-t0;
  check(took>900&&took<2500&&screen()==='video 1, canvas hidden',`A lasting loss shows the original video in 1 to 2 s (${Math.round(took)} ms; ${screen()})`);
  {const c0=video.currentTime;await wait(1500);check(video.currentTime-c0>1&&!on(video)&&host.player()===p&&canvasCount()===1,'The game keeps playing on the original video and the player stays, to come back');}
  // Choosing WebGPU meanwhile, with Fluidez: its canvas has a black background, so it must stay hidden until the pacer
  // has shown a frame on it and the host shows the treatment. The engine is a fake (no WebGPU here): it holds present().
  const gpu=globalThis.BxWebGPU,real={supported:gpu.supported,create:gpu.create};let fake=null;gpu.supported=()=>true;
  gpu.create=async(canvas,options)=>fake={renderer:'webgpu',canvas,hold:true,shown:0,frames:0,failed:null,adapter:null,timestamps:false,warmMs:0,floatTargets:true,diagnostics:options.diagnostics,
   budget:{revision:0,reason:'',cuts:[],p95:null,neuralAllowed:true,cadence(){},fenceTrend:()=>false},supports:()=>true,outputSize:(w,h)=>({width:w,height:h}),
   render(){this.frames++;return true;},present(){if(this.hold)return false;this.shown++;return true;},poll(){},resetHistory(){},resetBudget(){},releasePaced(){},destroy(){}};
  const gpuScreen=()=>`${screen()}, WebGPU canvas ${fake?getComputedStyle(fake.canvas).visibility:'none'}`;
  api.update({renderer:'webgpu',fluidity:'balanced',capture:'video'});await until(()=>api.status.renderer.active==='webgpu'&&fake.frames>5,5000,'WebGPU chosen during the loss');
  check(fake.shown===0&&gpuScreen()==='video 1, canvas hidden, WebGPU canvas hidden',`Before its first present() the WebGPU canvas does not cover the original video (${gpuScreen()})`);
  fake.hold=false;await until(()=>on(video),3000,'treatment by WebGPU during the loss');
  check(fake.shown>0&&gpuScreen()==='video 0, canvas visible, WebGPU canvas visible'&&p.$canvas.style.opacity==='0',`After it, WebGPU brings the treatment back with the WebGL2 context still lost (${gpuScreen()})`);
  // Only the canvas that draws dropped by the site: put back too.
  fake.canvas.remove();await until(()=>fake.canvas.isConnected,2500,'WebGPU canvas put back');check(fake.canvas.nextElementSibling===p.$canvas&&gpuScreen()==='video 0, canvas visible, WebGPU canvas visible','A WebGPU canvas dropped by the site is put back');
  api.update({renderer:'auto'});await until(()=>!on(video),4000,'original video when the lost WebGL2 has to draw again');api.update({fluidity:'off'});
  f0=p.bxTiming.lastShown;lose.restoreContext();await until(()=>on(video),5000,'treatment back after the restore');
  // Deleting the objects of the lost context raises one INVALID_OPERATION: cleared, so what is read is the new frame's.
  p.gl.getError();
  check(p.bxTiming.lastShown>f0&&screen()==='video 0, canvas visible'&&lit(p)&&p.gl.getError()===p.gl.NO_ERROR&&api.status.mode!=='error',`The treatment comes back with a new frame (${screen()}, ${api.status.mode})`);
  // With Fluidez a treated frame waits for its time in a texture. A canvas that has just taken over, or was just
  // cleared by a new size, must not wait blank for it: when the page can paint, a frame of this engine is on it.
  {let last=null;const watchPresent=e=>{const present=e.present;e.present=function(name){const ok=present.call(this,name);if(ok)last={e,w:p.$canvas.width};return ok;};};
   const blank=[],count={};let step='';const seen=new MutationObserver(()=>{count[step]=(count[step]||0)+1;if(last?.e!==p.bxRender||last.w!==p.$canvas.width)blank.push(step);});
   gpu.create=(create=>async(...a)=>{const e=await create(...a);e.hold=false;watchPresent(e);return e;})(gpu.create);
   watchPresent(p.bxEngine);api.update({fluidity:'balanced',capture:'video'});await until(()=>last,3000,'paced frames');
   seen.observe(p.$canvas,{attributes:true,attributeFilter:['style','width','height']});
   step='size';api.update({output:'1440'});await until(()=>count.size,3000,'new output size');await wait(300);
   step='WebGPU';api.update({renderer:'webgpu'});await until(()=>count.WebGPU,3000,'switch to WebGPU');await wait(300);
   step='WebGL2';api.update({renderer:'auto'});await until(()=>count.WebGL2,3000,'switch to WebGL2');await wait(300);seen.disconnect();
   check(blank.length===0,`No blank canvas with Fluidez on a new size or renderer (${blank.join(', ')||'none'} of ${Object.keys(count).join(', ')})`);
   api.update({fluidity:'off',output:BxRestoration.defaults.output});Object.assign(gpu,real);}
  // The site drops the canvas, or puts the video back after it or in another box: the picture stays and the treatment returns.
  {const inPlace=()=>p.$canvas.isConnected&&video.nextElementSibling===p.$canvas&&screen()==='video 0, canvas visible',box=document.createElement('div');box.style.cssText='width:100%;height:100%';
   for(const [what,change] of [['canvas removed',()=>p.$canvas.remove()],['video put back after the canvas',()=>p.$canvas.after(video)],['video moved to another box',()=>{container.append(box);box.append(video);}]]){
    change();const shown=getComputedStyle(video).opacity;await until(inPlace,2500,what+': treatment back');f0=p.bxTiming.lastShown;await until(()=>p.bxTiming.lastShown>f0,2000,'frames');
    check(shown==='1'&&host.player()===p&&canvasCount()===1&&getComputedStyle(video.parentElement).position==='relative',`Recovers from: ${what} (video opacity ${shown} meanwhile, same player)`);}}
  // The context is lost right after its creation, as seen in the game: init() does not reject.
  // again(): a new game on a new <video>; returns its follow() log.
  const again=()=>{video.srcObject=null;video.remove();const track=b.getReceivers().find(x=>x.track.kind==='video').track;video=makeVideo();const log=follow(video);video.srcObject=new MediaStream([track]);video.play().catch(()=>{});return log;};
  const native=HTMLCanvasElement.prototype.getContext;let made=0,after=gl=>gl,lost=null;
  HTMLCanvasElement.prototype.getContext=function(type,...a){if(type!=='webgl2'||!this.classList.contains('bxif-play-canvas'))return native.call(this,type,...a);made++;return after(native.call(this,type,...a));};
  after=gl=>{lost=gl.getExtension('WEBGL_lose_context');lost.loseContext();return gl;};
  let log=again();await until(()=>host.player()?.$video===video,6000,'player with a lost context');await wait(2500);
  check(log.length===0&&made===1&&screen()==='video 1, canvas hidden',`Context lost at creation: the video is never hidden (${screen()})`);
  after=gl=>gl;lost.restoreContext();await until(()=>on(video),5000,'treatment after a context lost at creation');
  check(log.length===1&&log[0][2]>0&&lit(host.player()),'And the treatment starts when the context comes back');
  // No WebGL2, then an init() that rejects: one attempt every few seconds (it was one canvas per frame), video on screen.
  made=0;after=()=>null;log=again();await until(()=>made>0,6000,'first attempt without WebGL2');await wait(2500);
  check(made===1&&!host.player()&&canvasCount()===0&&log.length===0&&getComputedStyle(video).opacity==='1',`Without WebGL2 the video stays and the canvas is not created every frame (${made} in 2.5 s)`);
  after=()=>{throw new Error('forced in test');};await until(()=>made===2,6000,'second attempt');await wait(1500);
  check(made===2&&!host.player()&&canvasCount()===0&&log.length===0,'init() that rejects drops the player and keeps the video on screen');
  after=gl=>gl;await until(()=>on(video),8000,'treatment once WebGL2 works');
  check(made===3&&log.length===1&&log[0][2]>0&&screen()==='video 0, canvas visible',`The video is hidden only after the first frame is on the canvas (${screen()})`);
  HTMLCanvasElement.prototype.getContext=native;}
 running=false;video.srcObject=null;video.remove();await until(()=>!host.player(),3000,'final detach');
 a.close();b.close();
 document.getElementById('result').textContent=JSON.stringify({passed:checks});
})().catch(e=>{document.getElementById('result').textContent=JSON.stringify({error:e.message});console.error(e);});
'''
Path('output/playwright').mkdir(parents=True,exist_ok=True)
Path('output/playwright/play-harness.html').write_text('<!doctype html><meta charset="utf-8"><pre id="result">Running</pre><script src="../../xcloud-enhanced.user.js"></script><script>'+probe+'</script>',encoding='utf-8')
