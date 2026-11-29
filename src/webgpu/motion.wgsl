// WGSL port of src/shaders/motion.glsl (audits C06, C07), GL frame. source/t1: quarter-size raw frame and the previous
// one; t2: the 1x1 scene-cut value; t3/t4: the raw frame and the previous raw frame at full size (multi.wgsl).
struct Params {outputSize:vec2f, validHistory:f32, pad:f32};
@group(0) @binding(0) var<uniform> u:Params;
var<private> lowLuma:array<f32,5>;
var<private> fullLuma:array<f32,5>;
// Rec.709 luma of c.
fn lum(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}
// Tap i of the 5-tap cross: center, +x, -x, +y, -y.
fn crossTap(i:i32)->vec2f{var c=array<vec2f,5>(vec2f(0),vec2f(1,0),vec2f(-1,0),vec2f(0,1),vec2f(0,-1));return c[i];}
// GLSL mod (x - y * floor(x / y)); WGSL % truncates, which differs for negative candidates.
fn glslMod(x:vec2f,y:f32)->vec2f{return x-y*floor(x/y);}
// Mean abs luma error of the 5-tap cross at candidate (quarter-size frames); tiny bias favors short vectors.
fn matchingError(uv:vec2f,candidate:vec2f,stepSize:vec2f)->f32{var error=0.;
 for(var i=0;i<5;i++){error+=abs(lowLuma[i]-lum(sampleTexGL(t1,uv+(crossTap(i)+candidate)*stepSize).rgb))*.2;}
 return error+length(candidate)*.00001;}
// Mean abs luma error of the wide 5-tap cross (3 px arms) at offset, in full-size pixels.
fn fineError(uv:vec2f,offset:vec2f)->f32{let size=sizeOf(t3);var error=0.;
 for(var i=0;i<5;i++){error+=abs(fullLuma[i]-lum(sampleTexGL(t4,uv+(crossTap(i)*3.+offset)/size).rgb))*.2;}
 return error;}
// Outputs the motion field: xy = vector in half source pixels (128 = zero), z = confidence; zero after a cut.
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 if(u.validHistory<.5||sampleTexGL(t2,vec2f(.5)).r>.12){return vec4f(vec2f(128./255.),0,1);}
 let uv=fragGL(position,u.outputSize.y)/u.outputSize;let stepSize=1./vec2f(sourceSize());
 for(var i=0;i<5;i++){lowLuma[i]=lum(sampleGL(uv+crossTap(i)*stepSize).rgb);fullLuma[i]=lum(sampleTexGL(t3,uv+crossTap(i)*3./sizeOf(t3)).rgb);}
 var best=10.;var second=10.;var offset=vec2f(0);
 // The fine local search, then coarse offsets up to 32 source pixels.
 for(var stage=0;stage<2;stage++){for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){
  if(stage==1&&x==0&&y==0){continue;}
  let candidate=vec2f(f32(x),f32(y))*select(4.,1.,stage==0);let error=matchingError(uv,candidate,stepSize);
  if(error<best){second=best;best=error;offset=candidate;}else{second=min(second,error);}}}}
 let coarse=offset;
 // Refine only a winning coarse vector (at most 40 px).
 if(any(abs(coarse)>vec2f(2))){for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){
  let candidate=coarse+vec2f(f32(x),f32(y));
  if(all(abs(candidate)<=vec2f(2))||all(abs(glslMod(candidate,4.))<vec2f(.001))){continue;}
  let error=matchingError(uv,candidate,stepSize);
  if(error<best){second=best;best=error;offset=candidate;}else{second=min(second,error);}}}}
 let coarseConfidence=smoothstep(.0002,.004,second-best);
 // Fine refinement at the motion-field resolution, with the real size ratio (odd sizes are not exactly 4:1).
 let fullSize=sizeOf(t3);var center=offset*fullSize/vec2f(sourceSize());var fine=center;
 var fineBest=10.;var fineSecond=10.;
 for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){let candidate=center+vec2f(f32(x),f32(y));let error=fineError(uv,candidate);
  if(error<fineBest){fineSecond=fineBest;fineBest=error;fine=candidate;}else{fineSecond=min(fineSecond,error);}}}
 let confidence=(1.-smoothstep(.008,.045,fineBest))*max(coarseConfidence,smoothstep(.0002,.004,fineSecond-fineBest));
 center=fine;
 for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){if(x==0&&y==0){continue;}
  let candidate=center+vec2f(f32(x),f32(y))*.5;let error=fineError(uv,candidate);if(error<fineBest){fineBest=error;fine=candidate;}}}
 // Exact half-pixel encoding in RGBA8, including zero (128).
 return vec4f((clamp(round(fine*2.),vec2f(-128),vec2f(127))+128.)/255.,confidence,1.);}
