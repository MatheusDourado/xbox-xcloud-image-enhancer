// Extra textures of the temporal passes (audit 10.2.4: cut, motion, temporal), after common.wgsl: bindings 3-6 of
// the renderer's 'multi' layout. Same GL frame as common.wgsl: rows flipped only to read a texel.
@group(0) @binding(3) var t1:texture_2d<f32>;
@group(0) @binding(4) var t2:texture_2d<f32>;
@group(0) @binding(5) var t3:texture_2d<f32>;
@group(0) @binding(6) var t4:texture_2d<f32>;

// Size in texels of t.
fn sizeOf(t:texture_2d<f32>)->vec2f{return vec2f(textureDimensions(t));}
// texture() of t in the GL frame (v from the bottom): bilinear, clamped to the edge.
fn sampleTexGL(t:texture_2d<f32>,uv:vec2f)->vec4f{return textureSampleLevel(t,linearSampler,vec2f(uv.x,1.-uv.y),0.);}
// texture() of t with GL_NEAREST in the GL frame: the texel floor(uv * size), clamped, row flipped to read it.
fn nearestTexGL(t:texture_2d<f32>,uv:vec2f)->vec4f{let s=vec2i(textureDimensions(t));let p=clamp(vec2i(floor(uv*vec2f(s))),vec2i(0),s-1);return textureLoad(t,vec2i(p.x,s.y-1-p.y),0);}
