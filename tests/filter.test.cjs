const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function load(stored){const calls=[];class WebGL2Player{updateFrame(){calls.push('original');}destroy(){calls.push('destroy');}async setupShaders(){}}
 const context={WebGL2Player,window:{setInterval(){return 1;},clearInterval(){},setTimeout(){return 0;},clearTimeout(){},addEventListener(){}},document:{readyState:'loading',addEventListener(){}},localStorage:{getItem:()=>stored,setItem(){}},console};
 vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);vm.runInNewContext(fs.readFileSync('src/image-filter.js','utf8'),context);return {context,calls,player:new WebGL2Player()};}
test('bad saved JSON resets to new conservative settings',()=>{const {context}=load('{broken');assert.equal(context.window.BxImageFilter.settings.cleanup,0);assert.equal(context.window.BxImageFilter.settings.temporal,0);});
test('untouched v9 saved defaults migrate once to the Spec 3 defaults; customised ones stay',()=>{
 const run=(saved,marker)=>{const store={'BxImageFilter.v9':JSON.stringify(saved)};if(marker)store['BxImageFilter.spec3']='1';
  const context={WebGL2Player:class{},window:{setInterval(){return 1;},clearInterval(){},setTimeout(){return 0;},clearTimeout(){},addEventListener(){}},document:{readyState:'loading',addEventListener(){}},localStorage:{getItem:k=>store[k]??null,setItem(k,v){store[k]=v;}},console};
  vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);vm.runInNewContext(fs.readFileSync('src/image-filter.js','utf8'),context);return {s:context.window.BxImageFilter.settings,store};};
 const v9={sharpness:3,cleanup:.5,deband:.3,detail:.2,hud:'full'};
 let r=run(v9,false);assert.equal(r.s.sharpness,2);assert.equal(r.s.cleanup,0);assert.equal(r.s.detail,0);assert.equal(r.s.deband,.6);assert.equal(r.s.hud,'full');assert.equal(r.store['BxImageFilter.spec3'],'1');
 r=run({...v9,sharpness:4},false);assert.equal(r.s.sharpness,4);assert.equal(r.s.cleanup,.5);
 r=run(v9,true);assert.equal(r.s.sharpness,3);assert.equal(r.s.cleanup,.5);});
test('diagnostic does not persist and color defaults stay neutral',()=>{const {context}=load('{"diagnostic":true,"contrast":999}');const a=context.window.BxImageFilter;assert.equal(a.diagnostic,false);assert.equal(a.settings.contrast,1);assert.equal(a.settings.saturation,1);assert.equal(a.status.mode,'waiting');});

