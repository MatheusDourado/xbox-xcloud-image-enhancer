const {test}=require('node:test'); const assert=require('node:assert/strict'); const fs=require('node:fs'); const vm=require('node:vm');
function api(){const context={globalThis:{},performance}; if(fs.existsSync('src/restoration-engine.js'))vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);return context.globalThis.BxRestoration;}
test('validated settings preserve natural colors and separate modes',()=>{const a=api();assert.ok(a,'engine exported');const s=a.normalize({cleanup:5,temporal:-1,contrast:NaN,mode:'bad'});assert.equal(s.cleanup,1);assert.equal(s.temporal,0);assert.equal(s.contrast,1);assert.equal(s.mode,'filtered');assert.equal(s.shadows,0);});
test('temporal history resets on interruption, resize and backwards time',()=>{const a=api();assert.ok(a);assert.equal(a.historyValid({time:1,w:100,h:100},1.02,100,100),true);for(const [time,w,h]of[[0.5,100,100],[2,100,100],[1.02,200,100]])assert.equal(a.historyValid({time:1,w:100,h:100},time,w,h),false);});
test('sustained GPU overload disables temporal before reducing debanding',()=>{const a=api();assert.ok(a);const p=a.createBudget();p.configure({temporal:1,deband:1},1080);for(let i=0;i<90;i++)p.sample(6);assert.equal(p.temporalAllowed,false);for(let i=0;i<90;i++)p.sample(6);assert.ok(p.debandScale<1);assert.equal(p.p95,6);});
test('reference GPU samples never reduce treatments',()=>{const a=api();const p=a.createBudget();for(let i=0;i<200;i++)p.sample(10,'cas');assert.equal(p.temporalAllowed,true);assert.equal(p.debandScale,1);});
test('without GPU timers adaptation requires a measured reference cadence',()=>{const a=api(),p=a.createBudget();p.configure({temporal:1,deband:1},1080);assert.equal(typeof p.cadence,'function');for(let i=0;i<5;i++)p.cadence(null,20);assert.equal(p.temporalAllowed,true);for(let i=0;i<3;i++)p.cadence(60,45);assert.equal(p.temporalAllowed,false);});

test('forced output uses source aspect ratio independent of screen',()=>{
 const a=api();assert.deepEqual(JSON.parse(JSON.stringify(a.outputSize(1920,1080,'native'))),{width:1920,height:1080});
 assert.deepEqual(JSON.parse(JSON.stringify(a.outputSize(1920,1080,'1440'))),{width:2560,height:1440});
 assert.deepEqual(JSON.parse(JSON.stringify(a.outputSize(1920,1080,'2160'))),{width:3840,height:2160});
 assert.equal(a.outputSize(1280,720,'2160').width,3840);
});
test('manual GPU policy retains temporal and gradients despite high timings or low cadence',()=>{
 const p=api().createBudget();p.limitMs=0;for(let i=0;i<200;i++){p.sample(20);p.cadence(60,20);}
 assert.equal(p.temporalAllowed,true);assert.equal(p.debandScale,1);assert.equal(p.p95,20);
});
test('new controls sanitize saved output, AA and GPU policy',()=>{
 const a=api(),s=a.normalize({output:'invalid',antialias:99,gpuBudget:-5});assert.equal(s.output,'auto');assert.equal(s.antialias,1);assert.equal(s.gpuBudget,6);
 assert.equal(a.normalize({gpuBudget:0,output:'2160'}).gpuBudget,0);
});

test('overload skips disabled temporal and reduces actual debanding work',()=>{
 const p=api().createBudget();p.configure({temporal:0,deband:.3,cleanup:.35,antialias:0,output:'native'},1080);
 for(let i=0;i<90;i++)p.sample(9);
 assert.equal(p.debandTaps,2);
 for(let i=0;i<90;i++)p.sample(9);
 assert.equal(p.debandScale,0);
 for(let i=0;i<90;i++)p.sample(9);
 assert.equal(p.cleanupAllowed,false);
});
test('overload can reduce forced resolution and AA without changing preferences',()=>{
 const a=api(),s=a.normalize({output:'2160',antialias:.5,deband:0,cleanup:0}),p=a.createBudget();p.configure(s,1080);
 for(let i=0;i<90;i++)p.sample(20);
 assert.equal(p.outputFor(s), '1440');
 for(let i=0;i<90;i++)p.sample(20);
 assert.equal(p.outputFor(s), 'native');
 for(let i=0;i<90;i++)p.sample(20);
 assert.equal(p.antialiasAllowed,false);
 assert.equal(s.output,'2160');assert.equal(s.antialias,.5);
 assert.equal(p.outputFor({...s,mode:'cas'}),'2160');
});
test('manual budget bypasses every automatic reduction',()=>{
 const a=api(),s=a.normalize({output:'2160',antialias:1,temporal:1,gpuBudget:0}),p=a.createBudget();p.limitMs=0;p.configure(s,1080);
 for(let i=0;i<1000;i++){p.sample(50);p.cadence(60,10);}
 assert.equal(p.outputFor(s),'2160');assert.equal(p.antialiasAllowed,true);assert.equal(p.cleanupAllowed,true);assert.equal(p.debandTaps,4);
});
test('explicit output below source resolution is retained before adaptation',()=>{
 const a=api(),s=a.normalize({output:'1440'}),p=a.createBudget();p.configure(s,2160);
 assert.equal(p.outputFor(s),'1440');
});

test('v9 sharpening defaults to luma-only USM and keeps every method selectable',()=>{
 const a=api();assert.equal(a.defaults.sharpening,'usm');assert.equal(a.defaults.lumaSharpen,true);assert.equal(a.defaults.sharpness,2);assert.equal(a.defaults.cleanup,0);assert.equal(a.defaults.detail,0);assert.equal(a.defaults.deband,.6);assert.equal(a.presets.v9.values.sharpness,3);assert.equal(a.defaults.spatialMode,'selective');
 for(const m of ['usm','cas','rcas'])assert.equal(a.normalize({sharpening:m}).sharpening,m);
 assert.equal(a.normalize({sharpening:'bad',spatialMode:'bad'}).sharpening,'usm');
 assert.equal(a.normalize({sharpening:'rcas',spatialMode:'legacy'}).spatialMode,'legacy');
 assert.equal(a.normalize({noiseFloor:99}).noiseFloor,8);assert.equal(a.normalize({lumaSharpen:false}).lumaSharpen,false);
});
test('diagnostics are opt-in, segment settings and compute percentiles without mixing modes',()=>{
 const d=api().createDiagnostics();assert.equal(d.frame({},0),null);d.start({test:true});
 const a=d.frame({mode:'cas'},0);d.frame({mode:'cas'},1000);for(let i=1;i<=100;i++)d.sample(a,i);
 const b=d.frame({mode:'filtered'},1100);d.sample(b,2);d.disjoint();d.sample(b,NaN);d.stop();
 const r=d.report();assert.equal(r.segments.length,2);assert.equal(r.segments[0].gpu.p95,95);assert.equal(r.segments[1].gpu.count,1);assert.equal(r.disjoints,1);assert.equal(d.frame({},2000),null);
 d.start();d.sample(a,123);assert.equal(d.report().segments.length,0);
});
// Audit R9: each segment names how its gpu series was timed (timer, timestamp or fence); null without a sample.
test('fence coverage is exported for the actual sampled work, even when both paths share a segment',()=>{
 const d=api().createDiagnostics();d.start();const a=d.frame({},0);d.sample(a,2,'fence','before-final');
 assert.equal(d.report().segments[0].gpu.fenceScope,'before-final');d.sample(a,3,'fence','full-frame');
 assert.equal(d.report().segments[0].gpu.fenceScope,'mixed');
});
test('diagnostics keep the timing method of each segment',()=>{
 const d=api().createDiagnostics();d.start();const a=d.frame({r:'webgl2'},0),b=d.frame({r:'webgpu'},10),c=d.frame({r:'none'},20);
 d.sample(a,4,'fence');d.sample(b,2,'timestamp');d.sample(c,1);d.stop();
 const [x,y,z]=d.report().segments;assert.equal(x.gpu.method,'fence');assert.equal(y.gpu.method,'timestamp');assert.equal(z.gpu.method,null);assert.equal(z.gpu.count,1);
 const e=api().createDiagnostics();e.start();const f=e.frame({},0);e.sample(f,3,'timer');assert.equal(e.report().segments[0].gpu.method,'timer');
});
test('video stats export only allowlisted video counters, no addresses',async()=>{
 const a=api(),rows=new Map([['v',{id:'v',type:'inbound-rtp',kind:'video',framesDecoded:20,powerEfficientDecoder:true,decoderImplementation:'MediaCodec',codecId:'c',address:'private'}],['c',{mimeType:'video/H264',sdpFmtpLine:'profile-level-id=42e01f'}],['ip',{type:'candidate-pair',address:'private'}]]);
 const r=await a.captureVideoStats({videoWidth:1920,videoHeight:1080,currentTime:1,getVideoPlaybackQuality:()=>({totalVideoFrames:20,droppedVideoFrames:1})},{getStats:async()=>rows});
 assert.equal(r.rtc.length,1);assert.equal(r.rtc[0].framesDecoded,20);assert.equal(r.rtc[0].powerEfficientDecoder,true);assert.equal(r.rtc[0].decoderImplementation,'MediaCodec');assert.equal(r.rtc[0].codec.mimeType,'video/H264');assert.ok(!JSON.stringify(r).includes('private'));
});
test('ending a capture keeps the original interruption reason on export',()=>{
 const d=api().createDiagnostics();d.start();d.frame({},0);d.stop('source-changed');d.stop();assert.equal(d.report().stopReason,'source-changed');d.start();assert.equal(d.report().stopReason,null);
});

test('auto output matches the on-screen video height, never above it',()=>{
 const a=api();assert.equal(a.defaults.output,'auto');
 assert.equal(a.resolveOutput('auto',1080,1080),'native');
 assert.equal(a.resolveOutput('auto',864*1.25,1080),'native');
 assert.equal(a.resolveOutput('auto',1110,1080),'native');
 assert.equal(a.resolveOutput('auto',1220,1080),'1216');
 assert.equal(a.resolveOutput('auto',1280,1080),'1280');
 assert.equal(a.resolveOutput('auto',1440,1080),'1440');
 assert.equal(a.resolveOutput('auto',2160,1080),'2160');
 assert.equal(a.resolveOutput('auto',4320,1080),'2160');
 assert.equal(a.resolveOutput('auto',2160,2160),'native');
 assert.equal(a.resolveOutput('auto',0,1080),'native');
 assert.equal(a.resolveOutput('2160',1080,1080),'2160');
 assert.equal(a.normalize({output:'auto'}).output,'auto');
 assert.equal(a.normalize({output:'1216'}).output,'1216');
 assert.equal(a.normalize({output:'99999'}).output,'auto');
 assert.deepEqual(JSON.parse(JSON.stringify(a.outputSize(1920,1080,'1280'))),{width:2276,height:1280});
});
test('display-matched output degrades to native under overload',()=>{
 const a=api(),s=a.normalize({output:'1280',antialias:0,deband:0,cleanup:0}),p=a.createBudget();p.configure(s,1080);
 assert.equal(p.outputFor(s),'1280');
 for(let i=0;i<90;i++)p.sample(20);
 assert.equal(p.outputFor(s),'native');
});
test('v8.5 chroma and detail are bounded and degrade last under overload',()=>{
 const a=api(),s=a.normalize({chroma:7,detail:-1});assert.equal(s.chroma,1);assert.equal(s.detail,0);
 assert.ok(a.defaults.chroma>0&&a.presets.v9.values.detail>0);
 const p=a.createBudget();p.configure({cleanup:.35,deband:0,chroma:.5,detail:.35},1080);
 for(let i=0;i<90;i++)p.sample(9);
 assert.equal(p.cleanupAllowed,false);assert.equal(p.enhanceAllowed,true);
 for(let i=0;i<90;i++)p.sample(9);
 assert.equal(p.enhanceAllowed,false);
});

test('neural restoration is opt-in, bounded and degraded right after AA',()=>{
 const a=api();assert.equal(a.defaults.neural,0);assert.equal(a.normalize({neural:5}).neural,1);assert.equal(a.normalize({neural:-1}).neural,0);
 const p=a.createBudget();p.configure({neural:1,antialias:.5,deband:.3,cleanup:0,output:'native'},1080);
 for(let i=0;i<90;i++)p.sample(20);assert.equal(p.antialiasAllowed,false);assert.equal(p.neuralAllowed,true);
 for(let i=0;i<90;i++)p.sample(20);assert.equal(p.neuralAllowed,false);assert.equal(p.debandScale,1);
});

test('decoder summary reports DT per decoded frame and the decoder kind when exposed',()=>{
 const a=api();
 const d=a.decoderSummary({framesDecoded:100,totalDecodeTime:1},{framesDecoded:160,totalDecodeTime:1.6,powerEfficientDecoder:true,decoderImplementation:'ExternalDecoder (MediaCodecVideoDecoder)'});
 assert.equal(d.kind,'hardware');assert.ok(Math.abs(d.dtMs-10)<1e-9);assert.match(d.implementation,/MediaCodec/);
 assert.equal(a.decoderSummary(null,{framesDecoded:1,totalDecodeTime:0}).dtMs,null);
 assert.equal(a.decoderSummary({framesDecoded:1,totalDecodeTime:0},{framesDecoded:2,totalDecodeTime:.0005,powerEfficientDecoder:false}).kind,'software');
 assert.equal(a.decoderSummary({framesDecoded:1,totalDecodeTime:0},{framesDecoded:2,totalDecodeTime:.0005}).kind,'unknown');
 assert.equal(a.decoderSummary(null,null),null);
});


