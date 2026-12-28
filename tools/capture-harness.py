from pathlib import Path
# Direct capture over a real WebRTC loopback: frames arriving in pairs 3 ms apart are partly skipped by the
# <video> element (one frame per display refresh) but all reach the treatment through the track processor.
probe=r'''
(async()=>{
 const checks=[];function check(ok,label){if(!ok)throw new Error(label);checks.push(label);}
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 // Waits for the condition, at most ms; false when it never held.
 const until=async(fn,ms=8000)=>{const end=performance.now()+ms;while(performance.now()<end){if(fn())return true;await wait(20);}return !!fn();};
 const src=document.createElement('canvas');src.width=320;src.height=180;const ctx=src.getContext('2d');
 const stream=src.captureStream(0),track=stream.getVideoTracks()[0];
 const video=document.createElement('video');video.muted=true;video.autoplay=true;video.playsInline=true;document.body.append(video);
 // WebRTC loopback; its received stream becomes the srcObject of the same <video>, as a reconnect may do.
 const connect=async(track,stream)=>{const a=new RTCPeerConnection(),b=new RTCPeerConnection();
  a.onicecandidate=e=>e.candidate&&b.addIceCandidate(e.candidate);b.onicecandidate=e=>e.candidate&&a.addIceCandidate(e.candidate);
  a.addTrack(track,stream);b.ontrack=e=>{video.srcObject=e.streams[0];video.play().catch(()=>{});};
  await a.setLocalDescription();await b.setRemoteDescription(a.localDescription);await b.setLocalDescription();await a.setRemoteDescription(b.localDescription);return [a,b];};
 // presentedFrames of every callback the product sees: one more each time, plus the jumps queued here, so the number of
 // frames the <video> element skipped is known. (How many it really skips depends on the machine, down to none.)
 const jumps=[],rvfc=video.requestVideoFrameCallback.bind(video);let presentedAt=null,presentedFrames=0;
 video.requestVideoFrameCallback=cb=>rvfc((now,meta)=>{if(presentedAt!==now){presentedAt=now;presentedFrames+=1+(jumps.shift()||0);}cb(now,{...meta,presentedFrames});});
 const loaded=new Promise(r=>video.addEventListener('loadeddata',r,{once:true}));
 const [a,b]=await connect(track,stream);
 let produced=0;const produce=()=>{ctx.fillStyle=`rgb(${(produced*37)%256},${(produced*91)%256},90)`;ctx.fillRect(0,0,320,180);track.requestFrame();produced++;};
 // steady: one frame every 33.3 ms instead of the pairs (each wait makes up for the previous one's error).
 let running=true,steady=false;(async()=>{for(let i=0,next=0;running;i++){produce();next=Math.max(next+1000/30,performance.now());await wait(steady?next-performance.now():i%2?63:3);}})();
 await loaded;
 window.STATES={currentStream:{peerConnection:b}};
 const player=new WebGL2Player(video);await player.setupShaders();
 // Upstream drawFrame: one updateFrame per presented video frame.
 const draw=()=>{if(player.isStopped)return;player.updateFrame();video.requestVideoFrameCallback(draw);};video.requestVideoFrameCallback(draw);
 const api=BxImageFilter;api.update({fluidity:'balanced',capture:'video'});
 await wait(800);
 const measure=async ms=>{const f0=player.bxEngine.frames,p0=produced;await wait(ms);return {rendered:player.bxEngine.frames-f0,produced:produced-p0};};
 const viaVideo=await measure(3000);
 check(api.status.origin.missed===0,`Without a jump in presentedFrames no frame counts as skipped (${api.status.origin.missed} of ${api.status.origin.presented})`);
 jumps.push(2,0,1,0,0,3);
 check(await until(()=>api.status.origin.missed===6),`Video path skips bunched frames: 2, 1 and 3 skipped between callbacks read 6 (${api.status.origin.missed} of ${api.status.origin.presented} in 2 s)`);
 check(api.directSupported(),'Track processor and VideoFrame are available');
 check(await api.startMeasurement(),'Measurement starts on the video path');await wait(500);
 jumps.push(4,0,1);await wait(1000);
 // Record what the pacer schedules after switching sources mid-session (same pacer, new clock).
 const scheduled=[],add=player.bxTiming.pacer.add.bind(player.bxTiming.pacer);player.bxTiming.pacer.add=f=>{scheduled.push(f);return add(f);};
 api.update({capture:'direct'});
 check(await until(()=>api.status.capture.active&&player.bxDirect?.rendered>0),'Direct capture starts with Fluidez on');
 const direct=await measure(3000);
 const leads=scheduled.filter(f=>f.clock&&f.p!=null).map(f=>f.p-f.arrival);
 check(leads.length>40&&leads.filter(v=>Math.abs(v-3)<1e-6).length<leads.length/2,`Pacer schedules direct frames after the switch (${leads.filter(v=>Math.abs(v-3)<1e-6).length} of ${leads.length} at arrival + 3 ms)`);
 {const clocks=[...new Set(scheduled.filter(f=>f.clock).map(f=>f.clock))];check(clocks.join()==='frame'&&api.status.fluidity.clock==='frame',`The Equilibrada paces direct capture on the frame timestamp (${clocks})`);}
 check(player.bxDirect.rtp===true,'The browser gives the RTP time of the direct frames');
 check(direct.rendered>=direct.produced*.9,`Direct capture renders every decoded frame (${direct.rendered} of ${direct.produced})`);
 check(direct.rendered/direct.produced>viaVideo.rendered/viaVideo.produced+.15,`More frames than the video path (${direct.rendered}/${direct.produced} vs ${viaVideo.rendered}/${viaVideo.produced})`);
 check(api.status.fluidity&&api.status.pacing&&api.status.origin.missed===null,'Pacer runs on capture timestamps; video-element skips no longer apply');
 check(player.gl.getError()===player.gl.NO_ERROR,'VideoFrame upload renders without GL errors');
 // Audit 10.2.4 E1: with two frames still on the GPU a direct frame is counted and left untreated; the capture and
 // its origin timing go on (the watchdog sees frames arriving), and treatment resumes when the GPU catches up.
 {const engine=player.bxRender,busy=engine.busy,f0=engine.frames,s0=api.status.busySkipped,o0=player.bxDirect.frames;engine.busy=()=>true;await wait(600);
  const skipped=api.status.busySkipped-s0,rendered=engine.frames-f0,read=player.bxDirect?.frames-o0;engine.busy=busy;await wait(300);
  check(skipped>10&&rendered===0&&read>=skipped&&player.bxDirect&&engine.frames>f0,`A busy GPU leaves direct frames untreated without stopping the capture (${skipped} skipped, ${rendered} rendered, ${read} read)`);}
 // Without VideoFrame metadata, direct-capture arrival is the delivery to the script: not graded as network.
 check(api.status.origin.arrivalNetwork||api.ui.snapshot().gArr==='none',`Delivery time is not graded as network arrival (arrivalNetwork ${api.status.origin.arrivalNetwork})`);
 // Leaving the app mid-measurement: the hidden time is not recorded as a frame interval.
 Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));await wait(1500);
 delete document.hidden;await wait(800);
 // Measurement across the switch: per-segment intervals without mixed clocks, the Fluidez wait, a timeline
 // from the real getStats, the GPU method and the file saved through the Android bridge.
 let savedFile=null;window.BxAndroid={saveFile:(name,mime,text)=>{savedFile={name,mime,text};return 'Downloads/xCloud ImageFilter/'+name;}};
 const report=await api.exportMeasurement();delete window.BxAndroid;
 const segs=report.segments,seg=segs.find(s=>s.config.settings.capture==='direct'&&s.display.count>40);
 check(savedFile&&/^bx-v11\.0\.2-diagnostics-\d+\.json$/.test(savedFile.name)&&JSON.parse(savedFile.text).schema===4,'Measurement is saved through the Android bridge (schema 4)');
 check(seg&&seg.arrival.count>40&&seg.server.count>40&&seg.wait.count>40,`Direct segment records display, arrival, server and wait intervals (${seg&&[seg.display.count,seg.arrival.count,seg.server.count,seg.wait.count]})`);
 // Audit 3.5: the direct segment keeps the main-thread cost per frame and its passes end at present(); the video
 // segment before the switch has the lateness against the expected display time; the switch to direct capture is a dated event.
 check(seg.cpu.count>40&&seg.cpu.meanMs>0&&seg.passes.length>0&&seg.passes.every(p=>/^upload,.*@present$/.test(p.sequence))&&seg.final.name===seg.passes[0].sequence.split(',').pop().replace(/[#@].*$/,''),`Direct segment records the cpu series and deferred pass sequences (${seg.passes[0].sequence}; cpu ${seg.cpu.count} frames, mean ${seg.cpu.meanMs&&seg.cpu.meanMs.toFixed(2)} ms)`);
 const videoSeg=segs.find(s=>s.config.settings.capture!=='direct'&&s.frames>10);
 check(videoSeg&&videoSeg.cpu.count>10&&videoSeg.late.count>10&&videoSeg.late.hitches===null&&Number.isFinite(videoSeg.late.p50)&&videoSeg.late.p95>=videoSeg.late.p50&&videoSeg.late.maxMs>-1,`Video segment records the lateness against the expected display time (p50 ${videoSeg&&videoSeg.late.p50} ms, p95 ${videoSeg&&videoSeg.late.p95} ms, ${videoSeg&&videoSeg.pipeline.count} pipeline samples)`);
 const kinds=[...new Set(report.events.map(e=>e.type))];check(report.events.some(e=>e.type==='capture'&&e.active===true)&&report.events.every(e=>Number.isFinite(e.t)&&e.t>=0),`The switch to direct capture is a dated event (${kinds.join(',')})`);
 const longest=Math.max(...segs.flatMap(s=>[s.server.maxMs||0,s.arrival.maxMs||0]));
 check(longest<500,`No interval spans the switch between clocks (longest ${longest.toFixed(1)} ms)`);
 const shown=Math.max(...segs.map(s=>s.display.maxMs||0)),waited=Math.max(...segs.map(s=>s.wait.maxMs||0));
 check(shown<1000&&waited<1000,`No display or wait interval spans the hidden page (longest ${shown.toFixed(1)} / ${waited.toFixed(1)} ms)`);
 // Without a GPU timer the adaptation follows the decoder's live rate, with no CAS/original reference.
 {const engine=player.bxEngine,timer=engine.ext,cadence=engine.budget.cadence,calls=[];player.bxReferenceFps=null;engine.ext=null;engine.budget.cadence=(...args)=>calls.push(args);await wait(7000);engine.ext=timer;engine.budget.cadence=cadence;
  check(calls.some(([reference,shown,margin])=>reference>=10&&shown>0&&margin===.95),`Without a GPU timer the cadence follows the live decoder rate (${JSON.stringify(calls.map(c=>c.map(v=>typeof v==='number'?Math.round(v*100)/100:v)))})`);}
 const skippedOn=direct=>segs.filter(s=>(s.config.settings.capture==='direct')===direct).reduce((n,s)=>n+s.videoSkipped,0);
 check(segs.every(s=>s.wait.hitches===null&&Number.isInteger(s.videoSkipped))&&skippedOn(false)===5&&skippedOn(true)===0,`Per-segment video skips are recorded: the 4 and 1 skipped on the video path, none on direct capture (${segs.map(s=>s.videoSkipped)})`);
 check(report.status.fluidity?.clock==='frame','The report names the clock of the Fluidez');
 check(report.timeline.length>=2&&report.timeline.every(r=>Number.isFinite(r.t))&&report.timeline.some(r=>r.capture==='direct'&&r.fpsReceived>0&&r.fpsTreated>0&&r.fpsShown>0&&r.bitrateMbps>0),`Timeline has a row per second from getStats (${report.timeline.length} rows)`);
 check(report.metadata.gpuMethod===(player.bxEngine.ext?'timer':'fence')&&report.metadata.refreshMeasuredHz>20&&!('betterXcloud' in report.metadata)&&report.status.capture.active,`Metadata names the GPU method (${report.metadata.gpuMethod}) and the measured refresh (${report.metadata.refreshMeasuredHz} Hz)`);
 if(!player.bxEngine.ext)check(api.status.gpuEstimate?.count>0&&api.status.gpuEstimate.p95>0&&segs.some(s=>s.gpu.count>0),`Without the GPU timer, fences estimate the GPU time (p95 ${api.status.gpuEstimate?.p95?.toFixed(1)} ms)`);
 // The player's FPS limit also applies to direct capture.
 player.setTargetFps(10);const capped=await measure(2000);player.setTargetFps(60);
 check(capped.rendered/2<=12&&capped.rendered>=10,`FPS limit of 10 applies to direct capture (${capped.rendered} in 2 s)`);
 // v11.0.2: real frames over a network that delivers every other one 16 ms late, and one of them 45 ms later still. The Máxima keeps
 // its rhythm after it; the 11.0.1 gave up on it for 3 s, showing part of the frames as they arrived.
 {const Native=window.MediaStreamTrackProcessor;let n=0,late=0,lateAt=null;steady=true;
  window.MediaStreamTrackProcessor=class{constructor(options){const reader=new Native(options).readable.getReader();
   this.readable=new ReadableStream({async pull(c){const {done,value}=await reader.read();if(done)return c.close();
    let ms=n++%2*16;if(ms&&late){ms+=late;late=0;lateAt=performance.now()+ms;}if(ms)await wait(ms);c.enqueue(value);},cancel:e=>reader.cancel(e)},{highWaterMark:0});}};
  api.update({capture:'video',fluidity:'off'});player.updateFrame();api.update({capture:'direct',fluidity:'max'});player.updateFrame();
  const started=await until(()=>player.bxDirect?.rendered>0),pacer=player.bxTiming.pacer,tick=pacer.tick,shown=[];pacer.tick=now=>{const f=tick(now);if(f)shown.push(now);return f;};
  await wait(3500);late=45;await until(()=>lateAt!==null);await wait(2800);
  // Share of the frames held for one refresh too many or too few (30 FPS: 33.3 ms), from 0.3 s after the late frame.
  const off=(from,to)=>{const d=shown.filter(t=>t>=from&&t<to).map((t,i,x)=>i?t-x[i-1]:33.3).slice(1);return [d.filter(v=>Math.abs(v-33.3)>10).length,d.length];},before=off(lateAt-1500,lateAt-100),after=off(lateAt+300,lateAt+2700);
  check(started&&pacer.mode==='max'&&after[1]>50&&after[0]<=after[1]*.08,`The Máxima keeps its rhythm after a 45 ms delay (${after[0]} of ${after[1]} intervals off, ${before[0]} of ${before[1]} before it)`);
  check(api.status.fluidity?.clock==='direct-rtp',`The Máxima paces on the RTP time (${api.status.fluidity?.clock})`);
  window.MediaStreamTrackProcessor=Native;steady=false;api.update({capture:'video',fluidity:'balanced'});player.updateFrame();api.update({capture:'direct'});player.updateFrame();
  check(await until(()=>player.bxDirect?.rendered>0),'Direct capture goes back to the browser\'s processor');}
 const clone=player.bxDirect.track;api.update({capture:'video'});player.updateFrame();
 check(!player.bxDirect&&clone.readyState==='ended'&&!api.status.capture.active,'Switching back stops the cloned track');
 const viaVideoAgain=await measure(1000);check(viaVideoAgain.rendered>0,'Video path resumes');
 api.update({capture:'direct',fluidity:'off'});player.updateFrame();check(!player.bxDirect,'Direct capture needs Fluidez');
 // Fallback when the browser lacks the processor.
 const saved=window.MediaStreamTrackProcessor;delete window.MediaStreamTrackProcessor;
 api.update({fluidity:'balanced',capture:'direct'});await wait(500);
 check(!player.bxDirect&&/indisponível/i.test(api.status.capture.reason),'Unsupported browser falls back to the video path with a reason');
 const fallback=await measure(1000);check(fallback.rendered>0,'Video path keeps rendering after the fallback');
 window.MediaStreamTrackProcessor=saved;api.update({capture:'video'});api.update({capture:'direct'});
 check(await until(()=>player.bxDirect&&api.status.capture.frames>0),'Changing the setting retries direct capture');
 // A reconnect that keeps the <video> and swaps its srcObject. The new picture has another size, so the frames treated
 // name their stream. First while the old connection still delivers, then with the old one dead.
 {const next=[];const swap=async(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d'),st=c.captureStream(30);let on=true,n=0;
   (async()=>{while(on){x.fillStyle=`rgb(90,${(n*37)%256},${(n*91)%256})`;x.fillRect(0,0,w,h);n++;await wait(33);}})();
   next.push({stop(){on=false;},pcs:await connect(st.getVideoTracks()[0],st)});};
  const follows=size=>until(()=>player.bxDirect?.rendered>10&&api.status.capture.active&&api.status.resolution.startsWith(size),6000);
  const seen=()=>`${api.status.resolution}, capture ${api.status.capture.active?'on':'off: '+api.status.capture.reason}`;
  await swap(256,144);check(await follows('256×144'),`Direct capture follows a new srcObject while the old track still delivers (${seen()})`);
  next[0].stop();next[0].pcs[0].getSenders()[0].replaceTrack(null);await wait(1500);
  await swap(192,108);check(await follows('192×108'),`Direct capture follows a new srcObject after the old connection died (${seen()})`);
  for(const s of next){s.stop();for(const pc of s.pcs)pc.close();}}
 const last=player.bxDirect.track;player.destroy();
 check(last.readyState==='ended'&&!api.status.capture.active,'Destroying the player stops direct capture');
 running=false;a.close();b.close();api.update({capture:'video',fluidity:'off'});delete window.STATES;
 document.getElementById('result').textContent=JSON.stringify({passed:checks});
})().catch(e=>{document.getElementById('result').textContent=JSON.stringify({error:e.message});console.error(e);});
'''
# Our WebGL2Player (src/player.js) over this page's BaseCanvasPlayer stub (fixed-size canvas).
original=Path('src/player.js').read_text();a=original.index('class WebGL2Player');b=len(original)
base="\n\nclass BaseCanvasPlayer {\n constructor(type,video){this.$video=video;this.$canvas=document.createElement('canvas');this.$canvas.width=128;this.$canvas.height=96;this.$canvas.style.cssText='width:320px;height:180px';document.body.append(this.$canvas);this.options={processing:'cas',processingMode:'performance',sharpness:2,brightness:100,contrast:100,saturation:100};}\n toFilterId(){return 2;}destroy(){this.isStopped=true;}setTargetFps(t){this.targetFps=t;}\n}\n"
Path('output/playwright').mkdir(parents=True,exist_ok=True)
Path('output/playwright/capture-harness.html').write_text('<!doctype html><meta charset="utf-8"><pre id="result">Running</pre><script src="../restoration.bundle.js"></script><script>'+base+original[a:b]+''.join(Path('src/'+n).read_text() for n in ('image-filter.js','panel.js','hud.js'))+probe+'</script>')
