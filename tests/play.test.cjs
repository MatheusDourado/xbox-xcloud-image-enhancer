const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');

// play.xbox.com prelude (src/play/prelude.js) with a fake fetch and WebRTC, then the engine and the adapter on top,
// in the order of the built userscript.
function play(settings={}){
 // decode: counters of the fake decoder; each getStats call advances them by grow frames at msPerFrame (one second).
 const sent=[],timers=[],decode={total:2.1,frames:100,time:1000,grow:0,msPerFrame:21};
 const advance=()=>{decode.time+=1000;decode.frames+=decode.grow;decode.total+=decode.grow*decode.msPerFrame/1000;};
 class RTCPeerConnection {addEventListener(){}getStats(){advance();return Promise.resolve(new Map([
  ['v',{id:'v',type:'inbound-rtp',kind:'video',timestamp:decode.time,framesDecoded:decode.frames,framesReceived:decode.frames,totalDecodeTime:decode.total,framesPerSecond:decode.fps}],
  ['a',{id:'a',type:'inbound-rtp',kind:'audio',timestamp:decode.time}]]));}}
 class RTCRtpReceiver {getStats(){return Promise.resolve(new Map([['v',{type:'inbound-rtp',mediaType:'video',framesDecoded:decode.frames,totalDecodeTime:decode.total}]]));}}
 class RTCDataChannel {constructor(label){this.label=label;this.readyState='open';this.out=[];}send(data){this.out.push(data);}}
 const window={fetch(input,init){sent.push({input,init});return Promise.resolve('response');},RTCPeerConnection,RTCRtpReceiver,RTCDataChannel,
  setInterval(fn){timers.push(fn);return timers.length;},clearInterval(){},setTimeout:()=>0,clearTimeout(){},addEventListener(){}};
 const context={window,Headers,Request,console,localStorage:{getItem:()=>null,setItem(){}},document:{},performance,screen:{width:1080,height:2400},WebGL2Player:class {}};
 vm.createContext(context);
 vm.runInContext(fs.readFileSync('src/play/prelude.js','utf8')+';globalThis.BxPlayStream=BxPlayStream;',context);
 vm.runInContext(fs.readFileSync('src/restoration-engine.js','utf8'),context);
 vm.runInContext(fs.readFileSync('src/image-filter.js','utf8'),context);
 const api=window.BxImageFilter;Object.assign(api.settings,settings);
 const tick=async()=>{for(const fn of timers)fn();for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
 return {context,window,api,sent,decode,tick,stream:context.BxPlayStream,pc:new window.RTCPeerConnection()};
}
const PLAY_URL='https://wus2.core.gssv-play-prod.xboxlive.com/v5/sessions/cloud/play';
const deviceInfo=JSON.stringify({appInfo:{env:{clientAppType:'browser'}},dev:{os:{name:'android',ver:'16',platform:'mobile'},hw:{make:'Xiaomi',model:'Poco',sdktype:'web'},
 browser:{browserName:'chrome',browserVersion:'156'},displayInfo:{dimensions:{widthInPixels:807,heightInPixels:394},pixelDensity:{dpiX:2.75,dpiY:2.75}}}});
const playBody=JSON.stringify({clientSessionId:'x',titleId:'nfs',settings:{nanoVersion:'V3',osName:'android',locale:'pt-BR'}});

test('stream settings: default 1080p with the decode cap, only valid values are kept',()=>{
 const ctx={globalThis:{},performance};vm.runInNewContext(fs.readFileSync('src/restoration-engine.js','utf8'),ctx);
 const a=ctx.globalThis.BxRestoration;
 assert.equal(a.defaults.streamResolution,'1080p');assert.equal(a.defaults.preventDrops,true);
 for(const v of ['auto','1080p','1080p-hq','1440p'])assert.equal(a.normalize({streamResolution:v}).streamResolution,v);
 assert.equal(a.normalize({streamResolution:'720p'}).streamResolution,'1080p');assert.equal(a.normalize({streamResolution:1080}).streamResolution,'1080p');
 assert.equal(a.normalize({preventDrops:false}).preventDrops,false);assert.equal(a.normalize({preventDrops:'false'}).preventDrops,true);
});

test('play request declares windows and 1920×1080 in the body and x-ms-device-info; other requests pass untouched',async()=>{
 const p=play({streamResolution:'1080p'});
 await p.window.fetch(PLAY_URL,{method:'POST',body:playBody,headers:{'Content-Type':'application/json','x-ms-device-info':deviceInfo}});
 const {input,init}=p.sent[0];assert.equal(input,PLAY_URL);
 const body=JSON.parse(init.body);assert.equal(body.settings.osName,'windows');assert.equal(body.settings.locale,'pt-BR');assert.equal(body.titleId,'nfs');
 const dev=JSON.parse(init.headers.get('x-ms-device-info')).dev;
 assert.deepEqual({...dev.os},{name:'windows',ver:'22631.2715',platform:'desktop'});
 assert.deepEqual({...dev.displayInfo.dimensions},{widthInPixels:1920,heightInPixels:1080});
 assert.equal(dev.hw.sdktype,'web');assert.equal(init.headers.get('content-type'),'application/json');
 assert.equal(p.stream.state.request.osName,'windows');assert.equal(p.stream.state.request.from,'android');assert.equal(p.stream.state.request.header,true);
 // Not the play POST: the original arguments.
 await p.window.fetch(PLAY_URL+'/state',{method:'GET'});await p.window.fetch(PLAY_URL,{method:'GET'});
 assert.equal(p.sent[1].init.method,'GET');assert.equal(p.sent[1].input,PLAY_URL+'/state');assert.equal(p.sent[2].init.body,undefined);
});

test('play request as a Request object, 1080p-hq declares tizen, auto leaves the request alone',async()=>{
 const p=play({streamResolution:'1080p-hq'});
 await p.window.fetch(new Request(PLAY_URL,{method:'POST',body:playBody,headers:{'x-ms-device-info':deviceInfo}}));
 const sent=p.sent[0].input;assert.ok(sent instanceof Request);assert.equal(sent.method,'POST');
 assert.equal(JSON.parse(await sent.text()).settings.osName,'tizen');assert.equal(JSON.parse(sent.headers.get('x-ms-device-info')).dev.os.name,'tizen');
 const q=play({streamResolution:'auto'}),init={method:'POST',body:playBody};
 await q.window.fetch(PLAY_URL,init);assert.equal(q.sent[0].init,init);assert.equal(q.stream.state.request,null);
 // Pure rewrite: a body without settings and a missing header stay as they were.
 const r=q.stream.rewritePlay('{"a":1}',null,'windows');assert.equal(r.body,'{"a":1}');assert.equal(r.deviceInfo,null);
});

test('the site sees inbound video decode time capped at 8 ms per frame; our telemetry reads the real one',async()=>{
 const p=play({preventDrops:true});
 const site=(await p.pc.getStats()).get('v');assert.equal(site.totalDecodeTime,.8);assert.equal(site.framesDecoded,100);
 const receiver=(await new p.window.RTCRtpReceiver().getStats()).get('v');assert.equal(receiver.totalDecodeTime,.8);
 const real=(await p.context.BxRestoration.readStats(p.pc)).get('v');assert.equal(real.totalDecodeTime,2.1);
 assert.equal((await p.context.BxRestoration.readStats(new p.window.RTCRtpReceiver())).get('v').totalDecodeTime,2.1);
 assert.ok(p.stream.info().capActive);assert.ok(Math.abs(p.stream.info().realDecodeMs-21)<1e-9);
 // Restarted counters (below the cap since the start): the native value again.
 p.decode.total=.5;assert.equal((await p.pc.getStats()).get('v').totalDecodeTime,.5);
 // The setting is latched per connection (audit C11): turning it off mid-game keeps this connection capped and
 // monotonic; a new connection (next game) reads it off and sees the native report.
 p.decode.total=2.1;p.api.settings.preventDrops=false;const kept=(await p.pc.getStats()).get('v').totalDecodeTime;assert.ok(kept>=.5&&kept<=.5+1e-9,'no jump on the toggle');
 assert.equal((await new p.window.RTCPeerConnection().getStats()).get('v').totalDecodeTime,2.1);
 // The wrapper keeps length 0 (webrtc-adapter's getStats shim checks it).
 assert.equal(p.window.RTCPeerConnection.prototype.getStats.length,0);
});

test('the decode cap holds between any two reads, not only on the mean since the start (audit C11)',()=>{
 const {capReport}=play().stream,streams=new Map();
 const read=(frames,total)=>capReport(new Map([['v',{id:'v',type:'inbound-rtp',kind:'video',framesDecoded:frames,totalDecodeTime:total}]]),8,streams);
 // The audit's counterexample: 100 frames in 0.4 s, then 60 more in 0.72 s (12 ms each). The old cap on the total
 // (160 x 8 ms = 1.28 s) let 1.12 s through: 12 ms per frame between the reads.
 let r=read(100,.4);assert.equal(r.report.get('v').totalDecodeTime,.4);assert.equal(r.realMs,null);
 r=read(160,1.12);const t=r.report.get('v').totalDecodeTime;assert.ok(Math.abs((t-.4)/60*1000-8)<1e-9,'8 ms per frame between the reads');assert.ok(Math.abs(r.realMs-12)<1e-9);
 // Load goes 4 → 12 → 21 → 4 ms: every delta at most 8 ms per frame, the series never decreases, 4 ms passes unchanged.
 let last=t,frames=160,real=1.12;
 for(const ms of [4,12,21,4]){frames+=60;real+=60*ms/1000;const v=read(frames,real).report.get('v').totalDecodeTime,step=(v-last)/60*1000;
  assert.ok(step<=8+1e-9&&step>=0,'per-read step '+step);assert.ok(Math.abs(step-Math.min(ms,8))<1e-9);last=v;}
 // A counter reset (new SSRC/receiver) starts over from the native values.
 assert.equal(read(10,.05).report.get('v').totalDecodeTime,.05);
});

test('adapter telemetry and warnings: real decodeMs while the site sees the cap, status.stream on play.xbox.com',async()=>{
 const p=play({preventDrops:true,hud:'full'});p.decode.grow=30;
 p.context.STATES.currentStream.peerConnection=p.pc;
 await p.tick();await p.tick();
 const net=p.api.status.net;assert.ok(net,'telemetry read');assert.ok(Math.abs(net.decodeMs-21)<1e-6,'real decode time, not the 8 ms cap');
 assert.equal(p.api.status.stream.capActive,false,'the adapter alone never triggers the cap');
 assert.ok(!p.api.status.warnings.some(w=>w.key==='prevent-drops'));
 // The site reads getStats: capped, and the next telemetry tick still reads 21 ms and warns.
 const site=(await p.pc.getStats()).get('v');assert.ok(Math.abs(site.totalDecodeTime-site.framesDecoded*.008)<1e-9);
 await p.tick();
 assert.ok(Math.abs(p.api.status.net.decodeMs-21)<1e-6);
 const w=p.api.status.warnings.find(x=>x.key==='prevent-drops');assert.ok(w);assert.match(w.text,/8 ms/);assert.match(w.text,/real: 21,0 ms/);
 assert.equal(p.api.status.stream.capActive,true);assert.equal(p.api.status.stream.resolution,'1080p');
 assert.ok(JSON.parse(p.api.configText()).status.stream.capActive);
 // Stream settings are live keys and survive Restaurar.
 p.api.update({streamResolution:'auto',preventDrops:false});p.api.reset();
 assert.equal(p.api.settings.streamResolution,'auto');assert.equal(p.api.settings.preventDrops,false);
});

test('1440p (experimental): tizen and a 2560×1440 display in the play request, and the data channels ask for it',async()=>{
 const p=play({streamResolution:'1440p'});
 await p.window.fetch(PLAY_URL,{method:'POST',body:playBody,headers:{'x-ms-device-info':deviceInfo}});
 const init=p.sent[0].init;assert.equal(JSON.parse(init.body).settings.osName,'tizen');
 assert.deepEqual({...JSON.parse(init.headers.get('x-ms-device-info')).dev.displayInfo.dimensions},{widthInPixels:2560,heightInPixels:1440});
 const control=new p.window.RTCDataChannel('control'),message=new p.window.RTCDataChannel('message'),input=new p.window.RTCDataChannel('input');
 const dims=JSON.stringify({type:'Message',target:'/streaming/characteristics/dimensionschanged',id:'1',cv:'',
  content:JSON.stringify({horizontal:150,vertical:70,preferredWidth:807,preferredHeight:394,safeAreaLeft:0,safeAreaTop:0,safeAreaRight:807,safeAreaBottom:394,supportsCustomResolution:false})});
 const auth=JSON.stringify({message:'authorizationRequest',accessKey:'k'}),other=JSON.stringify({type:'Message',target:'/streaming/characteristics/orientationchanged',content:'{"orientation":0}'});
 control.send(auth);message.send(other);const bytes=new Uint8Array([1,2]);input.send(bytes);
 assert.deepEqual(control.out,[auth]);assert.deepEqual(message.out,[other]);assert.equal(input.out[0],bytes,'binary and other messages untouched');
 message.send(dims);
 const sentDims=JSON.parse(message.out[1]),c=JSON.parse(sentDims.content);assert.equal(sentDims.id,'1');
 assert.deepEqual(c,{horizontal:150,vertical:70,preferredWidth:2560,preferredHeight:1440,safeAreaLeft:0,safeAreaTop:0,safeAreaRight:2560,safeAreaBottom:1440,supportsCustomResolution:true});
 // The site sent no resolution request: ours follows the dimensions, once per control channel.
 assert.deepEqual(JSON.parse(control.out[1]),{message:'userRequestedResolutionUpdate',resolutionAlias:'1440'});
 message.send(dims);assert.equal(control.out.length,2);
 // The site's own request leaves with the 1440 alias.
 control.send(JSON.stringify({message:'userRequestedResolutionUpdate',resolutionAlias:'1080'}));
 assert.deepEqual(JSON.parse(control.out[2]),{message:'userRequestedResolutionUpdate',resolutionAlias:'1440'});
 assert.deepEqual({...p.stream.info().qhd},{dimensions:2,alias:'site'});
 // Dimensions before the control channel has sent anything: the request waits for it.
 const control2=new p.window.RTCDataChannel('control');message.send(dims);assert.equal(control2.out.length,0);
 control2.send(auth);assert.equal(control2.out.length,2);assert.equal(JSON.parse(control2.out[1]).resolutionAlias,'1440');
});
test('without 1440p the data channels are left alone',()=>{
 const p=play({streamResolution:'1080p-hq'});
 const control=new p.window.RTCDataChannel('control'),message=new p.window.RTCDataChannel('message');
 const dims=JSON.stringify({type:'Message',target:'/streaming/characteristics/dimensionschanged',content:'{"preferredWidth":807,"preferredHeight":394}'});
 const ask=JSON.stringify({message:'userRequestedResolutionUpdate',resolutionAlias:'1080'});
 message.send(dims);control.send(ask);assert.deepEqual(message.out,[dims]);assert.deepEqual(control.out,[ask]);
});

test('real panel refresh rate from the app bridge: status.panelHz and a warning at 120 Hz with a 60 FPS stream',async()=>{
 const p=play({});p.context.STATES={currentStream:{peerConnection:p.pc}};p.decode.grow=60;p.decode.fps=60;
 const warn=()=>p.api.status.warnings.find(w=>w.key==='panel-hz');
 await p.tick();await p.tick();assert.equal(p.api.status.panelHz,null,'no app bridge');assert.equal(warn(),undefined);
 let hz=120.0005,asked=0,busy=-1;p.window.BxAndroid={getDisplayHz:()=>hz,getRefreshRate:()=>asked,getGpuBusy:()=>busy};
 await p.tick();assert.equal(p.api.status.panelHz,120);assert.equal(p.api.status.gpuBusy,null,'the system refused the reading');
 busy=87;await p.tick();assert.equal(p.api.status.gpuBusy,87);assert.match(warn().text,/120 Hz/);assert.match(warn().text,/Taxa da tela/);
 assert.equal(JSON.parse(p.api.configText()).status.panelHz,120);
 // The app asked for 60 Hz and the system kept 120: say so.
 asked=60;await p.tick();assert.match(warn().text,/apesar do pedido de 60 Hz/);
 hz=60;await p.tick();assert.equal(p.api.status.panelHz,60);assert.equal(warn(),undefined);
 // A 30 FPS game on a 120 Hz panel is a whole multiple with room to spare: no warning.
 hz=120;p.decode.fps=30;await p.tick();assert.equal(warn(),undefined);
});

// play.xbox.com host (src/play/host.js) on a minimal fake DOM: the floating widget and the panel dialog.
// player: makes the WebGL2Player class from the page ({Node,status,clock}) for the tests with a live stream.
function host({store={},vw=800,vh=400,player=()=>class {}}={}){
 const timers=[],clock={now:0},rafs=[];let tid=0,mutated=()=>{};
 class Node {
  constructor(tag){this.tagName=String(tag).toUpperCase();this.children=[];this.parent=null;this.attrs={};this.style={};this.dataset={};this.listeners=[];this.hidden=false;this.className='';this.textContent='';this.innerHTML='';}
  get isConnected(){let n=this;while(n.parent)n=n.parent;return n===doc;}
  get parentElement(){return this.parent;}
  compareDocumentPosition(n){return this.parent.children.indexOf(n)>this.parent.children.indexOf(this)?4:2;}
  after(...nodes){for(const n of nodes)n.remove();const list=this.parent.children;list.splice(list.indexOf(this)+1,0,...nodes);for(const n of nodes)n.parent=this.parent;}
  append(...nodes){for(const n of nodes){if(typeof n==='string'){this.textContent+=n;continue;}if(n.parent)n.parent.children.splice(n.parent.children.indexOf(n),1);n.parent=this;this.children.push(n);}}
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
  contains(n){for(;n;n=n.parent)if(n===this)return true;return false;}
  querySelector(sel){for(const c of this.children){if(c.tagName===sel.toUpperCase())return c;const d=c.querySelector(sel);if(d)return d;}return null;}
  setAttribute(k,v){this.attrs[k]=String(v);}getAttribute(k){return this.attrs[k]??null;}hasAttribute(k){return k in this.attrs;}removeAttribute(k){delete this.attrs[k];}
  toggleAttribute(k,on){if(on)this.attrs[k]='';else delete this.attrs[k];}
  get classList(){const el=this;const list=()=>el.className.split(' ').filter(Boolean);
   return {add(c){if(!list().includes(c))el.className=[...list(),c].join(' ');},remove(c){el.className=list().filter(x=>x!==c).join(' ');},contains:c=>list().includes(c)};}
  addEventListener(type,fn,opt){this.listeners.push({type,fn,capture:opt===true||!!opt?.capture});}
  focus(){doc.activeElement=this;}setPointerCapture(){}releasePointerCapture(){}
 }
 const videos=[],status={renderer:{active:'webgl2'}};class MediaStream{getVideoTracks(){return [{readyState:'live'}];}}
 const doc=new Node('#document');doc.documentElement=new Node('html');doc.append(doc.documentElement);doc.head=new Node('head');doc.body=new Node('body');
 doc.documentElement.append(doc.head,doc.body);doc.readyState='complete';
 doc.createElement=t=>new Node(t);doc.querySelectorAll=()=>[];doc.getElementsByTagName=()=>videos;
 const win=new Node('#window');
 // Capture from window down, the target, then bubbling back up, as the browser does.
 function fire(target,type,props={}){
  const e={type,target,button:0,pointerId:1,clientX:0,clientY:0,cancelable:true,defaultPrevented:false,stopped:false,...props,
   stopPropagation(){this.stopped=true;},preventDefault(){this.defaultPrevented=true;}};
  const path=[];for(let n=target;n;n=n.parent)path.unshift(n);if(target!==win)path.unshift(win);
  const up=path.slice(0,-1);
  for(const n of up){for(const l of n.listeners)if(l.type===type&&l.capture)l.fn(e);if(e.stopped)return e;}
  for(const l of target.listeners)if(l.type===type)l.fn(e);
  for(const n of up.reverse()){if(e.stopped)return e;for(const l of n.listeners)if(l.type===type&&!l.capture)l.fn(e);}
  return e;
 }
 const mounted=[];
 const context={document:doc,console,
  localStorage:{getItem:k=>store[k]??null,setItem(k,v){store[k]=String(v);}},
  getComputedStyle:()=>({position:'relative',paddingTop:'0px',paddingRight:'0px',paddingBottom:'0px',paddingLeft:'0px'}),
  MutationObserver:class {constructor(fn){mutated=fn;}observe(){}disconnect(){}},requestAnimationFrame:fn=>rafs.push(fn),performance:{now:()=>clock.now},MediaStream,Node:{DOCUMENT_POSITION_FOLLOWING:4},
  setInterval:()=>0,clearInterval(){},setTimeout(fn,ms){timers.push({fn,ms,id:++tid});return tid;},clearTimeout(id){const i=timers.findIndex(t=>t.id===id);if(i>=0)timers.splice(i,1);},
  location:{hostname:'play.xbox.com'},WebGL2Player:player({Node,status,clock,mutated:()=>mutated()})};
 vm.createContext(context);
 const g=vm.runInContext('globalThis',context);
 Object.assign(g,{innerWidth:vw,innerHeight:vh,addEventListener:(t,fn,o)=>win.listeners.push({type:t,fn,capture:o===true||!!o?.capture})});
 g.window=g;g.top=g;g.BxImageFilter={status,panel:{mount:el=>mounted.push(el)}};
 vm.runInContext(fs.readFileSync('src/play/host.js','utf8'),context);
 const body=doc.body,find=cls=>body.children.find(n=>n.className===cls);
 const launcher=find('bxif-play-launch'),dialog=find('bxif-play-dialog'),backdrop=find('bxif-play-backdrop');
 // A game element under everything and the site's document listeners: record what reaches them.
 const game=new Node('div'),seen=[];game.parent=body;body.children.unshift(game);
 for(const t of ['pointerdown','pointerup','click','touchstart','touchend','mousedown','mouseup'])game.listeners.push({type:t,fn:()=>seen.push(t),capture:false});
 for(const t of ['pointerdown','pointerup','click','touchstart','touchend'])doc.listeners.push({type:t,fn:()=>seen.push('doc:'+t),capture:false});
 const runTimers=ms=>{for(const t of timers.splice(0))if(t.ms<=ms)t.fn();else timers.push(t);};
 // The stream's <video>, playing a live WebRTC track; time passes with the host's 1 s check and, on every
 // animation frame, whatever the DOM mutations queued.
 const addVideo=()=>{const v=new Node('video');Object.assign(v,{srcObject:new MediaStream(),videoWidth:1280});body.append(v);videos.push(v);return v;};
 const flush=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
 const pass=async(ms,frame=()=>{})=>{for(const end=clock.now+ms;clock.now<end;){clock.now+=20;for(const fn of rafs.splice(0))fn();frame();if(clock.now%1000===0)g.BxImageFilter.playHost.scan();await flush();}};
 return {g,doc,win,fire,launcher,dialog,backdrop,game,seen,store,mounted,runTimers,status,addVideo,pass,host:g.BxImageFilter.playHost,
  tap(el,x=0,y=0,id=1){fire(el,'pointerdown',{pointerId:id,clientX:x,clientY:y});fire(el,'pointerup',{pointerId:id,clientX:x,clientY:y});fire(el,'click',{clientX:x,clientY:y});},
  drag(el,[x0,y0],[x1,y1],id=1){fire(el,'pointerdown',{pointerId:id,clientX:x0,clientY:y0});fire(el,'pointermove',{pointerId:id,clientX:x1,clientY:y1});
   fire(el,'pointerup',{pointerId:id,clientX:x1,clientY:y1});fire(el,'click',{clientX:x1,clientY:y1});}};
}
const xy=h=>({...h.host.widget.at()});

test('widget: product name and icon instead of "IF", bottom right while browsing',()=>{
 const h=host();
 assert.equal(h.launcher.getAttribute('aria-label'),'xCloud Enhanced');assert.equal(h.launcher.title,'xCloud Enhanced (Alt+Shift+F)');
 assert.match(h.launcher.innerHTML,/^<svg viewBox="0 0 48 48"[^>]*aria-hidden="true"/);assert.equal(h.launcher.textContent,'');
 assert.equal(h.dialog.getAttribute('aria-label'),'xCloud Enhanced');
 const title=h.dialog.children[0].children[0];assert.equal(title.textContent,'xCloud Enhanced');assert.match(title.innerHTML,/^<svg /);
 assert.match(h.host.diagnosis().text,/\(xCloud Enhanced v/);
 // 800x400, 44 px widget, 12 px margin.
 assert.deepEqual(xy(h),{x:744,y:344});assert.equal(h.launcher.style.left,'744px');assert.equal(h.launcher.style.top,'344px');
 assert.equal(h.backdrop.hidden,true);
});

test('widget: a small move is a tap and toggles the panel; past the threshold it is a drag that never toggles',()=>{
 const h=host();
 h.fire(h.launcher,'pointerdown',{clientX:766,clientY:366});h.fire(h.launcher,'pointermove',{clientX:771,clientY:370});
 h.fire(h.launcher,'pointerup',{clientX:771,clientY:370});h.fire(h.launcher,'click');
 assert.equal(h.dialog.hidden,false,'moved 6.4 px: still a tap');assert.equal(h.launcher.getAttribute('aria-expanded'),'true');
 assert.equal(h.mounted.length,1);assert.deepEqual(xy(h),{x:744,y:344},'a tap does not move the widget');
 h.tap(h.launcher);assert.equal(h.dialog.hidden,true);
 h.drag(h.launcher,[766,366],[300,200]);
 assert.equal(h.dialog.hidden,true,'a drag never opens the panel');
 assert.deepEqual(h.seen,[],'the site never sees the pointer on the widget');
 // The next real tap works again, also after a drag whose click never came.
 h.tap(h.launcher);assert.equal(h.dialog.hidden,false);h.tap(h.launcher);
 h.fire(h.launcher,'pointerdown',{clientX:22,clientY:100});h.fire(h.launcher,'pointermove',{clientX:22,clientY:150});h.fire(h.launcher,'pointercancel',{clientX:22,clientY:150});
 h.runTimers(400);h.fire(h.launcher,'click');assert.equal(h.dialog.hidden,false,'keyboard Enter after a cancelled drag');
});

test('widget: drag clamps to the viewport, snaps to the nearest side, persists and is restored',()=>{
 const store={},h=host({store});
 // Dragged far past the top left corner: clamped while moving.
 h.fire(h.launcher,'pointerdown',{clientX:766,clientY:366});h.fire(h.launcher,'pointermove',{clientX:-500,clientY:-500});
 assert.deepEqual(xy(h),{x:12,y:12});assert.ok(h.launcher.hasAttribute('data-drag'));
 h.fire(h.launcher,'pointermove',{clientX:300,clientY:200});assert.deepEqual(xy(h),{x:278,y:178});
 h.fire(h.launcher,'pointerup',{clientX:300,clientY:200});
 assert.ok(!h.launcher.hasAttribute('data-drag'));
 // x 278 + 22 < 400: left side; y (178-12)/(344-12) = 0.5.
 assert.deepEqual({...h.host.widget.saved()},{side:'left',y:.5});assert.deepEqual(xy(h),{x:12,y:178});
 assert.deepEqual(JSON.parse(store[h.host.widget.key]),{side:'left',y:.5});
 // Restored on the next load and kept on screen in another viewport (rotation): same side, same relative height.
 const r=host({store,vw:400,vh:800});assert.deepEqual(xy(r),{x:12,y:378});
 r.g.innerWidth=300;r.g.innerHeight=200;r.fire(r.win,'resize');assert.deepEqual(xy(r),{x:12,y:78});
 // Right half snaps right; bad saved data falls back to the default spot.
 r.drag(r.launcher,[20,90],[260,150]);assert.equal(r.host.widget.saved().side,'right');assert.equal(xy(r).x,244);
 for(const bad of ['{broken','{"side":"top","y":0.5}','{"side":"left","y":"x"}'])assert.deepEqual(xy(host({store:{[h.host.widget.key]:bad}})),{x:744,y:344});
 // Pure helpers: safe-area insets push the edges in; a viewport smaller than the widget pins it to the corner.
 const w=h.host.widget,inset={top:30,right:20,bottom:10,left:40};
 assert.deepEqual({...w.place({side:'left',y:0},800,400,inset)},{x:52,y:64});assert.deepEqual({...w.place({side:'right',y:1},800,400,inset)},{x:724,y:334});
 assert.deepEqual({...w.place({side:'right',y:7},30,30,{top:0,right:0,bottom:0,left:0})},{x:12,y:12});
 assert.deepEqual({...w.snap(500,1000,800,400,inset)},{side:'right',y:1});
});

test('panel: a tap outside closes it without reaching the game; presses inside, drags ending outside and Esc behave',()=>{
 const h=host();
 h.tap(h.launcher);assert.equal(h.dialog.hidden,false);assert.equal(h.backdrop.hidden,false);
 // A press inside the panel that ends outside (slider drag): stays open.
 const inside=h.dialog.children[2];
 h.fire(inside,'pointerdown',{pointerId:3});h.fire(h.backdrop,'pointerup',{pointerId:3});h.fire(h.doc.body,'click');
 assert.equal(h.dialog.hidden,false);
 // A cancelled press on the layer is not a tap.
 h.fire(h.backdrop,'pointerdown',{pointerId:4});h.fire(h.backdrop,'pointercancel',{pointerId:4});h.fire(h.backdrop,'pointerup',{pointerId:4});
 assert.equal(h.dialog.hidden,false);
 // Outside tap (touch sequence): closes; nothing reaches the game; the layer swallows the trailing events, then goes.
 h.seen.length=0;
 const down=h.fire(h.backdrop,'pointerdown',{pointerId:5}),ts=h.fire(h.backdrop,'touchstart');
 h.fire(h.backdrop,'pointerup',{pointerId:5});
 assert.equal(h.dialog.hidden,true);assert.equal(h.launcher.getAttribute('aria-expanded'),'false');
 h.fire(h.backdrop,'touchend');h.fire(h.backdrop,'mousedown');h.fire(h.backdrop,'mouseup');h.fire(h.backdrop,'click');
 assert.ok(down.defaultPrevented&&ts.defaultPrevented);assert.deepEqual(h.seen,[]);
 assert.equal(h.backdrop.hidden,false,'still catching the trailing events');h.runTimers(400);assert.equal(h.backdrop.hidden,true);
 // The widget sits above the layer: tapping it closes the open panel too, and the layer goes at once.
 h.tap(h.launcher);h.tap(h.launcher);assert.equal(h.dialog.hidden,true);assert.equal(h.backdrop.hidden,true);
 // Reopened right after an outside tap: the pending hide does not remove the layer.
 h.tap(h.launcher);h.fire(h.backdrop,'pointerdown',{pointerId:6});h.fire(h.backdrop,'pointerup',{pointerId:6});h.tap(h.launcher);
 h.runTimers(400);assert.equal(h.dialog.hidden,false);assert.equal(h.backdrop.hidden,false);
 // Esc: inside the panel, and from outside it (focus on the widget).
 h.fire(inside,'keydown',{key:'Escape'});assert.equal(h.dialog.hidden,true);
 h.tap(h.launcher);const esc=h.fire(h.launcher,'keydown',{key:'Escape'});assert.equal(h.dialog.hidden,true);assert.ok(esc.defaultPrevented);
 // Alt+Shift+F still toggles; Esc with the panel closed is left to the site.
 h.fire(h.doc.body,'keydown',{key:'F',code:'KeyF',altKey:true,shiftKey:true});assert.equal(h.dialog.hidden,false);assert.equal(h.backdrop.hidden,false);
 h.fire(h.doc.body,'keydown',{key:'F',code:'KeyF',altKey:true,shiftKey:true});assert.equal(h.dialog.hidden,true);assert.equal(h.backdrop.hidden,true);
 assert.equal(h.fire(h.doc.body,'keydown',{key:'Escape'}).defaultPrevented,false);
});

test('widget: defaults and saved spots stay clear of the site header (Xbox menu button at the top left)',()=>{
 const zero={top:0,right:0,bottom:0,left:0},w=host().host.widget,overlap=(p,r)=>p.x<r.x+r.w&&p.x+44>r.x&&p.y<r.y+r.h&&p.y+44>r.y;
 // Poco F7 landscape viewport, the site's guide button at about (10,16) 40x40.
 const guide={x:10,y:16,w:40,h:40},inGame=w.place(w.home(true),806,394,zero),browsing=w.place(w.home(false),806,394,zero);
 assert.deepEqual({...inGame},{x:750,y:126});assert.deepEqual({...browsing},{x:750,y:338});
 for(const p of [inGame,browsing]){assert.ok(!overlap(p,guide));assert.ok(p.y>=w.band,'below the header row');}
 // A saved spot at the very top (old builds, or a drag to the top) is nudged below the band, on either side.
 for(const side of ['left','right'])assert.equal(w.place({side,y:0},806,394,zero).y,64);
 const store={[w.key]:JSON.stringify({side:'left',y:0})},h=host({store,vw:806,vh:394});assert.deepEqual(xy(h),{x:12,y:64});
 // Dragged into the top left corner: free while dragging, then settles on the left edge under the band.
 h.fire(h.launcher,'pointerdown',{clientX:34,clientY:86});h.fire(h.launcher,'pointermove',{clientX:10,clientY:10});
 assert.deepEqual(xy(h),{x:12,y:12});h.fire(h.launcher,'pointerup',{clientX:10,clientY:10});
 assert.deepEqual({...h.host.widget.saved()},{side:'left',y:0});assert.deepEqual(xy(h),{x:12,y:64});assert.ok(!overlap(xy(h),guide));
 // A viewport too short for the band keeps the widget on screen.
 assert.equal(w.place({side:'left',y:0},300,100,zero).y,44);
});

test('widget: re-appended after hydration removes it, keeping its spot',()=>{
 const h=host();h.drag(h.launcher,[766,366],[100,100]);const at=xy(h);
 h.launcher.remove();h.backdrop.remove();h.dialog.remove();
 h.host.scan();assert.ok(h.launcher.isConnected&&h.dialog.isConnected&&h.backdrop.isConnected);
 assert.deepEqual(xy(h),at);assert.equal(h.launcher.style.left,at.x+'px');
});

// Which picture is on screen: the class on the video hides it and shows the canvas (host.js CSS). The fake player
// draws a frame every 20 ms unless its context is lost, as image-filter.js does (bxTiming.lastShown).
function streamHost({lost=false,init=()=>{},gl=true}={}){
 const made=[],o={lost,gl,init};
 const h=host({player:({Node,status,clock,mutated})=>class {
  constructor(video){this.$video=video;this.$canvas=new Node('canvas');video.parent.append(this.$canvas);this.lost=o.lost;this.callbacks=[];this.bxTiming={lastShown:null};made.push(this);mutated();}
  async init(){if(o.gl)this.gl={isContextLost:()=>this.lost};o.init(this);}
  frameCallback(fn){this.callbacks.push(fn);}
  frame(){if(!this.stalled&&(!this.lost||status.renderer.active==='webgpu'))this.bxTiming.lastShown=clock.now;for(const fn of this.callbacks.splice(0))fn();}
  destroy(){this.destroyed=true;this.$canvas.remove();mutated();}}});
 const video=h.addVideo(),frame=()=>made.at(-1)?.frame();
 return {...h,made,o,video,run:ms=>h.pass(ms,frame),treated:()=>video.classList.contains('bxif-play-source')};
}
test('host: the original video is hidden only once a frame was drawn on the canvas',async()=>{
 const h=streamHost();await h.pass(1000);
 assert.equal(h.made.length,1);assert.equal(h.host.player(),h.made[0]);
 assert.equal(h.treated(),false,'player ready, nothing drawn yet');
 await h.run(20);assert.equal(h.treated(),true,'covered by the first frame, without waiting for the 1 s check');
 assert.equal(h.made[0].callbacks.length,0,'nothing is left running per frame');
 // The canvas shows only while the video is hidden, so the two never disagree.
 assert.match(fs.readFileSync('src/play/host.js','utf8'),/visibility:hidden\}\nvideo\.bxif-play-source~canvas\.bxif-play-canvas\{visibility:visible\}\nvideo\.bxif-play-source:has\(~canvas\.bxif-play-canvas\)\{opacity:0 !important\}/);
});
test('host: a context lost for more than 1 to 2 s shows the original video; a shorter loss changes nothing',async()=>{
 const h=streamHost();await h.run(1500);assert.equal(h.treated(),true);const p=h.made[0];
 // Shorter than a second, across a check: not a change on screen, not even twice in a row.
 for(let i=0;i<3;i++){p.lost=true;for(let t=0;t<900;t+=20){await h.run(20);assert.equal(h.treated(),true);}p.lost=false;await h.run(100);assert.equal(h.treated(),true);}
 p.lost=true;let after=0;while(h.treated()&&after<5000){await h.run(20);after+=20;}
 assert.ok(after>1000&&after<=2000,`original video back after ${after} ms`);
 assert.equal(h.host.player(),p,'the player is kept, to come back');assert.ok(!p.destroyed);
 await h.run(5000);assert.equal(h.treated(),false);assert.equal(h.made.length,1);
 // Context restored, no new frame yet: still the video. Then the treatment comes back with the first new frame.
 p.lost=false;p.stalled=true;await h.run(3000);assert.equal(h.treated(),false,'nothing drawn since the context came back');
 p.stalled=false;await h.run(1000);assert.equal(h.treated(),true);
 // And again: the next loss gets its own 1 to 2 s.
 p.lost=true;after=0;while(h.treated()&&after<5000){await h.run(20);after+=20;}assert.ok(after>1000&&after<=2000,`second loss: ${after} ms`);
 // The stream ends with the context still lost: everything is taken down.
 h.video.srcObject=null;await h.run(1000);assert.equal(h.host.player(),null);assert.ok(p.destroyed);assert.equal(h.treated(),false);
});
test('host: a context that came back but draws nothing does not keep a blank canvas on screen',async()=>{
 const h=streamHost();await h.run(1500);const p=h.made[0];
 p.lost=true;await h.run(600);p.lost=false;p.stalled=true;await h.run(2000);assert.equal(h.treated(),false);
 p.stalled=false;await h.run(1000);assert.equal(h.treated(),true);
});
test('host: a hidden page (no frames, lastShown null) without a loss changes nothing; a loss while hidden is handled',async()=>{
 const h=streamHost();await h.run(1500);const p=h.made[0];
 p.stalled=true;p.bxTiming.lastShown=null;await h.run(10000);assert.equal(h.treated(),true);
 // The system took the context while the app was in the background: the video is there on return, then the treatment.
 p.lost=true;await h.run(3000);assert.equal(h.treated(),false);
 p.lost=false;await h.run(3000);assert.equal(h.treated(),false);p.stalled=false;await h.run(1000);assert.equal(h.treated(),true);
});
test('host: context lost at creation: the video is never hidden, the treatment starts when the context comes back',async()=>{
 const h=streamHost({lost:true,init:()=>{h.status.mode='error';}});
 for(let t=0;t<4000;t+=20){await h.run(20);assert.equal(h.treated(),false);}
 const p=h.made[0];assert.equal(h.made.length,1);assert.equal(h.host.player(),p);assert.equal(p.callbacks.length,0);
 h.status.mode='ready';p.lost=false;await h.run(1000);assert.equal(h.treated(),true);
});
test('host: canvases the site dropped, or left before a video it moved, go back after the video',async()=>{
 const h=streamHost();await h.run(1500);const p=h.made[0],after=()=>{const list=h.video.parent.children,i=list.indexOf(h.video);return list.slice(i+1,i+3);};
 p.$canvas.remove();await h.run(1000);assert.equal(after()[0],p.$canvas);
 const box=h.doc.createElement('div');h.doc.body.append(box);box.append(h.video);await h.run(1000);assert.equal(after()[0],p.$canvas,'follows the video to another box');
 // WebGPU's canvas stays under WebGL2's.
 const gpu=h.doc.createElement('canvas');p.bxGpu={canvas:gpu};await h.run(1000);assert.deepEqual(after(),[gpu,p.$canvas]);
 box.append(h.video);await h.run(1000);assert.deepEqual(after(),[gpu,p.$canvas]);
 assert.equal(h.made.length,1,'same player');assert.equal(h.treated(),true);
});
test('host: with WebGPU drawing, losing the WebGL2 context changes nothing until WebGL2 has to draw',async()=>{
 const h=streamHost();await h.run(1500);const p=h.made[0];h.status.renderer.active='webgpu';p.lost=true;
 for(let t=0;t<5000;t+=20){await h.run(20);assert.equal(h.treated(),true);}
 // WebGPU fails too and hands the frames to the lost WebGL2 context.
 h.status.renderer.active='webgl2';await h.run(2000);assert.equal(h.treated(),false);
 h.status.renderer.active='webgpu';await h.run(1000);assert.equal(h.treated(),true,'WebGPU drawing again');
});
test('host: init() that rejects or a missing WebGL2 leaves the video visible and waits before trying again',async()=>{
 for(const [name,opts] of [['rejects',{init(){throw new Error('forced in test');}}],['no WebGL2',{gl:false}]]){
  const h=streamHost(opts);h.g.console={...console,warn(){}};
  await h.run(4000);assert.equal(h.made.length,1,name+': one attempt, not one per frame');
  assert.equal(h.treated(),false);assert.equal(h.host.player(),null,name);assert.ok(h.made[0].destroyed);
  await h.run(3000);assert.equal(h.made.length,2,name+': tried again after a few seconds');
  // It works on a later attempt.
  Object.assign(h.o,{init(){},gl:true});await h.run(6000);assert.equal(h.made.length,3);assert.equal(h.host.player(),h.made[2]);assert.equal(h.treated(),true);
 }
});
