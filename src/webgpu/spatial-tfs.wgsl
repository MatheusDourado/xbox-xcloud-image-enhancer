// Fragment entry of the spatial pass with fused Estabilidade (spatial.glsl, SPATIAL_TEMPORAL), after multi.wgsl and
// spatial.wgsl: t1 = the history (previous output of this pass, GL frame).
fn at(p:vec2f)->vec3f{return fetchGL(vec2i(p)).rgb;}
// Bilinear sample of the source at uv in the GL frame.
fn tex(uv:vec2f)->vec3f{return sampleGL(uv).rgb;}
// Outputs the spatial-filtered color blended with the history at this pixel (zero vector, as spatial.glsl).
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 let size=vec2f(sourceSize());let fc=fragGL(position,size.y);var result=spatial(fc,size).rgb;
 if(u.temporal>0.){
  let quantize=select(u.quantize>.5,QUANTIZE,FIXED);
  // Same input as the former separate pass: the 8-bit spatial target rounded the result.
  if(quantize){result=floor(result*255.+.5)/255.;}
  let p=floor(fc);let uv=(p+.5)/size;let h=.5/size;let q=vec2i(p);let s1=vec2i(textureDimensions(t1));
  let old0=textureLoad(t1,vec2i(q.x,s1.y-1-q.y),0).rgb;
  let c=at(p);let w=at(p-vec2f(1,0));let e=at(p+vec2f(1,0));let s=at(p-vec2f(0,1));let n=at(p+vec2f(0,1));
  let cm=tex(uv+h)+tex(uv-h)+tex(uv+vec2f(h.x,-h.y))+tex(uv+vec2f(-h.x,h.y));
  let hm=sampleTexGL(t1,uv+h).rgb+sampleTexGL(t1,uv-h).rgb+sampleTexGL(t1,uv+vec2f(h.x,-h.y)).rgb+sampleTexGL(t1,uv+vec2f(-h.x,h.y)).rgb;
  let change=abs(lum(cm-hm))*.25;
  let weight=.9*(1.-smoothstep(2./255.,6./255.,change))*(1.-smoothstep(.012,.03,abs(lum(old0-result))));
  let lo=min(min(min(c,w),min(e,s)),min(n,result));let hi=max(max(max(c,w),max(e,s)),max(n,result));
  result=mix(result,clamp(old0,lo-vec3f(.004),hi+vec3f(.004)),u.temporal*weight);
 }
 return vec4f(clamp(result,vec3f(0),vec3f(1)),1.);}
