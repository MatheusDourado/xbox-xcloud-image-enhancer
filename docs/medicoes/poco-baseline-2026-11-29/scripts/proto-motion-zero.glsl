#version 300 es
precision highp float;
out vec4 fragColor;
// Prototype: zero vector, full confidence (the zero-vector temporal does its own rejection).
void main(){fragColor=vec4(vec2(128./255.),1,1);}
