const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

for(const renderer of ['webgl2','webgpu'])test(renderer+' mode changes keep the queue, the loop and the slots until pacing stops',()=>{
 const cancelled=[],destroyed=[],discarded=[],drops=[],shown=[],events=[];
 let raf=0,loop=null,now=0;
 const ctx={performance:{now:()=>now},document:{},hiddenAt:-Infinity,renderable:()=>true,shownAt(){},requestAnimationFrame:fn=>{loop=fn;return ++raf;},cancelAnimationFrame:id=>cancelled.push(id)};
 for(const file of ['restoration-engine','webgpu-engine'])vm.runInNewContext(fs.readFileSync('src/'+file+'.js','utf8'),ctx);
 const source=fs.readFileSync('src/image-filter.js','utf8');
 vm.runInNewContext(source.slice(source.indexOf(' function stopPacer('),source.indexOf(' function freeSlot(')),ctx);
 const gl=renderer==='webgl2',engine=Object.create(gl?ctx.BxRestoration.Engine.prototype:ctx.BxWebGPU.GpuEngine.prototype);
 const texture={destroy:()=>destroyed.push('texture')},ticket={},target={texture,fbo:{},w:10,h:10,fp:false,ticket,final:{},pendingQuery:null};
 Object.assign(engine,{targets:{paced0:target},queries:[],present:slot=>{shown.push(slot);return true;},
  gl:{deleteTexture:()=>destroyed.push('texture'),deleteFramebuffer:()=>destroyed.push('fbo'),deleteQuery(){}},
  diagnostics:{discarded:t=>{if(t)discarded.push(t);},dropped:n=>drops.push(n),interval(){}}});
 const player={bxRender:engine,bxTiming:{raf:null},bxDiagnostics:{event:(type,data)=>events.push(type+':'+data.mode)}},first=ctx.ensurePacer(player,'balanced');
 // The first frame of a new pacer shows at once (v11.0.1: no blank canvas); the pacer still shows it on its own time.
 first.add({slot:'paced0',arrival:0});assert.deepEqual(shown,['paced0']);
 for(let i=1;i<3;i++)first.add({slot:'paced'+i,arrival:i});
 const next=ctx.ensurePacer(player,'max');
 assert.equal(next,first,'the same pacer');assert.equal(next.mode,'max');assert.equal(next.queued,3);
 assert.deepEqual(cancelled,[]);assert.deepEqual(discarded,[]);assert.deepEqual(events,['fluidity:balanced','fluidity:max']);
 // A frame of the old mode still waiting is not lost to the one being written: three queued, that one and the one on screen.
 next.add({slot:'paced3',arrival:3});assert.equal(next.queued,4);
 for(let i=0;i<6;i++){now+=1000/60;loop(now);if(i===0)assert.equal(ctx.ensurePacer(player,'balanced').mode,'balanced');}
 assert.deepEqual(shown,['paced0','paced0','paced1','paced2','paced3'],'every queued frame is shown across two mode changes');assert.deepEqual(drops,[]);
 ctx.stopPacer(player);assert.deepEqual(discarded,[ticket]);assert.deepEqual(destroyed,gl?['texture','fbo']:['texture']);assert.equal(engine.targets.paced0,undefined);assert.equal(cancelled.length,1);
});
test('the Máxima runs on the time of the display refresh; the Equilibrada, the 250 ms check and the waits on the time of the call',()=>{
 let loop=null,now=0;const waits=[],ticks=[];
 const ctx={performance:{now:()=>now},document:{},hiddenAt:-Infinity,renderable:()=>true,shownAt(t,end){waits.push(end);},requestAnimationFrame:fn=>{loop=fn;return 1;},cancelAnimationFrame(){}};
 vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),ctx);const source=fs.readFileSync('src/image-filter.js','utf8');
 vm.runInNewContext(source.slice(source.indexOf(' function stopPacer('),source.indexOf(' function freeSlot(')),ctx);
 const create=ctx.BxRestoration.createPacer;ctx.BxRestoration.createPacer=mode=>{const p=create(mode),tick=p.tick;p.tick=t=>{ticks.push(t);return tick(t);};return p;};
 const player={bxRender:{present:()=>true,releasePaced(){},diagnostics:{interval(name,v){waits.push([name,v]);},dropped(){}}},bxTiming:{raf:null}},p=ctx.ensurePacer(player,'max');
 p.add({slot:'paced0',arrival:90});now=112;loop(100);assert.deepEqual(ticks,[100]);assert.equal(player.bxTiming.lastTick,112);
 assert.deepEqual(waits,[112,['wait',22]]);
 ctx.ensurePacer(player,'balanced');now=130;loop(117);assert.equal(ticks[1],130);
});
