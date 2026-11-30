const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');

// Guard for the decoupling: the shaders embedded by tools/build.py must stay byte-identical to v10.2.6,
// so the image and the GPU cost do not change. Hashes taken from the v10.2.6 output/restoration.bundle.js.
const V10_2_6={shaders:'9bcf7eec07328f8a50fd37518607045b254b026dbe981261181465ce3bba7d2c',wgsl:'5429898e066a70779ba0626535fea175bbfe6b828f58c607c3952dc3118b8ef7'};
// Evaluates only the BxShaders/BxWgsl lines of the generated bundle.
function embedded(){const context={};vm.runInNewContext(fs.readFileSync('output/restoration.bundle.js','utf8').split('\n').filter(l=>/^globalThis\.Bx(Shaders|Wgsl)=/.test(l)).join('\n'),context);return context;}
const sha=o=>crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
test('generated shaders are byte-identical to v10.2.6',()=>{const {BxShaders,BxWgsl}=embedded();
 assert.equal(sha(BxShaders),V10_2_6.shaders);assert.equal(sha(BxWgsl),V10_2_6.wgsl);});