test('H.264 profile and latency summary from WebRTC stats; codec test removed',()=>{
 const a=api();
 assert.equal(a.h264Profile('level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f'),'High');
 assert.equal(a.h264Profile('profile-level-id=4d001f'),'Main');assert.equal(a.h264Profile('profile-level-id=42e01f'),'Baseline');assert.equal(a.h264Profile(''),null);
 assert.equal(a.filterCodecs,undefined);assert.equal('codec' in a.normalize({codec:'h264high'}),false);
 const d=a.decoderSummary({framesDecoded:0,totalDecodeTime:0,jitterBufferDelay:0,jitterBufferEmittedCount:0},{framesDecoded:30,totalDecodeTime:.3,jitterBufferDelay:.45,jitterBufferEmittedCount:30,framesPerSecond:30});
 assert.ok(Math.abs(d.jitterMs-15)<1e-9);assert.ok(Math.abs(d.dtMs-10)<1e-9);assert.equal(d.fps,30);
});
test('frame pacing reports interval, deviation and hitches',()=>{
 const a=api(),steady=[...Array(61)].map((_,i)=>i*33.3);const s=a.frameStats(steady);
 assert.ok(Math.abs(s.meanMs-33.3)<1e-6&&s.deviationMs<1e-6&&s.hitches===0&&s.frames===60);
 const uneven=[0,33,66,120,133,166,199,260,266];const u=a.frameStats(uneven);assert.equal(u.hitches,2);assert.ok(u.deviationMs>10);
 assert.equal(a.frameStats([0,33]),null);
});
test('smoothing sets the WebRTC video buffer floor and restores the default',()=>{
 const a=api();assert.equal(a.defaults.smoothing,0);assert.equal(a.normalize({smoothing:33}).smoothing,33);assert.equal(a.normalize({smoothing:99}).smoothing,0);
 const video={track:{kind:'video'},jitterBufferTarget:null},audio={track:{kind:'audio'},jitterBufferTarget:null},legacy={track:{kind:'video'},playoutDelayHint:null};
 const peer={getReceivers:()=>[video,audio,legacy]};
 assert.equal(a.applySmoothing(peer,33).applied,2);assert.equal(video.jitterBufferTarget,33);assert.equal(audio.jitterBufferTarget,null);assert.ok(Math.abs(legacy.playoutDelayHint-.033)<1e-9);
 a.applySmoothing(peer,0);assert.equal(video.jitterBufferTarget,null);assert.equal(legacy.playoutDelayHint,null);assert.equal(a.applySmoothing(null,33).state,'waiting');
});

test('pacer turns irregular arrival into a steady display cadence',()=>{
 const a=api();let seed=7;const rnd=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
 const frames=[];let server=0;for(let i=0;i<300;i++){server+=1000/30;frames.push({rtp:server,arrival:server+60+(rnd()<.15?rnd()*20:rnd()*10)});}
 frames.sort((x,y)=>x.arrival-y.arrival);
 const run=mode=>{const p=a.createPacer(mode),shown=[];let i=0;for(let t=0;t<12000;t+=1000/120){while(i<frames.length&&frames[i].arrival<=t){p.add({slot:'s',arrival:frames[i].arrival,rtp:frames[i].rtp});i++;}if(p.tick(t))shown.push(t);}return {stats:a.frameStats(shown.slice(30)),p};};
 const direct=a.frameStats(frames.map(f=>Math.ceil(f.arrival/(1000/120))*(1000/120)).slice(30));
 const balanced=run('balanced'),max=run('max');
 assert.ok(balanced.stats.deviationMs<direct.deviationMs/2&&balanced.stats.hitches===0,'balanced '+JSON.stringify(balanced.stats));
 assert.ok(max.stats.deviationMs<1&&max.stats.hitches===0,'max '+JSON.stringify(max.stats));
 assert.ok(balanced.p.extraDelayMs<15&&max.p.extraDelayMs<25);
 assert.equal(balanced.p.cadenceMs,1000/30);
});
test('pacer at 60 Hz spreads frames captured too close together instead of dropping one (uneven server cadence)',()=>{
 // Field export (Poco F7, Gears 4, 60 Hz panel): the server captures pairs ~8 ms apart followed by a ~25 ms gap.
 // Showing the newest of two due frames dropped 8.9% of them and left a 33 ms hole right after.
 const a=api(),vsync=1000/60,frames=[];let rtp=0;for(let i=0;i<600;i++){rtp+=(i%4===1?8.3:i%4===2?25:1000/60)*1.002;frames.push({rtp,arrival:rtp+30});}
 for(const mode of ['balanced','max']){
  const p=a.createPacer(mode),shown=[];let i=0;
  for(let t=0;t<11000;t+=vsync){while(i<frames.length&&frames[i].arrival<=t){p.add({slot:'s',arrival:frames[i].arrival,rtp:frames[i].rtp});i++;}if(p.tick(t))shown.push(t);}
  const stats=a.frameStats(shown.slice(60));
  assert.ok(p.dropped<=2,mode+' dropped '+p.dropped);// The stream runs 0.2% slower than the display: one repeated frame over the run is the stream's own.
  assert.ok(stats.hitches<=2,mode+' '+JSON.stringify(stats));assert.ok(p.extraDelayMs<40,mode+' delay '+p.extraDelayMs);}
 // Three due at once (a stall): only the newest two matter, one shown now and one kept for the next refresh.
 const p=a.createPacer('balanced');for(let k=0;k<3;k++)p.add({slot:'s'+k,arrival:k,rtp:null});
 assert.equal(p.tick(1e6).slot,'s1');assert.equal(p.dropped,1);assert.equal(p.tick(1e6+vsync).slot,'s2');
});
test('pacer drops the oldest frames when the queue overflows and RTP clock unwraps 32-bit time',()=>{
 const a=api(),p=a.createPacer('balanced');for(let i=0;i<6;i++)p.add({slot:'s'+i,arrival:i,rtp:null});assert.equal(p.queued,3);assert.equal(p.dropped,3);
 const f=p.tick(1e6);assert.equal(f.slot,'s4');assert.equal(p.queued,1);assert.equal(p.dropped,4);
 const clock=a.createRtpClock();assert.equal(clock(0xFFFFFF00),0);assert.ok(Math.abs(clock(0x00000200)-(0x300/90))<1e-9);assert.equal(clock(NaN),null);
 assert.equal(a.defaults.fluidity,'off');assert.equal(a.normalize({fluidity:'max'}).fluidity,'max');assert.equal(a.normalize({fluidity:'x'}).fluidity,'off');
});
test('max pacer locks to 30 FPS despite missing frames and a burst does not change its delay',()=>{
 // Field export (Poco F7): server 34.0 ± 4.7 ms = 30 FPS with 2% of frames missing. A mean cadence of
 // 34 ms drifted the grid until the delay hit its cap and frames were dropped.
 const a=api();let seed=5;const rnd=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
 const frames=[];for(let n=0;n<900;n++){if(rnd()<.02)continue;const rtp=n*1000/30;frames.push({rtp,arrival:rtp+40+rnd()*3+(n>=300&&n<330&&n%10===0?30:0)});}
 for(let i=1;i<frames.length;i++)frames[i].arrival=Math.max(frames[i].arrival,frames[i-1].arrival+.5);
 const p=a.createPacer('max'),shown=[];let i=0;
 for(let t=0;t<31000;t+=1000/120){while(i<frames.length&&frames[i].arrival<=t){p.add({slot:'s',arrival:t,rtp:frames[i].rtp});i++;}const f=p.tick(t+1);if(f)shown.push([t+1,t+1-f.arrival]);}
 assert.equal(p.cadenceMs,1000/30);assert.equal(p.dropped,0);
 const mean=(from,to)=>{const d=shown.filter(([t])=>t>=from&&t<to).map(e=>e[1]);return d.reduce((x,y)=>x+y,0)/d.length;};
 assert.ok(mean(11500,13500)<30&&mean(25000,30000)<30,`delay ${mean(11500,13500)} -> ${mean(25000,30000)} ms`);
 // Calm stream: frames keep whole 30 FPS periods (a missing frame is held for two), none shown early.
 const late=shown.filter(([t])=>t>20000).map(e=>e[0]);for(let k=1;k<late.length;k++)assert.ok(late[k]-late[k-1]>30,'interval '+(late[k]-late[k-1]));
});
// v11.0.2: the Máxima keeps a fixed slack and its rhythm. Seeded network generator (server jitter srv, half-normal transit
// jitter sigma, spikes [per minute, from, to] in ms, share of missing frames, route shift); own: the frame time IS the arrival
// (a browser without the RTP time in its frames), so the jitter sits inside the pacer's reference.
function network(seed,{fps=30,srv=1,sigma=3,spikes=[],ms=60000,miss=0,rate=()=>fps,shift=()=>0,own=false}={}){
 const r=()=>{seed=seed+0x6D2B79F5|0;let t=Math.imul(seed^seed>>>15,1|seed);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;},g=()=>Math.sqrt(-2*Math.log(1-r()))*Math.cos(2*Math.PI*r());
 const out=[];let t=0,rtp=-1,arrival=0;
 while(t<ms){const f=rate(t);t+=1000/f;if(r()<miss)continue;rtp=Math.max(rtp+1,t+g()*srv);let transit=20+shift(t)+Math.abs(g())*sigma;for(const [perMin,lo,hi] of spikes)if(r()<perMin/60/f)transit+=lo+r()*(hi-lo);
  arrival=Math.max(arrival+.5,rtp+transit);out.push({rtp:own?arrival:rtp,arrival});}
 return out;}
// Feeds those frames to a pacer on a display of hz, its ticks up to jitter ms late. skip(t, k): refresh k without a tick; frames are
// lost meanwhile when lose (hidden page) and queued otherwise (slow rAF). One row per frame shown: refresh, time and wait.
function pace(p,frames,{hz=60,ms=60000,jitter=2,skip=()=>false,lose=false}={}){const V=1000/hz,shown=[];let i=0;
 for(let k=0;k*V<ms;k++){const t=k*V+k*7919%101/101*jitter,off=skip(k*V,k);if(off&&!lose)continue;
  for(;i<frames.length&&frames[i].arrival<=t;i++)if(!off)p.add({slot:'s',arrival:frames[i].arrival,rtp:frames[i].rtp,clock:'frame'});
  const f=off?null:p.tick(t);if(f)shown.push({k,t:k*V,wait:t-f.arrival,p:f.p});}
 return shown;}
