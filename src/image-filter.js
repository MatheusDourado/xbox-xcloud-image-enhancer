// Canvas player adapter (src/player.js) for the shared restoration engine: rendering, frame timing, stream telemetry
// and the window.BxImageFilter API read by the panel (panel.js) and the in-game HUD (hud.js).
(() => {
 const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
 // v9 has measured defaults; a new key keeps v8.x saved values from overriding them.
 const key='BxImageFilter.v9';let saved;try{saved=JSON.parse(localStorage.getItem(key));}catch{}
 // Spec 3 changed the defaults (sharpness 2, no Compression/Detail, Debanding 60%). A user still on the
 // untouched v9 defaults moves to the new ones once; anything customised stays. 'Padrão v9' brings them back.
 try{if(saved&&typeof saved==='object'&&!localStorage.getItem('BxImageFilter.spec3')){const v9=BxRestoration.presets.v9.values;
  if(Object.entries(v9).every(([k,v])=>saved[k]===undefined||saved[k]===v))for(const k of ['sharpness','cleanup','deband','detail'])delete saved[k];}
  localStorage.setItem('BxImageFilter.spec3','1');}catch{}
 const settings=BxRestoration.normalize(saved);
 // Native image controls own sharpening; removed experimental color overrides stay neutral.
 settings.contrast=1;settings.saturation=1;settings.shadows=0;
 const status={mode:'waiting',frames:0,lastFrame:0,resolution:'',error:'',gpuP95:null,measurement:'cadence',adaptation:'',neural:'off',fps:null,fpsTreated:null,fpsShown:null,
  // Display intervals (ms) of the last ~8 s at 30 FPS, oldest first: the HUD's pacing graph.
  intervals:[],intervalsTotal:0,net:null,warnings:[],adaptive:null,capture:{active:false,frames:0,reason:''},
  // GPU time estimate {p50, p95, count} from fences when the browser has no GPU timer (see Engine.startFence).
  gpuEstimate:null,
  // Fence trend above 1.5 frame intervals for 3 windows (Engine budget.fenceTrend): a warning only.
  gpuTrend:false,
  // desynchronized attribute of the current canvas context (null before the first player).
  desynchronized:null,
  // Renderer (Spec 4): the setting, the one drawing now, its state (webgl2, starting, webgpu, fallback) and why.
  // probe: {vendor, architecture} of the WebGPU adapter for the 'auto' choice (BxRestoration.autoRenderer), null
  // until a WebGPU engine is created or, while AUTO_WEBGPU names a GPU, the adapter is probed once.
  renderer:{setting:settings.renderer,active:'webgl2',state:'webgl2',reason:'',adapter:null,timestamps:null,warmMs:null,probe:null},
  // play.xbox.com (BxPlayStream.info): the stream settings, what the last session asked of the server and whether the
  // site's decoding time is being capped (capActive); null before the host reads it.
  stream:null,
  // Real refresh rate of the panel right now (Android app bridge, Display.getRefreshRate); null in a browser.
  panelHz:null,
  // Whole-GPU load in percent from the Android app (Adreno sysfs), null when the system does not let the app read it.
  gpuBusy:null,
  // Audit C02: what the last frame really ran (BxRestoration.planEffective: strengths after the compression adaptation
  // and the GPU budget, the AA path, requested values and the budget's cuts) and every reduction of the current
  // budget in order ({step, reason, revision, source}); status.adaptation is only the last reason.
  effective:null,cuts:[],
  // GPU limit in use, in ms (BxRestoration.gpuLimit): the setting, doubled while the stream runs at 30 FPS; 0 when off.
  gpuLimit:null,
  // Audit 10.2.4 E1: frames left untreated because two were still on the GPU (engine.busy), since the page loaded.
  busySkipped:0};
 let activeEngine=null,activePlayer=null;
 // Physical pixels the video occupies on screen. The canvas CSS box is fixed by Better
 // xCloud (object-fit contain), so this does not depend on the canvas backing size.
 // Without layout yet, fall back to the display/HDMI mode height.
 function displayHeight(player,w,h){
  const dpr=window.devicePixelRatio||1,rect=player?.$canvas?.getBoundingClientRect?.();
  if(rect&&rect.width>0&&rect.height>0&&w&&h)return Math.round(Math.min(rect.height,rect.width*h/w)*dpr);
  return Math.round((screen?.height||0)*dpr);
 }
 // displayHeight at most every 500 ms per player, at once for a new video size or after the canvas box changes
 // (ResizeObserver): getBoundingClientRect can force a synchronous layout inside the frame callback after each HUD or
 // panel write (audit 10.2.4).
 function shownHeight(player,w,h){const now=performance.now(),c=player.bxShown;
  if(!player.bxResize&&typeof ResizeObserver==='function'&&player.$canvas instanceof Element){player.bxResize=new ResizeObserver(()=>{player.bxShown=null;});player.bxResize.observe(player.$canvas);}
  if(c&&c.w===w&&c.h===h&&now-c.at<500)return c.value;player.bxShown={w,h,at:now,value:displayHeight(player,w,h)};return player.bxShown.value;}
 // Settings that do not change the processed image keep the GPU adaptation.
 // streamResolution and preventDrops (play.xbox.com) apply to the next stream: no GPU adaptation reset either.
 const LIVE_KEYS=new Set(['mode','smoothing','hud','hudPosition','desynchronized','renderer','streamResolution','preventDrops']);
 // Bumped by every capture/Fluidez change: a failed direct capture is retried after the user changes either.
 let captureEpoch=0;
 // Bumped by every renderer change: a WebGPU renderer that failed is tried again only after it.
 let rendererEpoch=0;
 const api=window.BxImageFilter={settings,status,diagnostic:false,panelOpen:false,presets:BxRestoration.presets,
  // Restores the treatment; the HUD choice is a display preference and stays, and so do the stream settings.
  reset(){const {hud,hudPosition,streamResolution,preventDrops}=settings;Object.assign(settings,BxRestoration.defaults,{hud,hudPosition,streamResolution,preventDrops});persist();api.diagnostic=false;activeEngine?.resetBudget();if(activePlayer){activePlayer.bxReferenceFps=null;activePlayer.bxTimes=[];activePlayer.bxCadenceMark=performance.now();}},
  // Explicit override of the automatic reduction (audit C02): turns back on everything the GPU budget cut, keeping the
  // settings. The budget measures again from scratch and may cut again if the GPU stays over the limit.
  restoreBudget(){const player=activePlayer;if(!activeEngine)return false;if(player){player.bxEngine?.resetBudget();player.bxGpu?.engine?.resetBudget();}else activeEngine.resetBudget();
   status.adaptation='';status.cuts=[];if(player){player.bxReferenceFps=null;player.bxTimes=[];player.bxCadenceMark=performance.now();}return true;},
  // Unchanged values are ignored: the gamepad repeats a held direction ~10 times a second, even at the ends.
  update(patch){const changed=Object.keys(patch).filter(k=>settings[k]!==patch[k]);if(!changed.length)return;
   Object.assign(settings,patch);if(changed.includes('capture')||changed.includes('fluidity'))captureEpoch++;if(changed.includes('renderer'))rendererEpoch++;if(changed.some(k=>!LIVE_KEYS.has(k)))activeEngine?.resetBudget();persist(true);},
  // Applies the values of a named preset (BxRestoration.presets) through update().
  applyPreset(name){const p=BxRestoration.presets[name];if(p)api.update({...p.values});},
  // Name of the preset the current settings match (BxRestoration.presetOf).
  preset:()=>BxRestoration.presetOf(settings),
  // True while a frame was treated in the last 2.5 s.
  get active(){return !!status.lastFrame&&Date.now()-status.lastFrame<2500;},
  // Whether direct capture can run here (MediaStreamTrackProcessor and VideoFrame exist).
  directSupported:()=>typeof MediaStreamTrackProcessor==='function'&&typeof VideoFrame==='function',
  // The measurement (diagnostics) belongs to the player and is shared by its two renderers, so a renderer
  // change during a recording only starts a new segment (config.renderer); the metadata names the renderer
  // drawing when the recording started.
  async startMeasurement(){const player=activePlayer,video=player?.$video;if(!activeEngine)return false;
   const initial=await BxRestoration.captureVideoStats(video,peer());const engine=activeEngine;if(!engine||activePlayer!==player)return false;
   const sc=globalThis.screen;
   const gpu=engine.renderer==='webgpu',glEngine=player.bxEngine,gl=glEngine?.gl;
   // The unmasked GPU (WEBGL_debug_renderer_info, when the browser exposes it; 'WebKit WebGL' otherwise), the
   // spatial precision profile and whether variants compile in parallel: what the Poco cannot say otherwise.
   let unmasked=null;try{const dbg=gl?.getExtension('WEBGL_debug_renderer_info');if(dbg)unmasked={renderer:gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)??null,vendor:gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)??null};}catch{}
   engine.diagnostics.start({userAgent:navigator.userAgent,renderer:gpu?'WebGPU '+[engine.adapter?.vendor,engine.adapter?.architecture].filter(Boolean).join(' '):engine.gl.getParameter(engine.gl.RENDERER),api:gpu?'webgpu':'webgl2',timer:!!engine.ext,gpuMethod:engine.ext?(gpu?'timestamp':'timer'):engine.fenceTiming?'fence':null,floatTargets:engine.floatTargets,
    gpu:unmasked,spatialPrecision:glEngine?.spatialPrecision??null,parallelCompile:!!glEngine?.parallelCompile,warmMs:glEngine?.warmMs??null,
    screen:{width:sc?.width??null,height:sc?.height??null,dpr:window.devicePixelRatio??null,refreshPref:androidCall('getRefreshRate')},app:androidCall('getAppInfo'),
    capture:{...status.capture},smoothing:status.smoothing??null,initial});
   const id=engine.diagnostics.startedAt;measureRefresh().then(hz=>{if(engine.diagnostics.startedAt===id)engine.diagnostics.annotate({refreshMeasuredHz:hz});});
   return true;},
  // True while the active engine's diagnostics are recording.
  get measuring(){return !!activeEngine?.diagnostics.active;},
  // Stops the recording and saves the JSON. A recording without any treated frame (no segments) is not
  // saved: the report comes back with saved false, so the panel can say why there is no file.
  async exportMeasurement(){const engine=activeEngine,player=activePlayer;if(!engine)return null;player?.bxEngine?.poll();player?.bxGpu?.engine?.poll();engine.diagnostics.stop();
   const report=engine.diagnostics.report();report.final=await BxRestoration.captureVideoStats(player?.$video,peer());report.net=status.net;
   report.status={fpsTreated:status.fpsTreated,fpsShown:status.fpsShown,capture:status.capture,fluidity:status.fluidity??null,adaptive:status.adaptive,smoothing:status.smoothing??null,pacing:status.pacing??null,origin:status.origin??null,gpuP95:status.gpuP95,gpuEstimate:status.gpuEstimate,measurement:status.measurement,neural:status.neural,
    adaptation:status.adaptation,cuts:status.cuts,effective:status.effective,busySkipped:status.busySkipped,display:status.display??null,panelHz:status.panelHz,resolution:status.resolution,renderer:{...status.renderer},stream:status.stream,warnings:status.warnings.map(w=>w.text)};
   const saved=report.segments.length>0;if(saved)BxRestoration.downloadReport(report);
   report.saved=saved;return report;},
  // Clipboard: the Android app's bridge first (its WebView may deny navigator.clipboard).
  async copyText(text){try{if(window.BxAndroid?.copyText?.(text))return true;}catch{}try{await navigator.clipboard.writeText(text);return true;}catch{return false;}},
  // Configuration summary to paste in a support conversation (no account data).
  configText(){
   const o=status.origin,round=v=>typeof v==='number'?Math.round(v*10)/10:v;
   return JSON.stringify({build:globalThis.BxBuild?.version,app:window.BxAndroid?.getAppInfo?.()??null,screen:`${screen.width}×${screen.height} @${window.devicePixelRatio}`,
    status:{resolution:status.resolution,stream:status.stream,panelHz:status.panelHz,fps:round(status.fps),fpsShown:round(status.fpsShown),fpsTreated:round(status.fpsTreated),gpuP95:status.gpuP95,gpuEstimate:status.gpuEstimate,measurement:status.measurement,adaptation:status.adaptation,cuts:status.cuts.map(c=>c.reason),effective:status.effective,neural:status.neural,smoothing:status.smoothing,fluidity:status.fluidity,capture:status.capture,adaptive:status.adaptive},
    pacing:status.pacing&&{meanMs:round(status.pacing.meanMs),deviationMs:round(status.pacing.deviationMs),p95Ms:round(status.pacing.p95Ms),hitches:status.pacing.hitches},
    origin:o&&{server:o.server&&[round(o.server.meanMs),round(o.server.deviationMs)],arrival:o.arrival&&[round(o.arrival.meanMs),round(o.arrival.deviationMs)],missed:o.missed,presented:o.presented},
    net:status.net&&Object.fromEntries(Object.entries(status.net).map(([k,v])=>[k,k==='bitsPerPixel'&&typeof v==='number'?Math.round(v*1000)/1000:round(v)])),warnings:status.warnings.map(w=>w.text),
    preset:api.preset(),treatment:BxRestoration.normalize(settings)},null,1);},
 };
 // Calls the Android app bridge method name (window.BxAndroid); null outside the app or on error.
 function androidCall(name){try{const v=window.BxAndroid?.[name]?.();return v===undefined?null:v;}catch{return null;}}
 // Display refresh rate from 30 animation frames (median interval); null when the page is hidden.
 function measureRefresh(){return new Promise(resolve=>{const times=[],timer=window.setTimeout(()=>resolve(null),2000);
  // rAF callback: collects 31 timestamps, then resolves the median-interval refresh rate in Hz.
  const step=t=>{times.push(t);if(times.length<31){window.requestAnimationFrame(step);return;}
   const d=times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b),m=d[d.length>>1];window.clearTimeout(timer);resolve(m>0?Math.round(10000/m)/10:null);};
  window.requestAnimationFrame(step);});}
 // Applies smoothing at once; the storage write is grouped (deferred=true) while a control is being moved.
 let saveTimer=0;
 // Writes the normalized settings to localStorage now.
 function save(){saveTimer=0;try{localStorage.setItem(key,JSON.stringify(BxRestoration.normalize(settings)));}catch{}}
 // Saves the settings (after 400 ms when deferred) and reapplies smoothing at once.
 function persist(deferred){window.clearTimeout(saveTimer);if(deferred)saveTimer=window.setTimeout(save,400);else save();smoothingTick();}
 // Follow the connection independently of the renderer and whether the menu is open.
 const peer=()=>typeof STATES==='undefined'?null:STATES.currentStream?.peerConnection;
 let smoothingPeer=null,smoothingTimer=null;
 // Restores the browser's own buffering on the last peer connection and forgets it.
 function releaseSmoothing(){try{BxRestoration.applySmoothing(smoothingPeer,0);}catch{}smoothingPeer=null;}
 // Applies the smoothing buffer target to the current peer connection; result in status.smoothing.
 function smoothingTick(){
  const current=peer();if(current!==smoothingPeer){releaseSmoothing();smoothingPeer=current;}
  try{status.smoothing=BxRestoration.applySmoothing(current,settings.smoothing);}
  catch{status.smoothing={state:'error',requestedMs:settings.smoothing};}
 }
 // Stream telemetry for the panel, the HUD and the compression-adaptive treatment: one getStats per
 // second, only while one of them needs it.
 let telemetryBusy=false,lastRtp=null,telemetryPeer=null,telemetryIdentity=null,bppSamples=[];
 // One getStats round: status.net, compression adaptation, measurement timeline, then warnings.
 async function pollTelemetry(){
  const pc=peer();
  // A new session starts from scratch: no deltas or QP level carried over from the previous game.
  if(pc!==telemetryPeer){telemetryPeer=pc;lastRtp=null;telemetryIdentity=null;status.net=null;status.adaptive=null;bppSamples=[];}
  if(!pc?.getStats||telemetryBusy||!(api.panelOpen||settings.hud!=='off'||settings.adaptive||api.measuring||activeEngine&&(!activeEngine.ext||settings.gpuBudget>0))){updateWarnings();return;}
  telemetryBusy=true;
  try{let rtp=null,rtt=null;const stats=await BxRestoration.readStats(pc);
   if(peer()!==pc)return;
   stats.forEach(item=>{if(item.type==='inbound-rtp'&&item.kind==='video')rtp=item;
    if(item.type==='candidate-pair'&&item.nominated&&item.state==='succeeded'&&Number.isFinite(item.currentRoundTripTime))rtt=item.currentRoundTripTime*1000;});
   const info=rtp&&stats.get?.(rtp.codecId),profile=BxRestoration.h264Profile(info?.sdpFmtpLine);
   const codec=info?.mimeType?info.mimeType.replace('video/','')+(profile?' '+profile:''):null;
   // Audit C08: a new inbound stream (id, SSRC), codec or frame size starts the deltas and the compression estimate
   // over, so neither the QP mean nor the bit-per-pixel window of another stream carries over.
   const identity=rtp?[rtp.id,rtp.ssrc,info?.mimeType??'',rtp.frameWidth??'',rtp.frameHeight??''].join('|'):null;
   if(identity!==null&&identity!==telemetryIdentity){if(telemetryIdentity!==null){lastRtp=null;bppSamples=[];status.adaptive=null;}telemetryIdentity=identity;}
   const d=BxRestoration.decoderSummary(lastRtp,rtp?{...rtp,codec}:null),q=BxRestoration.streamSummary(lastRtp,rtp);lastRtp=rtp;
   status.net=d&&{codec:d.codec,profile,fpsReceived:d.fps,decoder:d.kind,implementation:d.implementation,decodeMs:d.dtMs,bufferMs:d.jitterMs,rttMs:rtt,...q};
   // The QP scale (0-51) and the level calibration are H.264's: another codec (VP9/AV1 use 0-255) is estimated
   // from the bits per pixel instead. Without codec information the stream is xCloud's H.264.
   const h264=!info?.mimeType||/h264/i.test(info.mimeType);
   if(h264&&Number.isFinite(rtp?.qpSum))adaptToCompression(q?.qp??null,q?.frames??0);else adaptToBitrate(q?.bitsPerPixel??null,q?.frames??0);
   const diag=activeEngine?.diagnostics;
   if(diag?.active&&d)diag.timeline({fpsReceived:d.fps,fpsTreated:api.active?status.fpsTreated:null,fpsShown:api.active?status.fpsShown:null,bitrateMbps:q?.bitrateMbps,lossPct:q?.lossPct,rttMs:rtt,decodeMs:d.dtMs,bufferMs:d.jitterMs,
    qp:q?.qp,bitsPerPixel:q?.bitsPerPixel,level:status.adaptive?.level,gpuMs:status.gpuP95??status.gpuEstimate?.p95,waitMs:status.fluidity?.extraMs,
    decoderDropped:q?.framesDropped,freezes:q?.freezes,capture:activePlayer?.bxDirect?.rendered>0?'direct':'video',
    // Source size, physical video height on screen and the refresh rate asked of the app (audit F10).
    width:q?.width,height:q?.height,display:status.display,refreshHz:androidCall('getRefreshRate'),panelHz:status.panelHz,gpuBusy:status.gpuBusy});
  }catch{status.net=null;}finally{telemetryBusy=false;updateWarnings();}
 }
 // The quantizer level moves the treatment only after a sustained change: an exponential mean of
 // the per-second QP, weighted by the frames behind each sample (a 2-frame keyframe second after a
 // stall barely counts), and a new level only when it moves by two steps (0.2) or more (no pumping).
 function adaptToCompression(qp,frames){
  if(!Number.isFinite(qp)||!(frames>0))return;
  const a=status.adaptive,weight=.3*Math.min(1,frames/30),mean=a?.qpMean==null?qp:a.qpMean*(1-weight)+qp*weight,target=BxRestoration.compressionLevel(mean);
  // Levels are multiples of 0.1: compare against 0.15, since 1.0-0.8 is 0.19999… in floating point.
  const level=a?.level==null||Math.abs(target-a.level)>.15?target:a.level;
  status.adaptive={source:'qp',qp,qpMean:mean,level,scales:BxRestoration.compressionScales(level)};
 }
 // Without the QP (Android WebView), the bits per pixel of the last minute: their 80th percentile, so
 // quiet scenes (few bits at a low QP) do not read as heavy compression. Seconds with under 10 frames
 // (stalls) are skipped; the first estimate needs 5 seconds. Same hysteresis as the QP.
 function adaptToBitrate(bpp,frames){
  if(!Number.isFinite(bpp)||!(bpp>0)||!(frames>=10))return;
  // Samples expire after a minute of stream time (audit C08): a stall or a hidden page does not keep old seconds.
  const now=Date.now();bppSamples.push({at:now,bpp});while(bppSamples.length>60||bppSamples.length&&now-bppSamples[0].at>60000)bppSamples.shift();if(bppSamples.length<5)return;
  const sorted=bppSamples.map(e=>e.bpp).sort((a,b)=>a-b),p80=sorted[Math.ceil(sorted.length*.8)-1],qp=BxRestoration.qpFromBitsPerPixel(p80),target=BxRestoration.compressionLevel(qp);
  const a=status.adaptive,level=a?.level==null||Math.abs(target-a.level)>.15?target:a.level;
  status.adaptive={source:'bitrate',qp:null,qpMean:null,qpEstimate:qp,bitsPerPixel:p80,level,scales:BxRestoration.compressionScales(level)};
 }
 const MAX_BITRATE=15360000;
 // Rebuilds status.warnings from native prefs, telemetry and budget cuts; also reads panelHz and gpuBusy.
 function updateWarnings(){
  const w=[],net=status.net,dec=v=>v.toFixed(1).replace('.',globalThis.BxI18n?.decimal??',');
  if(net?.height&&net.height<1000)w.push({level:'warn',key:'stream',text:t('O servidor está enviando {0}p.',net.height)});
  if(net?.decoder==='software')w.push({level:'warn',key:'decoder',text:t('Decodificação por software (CPU).')});
  // The panel at 90 Hz or more with a ~60 FPS stream: measured on the Poco F7 as the largest local pacing problem
  // (docs/medicoes/poco-nfs-2026-11-09: decoding 9 -> 25 ms, frame time deviation 2.5 -> 7 ms at 120 Hz).
  const hz=Number(androidCall('getDisplayHz')),asked=Number(androidCall('getRefreshRate'));status.panelHz=hz>0?Math.round(hz):null;
  const busy=androidCall('getGpuBusy');status.gpuBusy=typeof busy==='number'&&busy>=0?Math.min(100,Math.round(busy)):null;
  if(status.panelHz>=90&&net?.fpsReceived>45)w.push({level:'warn',key:'panel-hz',text:asked>0&&asked<90
   ?t('O sistema manteve a tela a {0} Hz apesar do pedido de {1} Hz: mude a taxa nas configurações do Android.',status.panelHz,asked)
   :t('Tela a {0} Hz com jogo a 60 FPS: o ritmo fica irregular. Use 60 Hz em Taxa da tela.',status.panelHz)});
  if(net?.lossPct>1)w.push({level:net.lossPct>2?'error':'warn',key:'loss',text:t('Perda de pacotes de {0}%.',dec(net.lossPct))});
  // Explicit 2K/4K above the display (e.g. 1080p HDMI to a 4K TV) is scaled back down by the browser.
  if(settings.mode==='filtered'&&['1440','2160'].includes(settings.output)&&status.display&&Number(settings.output)>status.display*1.1)w.push({level:'info',key:'output',text:t('Tela em {0}p: saída maior só aumenta custo. Use Auto.',status.display)});
  if(status.gpuTrend&&settings.mode==='filtered'&&status.measurement==='cadence'&&status.mode==='filtered')w.push({level:'info',key:'gpu-trend',text:t('GPU perto do limite (estimativa): se o ritmo cair, reduza a Resolução de saída.')});
  if(status.neural==='no-float'&&status.mode!=='waiting')w.push({level:'warn',key:'neural-float',text:t('Reconstrução neural pedida, mas não está rodando: esta GPU não renderiza em ponto flutuante (EXT_color_buffer_float).')});
  // Audit C02: a cut stays visible even when a later reduction replaced status.adaptation.
  const cut=status.effective?.cuts;
  if(cut&&settings.mode==='filtered'&&status.mode!=='waiting'){
   if(cut.antialias)w.push({level:'warn',key:'aa-cut',text:t('Antialiasing pedido, mas desligado pela redução automática de GPU.')});
   if(cut.temporal)w.push({level:'warn',key:'temporal-cut',text:t('Estabilidade em movimento pedida, mas desligada pela redução automática de GPU.')});}
  if(status.neural==='cut'&&status.mode!=='waiting')w.push({level:'warn',key:'neural-cut',text:t('Reconstrução neural pedida, mas não está rodando: desligada pela redução automática de GPU.')});
  if(status.mode==='error'&&status.error)w.push({level:'error',key:'engine',text:status.error});
  // The site reports a capped decoding time to the server; status.net.decodeMs stays the real one.
  const ps=typeof BxPlayStream==='undefined'?null:BxPlayStream.info();status.stream=ps;
  if(ps?.capActive){const real=net?.decodeMs??ps.realDecodeMs;w.push({level:'info',key:'prevent-drops',text:Number.isFinite(real)?t('Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação (real: {1} ms).',ps.capMs,dec(real)):t('Impedir queda de resolução ativo: o site informa ao servidor {0} ms de decodificação.',ps.capMs)});}
  status.warnings=w;
 }
 function tick(){if(activePlayer?.bxTiming)summarize(activePlayer,performance.now());smoothingTick();pollTelemetry();}
 // Starts the 1 s timer (summaries, smoothing, telemetry) if not running, and runs one tick now.
 function startSmoothing(){if(smoothingTimer===null)smoothingTimer=window.setInterval(tick,1000);tick();}
 window.addEventListener('pagehide',()=>{window.clearInterval(smoothingTimer);smoothingTimer=null;releaseSmoothing();});
 window.addEventListener('pageshow',startSmoothing);
 startSmoothing();
 // Frame timing per player: capture time on the server (RTP), arrival (WebRTC receive time) and
 // display time, plus the optional pacer ("Fluidez") that shows processed frames on a steady clock.
 const trim=(list,now)=>{while(list.length>1&&now-list[0][0]>2000)list.shift();};
 // Appends [now, value] to a timing list and drops entries older than 2 s.
 const keep=(list,value,now)=>{list.push([now,value]);trim(list,now);};
 // While the page is hidden nothing is shown (no rAF/rVFC): an interval spanning that time measures the
 // app switch, not the stream, and stays out of the graph and the measurement.
 let hiddenAt=-Infinity;
 document.addEventListener?.('visibilitychange',()=>{if(document.hidden)hiddenAt=performance.now();});
 // Records a frame shown on screen: 2 s window for the panel's pacing line, longer ring for the HUD graph.
 // A frame shown while the page is hidden (a callback already queued when it hid) starts no interval: the
 // next one would span the hidden time.
 // segment: the measurement segment of the frame shown (audit C09), not the one of the last render.
 function shownAt(t,now,engine,segment=null){if(document.hidden){t.lastShown=null;return;}if(t.lastShown==null||t.lastShown<=hiddenAt)t.display.length=0;keep(t.display,now,now);if(t.lastShown!=null&&t.lastShown>hiddenAt){status.intervals.push(now-t.lastShown);status.intervalsTotal++;if(status.intervals.length>240)status.intervals.shift();engine?.diagnostics.interval('display',now-t.lastShown,segment);}t.lastShown=now;}
 // Frame interval statistics of the values of a [time, value] list.
 const statsOf=list=>BxRestoration.frameStats(list.map(e=>e[1]));
 // Creates player.bxTiming and the rVFC callback that records presented, server and arrival times.
 function startTiming(player){
  if(player.bxTiming)return;
  const t=player.bxTiming={server:[],arrival:[],display:[],presentedLog:[],clock:BxRestoration.createRtpClock(),pendingRtp:null,unknown:0,metaId:null,raf:null,pacer:null,shown:null,vfAt:null,vfExpected:null,vfPresentation:null,vfReceive:null};
  const video=player.$video;if(!video?.requestVideoFrameCallback)return;
  // Registered before the player's own draw callback, so a frame's metadata usually comes first;
  // attach() covers the opposite order.
  const onMeta=(now,meta)=>{
   if(player.isStopped)return;t.metaId=video.requestVideoFrameCallback(onMeta);
   // Direct capture records server/arrival times from its own frames (every decoded one).
   if(player.bxDirect?.frames>0)return;
   const at=performance.now(),presented=meta?.presentedFrames;
   // Measurement only: the frame's expected display time and its receive/presentation times, read by updateFrame
   // (the draw callback of the same frame) for the late and pipeline series. Field writes, no allocation.
   if(player.bxDiagnostics?.active){t.vfAt=at;t.vfExpected=meta?.expectedDisplayTime;t.vfPresentation=meta?.presentationTime;t.vfReceive=meta?.receiveTime;}
   // Frames the browser presented between two callbacks never reached the treatment (nor the canvas).
   const step=presented-t.presented;t.presented=presented;
   if(Number.isFinite(step)&&step>0){keep(t.presentedLog,step,at);player.bxRender?.diagnostics.skipped(step-1);}
   const rtp=meta&&Number.isFinite(meta.rtpTimestamp)?t.clock(meta.rtpTimestamp):null,arrival=Number.isFinite(meta?.receiveTime)?meta.receiveTime:at;
   origin(player,t,rtp,arrival,at,step);
   if(rtp!==null&&!(t.pacer&&t.pacer.attach(rtp)))t.pendingRtp=rtp;
  };
  t.metaId=video.requestVideoFrameCallback(onMeta);
 }
 // Server and arrival intervals for the measurement, from the frames reaching the treatment. server: null without a server
 // clock, undefined when only this frame lacks its time: the next known one splits the interval among the frames it covers,
 // so that Auto can still decide (one frame in six without it left too few intervals).
 function origin(player,t,server,arrival,at,step){
  const diag=player.bxRender?.diagnostics,follows=t.originAt!=null&&t.originAt>hiddenAt&&!document.hidden&&at-t.originAt<=2000,frames=1+t.unknown;
  keep(t.arrival,arrival,at);
  if(follows){
   if(server!==undefined){
    const delta=step===1&&t.lastServer!=null&&server!=null?server-t.lastServer:null,valid=Number.isFinite(delta)&&delta>0;
    if(valid)for(let i=0;i<frames;i++)t.server.push([at,delta/frames,1]);
    else t.server.push([at,null,Number.isFinite(step)&&step>0?step*frames:1]);
    trim(t.server,at);
    if(diag?.active&&valid&&frames===1)diag.interval('server',delta);
   }
   if(diag?.active)diag.interval('arrival',arrival-t.lastArrival);
  }
  if(follows&&server===undefined)t.unknown=frames;else{t.unknown=0;t.lastServer=server;}
  t.lastArrival=arrival;t.originAt=document.hidden?null:at;
 }
 // Switching between video and direct capture changes the clocks: start the origin windows over.
 function clearOrigin(player){const t=player.bxTiming;if(!t)return;t.server.length=0;t.arrival.length=0;t.presentedLog.length=0;t.originAt=t.lastServer=t.lastArrival=null;t.unknown=0;t.presented=undefined;}
 // Stops the pacer loop, counts its unshown frames as dropped and releases the paced slots.
 function stopPacer(player){
  const t=player.bxTiming;if(!t?.pacer)return;
  if(t.raf!==null)cancelAnimationFrame(t.raf);
  const dropped=t.pacer.queued+t.pacer.dropped-t.pacerDropped;
  if(dropped>0)player.bxRender?.diagnostics.dropped(dropped);
  t.raf=null;t.pacer=null;t.shown=null;player.bxRender?.releasePaced();
 }
 // Stops the pacer and the rVFC callback and removes player.bxTiming.
 function stopTiming(player){const t=player.bxTiming;if(!t)return;stopPacer(player);if(t.metaId!==null)player.$video?.cancelVideoFrameCallback?.(t.metaId);player.bxTiming=null;}
 // Pacer for this Fluidez mode (auto resolves to its current mode). A running one changes mode with its queue and loop.
 function ensurePacer(player,mode){
  const t=player.bxTiming;if(mode==='auto')mode=(t.auto??=BxRestoration.createAutoFluidity()).mode;
  if(t.pacer){if(t.pacer.mode!==mode){t.pacer.setMode(mode);player.bxDiagnostics?.event('fluidity',{mode});}return t.pacer;}
  const pacer=t.pacer=BxRestoration.createPacer(mode),add=pacer.add;t.pacerDropped=0;
  // A new pacer (start, renderer switch, new size) finds the canvas blank or with an old picture: its first frame
  // shows at once, in the task that cleared or swapped the canvas, instead of when due.
  pacer.add=f=>{pacer.add=add;if(player.bxRender.present(f.slot))t.shown=f.slot;return add(f);};
  player.bxDiagnostics?.event('fluidity',{mode});
  // rAF loop: presents the slot the pacer releases now and records the wait and treated intervals. The Máxima counts whole
  // refreshes, so it takes the time of the refresh (at), which a late callback does not move; the Equilibrada, the time of the call.
  const tick=at=>{
   if(!t.pacer||player.isStopped){t.raf=null;return;}
   t.raf=requestAnimationFrame(tick);
   const now=performance.now(),f=t.pacer.tick(t.pacer.mode==='max'?at:now),engine=player.bxRender;t.lastTick=now;
   const dropped=t.pacer.dropped;if(dropped>t.pacerDropped){engine?.diagnostics.dropped(dropped-t.pacerDropped);t.pacerDropped=dropped;}
   if(f&&engine&&renderable(player)&&engine.present(f.slot)){t.shown=f.slot;const end=performance.now(),segment=engine.lastPresented?.segment??null;shownAt(t,end,engine,segment);
    if(f.arrival>hiddenAt)engine.diagnostics.interval('wait',now-f.arrival,segment);
    // Receive time of the frame to the submission of its treated image (audit C10), in the frame's own segment.
    if(Number.isFinite(f.receive)&&f.receive>hiddenAt)engine.diagnostics.interval('treated',end-f.receive,segment);
    if(player.gl&&!player.gl.isContextLost())player.gl.useProgram(player.program);}
  };
  t.raf=requestAnimationFrame(tick);return t.pacer;
 }
 // Five persistent output textures: the one on screen, up to three queued, one being written.
 function freeSlot(t){const used=new Set([t.shown,...t.pacer.pending.map(f=>f.slot)]);for(let i=0;i<5;i++){const name='paced'+i;if(!used.has(name))return name;}return t.pacer.pending[0]?.slot||'paced0';}
 // Renderer (Spec 4). The WebGL2 engine always exists. The WebGPU one draws on its own canvas, placed under
 // the WebGL2 canvas, which then turns transparent (opacity 0) and keeps receiving input. Both are positioned
 // alike, by the classes the host
 // puts on the WebGL2 canvas (bxif-play-canvas), which syncCanvas copies. A WebGPU failure (creation, validation
 // error, device lost) or a frame only WebGL2 draws (neural restoration, temporal) shows WebGL2 again from the
 // next frame on, without a reload; after a failure WebGPU is retried only when the setting changes.
 // 'auto' compares the adapter {vendor, architecture} with BxRestoration.AUTO_WEBGPU: the probe is filled by the
 // WebGPU engine when one is created and, only while that list names a GPU, by one requestAdapter (no device).
 const adapterKey=a=>({vendor:a?.vendor??null,architecture:a?.architecture??null});
 let probing=false;
 // Probes the WebGPU adapter once for the auto renderer, only while AUTO_WEBGPU names a GPU.
 function probeAdapter(){if(probing||status.renderer.probe||!BxRestoration.AUTO_WEBGPU.length||!globalThis.BxWebGPU?.supported())return;probing=true;
  BxWebGPU.probe({powerPreference:'high-performance'}).then(info=>{status.renderer.probe=adapterKey(info);},()=>{status.renderer.probe=adapterKey(null);});}
 // Whether the renderer setting asks for WebGPU (auto: BxRestoration.autoRenderer of the probed adapter).
 function wantsWebGPU(){return settings.renderer==='webgpu'||settings.renderer==='auto'&&BxRestoration.autoRenderer(status.renderer.probe)==='webgpu';}
 // The player still draws or reads the WebGL2 canvas when WebGPU is off: only the GL context matters then.
 function renderable(player){return player.bxRender!==player.bxEngine||!!player.gl&&!player.gl.isContextLost();}
 // Switches the player to engine (canvas visibility, active engine) and restarts the cadence comparison.
 function setRenderer(player,engine){
  if(player.bxRender===engine)return;
  // The history of the engine taking over predates the frames the other one drew (audit 10.2.4).
  stopPacer(player);engine.resetHistory?.();player.bxRender=engine;if(activePlayer===player)activeEngine=engine;
  const gpu=engine!==player.bxEngine,g=player.bxGpu;player.bxDiagnostics?.event('renderer',{to:gpu?'webgpu':'webgl2'});
  // Never 'visible' inline: on play.xbox.com the host's CSS decides when the canvases show.
  if(g)g.canvas.style.visibility=gpu?'':'hidden';
  player.$canvas.style.opacity=gpu?'0':'';
  // A new renderer starts its own budget and cadence comparison.
  player.bxLastFrame=null;player.bxTimes=[];player.bxReferenceFps=null;player.bxCadenceMark=performance.now();
  status.renderer.active=gpu?'webgpu':'webgl2';
 }
 // The WebGPU canvas follows the WebGL2 one: inline style, classes (play.xbox.com positions by class) and size.
 function syncCanvas(player,g){const c=player.$canvas,css=c.style.cssText,classes=c.className;
  if(g.css!==css){g.css=css;g.canvas.style.cssText=css;g.canvas.style.opacity='';g.canvas.style.pointerEvents='none';g.canvas.style.visibility=player.bxRender===g.engine?'':'hidden';}
  if(g.classes!==classes){g.classes=classes;g.canvas.className=classes;}
  if(g.canvas.width!==c.width)g.canvas.width=c.width;if(g.canvas.height!==c.height)g.canvas.height=c.height;}
 // Destroys the player's WebGPU engine and canvas and returns drawing to WebGL2.
 function stopGpu(player){const g=player.bxGpu;if(!g)return;
  if(player.bxRender===g.engine&&g.engine)setRenderer(player,player.bxEngine);
  player.bxGpu=null;try{g.engine?.destroy();}catch{}g.canvas.remove();
  if(status.renderer.state!=='fallback'){status.renderer.state='webgl2';status.renderer.reason='';}}
 // Marks WebGPU failed for this player (retried after a renderer change) and falls back to WebGL2.
 function gpuFailed(player,reason){player.bxGpuFailed=true;console.warn('[Bx Restoration] WebGPU → WebGL2:',reason);player.bxDiagnostics?.event('renderer-failed',{reason});stopGpu(player);
  Object.assign(status.renderer,{state:'fallback',active:'webgl2',reason:t('WebGPU falhou, usando WebGL2: {0}',reason)});}
 // Creates the WebGPU canvas under the WebGL2 one and the engine asynchronously (state starting until ready).
 function startGpu(player){
  const g=player.bxGpu={state:'starting',canvas:document.createElement('canvas'),engine:null,css:null,classes:null};
  Object.assign(status.renderer,{state:'starting',reason:t('Preparando o WebGPU (compilação dos shaders)')});
  g.canvas.dataset.bxRenderer='webgpu';g.canvas.setAttribute('aria-hidden','true');player.$canvas.insertAdjacentElement('beforebegin',g.canvas);syncCanvas(player,g);
  BxWebGPU.create(g.canvas,{powerPreference:'high-performance',diagnostics:player.bxDiagnostics,settings:{...settings}}).then(engine=>{
   if(player.bxGpu!==g||player.isStopped){engine.destroy();return;}
   g.engine=engine;g.state='ready';engine.onfail=reason=>{if(player.bxGpu===g)gpuFailed(player,reason);};
   Object.assign(status.renderer,{state:'webgpu',reason:'',adapter:engine.adapter,timestamps:engine.timestamps,warmMs:Math.round(engine.warmMs),probe:adapterKey(engine.adapter)});
  },error=>{if(player.bxGpu===g)gpuFailed(player,String(error?.message||error));});
 }
 // Before each frame: the renderer the setting asks for, once ready, and WebGL2 otherwise.
 function chooseRenderer(player,renderSettings,w,h){
  status.renderer.setting=settings.renderer;
  if(player.bxRendererEpoch!==rendererEpoch){player.bxRendererEpoch=rendererEpoch;player.bxGpuFailed=false;if(status.renderer.state==='fallback')Object.assign(status.renderer,{state:'webgl2',reason:''});}
  if(settings.renderer==='auto')probeAdapter();
  if(!wantsWebGPU()){stopGpu(player);setRenderer(player,player.bxEngine);return;}
  if(!player.bxGpu&&!player.bxGpuFailed){if(globalThis.BxWebGPU?.supported())startGpu(player);else{player.bxGpuFailed=true;Object.assign(status.renderer,{state:'fallback',reason:t('WebGPU indisponível neste navegador: usando WebGL2')});}}
  const g=player.bxGpu,ready=g?.state==='ready'&&!g.engine.failed,ok=ready&&g.engine.supports(renderSettings,w,h,w,h);
  setRenderer(player,ok?g.engine:player.bxEngine);
  // Not drawable yet: neural restoration (WebGL2 only), or the temporal pipelines still compiling.
  if(ready)status.renderer.reason=ok?'':renderSettings.mode==='filtered'&&renderSettings.neural>0?t('Reconstrução neural só roda no WebGL2: usando WebGL2'):t('Preparando o WebGPU (compilação dos shaders)');
 }
 const proto=WebGL2Player.prototype,setup=proto.setupShaders,frame=proto.updateFrame,destroy=proto.destroy;
 // Restores the player's GL state and draws the frame with its own updateFrame (untreated copy).
 function fallback(player){const gl=player.gl;if(gl&&!gl.isContextLost()){gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,player.bxOriginalTexture);gl.useProgram(player.program);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,player.$canvas.width,player.$canvas.height);player.updateCanvas();frame.call(player);}}
 proto.setupShaders=async function(){
  await setup.call(this);if(this.isStopped||!this.gl)return;
  // Context attributes are fixed when the canvas gets its context (one canvas per player): the panel
  // compares this with the setting to say when a change waits for the next session.
  try{status.desynchronized=!!this.gl.getContextAttributes()?.desynchronized;}catch{status.desynchronized=null;}
  stopGpu(this);this.bxEngine?.destroy();this.bxRender=null;this.bxOriginalTexture=this.gl.getParameter(this.gl.TEXTURE_BINDING_2D);
  // One measurement per player, shared by the WebGL2 and WebGPU engines (and kept across a context restore).
  // The saved settings go to the constructor, so their spatial variant is compiled now, not inside the first frames (audit F8).
  try{this.bxDiagnostics??=BxRestoration.createDiagnostics();this.bxEngine=new BxRestoration.Engine(this.gl,BxShaders,{diagnostics:this.bxDiagnostics,settings:{...settings}});this.bxRender=this.bxEngine;activeEngine=this.bxEngine;activePlayer=this;status.mode='ready';status.error='';}
  catch(error){status.mode='error';status.error=String(error.message||error);console.warn('[Bx Restoration]',error);}
  finally{this.gl.bindVertexArray(null);this.gl.activeTexture(this.gl.TEXTURE0);this.gl.bindTexture(this.gl.TEXTURE_2D,this.bxOriginalTexture);this.gl.useProgram(this.program);}
  this.bxLastFrame=null;this.bxLastSettings='';this.bxTimes=[];startTiming(this);
  if(!this.bxListeners){
   // Drops temporal history and the cadence reference (seek, pause, emptied). A new srcObject empties the element while
   // direct capture still reads the old track, or already gave up on it: it starts over with the next frame.
   const reset=e=>{if(e?.type==='emptied'){stopDirect(this,'');this.bxDirectFailed=false;}this.bxEngine?.resetHistory();this.bxGpu?.engine?.resetHistory();this.bxLastFrame=null;this.bxReferenceFps=null;this.bxTimes=[];this.bxCadenceMark=performance.now();};
   // WebGL context lost: keeps it restorable and reports the error until it is restored.
   const lost=e=>{e.preventDefault();reset();status.mode='error';status.error=t('Contexto GPU perdido; aguardando restauração');};
   // WebGL context restored: rebuilds both engines through setupShaders.
   const restored=()=>{stopPacer(this);stopGpu(this);this.bxEngine?.destroy();this.bxEngine=this.bxRender=null;this.setupShaders().catch(e=>{status.error=String(e.message);});};
   this.bxListeners={reset,lost,restored};
   for(const name of ['seeking','pause','emptied'])this.$video.addEventListener(name,reset);
   this.$canvas.addEventListener('webglcontextlost',lost);this.$canvas.addEventListener('webglcontextrestored',restored);
  }
 };
 // Settings, output size and renderer for one frame; resizes the canvas and restarts cadence on new conditions.
 function frameSettings(player,w,h){
  const renderSettings={...settings};
  // Compression-adaptive strengths (QP level from the telemetry; neutral until it is known).
  if(settings.adaptive&&settings.mode==='filtered'&&status.adaptive){const k=status.adaptive.scales;
   renderSettings.cleanup=Math.min(1,settings.cleanup*k.cleanup);renderSettings.deband=Math.min(1,settings.deband*k.deband);renderSettings.detail=Math.min(1,settings.detail*k.detail);}
  const shown=shownHeight(player,w,h);renderSettings.output=BxRestoration.resolveOutput(settings.output,shown,h);
  chooseRenderer(player,renderSettings,w,h);
  const size=player.bxRender.outputSize(w,h,renderSettings),ow=size.width,oh=size.height;
  if(player.bxMode!==settings.mode){player.bxTimes=[];player.bxCadenceMark=performance.now();player.bxMode=settings.mode;}
  // Keep the reference cadence when the budget reduces output automatically.
  // Only user-selected output/source/FPS changes invalidate the comparison.
  // The frame source too: direct capture counts every decoded frame, the video path only those it presents.
  const conditions=`${w}:${h}:${settings.output}:${player.targetFps}:${player.bxDirect?'direct':'video'}`;
  if(player.bxConditions!==conditions){player.bxReferenceFps=null;player.bxTimes=[];player.bxCadenceMark=performance.now();player.bxConditions=conditions;}
  if(player.$canvas.width!==ow||player.$canvas.height!==oh){player.bxDiagnostics?.event('resize',{from:[player.$canvas.width,player.$canvas.height],to:[ow,oh]});player.$canvas.width=ow;player.$canvas.height=oh;player.bxRender.resetHistory();stopPacer(player);}
  if(player.bxGpu)syncCanvas(player,player.bxGpu);
  return {renderSettings,shown,ow,oh};
 }
 // Summaries share a 2 s window. Expire old samples even when the pacer stops submitting frames.
 function summarize(player,now){
  const timing=player.bxTiming;
  const last=timing.summaryAt??-Infinity;
  if(now-last<250)return;
  timing.summaryAt=now;
  const times=player.bxTimes,cutoff=Math.max(now-2000,hiddenAt);
  while(times.length&&times[0]<cutoff)times.shift();
  for(const list of [timing.display,timing.arrival,timing.presentedLog])while(list.length&&list[0][0]<cutoff)list.shift();
  const submitted=timing.display;
  // Frames per second from count timestamps since start; null with under 2 frames.
  const rate=(count,start)=>count>1&&now>start?(count-1)*1000/(now-start):null;
  status.fps=status.fpsTreated=rate(times.length,times[0]);
  status.fpsShown=rate(submitted.length,submitted[0]?.[0])??(status.fpsTreated!==null?0:null);
  status.pacing=statsOf(submitted);
  const direct=!!player.bxDirect;
  status.origin={server:BxRestoration.serverCadenceStats(timing.server,now),arrival:statsOf(timing.arrival),arrivalNetwork:direct?!!timing.arrivalNetwork:true,presented:direct?null:timing.presentedLog.reduce((a,e)=>a+e[1],0),missed:direct?null:timing.presentedLog.reduce((a,e)=>a+e[1]-1,0)};
  // Auto dwell counts observed stream time only: no server sample in the last 250 ms (idle, stall) or a page
  // hidden since the previous summary restarts it.
  const observed=now-timing.server.at(-1)?.[0]<=250&&hiddenAt<last?status.origin.server:null;
  if(settings.fluidity==='auto')(timing.auto??=BxRestoration.createAutoFluidity()).update(observed?.deviationMs,observed?.meanMs,now);
 }
 // Status after a rendered frame; newFrame feeds the FPS and the cadence-based GPU adaptation.
 function publish(player,{w,h,ow,oh,shown,newFrame,timing}){
  const direct=!!player.bxDirect;
  const engine=player.bxRender;
  status.mode=api.diagnostic?'diagnostic':settings.mode;status.frames=engine.frames;status.lastFrame=Date.now();status.resolution=`${w}×${h} → ${ow}×${oh}`;
  status.gpuP95=engine.budget.p95;status.measurement=engine.ext?'gpu':'cadence';status.adaptation=engine.budget.reason;
  status.effective=engine.effective??null;status.cuts=engine.budget.cuts;status.gpuLimit=engine.budget.limitMs;
  status.gpuEstimate=engine.ext?null:engine.gpuEstimate;
  // Whether the neural restoration asked for is drawn: the engine drawing decides (WebGPU draws with
  // neural > 0 only after its budget cut it); without float targets it never runs (audit N5, item 4).
  status.neural=settings.mode!=='filtered'||!(settings.neural>0)?'off':!engine.floatTargets?'no-float':!engine.budget.neuralAllowed?'cut':'running';
  status.display=shown;
  const now=performance.now(),live=BxRestoration.liveCadence(status.net?.fpsReceived,player.targetFps);if(newFrame)player.bxTimes.push(now);
  // The engine applies the band's GPU limit before its next frame.
  engine.rateBand=(player.bxRateBand??=BxRestoration.createRateBand()).update(live,now);
  summarize(player,now);
  status.fluidity=timing.pacer?{mode:timing.pacer.mode,auto:settings.fluidity==='auto',extraMs:timing.pacer.extraDelayMs,dropped:timing.pacer.dropped,clock:timing.pacer.clock}:null;
  if(direct)status.capture={active:true,frames:player.bxDirect.rendered,reason:''};
  if(newFrame&&now-(player.bxCadenceMark||0)>2000){
   if(settings.mode!=='filtered')player.bxReferenceFps=status.fps;
   else if(!engine.ext){
    // Frames shown against frames decoded now. The <video> element also skips frames that arrive together
    // with no GPU overload, more at 60 FPS: the margin depends on the path and the rate (cadenceMargin).
    // A page that was just hidden leaves a gap in the window. Without a live figure, the reference
    // measured in CAS/original (same path) stays.
    const budget=engine.budget,list=timing.display,span=list.length>1?list.at(-1)[0]-list[0][0]:0;
    if(live===null)budget.cadence(player.bxReferenceFps,status.fps);
    else if(span>0&&now-hiddenAt>4000)budget.cadence(live,(list.length-1)*1000/span,BxRestoration.cadenceMargin(direct,live));
    // Early warning from the fence trend: shown, never acted on.
    status.gpuTrend=budget.fenceTrend(engine.gpuEstimate?.p50,live??player.bxReferenceFps??status.fps);
   }
   player.bxCadenceMark=now;
  }
 }
 // True when the engine still has MAX_IN_FLIGHT frames on the GPU: the frame is counted and left untreated, so
 // the GPU queue (and the latency) cannot grow; the shown cadence falls and the budget adapts (audit 10.2.4 E1).
 function gpuBusy(player,engine){if(!engine?.busy?.())return false;status.busySkipped++;player.bxDiagnostics?.busy(1);return true;}
 // Treatment error: WebGPU falls back to WebGL2; a WebGL2 error stops the treatment, frames shown untreated.
 function fail(player,error){
  // A WebGPU failure only hands the frames back to WebGL2.
  if(player.bxRender&&player.bxRender!==player.bxEngine){gpuFailed(player,String(error?.message||error));return;}
  status.mode='error';status.error=String(error.message||error);stopDirect(player,t('Erro no tratamento'));stopPacer(player);stopGpu(player);player.bxEngine.destroy();player.bxEngine=player.bxRender=null;activeEngine=null;fallback(player);}
 // Direct capture (Fluidez only): the <video> element shows at most one frame per display refresh, so
 // frames arriving together are skipped before the treatment sees them. Reading the WebRTC track with
 // MediaStreamTrackProcessor delivers every decoded frame; each VideoFrame is processed into a paced
 // texture and closed at once, so the hardware decoder never waits for the pacer.
 function startDirect(player){
  const source=player.$video?.srcObject?.getVideoTracks?.()[0];
  if(!source||source.readyState!=='live'||!api.directSupported())return false;
  let track=null,reader;
  try{track=source.clone();reader=new MediaStreamTrackProcessor({track}).readable.getReader();}
  catch(error){track?.stop();status.capture={active:false,frames:0,reason:t('Indisponível: {0}',error.message||error)};return false;}
  const d=player.bxDirect={track,reader,rtp:null,rtpClock:BxRestoration.createRtpClock(),rtpMs:null,rtpOdd:0,lastMs:0,frames:0,rendered:0,started:performance.now(),lastAt:null,videoMark:null,nextAt:null};
  status.capture={active:true,frames:0,reason:''};player.bxDiagnostics?.event('capture',{active:true});
  (async()=>{let reason=t('Fluxo de vídeo encerrado'),ended=true;
   try{for(;;){const {value,done}=await reader.read();if(done)break;
     try{if(player.bxDirect!==d)break;d.frames++;d.lastAt=performance.now();d.videoMark=null;renderDirect(player,value);}finally{value.close();}}}
   catch(error){reason=String(error?.message||error);ended=false;}
   finally{if(player.bxDirect===d)stopDirect(player,reason,ended);}})();
  return true;
 }
 // ended: the track finished normally (the panel styles it apart without reading the translated reason).
 function stopDirect(player,reason,ended=false){
  const d=player.bxDirect;if(!d)return;player.bxDirect=null;
  try{d.reader.cancel().catch(()=>{});}catch{}d.track.stop();
  status.capture={active:false,frames:d.rendered,reason,ended};clearOrigin(player);player.bxDiagnostics?.event('capture',{active:false,reason});
  // The video path has another time base and clock: no temporal history across the switch (audit C13).
  player.bxEngine?.resetHistory();player.bxGpu?.engine?.resetHistory();
 }
 // Server time (ms) of a direct frame: its RTP time; undefined when only this frame lacks it; the frame timestamp (ms here)
 // when the frames do not have it (d.rtp false). d.rtp starts as the first frame is and changes both ways after 30 frames in a
 // row the other way, or most of them for longer. d.rtpMs is the same time for the pacer: a missing one is estimated from the
 // timestamp, and never goes a little back, which would restart its grid.
 function serverTime(d,ms,rtp){
  const known=Number.isFinite(rtp),time=known?d.rtpClock(rtp):undefined,step=ms-d.lastMs;d.lastMs=ms;d.rtp??=known;
  d.rtpOdd=known===d.rtp?Math.max(0,d.rtpOdd-2):d.rtpOdd+1;if(d.rtpOdd>=30){d.rtp=known;d.rtpOdd=0;}
  if(!known)d.rtpMs+=step;else if(!(time<d.rtpMs&&time>d.rtpMs-1000))d.rtpMs=time;
  return d.rtp?time:ms;
 }
 // Treats one direct-capture VideoFrame into a paced slot, after origin timing and the FPS limit. With the WebGL2 context
 // lost it goes on like updateFrame (render() draws nothing), so that WebGPU can still be chosen.
 function renderDirect(player,frame){
  const d=player.bxDirect,tm=player.bxTiming;
  if(!d||!player.bxEngine||player.isStopped)return;
  const w=frame.displayWidth,h=frame.displayHeight;if(!w||!h)return;
  // Every decoded frame: server time and arrival, before the FPS limit.
  // Arrival: the network receive time when the browser gives VideoFrame metadata, otherwise the delivery
  // to this script, which adds decoding and main-thread delays (status.origin.arrivalNetwork false).
  const at=performance.now(),ms=frame.timestamp/1000;let meta=null;try{meta=frame.metadata?.();}catch{}
  const network=Number.isFinite(meta?.receiveTime),arrival=network?meta.receiveTime:at;
  const before=d.rtp,server=serverTime(d,ms,meta?.rtpTimestamp);
  if(tm){if(d.rtp!==before)clearOrigin(player);tm.arrivalNetwork=network;origin(player,tm,server,arrival,at,1);}
  // Nothing is shown while the page is hidden (no rAF): close frames without processing them.
  if(document.hidden||tm?.pacer&&tm.lastTick!=null&&performance.now()-tm.lastTick>250)return;
  // The player's FPS limit (setTargetFps), on the frame timestamp; same rule as shouldDraw.
  const fps=player.targetFps;
  if(fps<=0)return;
  if(fps<60){const interval=1000/fps;
   if(d.nextAt==null||ms-d.nextAt>interval)d.nextAt=ms+interval;else if(ms<d.nextAt-2)return;else d.nextAt+=interval;}
  if(gpuBusy(player,player.bxRender))return;
  try{
   const {renderSettings,shown,ow,oh}=frameSettings(player,w,h),timing=player.bxTiming||(startTiming(player),player.bxTiming);
   // VideoFrame timestamps are monotonic (in Chromium, time since boot) but follow the delivery, not the capture
   // cadence (measured in a game on 2026-12-28). They are the temporal time base and the clock of the Equilibrada, as in
   // v11.0.1; the Máxima paces on the RTP time when the frames have it. Changing mode or clock restarts the pacer's grid only.
   // WebGPU imports the VideoFrame without a copy (importExternalTexture) and reports its own failures.
   const engine=player.bxRender,gl=engine===player.bxEngine,pacer=ensurePacer(player,settings.fluidity),slot=freeSlot(timing),check=gl&&d.rendered<3;
   if(check)player.gl.getError();
   if(!engine.render(frame,ow,oh,renderSettings,ms/1000,api.diagnostic,slot,true))return;
   // Some drivers may not take a decoder frame as a texture: check the first frames once and fall back.
   if(check&&player.gl.getError()!==player.gl.NO_ERROR){stopDirect(player,t('A GPU não aceitou o quadro direto: usando o vídeo'));player.bxDirectFailed=true;return;}
   const rtp=pacer.mode==='max'&&d.rtp;
   d.rendered++;pacer.add({slot,arrival:performance.now(),rtp:rtp?d.rtpMs:ms,clock:rtp?'direct-rtp':'frame',receive:network&&player.bxDiagnostics?.active?arrival:null});
   publish(player,{w,h,ow,oh,shown,newFrame:true,timing});
   // Main-thread cost of this frame (measurement only; the late series needs the rVFC metadata, video path only).
   if(player.bxDiagnostics?.active)player.bxDiagnostics.interval('cpu',performance.now()-at);
  }catch(error){fail(player,error);}
  finally{if(player.gl&&!player.gl.isContextLost())player.gl.useProgram(player.program);}
 }
 // Starts, keeps or stops direct capture for the current settings; true while it renders the frames.
 function directCapture(player){
  const want=settings.fluidity!=='off'&&settings.capture==='direct';
  if(player.bxCaptureEpoch!==captureEpoch){player.bxCaptureEpoch=captureEpoch;player.bxDirectFailed=false;}
  if(!want){if(player.bxDirect)stopDirect(player,'');return false;}
  if(!player.bxDirect&&!player.bxDirectFailed&&!startDirect(player)){player.bxDirectFailed=true;if(!status.capture.reason)status.capture={active:false,frames:0,reason:t('Captura direta indisponível neste navegador')};}
  const d=player.bxDirect;if(!d)return false;
  // The video path keeps rendering until the first direct frame; with none within 2 s, it stays.
  if(d.frames===0&&performance.now()-d.started>2000){stopDirect(player,t('Nenhum quadro da captura direta: usando o vídeo'));player.bxDirectFailed=true;return false;}
  // Watchdog (audit C13): after the first frames the reader may stop delivering while the track still reads live.
  // This runs from the video's own frame callback, so the <video> element is presenting frames: when it shows more
  // than 5 new ones over a second without any direct frame (page visible, not paused), the video path takes over.
  // Retried, as a failure to start, after a change of capture or Fluidez.
  if(d.frames>0&&!document.hidden&&!player.$video?.paused&&performance.now()-d.lastAt>1000){
   // Without the video's frame counter, 3 s without a direct frame.
   const count=player.$video?.getVideoPlaybackQuality?.().totalVideoFrames,known=Number.isFinite(count);
   if(known&&d.videoMark===null)d.videoMark=count;
   if(known?count-d.videoMark>5:performance.now()-d.lastAt>3000){stopDirect(player,t('A captura direta parou de entregar quadros: usando o vídeo'));player.bxDirectFailed=true;return false;}
  }
  return d.frames>0;
 }
 proto.updateFrame=function(){
  if(!this.bxEngine){fallback(this);return;}
  if(this.isStopped)return;
  // Measurement only: the main-thread time of this call (cpu series) is taken from here to after publish.
  const t0=this.bxDiagnostics?.active?performance.now():0;
  if(directCapture(this))return;
  const video=this.$video,w=video.videoWidth||video.width,h=video.videoHeight||video.height;
  if(!w||!h)return;
  const time=Number.isFinite(video.currentTime)?video.currentTime:performance.now()/1000;
  const count=video.getVideoPlaybackQuality?.().totalVideoFrames;
  // WebRTC counts totalVideoFrames on arrival, so a frame that arrived before the previous
  // callback can be presented later with the same count. The presented-frame counter from
  // requestVideoFrameCallback marks every new frame on screen.
  const presented=this.bxTiming?.presented,id=Number.isFinite(presented)?presented+'/':'';
  const token=count>0?`${id}${count}:${w}:${h}`:`${id}${time}:${w}:${h}`;
  const newFrame=this.bxLastFrame!==token;
  // Checked before frameSettings: a skipped frame must not resize (and so clear) the canvas it leaves untouched.
  if(newFrame&&gpuBusy(this,this.bxRender))return;
  const {renderSettings,shown,ow,oh}=frameSettings(this,w,h);
  const engine=this.bxRender,controls=JSON.stringify(renderSettings)+api.diagnostic+':'+engine.budget.revision+':'+engine.renderer;
  if(this.bxLastFrame===token&&this.bxLastSettings===controls){engine.poll();return;}
  try{
   const timing=this.bxTiming||(startTiming(this),this.bxTiming);
   if(settings.fluidity!=='off'){
    // Process now, show on the pacer's clock. A settings change on the same frame redraws it at once.
    // The last pass (sharpening or SGSR) runs at present(), straight to the canvas (Spec 3 item 8).
    const pacer=ensurePacer(this,settings.fluidity),slot=newFrame||!timing.shown?freeSlot(timing):timing.shown;
    if(!engine.render(video,ow,oh,renderSettings,time,api.diagnostic,slot,true))return;
    timing.lastSlot=slot;
    if(newFrame||!timing.shown){const rtp=timing.pendingRtp;timing.pendingRtp=null;
     const receive=t0&&timing.vfAt!=null&&performance.now()-timing.vfAt<50&&Number.isFinite(timing.vfReceive)?timing.vfReceive:null;
     pacer.add({slot,arrival:performance.now(),rtp,receive});}
    else if(engine.present(slot))this.gl.useProgram(this.program);
   }else{
    if(timing.pacer){stopPacer(this);this.bxDiagnostics?.event('fluidity',{mode:'off'});}
    if(!engine.render(video,ow,oh,renderSettings,time,api.diagnostic))return;
    if(newFrame){const end=performance.now();shownAt(timing,end,engine,engine.lastPresented?.segment??null);
     if(t0&&timing.vfAt!=null&&end-timing.vfAt<50&&Number.isFinite(timing.vfReceive))this.bxDiagnostics.interval('treated',end-timing.vfReceive,engine.lastPresented?.segment??null);}
   }
   this.bxLastFrame=token;this.bxLastSettings=controls;
   publish(this,{w,h,ow,oh,shown,newFrame,timing});
   if(t0){const d=this.bxDiagnostics,end=performance.now();d.interval('cpu',end-t0);
    // Lateness against the expected display time and receive-to-presentation latency of the frame whose rVFC
    // metadata arrived just before this draw (same task, under 50 ms); each metadata set is used once. The rVFC
    // runs in the rendering step of the vsync the frame was expected on, or one later, so the lateness is 0 or
    // about one vsync, more when the main thread is behind; its upper tail (p95/p99/max) is the one to read.
    if(newFrame&&timing.vfAt!=null&&end-timing.vfAt<50){if(Number.isFinite(timing.vfExpected))d.interval('late',end-timing.vfExpected);
     if(Number.isFinite(timing.vfPresentation)&&Number.isFinite(timing.vfReceive))d.interval('pipeline',timing.vfPresentation-timing.vfReceive);timing.vfAt=null;}}
  }catch(error){fail(this,error);}
  finally{if(this.gl&&!this.gl.isContextLost())this.gl.useProgram(this.program);}
 };
 proto.destroy=function(){
  stopDirect(this,'');stopTiming(this);this.bxResize?.disconnect();this.bxResize=null;
  if(activePlayer===this)activePlayer=null;if(activeEngine===this.bxEngine||activeEngine===this.bxRender)activeEngine=null;stopGpu(this);this.bxEngine?.destroy();this.bxEngine=this.bxRender=null;
  if(this.bxListeners){const {reset,lost,restored}=this.bxListeners;for(const name of ['seeking','pause','emptied'])this.$video.removeEventListener(name,reset);this.$canvas.removeEventListener('webglcontextlost',lost);this.$canvas.removeEventListener('webglcontextrestored',restored);this.bxListeners=null;}
  status.mode='waiting';status.lastFrame=0;status.neural='off';api.diagnostic=false;destroy.call(this);
 };
})();