test('the scaler choice is saved and validated on load',()=>{
 assert.equal(load('{"scaler":"sgsr"}').context.window.BxImageFilter.settings.scaler,'sgsr');
 assert.equal(load('{"scaler":"bogus"}').context.window.BxImageFilter.settings.scaler,'easu');
 assert.equal(load(null).context.window.BxImageFilter.settings.scaler,'easu');
 const store={};const context={WebGL2Player:class{},window:{setInterval(){return 1;},clearInterval(){},setTimeout(){return 0;},clearTimeout(){},addEventListener(){}},document:{readyState:'loading',addEventListener(){}},localStorage:{getItem:k=>store[k]??null,setItem(k,v){store[k]=v;}},console};
 vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);vm.runInNewContext(fs.readFileSync('src/image-filter.js','utf8'),context);
 const a=context.window.BxImageFilter;context.window.setTimeout=f=>{f();return 0;};
 a.update({scaler:'sgsr'});assert.equal(JSON.parse(store['BxImageFilter.v9']).scaler,'sgsr','saved');
 a.reset();assert.equal(a.settings.scaler,'easu','Restaurar returns to EASU');assert.equal(JSON.parse(store['BxImageFilter.v9']).scaler,'easu');
});
test('low-latency canvas (desynchronized) is off by default, only an explicit true turns it on, Restaurar turns it off',()=>{
 assert.equal(load(null).context.window.BxImageFilter.settings.desynchronized,false);
 assert.equal(load('{"desynchronized":true}').context.window.BxImageFilter.settings.desynchronized,true);
 for(const bad of ['"yes"','1','null'])assert.equal(load(`{"desynchronized":${bad}}`).context.window.BxImageFilter.settings.desynchronized,false,bad);
 const store={};const context={WebGL2Player:class{},window:{setInterval(){return 1;},clearInterval(){},setTimeout(f){f();return 0;},clearTimeout(){},addEventListener(){}},document:{readyState:'loading',addEventListener(){}},localStorage:{getItem:k=>store[k]??null,setItem(k,v){store[k]=v;}},console};
 vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);vm.runInNewContext(fs.readFileSync('src/image-filter.js','utf8'),context);
 const a=context.window.BxImageFilter;a.update({desynchronized:true});assert.equal(JSON.parse(store['BxImageFilter.v9']).desynchronized,true,'saved');
 a.reset();assert.equal(a.settings.desynchronized,false);assert.equal(JSON.parse(store['BxImageFilter.v9']).desynchronized,false);
 // The production context asks for it only from the setting (the attribute is fixed at canvas creation).
 for(const file of ['src/player.js']){const attrs=[...fs.readFileSync(file,'utf8').matchAll(/getContext\(["']webgl2["'],\s*\{([^}]*)\}/g)].map(m=>m[1]);
  assert.ok(attrs.length>0,file);for(const x of attrs)assert.match(x,/desynchronized:\s*globalThis\.BxImageFilter\?\.settings\?\.desynchronized\s*===\s*!0/,file);}
});
test('the renderer choice is saved and validated, Restaurar returns to auto, and it is a live key (no GPU adaptation reset)',()=>{
 assert.equal(load('{"renderer":"webgpu"}').context.window.BxImageFilter.settings.renderer,'webgpu');
 assert.equal(load('{"renderer":"vulkan"}').context.window.BxImageFilter.settings.renderer,'auto');
 const {context}=load(null),a=context.window.BxImageFilter;assert.equal(a.settings.renderer,'auto');assert.equal(a.status.renderer.active,'webgl2');
 const src=fs.readFileSync('src/image-filter.js','utf8');assert.match(src,/LIVE_KEYS=new Set\(\[[^\]]*'renderer'/);
 a.update({renderer:'webgpu'});assert.equal(a.settings.renderer,'webgpu');a.reset();assert.equal(a.settings.renderer,'auto');});
test('paced FPS tracks successful submissions and summarizes at most four times a second',()=>{
 const {context,player}=load(null),api=context.window.BxImageFilter,r=context.BxRestoration;
 let now=0,raf,statsCalls=0,present=true;
 const stats=r.frameStats;r.frameStats=times=>{statsCalls++;return stats(times);};
 context.performance={now:()=>now};context.screen={height:96};context.requestAnimationFrame=fn=>{raf=fn;return 1;};
 const engine={frames:0,budget:{revision:0,cuts:[]},ext:true,outputSize:()=>({width:128,height:96}),render(){this.frames++;return true;},
  present(){now+=3;return present;},diagnostics:{interval(){},dropped(){}}};
 Object.assign(player,{bxEngine:engine,bxRender:engine,gl:{useProgram(){},isContextLost:()=>false},$canvas:{width:128,height:96},$video:{width:128,height:96},targetFps:60});
 Object.assign(api.settings,{fluidity:'balanced',capture:'video'});
 for(let i=0;i<=100;i++){now=100+i*20;player.$video.currentTime=i*.02;player.updateFrame();if(i%2===0){now+=5;raf();}}
 const s=api.status;
 assert.ok(Math.abs(s.fpsTreated-50)<1);assert.ok(Math.abs(s.fpsShown-25)<1);assert.equal(player.bxTiming.lastShown,now);
 assert.ok(statsCalls<=30,'percentile summaries must stay off the frame hot path');
 present=false;
 for(let i=101;i<=220;i++){now=100+i*20;player.$video.currentTime=i*.02;player.updateFrame();raf();}
 assert.equal(s.fpsShown,0);assert.equal(s.pacing,null);assert.ok(s.fpsTreated>49);
});
// Audit 10.2.4 E1: with two frames still on the GPU the next one is not treated (no queue growth); it is counted.
test('updateFrame skips the treatment while the engine reports frames in flight',()=>{
 const {context,player}=load(null),api=context.window.BxImageFilter;let now=0,busy=false,renders=0;
 context.performance={now:()=>now};context.screen={height:96};context.requestAnimationFrame=()=>1;
 const engine={frames:0,budget:{revision:0,cuts:[]},ext:true,outputSize:()=>({width:128,height:96}),render(){renders++;this.frames++;return true;},busy:()=>busy,present:()=>true,diagnostics:{interval(){},dropped(){}}};
 Object.assign(player,{bxEngine:engine,bxRender:engine,gl:{useProgram(){},isContextLost:()=>false},$canvas:{width:128,height:96},$video:{width:128,height:96},targetFps:60});
 Object.assign(api.settings,{fluidity:'off'});
 for(let i=0;i<4;i++){now=100+i*20;player.$video.currentTime=i*.02;player.updateFrame();}
 assert.equal(renders,4);assert.equal(api.status.busySkipped,0);
 busy=true;for(let i=4;i<10;i++){now=100+i*20;player.$video.currentTime=i*.02;player.updateFrame();}
 assert.equal(renders,4,'no frame is queued behind two on the GPU');assert.equal(api.status.busySkipped,6);
 busy=false;now+=20;player.$video.currentTime=1;player.updateFrame();assert.equal(renders,5,'treatment resumes once the GPU catches up');
});
// Audit 10.2.4: the on-screen video height for Auto output is read at most every 500 ms (a layout read can force a
// synchronous layout), and at once when the video size changes.
test('Auto output reads the on-screen size at most every 500 ms',()=>{
 const {context,player}=load(null),api=context.window.BxImageFilter;let now=0,reads=0;
 context.performance={now:()=>now};context.screen={height:96};context.requestAnimationFrame=()=>1;
 const engine={frames:0,budget:{revision:0,cuts:[]},ext:true,outputSize:()=>({width:128,height:96}),render(){this.frames++;return true;},present:()=>true,diagnostics:{interval(){},dropped(){}}};
 Object.assign(player,{bxEngine:engine,bxRender:engine,gl:{useProgram(){},isContextLost:()=>false},$canvas:{width:128,height:96,getBoundingClientRect:()=>{reads++;return {width:256,height:192};}},$video:{width:128,height:96},targetFps:60});
 Object.assign(api.settings,{fluidity:'off',output:'auto'});
 for(let i=0;i<100;i++){now=100+i*20;player.$video.currentTime=i*.02;player.updateFrame();}
 assert.ok(reads>=4&&reads<=5,'reads in 2 s: '+reads);assert.equal(api.status.display,192);
 const before=reads;player.$video.width=64;player.$video.height=48;now+=20;player.$video.currentTime=3;player.updateFrame();assert.equal(reads,before+1,'a new video size reads at once');
});
// Audit 10.2.4: the engine taking over drops its temporal history (it is from frames before the other one drew).
test('a renderer switch drops the temporal history of the engine that takes over',()=>{
 const {context,player}=load(null),api=context.window.BxImageFilter;let now=0;const resets={gl:0,gpu:0};
 context.performance={now:()=>now};context.screen={height:96};context.requestAnimationFrame=()=>1;
 const fake=k=>({frames:0,budget:{revision:0,cuts:[]},ext:true,renderer:k,outputSize:()=>({width:128,height:96}),render(){this.frames++;return true;},present:()=>true,supports:()=>true,resetHistory(){resets[k]++;},diagnostics:{interval(){},dropped(){},event(){}}});
 const gl=fake('gl'),gpu=fake('gpu');
 Object.assign(player,{bxEngine:gl,bxRender:gl,bxGpu:{state:'ready',engine:gpu,canvas:{style:{},width:0,height:0}},gl:{useProgram(){},isContextLost:()=>false},$canvas:{width:128,height:96,style:{},className:''},$video:{width:128,height:96},targetFps:60});
 Object.assign(api.settings,{fluidity:'off',renderer:'webgpu'});
 now=100;player.$video.currentTime=0;player.updateFrame();assert.equal(player.bxRender,gpu);assert.equal(resets.gpu,1,'WebGPU takes over without the history of its last turn');
 gpu.supports=()=>false;now=120;player.$video.currentTime=.02;player.updateFrame();assert.equal(player.bxRender,gl);assert.equal(resets.gl,1);
});
test('no Better xCloud preferences in the API or the support summary',()=>{const {context}=load(null);context.screen={width:1080,height:2400};const a=context.window.BxImageFilter;
 assert.equal(a.nativePref,undefined);assert.equal(a.mountControls,undefined);assert.equal(JSON.parse(a.configText()).betterXcloud,undefined);});
test('saved Nativo loads as CAS',()=>{assert.equal(load('{"sharpening":"native"}').context.window.BxImageFilter.settings.sharpening,'cas');});

// v11.0.2: direct capture paces on the frames' RTP time. VideoFrame.timestamp follows the delivery, not the server.
async function directRun(rtpOf,{mode='max',frames=120,before=()=>{},late=n=>n*7%13}={}){
 const {context,player}=load(null),api=context.window.BxImageFilter,added=[];let now=0,deliver;
 const track={readyState:'live',clone:()=>({stop(){}}),stop(){}};
 Object.assign(context,{performance:{now:()=>now},screen:{height:96},requestAnimationFrame:()=>1,cancelAnimationFrame(){},VideoFrame:class{},
  MediaStreamTrackProcessor:class{constructor(){this.readable={getReader:()=>({read:()=>new Promise(r=>{deliver=r;}),cancel:async()=>{}})};}}});
 const create=context.BxRestoration.createPacer;context.BxRestoration.createPacer=mode=>{const p=create(mode),add=p.add;p.add=f=>{added.push(f);return add(f);};return p;};
 const engine={frames:0,budget:{revision:0,cuts:[]},ext:true,outputSize:()=>({width:128,height:96}),render(){this.frames++;return true;},present:()=>true,resetHistory(){},releasePaced(){},diagnostics:{interval(){},dropped(){}}};
 Object.assign(player,{bxEngine:engine,bxRender:engine,gl:{useProgram(){},isContextLost:()=>false,getError:()=>0,NO_ERROR:0},$canvas:{width:128,height:96},$video:{width:128,height:96,srcObject:{getVideoTracks:()=>[track]}},targetFps:60});
 Object.assign(api.settings,{fluidity:mode,capture:'direct'});player.updateFrame();added.length=0;// The video path draws until the first direct frame.
 // The server is steady (RTP); delivery, and with it the frame timestamp, swings by up to 12 ms.
 for(let n=0;n<frames;n++){before(n,api,player);now=1000+n*1000/30+late(n);const rtpTimestamp=rtpOf(n);deliver({done:false,value:{displayWidth:128,displayHeight:96,timestamp:now*1000,metadata:()=>({rtpTimestamp}),close(){}}});await new Promise(setImmediate);}
 return {api,player,added,server:player.bxTiming.server.map(e=>e[1]).filter(v=>v!==null)};}
const rtpAt=n=>(0xFFFFF000+n*3000)>>>0;// 90 kHz, wrapping around 32 bits
test('direct capture paces and grades the server on the RTP time of the frames',async()=>{
 const {added,server}=await directRun(rtpAt);assert.equal(added.length,120);assert.equal(new Set(added.map(f=>f.clock)).size,1);
 assert.ok(!['frame','rtp',undefined].includes(added[0].clock),'a clock of its own: '+added[0].clock);
 for(let n=1;n<120;n++)assert.ok(Math.abs(added[n].rtp-added[n-1].rtp-1000/30)<1e-6);assert.ok(server.length>50&&server.every(v=>Math.abs(v-1000/30)<1e-6));});
test('without the RTP time direct capture keeps the frame timestamp',async()=>{
 const {added}=await directRun(()=>undefined);assert.ok(added.every(f=>f.clock==='frame'));assert.ok(Math.abs(added[5].rtp-(1000+5*1000/30+35%13))<1e-6);});
test('a frame without RTP time does not switch clocks; losing it for good goes back to the frame timestamp',async()=>{
 const one=await directRun(n=>n%10===5?undefined:rtpAt(n));assert.equal(new Set(one.added.map(f=>f.clock)).size,1);
 for(let n=1;n<120;n++)assert.ok(one.added[n].rtp>one.added[n-1].rtp,'the clock never goes back');assert.ok(one.server.every(v=>Math.abs(v-1000/30)<1e-6),'an estimated time is not a server interval');
 const gone=await directRun(n=>n<40?rtpAt(n):undefined),clocks=gone.added.map(f=>f.clock);assert.equal(clocks[119],'frame');assert.equal(clocks.filter((c,i)=>i&&c!==clocks[i-1]).length,1,'one switch');assert.ok(Math.max(...gone.server)<100,'no interval across the two clocks');});
const ticking=(n,api,player)=>player.bxTiming?.pacer?.tick(1000+n*1000/30);// A display refresh before each frame.
test('only the Máxima paces on the RTP time: the Equilibrada keeps the frame timestamp, and a mode change keeps the queue',async()=>{
 const calm=await directRun(rtpAt,{mode:'balanced',before:ticking});assert.ok(calm.added.every(f=>f.clock==='frame'));
 for(let n=1;n<120;n++)assert.ok(Math.abs(calm.added[n].rtp-calm.added[n-1].rtp-(1000/30+n*7%13-(n-1)*7%13))<1e-6,'its times are the delivery ones, as in v11.0.1');
 assert.equal(calm.api.status.fluidity.clock,'frame');
 let queued;const turn=await directRun(rtpAt,{mode:'balanced',before(n,api,player){if(n===60){queued=player.bxTiming.pacer.pending;api.settings.fluidity='max';}if(n===61)assert.deepEqual(player.bxTiming.pacer.pending.slice(0,queued.length),queued);}});
 assert.deepEqual([...new Set(turn.added.map(f=>f.clock))],['frame','direct-rtp']);assert.equal(turn.added.findIndex(f=>f.clock==='direct-rtp'),60);
});
test('Auto goes to the Máxima at 30 FPS even when one frame in six has no RTP time',async()=>{
 const run=await directRun(n=>n%6===5?undefined:rtpAt(n),{mode:'auto',frames:240});assert.equal(run.player.bxTiming.pacer.mode,'max');
 assert.ok(run.server.length>50&&run.server.every(v=>Math.abs(v-1000/30)<1e-6),'an interval over a frame without the time counts for both');
});
test('the RTP time takes over after 30 frames that have it, whether the first one lacked it or it was lost for a while',async()=>{
 const from=(run,clock)=>run.added.findIndex(f=>f.clock===clock);
 const late=await directRun(n=>n?rtpAt(n):undefined,{before:ticking});assert.equal(late.added[0].clock,'frame');assert.equal(from(late,'direct-rtp'),30);assert.equal(late.api.status.fluidity.clock,'direct-rtp');
 const back=await directRun(n=>n<40||n>=100?rtpAt(n):undefined,{frames:200}),clocks=back.added.map(f=>f.clock).filter((c,i,l)=>c!==l[i-1]);assert.deepEqual(clocks,['direct-rtp','frame','direct-rtp']);
 // A frame without it now and then does not keep it away.
 const gaps=await directRun(n=>n%10?rtpAt(n):undefined,{frames:200});assert.equal(gaps.added.at(-1).clock,'direct-rtp');
});
test('an estimated time that passes the real one after it does not send the clock back, which would restart the pacer',async()=>{
 // A frame without the time, delivered 45 ms late: the estimate from its timestamp goes beyond the next RTP time.
 const {added}=await directRun(n=>n%20===10?undefined:rtpAt(n),{late:n=>n%20===10?45:n%20===11?15:0});
 assert.ok(added[10].rtp-added[9].rtp>2*1000/30);for(let n=1;n<120;n++)assert.ok(added[n].rtp>=added[n-1].rtp,`frame ${n} goes back ${added[n-1].rtp-added[n].rtp} ms`);
 assert.ok(Math.abs(added[119].rtp-added[9].rtp-110*1000/30)<1e-6);
 // A server that starts its clock over is followed.
 const again=await directRun(n=>n<60?rtpAt(n)+900000:n*3000);assert.ok(Math.abs(again.added[119].rtp-again.added[60].rtp-59*1000/30)<1e-6);
});

// v11.0.2: publish() reads the stream's rate band for the engine that draws and shows the GPU limit in use.
test('the engine gets the rate band of the stream, under the FPS limit, and the status the limit in use',()=>{
 const {context,player}=load(null),api=context.window.BxImageFilter;let now=0,frame=0;
 context.performance={now:()=>now};context.screen={height:96};context.requestAnimationFrame=()=>1;
 const engine={frames:0,budget:{revision:0,cuts:[],limitMs:12},ext:true,outputSize:()=>({width:128,height:96}),render(){this.frames++;return true;},present:()=>true,diagnostics:{interval(){},dropped(){}}};
 Object.assign(player,{bxEngine:engine,bxRender:engine,gl:{useProgram(){},isContextLost:()=>false},$canvas:{width:128,height:96},$video:{width:128,height:96},targetFps:60});
 Object.assign(api.settings,{fluidity:'off'});
 const run=(fps,seconds)=>{api.status.net=fps&&{fpsReceived:fps};for(let i=0;i<seconds*20;i++){now+=50;player.$video.currentTime=++frame*.05;player.updateFrame();}return engine.rateBand;};
 assert.equal(run(null,1),null);assert.equal(run(60,1),60);assert.equal(api.status.gpuLimit,12);assert.equal(run(30,2),60);assert.equal(run(30,2),30);
 assert.equal(run(60,4),60);player.targetFps=30;assert.equal(run(60,4),30,'a 30 FPS limit leaves 33 ms per frame too');
});