// Refreshes between consecutive frames shown in [from, to).
const gaps=(shown,from=5000,to=Infinity)=>{const x=shown.filter(e=>e.t>=from&&e.t<to);return x.slice(1).map((e,i)=>e.k-x[i].k);};
const BAD={srv:6,sigma:5,spikes:[[10,15,60]]};
test('max pacer keeps the rhythm after a single late frame',()=>{const a=api();
 for(const own of [false,true])for(let seed=1;seed<=5;seed++){const frames=network(seed,{ms:30000,srv:1,sigma:2,own}),late=frames[400],at=late.arrival;
  late.arrival+=45;for(let i=401;i<frames.length;i++)frames[i].arrival=Math.max(frames[i].arrival,frames[i-1].arrival+.5);if(own)for(const f of frames)f.rtp=f.arrival;
  const shown=pace(a.createPacer('max'),frames,{ms:30000}),off=gaps(shown,at-200).filter(n=>n!==2);
  // The late frame's own interval, then at most two short ones: what does not fit one refresh of delay at once, the rest after 10 s.
  assert.ok(off.length<=3&&off.slice(1).every(n=>n===1),`own ${own} seed ${seed}: ${off} refreshes`);
  // The display stays a refresh later for 10 s, then the wait is back to what it was.
  const waits=shown.filter(e=>e.t>at+12000).map(e=>e.wait);assert.ok(Math.max(...waits)<40,`own ${own} seed ${seed}: wait ${Math.max(...waits)}`);}
});
test('max pacer holds a steady 30 FPS under a bad network',()=>{const a=api(),ms=300000,total={at60:0,own:0};
 for(const hz of [59.94,60,60.06])for(let seed=1;seed<=3;seed++){const p=a.createPacer('max'),shown=pace(p,network(seed,{...BAD,ms}),{hz,ms}),x=shown.filter(e=>e.t>5000);
  const hitches=gaps(shown).filter(n=>n>2).length/(ms-5000)*60000,wait=x.reduce((n,e)=>n+e.wait,0)/x.length;
  // Spikes this often keep the display a refresh later: about 50 ms of wait, against 12 to 28 in a calm network.
  if(hz===60)total.at60+=hitches/3;assert.ok(hitches<=8,`${hz} Hz seed ${seed}: ${hitches} hitches a minute`);assert.ok(wait<=52,`${hz} Hz seed ${seed}: waits ${wait} ms`);assert.equal(p.dropped,0);}
 // The same network with the jitter inside the reference: a little worse, never the 11.0.1 (about 100 a minute).
 for(let seed=1;seed<=3;seed++){const p=a.createPacer('max'),shown=pace(p,network(seed,{...BAD,ms,own:true}),{ms}),hitches=gaps(shown).filter(n=>n>2).length/(ms-5000)*60000;
  total.own+=hitches/3;assert.ok(hitches<=10,`own clock seed ${seed}: ${hitches} hitches a minute`);assert.ok(p.dropped<=1);}
 // Taking a refresh back too soon after a late frame costs 1.5 (RTP) and 3 (own clock) hitches a minute more.
 assert.ok(total.at60<=3.7,`${total.at60} hitches a minute at 60 Hz`);assert.ok(total.own<=9,`${total.own} with its own clock`);
});
test('max pacer stays one refresh later while spikes repeat, and comes back once they stop',()=>{const a=api(),until=300000;
 // A 45 ms spike every 3 s for 5 min, then a calm minute. Hurrying back after each one broke the rhythm twice per spike (17 hitches a minute).
 for(const hz of [59.94,59.95,60,60.06])for(let seed=1;seed<=3;seed++){const frames=network(seed,{ms:until+60000,srv:0,sigma:4});
  for(let i=1;i<frames.length;i++)frames[i].arrival=Math.max(frames[i].arrival+(i%90===60&&frames[i].rtp<until?45:0),frames[i-1].arrival+.5);
  const p=a.createPacer('max'),shown=pace(p,frames,{hz,ms:until+60000}),hitches=gaps(shown,5000,until).filter(n=>n>2).length/(until-5000)*60000,x=shown.filter(e=>e.t>until+30000),wait=x.reduce((n,e)=>n+e.wait,0)/x.length;
  // A display faster than the stream repeats a refresh now and then on its own (3.6 a minute at 60.06 Hz).
  assert.ok(hitches<=2+Math.max(0,hz-60)*60,`${hz} Hz seed ${seed}: ${hitches} hitches a minute`);assert.ok(wait<=30,`${hz} Hz seed ${seed}: still waits ${wait} ms`);assert.equal(p.dropped,0);}
});
test('max pacer waits no more than before in a calm network, even on a display 0.8% slower than twice the stream',()=>{const a=api();
 // There the display falls a refresh behind every 2 s: it must take each one back, not only one in every 10 s.
 for(const hz of [59.5,59.95])for(let seed=1;seed<=3;seed++){const x=pace(a.createPacer('max'),network(seed,{sigma:4}),{hz}).filter(e=>e.t>15000),wait=x.reduce((n,e)=>n+e.wait,0)/x.length;assert.ok(wait<=30,`${hz} Hz seed ${seed}: waits ${wait} ms`);}
});
// Regular stream seen through a systematic swing of swing ms on every other frame: in the clock (delivery regular) or in the delivery.
function swinging(fps,swing,{clock=false,own=false,phase=0,ms=30000}={}){const out=[],C=1000/fps;let arrival=-1;
 for(let n=0;n*C<ms;n++){const odd=n%2*swing;arrival=Math.max(arrival+.5,n*C+20+phase+(clock?0:odd));out.push({arrival,rtp:own?arrival:1000+n*C+(clock?odd:0)});}return out;}
