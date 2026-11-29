#version 300 es
precision mediump float;
precision highp sampler2D;
uniform sampler2D source, history;
uniform float temporal;
out vec4 fragColor;
// Cost floor probe: one fetch of the source per pixel, written to the float history target.
void main(){fragColor=vec4(texelFetch(source,ivec2(gl_FragCoord.xy),0).rgb,1.);}
