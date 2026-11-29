#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D source, history, motion;
uniform float temporal;
out vec4 fragColor;
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
// Prototype: zero-vector recursive blend, rejected where the 3x3 local mean changed (motion), no motion search.
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);ivec2 m=textureSize(source,0)-1;
 vec3 c=texelFetch(source,p,0).rgb,lo=c,hi=c,cb=vec3(0),hb=vec3(0);
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ivec2 q=clamp(p+ivec2(x,y),ivec2(0),m);
  vec3 n=texelFetch(source,q,0).rgb;lo=min(lo,n);hi=max(hi,n);cb+=n;hb+=texelFetch(history,q,0).rgb;}
 vec3 old=texelFetch(history,p,0).rgb;
 float change=abs(lum(cb-hb))/9.;
 float w=.90*(1.-smoothstep(2./255.,6./255.,change))*(1.-smoothstep(.012,.03,abs(lum(old-c))));
 old=clamp(old,lo-vec3(.004),hi+vec3(.004));
 fragColor=vec4(mix(c,old,temporal*w),1.);
}
