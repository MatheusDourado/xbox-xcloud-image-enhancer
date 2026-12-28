const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

async function stream(){
 let now=0,callback,tick,visibility;
 const server=[],skips=[];
 class WebGL2Player {async setupShaders(){}}
 const noop=()=>{};
 const context={WebGL2Player,performance:{now:()=>now},window:{setInterval(fn){tick=fn;return 1;},addEventListener:noop},document:{addEventListener(name,fn){if(name==='visibilitychange')visibility=fn;}},localStorage:{getItem:()=>null},BxShaders:{},console};
 vm.createContext(context);
 for(const path of ['src/restoration-engine.js','src/image-filter.js'])vm.runInContext(fs.readFileSync(path,'utf8'),context);
 const engine=context.BxRestoration;
 engine.Engine=class {constructor(){this.diagnostics={active:true,interval(kind,value){if(kind==='server')server.push(value);},skipped(n){skips.push(n);}};}};
 const player=new WebGL2Player();
 player.$video={requestVideoFrameCallback(fn){callback=fn;return 1;},addEventListener:noop};
 player.$canvas={addEventListener:noop};
 player.gl=new Proxy({},{get:()=>noop});
 await player.setupShaders();
 const auto=engine.createAutoFluidity();let presented=0;
 function frame(duration,step=1,fields={}){
  now+=duration;presented+=step;
  callback(now,{rtpTimestamp:now*90,presentedFrames:presented,receiveTime:now,...fields});
 }
 function stats(elapsed=0){return engine.serverCadenceStats(player.bxTiming.server,now+elapsed);}
 function decision(){const s=stats();return auto.update(s?.deviationMs,s?.meanMs,now);}
 context.window.BxImageFilter.settings.fluidity='auto';
 function summarize(elapsed=0){now+=elapsed;tick();return player.bxTiming.auto.mode;}
 function hide(){context.document.hidden=true;visibility();context.document.hidden=false;visibility();}
 return {frame,stats,decision,server,skips,summarize,hide,context,player};
}

test('rVFC gaps count local misses and never enter server cadence or measurement',async()=>{
 const s=await stream();
 s.frame(20);
 for(let i=0;i<100;i++)s.frame(i%10===0?40:20,i%10===0?2:1);
 assert.deepEqual([...new Set(s.server)],[20]);
 assert.equal(s.skips.reduce((a,b)=>a+b,0),10);
 assert.equal(s.stats().meanMs,20);
 assert.equal(s.stats().deviationMs,0);
});

test('Auto holds its current mode with poor coverage and changes on sustained observed cadence',async()=>{
 const s=await stream();
 for(let i=0;i<200;i++){s.frame(i%2?30:10);s.decision();}
 assert.equal(s.decision(),'max');
 for(let i=0;i<700;i++){s.frame(i%2?20:40,i%2?1:2);s.decision();}
 assert.equal(s.stats(),null);
 assert.equal(s.decision(),'max');
 for(let i=0;i<700;i++){s.frame(20);s.decision();}
 assert.equal(s.decision(),'balanced');
});

test('missing timestamps or presentation counts break consecutive pairs and old samples expire',async()=>{
 const s=await stream();
 for(let i=0;i<16;i++)s.frame(20);
 s.frame(20,1,{rtpTimestamp:undefined});s.frame(20);
 s.frame(20,1,{presentedFrames:undefined});s.frame(20);
 assert.equal(s.server.length,15);
 assert.equal(s.stats().frames,15);
 assert.equal(s.stats(2001),null);
});

test('idle telemetry, stalls and visibility changes do not advance Auto dwell',async()=>{
 for(const interruption of ['idle','stall','hidden']){
  const s=await stream();
  const observe=n=>{for(let i=0;i<n;i++){s.frame(i%2?30:10);s.summarize();}};
  observe(85);
  if(interruption==='idle')assert.equal(s.summarize(850),'balanced');
  if(interruption==='hidden')s.hide();
  if(interruption==='stall')s.frame(2500);
  observe(40);
  assert.equal(s.summarize(),'balanced',interruption);
  observe(150);
  assert.equal(s.summarize(),'max',interruption);
 }
});

test('the received FPS is read whenever the GPU limit is on, even with the HUD and the compression adaptation off',async()=>{
 for(const [gpuBudget,expected] of [[6,true],[0,false]]){
  const s=await stream();let reads=0;s.player.bxEngine.ext={};s.player.bxEngine.diagnostics.active=false;
  Object.assign(s.context.window.BxImageFilter.settings,{adaptive:false,hud:'off',gpuBudget});
  s.context.STATES={currentStream:{peerConnection:{getStats:async()=>{reads++;return new Map();}}}};
  s.summarize();await new Promise(setImmediate);assert.equal(reads>0,expected,'limit '+gpuBudget);
 }
});
