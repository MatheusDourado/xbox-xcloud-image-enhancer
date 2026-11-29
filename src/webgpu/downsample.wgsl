// WGSL port of src/shaders/downsample.glsl (audit C07), GL frame: quarter-size input of the motion search.
struct Params {outputSize:vec2f, pad:vec2f};
@group(0) @binding(0) var<uniform> u:Params;
// Outputs the 4-tap box average of the source around the point copy would sample, at outputSize.
@fragment fn fs(@builtin(position) position:vec4f)->@location(0) vec4f{
 let size=vec2f(sourceSize());let center=fragGL(position,u.outputSize.y)/u.outputSize*size;var sum=vec3f(0);
 for(var i=0;i<4;i++){let o=vec2f(select(1.,-1.,i==0||i==2),select(1.,-1.,i<2));sum+=sampleGL((center+o)/size).rgb;}
 return vec4f(sum*.25,1);}
