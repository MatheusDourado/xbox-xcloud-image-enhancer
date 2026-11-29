// WGSL port of src/shaders/cut.glsl: source = quarter-size raw frame, t1 = the previous one (multi.wgsl).
// Outputs in R the mean luma difference of a 16x16 sample grid between the two frames (scene cut).
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{var difference=0.;
 for(var y=0;y<16;y++){for(var x=0;x<16;x++){let uv=(vec2f(f32(x),f32(y))+.5)/16.;
  let d=abs(sampleGL(uv).rgb-sampleTexGL(t1,uv).rgb);difference+=dot(d,vec3f(.2126,.7152,.0722))/256.;}}
 return vec4f(difference,0,0,1);}