test('max pacer keeps the rate and the rhythm when frames alternate early and late, in the clock or in the delivery',()=>{const a=api();
 // A 18 ms swing read 30 FPS as 15, and one of 10 ms read 60 as 30. Without the RTP time, frames delivered in pairs did the same.
 for(const hz of [60,120])for(const [fps,swings] of [[30,[0,8,14,18,24,30]],[60,[0,5,8,10,14]]])for(const swing of swings)for(const kind of [{clock:true},{},{own:true}])for(let phase=0;phase<4;phase++){
  const p=a.createPacer('max'),shown=pace(p,swinging(fps,swing,{...kind,phase:phase*250/hz}),{hz,ms:30000,jitter:0}),off=gaps(shown,14000).filter(n=>n!==hz/fps),at=`${fps} FPS at ${hz} Hz, ${swing} ms ${JSON.stringify(kind)}, phase ${phase}`;
  assert.equal(p.cadenceMs,1000/fps,at);assert.deepEqual(off,[],at);assert.equal(p.dropped,0,at);}
});
test('max pacer counts a missing frame as two periods, even with one in ten missing',()=>{const a=api();
 for(let seed=1;seed<=4;seed++){const p=a.createPacer('max'),frames=network(seed,{miss:.1,ms:60000}),add=p.add;let wrong=0,n=0;p.add=f=>{add(f);if(++n>60&&p.cadenceMs!==1000/30)wrong++;};
  pace(p,frames,{hz:59.95});assert.ok(wrong<=n*.01,`seed ${seed}: ${wrong} of ${n} frames off 30 FPS`);assert.equal(p.dropped,0);}
});
test('max pacer does not take a hole of five frames for a change of rate',()=>{const a=api();
 for(const fps of [30,60])for(const hz of [60,59.95])for(let seed=1;seed<=3;seed++){const frames=network(seed,{fps,sigma:2}).filter((_,n)=>n%60<55),p=a.createPacer('max'),shown=pace(p,frames,{hz}),off=gaps(shown).filter(n=>n!==60/fps);
  assert.ok(off.length<=55*fps/60+3,`${fps} FPS at ${hz} Hz seed ${seed}: ${off.length} intervals off`);}
});
test('max pacer gives the wait of late frames back after 10 s of calm, in one go and whatever the phase',()=>{const a=api();
 for(const [fps,hz] of [[30,60],[30,59.95],[30,60.06],[30,120],[60,60],[60,59.95],[60,120]])for(const late of [15,30,45,90])for(let phase=0;phase<6;phase++){
  const run=delay=>{const C=1000/fps,frames=[];let arrival=-1;for(let n=0;n*C<32000;n++){arrival=Math.max(arrival+.5,n*C+20+phase*1000/hz/6+(n===5*fps||n===8*fps?delay:0));frames.push({arrival,rtp:n*C});}
   const shown=pace(a.createPacer('max'),frames,{hz,ms:32000,jitter:0}),x=shown.filter(e=>e.t>19200&&e.t<21000);return {wait:x.reduce((n,e)=>n+e.wait,0)/x.length,off:gaps(shown,20000).filter(n=>n!==Math.round(hz/fps)).length};},plain=run(0),hit=run(late),at=`${fps} FPS at ${hz} Hz, ${late} ms late, phase ${phase}`;
  assert.ok(hit.wait<=plain.wait+1000/hz+.7,`${at}: waits ${hit.wait} ms, ${plain.wait} without the late frames`);assert.ok(hit.off<=plain.off+1,`${at}: ${hit.off} intervals off afterwards, ${plain.off} without`);}
});
test('max pacer is steady on the time of each refresh, however late its callback runs',()=>{const a=api(),V=1000/60,frames=network(3,{ms:30000,srv:0,sigma:2});
 const p=a.createPacer('max'),shown=[];let i=0;
 for(let k=0;k*V<30000;k++){const t=k*V,ran=t+k*7919%101/101*15;for(;i<frames.length&&frames[i].arrival<=ran;i++)p.add({slot:'s',arrival:frames[i].arrival,rtp:frames[i].rtp,clock:'direct-rtp'});if(p.tick(t))shown.push({k,t});}
 assert.deepEqual(gaps(shown).filter(n=>n!==2),[]);
 // Arrived after the time of the refresh and before its callback: it can still be shown there.
 const q=a.createPacer('max');let k=0;for(let n=0;n<90;n++){const arrival=n*1000/30+5;for(;k*V<arrival;k++)q.tick(k*V);q.add({slot:n,arrival,rtp:n*1000/30,clock:'direct-rtp'});}
 while(q.queued)q.tick(k++*V);k+=2;const before=q.extraDelayMs;q.add({slot:'late',arrival:k*V+5,rtp:3000,clock:'direct-rtp'});assert.equal(q.tick(k*V)?.slot,'late');assert.ok(q.extraDelayMs>=before*.9-1e-9,'its wait counts as 0, not as negative');
});
test('max pacer at 60 FPS does not stay later when that would overflow the queue',()=>{const a=api(),ms=300000;
 // 120 Hz: the refresh of delay adds up with the frames a 45 ms spike delivers together (three at 60 FPS).
 let dropped=0;for(let seed=1;seed<=3;seed++){const frames=network(seed,{fps:60,ms,srv:0,sigma:4});for(let i=1;i<frames.length;i++)frames[i].arrival=Math.max(frames[i].arrival+(i%180===120?45:0),frames[i-1].arrival+.5);
  const p=a.createPacer('max'),shown=pace(p,frames,{hz:120,ms,jitter:1}),off=gaps(shown).filter(n=>n!==2).length/(ms-5000)*60000;
  dropped+=p.dropped;assert.ok(off<=35,`seed ${seed}: ${off} intervals off a minute`);}
 // A frame dropped every other spike (141 of the 54,000), as when it hurried back after each one, but then 54 intervals were
 // off a minute. The 11.0.1: 484 frames and 1,073 intervals.
 assert.ok(dropped<=143,`dropped ${dropped}`);
});
test('max pacer follows a game going from 60 to 30 FPS and back within 2 s',()=>{const a=api();
 for(const own of [false,true])for(let seed=1;seed<=8;seed++){const p=a.createPacer('max'),shown=pace(p,network(seed,{own,rate:t=>t<20000||t>40000?60:30}),{hz:59.95});
  for(const [at,n] of [[20000,2],[40000,1]]){const around=gaps(shown,at-500,at+3000),after=gaps(shown,at+2000,at+8000);
   assert.ok(Math.max(...around)<=4,`own ${own} seed ${seed} at ${at}: ${Math.max(...around)} refreshes`);
   assert.ok(after.filter(k=>k!==n).length<=1,`own ${own} seed ${seed} at ${at}: ${after}`);}
  assert.ok(p.dropped<=4,`own ${own} seed ${seed}: dropped ${p.dropped}`);}
});
test('max pacer recovers within 2 s from a hidden page and from a slow rAF, with no old frame left on screen',()=>{const a=api();
 for(const [name,skip,lose] of [['hidden 5 s',t=>t>20000&&t<25000,true],['hidden 0.6 s',t=>t>20000&&t<20600,true],['rAF at 2 per second',(t,k)=>t>20000&&t<25000&&k%30>0,false],['rAF at 1 per second',(t,k)=>t>20000&&t<25000&&k%60>0,false]])
  for(let seed=1;seed<=4;seed++){const shown=pace(a.createPacer('max'),network(seed),{skip,lose}),back=lose&&name==='hidden 0.6 s'?20600:25000;
   const old=shown.filter(e=>e.t>back+100&&e.wait>100);assert.equal(old.length,0,`${name} seed ${seed}: a frame ${old[0]?.wait} ms old`);
   // No frame held longer; the refreshes of delay left over are given back one at a time.
   const after=gaps(shown,back+2000).filter(n=>n!==2);assert.ok(after.length<=2&&after.every(n=>n===1),`${name} seed ${seed}: ${after}`);}
});
test('max pacer alternates between the two nearest refresh counts when the cadence does not fit the display',()=>{const a=api();
 for(const [hz,fps,near] of [[75,30,[2,3]],[90,30,[3]],[120,30,[4]],[120,60,[2]],[60,24,[2,3]],[60,25,[2,3]],[60,28,[2,3]]])for(let seed=1;seed<=3;seed++){
  const p=a.createPacer('max'),shown=pace(p,network(seed,{fps}),{hz}),off=gaps(shown).filter(n=>!near.includes(n));
  assert.ok(off.length<=5,`${fps} FPS at ${hz} Hz seed ${seed}: ${off.length} of ${shown.length} off`);assert.equal(p.dropped,0);
  assert.ok(Math.abs(p.cadenceMs-1000/fps)<.5,`${fps} FPS reads ${p.cadenceMs} ms`);}
});
test('max pacer settles within 1 s after a lasting change of transit',()=>{const a=api();
 for(let seed=1;seed<=5;seed++){const shown=pace(a.createPacer('max'),network(seed,{shift:t=>t>20000&&t<40000?60:0}));
  for(const at of [20000,40000]){const x=shown.filter(e=>e.t>at+1000&&e.t<at+10000),wait=x.reduce((n,e)=>n+e.wait,0)/x.length;
   assert.ok(wait>5&&wait<50,`seed ${seed} at ${at}: waits ${wait} ms`);assert.ok(gaps(shown,at+1000,at+10000).filter(n=>n!==2).length<=2,`seed ${seed} at ${at}: rhythm`);}}
});
test('max pacer gives back the slot a late frame jumped when its clock is the arrival itself',()=>{const a=api();
 // Every frame 20 ms after its slot; one 45 ms later, which reads as two periods. The next ones must keep their own times.
 const run=late=>{const p=a.createPacer('max'),frames=Array.from({length:300},(_,n)=>{const arrival=n*1000/30+20+(n===200?late:0);return {slot:n,arrival,rtp:arrival,clock:'frame'};});
  frames[201].arrival=frames[201].rtp=Math.max(frames[201].arrival,frames[200].arrival+.5);for(const f of frames){p.add(f);p.tick(f.arrival);}return frames;};
 const calm=run(0),late=run(45);for(let n=202;n<230;n++)assert.ok(Math.abs(late[n].p-calm[n].p)<6,`frame ${n} scheduled ${late[n].p-calm[n].p} ms away from its time`);
});
test('max pacer reads the new cadence as soon as most recent intervals belong to it',()=>{const a=api(),p=a.createPacer('max');let t=0;
 const feed=(ms,until)=>{for(let n=1;n<=60;n++){t+=ms;p.add({slot:'s',arrival:t+20,rtp:t,clock:'frame'});p.tick(t+20);if(Math.abs(p.cadenceMs-until)<1e-9)return n;}return Infinity;};
 for(let n=0;n<60;n++)feed(1000/60,NaN);assert.equal(p.cadenceMs,1000/60);
 const down=feed(1000/30,1000/30);assert.ok(down<=16,`60 to 30 FPS took ${down} frames`);for(let n=0;n<2;n++)feed(1000/30,NaN);
 const up=feed(1000/60,1000/60);assert.ok(up<=16,`30 to 60 FPS took ${up} frames`);
});
test('max pacer drops the wait of a stall as soon as the network drains it',()=>{const a=api();
 // Shape of a real Wi-Fi stall: half a second late for a second, then the backlog arrives every 10 ms.
 const frames=[];let arrival=0;for(let n=0;n<900;n++){const rtp=n*1000/30;arrival=Math.max(arrival+10,rtp+(n>=300&&n<330?520:20));frames.push({rtp,arrival});}
 const p=a.createPacer('max'),shown=pace(p,frames,{ms:29000}),planned=shown.filter(e=>e.t>10000).map(e=>e.p-(e.t-e.wait));
 assert.ok(Math.max(...planned)<=2*1000/30+1,`a frame was scheduled ${Math.max(...planned)} ms after it arrived`);
 const after=shown.filter(e=>e.t>12500).map(e=>e.wait);assert.ok(Math.max(...after)<60,`waits ${Math.max(...after)} ms after the stall`);
});
test('setMode keeps queued frames',()=>{const a=api(),V=1000/60;
 for(const [from,to] of [['balanced','max'],['max','balanced']])for(const late of [0,500]){const p=a.createPacer(from);let n=0,t=0,clock=0;
  for(;n<60;n++){clock=n*1000/30;for(;t<clock;t+=V)p.tick(t);p.add({slot:n,arrival:clock,rtp:clock,clock:'frame'});}
  while(p.queued)p.tick(t+=V);for(let i=0;i<3;i++)p.add({slot:'q'+i,arrival:t+i,rtp:t+i*8,clock:'frame'});
  p.setMode(to);assert.equal(p.mode,to);assert.equal(p.queued,3);
  const seen=[];for(t+=late;seen.length<3&&t<1e4;t+=V){const f=p.tick(t);if(f)seen.push(f.slot);}
  assert.deepEqual(seen,['q0','q1','q2'],`${from} to ${to}, ${late} ms late`);assert.equal(p.dropped,0);}
});
test('a mode change with a full queue drops no frame',()=>{const a=api(),V=1000/60;
 for(const [from,to] of [['balanced','max'],['max','balanced']]){const p=a.createPacer(from);for(let i=0;i<3;i++)p.add({slot:'q'+i,arrival:i,rtp:i*8,clock:'frame'});
  p.setMode(to);p.add({slot:'q3',arrival:3,rtp:24,clock:'frame'});assert.equal(p.dropped,0);assert.equal(p.queued,4);const seen=[];for(let t=20;t<1000;t+=V){const f=p.tick(t);if(f)seen.push(f.slot);}
  assert.deepEqual(seen,['q0','q1','q2','q3'],`${from} to ${to}`);assert.equal(p.dropped,0);
  // Only while a frame of the old mode waits: after it the queue holds three again.
  for(let i=0;i<4;i++)p.add({slot:'r'+i,arrival:2000+i,rtp:2000+i*8,clock:'frame'});assert.equal(p.queued,3);assert.equal(p.dropped,1);}
});
test('stream summary reports bitrate, loss and mean QP between two snapshots',()=>{
 const a=api(),prev={timestamp:1000,bytesReceived:0,packetsLost:5,packetsReceived:1000,qpSum:0,framesDecoded:0,framesDropped:1,freezeCount:0};
 const s=a.streamSummary(prev,{timestamp:3000,bytesReceived:4e6,packetsLost:7,packetsReceived:1198,qpSum:1740,framesDecoded:60,framesDropped:3,freezeCount:1,frameWidth:1920,frameHeight:1080});
 assert.equal(s.bitrateMbps,16);assert.equal(s.lossPct,1);assert.equal(s.qp,29);assert.equal(s.framesDropped,2);assert.equal(s.freezes,1);assert.equal(s.height,1080);
 const first=a.streamSummary(null,{timestamp:1,bytesReceived:9});assert.equal(first.bitrateMbps,null);assert.equal(first.qp,null);assert.equal(a.streamSummary(prev,null),null);
});
test('compression level is neutral at QP 28 and bounded, presets are recognised',()=>{
 const a=api();assert.equal(a.compressionLevel(28),.5);assert.equal(a.compressionLevel(10),0);assert.equal(a.compressionLevel(51),1);assert.equal(a.compressionLevel(NaN),null);
 assert.deepEqual({...a.compressionScales(.5)},{cleanup:1,deband:1,detail:1});
 const clean=a.compressionScales(0),heavy=a.compressionScales(1);assert.ok(clean.cleanup<1&&clean.detail>1&&heavy.cleanup>1&&heavy.detail<1);
 assert.equal(a.presetOf(a.normalize({})),'natural');
 for(const [key,p] of Object.entries(a.presets)){const s={...a.normalize({}),...p.values};assert.equal(a.presetOf(s),key);assert.deepEqual({...a.normalize(s)},s,key+' values are valid settings');}
 assert.equal(a.presetOf({...a.normalize({}),sharpness:3.5}),'custom');
 assert.equal(a.normalize({capture:'direct'}).capture,'direct');assert.equal(a.normalize({capture:'x'}).capture,'video');assert.equal(a.normalize({hud:'full',hudPosition:'bottom-right'}).hudPosition,'bottom-right');assert.equal(a.normalize({adaptive:false}).adaptive,false);
});
test('pacer restarts its clock when the frame source changes, so pacing keeps working',()=>{
 // Video path: RTP clock from 0. Direct capture: VideoFrame times since boot (~2.7e6 ms).
 for(const mode of ['balanced','max']){
  const a=api(),p=a.createPacer(mode),leads=[];let t=0,n=0;
  const feed=(count,clock,epoch)=>{for(let i=0;i<count;i++,n++){const capture=n*1000/30,arrival=capture+40+(n%3)*6;
   while(t<arrival){t+=1000/120;const f=p.tick(t);if(f&&f.clock==='frame')leads.push(f.p-f.arrival);}
   p.add({slot:'s',arrival,rtp:capture+epoch,clock});}};
  feed(120,undefined,0);feed(120,'frame',2.7e6);
  const clamped=leads.filter(v=>Math.abs(v-3)<1e-9).length;
  // The latest frames of the window are scheduled at arrival + 3 ms by design; with mixed clocks all were.
  assert.ok(leads.length>100&&clamped<leads.length/2&&Math.max(...leads)>10,`${mode}: ${clamped} of ${leads.length} frames clamped to arrival + 3 ms`);
 }
 const p=api().createPacer('balanced');p.add({slot:'a',arrival:0,rtp:0});p.tick(100);p.add({slot:'b',arrival:5000,rtp:4000});assert.ok(p.tick(6000),'a jump of seconds restarts instead of scheduling far away');
});
test('diagnostics continue a segment when a configuration returns and explain the limit',()=>{
 const d=api().createDiagnostics();d.start();
 for(let i=0;i<10;i++){d.frame({level:i%2},i*100);d.frame({level:i%2},i*100+50);}
 const r=d.report();assert.equal(r.segments.length,2);assert.equal(r.segments[0].frames,10);assert.equal(r.segments[0].durationMs,250);assert.equal(r.segments[0].drawFps,20);
 const e=api().createDiagnostics();e.start();for(let i=0;i<300;i++)e.frame({i},i);assert.equal(e.active,false);assert.match(e.report().stopReason,/limite/);
});
test('bits per pixel stand in for a missing QP: neutral at 0.12, 4 QP per doubling, bounded',()=>{
 const a=api();assert.equal(a.qpFromBitsPerPixel(.12),28);assert.equal(a.qpFromBitsPerPixel(.24),24);assert.equal(a.qpFromBitsPerPixel(.06),32);
 assert.equal(a.qpFromBitsPerPixel(0),null);assert.equal(a.qpFromBitsPerPixel(NaN),null);assert.equal(a.qpFromBitsPerPixel(1e-9),51);assert.equal(a.qpFromBitsPerPixel(1e9),0);
 const s=a.streamSummary({timestamp:0,bytesReceived:0,framesDecoded:0},{timestamp:1000,bytesReceived:1555200,framesDecoded:30,frameWidth:1920,frameHeight:1080});
 assert.ok(Math.abs(s.bitsPerPixel-.2)<1e-12);assert.equal(s.qp,null);
 assert.equal(a.streamSummary(null,{timestamp:1,bytesReceived:9,framesDecoded:30,frameWidth:1920,frameHeight:1080}).bitsPerPixel,null);
 assert.equal(a.streamSummary({timestamp:0,bytesReceived:0,framesDecoded:0},{timestamp:1000,bytesReceived:9,framesDecoded:30}).bitsPerPixel,null,'no frame size, no estimate');
});
test('measurement keeps display, arrival, server and wait intervals per segment, pacer drops and a timeline',()=>{
 const d=api().createDiagnostics();d.interval('display',33);d.timeline({x:1});d.dropped(3);
 d.start({a:1});d.interval('display',33);d.frame({mode:'filtered'},0);
 for(const v of [33,33,34,33,66,33])d.interval('display',v);
 d.interval('arrival',30);d.interval('server',33.3333);d.interval('wait',5);d.interval('gpu',1);d.interval('frames',1);d.interval('display',NaN);d.interval('display',-1);
 d.dropped(2);d.dropped(0);d.timeline({fpsReceived:30,rttMs:20.456,qp:null,capture:'direct',bad:NaN,missing:undefined});d.annotate({refreshMeasuredHz:120});
 d.frame({mode:'cas'},100);d.interval('display',16);d.stop();d.interval('display',99);d.annotate({late:true});d.timeline({late:1});
 const r=d.report(),[a,b]=r.segments;
 assert.equal(r.schema,4);assert.equal(r.version,'11.0.2');assert.equal(r.metadata.a,1);assert.equal(r.metadata.refreshMeasuredHz,120);assert.equal(r.metadata.late,undefined);
 assert.equal(a.display.count,6);assert.equal(a.display.p50,33);assert.equal(a.display.hitches,1);assert.equal(a.display.maxMs,66);assert.equal(a.display.samplesMs.length,6);
 assert.equal(a.arrival.count,1);assert.deepEqual([...a.server.samplesMs],[33.33]);assert.equal(a.wait.p95,5);assert.equal(a.pacerDropped,2);assert.equal(a.gpu.count,0);
 assert.equal(b.display.count,1);assert.equal(b.pacerDropped,0);assert.equal(b.arrival.count,0);assert.equal(b.arrival.p95,null);
 assert.equal(r.timeline.length,1);const row=r.timeline[0];
 assert.equal(row.rttMs,20.46);assert.equal(row.qp,null);assert.equal(row.capture,'direct');assert.equal(row.bad,null);assert.equal(row.missing,null);assert.ok(Number.isFinite(row.t));
 d.start();assert.equal(d.report().timeline.length,0);assert.equal(d.report().segments.length,0);
});
test('measurement summaries cover long sessions and the export keeps sample arrays on one line',()=>{
 const context={globalThis:{}};vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);const a=context.globalThis.BxRestoration;
 const d=a.createDiagnostics();d.start();d.frame({},0);
 for(let i=0;i<310000;i++)d.interval('display',i%100?16.7:33.4);
 for(let i=0;i<10;i++)d.interval('wait',i);d.skipped(2);d.skipped(0);for(let i=0;i<3601;i++)d.timeline({fpsReceived:60,bitsPerPixel:.123456});
 const r=d.report(),seg=r.segments[0],x=seg.display;
 assert.equal(x.count,310000);assert.equal(x.samplesMs.length,300000);assert.equal(x.samplesTruncated,true);assert.equal(x.p50,16.7);assert.equal(x.p99,16.7);assert.equal(x.maxMs,33.4);assert.equal(x.hitches,3100);
 assert.ok(Math.abs(x.meanMs-(16.7*.99+33.4*.01))<1e-6);assert.ok(Math.abs(x.deviationMs-Math.sqrt(.99*.01)*16.7)<1e-6);
 assert.equal(seg.wait.count,10,'summaries continue after the raw cap');assert.equal(seg.wait.samplesTruncated,true);assert.equal(seg.wait.hitches,null);assert.equal(seg.wait.p50,4);
 assert.equal(r.truncated,true);assert.equal(seg.videoSkipped,2);assert.equal(r.timeline.length,3600);assert.equal(r.timeline[0].bitsPerPixel,.1235);
 let saved=null;context.globalThis.BxAndroid={saveFile:(name,mime,text)=>{saved={name,mime,text};return 'Downloads/xCloud ImageFilter/'+name;}};
 const small=a.createDiagnostics();small.start();small.frame({},0);for(const v of [16.7,16.6,33.3])small.interval('display',v);
 assert.equal(a.downloadReport(small.report()),'Downloads/xCloud ImageFilter/'+saved.name);
 assert.match(saved.name,/^bx-v11\.0\.2-diagnostics-\d+\.json$/);assert.match(saved.text,/"samplesMs": \[16\.7,16\.6,33\.3\]/);assert.match(saved.text,/"samplesMs": \[\]/);
 const back=JSON.parse(saved.text);assert.equal(back.segments[0].display.count,3);assert.equal(back.truncated,false);assert.equal(back.sampleLimit.intervals,300000);
});
// Review of v10.1.0: the cpu/late/pipeline series have their own raw pool, so a 60 FPS video session with Fluidez
// (7 series per frame) keeps raw display/arrival/server/wait samples as long as schema 2 did (75 000 frames).
test('measurement keeps the raw frame intervals in a pool apart from the per-frame costs',()=>{
 const d=api().createDiagnostics();d.start();d.frame({},0);
 const frame=['display','arrival','server','wait'],cost=['cpu','late','pipeline'];
 for(let i=0;i<74999;i++)for(const k of [...frame,...cost])d.interval(k,16.7);
 assert.equal(d.report().truncated,false,'below 300 000 frame samples nothing is truncated');for(const k of [...frame,...cost])d.interval(k,16.7);
 let seg=d.report().segments[0];
 for(const k of frame)assert.equal(seg[k].samplesTruncated,false,k+' keeps raw samples through 75 000 frames with 7 series');
 for(const k of cost)assert.equal(seg[k].samplesTruncated,false);assert.equal(seg.cpu.samplesMs.length,75000);assert.equal(d.report().truncated,true,'the frame pool is full');
 for(const k of frame)d.interval(k,16.7);seg=d.report().segments[0];
 for(const k of frame)assert.equal(seg[k].samplesTruncated,true,k+' is cut at 300 000 raw samples of its pool');assert.equal(seg.display.samplesMs.length,75000);assert.equal(seg.display.count,75001);
 for(const k of cost)assert.equal(seg[k].samplesTruncated,false,k+' is not cut by the frame pool');assert.equal(d.report().truncated,true);
 for(let i=0;i<25000;i++)for(const k of cost)d.interval(k,1);seg=d.report().segments[0];
 assert.equal(seg.cpu.samplesMs.length,100000);assert.equal(seg.cpu.samplesTruncated,false);d.interval('late',1);assert.equal(d.report().segments[0].late.samplesTruncated,true,'the cost pool is cut on its own');
});

