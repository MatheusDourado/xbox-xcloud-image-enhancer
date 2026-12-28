const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

for(const renderer of ['webgl2','webgpu'])test(renderer+' mode changes restart the queue and reuse compatible targets until pacing stops',()=>{
 const cancelled=[],destroyed=[],discarded=[],collected=[],drops=[];
 let raf=0;
 const ctx={requestAnimationFrame:()=>++raf,cancelAnimationFrame:id=>cancelled.push(id)};
 for(const file of ['restoration-engine','webgpu-engine'])vm.runInNewContext(fs.readFileSync('src/'+file+'.js','utf8'),ctx);
 const source=fs.readFileSync('src/image-filter.js','utf8');
 vm.runInNewContext(source.slice(source.indexOf(' function stopPacer('),source.indexOf(' function freeSlot(')),ctx);
 const gl=renderer==='webgl2',engine=Object.create(gl?ctx.BxRestoration.Engine.prototype:ctx.BxWebGPU.GpuEngine.prototype);
 const texture={destroy:()=>destroyed.push('texture')},ticket={},query={q:2};
 const target={texture,fbo:{},w:10,h:10,fp:false,ticket,final:{},pendingQuery:query};
 Object.assign(engine,{targets:{paced0:target},queries:collected,present:()=>false,
  gl:{deleteTexture:()=>destroyed.push('texture'),deleteFramebuffer:()=>destroyed.push('fbo'),deleteQuery(){}},
  device:{createCommandEncoder:()=>({finish(){}}),queue:{submit(){}}},collect:(_,item)=>collected.push(item),mapPending(){},
  diagnostics:{discarded:t=>{if(t)discarded.push(t);},dropped:n=>drops.push(n)}});
 const player={bxRender:engine,bxTiming:{raf:null}},first=ctx.ensurePacer(player,'balanced');
 for(let i=0;i<5;i++)first.add({slot:'paced'+i,arrival:i});
 player.bxTiming.pacerDropped=1; // One overflow was already reported on the last tick.
 const next=ctx.ensurePacer(player,'max');
 assert.equal(next.queued,0);assert.deepEqual(cancelled,[1]);assert.deepEqual(drops,[4]);
 assert.deepEqual(discarded,[ticket]);assert.deepEqual(collected,[query]);assert.equal(target.final,null);
 assert.deepEqual(destroyed,[]);assert.equal(engine.target('paced0',10,10,false),target);
 assert.equal(ctx.ensurePacer(player,'balanced').mode,'balanced');assert.deepEqual(discarded,[ticket]);
 ctx.stopPacer(player);assert.deepEqual(destroyed,gl?['texture','fbo']:['texture']);assert.equal(engine.targets.paced0,undefined);
});
