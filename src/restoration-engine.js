/* Shared GPU video processing engine. GLSL assets are embedded by tools/build.py. */
(() => {
  const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
  // target()/targetPair() use a local t: the message is built out here.
  const incompleteFbo=()=>new Error(t('Framebuffer incompleto'));
  // v9 defaults come from tools/eval (docs/historico/analysis-v9.md): same sharpness as the clean
  // render with the highest fidelity on xCloud-like H.264 streams.
  const defaults = Object.freeze({mode:'filtered',fluidity:'off',capture:'video',adaptive:true,hud:'off',hudPosition:'top-left',smoothing:0,neural:0,cleanup:0,deband:.6,chroma:.75,detail:0,temporal:0,upscale:true,output:'auto',antialias:0,gpuBudget:6,sharpness:2,scaler:'easu',processing:'cas',sharpening:'usm',spatialMode:'selective',lumaSharpen:true,noiseFloor:4,processingMode:'performance',contrast:1,saturation:1,shadows:0,desynchronized:false,renderer:'auto',streamResolution:'1080p',preventDrops:true});
  // Validates raw settings: defaults overridden by each known value that is allowed or in range.
  function normalize(value={}) {
    if(!value || typeof value!=='object')value={};
    const result={...defaults};
    if(['auto','native','1440','2160'].includes(value.output)||/^\d{3,4}$/.test(value.output)&&value.output>=360&&value.output<=2160)result.output=String(value.output);
    if([0,3,6,10].includes(value.gpuBudget))result.gpuBudget=value.gpuBudget;
    if(['original','cas','filtered'].includes(value.mode))result.mode=value.mode;
    if(['usm','cas','rcas'].includes(value.sharpening))result.sharpening=value.sharpening;
    // The removed 'native' option applied the saved processing (CAS by default): saved values keep that method.
    else if(value.sharpening==='native')result.sharpening=value.processing==='usm'?'usm':'cas';
    if(['easu','sgsr'].includes(value.scaler))result.scaler=value.scaler;
    if(['auto','webgl2','webgpu'].includes(value.renderer))result.renderer=value.renderer;
    // play.xbox.com only (src/play/prelude.js): the resolution asked of the server and the decode-time cap. Read
    // when a stream starts. Default 1080p with the cap: the new site asks 720p, and the server drops 1080p without it.
    if(['auto','1080p','1080p-hq','1440p'].includes(value.streamResolution))result.streamResolution=value.streamResolution;
    if(typeof value.preventDrops==='boolean')result.preventDrops=value.preventDrops;
    if([0,17,33,50].includes(value.smoothing))result.smoothing=value.smoothing;
    if(['off','balanced','max','auto'].includes(value.fluidity))result.fluidity=value.fluidity;
    if(['video','direct'].includes(value.capture))result.capture=value.capture;
    if(['off','compact','full'].includes(value.hud))result.hud=value.hud;
    if(['top-left','top-right','bottom-left','bottom-right'].includes(value.hudPosition))result.hudPosition=value.hudPosition;
    if(['selective','legacy'].includes(value.spatialMode))result.spatialMode=value.spatialMode;
    if(['cas','usm'].includes(value.processing))result.processing=value.processing;
    if(['performance','quality'].includes(value.processingMode))result.processingMode=value.processingMode;
    if(typeof value.upscale==='boolean')result.upscale=value.upscale;
    if(typeof value.lumaSharpen==='boolean')result.lumaSharpen=value.lumaSharpen;
    if(typeof value.adaptive==='boolean')result.adaptive=value.adaptive;
    // Low-latency canvas (Spec 3 item 11): only an explicit true; it applies when the next canvas is created.
    if(value.desynchronized===true)result.desynchronized=true;
    for(const [key,min,max] of [['neural',0,1],['antialias',0,1],['sharpness',0,10],['cleanup',0,1],['deband',0,1],['chroma',0,1],['detail',0,1],['temporal',0,1],['contrast',.8,1.2],['noiseFloor',0,8],['saturation',0,1.3],['shadows',0,1]])
      if(typeof value[key]==='number'&&Number.isFinite(value[key]))result[key]=Math.min(max,Math.max(min,value[key]));
    return result;
  }
  // Monotonic clock for the measurement's events and compile times (Date.now where performance is absent: node tests).
  const clock=typeof performance!=='undefined'?()=>performance.now():()=>Date.now();
  // Audit 10.2.4 E1: frames a renderer may have on the GPU before the next one is skipped instead of queued, and the
  // age after which a frame stops counting (a fence or queue wait that never settles must not freeze the picture).
  const MAX_IN_FLIGHT=2,FLIGHT_TIMEOUT_MS=250;
  // True when the previous temporal frame has the same size and is newer by under 0.25 s (history reusable).
  function historyValid(previous,time,w,h){return !!previous && previous.w===w && previous.h===h && time>previous.time && time-previous.time<.25;}
  // Auto renders at the height the video occupies on screen in physical pixels, so
  // FSR and sharpening happen at final size instead of the compositor's bilinear
  // stretch (e.g. 1080p stream on a 1220-1280 px phone panel). Never above 2160p or
  // the display (an HDMI 1080p signal stays native); steps of 8 px avoid churn.
  function resolveOutput(output,displayHeight,sourceHeight){
    if(output!=='auto')return output;
    const height=Math.min(2160,Math.floor(displayHeight/8)*8);
    return height>sourceHeight*1.04?String(height):'native';
  }
  // SGSR 1 (Spec 3 item 5) parameters from the Nitidez slider. Measured on compressed video
  // (docs/historico/spec2-estudo.md, Ganho visual): edge threshold 20/255 and strength 1.0 at the default
  // sharpness 2. The slope matches the edge energy of USM: SGSR 1.0/1.5 give 1.08/1.31 against USM
  // 2/3 at 1.04/1.26, so strength = 0.2 + 0.4 x sharpness (3 -> 1.4, 4.5 -> 2.0, the upstream value).
  // Sharpness 0 skips the edge step (threshold above any vote): plain bilinear scaling, no sharpening.
  function sgsrParams(sharpness){return sharpness>0?{sharp:.2+.4*sharpness,threshold:20/255}:{sharp:1,threshold:4};}
  // Output size for an output setting ('native' or a height): height from the setting, width keeps the aspect.
  function outputSize(w,h,output){const height=/^\d+$/.test(output)?Number(output):h;return {width:Math.round(w*height/h),height};}
  // ondegrade(reason, revision, step): set by the engines to date each reduction in the measurement (an event).
  // Audit C02: cuts[] keeps every reduction of this budget, in order ({step, reason, revision, at: ms of the clock,
  // source: 'timer' or 'cadence'}); reason is only the last one. A cut lasts until the budget is reset (a change of
  // the image settings, Restaurar, a new GPU limit, another rate band or api.restoreBudget()): there is no automatic recovery.
  function createBudget(){return {limitMs:3,values:[],p95:null,cadenceOver:0,fenceOver:0,over:0,temporalAllowed:true,neuralAllowed:true,debandScale:1,debandTaps:4,antialiasAllowed:true,cleanupAllowed:true,enhanceAllowed:true,outputCap:Infinity,settings:defaults,sourceHeight:1080,revision:0,reason:'',cuts:[],ondegrade:null,
  // Stores the normalized settings and the source video height the budget decisions refer to.
  configure(settings,height){this.settings=normalize(settings);this.sourceHeight=height;},
  // Output setting after the budget's output cap: 'native' when the capped height does not exceed the source.
  outputFor(settings){
    if(settings.mode!=='filtered'||settings.gpuBudget===0||settings.output==='native'||this.outputCap===Infinity)return settings.output;
    const height=Math.min(Number(settings.output),this.outputCap);
    return height<=this.sourceHeight?'native':String(height);
  },degrade(source='timer'){
    const s=this.settings;let step;
    if(this.limitMs===0)return;
    if(s.temporal>0&&this.temporalAllowed){this.temporalAllowed=false;step='temporal';
      // Audit C03: with temporal off the AA moves into the spatial pass (fused), which is not the same operator.
      this.reason=s.antialias>0&&this.antialiasAllowed?t('Temporal desligado para preservar fluidez (antialiasing passa ao passe espacial)'):t('Temporal desligado para preservar fluidez');}
    else if(s.output!=='native'&&Math.min(Number(s.output),this.outputCap)>this.sourceHeight){
      this.outputCap=Math.min(Number(s.output),this.outputCap)>1440&&this.sourceHeight<1440?1440:this.sourceHeight;step='output';
      this.reason=t('Saída reduzida para {0} para preservar fluidez',this.outputCap===this.sourceHeight?t('nativa'):this.outputCap+'p');
    }
    else if(s.antialias>0&&this.antialiasAllowed){this.antialiasAllowed=false;step='antialias';this.reason=t('Antialiasing desligado para preservar fluidez');}
    else if(s.neural>0&&this.neuralAllowed){this.neuralAllowed=false;step='neural';this.reason=t('Reconstrução neural desligada para preservar fluidez');}
    else if(s.deband>0&&this.debandScale>0){this.debandScale=Math.max(0,this.debandScale-.5);this.debandTaps=this.debandScale>0?2:0;step='deband';this.reason=t('Degradês reduzidos para preservar fluidez');}
    else if(s.cleanup>0&&this.cleanupAllowed){this.cleanupAllowed=false;step='cleanup';this.reason=t('Limpeza desligada para preservar fluidez');}
    else if((s.detail>0||s.chroma>0)&&this.enhanceAllowed){this.enhanceAllowed=false;step='enhance';this.reason=t('Detalhe e cor desligados para preservar fluidez');}
    else return;
    // Do not let timings from a more expensive pipeline trigger the next reduction.
    this.values=[];this.over=0;this.cadenceOver=0;this.revision++;
    this.cuts.push({step,reason:this.reason,revision:this.revision,at:clock(),source});
    this.ondegrade?.(this.reason,this.revision,step);
  },
  // What the budget has turned off or reduced for these settings, by filter (audit C02): what the panel, the
  // HUD warnings and the export show next to the values asked for.
  cutState(settings=this.settings){const s=settings;return {temporal:s.temporal>0&&!this.temporalAllowed,antialias:s.antialias>0&&!this.antialiasAllowed,
    neural:s.neural>0&&!this.neuralAllowed,deband:s.deband>0&&this.debandScale<1,cleanup:s.cleanup>0&&!this.cleanupAllowed,enhance:(s.detail>0||s.chroma>0)&&!this.enhanceAllowed,
    output:this.outputCap===Infinity?null:this.outputCap};},
  // Counts windows with frames shown below ratio x reference; three in a row trigger degrade('cadence').
  cadence(reference,current,ratio=.95){
    if(this.limitMs===0)return;
    if(!Number.isFinite(reference)||reference<=0||!Number.isFinite(current))return;
    this.cadenceOver=current<reference*ratio?this.cadenceOver+1:0;
    if(this.cadenceOver>=3){this.degrade('cadence');this.cadenceOver=0;}
  },fenceTrend(p50,reference){
    // Early warning only (docs/historico/spec2-estudo.md 10.4, an inference): the fence p50 above 1.5 frame
    // intervals for 3 windows in a row. It never reduces the treatment: the fence includes queued work,
    // so it is an upper bound, and the GPU occupancy, not milliseconds, is what the study validated.
    if(!Number.isFinite(p50)||!Number.isFinite(reference)||reference<=0){this.fenceOver=0;return false;}
    this.fenceOver=p50>1.5*1000/reference?this.fenceOver+1:0;
    return this.fenceOver>=3;
  },sample(ms,mode='filtered'){
    if(mode!=='filtered')return;
    if(!Number.isFinite(ms)||ms<0)return;
    this.values.push(ms);if(this.values.length>60)this.values.shift();
    const sorted=[...this.values].sort((a,b)=>a-b);this.p95=sorted[Math.ceil(sorted.length*.95)-1];
    if(this.values.length<60)return;
    this.over=this.limitMs>0&&this.p95>this.limitMs?this.over+1:0;
    if(this.over>=30){this.degrade();this.over=0;}
  }};}
  // Reference for the cadence adaptation without GPU timers: the frames the decoder delivers right now,
  // under the player's FPS limit. It follows the game (about 60 FPS in menus, 30 in a match) and falls
  // with the network, so a stream problem never reads as GPU overload. Under 10 FPS it is a stall: no reference.
  function liveCadence(received,limit){if(!Number.isFinite(received)||received<10)return null;return limit>0?Math.min(received,limit):received;}
  // Rate band of the stream, 30 or 60 FPS (null until known): up to 36 FPS is 30, from 42 on is 60, in between it stays. The
  // first valid reading counts at once and a change takes 3 s in a row, so a short dip does not start the cuts over.
  function createRateBand(){let band=null,since=null;return {update(fps,now){
    const next=!(fps>0)?band:fps<=36?30:fps>=42?60:band;
    if(next===band)since=null;else if(band===null||now-(since??=now)>=3000){band=next;since=null;}
    return band;}};}
  // GPU limit in use (ms): the setting is meant for 60 FPS, and a 30 FPS frame has twice the time. 0 stays off.
  function gpuLimit(setting,band){return band===30?setting*2:setting;}
  // Fraction of the live rate the frames shown must stay above, per path and target rate (Spec 3 item 6).
  // Direct capture shows every decoded frame: 5%. The <video> element skips frames that arrive together
  // without any GPU overload: 0.1% at 30 FPS on the Poco F7 (10% kept), but 5-17% of 60 FPS shown at
  // 60, with the GPU at 3.7% (bare video, 49.7 FPS) as well as at 88% (docs/medicoes/spec2 poco-base,
  // poco-fps, poco-candidatos, poco-longa60; a file clip, not WebRTC). There 20%: above the worst loss
  // without overload, while a sustained 30% fall still reduces.
  // 45 FPS splits the two targets (the live rate is about 30 or 60, lower only on a weak network).
  function cadenceMargin(direct,reference){return direct?.95:reference>45?.8:.9;}
  // Measurement recorder: per-configuration segments (GPU times, intervals, frame tickets), events, timeline, report().
  function createDiagnostics(){
    // One segment per distinct configuration: returning to an earlier one (e.g. the adaptive QP level)
    // continues its segment, with time counted only while it is current. Besides the GPU time, each
    // segment keeps the intervals between frames shown (display), reaching the treatment (arrival) and
    // captured by the server (server), the Fluidez wait per frame, its drops and the frames the <video>
    // element skipped; the report adds a per-second stream timeline, so pacing can be read from the
    // file, not only the average FPS.
    // Audit 3.5: each segment also counts the pass sequences it ran (passes), names its last pass (final) and
    // keeps the main-thread cost (cpu), how late the processing ended against the frame's expected display time
    // (late) and the receive-to-presentation latency (pipeline); events[] dates compilations, allocations and switches.
    // Audit C09: each rendered frame gets a ticket (id, its segment) that travels with its pacer slot. present() and a
    // discarded slot close it, so the frames shown, the last passes actually run and the display/wait intervals are
    // counted in the segment of the frame on screen, not in the one being rendered. frames[] keeps one compact row per
    // frame ([id, segment index, rendered at, presented at or null, state 'p' presented / 'd' discarded / 'r' pending],
    // times in ms since the start) up to FRAME_LIMIT.
    // Audit C10: 'treated' is the receive time of a frame to the submission of its treated image to the canvas (the
    // present() call, or the end of the draw without Fluidez): what the treatment adds, measured per frame, not a sum.
    // It is not the time to the screen (compositor and scanout) nor the input lag (controller to photon).
    let recording=false,segments=[],byKey=new Map(),current=null,gpuCount=0,raw={frame:0,cost:0},disjoints=0,started=null,startedAt=0,ended=null,stopReason=null,metadata={},timeline=[],timelineCut=false,events=[],eventsCut=false,frameRows=[],frameCut=false,frameId=0;
    const GPU_LIMIT=120000,RAW_LIMIT=300000,TIMELINE_LIMIT=3600,EVENT_LIMIT=500,FRAME_LIMIT=20000,INTERVALS=['display','arrival','server','wait','cpu','late','pipeline','treated'],HITCHES=['display','arrival','server'],COST=['cpu','late','pipeline','treated'];
    // Milliseconds since the measurement start on the monotonic clock, rounded to 0.1 ms.
    const since=t=>Math.round((t-startedAt)*10)/10;
    // Value at quantile p of an ascending-sorted array (null when empty); round: 2 decimals.
    const percentile=(a,p)=>a.length?a[Math.ceil(a.length*p)-1]:null,round=v=>Math.round(v*100)/100;
    // Interval series: count, mean, deviation and maximum are exact and percentiles come from 0.1 ms bins,
    // so the summary covers the whole segment however long; only the raw samples stop at RAW_LIMIT per pool
    // (samplesTruncated). Two pools: the frame intervals (display/arrival/server/wait, as in schema 2) and the
    // per-frame costs (cpu/late/pipeline), so the new series do not shorten the raw record of the old ones.
    const series=pool=>({pool,n:0,sum:0,sq:0,max:null,bins:new Map(),samples:[],cut:false});
    // Adds a sample to an interval series: exact count/sum/squares/max, a 0.1 ms bin and the raw sample up to RAW_LIMIT.
    function push(x,v){x.n++;x.sum+=v;x.sq+=v*v;if(x.max===null||v>x.max)x.max=v;const b=Math.round(v*10);x.bins.set(b,(x.bins.get(b)||0)+1);
      if(raw[x.pool]<RAW_LIMIT){x.samples.push(round(v));raw[x.pool]++;}else x.cut=true;}
    // Hitches (display/arrival/server): intervals over 1.5x the median, i.e. a frame shown late. Not for waits.
    function summary(x,hitches=true){
      if(!x.n)return {count:0,meanMs:null,p50:null,p95:null,p99:null,maxMs:null,deviationMs:null,hitches:hitches?0:null,samplesMs:[],samplesTruncated:false};
      const bins=[...x.bins].sort((a,b)=>a[0]-b[0]),mean=x.sum/x.n;
      const at=p=>{const rank=Math.ceil(x.n*p);let acc=0;for(const [b,c] of bins){acc+=c;if(acc>=rank)return b/10;}return bins[bins.length-1][0]/10;};
      const median=at(.5);
      return {count:x.n,meanMs:mean,p50:median,p95:at(.95),p99:at(.99),maxMs:x.max,deviationMs:Math.sqrt(Math.max(0,x.sq/x.n-mean*mean)),
        hitches:hitches?bins.reduce((a,[b,c])=>b/10>median*1.5?a+c:a,0):null,samplesMs:x.samples,samplesTruncated:x.cut};}
    return {
      // Whether a measurement is recording; startedAt: its Date.now() start.
      get active(){return recording;},get startedAt(){return started;},
      // Starts a new measurement: clears every segment, series, event and frame row and keeps meta as metadata.
      start(meta={}){recording=true;segments=[];byKey=new Map();current=null;gpuCount=0;raw={frame:0,cost:0};disjoints=0;started=Date.now();startedAt=clock();ended=null;stopReason=null;metadata=meta;timeline=[];timelineCut=false;events=[];eventsCut=false;frameRows=[];frameCut=false;frameId=0;},
      // Ends the recording, keeping the data; reason is reported as stopReason.
      stop(reason=null){if(!recording)return;recording=false;ended=Date.now();stopReason=reason;},
      // Segment for this frame's config (JSON key), created or resumed; null when not recording or past 256 configs.
      frame(config,time){if(!recording)return null;const key=JSON.stringify(config);
        if(current?.key!==key){if(current)current.activeMs+=current.last-current.since;
          let segment=byKey.get(key);
          if(!segment){if(segments.length>=256){this.stop('limite de 256 configurações');return null;}
            segment={key,config,frames:0,visits:0,activeMs:0,since:time,last:time,dropped:0,skipped:0,busy:0,gpu:[],gpuMethod:null,passes:new Map(),final:null,finalScheduled:0,finalExecuted:0,presented:0,discarded:0,repeated:0};for(const k of INTERVALS)segment[k]=series(COST.includes(k)?'cost':'frame');segments.push(segment);byKey.set(key,segment);}
          segment.visits++;segment.since=segment.last=time;current=segment;}
        current.frames++;current.last=time;return current;
      },
      // The passes a frame ran, in order ('upload,spatial@mediump.0.1.4.1.0.0.1.1,casFiltered#1'): one counter
      // per distinct sequence inside the segment (the generic 'spatial' while a variant compiles counts apart),
      // plus the last pass and its filterId. Never splits a segment.
      passes(segment,sequence,final=null){if(!segment||!segments.includes(segment))return;segment.passes.set(sequence,(segment.passes.get(sequence)||0)+1);
        if(final)segment.final={name:final.name,filterId:final.filterId??null};},
      // Dated events (t in seconds since the start): variant compilation, target allocation, degrade, renderer,
      // Fluidez/capture and canvas size changes. At most EVENT_LIMIT; eventsTruncated marks the cut.
      event(type,data){if(!recording)return;if(events.length>=EVENT_LIMIT){eventsCut=true;return;}const row={t:Math.round((clock()-startedAt)*10)/10000,type};
        for(const k in data){const v=data[k];row[k]=typeof v==='number'?(Number.isFinite(v)?round(v):null):v??null;}events.push(row);},
      // method: how the engine timed the frame ('timer', 'timestamp' or 'fence'); kept per segment, so
      // the report says what each gpu series is (audit R9: a fence is an upper bound, not GPU time).
      sample(segment,ms,method=null,fenceScope=null){if(!segment||!segments.includes(segment)||!Number.isFinite(ms)||ms<0)return;
        if(gpuCount>=GPU_LIMIT)return;segment.gpu.push(ms);gpuCount++;if(method)segment.gpuMethod=method;
        if(fenceScope)segment.fenceScope=segment.fenceScope&&segment.fenceScope!==fenceScope?'mixed':fenceScope;
      },
      // A rendered frame (audit C09). deferred: its last pass waits for present(); presented: it went straight to the
      // canvas. Returns the ticket that present()/discard close, or null outside a measurement.
      rendered(segment,deferred,presented,time=clock()){if(!recording||!segment||!segments.includes(segment))return null;
        const ticket={id:++frameId,segment,deferred,presented:false,row:null};
        if(frameRows.length<FRAME_LIMIT){ticket.row=[ticket.id,segments.indexOf(segment),since(time),null,'r'];frameRows.push(ticket.row);}else frameCut=true;
        if(deferred)segment.finalScheduled++;else segment.finalExecuted++;
        if(presented)this.presented(ticket,time,false);return ticket;},
      // The frame of this ticket reached the canvas; finalRan: its deferred last pass ran now. A second present of
      // the same frame (a redraw) only counts as repeated.
      presented(ticket,time=clock(),finalRan=true){if(!recording||!ticket||!segments.includes(ticket.segment))return;const s=ticket.segment;
        if(ticket.presented){s.repeated++;return;}ticket.presented=true;s.presented++;if(finalRan&&ticket.deferred)s.finalExecuted++;
        if(ticket.row){ticket.row[3]=since(time);ticket.row[4]='p';}},
      // A slot left the pacer without being shown: its last pass never ran.
      discarded(ticket){if(!recording||!ticket||ticket.presented||ticket.discarded||!segments.includes(ticket.segment))return;ticket.discarded=true;ticket.segment.discarded++;if(ticket.row)ticket.row[4]='d';},
      // Interval (ms) of the configuration being rendered, or of the given segment (the frame presented, audit C09):
      // 'display', 'arrival', 'server' or 'wait'. 'cpu' (main-thread time of the frame), 'late' (end of the CPU
      // processing minus the <video> frame's expected display time: 0 = same vsync, one interval = one vsync late;
      // negative only if it ended before; with Fluidez the last pass still runs later), 'pipeline' (the <video>
      // element's presentation minus receive time: delivery of the untreated video to the compositor) and 'treated'
      // (receive to the submission of the treated frame) are only fed while a measurement is active.
      interval(kind,ms,segment=null){const target=segment&&segments.includes(segment)?segment:current;
        if(!recording||!target||!INTERVALS.includes(kind)||!Number.isFinite(ms)||ms<0&&kind!=='late')return;push(target[kind],ms);},
      // Adds n frames dropped by the pacer to the current segment.
      dropped(n){if(recording&&current&&n>0)current.dropped+=n;},
      // Adds n frames left untreated because the GPU still had MAX_IN_FLIGHT frames (audit 10.2.4 E1).
      busy(n){if(recording&&current&&n>0)current.busy+=n;},
      // Adds n frames skipped by the <video> element to the current segment.
      skipped(n){if(recording&&current&&n>0)current.skipped+=n;},
      // One row per second of stream telemetry, t in seconds since the start; at most an hour.
      timeline(entry){if(!recording)return;if(timeline.length>=TIMELINE_LIMIT){timelineCut=true;return;}const row={t:round((Date.now()-started)/1000)};
        for(const [k,v] of Object.entries(entry))row[k]=typeof v==='number'?(Number.isFinite(v)?(k==='bitsPerPixel'?Math.round(v*1e4)/1e4:round(v)):null):v??null;timeline.push(row);},
      // Merges meta into the report metadata while recording.
      annotate(meta){if(recording)Object.assign(metadata,meta);},
      // Counts a GPU disjoint event (the pending timer queries were discarded).
      disjoint(){if(recording)disjoints++;},
      // Measurement report (schema 4): limits, frame rows, per-segment summaries, timeline and events.
      report(){return {schema:4,version:'11.0.2',build:globalThis.BxBuild??null,started,ended,stopReason,recording,metadata,disjoints,
        sampleLimit:{gpu:GPU_LIMIT,intervals:RAW_LIMIT,timeline:TIMELINE_LIMIT,events:EVENT_LIMIT,frames:FRAME_LIMIT},truncated:gpuCount>=GPU_LIMIT||raw.frame>=RAW_LIMIT||raw.cost>=RAW_LIMIT||timelineCut||eventsCut||frameCut||segments.length>=256,eventsTruncated:eventsCut,
        // Schema 4 (audit C09): frames = [id, segment, renderedMs, presentedMs, state]; passes[] lists the sequences
        // as scheduled (a deferred last pass is marked @present); presentation says how many of them ran.
        frames:{columns:['id','segment','renderedMs','presentedMs','state'],rows:frameRows,truncated:frameCut},
        segments:segments.map(segment=>{const {config,frames,visits,gpu,dropped,skipped}=segment,durationMs=segment.activeMs+(segment===current?segment.last-segment.since:0);
          const sorted=[...gpu].sort((a,b)=>a-b),row={config,frames,durationMs,drawFps:durationMs>0?(frames-visits)*1000/durationMs:null,pacerDropped:dropped,videoSkipped:skipped,gpuBusySkipped:segment.busy,
            passes:[...segment.passes].sort((a,b)=>b[1]-a[1]).map(([sequence,count])=>({sequence,frames:count})),final:segment.final,
            presentation:{finalScheduled:segment.finalScheduled,finalExecuted:segment.finalExecuted,presented:segment.presented,discarded:segment.discarded,repeated:segment.repeated},
            gpu:{method:segment.gpuMethod,fenceScope:segment.fenceScope??null,count:gpu.length,p50:percentile(sorted,.5),p95:percentile(sorted,.95),p99:percentile(sorted,.99),samplesMs:[...gpu]}};
          for(const k of INTERVALS)row[k]=summary(segment[k],HITCHES.includes(k));return row;}),
        timeline,events};}
    };
  }
  // getStats with the real values: on play.xbox.com the site's getStats may have its decoding time capped
  // (BxPlayStream, src/play/prelude.js); our telemetry and measurements always read the native one.
  function readStats(target){return typeof BxPlayStream!=='undefined'&&BxPlayStream?.realStats?BxPlayStream.realStats(target):target.getStats();}
  // Snapshot of the <video> size and playback quality plus the peer's inbound-rtp video rows with codec.
  async function captureVideoStats(video,peer){
    const quality=video?.getVideoPlaybackQuality?.();
    const result={time:Date.now(),video:video?{width:video.videoWidth,height:video.videoHeight,currentTime:video.currentTime,totalVideoFrames:quality?.totalVideoFrames??null,droppedVideoFrames:quality?.droppedVideoFrames??null}:null,rtc:[]};
    if(peer?.getStats)try{const stats=await readStats(peer);stats.forEach(item=>{
      if(item.type!=='inbound-rtp'||item.kind!=='video')return;
      const row={};for(const key of ['id','timestamp','ssrc','decoderImplementation','powerEfficientDecoder','framesDecoded','framesPerSecond','framesDropped','framesReceived','totalDecodeTime','jitterBufferDelay','jitterBufferEmittedCount','freezeCount','totalFreezesDuration','bytesReceived','packetsReceived','packetsLost','jitter'])row[key]=item[key]??null;
      const codec=stats.get(item.codecId);row.codec=codec?{mimeType:codec.mimeType,sdpFmtpLine:codec.sdpFmtpLine,h264Profile:h264Profile(codec.sdpFmtpLine)}:null;result.rtc.push(row);
    });}catch{result.rtcUnavailable=true;}return result;
  }
  // Decoder summary from two inbound-rtp video snapshots: DT = Δ totalDecodeTime / Δ framesDecoded
  // (decode time per frame) plus hardware/software when the browser exposes it. Chrome may hide
  // decoderImplementation/powerEfficientDecoder for privacy; then the kind is 'unknown'.
  // H.264 profile from profile-level-id (first byte, profile_idc): 42 Baseline, 4d Main, 64 High.
  function h264Profile(fmtp){
    const id=/profile-level-id=([0-9a-f]{2})/i.exec(fmtp||'')?.[1]?.toLowerCase();
    return {'42':'Baseline','4d':'Main','58':'Extended','64':'High'}[id]||null;
  }
  // Video pipeline summary from two inbound-rtp snapshots: DT = Δ totalDecodeTime / Δ framesDecoded
  // (decode time per frame), jitter buffer delay per emitted frame, received FPS, plus
  // hardware/software when the browser exposes it (Chrome may hide it; then 'unknown').
  function decoderSummary(previous,current){
    if(!current)return null;
    const frames=previous?current.framesDecoded-previous.framesDecoded:0;
    const dt=frames>0?(current.totalDecodeTime-previous.totalDecodeTime)/frames*1000:null;
    const emitted=previous?current.jitterBufferEmittedCount-previous.jitterBufferEmittedCount:0;
    const jitter=emitted>0?(current.jitterBufferDelay-previous.jitterBufferDelay)/emitted*1000:null;
    const kind=current.powerEfficientDecoder===true?'hardware':current.powerEfficientDecoder===false?'software':'unknown';
    return {kind,implementation:current.decoderImplementation||null,dtMs:Number.isFinite(dt)?dt:null,jitterMs:Number.isFinite(jitter)?jitter:null,
      fps:Number.isFinite(current.framesPerSecond)?current.framesPerSecond:null,codec:current.codec||null};
  }
  // Frame pacing from the arrival times (ms) of new frames: mean interval, deviation, p95 and
  // "hitches" (intervals over 1.5x the median, i.e. a frame shown late). 30 FPS ideal: 33.3 ms, 0 hitches.
  function frameStats(times){
    const d=[];for(let i=1;i<times.length;i++)d.push(times[i]-times[i-1]);
    return intervalStats(d);
  }
  // Gaps store the number of unobserved source intervals. Require at least 75% coverage of
  // the current two-second window so Auto does not act on a small, unrepresentative subset.
  function serverCadenceStats(samples,now){
    const intervals=[];let expected=0;
    for(const [at,delta,count] of samples){
      if(now-at>2000)continue;
      expected+=count;
      if(delta!==null)intervals.push(delta);
    }
    return intervals.length>=.75*expected?intervalStats(intervals):null;
  }
  // Mean, deviation, p95 and hitches (> 1.5x median) of frame intervals in ms; null under 3 samples.
  function intervalStats(d){
    if(d.length<3)return null;
    const sorted=[...d].sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)],mean=d.reduce((a,b)=>a+b,0)/d.length;
    const deviation=Math.sqrt(d.reduce((a,b)=>a+(b-mean)**2,0)/d.length);
    return {meanMs:mean,deviationMs:deviation,p95Ms:sorted[Math.ceil(sorted.length*.95)-1],hitches:d.filter(v=>v>median*1.5).length,frames:d.length};
  }
  // Requested WebRTC buffering target (ms), not a guarantee of actual delay.
  // The browser may clamp or gradually apply it; null restores its own policy.
  function applySmoothing(peer,ms){
    const result={requestedMs:ms,receivers:0,supported:0,applied:0,failed:0,state:'waiting'};
    if(!peer?.getReceivers)return result;
    for(const r of peer.getReceivers()){
      if(r.track?.kind!=='video')continue;
      result.receivers++;
      const key='jitterBufferTarget' in r?'jitterBufferTarget':'playoutDelayHint' in r?'playoutDelayHint':null;
      if(!key)continue;
      result.supported++;
      try{
        const value=ms>0?(key==='playoutDelayHint'?ms/1000:ms):null;
        if(r[key]!==value)r[key]=value;
        if(r[key]===value)result.applied++;else result.failed++;
      }catch{result.failed++;}
    }
    result.state=!result.receivers?'waiting':!result.supported?'unsupported':result.applied===result.receivers?'requested':result.applied?'partial':'error';
    return result;
  }
  // RTP video timestamps are 90 kHz, 32-bit: unwrap to a monotonic millisecond clock.
  function createRtpClock(){let last=null,ms=0;return v=>{if(!Number.isFinite(v))return null;if(last===null){last=v;return ms;}
    let d=(v-last)>>>0;if(d>0x80000000)d-=0x100000000;last=v;ms+=d/90;return ms;};}
  // Frame pacer ("Fluidez"): frames are processed on arrival and shown on a steady clock instead of
  // the moment they arrive, delayed like a jitter buffer by the recent network transit.
  // balanced: the clock is the server capture time (RTP), keeping the game's own cadence; max: an
  // ideal 30/60 FPS grid that follows the capture clock's drift but not its jitter, also evening out
  // an irregular game/server cadence, plus a fixed slack and frames held for whole display refreshes
  // (docs/superpowers/specs/2026-12-28-ritmo-constante-design.md). Without RTP times, both use the grid on arrival times.
  // Fluidez Auto: Máxima at 30 FPS (mean server interval of 25 ms or more: there each late frame costs the most) and while
  // the server cadence is irregular, Equilibrada at a steady 60. Same limits as the panel's server grade: deviation of the
  // server interval above 18% of its mean, or 30 FPS, for 2 s switches to Máxima; 60 FPS at or below 8% for 10 s switches back. The server clock does not depend on the pacer, so the switch cannot feed itself.
  function createAutoFluidity({up=2000,down=10000}={}){let mode='balanced',since=null;
    return {get mode(){return mode;},update(deviationMs,meanMs,now){
      if(!Number.isFinite(deviationMs)||!(meanMs>0)){since=null;return mode;}
      const leave=mode==='balanced'?meanMs>=25||deviationMs>.18*meanMs:meanMs<25&&deviationMs<=.08*meanMs;
      if(!leave){since=null;return mode;}
      since??=now;
      if(now-since>=(mode==='balanced'?up:down)){mode=mode==='balanced'?'max':'balanced';since=null;}
      return mode;}};}
  // Middle value of a list.
  const median=list=>[...list].sort((a,b)=>a-b)[list.length>>1];
  // 60th percentile of a list: when every other value is high (frames delivered in pairs), a high one.
  const usual=list=>[...list].sort((a,b)=>a-b)[Math.floor(list.length*.6)];
  // Mean period of six intervals or more, over spans of six: frames that alternate short and long, or come in pairs or
  // threes, still add up to six periods there. A long interval between two usual ones is a missing frame and counts as its
  // whole periods. Spans over half a period from the median (a late frame at one end) stay out.
  function meanPeriod(list){
    const one=usual(list),missing=(v,i)=>v>1.6*one&&v<3.5*one&&list[i-1]>.6*one&&list[i+1]>.6*one;
    const steps=list.flatMap((v,i)=>{const n=missing(v,i)?Math.round(v/one):1;return Array(n).fill(v/n);}),spans=[];
    for(let i=6;i<=steps.length;i++)spans.push(steps.slice(i-6,i).reduce((a,b)=>a+b,0)/6);
    const m=median(spans),near=spans.filter(v=>Math.abs(v-m)<=m/12);return near.reduce((a,b)=>a+b,0)/near.length;}
  // Fluidez frame pacer (balanced or max): add() queues frames, tick(now) returns the one to show. hold: the slack of max (ms).
  function createPacer(mode='balanced',{minDelay=3,lead=4,maxQueue=2,hold=17}={}){
    const queue=[],deltas=[],transits=[],ticks=[],seen=[];let lastP=null,lastRef=null,clock=null,grid=null,offset=null,cadence=null,dropped=0,extra=null,lastTick=null,lastShown=null,repeats=0;
    // Forgets the grid and the wait (new clock, new cadence or new mode); lastP keeps the display order.
    function restart(){grid=offset=null;transits.length=seen.length=0;}
    // Cadence: median of recent intervals, so missing source frames (a 2x interval) do not stretch it,
    // snapped to exact 30/60 FPS when close. A mean of 34 ms (30 FPS, 2% missing) drifted the grid.
    function updateCadence(d){if(d>(mode==='max'?0:2)&&d<200){deltas.push(d);if(deltas.length>30)deltas.shift();}
      if(mode==='max'){
        if(deltas.length<6)return;
        // An irregular server takes the median away from 30 FPS: max uses the mean period, 30/60 exact within 5%.
        const read=n=>{const m=meanPeriod(deltas.slice(-n));return [1000/30,1000/60].find(k=>Math.abs(m-k)<k*.05)??m;};
        // The game changed rate (menu and match): only the newest intervals belong to the new one.
        if(cadence&&Math.abs(read(20)-cadence)>cadence*.2){deltas.splice(0,deltas.length-10);restart();}
        cadence=read(30);
      }else if(deltas.length>=5){const m=[...deltas].sort((a,b)=>a-b)[deltas.length>>1];cadence=Math.abs(m-1000/30)<2?1000/30:Math.abs(m-1000/60)<1?1000/60:m;}}
    // Max: slots from the last frame to one whose time is n periods after it. One unless over .7 off, so jitter neither skips a
    // slot nor repeats one; more over a missing frame. None for the frame right behind a late one, which gives back the slot
    // that one jumped: only 3 times in a short while (repeats leaks .1 a frame), or frames that always come in pairs would
    // share their slots for good.
    function slots(n){repeats=Math.max(0,repeats-.1);if(n>.3&&n<1.7)return 1;if(n>1)return Math.round(n);if(repeats>3)return 1;repeats++;return 0;}
    // Sets f.p, the frame's display time, from its clock (RTP, frame or arrival) plus the transit delay.
    function schedule(f){
      // Clocks: 'rtp' (rVFC RTP times, from 0), 'direct-rtp' (the same from direct-capture frames, with its own 0),
      // 'frame' (VideoFrame times, which follow the delivery) or 'arrival'. A change of clock, or a jump of more than a second
      // (stall, RTP restart), restarts the clock-relative state; lastP keeps the display order.
      const kind=f.rtp==null?'arrival':f.clock||'rtp',ref=f.rtp??f.arrival;
      if(kind!==clock||lastRef!==null&&(ref<lastRef||ref-lastRef>1000)){clock=kind;lastRef=null;restart();}
      const interval=lastRef===null?null:ref-lastRef;if(interval!==null)updateCadence(interval);lastRef=ref;
      let base=null,p;
      if(mode==='balanced'&&kind!=='arrival')base=ref;
      else if(cadence){
        // Whole periods since the last slot: a missing source frame holds the previous one for exactly
        // two. Following the clock by 5% per frame absorbs drift and filters jitter.
        const n=(ref-grid)/cadence,next=grid===null?ref:grid+cadence*(mode==='max'?slots(n):Math.max(1,Math.round(n)));
        base=grid=next+.05*(ref-next);
      }
      if(base!==null){transits.push(f.arrival-base);if(transits.length>90)transits.shift();}
      if(base!==null&&mode==='max'){
        // The usual transit of the last 90 frames plus a fixed slack, moving 0.25 ms per frame at most: a late frame is shown
        // as it arrives and changes nothing for the next ones. When the last 18 transits say the usual one changed for good (a
        // new network route), the wait follows at once. 90 and 18 hold whole pairs and threes, so those do not look like it.
        const target=usual(transits)+hold,recent=usual(transits.slice(-18))+hold;
        if(offset===null||transits.length<18)offset=target;
        else if(Math.abs(recent-offset)>cadence/2){offset=recent;transits.splice(0,transits.length-18);}
        else offset+=Math.max(-.25,Math.min(.25,target-offset));
        p=base+offset;
        // Over two periods ahead does not fit the queue: the wait is left over from a stall the network has already drained.
        // It starts again from this frame, and the frames queued before it come forward too.
        if(p-f.arrival>2*cadence){transits.splice(0,transits.length-1);offset=f.arrival-base+hold;lastP=p=base+offset;for(const q of queue)if(q.p>p)q.p=p;}
      }else if(base!==null){
        // Like a jitter buffer: delay = the 95th percentile of the recent transit (arrival - clock) + margin. It rises at once
        // (a later slot only shows the frame late) and falls 0.25 ms per frame once late frames leave
        // the window, so the slots stay steady instead of following each sample.
        const sorted=[...transits].sort((a,b)=>a-b),target=sorted[Math.min(sorted.length-1,Math.floor(sorted.length*.95))]+minDelay;
        offset=offset===null||target>offset?target:Math.max(target,offset-.25);p=base+offset;
      }else p=f.arrival+minDelay;
      f.plan=p;if(p<f.arrival)p=f.arrival;
      // Never let the schedule fall behind real time by more than about a frame and a half.
      if(mode!=='max'&&cadence&&p-f.arrival>cadence*1.5)p=f.arrival+minDelay;
      if(lastP!==null&&p<lastP)p=lastP;
      f.p=p;lastP=p;
    }
    // Max: whether f can go now, a refresh sooner than its turn: shown no further behind its time than f would be, every frame
    // of the last 10 s would still have waited 4 ms (seen: time shown, wait, time behind; plan: before a late frame's own arrival moves it).
    const spare=(f,now)=>seen[0]?.[0]<=now-10000&&seen.every(([,wait,behind])=>wait-Math.max(0,behind-(now-f.plan))>=4);
    // Max: whether f, the oldest frame queued, goes on this display refresh. When the cadence is a whole number of refreshes
    // each frame stays exactly that many, unless it is over .8 refresh away from its time: a time next to the edge of a
    // refresh then does not turn 1 ms of jitter into a whole refresh. After a late frame the display stays up to 1.8 refreshes
    // behind its time instead of hurrying back, which would break the rhythm a second time. It takes the refreshes back once
    // the last 10 s allow it (spare); at once when the queue is full, as the next frame would push one out, or when the wait has
    // just been redone (under 1 s of transits). With one refresh per frame only skipping a frame takes one back.
    // Otherwise (30 FPS at 75 Hz) the nearest refresh.
    function due(f,now){
      const early=f.p-now,refresh=ticks.length>=10?meanPeriod(ticks):null,ratio=refresh&&cadence?cadence/refresh:0,whole=Math.round(ratio);
      if(!whole)return early<=lead;
      if(lastShown===null||Math.abs(ratio-whole)>.1)return early<=refresh/2;
      if(Math.round((now-lastShown)/refresh)>=whole){
        if(whole===1&&queue.length>1&&!f.keep&&queue[1].p-now<-.2*refresh&&spare(queue[1],now)){queue.shift();dropped++;}
        return early<=.8*refresh;
      }
      return early<(queue.length>maxQueue||transits.length<30?-.8:-1.8)*refresh||early<-.2*refresh&&spare(f,now);
    }
    return {
      get mode(){return mode;},
      // Clock of the last frame scheduled: 'rtp', 'direct-rtp', 'frame', 'arrival', or null before the first one.
      get clock(){return clock;},
      // Changes the mode on the fly: the frames queued keep their times and are all shown; the next ones start a new grid and wait.
      setMode(next){mode=next;restart();for(const f of queue)f.keep=true;},
      // Frames in the queue; the other getters: queue copy, dropped count, smoothed extra delay and cadence (ms).
      get queued(){return queue.length;},get pending(){return queue.slice();},get dropped(){return dropped;},get extraDelayMs(){return extra;},get cadenceMs(){return cadence;},
      // Queues a frame; past maxQueue+1 the oldest are dropped and counted. A frame queued before a mode change may stay one more.
      add(frame){queue.push(frame);while(queue.length>maxQueue+(queue[0].keep?2:1)){queue.shift();dropped++;}return frame;},
      // Gives an RTP time to the newest queued frame with neither RTP time nor schedule; false if none.
      attach(rtp){for(let i=queue.length-1;i>=0;i--)if(queue[i].rtp==null&&queue[i].p==null){queue[i].rtp=rtp;return true;}return false;},
      // Returns the frame to show at this display refresh (or null to keep the current one).
      tick(now){
        const since=lastTick===null?0:now-lastTick;lastTick=now;if(since>2&&since<50){ticks.push(since);if(ticks.length>30)ticks.shift();}
        for(const f of queue)if(f.p==null)schedule(f);
        let pick=-1;if(mode==='max')pick=queue.length&&due(queue[0],now)?0:-1;
        else for(let i=0;i<queue.length;i++)if(queue[i].p<=now+lead)pick=i;
        if(pick<0)return null;
        // Several due at this refresh (captured closer together than a refresh, or after a stall): the newest
        // waits for the next refresh instead of replacing the one before it. Dropping that one also left a
        // hole right after it (Poco F7 at 60 Hz: 8.9% of the frames dropped, display p95 33 ms).
        if(pick>0)pick=queue[0].keep?0:pick-1;
        if(pick>0)dropped+=pick;
        const f=queue.splice(0,pick+1).pop();f.shown=lastShown=now;
        const delay=Math.max(0,now-f.arrival);
        if(!f.keep){
          // On its own arrival times a late frame reads a slot less behind than it was, until the next ones give the slot back.
          const behind=now-f.plan;for(const e of seen.slice(-3))e[2]=Math.max(e[2],behind);
          seen.push([now,delay,behind]);while(seen[1]?.[0]<=now-10000)seen.shift();
        }
        extra=extra===null?delay:extra*.9+delay*.1;
        return f;
      },
      // Empties the queue and forgets cadence, clocks, delays and the drop count.
      reset(){queue.length=deltas.length=ticks.length=0;restart();lastP=lastRef=clock=cadence=extra=lastTick=lastShown=null;dropped=0;}
    };
  }
  // Stream quality between two inbound-rtp video snapshots (getStats, ms timestamps): received bitrate,
  // packet loss and the mean H.264 QP per decoded frame (lower = less compression, 0-51).
  function streamSummary(previous,current){
    if(!current)return null;
    const seconds=previous?(current.timestamp-previous.timestamp)/1000:0,delta=k=>previous&&Number.isFinite(current[k])&&Number.isFinite(previous[k])?current[k]-previous[k]:null;
    const bytes=delta('bytesReceived'),lost=delta('packetsLost'),received=delta('packetsReceived'),qp=delta('qpSum'),frames=delta('framesDecoded');
    return {bitrateMbps:seconds>0&&bytes>=0?bytes*8/seconds/1e6:null,lossPct:lost!==null&&received!==null&&lost+received>0?Math.max(0,lost)*100/(lost+received):null,
      qp:qp!==null&&frames>0?qp/frames:null,frames,framesDropped:delta('framesDropped'),freezes:delta('freezeCount'),
      width:Number.isFinite(current.frameWidth)?current.frameWidth:null,height:Number.isFinite(current.frameHeight)?current.frameHeight:null,
      // Encoded bits per pixel of each frame: the compression estimate when the browser reports no QP.
      bitsPerPixel:bytes!==null&&bytes>=0&&frames>0&&current.frameWidth>0&&current.frameHeight>0?bytes*8/(frames*current.frameWidth*current.frameHeight):null};
  }
  // Without the decoder's QP (the Android WebView reports no qpSum), the bits per pixel stand in for it:
  // 0.12 bit/pixel (15 Mb/s at 1080p60, the middle of the v9 calibration streams) is the neutral QP 28,
  // and each doubling 4 QP less. H.264 needs about 6 QP per doubling; the gentler slope keeps an
  // estimate that cannot see the scene content closer to neutral.
  function qpFromBitsPerPixel(bpp){if(!(bpp>0)||!Number.isFinite(bpp))return null;return Math.min(51,Math.max(0,28-4*Math.log2(bpp/.12)));}
  // Compression-adaptive treatment: like a codec's deblocking filter, cleanup and debanding follow the
  // quantizer. Level 0 (QP <= 20, clean stream) to 1 (QP >= 36, heavy compression), in steps of 0.1;
  // QP 28 is neutral (all scales 1), so typical streams keep the measured v9 strengths.
  function compressionLevel(qp){if(!Number.isFinite(qp))return null;const t=Math.min(1,Math.max(0,(qp-20)/16));return Math.round(t*t*(3-2*t)*10)/10;}
  // Strength multipliers for cleanup, deband and detail at a compression level (0-1); all 1 when unknown.
  function compressionScales(level){if(level===null||!Number.isFinite(level))return {cleanup:1,deband:1,detail:1};
    return {cleanup:.6+.8*level,deband:.6+.8*level,detail:1.2-.4*level};}
  // One-tap starting points. natural = Spec 3 defaults (docs/historico/spec3-implementacao.md); v9 = the previous defaults (docs/historico/analysis-v9.md); console = sharpness
  // 2 for less texture flicker (docs/historico/analysis-v9.1.md); the others trade fidelity for a purpose.
  const presets=Object.freeze({
    natural:{label:'Natural',description:'Padrão da Spec 3: nitidez 2, degradês 60%, sem Compressão nem Detalhe (menos GPU, índice visual maior).',values:{sharpness:2,cleanup:0,deband:.6,chroma:.75,detail:0,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    v9:{label:'Padrão v9',description:'Padrão anterior (v9): nitidez 3, Compressão 50%, Degradês 30%, Detalhe 20%. Mais GPU.',values:{sharpness:3,cleanup:.5,deband:.3,chroma:.75,detail:.2,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    console:{label:'Console',description:'Nitidez 2: menos cintilação de textura, aparência de console.',values:{sharpness:2,cleanup:.5,deband:.3,chroma:.75,detail:.1,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    sharp:{label:'Nítido',description:'Mais contorno e textura; mais cintilação em movimento.',values:{sharpness:4.5,cleanup:.35,deband:.2,chroma:.75,detail:.35,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    clean:{label:'Bitrate baixo',description:'Mais limpeza de blocos e degradês para streams muito comprimidos.',values:{sharpness:2.5,cleanup:.8,deband:.6,chroma:.75,detail:.1,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'auto'}},
    light:{label:'Leve',description:'Menos passes na GPU: saída nativa, sem degradês nem detalhe.',values:{sharpness:3,cleanup:.35,deband:0,chroma:.5,detail:0,sharpening:'usm',lumaSharpen:true,neural:0,temporal:0,antialias:0,output:'native'}},
  });
  // Key of the preset whose values all match the settings, else 'custom'.
  function presetOf(settings){for(const [key,p] of Object.entries(presets))if(Object.entries(p.values).every(([k,v])=>settings[k]===v))return key;return 'custom';}
  // Indented JSON with each samplesMs array on one line (one number per line would multiply the size).
  function reportText(report){return JSON.stringify(report,(k,v)=>k==='samplesMs'&&Array.isArray(v)?'@@'+JSON.stringify(v)+'@@':v,2).replace(/"@@(\[[^"]*\])@@"/g,'$1');}
  // The Android app's WebView cannot download blobs: its bridge saves the file to Downloads instead.
  function downloadReport(report){const name='bx-v11.0.2-diagnostics-'+Date.now()+'.json';
    const text=reportText(report);
    if(typeof globalThis.BxAndroid?.saveFile==='function'){const where=globalThis.BxAndroid.saveFile(name,'application/json',text);if(where)return where;}
    const url=URL.createObjectURL(new Blob([text],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const vertex='#version 300 es\nlayout(location=0) in vec2 position;void main(){gl_Position=vec4(position,0,1);}';
  // Spatial pass variants (Spec 3, docs/historico/spec2-estudo.md 10.2). The precision profile comes from the GPU:
  // mediump color math where mediump really is half precision (Adreno/Mali report 10 bits, Poco F7
  // spatial 2.9 -> 2.3 ms), highp elsewhere (Iris Xe and SwiftShader gain nothing and keep the
  // generic shader's exact output). Strengths stay uniforms: the compression adaptation moves them.
  function spatialPrecision(gl,requested='auto'){
    if(requested==='highp'||requested==='mediump')return requested;
    try{const f=gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER,gl.MEDIUM_FLOAT);return f&&f.precision>0&&f.precision<=10?'mediump':'highp';}catch{return 'highp';}
  }
  // What a variant compiles in: which filters run (strength > 0), the deband taps and the two flags.
  // These change only with the settings or an adaptation step, never per frame.
  function spatialProfile(u,precision='highp'){
    // Taps as the generic loop counts them: tap i runs while i < debandTaps.
    const deband=u.deband>0,taps=deband&&u.debandTaps>0?Math.min(4,Math.ceil(u.debandTaps)):0;
    return {precision,cleanup:u.cleanup>0,deband,taps,chroma:u.chroma>0,detail:u.detail>0,antialias:u.antialias>0,quantize:!!u.quantize,selective:!!u.selective,temporal:u.temporal>0};
  }
  // Cache key of a spatial profile: its fields joined with '.' (booleans as 1/0).
  function spatialKey(p){return [p.precision,p.cleanup,p.deband,p.taps,p.chroma,p.detail,p.antialias,p.quantize,p.selective,p.temporal].map(v=>v===true?1:v===false?0:v).join('.');}
  // Spatial shader source with the profile's #define lines inserted after its #version line.
  function spatialSource(code,p){
    const lines=['#define SPATIAL_FIXED 1','#define SPATIAL_PRECISION '+p.precision,'#define SPATIAL_TAPS '+p.taps.toFixed(1),'#define SPATIAL_QUANTIZE '+p.quantize,'#define SPATIAL_SELECTIVE '+p.selective];
    for(const k of ['cleanup','deband','chroma','detail','antialias','temporal'])lines.push('#define SPATIAL_'+k.toUpperCase()+' '+(p[k]?1:0));
    const at=code.indexOf('\n');return code.slice(0,at+1)+lines.join('\n')+'\n'+code.slice(at+1);
  }
  // SGSR precision as the spatial pass: mediump color math on half-precision GPUs, highp elsewhere.
  function sgsrSource(code,precision){const at=code.indexOf('\n');return code.slice(0,at+1)+'#define SGSR_PRECISION '+precision+'\n'+code.slice(at+1);}
  // What one frame runs, shared by the WebGL2 and WebGPU renderers (Spec 4): the filters left on by the
  // budget and their strengths, the scaler and the last pass with its uniforms. Each renderer only turns
  // this into draws. Neural restoration is WebGL2-only (gl: true); the WebGPU renderer hands such a frame back to
  // WebGL2 (rendererSupports). Temporal and the separate AA run on both since the 10.2.4 audit.
  // floatTargets: whether Qualidade gets 16-bit float targets (then the spatial pass does not dither).
  function framePlan(s,budget,w,h,outW,outH,floatTargets,diagnostic=false){
    const filtered=s.mode==='filtered',quality=s.processingMode==='quality',plan={filtered,quality,neural:0,spatial:null,temporal:0,antialias:0,scaler:null,final:null,gl:false};
    if(filtered){
      if(s.neural>0&&floatTargets&&budget.neuralAllowed)plan.neural=s.neural;
      const cleanup=budget.cleanupAllowed?s.cleanup:0,deband=s.deband*budget.debandScale;
      const chroma=budget.enhanceAllowed?s.chroma:0,detail=budget.enhanceAllowed?s.detail:0;
      const temporalEnabled=s.temporal>0&&budget.temporalAllowed;
      // Without temporal, AA runs inside the spatial pass (no extra full-frame pass).
      const antialias=s.antialias>0&&budget.antialiasAllowed?s.antialias:0,fusedAntialias=temporalEnabled?0:antialias;
      // Estabilidade fused into the spatial pass (spec addendum): strength in plan.spatial.temporal.
      if(cleanup>0||deband>0||chroma>0||detail>0||fusedAntialias>0)
        plan.spatial={cleanup,deband,chroma,detail,antialias:fusedAntialias,debandTaps:budget.debandTaps,quantize:!(quality&&floatTargets),selective:s.spatialMode==='selective',temporal:temporalEnabled?s.temporal:0};
      if(temporalEnabled){plan.temporal=s.temporal;plan.antialias=antialias;}
      // Where the AA runs (audit C03): 'separate' after temporal, 'fused' in the spatial pass, null when off.
      plan.antialiasPath=antialias>0?(temporalEnabled?'separate':'fused'):null;
      // Upscale: EASU then the sharpening pass, or SGSR alone as the last pass (item 5). At native
      // output SGSR is never used: the sharpening pass stays (SGSR was measured only when scaling).
      if(s.upscale&&outW>w&&outH>h)plan.scaler=s.scaler==='sgsr'?'sgsr':'easu';
    }
    // One last pass to the output: SGSR (scaling and sharpening, with the finishing of the sharpening
    // pass), or one sharpening stage. The CAS reference applies the same method and strength without the
    // treatment's limiter (src/shaders/cas.glsl).
    if(plan.scaler==='sgsr')plan.final={name:'sgsr',key:'source',uniforms:{...sgsrParams(s.sharpness),brightness:1,contrast:s.contrast,saturation:s.saturation,shadows:s.shadows,deband:s.deband*budget.debandScale,diagnostic}};
    else{const method=s.sharpening;
      const name=s.mode!=='original'&&method==='rcas'?'rcas':filtered?'casFiltered':'cas';
      plan.final={name,key:'data',filterId:method==='usm'?1:2,uniforms:{iResolution:[outW,outH],qualityMode:filtered&&quality,rcasStrength:s.sharpness/10,haloMargin:(2+s.sharpness)/255,noiseFloor:s.noiseFloor/255,lumaSharpen:s.lumaSharpen,sharpenFactor:s.mode==='original'?0:s.mode==='cas'?s.sharpness/1.2:s.sharpness/(quality?1:1.2),brightness:1,contrast:filtered?s.contrast:1,saturation:filtered?s.saturation:1,shadows:filtered?s.shadows:0,deband:filtered?s.deband*budget.debandScale:0,diagnostic}};}
    plan.gl=plan.neural>0;
    return plan;
  }
  // Whether the WebGPU renderer draws this plan; otherwise the frame goes to WebGL2 (same image).
  function rendererSupports(plan){return !plan.gl;}
  // What a frame really runs, from the plan that draws it (audit C02/C08): the strengths after the compression
  // adaptation and the GPU budget, next to what the settings ask (requested) and what the budget cut (cuts).
  function planEffective(plan,s,budget){const sp=plan.spatial;
    return {mode:s.mode,neural:plan.neural,temporal:plan.temporal,antialias:plan.antialiasPath==='separate'?plan.antialias:sp?.antialias||0,antialiasPath:plan.antialiasPath??null,
      cleanup:sp?.cleanup||0,deband:sp?.deband||0,debandTaps:sp&&sp.deband>0?sp.debandTaps:0,chroma:sp?.chroma||0,detail:sp?.detail||0,scaler:plan.scaler,final:plan.final?.name??null,
      requested:{neural:s.neural,temporal:s.temporal,antialias:s.antialias,cleanup:s.cleanup,deband:s.deband,chroma:s.chroma,detail:s.detail,output:s.output},
      cuts:budget.cutState(s),revision:budget.revision};}
  // Renderer for the 'auto' setting (Spec 4). WebGPU only on a GPU where both acceptance criteria of
  // docs/spec4-webgpu.md were met: an image equivalent to WebGL2 and a GPU cost equal or lower than WebGL2
  // in a 30 FPS session. Entries are adapter {vendor, architecture} pairs; none qualified so far.
  const AUTO_WEBGPU=Object.freeze([]);
  // 'webgpu' only for an adapter listed in AUTO_WEBGPU, else 'webgl2'.
  function autoRenderer(adapter){return adapter&&AUTO_WEBGPU.some(a=>a.vendor===adapter.vendor&&a.architecture===adapter.architecture)?'webgpu':'webgl2';}
  // Configuration of one frame in the measurement (diagnostics segment), shared by both renderers.
  function segmentConfig(s,budget,w,h,outW,outH,revision,diagnostic,floatTargets,renderer){
    const filtered=s.mode==='filtered',{hud:_hud,hudPosition:_position,...measured}=s;
    const config={settings:measured,diagnostic,source:[w,h],output:[outW,outH],revision,effective:{neural:filtered&&floatTargets&&budget.neuralAllowed?s.neural:0,temporal:filtered&&s.temporal>0&&budget.temporalAllowed,antialiasPath:filtered&&s.antialias>0&&budget.antialiasAllowed?(s.temporal>0&&budget.temporalAllowed?'separate':'fused'):null,cleanup:filtered&&budget.cleanupAllowed?s.cleanup:0,chroma:filtered&&budget.enhanceAllowed?s.chroma:0,detail:filtered&&budget.enhanceAllowed?s.detail:0,deband:filtered?s.deband*budget.debandScale:0,debandTaps:filtered&&s.deband>0?budget.debandTaps:0,antialias:filtered&&budget.antialiasAllowed?s.antialias:0,scaler:filtered&&s.upscale&&outW>w&&outH>h?s.scaler:null}};
    if(renderer)config.renderer=renderer;return config;
  }
  class Engine {
    // options.spatialPrecision: 'auto' (from the GPU), 'highp' or 'mediump'; options.spatialVariants:
    // false keeps the generic uniform-driven spatial shader (benches, comparisons); options.diagnostics:
    // a measurement shared with another renderer of the same player (the recording survives a switch);
    // options.settings: the current settings, whose spatial variant is pre-warmed with the default one.
    constructor(gl,shaders,options={}){
      this.gl=gl;this.renderer='webgl2';this.programs={};this.targets={};this.queries=[];this.rateBand=null;this.budget=this.newBudget();this.previous=null;this.frames=0;this.diagnostics=options.diagnostics||createDiagnostics();this.ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
      this.fenceTiming=!this.ext&&typeof gl.fenceSync==='function';this.fence=null;this.fenceAt=-Infinity;this.fenceValues=[];this.fenceGeneration=0;this.gpuEstimate=null;
      // flights: one fence per rendered frame until the GPU finishes it (busy(), audit 10.2.4 E1).
      this.flights=[];this.canFence=typeof gl.fenceSync==='function';
      this.floatTargets=!!gl.getExtension('EXT_color_buffer_float');
      this.spatialPrecision=spatialPrecision(gl,options.spatialPrecision);this.spatialCode=options.spatialVariants===false?null:shaders.spatial||null;
      this.spatialJobs=new Map();this.spatialUsed=new Map();this.spatialFailed=new Set();this.parallelCompile=gl.getExtension('KHR_parallel_shader_compile');
      // trace: the pass names of the frame being rendered, only while a measurement is active (null otherwise).
      this.trace=null;const t0=clock();
      try {
        this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);this.buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
        gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
        for(const [name,code]of Object.entries(shaders))this.programs[name]=this.compile(name==='sgsr'?sgsrSource(code,this.spatialPrecision):code);
        this.diagnostics.event('compile',{name:'programs',count:Object.keys(this.programs).length,ms:clock()-t0});
        // Pre-warmed with the rest: the spatial variant of the default settings on an RGBA8 target and, when the
        // settings are given, the one they use (audit F8: without KHR_parallel_shader_compile it would otherwise
        // be finished, blocking, inside the second frame).
        if(this.spatialCode){const d=defaults;this.spatialVariant({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},true);
          if(options.settings){const plan=framePlan(normalize(options.settings),this.budget,1920,1080,1920,1080,this.floatTargets);if(plan.spatial)this.spatialVariant(plan.spatial,true);}}
        this.input=gl.createTexture();this.configure(this.input);
      }catch(e){this.destroy();throw e;}finally{gl.bindVertexArray(null);}
      // Time spent compiling in the constructor (programs and pre-warmed variants): reported in the measurement metadata.
      this.warmMs=clock()-t0;
    }
    // New GPU budget whose reductions are logged as 'degrade' events in the measurement.
    newBudget(){const b=createBudget();b.ondegrade=(reason,revision,step)=>this.diagnostics.event('degrade',{reason,revision,step});return b;}
    // Compilation in two halves: start() issues the work without waiting, finish() reads the status
    // (which waits for the compiler) and deletes the shader objects.
    startProgram(fragment){const gl=this.gl,program=gl.createProgram(),objects=[];
      for(const [kind,code]of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){const s=gl.createShader(kind);objects.push(s);gl.shaderSource(s,code);gl.compileShader(s);gl.attachShader(program,s);}
      gl.linkProgram(program);return {program,objects};}
    // Second half: checks the link (throws the shader or program log and deletes it) and frees the shaders. A lost context
    // reports every link as failed: not an error, the engine is built again when it comes back.
    finishProgram({program,objects}){const gl=this.gl;try{
      if(!gl.getProgramParameter(program,gl.LINK_STATUS)&&!gl.isContextLost()){
        for(const s of objects)if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));
        throw new Error(gl.getProgramInfoLog(program));}
      return {program,locations:{}};
    }catch(e){gl.deleteProgram(program);throw e;}finally{for(const s of objects)gl.deleteShader(s);}}
    // Compiles and links a fragment shader with the shared vertex shader, blocking.
    compile(fragment){return this.finishProgram(this.startProgram(fragment));}
    // Program name for the spatial pass with these uniforms. A new profile is compiled once and kept
    // (up to 8, least recently used out); until it is ready the generic shader draws, so a settings or
    // adaptation change never waits for the compiler inside a frame. Its status is read from the next
    // frame on (the browser's GPU process compiles in the meantime), or when KHR_parallel_shader_compile
    // reports it done. A variant that fails to build leaves the generic shader for that profile.
    spatialVariant(u,wait=false){
      if(!this.spatialCode)return 'spatial';
      const gl=this.gl,name='spatial@'+spatialKey(spatialProfile(u,this.spatialPrecision));
      if(!this.programs[name]){
        if(this.spatialFailed.has(name))return 'spatial';
        let job=this.spatialJobs.get(name);
        if(!job){job=this.startProgram(spatialSource(this.spatialCode,spatialProfile(u,this.spatialPrecision)));job.frame=this.frames;this.spatialJobs.set(name,job);}
        // Without KHR_parallel_shader_compile the status read blocks until the link ends: give the GPU process 8 frames
        // first (audit 10.2.4); with it, read as soon as it reports completion.
        if(!wait&&(this.frames-job.frame<(this.parallelCompile?1:8)||this.parallelCompile&&!gl.getProgramParameter(job.program,this.parallelCompile.COMPLETION_STATUS_KHR)))return 'spatial';
        this.spatialJobs.delete(name);const t0=clock();
        try{this.programs[name]=this.finishProgram(job);}catch(e){this.spatialFailed.add(name);this.diagnostics.event('compile-failed',{name,ms:clock()-t0});console.warn('[BxRestoration] spatial variant failed, using the generic shader',name,e);return 'spatial';}
        // ms: the blocking finish (link status read); frames: how many frames the generic shader drew meanwhile.
        this.diagnostics.event('compile',{name,ms:clock()-t0,wait,frames:this.frames-job.frame});
      }
      this.spatialUsed.delete(name);this.spatialUsed.set(name,this.frames);
      if(this.spatialUsed.size>8){const [old]=this.spatialUsed.keys();this.spatialUsed.delete(old);gl.deleteProgram(this.programs[old].program);delete this.programs[old];}
      return name;
    }
    // Binds texture and sets linear filtering with clamp-to-edge wrapping.
    configure(texture){const gl=this.gl;gl.bindTexture(gl.TEXTURE_2D,texture);
      for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);
      for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);}
    // Render target name at w x h (RGBA16F when precise and float targets exist, else RGBA8), reallocated on change.
    target(name,w,h,precise=false){const gl=this.gl,fp=precise&&this.floatTargets;this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h&&t.fp===fp)return t;
      if(t){gl.deleteTexture(t.texture);gl.deleteFramebuffer(t.fbo);}
      this.diagnostics.event('target',{name,w,h,bytes:w*h*(fp?8:4),realloc:!!t});
      t={w,h,fp,texture:gl.createTexture(),fbo:gl.createFramebuffer()};this.targets[name]=t;this.configure(t.texture);
      gl.texImage2D(gl.TEXTURE_2D,0,fp?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,fp?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
      gl.bindFramebuffer(gl.FRAMEBUFFER,t.fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.texture,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw incompleteFbo();return t;
    }
    // Two RGBA16F color attachments written by one pass (neural features).
    targetPair(name,w,h){const gl=this.gl;this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h)return t;
      if(t){gl.deleteTexture(t.texture);gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);}
      this.diagnostics.event('target',{name,w,h,bytes:w*h*16,realloc:!!t});
      t={w,h,fp:true,texture:gl.createTexture(),second:gl.createTexture(),fbo:gl.createFramebuffer()};this.targets[name]=t;
      gl.bindFramebuffer(gl.FRAMEBUFFER,t.fbo);
      for(const [i,texture] of [t.texture,t.second].entries()){this.configure(texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,w,h,0,gl.RGBA,gl.HALF_FLOAT,null);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,texture,0);}
      gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw incompleteFbo();return t;
    }
    // Draws a full-screen triangle with program name into target (null = canvas), binding textures and uniforms.
    draw(name,target,w,h,textures={},uniforms={}){
      const gl=this.gl,p=this.programs[name];if(this.trace)this.trace.push(name);gl.bindVertexArray(this.vao);gl.bindFramebuffer(gl.FRAMEBUFFER,target?target.fbo:null);gl.viewport(0,0,w,h);gl.useProgram(p.program);
      // Cache misses too (null): shared uniform sets name uniforms some programs lack.
      const location=k=>Object.hasOwn(p.locations,k)?p.locations[k]:(p.locations[k]=gl.getUniformLocation(p.program,k));
      let slot=0;for(const [key,texture]of Object.entries(textures)){gl.activeTexture(gl.TEXTURE0+slot);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(location(key),slot++);}
      for(const [key,value]of Object.entries({outputSize:[w,h],...uniforms})){
        if(typeof value==='boolean')gl.uniform1i(location(key),value?1:0);
        else if(Array.isArray(value))gl.uniform2f(location(key),...value);
        else gl.uniform1f(location(key),value);
      }
      gl.drawArrays(gl.TRIANGLES,0,3);
    }
    // Deletes the GPU timer queries of a pending sample (one, or two for a deferred frame).
    dropQuery(item){for(const q of [].concat(item.q))this.gl.deleteQuery(q);}
    // A slot leaving the pacer without being presented: its render() time still counts, its frame was discarded.
    flushSlot(t){if(t.pendingQuery){this.queries.push(t.pendingQuery);t.pendingQuery=null;}t.final=null;this.diagnostics.discarded(t.ticket);t.ticket=null;}
    // Drops the fences of frames the GPU finished (status read without blocking) or sent over FLIGHT_TIMEOUT_MS ago;
    // a lost context drops them all.
    pruneFlights(){const gl=this.gl;if(gl.isContextLost()){this.flights=[];return;}const now=performance.now();
      this.flights=this.flights.filter(f=>{if(now-f.at<FLIGHT_TIMEOUT_MS&&gl.getSyncParameter(f.sync,gl.SYNC_STATUS)!==gl.SIGNALED)return true;gl.deleteSync(f.sync);return false;});}
    // Frames rendered and not yet finished by the GPU.
    get inFlight(){return this.flights.length;}
    // True with MAX_IN_FLIGHT frames still on the GPU: the caller skips the next frame instead of queuing it.
    busy(){this.pruneFlights();return this.flights.length>=MAX_IN_FLIGHT;}
    // Reads finished GPU timer queries into the budget and the measurement; a disjoint drops them all.
    poll(){const gl=this.gl;if(!this.ext)return;
      if(gl.getParameter(this.ext.GPU_DISJOINT_EXT)){for(const item of this.queries)this.dropQuery(item);this.queries=[];this.diagnostics.disjoint();return;}
      // A deferred frame (render + present) is one sample made of two queries.
      while(this.queries.length&&[].concat(this.queries[0].q).every(q=>gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE))){
        const item=this.queries.shift();if(item.revision===this.budget.revision){const ms=[].concat(item.q).reduce((a,q)=>a+gl.getQueryParameter(q,gl.QUERY_RESULT),0)/1e6;this.budget.sample(ms,item.mode);this.diagnostics.sample(item.segment,ms,'timer');}this.dropQuery(item);}
    }
    // Without the timer query (Android WebView), every 0.5 s a fence after a frame, polled on later tasks,
    // times it from its first command until the GPU finished it: an upper bound of the GPU time (it also
    // counts work queued before it), shown as an estimate and never used to reduce the treatment.
    startFence(start,mode,segment,scope){const gl=this.gl,sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(!sync)return;gl.flush();
      this.fenceAt=start;this.fence={sync,start,mode,segment,scope,generation:this.fenceGeneration,checked:null};setTimeout(()=>this.pollFence(),1);}
    // Checks the pending fence every 1 ms up to 250 ms, then records it in the GPU estimate (p50/p95).
    pollFence(){const gl=this.gl,f=this.fence;if(!f)return;
      if(gl.isContextLost()){this.fence=null;return;}
      const now=performance.now(),signaled=gl.getSyncParameter(f.sync,gl.SYNC_STATUS)===gl.SIGNALED,gap=f.checked===null?0:now-f.checked;
      if(!signaled&&now-f.start<250){f.checked=now;setTimeout(()=>this.pollFence(),1);return;}
      // A late reading measures the delay, not the GPU: a hidden page throttles timers, and a long task
      // between two polls hides when the fence finished. The first poll waits for the rendering update.
      gl.deleteSync(f.sync);this.fence=null;if(!signaled||now-f.start>=250||gap>20)return;
      const ms=now-f.start;this.diagnostics.sample(f.segment,ms,'fence',f.scope);
      if(f.mode!=='filtered'||f.generation!==this.fenceGeneration)return;
      if(this.gpuEstimate?.fenceScope!==f.scope)this.fenceValues=[];
      this.fenceValues.push(ms);if(this.fenceValues.length>30)this.fenceValues.shift();
      const sorted=[...this.fenceValues].sort((a,b)=>a-b);this.gpuEstimate={fenceScope:f.scope,p50:sorted[(sorted.length-1)>>1],p95:sorted[Math.ceil(sorted.length*.95)-1],count:sorted.length};
    }
    // Fresh budget, with every cut undone, when the GPU limit in use changes: a new setting, or the stream going from one
    // rate band to the other (rateBand, set by the owner).
    applyLimit(setting){const limit=gpuLimit(setting,this.rateBand);if(this.budget.limitMs!==limit){this.resetBudget();this.budget.limitMs=limit;}}
    // Output size for these settings after the budget (reset on a new GPU limit); polls timer queries first.
    outputSize(w,h,settings){
      this.applyLimit(settings.gpuBudget);
      this.budget.configure(settings,h);this.poll();
      return outputSize(w,h,this.budget.outputFor(settings));
    }
    // outputTarget: draw the final pass into that persistent texture instead of the canvas, so a
    // frame pacer can present it later with present(). Names starting with 'paced' stay allocated.
    // deferFinal (Spec 3 item 8, with outputTarget): the texture keeps the input of the last pass
    // (sharpening or SGSR) and present() draws that pass straight to the canvas, instead of drawing
    // it here and copying the result there: one full-screen copy less per frame. The last
    // intermediate target is handed to the slot without a copy; the video upload and the temporal
    // history, which the next frame reuses, are copied at source size.
    render(video,outW,outH,rawSettings,time,diagnostic=false,outputTarget=null,deferFinal=false){
      const gl=this.gl,s=normalize(rawSettings),w=video.videoWidth||video.displayWidth||video.width,h=video.videoHeight||video.displayHeight||video.height;
      if(!w||!h||gl.isContextLost())return false;
      const started=performance.now();let deferredSlot=null;
      this.applyLimit(s.gpuBudget);
      this.budget.configure(s,h);
      this.poll();let q=null;
      const revision=this.budget.revision;
      const segment=this.diagnostics.active?this.diagnostics.frame(segmentConfig(s,this.budget,w,h,outW,outH,revision,diagnostic,this.floatTargets,'webgl2'),performance.now()):null;
      this.usedTargets=new Set();this.trace=segment?['upload']:null;
      if(this.ext&&this.queries.length<4){q=gl.createQuery();gl.beginQuery(this.ext.TIME_ELAPSED_EXT,q);}
      try{
        const plan=framePlan(s,this.budget,w,h,outW,outH,this.floatTargets,diagnostic);this.effective=planEffective(plan,s,this.budget);
        gl.activeTexture(gl.TEXTURE0);this.configure(this.input);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);
        let source=this.input;
        if(plan.filtered){
          // Neural restoration first: trained on decoded stream luma (tools/nn), needs float targets.
          if(plan.neural>0){
            const features=this.targetPair('nnFeatures',w,h),restored=this.target('neural',w,h,plan.quality);
            this.draw('nnFeatures',features,w,h,{source});
            this.draw('nnApply',restored,w,h,{source,featA:features.texture,featB:features.second},{strength:plan.neural});source=restored.texture;
          }
          const temporalEnabled=plan.temporal>0,valid=temporalEnabled&&historyValid(this.previous,time,w,h);
          if(plan.spatial){
            const u=plan.spatial;
            if(temporalEnabled){
              // Fused Estabilidade: the spatial pass blends with the history and writes the other history target.
              const index=(this.historyIndex||0)^1,history=this.target('history'+(index^1),w,h,true),out=this.target('history'+index,w,h,true);
              this.draw(this.spatialVariant(u),out,w,h,{source,history:history.texture},{...u,temporal:valid?u.temporal:0});source=out.texture;this.historyIndex=index;
            }else{const spatial=this.target('spatial',w,h,plan.quality);this.draw(this.spatialVariant(u),spatial,w,h,{source},u);source=spatial.texture;}
          }
          if(temporalEnabled&&!plan.spatial){
            // Zero-vector Estabilidade (2026-11-29): blends with the history at the same pixel, no motion search.
            const index=(this.historyIndex||0)^1,history=this.target('history'+(index^1),w,h,true),temporal=this.target('history'+index,w,h,true);
            this.draw('temporal',temporal,w,h,{source,history:history.texture},{temporal:valid?plan.temporal:0});source=temporal.texture;
            this.historyIndex=index; // Ping-pong retains both histories without two extra copies.
          }
          this.previous=temporalEnabled?{time,w,h}:null;
          if(plan.antialias>0){const aa=this.target('aa',w,h,plan.quality);this.draw('antialias',aa,w,h,{source},{amount:plan.antialias});source=aa.texture;}
          if(plan.scaler==='easu'){const scaled=this.target('scaled',outW,outH,plan.quality);this.draw('easu',scaled,outW,outH,{source});source=scaled.texture;}
        }else this.previous=null;
        const final={...plan.final,textures:{[plan.final.key]:source}};
        if(outputTarget&&deferFinal){
          const old=this.targets[outputTarget];if(old)this.flushSlot(old);
          const owner=source===this.input?null:Object.keys(this.targets).find(k=>this.targets[k].texture===source&&!k.startsWith('history')&&!k.startsWith('raw')&&!k.startsWith('paced'));
          let slot;
          if(owner){slot=this.targets[owner];this.targets[outputTarget]=slot;if(old)this.targets[owner]=old;else delete this.targets[owner];}
          else{const fp=source!==this.input;slot=this.target(outputTarget,w,h,fp);this.draw('copy',slot,w,h,{source});}
          slot.final={name:final.name,filterId:final.filterId,key:Object.keys(final.textures)[0],uniforms:final.uniforms,w:outW,h:outH};deferredSlot=slot;
          // The last pass is scheduled for present(): marked so in the sequence; present() counts it when it runs.
          if(this.trace)this.trace.push(final.name+(final.filterId?'#'+final.filterId:'')+'@present');
        }else this.drawFinal(final,outputTarget?this.target(outputTarget,outW,outH):null,outW,outH);
        if(segment)this.diagnostics.passes(segment,this.trace.join(','),final);
        // Audit C09: the frame's ticket. Straight to the canvas it is presented now; in a slot, at present().
        const ticket=segment?this.diagnostics.rendered(segment,!!deferredSlot,!outputTarget):null;
        if(outputTarget){const t=this.targets[outputTarget];if(t)t.ticket=ticket;}else this.lastPresented=ticket;
        if(this.fenceTiming&&!this.fence&&started-this.fenceAt>=500)this.startFence(started,s.mode,segment,deferredSlot?'before-final':'full-frame');
        // Flushed at once: an offscreen frame (Fluidez slot) may otherwise wait for the next canvas draw to reach the GPU.
        if(this.canFence){this.pruneFlights();const sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);if(sync){this.flights.push({sync,at:performance.now()});gl.flush();}}
        this.frames++;return true;
      }finally{this.trace=null;
        if(q){gl.endQuery(this.ext.TIME_ELAPSED_EXT);const item={q,mode:s.mode,revision,segment};if(deferredSlot)deferredSlot.pendingQuery=item;else this.queries.push(item);}
        for(const [name,t] of Object.entries(this.targets))if(!this.usedTargets.has(name)&&!name.startsWith('paced')){
          gl.deleteTexture(t.texture);if(t.second)gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);delete this.targets[name];
        }
        this.usedTargets=null;
        gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
      }
    }
    // Runs the frame's last pass (setting its filterId uniform, location cached per program) into target or the canvas.
    drawFinal(f,target,w,h){if(f.filterId){const gl=this.gl,p=this.programs[f.name];gl.useProgram(p.program);
      if(!Object.hasOwn(p.locations,'filterId'))p.locations.filterId=gl.getUniformLocation(p.program,'filterId');gl.uniform1i(p.locations.filterId,f.filterId);}
      this.draw(f.name,target,w,h,f.textures,f.uniforms);if(this.trace&&f.filterId)this.trace[this.trace.length-1]+='#'+f.filterId;}
    // Shows a frame stored by render(...,outputTarget) on the canvas (exact copy at output size).
    // A deferred slot (render(...,deferFinal)) runs its last pass here, timed with its render().
    present(name){const t=this.targets[name],gl=this.gl;if(!t||gl.isContextLost())return false;
      if(t.final){const item=t.pendingQuery;t.pendingQuery=null;let q=null;if(item&&this.ext){q=gl.createQuery();gl.beginQuery(this.ext.TIME_ELAPSED_EXT,q);}
        this.drawFinal({...t.final,textures:{[t.final.key]:t.texture}},null,t.final.w,t.final.h);
        if(q){gl.endQuery(this.ext.TIME_ELAPSED_EXT);item.q=[].concat(item.q,q);}if(item)this.queries.push(item);}
      else this.draw('copy',null,t.w,t.h,{source:t.texture});gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
      // Audit C09: the frame on screen now (its segment receives the display/wait intervals).
      this.diagnostics.presented(t.ticket);this.lastPresented=t.ticket;return true;}
    // Frees the 'paced' slots, discarding their frames.
    releasePaced(){const gl=this.gl;for(const [name,t] of Object.entries(this.targets))if(name.startsWith('paced')){
      if(t.pendingQuery)this.dropQuery(t.pendingQuery);this.diagnostics.discarded(t.ticket);gl.deleteTexture(t.texture);gl.deleteFramebuffer(t.fbo);delete this.targets[name];}}
    // Drops the temporal history so the next frame starts without it.
    resetHistory(){this.previous=null;}
    // Fresh budget: drops pending timer queries, the temporal history and the fence estimate.
    resetBudget(){for(const item of this.queries)this.dropQuery(item);this.queries=[];for(const t of Object.values(this.targets))if(t.pendingQuery){this.dropQuery(t.pendingQuery);t.pendingQuery=null;}this.budget=this.newBudget();this.resetHistory();this.fenceGeneration++;this.fenceValues=[];this.gpuEstimate=null;}
    // Deletes every GL object the engine owns (targets, programs, queries, fence, pending compiles).
    destroy(){const gl=this.gl;
      for(const t of Object.values(this.targets)){gl.deleteTexture(t.texture);if(t.second)gl.deleteTexture(t.second);gl.deleteFramebuffer(t.fbo);}
      for(const p of Object.values(this.programs))gl.deleteProgram(p.program);
      for(const item of this.queries)this.dropQuery(item);for(const t of Object.values(this.targets))if(t.pendingQuery)this.dropQuery(t.pendingQuery);
      if(this.fence){gl.deleteSync(this.fence.sync);this.fence=null;}for(const f of this.flights||[])gl.deleteSync(f.sync);this.flights=[];
      for(const job of this.spatialJobs?.values()||[]){gl.deleteProgram(job.program);for(const s of job.objects)gl.deleteShader(s);}this.spatialJobs?.clear();this.spatialUsed?.clear();
      if(this.input)gl.deleteTexture(this.input);gl.deleteBuffer(this.buffer);gl.deleteVertexArray(this.vao);this.targets={};this.programs={};this.queries=[];
    }
  }
  globalThis.BxRestoration={MAX_IN_FLIGHT,FLIGHT_TIMEOUT_MS,readStats,createAutoFluidity,autoRenderer,AUTO_WEBGPU,framePlan,planEffective,rendererSupports,segmentConfig,sgsrParams,sgsrSource,spatialPrecision,spatialProfile,spatialKey,spatialSource,liveCadence,createRateBand,gpuLimit,cadenceMargin,streamSummary,qpFromBitsPerPixel,compressionLevel,compressionScales,presets,presetOf,createPacer,createRtpClock,frameStats,serverCadenceStats,applySmoothing,h264Profile,decoderSummary,createDiagnostics,captureVideoStats,downloadReport,Engine,defaults,normalize,historyValid,createBudget,outputSize,resolveOutput};
})();
