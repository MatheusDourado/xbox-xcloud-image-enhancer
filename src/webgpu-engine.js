/* WebGPU renderer (Spec 4, docs/spec4-webgpu.md): the frames of Engine (WebGL2) drawn with the WGSL ports in
   src/webgpu, embedded by tools/build.py as BxWgsl. Shared with WebGL2: BxRestoration.framePlan (what each
   frame runs and with which uniforms), the spatial profiles, the budget and the diagnostics. Only resources,
   frame import and draws live here. Neural restoration stays in WebGL2 (rendererSupports); temporal and the separate
   AA run here too since the 10.2.4 audit. */
(() => {
  const R=globalThis.BxRestoration;
  const t=globalThis.BxI18n?.t||((s,...a)=>s.replace(/\{(\d)\}/g,(m,i)=>a[i]??m));
  // Field order of each WGSL uniform struct (all f32; padded to 16 bytes).
  const PACK={
    // Strengths: cleanup, deband, chroma, detail, antialias, then taps, quantize, selective and the fused temporal strength.
    spatial:u=>[u.cleanup,u.deband,u.chroma,u.detail,u.antialias,u.debandTaps,u.quantize?1:0,u.selective?1:0,u.temporal||0,0,0,0],
    // Params: output size.
    easu:(u,w,h)=>[w,h,0,0],
    // Params: resolution, strengths, color finish, halo limiter and flags (filterId, quality, luma, diagnostic).
    cas:u=>[u.iResolution[0],u.iResolution[1],u.sharpenFactor,u.brightness,u.contrast,u.saturation,u.shadows,u.deband,u.haloMargin,u.noiseFloor,u.filterId,u.qualityMode?1:0,u.lumaSharpen?1:0,u.diagnostic?1:0,0,0],
    // Params: output size, RCAS strength, halo limiter, color finish and flags.
    rcas:(u,w,h)=>[w,h,u.rcasStrength,u.haloMargin,u.noiseFloor,u.contrast,u.saturation,u.shadows,u.deband,u.diagnostic?1:0,u.lumaSharpen?1:0,0],
    // Params: output size, sharpness, edge threshold, color finish and diagnostic flag.
    sgsr:(u,w,h)=>[w,h,u.sharp,u.threshold,u.brightness,u.contrast,u.saturation,u.shadows,u.deband,u.diagnostic?1:0,0,0],
    // No parameters: one zeroed vec4.
    copy:()=>[0,0,0,0],
    // Temporal strength (0 without a valid history); AA amount.
    temporal:u=>[u.temporal,0,0,0],antialias:u=>[u.amount,0,0,0],
  };
  // Shader file and pipeline constants of each pass name used by framePlan.
  const SHADER={spatial:'spatial',easu:'easu',cas:'cas',casFiltered:'cas',rcas:'rcas',sgsr:'sgsr',copy:'copy',temporal:'temporal',antialias:'antialias'};
  const CONSTANTS={cas:{LIMIT:0},casFiltered:{LIMIT:1}};
  // Spatial variant: the same profile as the WebGL2 variants, as pipeline-overridable constants.
  function spatialConstants(p){const b=v=>v?1:0;return {FIXED:1,CLEANUP:b(p.cleanup),DEBAND:b(p.deband),CHROMA:b(p.chroma),DETAIL:b(p.detail),ANTIALIAS:b(p.antialias),TAPS:p.taps,QUANTIZE:b(p.quantize),SELECTIVE:b(p.selective)};}
  // WGSL files of each module after common.wgsl: the spatial filters are one function (spatial.wgsl) with a
  // fragment entry (texture source) and a compute entry (workgroup tile of the imported frame).
  // temporal and the spatial pass with fused Estabilidade (spatialTemporal) read the history too: multi.wgsl declares
  // bindings 3-6 of the 'multi' layout.
  const PARTS={spatial:['spatial','spatial-fs'],spatialCompute:['spatial','spatial-cs'],spatialTemporal:['multi','spatial','spatial-tfs'],temporal:['multi','temporal']};
  // Pipelines of the temporal path, [pass, layout kind, target format], built on first use (temporalReady).
  // The generic fused spatial pipeline (spatialTemporal, FIXED 0) is the one drawn until its variant compiles.
  const TEMPORAL=[['temporal','multi','rgba16float'],['spatialTemporal','multi','rgba16float',{FIXED:0}],
    ['antialias','tex','rgba8unorm'],['antialias','tex','rgba16float'],['copy','tex','rgba16float']];
  // WGSL source of a module: common.wgsl plus its parts, with source type and LOAD/SAMPLE for kind ext or tex.
  function wgsl(name,kind,format){let code=[globalThis.BxWgsl.common,...(PARTS[name]||[name]).map(p=>globalThis.BxWgsl[p])].join('\n');const ext=kind==='ext';
    if(format)code=code.replaceAll('OUT_FORMAT',format);
    return code.replaceAll('SRC_TYPE',ext?'texture_external':'texture_2d<f32>').replaceAll('LOAD(','loadSource(').replaceAll('SAMPLE(','sampleSource(')+
      (ext?'\nfn loadSource(c:vec2i)->vec4f{return textureLoad(source,c);}\nfn sampleSource(uv:vec2f)->vec4f{return textureSampleBaseClampToEdge(source,linearSampler,uv);}\n'
        :'\nfn loadSource(c:vec2i)->vec4f{return textureLoad(source,c,0);}\nfn sampleSource(uv:vec2f)->vec4f{return textureSampleLevel(source,linearSampler,uv,0.0);}\n');}
  // Whether source is a decoded frame (VideoFrame or <video>), imported as an external texture.
  const isFrame=s=>typeof VideoFrame!=='undefined'&&s instanceof VideoFrame||typeof HTMLVideoElement!=='undefined'&&s instanceof HTMLVideoElement;
  const SLOTS=16,PENDING=4;
  class GpuEngine {
    // Use create(): the device and the pipelines of the default frame are ready before the first frame.
    constructor(device,context,format,options){
      this.device=device;this.context=context;this.format=format;this.options=options;this.diagnostics=options.diagnostics||R.createDiagnostics();this.budget=this.newBudget();
      this.frames=0;this.previous=null;this.floatTargets=true;this.fenceTiming=false;this.gpuEstimate=null;this.targets={};this.pipelines=new Map();this.jobs=new Map();this.failedVariants=new Set();
      this.modules={};this.uniforms=new Map();this.failed=null;this.onfail=null;this.renderer='webgpu';this.rateBand=null;
      // flights: rendered frames ({at, done}) until the queue reports them done (busy(), audit 10.2.4 E1).
      this.flights=[];
      // Fused compute spatial pass for decoded frames (task 5), off unless options.compute: measured slower than
      // the copy pass + fragment spatial pass on the Adreno 825 (4.1 against 3.2 ms per 1280p frame in a burst)
      // and on the Iris Xe (2.55 against 2.15 ms), docs/spec4-webgpu.md.
      this.computeSpatial=options.compute===true;
      this.timestamps=device.features.has('timestamp-query');this.ext=this.timestamps?{}:null;this.pending=[];this.free=[];this.nextQuery=0;
      if(this.timestamps){this.querySet=device.createQuerySet({type:'timestamp',count:SLOTS*4});this.resolve=device.createBuffer({size:SLOTS*256,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});}
      const entry=(binding,resource)=>({binding,visibility:GPUShaderStage.FRAGMENT|GPUShaderStage.COMPUTE,...resource});
      const tex=b=>entry(b,{texture:{sampleType:'float'}});
      this.layouts={tex:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),tex(1),entry(2,{sampler:{type:'filtering'}})]}),
        ext:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),entry(1,{externalTexture:{}}),entry(2,{sampler:{type:'filtering'}})]}),
        // Temporal passes: the source plus up to four more textures (multi.wgsl).
        multi:device.createBindGroupLayout({entries:[entry(0,{buffer:{type:'uniform'}}),tex(1),entry(2,{sampler:{type:'filtering'}}),tex(3),tex(4),tex(5),tex(6)]})};
      this.pipelineLayouts={tex:device.createPipelineLayout({bindGroupLayouts:[this.layouts.tex]}),ext:device.createPipelineLayout({bindGroupLayouts:[this.layouts.ext]}),
        multi:device.createPipelineLayout({bindGroupLayouts:[this.layouts.multi]})};
      this.sampler=device.createSampler({magFilter:'linear',minFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'});
      this.dummy=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM});
      device.lost.then(info=>this.fail(t('Dispositivo WebGPU perdido: {0}',info.message||info.reason)));
      device.addEventListener('uncapturederror',e=>this.fail(t('Erro WebGPU: {0}',String(e.error?.message||e.error).slice(0,300))));
    }
    // A failure (device lost, validation error) stops this renderer for good; the owner falls back to WebGL2.
    fail(reason){if(this.failed)return;this.failed=reason;try{this.onfail?.(reason);}catch{}}
    // GPU budget whose degrade events are logged to the diagnostics.
    newBudget(){const b=R.createBudget();b.ondegrade=(reason,revision,step)=>this.diagnostics.event('degrade',{reason,revision,step});return b;}
    // Cached shader module of a WGSL module for this source kind and output format.
    module(name,kind,format){const key=name+'|'+kind+'|'+(format||'');return this.modules[key]??=this.device.createShaderModule({code:wgsl(name,kind,format)});}
    // Compute layout of the fused spatial pass: the imported frame in, a storage texture of this format out.
    computeLayout(format){const key='extc:'+format;if(!this.pipelineLayouts[key]){const v=GPUShaderStage.COMPUTE;
      this.layouts[key]=this.device.createBindGroupLayout({entries:[{binding:0,visibility:v,buffer:{type:'uniform'}},{binding:1,visibility:v,externalTexture:{}},{binding:2,visibility:v,sampler:{type:'filtering'}},{binding:3,visibility:v,storageTexture:{access:'write-only',format}}]});
      this.pipelineLayouts[key]=this.device.createPipelineLayout({bindGroupLayouts:[this.layouts[key]]});}return key;}
    // Compiles (once) the fused spatial compute pipeline for a format and constants; returns the shared promise.
    buildCompute(format,constants){const key=this.pipelineKey('spatialCompute','ext',format,constants);
      if(this.pipelines.has(key))return Promise.resolve(this.pipelines.get(key));let job=this.jobs.get(key);if(job)return job;
      const layout=this.pipelineLayouts[this.computeLayout(format)],module=this.module('spatialCompute','ext',format);
      job=this.device.createComputePipelineAsync({layout,compute:{module,entryPoint:'cs',constants}})
        .then(p=>{this.pipelines.set(key,p);this.jobs.delete(key);return p;},e=>{this.jobs.delete(key);this.failedVariants.add(key);throw e;});
      this.jobs.set(key,job);return job;}
    // That compute pipeline if compiled, else null (starting the build unless it failed before).
    readyCompute(format,constants){const key=this.pipelineKey('spatialCompute','ext',format,constants);const p=this.pipelines.get(key);if(p)return p;
      if(!this.failedVariants.has(key))this.buildCompute(format,constants).catch(e=>console.warn('[BxWebGPU] compute pipeline failed',key,e));return null;}
    // Compute pipeline of the spatial variant for these uniforms, or the generic one while it compiles.
    computePipeline(u,format){const c=spatialConstants(R.spatialProfile(u,'highp'));return this.readyCompute(format,c)||this.readyCompute(format,{FIXED:0});}
    // Pipeline for a pass, created asynchronously. ready() returns it or null while it compiles.
    pipelineKey(name,kind,format,constants){return [name,kind,format,JSON.stringify(constants||{})].join('|');}
    // Compiles (once) the render pipeline of a pass; returns the shared promise, failures go to failedVariants.
    build(name,kind,format,constants={}){const key=this.pipelineKey(name,kind,format,constants);
      if(this.pipelines.has(key))return Promise.resolve(this.pipelines.get(key));
      let job=this.jobs.get(key);if(job)return job;
      const module=this.module(SHADER[name]||name,kind);
      job=this.device.createRenderPipelineAsync({layout:this.pipelineLayouts[kind],vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}],constants},primitive:{topology:'triangle-list'}})
        .then(p=>{this.pipelines.set(key,p);this.jobs.delete(key);return p;},e=>{this.jobs.delete(key);this.failedVariants.add(key);throw e;});
      this.jobs.set(key,job);return job;}
    // The compiled pipeline of a pass, or null while it compiles (starting the build unless it failed before).
    ready(name,kind,format,constants={}){const key=this.pipelineKey(name,kind,format,constants);const p=this.pipelines.get(key);if(p)return p;
      if(!this.failedVariants.has(key))this.build(name,kind,format,constants).catch(e=>console.warn('[BxWebGPU] pipeline failed',key,e));return null;}
    // Spatial pipeline for these uniforms: the compiled variant once ready, the generic one meanwhile (generic: true).
    // With u.temporal the fused Estabilidade entry (spatial-tfs.wgsl, 'multi' layout with the history).
    spatialPipeline(u,format){const c=spatialConstants(R.spatialProfile(u,'highp')),[n,k]=u.temporal>0?['spatialTemporal','multi']:['spatial','tex'],p=this.ready(n,k,format,c);return {pipeline:p||this.ready(n,k,format,{FIXED:0}),variant:c,generic:!p};}
    // Pipelines of the default frame and, with options.settings, the spatial variant those settings use (audit F8).
    async warm(){const f=['rgba8unorm','rgba16float'],out=this.format,d=R.defaults,jobs=[];
      jobs.push(this.build('copy','ext','rgba8unorm'),this.build('copy','tex','rgba8unorm'),this.build('copy','tex',out));
      for(const t of f){jobs.push(this.build('spatial','tex',t,{FIXED:0}),this.build('easu','tex',t));}
      // The default frame: Spec 3 spatial variant, EASU, then casFiltered or SGSR on the canvas or a slot.
      const profile=spatialConstants(R.spatialProfile({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},'highp'));
      jobs.push(this.build('spatial','tex','rgba8unorm',profile));
      if(this.options.settings){const plan=R.framePlan(R.normalize(this.options.settings),this.budget,1920,1080,1920,1080,true);
        // With Estabilidade the spatial pass is the fused entry writing the float history.
        if(plan.spatial)jobs.push(plan.temporal>0?this.build('spatialTemporal','multi','rgba16float',spatialConstants(R.spatialProfile(plan.spatial,'highp'))):this.build('spatial','tex',plan.quality?'rgba16float':'rgba8unorm',spatialConstants(R.spatialProfile(plan.spatial,'highp'))));}
      if(this.computeSpatial)jobs.push(this.warmCompute());
      for(const t of new Set([out,'rgba8unorm']))for(const n of ['casFiltered','cas','sgsr','rcas'])jobs.push(this.build(n,'tex',t,CONSTANTS[n]));
      await Promise.all(jobs);}
    // Compute pipelines of the fused spatial pass: the generic ones and the default variant.
    warmCompute(){const d=R.defaults,profile=spatialConstants(R.spatialProfile({cleanup:d.cleanup,deband:d.deband,chroma:d.chroma,detail:d.detail,antialias:d.antialias,debandTaps:4,quantize:true,selective:d.spatialMode==='selective'},'highp'));
      return Promise.all([this.buildCompute('rgba8unorm',{FIXED:0}),this.buildCompute('rgba16float',{FIXED:0}),this.buildCompute('rgba8unorm',profile)]);}
    // New texture for render, sampling, storage and copies; fp: rgba16float, else rgba8unorm.
    texture(w,h,fp){return this.device.createTexture({size:[w,h],format:fp?'rgba16float':'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});}
    // Named intermediate texture of this size and precision, reallocated only when either changes.
    target(name,w,h,fp=false){this.usedTargets?.add(name);let t=this.targets[name];if(t&&t.w===w&&t.h===h&&t.fp===fp)return t;
      this.diagnostics.event('target',{name,w,h,bytes:w*h*(fp?8:4),realloc:!!t});
      t?.texture.destroy();t={w,h,fp,format:fp?'rgba16float':'rgba8unorm'};t.texture=this.texture(w,h,fp);t.view=t.texture.createView();this.targets[name]=t;return t;}
    // Uniform buffer for key (grown when needed), filled with values as f32.
    uniform(key,values){let b=this.uniforms.get(key);const size=Math.ceil(values.length/4)*16;
      if(!b||b.size<size){b?.destroy();b=this.device.createBuffer({size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});this.uniforms.set(key,b);}
      const data=new Float32Array(size/4);data.set(values);this.device.queue.writeBuffer(b,0,data);return b;}
    // Bind group for layout kind: uniforms (or a dummy), the source resource and the linear sampler.
    bind(kind,buffer,resource){return this.device.createBindGroup({layout:this.layouts[kind],entries:[{binding:0,resource:{buffer:buffer||this.dummy}},{binding:1,resource},{binding:2,resource:this.sampler}]});}
    // Bind group of the 'multi' layout: views[0] is the source, views[1..4] t1..t4 (unused ones repeat the source).
    bindMulti(buffer,views){const entries=[{binding:0,resource:{buffer:buffer||this.dummy}},{binding:1,resource:views[0]},{binding:2,resource:this.sampler}];
      for(let i=1;i<=4;i++)entries.push({binding:i+2,resource:views[i]||views[0]});return this.device.createBindGroup({layout:this.layouts.multi,entries});}
    // Whether the temporal pipelines are compiled (fused: only the fused spatial entry; false: only the separate pass;
    // undefined: both); the first call starts their builds (audit 10.2.4: until then the frames that need them stay in
    // WebGL2, so none is lost while they compile).
    temporalReady(fused){let ok=true;for(const [name,kind,format,constants] of TEMPORAL)if((name==='temporal'&&fused)||(name==='spatialTemporal'&&fused===false))continue;else if(!this.ready(name,kind,format,constants))ok=false;return ok;}
    // Records one full-screen pass. ts: {begin,end} query indices of the frame's first or last pass.
    pass(encoder,pipeline,group,view,ts){const d={colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]};
      if(ts&&(ts.begin!=null||ts.end!=null)){d.timestampWrites={querySet:this.querySet};if(ts.begin!=null)d.timestampWrites.beginningOfPassWriteIndex=ts.begin;if(ts.end!=null)d.timestampWrites.endOfPassWriteIndex=ts.end;}
      const p=encoder.beginRenderPass(d);p.setPipeline(pipeline);p.setBindGroup(0,group);p.draw(3);p.end();}
    // Encodes a list of passes; the first one writes the begin timestamp and the last one the end.
    encode(encoder,passes,q){passes.forEach((p,i)=>{const ts=q!=null&&{begin:i===0?q:null,end:i===passes.length-1?q+1:null};
      if(!p.dispatch){this.pass(encoder,p.pipeline,p.group,p.view,ts);return;}
      const d={};if(ts&&(ts.begin!=null||ts.end!=null)){d.timestampWrites={querySet:this.querySet};if(ts.begin!=null)d.timestampWrites.beginningOfPassWriteIndex=ts.begin;if(ts.end!=null)d.timestampWrites.endOfPassWriteIndex=ts.end;}
      const c=encoder.beginComputePass(d);c.setPipeline(p.pipeline);c.setBindGroup(0,p.group);c.dispatchWorkgroups(...p.dispatch);c.end();});}
    // Frame import. A decoded frame (VideoFrame, <video>) is imported without a copy (importExternalTexture)
    // and converted to RGB once, by the copy pass into the RGBA8 input: reading the external texture in every
    // tap of the spatial pass converts YUV again each time and costs more (docs/spec4-webgpu.md). Other
    // sources (canvas, ImageBitmap: tests) are copied by the queue.
    // trace (measurement only): 'import' is the external-texture copy pass, 'upload' the queue copy.
    importFrame(source,w,h,passes,trace=null,name='input'){const input=this.target(name,w,h);
      if(isFrame(source)){const ext=this.device.importExternalTexture({source});const p=this.ready('copy','ext','rgba8unorm');if(!p)return null;
        passes.push({pipeline:p,group:this.bind('ext',null,ext),view:input.view});trace?.push('import');}
      else{this.device.queue.copyExternalImageToTexture({source},{texture:input.texture},[w,h]);trace?.push('upload');}
      return input;}
    // The last pass of a frame: its pipeline for a target format and its uniform values.
    finalPass(f,format){const name=f.name,p=this.ready(name,'tex',format,CONSTANTS[name]);return p;}
    // Packed uniform values of the frame's last pass for output size w x h.
    finalValues(f,w,h){return PACK[SHADER[f.name]]({...f.uniforms,filterId:f.filterId},w,h);}
    // Fresh budget when the GPU limit in use changes (setting or rate band), as in the WebGL2 engine.
    applyLimit(setting){const limit=R.gpuLimit(setting,this.rateBand);if(this.budget.limitMs!==limit){this.resetBudget();this.budget.limitMs=limit;}}
    // Output size after the GPU budget's reduction; also reconfigures the budget and reads finished timings.
    outputSize(w,h,settings){
      this.applyLimit(settings.gpuBudget);
      this.budget.configure(settings,h);this.poll();
      return R.outputSize(w,h,this.budget.outputFor(settings));
    }
    // Whether this renderer draws a frame with these settings: not neural restoration (WebGL2 only), nor temporal
    // until its pipelines are compiled.
    supports(rawSettings,w,h,outW,outH){const s=R.normalize(rawSettings),plan=R.framePlan(s,this.budget,w,h,outW,outH,true);return R.rendererSupports(plan)&&(!(plan.temporal>0)||this.temporalReady(!!plan.spatial));}
    // First timestamp query index of a free slot, or null without timestamps or with 4 frames pending.
    nextQueries(){if(!this.timestamps||this.pending.length>=PENDING)return null;const q=(this.nextQuery%SLOTS)*4;this.nextQuery++;return q;}
    // Copies the frame's timestamps (begin/end of render, and of present when deferred) to a mappable buffer.
    collect(encoder,item){if(!item)return;const n=item.parts*2,read=this.free.pop()||this.device.createBuffer({size:32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      // Resolve offsets must be multiples of 256: one 256-byte block per frame slot.
      const at=item.q/4*256;encoder.resolveQuerySet(this.querySet,item.q,n,this.resolve,at);encoder.copyBufferToBuffer(this.resolve,at,read,0,n*8);item.read=read;this.pending.push(item);}
    // Reads the frame's timestamps asynchronously into item.ms (GPU time in ms, null on failure).
    mapPending(item){item.read.mapAsync(GPUMapMode.READ).then(()=>{const v=new BigUint64Array(item.read.getMappedRange());let ns=0;for(let i=0;i<item.parts;i++)ns+=Number(v[i*2+1]-v[i*2]);item.read.unmap();
        item.ms=ns/1e6;item.done=true;this.free.push(item.read);},()=>{item.done=true;item.ms=null;});}
    // Monotonic clock of the in-flight ages.
    now(){return performance.now();}
    // Records a submitted frame until onSubmittedWorkDone settles (resolved or rejected, as on a lost device).
    track(){const f={at:this.now(),done:false},done=()=>{f.done=true;};this.flights.push(f);this.device.queue.onSubmittedWorkDone().then(done,done);}
    // Frames still on the GPU, sent under FLIGHT_TIMEOUT_MS ago (a wait that never settles stops counting).
    get inFlight(){const now=this.now();this.flights=this.flights.filter(f=>!f.done&&now-f.at<R.FLIGHT_TIMEOUT_MS);return this.flights.length;}
    // True with BxRestoration.MAX_IN_FLIGHT frames still on the GPU: the caller skips the next one instead of queuing it.
    busy(){return !this.failed&&this.inFlight>=R.MAX_IN_FLIGHT;}
    // Feeds finished GPU timings, in order, to the budget and diagnostics when still of the current revision.
    poll(){while(this.pending.length&&this.pending[0].done){const item=this.pending.shift();
      if(item.ms!=null&&item.ms>=0&&item.revision===this.budget.revision){this.budget.sample(item.ms,item.mode);this.diagnostics.sample(item.segment,item.ms,'timestamp');}}}
    // Draws one frame per BxRestoration.framePlan to the canvas or a named slot; false when it cannot (yet).
    render(source,outW,outH,rawSettings,time,diagnostic=false,outputTarget=null,deferFinal=false){
      if(this.failed)return false;
      const s=R.normalize(rawSettings),w=source.videoWidth||source.displayWidth||source.width,h=source.videoHeight||source.displayHeight||source.height;
      if(!w||!h)return false;
      this.applyLimit(s.gpuBudget);
      this.budget.configure(s,h);this.poll();
      const plan=R.framePlan(s,this.budget,w,h,outW,outH,this.floatTargets,diagnostic);
      if(!R.rendererSupports(plan))return false;
      this.effective=R.planEffective(plan,s,this.budget);
      const revision=this.budget.revision,segment=this.diagnostics.active?this.diagnostics.frame(R.segmentConfig(s,this.budget,w,h,outW,outH,revision,diagnostic,this.floatTargets,'webgpu'),performance.now()):null;
      // trace: the pass names of this frame for the measurement (same vocabulary as WebGL2), only while recording.
      this.usedTargets=new Set();const passes=[],trace=segment?[]:null;
      try{
        // A decoded frame with spatial filters: the fused compute pass reads it directly (no input copy).
        let input=null,src=null;
        const temporal=plan.temporal>0;
        if(plan.spatial&&this.computeSpatial&&isFrame(source)&&!temporal){const t=this.target('spatial',w,h,plan.quality),p=this.computePipeline(plan.spatial,t.format);
          if(p){const ext=this.device.importExternalTexture({source}),layout=this.layouts[this.computeLayout(t.format)];
            const group=this.device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:this.uniform('spatial',PACK.spatial(plan.spatial))}},{binding:1,resource:ext},{binding:2,resource:this.sampler},{binding:3,resource:t.view}]});
            passes.push({pipeline:p,group,dispatch:[Math.ceil(w/32),Math.ceil(h/32)]});src=t;trace?.push('spatialCompute');}}
        if(!src){input=this.importFrame(source,w,h,passes,trace);if(!input)return false;src=input;}
        // The history only advances once the frame is submitted (a later pipeline may still be compiling).
        const valid=temporal&&R.historyValid(this.previous,time,w,h);let nextHistory=null;
        if(plan.spatial&&src===input){
          // Fused Estabilidade as in WebGL2: the spatial pass reads the history and writes the other history target.
          const index=(this.historyIndex||0)^1,u=temporal?{...plan.spatial,temporal:valid?plan.spatial.temporal:0}:plan.spatial;
          const t=temporal?this.target('history'+index,w,h,true):this.target('spatial',w,h,plan.quality),{pipeline,generic}=this.spatialPipeline(plan.spatial,t.format);if(!pipeline)return false;
          const uniforms=this.uniform('spatial',PACK.spatial(u));
          passes.push({pipeline,group:temporal?this.bindMulti(uniforms,[src.view,this.target('history'+(index^1),w,h,true).view]):this.bind('tex',uniforms,src.view),view:t.view});src=t;
          if(temporal)nextHistory=index;
          trace?.push(generic?'spatial':'spatial@'+R.spatialKey(R.spatialProfile(plan.spatial,'highp')));}
        // Without spatial filters, the separate zero-vector pass (ping-pong, rgba16float).
        else if(temporal){const index=(this.historyIndex||0)^1,p=this.ready('temporal','multi','rgba16float');if(!p)return false;
          const history=this.target('history'+(index^1),w,h,true),out=this.target('history'+index,w,h,true);
          passes.push({pipeline:p,group:this.bindMulti(this.uniform('temporal',PACK.temporal({temporal:valid?plan.temporal:0})),[src.view,history.view]),view:out.view});
          src=out;nextHistory=index;trace?.push('temporal');}
        if(plan.antialias>0){const t=this.target('aa',w,h,plan.quality),p=this.ready('antialias','tex',t.format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('antialias',PACK.antialias({amount:plan.antialias})),src.view),view:t.view});src=t;trace?.push('antialias');}
        if(plan.scaler==='easu'){const t=this.target('scaled',outW,outH,plan.quality),p=this.ready('easu','tex',t.format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('easu',PACK.easu(null,outW,outH)),src.view),view:t.view});src=t;trace?.push('easu');}
        const final=plan.final,q=this.nextQueries();
        const item=q==null?null:{q,parts:1,mode:s.mode,revision,segment};
        const encoder=this.device.createCommandEncoder();
        if(outputTarget&&deferFinal){
          const old=this.targets[outputTarget];if(old)this.flushSlot(old);
          // The history and the inputs are read again by the next frame: never handed to a slot.
          const owner=src===input?null:Object.keys(this.targets).find(k=>this.targets[k]===src&&!k.startsWith('paced')&&!k.startsWith('history')&&!k.startsWith('input'));
          let slot;
          if(owner){slot=src;this.targets[outputTarget]=slot;if(old)this.targets[owner]=old;else delete this.targets[owner];this.usedTargets.add(outputTarget);}
          else{slot=this.target(outputTarget,w,h,src!==input);const p=this.ready('copy','tex',slot.format);if(!p)return false;passes.push({pipeline:p,group:this.bind('tex',null,src.view),view:slot.view});trace?.push('copy');}
          slot.final={...final,w:outW,h:outH};slot.pendingQuery=item;
          if(passes.length)this.encode(encoder,passes,item?.q);else if(item)item.empty=true;
          trace?.push(final.name+(final.filterId?'#'+final.filterId:'')+'@present');
        }else{
          const t=outputTarget?this.target(outputTarget,outW,outH):null,format=t?t.format:this.format,p=this.finalPass(final,format);if(!p)return false;
          passes.push({pipeline:p,group:this.bind('tex',this.uniform('final:'+(outputTarget||''),this.finalValues(final,outW,outH)),src.view),view:t?t.view:this.canvasView()});
          this.encode(encoder,passes,item?.q);this.collect(encoder,item);trace?.push(final.name+(final.filterId?'#'+final.filterId:''));
        }
        this.device.queue.submit([encoder.finish()]);this.track();if(item?.read)this.mapPending(item);
        if(nextHistory!==null)this.historyIndex=nextHistory;this.previous=temporal?{time,w,h}:null;
        if(segment)this.diagnostics.passes(segment,trace.join(','),final);
        // Audit C09: the frame's ticket, closed by present() or a discarded slot when deferred or paced.
        const ticket=segment?this.diagnostics.rendered(segment,!!(outputTarget&&deferFinal),!outputTarget):null;
        if(outputTarget){const t=this.targets[outputTarget];if(t)t.ticket=ticket;}else this.lastPresented=ticket;
        this.frames++;return true;
      }finally{
        for(const [name,t] of Object.entries(this.targets))if(!this.usedTargets.has(name)&&!name.startsWith('paced')){t.texture.destroy();delete this.targets[name];}
        this.usedTargets=null;
      }
    }
    // View of the canvas texture for this task, kept for read('canvas').
    canvasView(){this.canvasTexture=this.context.getCurrentTexture();return this.canvasTexture.createView();}
    // A slot leaving the pacer without being presented: its render() time still counts.
    flushSlot(t){const item=t.pendingQuery;t.pendingQuery=null;t.final=null;this.diagnostics.discarded(t.ticket);t.ticket=null;
      if(item&&!item.empty){const e=this.device.createCommandEncoder();this.collect(e,item);this.device.queue.submit([e.finish()]);this.mapPending(item);}}
    // Shows a frame stored by render(...,outputTarget): the deferred last pass, or a copy, on the canvas.
    present(name){const t=this.targets[name];if(!t||this.failed)return false;
      const encoder=this.device.createCommandEncoder(),view=this.canvasView();
      if(t.final){let item=t.pendingQuery;t.pendingQuery=null;const p=this.finalPass(t.final,this.format);if(!p)return false;
        const group=this.bind('tex',this.uniform('present',this.finalValues(t.final,t.final.w,t.final.h)),t.view);
        // The render() passes wrote queries q, q+1; this pass writes q+2, q+3 (or q, q+1 when render() drew nothing).
        let q=null;if(item){if(item.empty){item.empty=false;q=item.q;}else{q=item.q+2;item.parts=2;}}
        this.pass(encoder,p,group,view,q!=null&&{begin:q,end:q+1});this.collect(encoder,item);
        this.device.queue.submit([encoder.finish()]);if(item?.read)this.mapPending(item);}
      else{const p=this.ready('copy','tex',this.format);if(!p)return false;this.pass(encoder,p,this.bind('tex',null,t.view),view);this.device.queue.submit([encoder.finish()]);}
      this.diagnostics.presented(t.ticket);this.lastPresented=t.ticket;return true;}
    // Pixels of a target or of the canvas texture of this task, as WebGL2's readPixels would return them
    // (RGBA, bottom row first): for regression tests and benches.
    async read(name){const t=name==='canvas'?{texture:this.canvasTexture,w:this.canvasTexture.width,h:this.canvasTexture.height,format:this.format}:this.targets[name];
      const w=t.w,h=t.h,fp=t.format==='rgba16float',bpp=fp?8:4,row=Math.ceil(w*bpp/256)*256,buf=this.device.createBuffer({size:row*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const e=this.device.createCommandEncoder();e.copyTextureToBuffer({texture:t.texture},{buffer:buf,bytesPerRow:row},[w,h]);this.device.queue.submit([e.finish()]);
      await buf.mapAsync(GPUMapMode.READ);const src=new Uint8Array(buf.getMappedRange()),out=new Uint8Array(w*h*4),bgra=t.format==='bgra8unorm';
      if(fp){const half=new Uint16Array(buf.getMappedRange());const f16=x=>{const s=x&0x8000?-1:1,e=(x>>10)&31,m=x&1023;return s*(e?Math.pow(2,e-15)*(1+m/1024):Math.pow(2,-14)*m/1024);};
        for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<4;c++)out[((h-1-y)*w+x)*4+c]=Math.round(Math.min(1,Math.max(0,f16(half[(y*row/2)+x*4+c])))*255);}
      else for(let y=0;y<h;y++){const a=src.subarray(y*row,y*row+w*4),o=(h-1-y)*w*4;out.set(a,o);if(bgra)for(let x=0;x<w;x++){const i=o+x*4,r=out[i];out[i]=out[i+2];out[i+2]=r;}}
      buf.unmap();buf.destroy();return out;}
    // Drops the paced slots.
    releasePaced(){for(const [name,t] of Object.entries(this.targets))if(name.startsWith('paced')){
      t.pendingQuery=null;this.diagnostics.discarded(t.ticket);t.texture.destroy();delete this.targets[name];}}
    // Clears the previous frame (temporal history).
    resetHistory(){this.previous=null;}
    // New GPU budget: drops pending timings and the history.
    resetBudget(){for(const t of Object.values(this.targets))t.pendingQuery=null;this.pending=[];this.budget=this.newBudget();this.resetHistory();}
    // Frees every texture and buffer and the device, and unconfigures the canvas.
    destroy(){for(const t of Object.values(this.targets))t.texture.destroy();this.targets={};for(const b of this.uniforms.values())b.destroy();this.uniforms.clear();
      this.querySet?.destroy();this.resolve?.destroy();this.dummy?.destroy();this.onfail=null;try{this.context.unconfigure();}catch{}this.device.destroy();}
  }
  // {vendor, architecture, description} of an adapter: the key of BxRestoration.AUTO_WEBGPU and the measurement's renderer.
  const info=adapter=>adapter.info?{vendor:adapter.info.vendor,architecture:adapter.info.architecture,description:adapter.info.description}:{};
  // Adapter info without a device or pipelines (the 'auto' probe); null without WebGPU or an adapter.
  async function probe(options={}){if(!navigator.gpu)return null;const adapter=await navigator.gpu.requestAdapter({powerPreference:options.powerPreference||'high-performance'});return adapter?info(adapter):null;}
  // Adapter, device (with timestamp-query when offered) and the pipelines of the default frame, before any
  // frame is drawn: creating a pipeline can take close to a second on the Adreno 825.
  async function create(canvas,options={}){
    // unavailable: no WebGPU here (no API, adapter or device), as opposed to a failure of this renderer.
    const unavailable=m=>Object.assign(new Error(m),{unavailable:true});
    if(!navigator.gpu)throw unavailable(t('WebGPU indisponível'));
    const adapter=await navigator.gpu.requestAdapter({powerPreference:options.powerPreference||'high-performance'});if(!adapter)throw unavailable(t('Sem adaptador WebGPU'));
    const requiredFeatures=['timestamp-query'].filter(f=>adapter.features.has(f)&&options.timestamps!==false);
    let device;try{device=await adapter.requestDevice({requiredFeatures});}catch(e){throw unavailable(t('Sem dispositivo WebGPU: {0}',e.message||e));}
    const context=canvas.getContext('webgpu');if(!context){device.destroy();throw new Error(t('Canvas sem contexto WebGPU'));}
    const format=options.format||navigator.gpu.getPreferredCanvasFormat();
    context.configure({device,format,alphaMode:'opaque',usage:GPUTextureUsage.RENDER_ATTACHMENT|(options.readable?GPUTextureUsage.COPY_SRC:0)});
    const engine=new GpuEngine(device,context,format,options);engine.adapter=info(adapter);
    const t0=performance.now();try{await engine.warm();}catch(e){engine.destroy();throw e;}engine.warmMs=performance.now()-t0;
    if(engine.failed){const r=engine.failed;engine.destroy();throw new Error(r);}
    return engine;
  }
  globalThis.BxWebGPU={create,probe,GpuEngine,spatialConstants,supported:()=>!!globalThis.navigator?.gpu};
})();