test('without GPU timers the live decoder rate is the reference, under the FPS limit',()=>{const a=api();
 assert.equal(a.liveCadence(30,60),30);assert.equal(a.liveCadence(60,30),30);assert.equal(a.liveCadence(60,0),60);
 assert.equal(a.liveCadence(null,60),null);assert.equal(a.liveCadence(undefined,60),null);assert.equal(a.liveCadence(4,60),null);
});
test('a sustained gap to the live rate reduces the treatment; a healthy or stalled stream does not',()=>{const a=api(),setup=()=>{const p=a.createBudget();p.limitMs=6;p.configure({deband:.3,cleanup:.5,output:'native'},1080);return p;};
 const overloaded=setup();for(let i=0;i<3;i++)overloaded.cadence(a.liveCadence(30,60),26,.95);assert.equal(overloaded.revision,1);
 const healthy=setup();for(let i=0;i<30;i++)healthy.cadence(a.liveCadence(30,60),29.4,.95);assert.equal(healthy.revision,0);
 const stalled=setup();for(let i=0;i<30;i++)stalled.cadence(a.liveCadence(3,60),3,.95);assert.equal(stalled.revision,0);
 const network=setup();for(let i=0;i<30;i++)network.cadence(a.liveCadence(18,60),18,.95);assert.equal(network.revision,0);
});
test('the video element keeps a wider margin for frames it skips without overload',()=>{const a=api(),p=a.createBudget();p.limitMs=6;p.configure({deband:.3,output:'native'},1080);
 for(let i=0;i<30;i++)p.cadence(30,29.4*.97,.9);assert.equal(p.revision,0);
 for(let i=0;i<3;i++)p.cadence(30,26,.9);assert.equal(p.revision,1);
});
// Spec 3 item 6: margin per path and target rate.
test('cadence margin: 20% on the video path at 60 FPS, 10% at 30 FPS, 5% with direct capture',()=>{const a=api();
 assert.equal(a.cadenceMargin(false,60),.8);assert.equal(a.cadenceMargin(false,30),.9);assert.equal(a.cadenceMargin(true,60),.95);assert.equal(a.cadenceMargin(true,30),.95);
 const setup=()=>{const p=a.createBudget();p.limitMs=6;p.configure({deband:.3,cleanup:.5,output:'native'},1080);return p;};
 const run=(direct,live,shown,windows)=>{const p=setup(),ref=a.liveCadence(live,60);for(let i=0;i<windows;i++)p.cadence(ref,shown,a.cadenceMargin(direct,ref));return p.revision;};
 // The <video> element at 60 FPS loses 5-17% with an idle GPU: 12% must not reduce, even for a minute.
 assert.equal(run(false,60,60*.88,30),0);
 // A sustained 30% fall does, at 60 and at 30 FPS.
 assert.equal(run(false,60,60*.7,3),1);assert.equal(run(false,30,30*.7,3),1);
 // 30 FPS keeps 10%: 12% reduces, 8% does not.
 assert.equal(run(false,30,30*.88,3),1);assert.equal(run(false,30,30*.92,30),0);
 // Direct capture keeps 5%: 8% reduces at either rate.
 assert.equal(run(true,60,60*.92,3),1);assert.equal(run(true,30,30*.92,3),1);
 // Two windows over the margin are not sustained.
 assert.equal(run(false,60,60*.7,2),0);
});
test('fence trend is only a warning: 3 windows above 1.5 intervals, never a reduction',()=>{const a=api(),p=a.createBudget();p.limitMs=6;p.configure({deband:.3,output:'native'},1080);
 assert.equal(p.fenceTrend(41.7,60),false);assert.equal(p.fenceTrend(41.7,60),false);assert.equal(p.fenceTrend(41.7,60),true);assert.equal(p.revision,0);
 assert.equal(p.fenceTrend(15,60),false);assert.equal(p.fenceTrend(null,60),false);
 // 30 FPS: 1.5 x 33.3 ms = 50 ms; the Spec 3 default measured 0.4-0.7 interval.
 for(let i=0;i<5;i++)assert.equal(p.fenceTrend(21.5,30),false);
 for(let i=0;i<3;i++)p.fenceTrend(51,30);assert.equal(p.fenceOver,3);assert.equal(p.revision,0);
});
// Spec 3: compiled spatial variants, mediump only where mediump is real half precision.
function fakeGl(precision){const calls={programs:0};return new Proxy({},{get(_,k){
 if(k==='calls')return calls;if(k==='getShaderPrecisionFormat')return ()=>precision===null?null:({precision,rangeMin:15,rangeMax:15});
 if(k==='getExtension')return ()=>null;if(k==='createProgram')return ()=>{calls.programs++;return {};};
 if(typeof k==='string'&&/^[A-Z][A-Z0-9_]+$/.test(k))return k;return ()=>true;}});}
const spatialUniforms={cleanup:0,deband:.6,chroma:.75,detail:0,antialias:0,debandTaps:4,quantize:true,selective:true};
test('spatial precision is mediump only for half-precision mediump GPUs, unless forced',()=>{const a=api();
 assert.equal(a.spatialPrecision(fakeGl(10)),'mediump');assert.equal(a.spatialPrecision(fakeGl(23)),'highp');assert.equal(a.spatialPrecision(fakeGl(null)),'highp');
 assert.equal(a.spatialPrecision({getShaderPrecisionFormat(){throw new Error('lost');}}),'highp');
 assert.equal(a.spatialPrecision(fakeGl(10),'highp'),'highp');assert.equal(a.spatialPrecision(fakeGl(23),'mediump'),'mediump');});
test('spatial profile keys on enabled filters and flags, not on strengths',()=>{const a=api(),key=u=>a.spatialKey(a.spatialProfile(u,'mediump'));
 assert.equal(key(spatialUniforms),'mediump.0.1.4.1.0.0.1.1.0');
 assert.equal(key({...spatialUniforms,deband:.78,chroma:.4}),key(spatialUniforms),'compression adaptation must not recompile');
 assert.notEqual(key({...spatialUniforms,debandTaps:2}),key(spatialUniforms),'adaptation step to 2 taps is a new variant');
 assert.equal(a.spatialProfile({...spatialUniforms,deband:0}).taps,0);assert.equal(a.spatialProfile({...spatialUniforms,debandTaps:2.5}).taps,3);
 assert.notEqual(key({...spatialUniforms,quantize:false}),key(spatialUniforms));assert.equal(a.spatialProfile(spatialUniforms).precision,'highp');});
test('spatial variant source defines the profile right after #version',()=>{const a=api(),code=a.spatialSource('#version 300 es\nvoid main(){}',a.spatialProfile(spatialUniforms,'mediump'));
 const lines=code.split('\n');assert.equal(lines[0],'#version 300 es');for(const d of ['SPATIAL_FIXED 1','SPATIAL_PRECISION mediump','SPATIAL_TAPS 4.0','SPATIAL_QUANTIZE true','SPATIAL_SELECTIVE true','SPATIAL_CLEANUP 0','SPATIAL_DEBAND 1','SPATIAL_CHROMA 1','SPATIAL_DETAIL 0','SPATIAL_ANTIALIAS 0'])assert.ok(lines.includes('#define '+d),d);});
test('engine pre-warms the default spatial variant and never compiles per frame',()=>{const a=api(),gl=fakeGl(10),shaders={spatial:'#version 300 es\nvoid main(){}',copy:'#version 300 es\nvoid main(){}'};
 const e=new a.Engine(gl,shaders);assert.equal(gl.calls.programs,3,'two shaders and the default variant');assert.equal(e.spatialPrecision,'mediump');
 const name=e.spatialVariant(spatialUniforms);assert.match(name,/^spatial@mediump\./);
 for(let i=0;i<50;i++){e.frames++;assert.equal(e.spatialVariant({...spatialUniforms,deband:.5+i/100}),name);}assert.equal(gl.calls.programs,3);
 const other={...spatialUniforms,debandTaps:2};assert.equal(e.spatialVariant(other),'spatial','generic shader while the new variant compiles');assert.equal(e.spatialVariant(other),'spatial');assert.equal(gl.calls.programs,4);
 // Audit 10.2.4: without KHR_parallel_shader_compile the link status (a blocking read) waits 8 frames, not 1.
 for(let i=1;i<8;i++){e.frames++;assert.equal(e.spatialVariant(other),'spatial','frame '+i+': still the generic shader');}
 e.frames++;assert.match(e.spatialVariant(other),/^spatial@mediump\.0\.1\.2\./);assert.equal(gl.calls.programs,4);
 assert.equal(new a.Engine(fakeGl(23),shaders).spatialVariant(spatialUniforms).split('.')[0],'spatial@highp');
 assert.equal(new a.Engine(fakeGl(10),shaders,{spatialVariants:false}).spatialVariant(spatialUniforms),'spatial');});
test('spatial variant cache keeps at most eight programs',()=>{const a=api(),gl=fakeGl(10),e=new a.Engine(gl,{spatial:'#version 300 es\nvoid main(){}'});
 for(let i=0;i<20;i++){const u={...spatialUniforms,cleanup:i&1,detail:i&2,antialias:i&4,chroma:i&8,quantize:!(i&16)};e.spatialVariant(u,true);}
 assert.ok(Object.keys(e.programs).filter(k=>k.startsWith('spatial@')).length<=8);});
