const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),{execFileSync}=require('node:child_process');

// The single deliverable built by tools/build.py: Tampermonkey (Mac, notebook) and the Android app.
const FILE='xcloud-enhanced.user.js';
const source=()=>fs.readFileSync(FILE,'utf8');
const header=()=>source().split('// ==/UserScript==')[0];
test('single userscript matches both origins',()=>{const h=header();
 assert.match(h,/^\/\/ @match\s+https:\/\/www\.xbox\.com\/\*$/m);assert.match(h,/^\/\/ @match\s+https:\/\/play\.xbox\.com\/\*$/m);
 assert.match(h,/^\/\/ @run-at\s+document-start$/m);assert.match(h,/^\/\/ @noframes$/m);assert.match(h,/^\/\/ @license\s+MIT$/m);
 assert.match(h,/^\/\/ @description\s+.*redphx/m);});
test('no Better xCloud runtime code is shipped',()=>{const s=source();
 for(const word of ['class VideoPlayer','StreamPlayerManager','getGlobalPref(','getStreamPref(','BX_FLAGS'])assert.ok(!s.includes(word),word);});
test('the treatment only runs on play.xbox.com',()=>{
 const window={history:{pushState(){},replaceState(){}},addEventListener(){},location:{hostname:'www.xbox.com',pathname:'/pt-BR/games',replace(){throw new Error('redirected');}}};
 const context={window,location:window.location,history:window.history,console};
 vm.createContext(context);vm.runInContext(source(),context);
 assert.equal(context.window.BxImageFilter,undefined);assert.equal(context.BxPlayStream,undefined);});
test('node --check passes',()=>{execFileSync(process.execPath,['--check',FILE]);});
test('the built script sends www.xbox.com/play to play.xbox.com',()=>{const replaced=[];
 const window={history:{pushState(){},replaceState(){}},addEventListener(){},location:{hostname:'www.xbox.com',pathname:'/pt-BR/play',replace(url){replaced.push(url);}}};
 const context={window,location:window.location,history:window.history,console};
 vm.createContext(context);vm.runInContext(source(),context);
 assert.deepEqual(replaced,['https://play.xbox.com/']);assert.equal(context.window.BxImageFilter,undefined);});

// Check the notices in the file distributed to Tampermonkey and Android.
test('userscript preserves the complete Better xCloud license and shader notices',()=>{
 const script=source().replace(/\s+/g,' ');
 const license=fs.readFileSync('LICENSE','utf8').trim().replace(/\s+/g,' ');
 assert.equal(script.split(license).length-1,1,'expected exactly one complete LICENSE');
 assert.ok(script.includes('Copyright (c) 2023 redphx'));
 assert.ok(script.includes('Copyright (c) 2021 Advanced Micro Devices, Inc.'));
 assert.ok(script.includes('Copyright (c) 2025, Qualcomm Innovation Center, Inc.'));
});
