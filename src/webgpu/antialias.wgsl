// WGSL port of src/shaders/antialias.glsl, GL frame: the separate AA pass after temporal.
struct Params {amount:f32, pad0:f32, pad1:f32, pad2:f32};
@group(0) @binding(0) var<uniform> u:Params;
// Rec.709 luma of c.
fn luminance(c:vec3f)->f32{return dot(c,vec3f(.2126,.7152,.0722));}
// Outputs the source with high-contrast diagonal edges blended along the edge, weighted by amount.
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 let stepSize=1./vec2f(sourceSize());let uv=fragGL(position,f32(sourceSize().y))*stepSize;
 let center=sampleGL(uv).rgb;
 let nw=luminance(sampleGL(uv+vec2f(-1,1)*stepSize).rgb);let ne=luminance(sampleGL(uv+vec2f(1,1)*stepSize).rgb);
 let sw=luminance(sampleGL(uv+vec2f(-1,-1)*stepSize).rgb);let se=luminance(sampleGL(uv+vec2f(1,-1)*stepSize).rgb);
 let mid=luminance(center);let lo=min(mid,min(min(nw,ne),min(sw,se)));let hi=max(mid,max(max(nw,ne),max(sw,se)));
 let contrast=hi-lo;
 // Edge tangent: the diagonal gradient turned 90 degrees, so both samples lie along the edge.
 var direction=vec2f(-(nw+ne-sw-se),ne+se-nw-sw);
 let major=max(abs(direction.x),abs(direction.y));
 let diagonal=min(abs(direction.x),abs(direction.y))/max(major,.00001);
 let weight=u.amount*smoothstep(.04,.15,contrast)*smoothstep(.05,.35,diagonal);
 if(weight<=0.){return vec4f(center,1);}
 direction=direction/max(major,.00001)*stepSize;
 var smoothColor=(sampleGL(uv-direction*.5).rgb+sampleGL(uv+direction*.5).rgb)*.5;
 // Clamp to the observed neighborhood: no new ringing.
 let smoothLum=luminance(smoothColor);
 if(smoothLum<lo||smoothLum>hi){smoothColor=center;}
 return vec4f(mix(center,smoothColor,weight),1);}
