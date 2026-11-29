#version 300 es
precision mediump float;
precision highp sampler2D;
uniform sampler2D source, history, motion;
uniform float temporal;
out vec4 fragColor;
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
// Prototype: zero-vector recursive blend; local means from 4 bilinear taps (3x3 tent), cross for the clamp range.
void main(){
 highp vec2 size=vec2(textureSize(source,0)),uv=gl_FragCoord.xy/size,h=.5/size;
 ivec2 p=ivec2(gl_FragCoord.xy);
 vec3 c=texelFetch(source,p,0).rgb,old=texelFetch(history,p,0).rgb;
 vec3 w=texelFetch(source,p-ivec2(1,0),0).rgb,e=texelFetch(source,p+ivec2(1,0),0).rgb,s=texelFetch(source,p-ivec2(0,1),0).rgb,n=texelFetch(source,p+ivec2(0,1),0).rgb;
 vec3 lo=min(c,min(min(w,e),min(s,n))),hi=max(c,max(max(w,e),max(s,n)));
 float cm=lum(texture(source,uv+vec2(h.x,h.y)).rgb+texture(source,uv+vec2(-h.x,h.y)).rgb+texture(source,uv+vec2(h.x,-h.y)).rgb+texture(source,uv+vec2(-h.x,-h.y)).rgb);
 float hm=lum(texture(history,uv+vec2(h.x,h.y)).rgb+texture(history,uv+vec2(-h.x,h.y)).rgb+texture(history,uv+vec2(h.x,-h.y)).rgb+texture(history,uv+vec2(-h.x,-h.y)).rgb);
 float change=abs(cm-hm)*.25;
 float k=.9*(1.-smoothstep(2./255.,6./255.,change))*(1.-smoothstep(.012,.03,abs(lum(old-c))));
 old=clamp(old,lo-vec3(.004),hi+vec3(.004));
 fragColor=vec4(mix(c,old,temporal*k),1.);
}
