const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');

// Our canvas player (src/player.js), which replaces Better xCloud's BaseCanvasPlayer/WebGL2Player.
const source=()=>fs.readFileSync('src/player.js','utf8');
// Loads src/player.js with a fake DOM: a <video> whose canvas sibling can be inserted and removed.
function load(){
 const canvas={width:0,height:0,isConnected:false,remove(){this.isConnected=false;}};
 const video={videoWidth:1280,videoHeight:720,requestVideoFrameCallback:()=>7,cancelled:[],cancelVideoFrameCallback(id){this.cancelled.push(id);},
  insertAdjacentElement(where,el){el.isConnected=true;el.where=where;}};
 function HTMLVideoElement(){}HTMLVideoElement.prototype.requestVideoFrameCallback=()=>0;
 const context={document:{createElement:()=>canvas},HTMLVideoElement,window:{requestAnimationFrame:()=>0},performance:{now:()=>0},console};
 vm.createContext(context);vm.runInContext(source()+';globalThis.WebGL2Player=WebGL2Player;',context);
 return {context,canvas,video};
}
test('WebGL2 context keeps the v10.2.6 attributes',()=>{
 const calls=[...source().matchAll(/getContext\(["']webgl2["'],\s*\{([^}]*)\}/g)].map(m=>m[1]);
 assert.equal(calls.length,1);const a=calls[0];
 for(const re of [/antialias:\s*!1/,/alpha:\s*!1/,/depth:\s*!1/,/stencil:\s*!1/,/preserveDrawingBuffer:\s*!1/,
  /desynchronized:\s*globalThis\.BxImageFilter\?\.settings\?\.desynchronized\s*===\s*!0/,/powerPreference:\s*["']default["']/])assert.match(a,re);
});
test('fallback program is a plain copy',()=>{
 const s=source();for(const word of ['brightness','contrast','saturation','sharpenFactor'])assert.ok(!s.includes(word),word);
});
test('destroy removes the canvas, stops the loop and resets playerType',()=>{
 const {context,canvas,video}=load();const p=new context.WebGL2Player(video);
 assert.equal(p.playerType,'webgl2');assert.equal(p.$canvas,canvas);assert.equal(canvas.isConnected,true);assert.equal(canvas.where,'afterend');
 assert.equal(canvas.width,1280);assert.equal(canvas.height,720);
 p.setupRendering();p.destroy();
 assert.equal(p.isStopped,true);assert.equal(canvas.isConnected,false);assert.equal(p.playerType,'default');assert.deepEqual(video.cancelled,[7]);
});
