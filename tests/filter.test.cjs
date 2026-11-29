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

// Exercise the actual upstream singleton from the generated deliverable.
test('new sessions recreate WebGL canvas and apply persisted player options',()=>{
 const source=fs.readFileSync('better-xcloud-image-filter.user.js','utf8');
 const start=source.indexOf('class StreamPlayerManager'),end=source.indexOf('function patchVideoApi',start);
 let created=0,destroyed=0;
 class CanvasPlayer{constructor(video){this.video=video;created++;}init(){}destroy(){destroyed++;}updateOptions(options){this.options=options;}}
 class VideoPlayer{init(){}clearFilters(){}updateOptions(){}}
 const context={VideoPlayer,WebGL2Player:CanvasPlayer,BX_FLAGS:{DeviceInfo:{}},assert};
 vm.runInNewContext(source.slice(start,end)+';globalThis.manager=StreamPlayerManager.getInstance();',context);
 const manager=context.manager;
 for(let i=0;i<3;i++){
  const video={classList:{add(){},remove(){}}};manager.setVideoElement(video);manager.switchPlayerType('webgl2');manager.updateOptions({sharpness:4});
  assert.equal(manager.canvasPlayer.video,video);assert.equal(manager.canvasPlayer.options.sharpness,4);
  manager.destroy();assert.equal(manager.canvasPlayer,null);
 }
 assert.equal(created,3);assert.equal(destroyed,3);
});
test('controls are inserted beside native sharpness in the video menu',()=>{
 const source=fs.readFileSync('better-xcloud-image-filter.user.js','utf8');
 assert.ok(source.includes('"video.processing.sharpness",($parent) => {window.BxImageFilter.mountControls($parent);},"video.saturation"'));
});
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
 for(const file of ['script.js','better-xcloud-image-filter.user.js']){const attrs=[...fs.readFileSync(file,'utf8').matchAll(/getContext\(["']webgl2["'],\s*\{([^}]*)\}/g)].map(m=>m[1]);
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
