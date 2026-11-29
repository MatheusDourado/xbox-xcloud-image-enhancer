// WGSL port of src/shaders/temporal.glsl (zero-vector Estabilidade), GL frame: source = this frame, t1 = the history.
struct Params {temporal:f32, pad0:f32, pad1:f32, pad2:f32};
@group(0) @binding(0) var<uniform> u:Params;
// Rec.709 luma of c.
fn lumT(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}
// History texel at GL pixel p (row flipped to read it).
fn historyAt(p:vec2i)->vec3f{let s=vec2i(textureDimensions(t1));return textureLoad(t1,vec2i(p.x,s.y-1-p.y),0).rgb;}
// Outputs the source blended with the history (weight up to 0.9 where still), clamped to the cross neighborhood.
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 let size=vec2f(sourceSize());let fc=fragGL(position,size.y);let uv=fc/size;let h=.5/size;let p=vec2i(floor(fc));
 let c=fetchGL(p).rgb;var old=historyAt(p);
 let w=fetchGL(p-vec2i(1,0)).rgb;let e=fetchGL(p+vec2i(1,0)).rgb;let s=fetchGL(p-vec2i(0,1)).rgb;let n=fetchGL(p+vec2i(0,1)).rgb;
 let lo=min(c,min(min(w,e),min(s,n)));let hi=max(c,max(max(w,e),max(s,n)));
 // Local mean change above the noise level (4 bilinear taps = 3x3 tent): motion, a cut or a lighting change.
 let cm=sampleGL(uv+h).rgb+sampleGL(uv-h).rgb+sampleGL(uv+vec2f(h.x,-h.y)).rgb+sampleGL(uv+vec2f(-h.x,h.y)).rgb;
 let hm=sampleTexGL(t1,uv+h).rgb+sampleTexGL(t1,uv-h).rgb+sampleTexGL(t1,uv+vec2f(h.x,-h.y)).rgb+sampleTexGL(t1,uv+vec2f(-h.x,h.y)).rgb;
 let change=abs(lumT(cm-hm))*.25;
 let weight=.9*(1.-smoothstep(2./255.,6./255.,change))*(1.-smoothstep(.012,.03,abs(lumT(old-c))));
 // Neighborhood clamp: old edges do not become trails or invented textures.
 old=clamp(old,lo-vec3f(.004),hi+vec3f(.004));
 return vec4f(mix(c,old,u.temporal*weight),1.);}