test('production WebGL2 contexts are created without MSAA (one full-screen triangle, Spec 3 item 9)',()=>{
 for(const file of ['src/player.js','player/player.js']){const code=fs.readFileSync(file,'utf8'),calls=[...code.matchAll(/getContext\(["']webgl2["'],\s*\{([^}]*)\}/g)].map(m=>m[1]);
  assert.ok(calls.length>0,file);for(const attrs of calls)assert.match(attrs,/antialias:\s*(!1|false)/,file);}});
// Spec 3 item 5: SGSR 1 as an optional scaler; EASU + sharpening stays the default.
test('scaler setting defaults to EASU, accepts SGSR and rejects anything else',()=>{const a=api();
 assert.equal(a.defaults.scaler,'easu');assert.equal(a.normalize({}).scaler,'easu');assert.equal(a.normalize({scaler:'sgsr'}).scaler,'sgsr');
 for(const bad of ['SGSR','fsr',1,null,true])assert.equal(a.normalize({scaler:bad}).scaler,'easu');
 for(const p of Object.values(a.presets))assert.equal('scaler' in p.values,false,'presets keep the chosen scaler');});
test('sharpness maps to the measured SGSR strength and threshold',()=>{const a=api();
 assert.equal(a.sgsrParams(2).sharp,1);assert.equal(a.sgsrParams(2).threshold,20/255);
 assert.ok(Math.abs(a.sgsrParams(3).sharp-1.4)<1e-9);assert.ok(Math.abs(a.sgsrParams(4.5).sharp-2)<1e-9);
 for(let s=.5;s<10;s+=.5)assert.ok(a.sgsrParams(s+.5).sharp>a.sgsrParams(s).sharp);
 assert.ok(a.sgsrParams(0).threshold>3,'sharpness 0 never takes the edge step (the vote is at most 3)');});
test('SGSR source gets its precision right after #version and the engine compiles it with the GPU profile',()=>{const a=api();
 const lines=a.sgsrSource('#version 300 es\nvoid main(){}','mediump').split('\n');assert.equal(lines[0],'#version 300 es');assert.equal(lines[1],'#define SGSR_PRECISION mediump');
 const compiled=[],gl=fakeGl(10),wrap=new Proxy(gl,{get(t,k){return k==='shaderSource'?(_,code)=>compiled.push(code):t[k];}});
 new a.Engine(wrap,{sgsr:'#version 300 es\nvoid main(){}',copy:'#version 300 es\nvoid main(){}'});
 assert.ok(compiled.some(c=>c.includes('#define SGSR_PRECISION mediump')));assert.equal(compiled.filter(c=>c.includes('SGSR_PRECISION')).length,1,'only the SGSR shader');
 compiled.length=0;new a.Engine(new Proxy(fakeGl(23),{get(t,k){return k==='shaderSource'?(_,code)=>compiled.push(code):t[k];}}),{sgsr:'#version 300 es\nvoid main(){}'});
 assert.ok(compiled.some(c=>c.includes('#define SGSR_PRECISION highp')));});
test('GPU adaptation drops the SGSR pass like EASU: output reduced to native',()=>{const a=api();
 for(const scaler of ['easu','sgsr']){const s=a.normalize({output:'1280',scaler,deband:0,chroma:0}),p=a.createBudget();p.configure(s,1080);
  assert.equal(p.outputFor(s),'1280');for(let i=0;i<90;i++)p.sample(20);assert.equal(p.outputFor(s),'native',scaler);assert.match(p.reason,/nativa/);}});
// Spec 4: one frame plan for both renderers; WebGPU draws everything but neural restoration and temporal.
test('renderer setting defaults to auto and accepts only auto, webgl2 and webgpu',()=>{const a=api();
 assert.equal(a.defaults.renderer,'auto');for(const r of ['auto','webgl2','webgpu'])assert.equal(a.normalize({renderer:r}).renderer,r);
 for(const bad of ['WebGPU','gpu',1,null,true])assert.equal(a.normalize({renderer:bad}).renderer,'auto');
 for(const p of Object.values(a.presets))assert.equal('renderer' in p.values,false,'presets keep the chosen renderer');});
test('auto keeps WebGL2 on every GPU until one meets both Spec 4 acceptance criteria',()=>{const a=api();
 assert.equal(a.AUTO_WEBGPU.length,0);for(const ad of [null,undefined,{vendor:'qualcomm',architecture:'adreno-8xx'},{vendor:'intel',architecture:'gen-12lp'}])assert.equal(a.autoRenderer(ad),'webgl2');});
test('frame plan: budget-filtered strengths, scaler, last pass and the WebGL2-only pass (neural)',()=>{const a=api(),b=a.createBudget(),s=a.normalize({deband:.6,chroma:.75,output:'1280'});
 let p=a.framePlan(s,b,1920,1080,2276,1280,false);assert.equal(p.scaler,'easu');assert.equal(p.final.name,'casFiltered');assert.equal(p.final.key,'data');assert.equal(p.spatial.deband,.6);assert.equal(p.spatial.quantize,true);assert.equal(p.gl,false);assert.ok(a.rendererSupports(p));
 p=a.framePlan({...s,scaler:'sgsr'},b,1920,1080,2276,1280,false);assert.equal(p.scaler,'sgsr');assert.equal(p.final.name,'sgsr');assert.equal(p.final.key,'source');
 p=a.framePlan({...s,scaler:'sgsr'},b,1920,1080,1920,1080,false);assert.equal(p.scaler,null,'no SGSR at native output');assert.equal(p.final.name,'casFiltered');
 p=a.framePlan(a.normalize({...s,processingMode:'quality'}),b,1920,1080,1920,1080,true);assert.equal(p.spatial.quantize,false,'float targets do not dither in the spatial pass');
 p=a.framePlan(a.normalize({...s,mode:'cas'}),b,1920,1080,2276,1280,true);assert.equal(p.spatial,null);assert.equal(p.scaler,null);assert.equal(p.final.name,'cas');
 p=a.framePlan(a.normalize({...s,sharpening:'rcas'}),b,1920,1080,1920,1080,true);assert.equal(p.final.name,'rcas');assert.ok(a.rendererSupports(p),'RCAS is ported');
 // Audit 10.2.4: temporal runs on both renderers; neural restoration is the only WebGL2-only pass.
 p=a.framePlan(a.normalize({...s,temporal:.5}),b,1920,1080,1920,1080,true);assert.equal(p.gl,false);assert.equal(a.rendererSupports(p),true);
 p=a.framePlan(a.normalize({...s,neural:1}),b,1920,1080,1920,1080,true);assert.equal(p.gl,true);assert.equal(a.rendererSupports(p),false);
 p=a.framePlan(a.normalize({...s,neural:1}),b,1920,1080,1920,1080,false);assert.equal(p.neural,0,'neural needs float targets');
 p=a.framePlan(a.normalize({...s,temporal:.5,antialias:.5}),b,1920,1080,1920,1080,true);assert.equal(p.spatial.antialias,0);assert.equal(p.antialias,.5,'AA after temporal');
 const cut=a.createBudget();cut.configure(s,1080);cut.debandScale=.5;cut.debandTaps=2;cut.enhanceAllowed=false;
 p=a.framePlan(s,cut,1920,1080,1920,1080,false);assert.equal(p.spatial.deband,.3);assert.equal(p.spatial.debandTaps,2);assert.equal(p.spatial.chroma,0);assert.equal(p.final.uniforms.deband,.3);});
// Audit R10: one measurement per player, shared by both renderers, with the renderer in every segment.
test('a shared measurement survives a renderer switch: segments carry webgl2 or webgpu',()=>{const a=api(),gl=fakeGl(23),shaders={spatial:'#version 300 es\nvoid main(){}',copy:'#version 300 es\nvoid main(){}'},d=a.createDiagnostics();
 const e=new a.Engine(gl,shaders,{diagnostics:d});assert.equal(e.diagnostics,d);assert.equal(e.renderer,'webgl2');assert.notEqual(new a.Engine(gl,shaders).diagnostics,d,'without the option each engine has its own');
 const b=a.createBudget(),s=a.normalize({deband:.6}),cfg=r=>a.segmentConfig(s,b,1920,1080,1920,1080,0,false,true,r);
 assert.equal(cfg('webgl2').renderer,'webgl2');assert.equal(cfg('webgpu').renderer,'webgpu');assert.equal('renderer' in cfg(undefined),false);
 d.start({api:'webgpu'});d.frame(cfg('webgpu'),0);d.frame(cfg('webgpu'),33);d.frame(cfg('webgl2'),66);d.frame(cfg('webgpu'),100);d.stop();
 const r=d.report();assert.equal(JSON.stringify(r.segments.map(x=>[x.config.renderer,x.frames])),'[["webgpu",3],["webgl2",1]]');assert.equal(r.metadata.api,'webgpu');});
// Audit R1: the 'auto' probe reads {vendor, architecture} of the adapter without creating a device.
// (vm objects are from another realm: compared as JSON.)
function gpuApi(nav){const g={navigator:nav},context={globalThis:g,navigator:nav,performance};for(const f of ['src/restoration-engine.js','src/webgpu-engine.js'])vm.runInNewContext(fs.readFileSync(f,'utf8'),context);return g.BxWebGPU;}
test('the WebGPU probe gives the adapter info or null, and is only offered where WebGPU exists',async()=>{
 const calls=[];const gpu=gpuApi({gpu:{requestAdapter:async o=>{calls.push(o);return {info:{vendor:'qualcomm',architecture:'adreno-8xx',description:''}};}}});
 const info='{"vendor":"qualcomm","architecture":"adreno-8xx","description":""}';assert.equal(gpu.supported(),true);assert.equal(JSON.stringify(await gpu.probe({powerPreference:'low-power'})),info);assert.equal(JSON.stringify(calls),'[{"powerPreference":"low-power"}]');
 assert.equal(JSON.stringify(await gpu.probe()),info);assert.equal(calls[1].powerPreference,'high-performance');
 const none=gpuApi({});assert.equal(none.supported(),false);assert.equal(await none.probe(),null);
 assert.equal(await gpuApi({gpu:{requestAdapter:async()=>null}}).probe(),null);assert.equal(JSON.stringify(await gpuApi({gpu:{requestAdapter:async()=>({})}}).probe()),'{}');});

// Audit 3.5 / 12.1 (measurement instrumentation): pass sequences, last pass, events and the cpu/late/pipeline series.
test('measurement counts the pass sequences of a segment, names its last pass and keeps the new series',()=>{
 const d=api().createDiagnostics();d.passes(null,'x');d.event('compile',{ms:1});d.start();
 const a=d.frame({r:'webgl2'},0);d.passes(a,'upload,spatial,casFiltered#1',{name:'casFiltered',filterId:1});
 for(let i=0;i<3;i++){d.frame({r:'webgl2'},10+i);d.passes(a,'upload,spatial@highp.0.1.4.1.0.0.1.1.0,casFiltered#1',{name:'casFiltered',filterId:1});}
 const b=d.frame({r:'webgpu'},100);d.passes(b,'import,spatial@highp.0.1.4.1.0.0.1.1.0,sgsr',{name:'sgsr'});d.passes({},'bogus');
 d.interval('cpu',2.5);d.interval('cpu',-1);d.interval('late',-3.2);d.interval('late',16.7);d.interval('late',0);d.interval('pipeline',48);d.interval('pipeline',NaN);d.interval('slack',5);
 d.stop();const r=d.report(),[x,y]=r.segments;
 assert.deepEqual(JSON.parse(JSON.stringify(x.passes)),[{sequence:'upload,spatial@highp.0.1.4.1.0.0.1.1.0,casFiltered#1',frames:3},{sequence:'upload,spatial,casFiltered#1',frames:1}],'the generic shader counts apart, inside the same segment');
 assert.deepEqual(JSON.parse(JSON.stringify(x.final)),{name:'casFiltered',filterId:1});assert.deepEqual(JSON.parse(JSON.stringify(y.final)),{name:'sgsr',filterId:null});assert.equal(y.passes.length,1);
 assert.equal(y.cpu.count,1);assert.equal(y.cpu.p50,2.5);assert.equal(y.cpu.hitches,null);assert.equal(y.late.count,3);assert.equal(y.late.p50,0);assert.equal(y.late.maxMs,16.7,'a frame one vsync late is the upper tail');assert.deepEqual([...y.late.samplesMs],[-3.2,16.7,0],'ending before the expected display (negative) is kept');assert.equal(y.pipeline.count,1);assert.equal(y.pipeline.p95,48);
 assert.equal(x.cpu.count,0);assert.equal(x.late.p50,null);assert.equal(y.slack,undefined,'schema 3 has no slack series');assert.equal(r.events.length,0);assert.equal(r.eventsTruncated,false);assert.equal(r.sampleLimit.events,500);
});
test('measurement events are dated from the start, rounded and capped at 500 with a truncation mark',()=>{
 const d=api().createDiagnostics();d.start();d.event('compile',{name:'spatial@highp.1.1.4.1.0.0.1.1.0',ms:12.3456,wait:false,frames:1,none:undefined,bad:NaN});
 d.event('target',{name:'spatial',w:1920,h:1080,bytes:8294400,realloc:true});d.event('degrade',{reason:'Temporal desligado para preservar fluidez',revision:1});
 d.event('renderer',{to:'webgpu'});d.event('fluidity',{mode:'balanced'});d.event('capture',{active:false,reason:'x'});d.event('resize',{from:[1920,1080],to:[2276,1280]});
 let r=d.report();assert.equal(r.events.length,7);const e=r.events[0];assert.equal(e.type,'compile');assert.equal(e.ms,12.35);assert.equal(e.wait,false);assert.equal(e.frames,1);assert.equal(e.none,null);assert.equal(e.bad,null);
 assert.ok(Number.isFinite(e.t)&&e.t>=0&&e.t<5,'t in seconds since the start');assert.equal(r.events[1].bytes,8294400);assert.equal(r.events[1].realloc,true);assert.match(r.events[2].reason,/Temporal/);assert.deepEqual(JSON.parse(JSON.stringify(r.events[6].to)),[2276,1280]);
 for(let i=0;i<600;i++)d.event('target',{name:'t'+i});r=d.report();assert.equal(r.events.length,500);assert.equal(r.eventsTruncated,true);assert.equal(r.truncated,true);
 d.stop();d.event('late',{});assert.equal(d.report().events.length,500);d.start();assert.equal(d.report().events.length,0);assert.equal(d.report().eventsTruncated,false);
});
// A GL fake that lets render() run: no context loss, complete framebuffers, distinct textures, no fence.
function renderGl(precision=23){const calls={programs:0,draws:0};return new Proxy({},{get(_,k){
 if(k==='calls')return calls;if(k==='getShaderPrecisionFormat')return ()=>({precision,rangeMin:15,rangeMax:15});
 if(k==='getExtension')return ()=>null;if(k==='createProgram')return ()=>{calls.programs++;return {};};if(k==='fenceSync')return undefined;
 if(k==='isContextLost')return ()=>false;if(k==='checkFramebufferStatus')return ()=>'FRAMEBUFFER_COMPLETE';if(k==='createTexture')return ()=>({});if(k==='drawArrays')return ()=>{calls.draws++;};
 if(typeof k==='string'&&/^[A-Z][A-Z0-9_]+$/.test(k))return k;return ()=>true;}});}
const shaderSet=Object.fromEntries(['spatial','copy','casFiltered','cas','rcas','sgsr','easu','antialias','nnFeatures','nnApply','temporal'].map(n=>[n,'#version 300 es\nvoid main(){}']));
test('engine records the passes of each frame, the variant compilation, allocations and reductions only while measuring',()=>{
 const a=api(),gl=renderGl(),d=a.createDiagnostics(),e=new a.Engine(gl,shaderSet,{diagnostics:d}),video={videoWidth:64,videoHeight:36},base=a.normalize({});
 assert.ok(e.render(video,64,36,base,0));assert.equal(e.trace,null,'no trace outside a measurement');assert.equal(d.report().segments.length,0);
 d.start();assert.ok(e.render(video,64,36,base,.033));assert.ok(e.render(video,64,36,base,.066));
 const custom={...base,cleanup:.5};for(let i=0;i<10;i++)assert.ok(e.render(video,64,36,custom,.1+i/30));
 e.budget.configure({...custom,temporal:1},36);e.budget.degrade();d.stop();
 const r=d.report(),[x,y]=r.segments;assert.equal(r.segments.length,2);
 assert.deepEqual(JSON.parse(JSON.stringify(x.passes)),[{sequence:'upload,spatial@highp.0.1.4.1.0.0.1.1.0,casFiltered#1',frames:2}]);assert.deepEqual(JSON.parse(JSON.stringify(x.final)),{name:'casFiltered',filterId:1});
 assert.deepEqual(JSON.parse(JSON.stringify(y.passes)),[{sequence:'upload,spatial,casFiltered#1',frames:8},{sequence:'upload,spatial@highp.1.1.4.1.0.0.1.1.0,casFiltered#1',frames:2}],'the generic shader drew while the variant compiled (8 frames without KHR_parallel_shader_compile)');
 const types=r.events.map(v=>v.type);assert.ok(types.includes('compile')&&types.includes('degrade'),types.join(','));
 const compile=r.events.find(v=>v.type==='compile');assert.equal(compile.name,'spatial@highp.1.1.4.1.0.0.1.1.0');assert.equal(compile.wait,false);assert.equal(compile.frames,8);assert.ok(compile.ms>=0);
 const degrade=r.events.find(v=>v.type==='degrade');assert.match(degrade.reason,/Temporal/);assert.equal(degrade.revision,1);
 assert.ok(!r.events.some(v=>v.type==='target'),'targets allocated before the measurement are not events');
 d.start();assert.ok(e.render(video,128,72,{...custom,output:'72'},.2));const t=d.report().events.find(v=>v.type==='target');assert.ok(t&&t.name==='scaled'&&t.w===128&&t.h===72&&t.bytes===128*72*4&&t.realloc===false,JSON.stringify(t));
 assert.equal(d.report().segments[0].passes[0].sequence,'upload,spatial@highp.1.1.4.1.0.0.1.1.0,easu,casFiltered#1');
 // Deferred last pass (Fluidez): marked as run at present().
 assert.ok(e.render(video,64,36,custom,.3,false,'paced0',true));assert.match(d.report().segments.at(-1).passes[0].sequence,/casFiltered#1@present$/);
});
// Audit F8: the spatial variant of the saved settings is compiled in the constructor, not inside the first frames.
test('engine pre-warms the spatial variant of the given settings together with the default one',()=>{const a=api(),shaders={spatial:'#version 300 es\nvoid main(){}',copy:'#version 300 es\nvoid main(){}'};
 let gl=fakeGl(10);new a.Engine(gl,shaders,{settings:{cleanup:.5}});assert.equal(gl.calls.programs,4,'two shaders, the default variant and the settings variant');
 gl=fakeGl(10);const e=new a.Engine(gl,shaders,{settings:{cleanup:.5}});assert.equal(e.spatialVariant({cleanup:.5,deband:.6,chroma:.75,detail:0,antialias:0,debandTaps:4,quantize:true,selective:true}),'spatial@mediump.1.1.4.1.0.0.1.1.0','ready on the first frame');assert.equal(gl.calls.programs,4);
 gl=fakeGl(10);new a.Engine(gl,shaders,{settings:{}});assert.equal(gl.calls.programs,3,'the defaults are already warm');
 gl=fakeGl(10);new a.Engine(gl,shaders,{settings:{cleanup:0,deband:0,chroma:0,detail:0}});assert.equal(gl.calls.programs,3,'no spatial pass, nothing more to warm');
 gl=fakeGl(10);new a.Engine(gl,shaders,{settings:{processingMode:'quality'}});assert.equal(gl.calls.programs,3,'without float targets the quality variant still quantizes: same as the default');
 gl=fakeGl(23);assert.ok(new a.Engine(gl,shaders,{settings:{temporal:.5,antialias:.5}}).programs['spatial@highp.0.1.4.1.0.0.1.1.1'],'with temporal the AA leaves the spatial pass');assert.equal(gl.calls.programs,4,'the fused temporal variant is warmed too');
 assert.ok(Number.isFinite(new a.Engine(fakeGl(10),shaders).warmMs));
});

test('every budget cut is recorded with its step and source; cutState says what each filter lost (audit C02)',()=>{
 const a=api(),s=a.normalize({temporal:.5,antialias:.5,output:'native',deband:.6,cleanup:0,detail:0,chroma:0}),p=a.createBudget();p.configure(s,1080);
 const seen=[];p.ondegrade=(reason,revision,step)=>seen.push([step,revision]);
 for(let i=0;i<90;i++)p.sample(20);for(let i=0;i<3;i++)p.cadence(60,30);
 assert.deepEqual(JSON.parse(JSON.stringify(p.cuts.map(c=>[c.step,c.source,c.revision]))),[['temporal','timer',1],['antialias','cadence',2]]);assert.deepEqual(seen,[['temporal',1],['antialias',2]]);
 assert.match(p.cuts[0].reason,/antialiasing passa ao passe espacial/,'the AA path change is named with the temporal cut');
 assert.equal(p.reason,p.cuts[1].reason,'reason stays the last cut');
 const c=p.cutState(s);assert.equal(c.temporal,true);assert.equal(c.antialias,true);assert.equal(c.deband,false);assert.equal(c.output,null);
 assert.equal(p.cutState({...s,antialias:0}).antialias,false,'nothing asked, nothing cut');
});

test('the effective state comes from the plan that draws: AA path fused/separate and the strengths after the budget (audit C02/C03)',()=>{
 const a=api(),s=a.normalize({temporal:.5,antialias:.4,deband:.6,chroma:.75}),b=a.createBudget();b.configure(s,1080);
 let plan=a.framePlan(s,b,1920,1080,1920,1080,true),e=a.planEffective(plan,s,b);
 assert.equal(plan.antialiasPath,'separate');assert.equal(e.antialias,.4);assert.equal(e.antialiasPath,'separate');assert.equal(e.temporal,.5);assert.equal(e.requested.antialias,.4);
 b.temporalAllowed=false;plan=a.framePlan(s,b,1920,1080,1920,1080,true);e=a.planEffective(plan,s,b);
 assert.equal(plan.antialiasPath,'fused');assert.equal(e.antialias,.4);assert.equal(e.temporal,0);assert.equal(e.cuts.temporal,true);
 b.antialiasAllowed=false;e=a.planEffective(a.framePlan(s,b,1920,1080,1920,1080,true),s,b);
 assert.equal(e.antialias,0);assert.equal(e.antialiasPath,null);assert.equal(e.cuts.antialias,true);assert.equal(e.requested.antialias,.4);
 assert.equal(a.segmentConfig(s,b,1920,1080,1920,1080,0,false,true).effective.antialiasPath,null);
 const b2=a.createBudget();b2.configure(s,1080);b2.temporalAllowed=false;assert.equal(a.segmentConfig(s,b2,1920,1080,1920,1080,0,false,true).effective.antialiasPath,'fused');
 const off=a.planEffective(a.framePlan({...s,antialias:0},a.createBudget(),1920,1080,1920,1080,true),s,b2);assert.equal(off.antialiasPath,null);
});

test('frame tickets: presented, discarded and repeated frames counted in their own segment; intervals follow the frame shown (audit C09)',()=>{
 const d=api().createDiagnostics();assert.equal(d.rendered({},true,false),null,'nothing outside a measurement');d.start();
 const A=d.frame({c:'A'},0),a1=d.rendered(A,true,false,1),a2=d.rendered(A,true,false,2);
 const B=d.frame({c:'B'},10),b1=d.rendered(B,true,false,11),direct=d.rendered(B,false,true,12);
 d.presented(a1,20);d.discarded(a2);d.discarded(a2);d.presented(a1,22);d.discarded(a1);
 // B is the current segment while A's frame is on screen: the display/wait intervals go to A.
 d.interval('display',16.7,A);d.interval('wait',5,A);d.interval('treated',30,A);d.interval('display',16.7);d.discarded(b1);
 const r=d.report(),[x,y]=r.segments;
 assert.equal(r.schema,4);
 assert.deepEqual(JSON.parse(JSON.stringify(x.presentation)),{finalScheduled:2,finalExecuted:1,presented:1,discarded:1,repeated:1});
 assert.deepEqual(JSON.parse(JSON.stringify(y.presentation)),{finalScheduled:1,finalExecuted:1,presented:1,discarded:1,repeated:0});
 assert.equal(x.display.count,1);assert.equal(x.wait.count,1);assert.equal(x.treated.count,1);assert.equal(y.display.count,1);
 assert.deepEqual(JSON.parse(JSON.stringify(r.frames.columns)),['id','segment','renderedMs','presentedMs','state']);
 assert.deepEqual(JSON.parse(JSON.stringify(r.frames.rows.map(row=>[row[0],row[1],row[4]]))),[[1,0,'p'],[2,0,'d'],[3,1,'d'],[4,1,'p']]);
 assert.equal(r.frames.truncated,false);
});

test('Fluidez Auto: Máxima after 2 s of irregular server cadence, back to Equilibrada after 10 s steady',()=>{
 const a=api();assert.equal(a.normalize({fluidity:'auto'}).fluidity,'auto');
 const f=a.createAutoFluidity(),T=1000/60,at=(dev,t)=>f.update(dev,T,t);
 assert.equal(at(1,0),'balanced');
 // A short spike does not switch; the timer restarts when the cadence recovers.
 at(5,100);at(5,1500);assert.equal(at(1,1600),'balanced');assert.equal(at(5,1700),'balanced');
 assert.equal(at(5,3600),'balanced');assert.equal(at(5,3700),'max','irregular for 2 s');
 assert.equal(at(2,4000),'max','between the limits: stays');at(1,5000);assert.equal(at(1,14000),'max');
 assert.equal(at(1,15000),'balanced','steady for 10 s');
 assert.equal(at(null,16000),'balanced');assert.equal(at(5,16100),'balanced');assert.equal(at(NaN,17000),'balanced');assert.equal(at(5,18200),'balanced','no reading restarts the timer');
});
test('Fluidez Auto: Máxima after 2 s at 30 FPS even when steady; 60 FPS steady stays Equilibrada',()=>{
 const a=api(),run=(f,mean,dev,from,to)=>{let m;for(let t=from;t<=to;t+=250)m=f.update(dev,mean,t);return m;};
 const f=a.createAutoFluidity();assert.equal(run(f,1000/30,.5,0,1750),'balanced');assert.equal(f.update(.5,1000/30,2000),'max');
 assert.equal(run(f,1000/30,.5,2250,60000),'max','a steady 30 FPS keeps the Máxima');
 assert.equal(run(f,1000/60,.5,60250,70000),'max');assert.equal(f.update(.5,1000/60,70250),'balanced','60 FPS and steady for 10 s');
 assert.equal(run(a.createAutoFluidity(),1000/60,.5,0,60000),'balanced');
});
// Audit 10.2.4 E1: frames sent to the GPU and not finished yet. A fence per render(), read without blocking;
// with two still on the GPU the engine reports busy, so the adapter does not queue a third.
function fenceGl(){const base=renderGl(),fences=[],deleted=[];let lost=false;return {fences,deleted,lose(){lost=true;},gl:new Proxy(base,{get(t,k){
 if(k==='fenceSync')return ()=>{const f={signaled:false};fences.push(f);return f;};if(k==='getSyncParameter')return f=>f.signaled?'SIGNALED':'UNSIGNALED';
 if(k==='deleteSync')return f=>deleted.push(f);if(k==='isContextLost')return ()=>lost;return t[k];}})};}
test('engine counts frames in flight with fences and reports busy at two',()=>{
 const a=api(),f=fenceGl(),e=new a.Engine(f.gl,shaderSet),video={videoWidth:64,videoHeight:36},s=a.normalize({});e.fenceTiming=false;
 assert.equal(a.MAX_IN_FLIGHT,2);assert.equal(e.busy(),false);
 assert.ok(e.render(video,64,36,s,0));assert.equal(e.inFlight,1);assert.equal(e.busy(),false,'one frame on the GPU is normal');
 assert.ok(e.render(video,64,36,s,.033));assert.equal(e.inFlight,2);assert.equal(e.busy(),true,'two still on the GPU: busy');
 f.fences[0].signaled=true;assert.equal(e.busy(),false);assert.equal(e.inFlight,1);assert.equal(f.deleted.length,1,'a finished fence is deleted');
 for(const x of f.fences)x.signaled=true;assert.ok(e.render(video,64,36,s,.066));assert.equal(e.inFlight,1,'render() prunes finished fences too');
 assert.ok(e.render(video,64,36,s,.1));assert.equal(e.busy(),true);e.destroy();assert.equal(e.inFlight,0);assert.equal(f.deleted.length,f.fences.length,'destroy deletes pending fences');
 const g=fenceGl(),e2=new a.Engine(g.gl,shaderSet);e2.fenceTiming=false;e2.render(video,64,36,s,0);e2.render(video,64,36,s,.033);assert.equal(e2.busy(),true);
 g.lose();assert.equal(e2.busy(),false,'a lost context never stays busy');assert.equal(e2.inFlight,0);});
test('WebGPU engine counts submitted frames until the queue reports them done',async()=>{
 const G=gpuApi({}).GpuEngine,resolvers=[],fake=Object.assign(Object.create(G.prototype),{flights:[],failed:null,device:{queue:{onSubmittedWorkDone:()=>new Promise((res,rej)=>resolvers.push({res,rej}))}}});
 const busy=()=>G.prototype.busy.call(fake),track=()=>G.prototype.track.call(fake);
 assert.equal(busy(),false);track();assert.equal(busy(),false);track();assert.equal(fake.inFlight,2);assert.equal(busy(),true);
 resolvers[0].res();await null;await null;assert.equal(fake.inFlight,1);assert.equal(busy(),false);
 resolvers[1].rej(new Error('lost'));await null;await null;assert.equal(fake.inFlight,0,'a rejected wait (device lost) also leaves the count');
 track();track();fake.failed='x';assert.equal(busy(),false,'a failed renderer is never busy');});
test('frames left untreated by a busy GPU are counted in the segment of the measurement',()=>{
 const a=api(),d=a.createDiagnostics(),b=a.createBudget(),s=a.normalize({});d.busy(3);
 d.start();d.frame(a.segmentConfig(s,b,64,36,64,36,0,false,true,'webgl2'),0);d.busy(2);d.busy(0);d.busy(1);d.stop();
 assert.equal(d.report().segments[0].gpuBusySkipped,3);});
// Zero-vector Estabilidade (2026-11-29): the temporal path is one pass over the frame and the history, on one upload texture.
test('temporal runs one pass on a single upload texture',()=>{
 const a=api(),uploads=[],base=renderGl();let bound=null,id=0;
 const gl=new Proxy(base,{get(t,k){if(k==='createTexture')return ()=>({id:++id});if(k==='bindTexture')return (_,tex)=>{bound=tex;};
  if(k==='texImage2D')return (...args)=>{if(args.length===6)uploads.push(bound);};return t[k];}});
 const d=a.createDiagnostics(),e=new a.Engine(gl,shaderSet,{diagnostics:d}),video={videoWidth:64,videoHeight:36},s=a.normalize({temporal:.5,cleanup:0,deband:0,chroma:0,detail:0});
 const draws=[],draw=e.draw.bind(e);e.draw=(name,target,w,h,textures={},u)=>{draws.push({name,textures});return draw(name,target,w,h,textures,u);};
 d.start();for(let i=0;i<3;i++)assert.ok(e.render(video,64,36,s,i/30));d.stop();
 const seq=d.report().segments.flatMap(x=>x.passes.map(p=>p.sequence));
 assert.ok(seq.length&&seq.every(q=>/temporal/.test(q)&&!/downsample|cut|motion|copy/.test(q)),JSON.stringify(seq));
 assert.equal(uploads.length,3);assert.ok(uploads[0]===uploads[1]&&uploads[1]===uploads[2],'one upload texture');
 assert.equal(Object.keys(e.targets).some(k=>/^(low|motion|cut|raw)/.test(k)),false,'no motion-search targets');
 const temporal=draws.filter(x=>x.name==='temporal');assert.equal(temporal.length,3);
 assert.deepEqual(Object.keys(temporal[1].textures).sort(),['history','source']);});
// Estabilidade fused into the spatial pass (spec addendum): with spatial filters there is no separate temporal pass;
// the spatial pass reads the history and writes the other history target (ping-pong, float).
test('temporal fuses into the spatial pass',()=>{
 const a=api(),d=a.createDiagnostics(),e=new a.Engine(renderGl(),shaderSet,{diagnostics:d}),video={videoWidth:64,videoHeight:36},s=a.normalize({temporal:.5,deband:.6});
 const draws=[],draw=e.draw.bind(e);e.draw=(name,target,w,h,textures={},u)=>{draws.push({name,target,textures,u});return draw(name,target,w,h,textures,u);};
 d.start();for(let i=0;i<3;i++)assert.ok(e.render(video,64,36,s,i/30));d.stop();
 const seq=d.report().segments.flatMap(x=>x.passes.map(p=>p.sequence));
 assert.ok(seq.length&&seq.every(q=>/spatial/.test(q)&&!/temporal/.test(q)),JSON.stringify(seq));
 const sp=draws.filter(x=>/^spatial/.test(x.name)||x.name&&x.name.program);assert.equal(sp.length,3);
 assert.deepEqual(Object.keys(sp[1].textures).sort(),['history','source']);
 assert.ok(sp[1].target===e.targets.history0||sp[1].target===e.targets.history1,'spatial writes a history target');
 assert.notEqual(sp[1].target,sp[2].target,'ping-pong');assert.equal(sp[2].textures.history,sp[1].target.texture,'reads the previous output');
 const plan=a.framePlan(s,a.createBudget(),64,36,64,36,true);assert.equal(plan.spatial.temporal,.5);assert.equal(plan.temporal,.5);
 assert.notEqual(a.spatialKey(a.spatialProfile(plan.spatial)),a.spatialKey(a.spatialProfile({...plan.spatial,temporal:0})),'the variant key carries temporal');});
// Audit 10.2.4: temporal and the separate AA run on WebGPU too; only neural restoration hands frames to WebGL2.
test('only neural restoration is WebGL2-only in the frame plan',()=>{const a=api(),b=a.createBudget(),plan=s=>a.framePlan(a.normalize(s),b,1920,1080,2560,1440,true);
 assert.equal(a.rendererSupports(plan({temporal:.5,antialias:.5})),true);assert.equal(plan({temporal:.5,antialias:.5}).antialiasPath,'separate');
 assert.equal(a.rendererSupports(plan({neural:1})),false);assert.equal(a.rendererSupports(plan({})),true);});
// Audit 10.2.4: the WebGPU budget names the step of each reduction in the measurement, like WebGL2.
test('WebGPU degrade events carry the step',()=>{const G=gpuApi({}).GpuEngine,events=[];
 const b=G.prototype.newBudget.call({diagnostics:{event:(type,data)=>events.push([type,data])}});b.configure({temporal:1,deband:1},1080);b.degrade();
 assert.equal(events.length,1);assert.equal(events[0][0],'degrade');assert.equal(events[0][1].step,'temporal');});
// Audit 10.2.4: the last pass sets filterId from the cached uniform location, not a lookup per frame.
test('drawFinal looks up the filterId location once per program',()=>{const a=api(),base=renderGl(),looked=[];
 const gl=new Proxy(base,{get(t,k){if(k==='getUniformLocation')return (_,name)=>{looked.push(name);return {name};};return t[k];}});
 const e=new a.Engine(gl,shaderSet),video={videoWidth:64,videoHeight:36},s=a.normalize({});
 for(let i=0;i<5;i++)assert.ok(e.render(video,64,36,s,i/30));assert.equal(looked.filter(n=>n==='filterId').length,1);});
// Final review: the per-frame fence is flushed (a fence that never reaches the GPU never signals), and a fence or
// a queue wait that never settles stops counting after 250 ms, so busy() cannot freeze the picture.
function clockedApi(clock){const context={globalThis:{},performance:{now:()=>clock.t}};vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);return context.globalThis.BxRestoration;}
test('the in-flight fence is flushed and stops counting after 250 ms',()=>{
 const clock={t:1000},a=clockedApi(clock),f=fenceGl(),calls=[],gl=new Proxy(f.gl,{get(t,k){if(k==='flush')return ()=>calls.push('flush');if(k==='fenceSync')return (...x)=>{calls.push('fence');return t.fenceSync(...x);};return t[k];}});
 const e=new a.Engine(gl,shaderSet),video={videoWidth:64,videoHeight:36},s=a.normalize({});e.fenceTiming=false;
 e.render(video,64,36,s,0);assert.deepEqual(calls.slice(-2),['fence','flush'],'flushed right after the fence');
 clock.t+=16;e.render(video,64,36,s,.033);assert.equal(e.busy(),true);
 clock.t+=200;assert.equal(e.busy(),true,'still within 250 ms');clock.t+=60;assert.equal(e.busy(),false,'a fence stuck past 250 ms no longer counts');
 assert.equal(f.deleted.length,2,'both stale fences are deleted');});
test('WebGPU in-flight frames stop counting after 250 ms without a queue answer',async()=>{
 const G=gpuApi({}).GpuEngine,clock={t:0},fake=Object.assign(Object.create(G.prototype),{flights:[],failed:null,now:()=>clock.t,device:{queue:{onSubmittedWorkDone:()=>new Promise(()=>{})}}});
 const busy=()=>G.prototype.busy.call(fake),track=()=>G.prototype.track.call(fake);
 track();clock.t=10;track();assert.equal(busy(),true);clock.t=240;assert.equal(busy(),true);clock.t=261;assert.equal(busy(),false,'stuck waits expire');
 fake.flights=[];assert.equal(busy(),false);});
// The removed 'native' option resolved to the saved processing, 'cas' by default.
test('Nativo sharpening migrates to CAS',()=>{const a=api();
 assert.equal(a.normalize({sharpening:'native'}).sharpening,'cas');assert.equal(a.normalize({sharpening:'usm'}).sharpening,'usm');});

// v11.0.2: the GPU limit is written for 60 FPS; a 30 FPS stream has twice the time per frame.
test('the rate band follows the stream only after 3 s, and the GPU limit doubles at 30 FPS',()=>{const a=api(),b=a.createRateBand();let t=0;
 const run=(fps,seconds)=>{let band;for(let i=0;i<seconds;i++)band=b.update(typeof fps==='function'?fps(i):fps,t+=1000);return band;};
 assert.equal(run(null,3),null);assert.equal(run(39,5),null,'between the bands nothing is known yet');assert.equal(run(60,1),60,'the first valid reading counts at once');
 assert.equal(run(i=>37+i%5,30),60,'37 to 41 FPS keeps the band');assert.equal(run(35,1),60);assert.equal(run(60,2),60,'a dip of 1 s is ignored');
 assert.equal(run(30,3),60);assert.equal(run(30,1),30,'3 s in a row');assert.equal(run(i=>37+i%5,30),30);assert.equal(run(42,4),60,'a game at 42 to 49 FPS has a 60 FPS frame time to meet');assert.equal(run(36,4),30);
 run(60,3);assert.equal(run(null,1),30,'a stall restarts the count');assert.equal(run(60,3),30);assert.equal(run(60,1),60);
 assert.equal(a.gpuLimit(10,30),20);assert.equal(a.gpuLimit(10,60),10);assert.equal(a.gpuLimit(10,null),10);assert.equal(a.gpuLimit(0,30),0);});
for(const renderer of ['webgl2','webgpu'])test(renderer+' cuts start over when the stream changes band, never inside one',()=>{
 const a=api(),s=a.normalize({temporal:.5,output:'native',gpuBudget:10}),video={videoWidth:64,videoHeight:36};let e;
 if(renderer==='webgl2'){e=new a.Engine(renderGl(),shaderSet);e.fenceTiming=false;}
 else{const G=gpuApi({}).GpuEngine;e=Object.assign(Object.create(G.prototype),{targets:{},pending:[],diagnostics:{event(){}},rateBand:null});e.budget=e.newBudget();}
 const use=()=>{e.outputSize(64,36,s);return e.budget;},load=ms=>{for(let i=0;i<200;i++)e.budget.sample(ms);};
 e.rateBand=60;assert.equal(use().limitMs,10);load(12);assert.equal(use().temporalAllowed,false,'12 ms is over 10 at 60 FPS');
 use();assert.equal(use().temporalAllowed,false,'no return inside the band');
 e.rateBand=30;assert.equal(use().limitMs,20);assert.equal(use().temporalAllowed,true,'the menu cut does not last into the match');
 load(9.4);assert.equal(use().temporalAllowed,true);assert.equal(use().cuts.length,0);
 if(renderer==='webgl2'){e.render(video,64,36,s,0);assert.equal(e.budget.limitMs,20,'render() uses the same limit');}
 e.rateBand=60;assert.equal(use().limitMs,10);});
