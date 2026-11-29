// WGSL port of src/shaders/temporal.glsl, GL frame: source = this frame, t1 = the history, t2 = the motion field
// (read with GL_NEAREST, as WebGL2 sets on that target).
struct Params {temporal:f32, pad0:f32, pad1:f32, pad2:f32};
@group(0) @binding(0) var<uniform> u:Params;
// Outputs the source blended with the motion-compensated history, clamped to the 3x3 neighborhood.
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 let size=vec2f(sourceSize());let uv=fragGL(position,size.y)/size;
 let c=sampleGL(uv).rgb;var lo=c;var hi=c;
 for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){let n=sampleGL(uv+vec2f(f32(x),f32(y))/size).rgb;lo=min(lo,n);hi=max(hi,n);}}
 let field=nearestTexGL(t2,uv).rgb;
 let offset=(round(field.xy*255.)-128.)*.5;let prevUV=uv+offset/size;
 var old=sampleTexGL(t1,prevUV).rgb;
 let disagreement=max(max(abs(old.r-c.r),abs(old.g-c.g)),abs(old.b-c.b));
 var confidence=field.z*(1.-smoothstep(.02,.08,disagreement));
 if(any(prevUV<vec2f(0))||any(prevUV>vec2f(1))){confidence=0.;}
 // Neighborhood clamp: old edges do not become trails or invented textures.
 old=clamp(old,lo-vec3f(.004),hi+vec3f(.004));
 return vec4f(mix(c,old,u.temporal*confidence*.35),1.);}
