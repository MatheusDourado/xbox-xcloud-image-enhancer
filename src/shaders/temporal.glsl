#version 300 es
// Zero-vector Estabilidade (docs/superpowers/specs/2026-11-29-temporal-estavel-design.md): a recursive blend with
// the history at the same pixel, no motion search. Still, flat areas average the encoder noise away; motion, cuts
// and lighting changes are rejected by the change of the local mean and by the per-pixel disagreement.
precision mediump float;
precision highp sampler2D;
uniform sampler2D source, history;
uniform float temporal;
out vec4 fragColor;
// Rec.709 luma of c.
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
// Sum of 4 bilinear taps at +-0.5 px: 4x the 3x3 tent mean around uv.
vec3 tent(sampler2D t,highp vec2 uv,highp vec2 h){return texture(t,uv+h).rgb+texture(t,uv-h).rgb+texture(t,uv+vec2(h.x,-h.y)).rgb+texture(t,uv+vec2(-h.x,h.y)).rgb;}
// Outputs the source blended with the history (weight up to 0.9 where still), clamped to the cross neighborhood.
void main(){
 highp vec2 size=vec2(textureSize(source,0)),uv=gl_FragCoord.xy/size,h=.5/size;ivec2 p=ivec2(gl_FragCoord.xy),m=textureSize(source,0)-1;
 vec3 c=texelFetch(source,p,0).rgb,old=texelFetch(history,p,0).rgb;
 vec3 w=texelFetch(source,max(p-ivec2(1,0),ivec2(0)),0).rgb,e=texelFetch(source,min(p+ivec2(1,0),m),0).rgb;
 vec3 s=texelFetch(source,max(p-ivec2(0,1),ivec2(0)),0).rgb,n=texelFetch(source,min(p+ivec2(0,1),m),0).rgb;
 vec3 lo=min(c,min(min(w,e),min(s,n))),hi=max(c,max(max(w,e),max(s,n)));
 // Local mean change above the noise level: motion, a cut or a lighting change.
 float change=abs(lum(tent(source,uv,h)-tent(history,uv,h)))*.25;
 float weight=.9*(1.-smoothstep(2./255.,6./255.,change))*(1.-smoothstep(.012,.03,abs(lum(old-c))));
 // Neighborhood clamp: old edges do not become trails or invented textures.
 old=clamp(old,lo-vec3(.004),hi+vec3(.004));
 fragColor=vec4(mix(c,old,temporal*weight),1.);
}
