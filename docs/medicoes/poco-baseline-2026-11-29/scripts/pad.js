// Virtual standard gamepad for unattended runs: overrides navigator.getGamepads and exposes window.__pad to script input.
(()=>{if(window.__pad)return 'already';
const now=()=>performance.now();
const pad={id:'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)',index:0,connected:true,mapping:'standard',
 timestamp:now(),axes:[0,0,0,0],buttons:Array.from({length:17},()=>({pressed:false,touched:false,value:0})),vibrationActuator:null};
const orig=navigator.getGamepads.bind(navigator);
navigator.getGamepads=()=>{const r=Array.from(orig()||[]);r[0]=pad;return r;};
window.__pad={pad,
 set(i,v){pad.buttons[i]={pressed:v>0.5,touched:v>0,value:v};pad.timestamp=now();},
 axis(i,v){pad.axes[i]=v;pad.timestamp=now();},
 async tap(i,ms=120){this.set(i,1);await new Promise(r=>setTimeout(r,ms));this.set(i,0);}};
const e=new Event('gamepadconnected');e.gamepad=pad;window.dispatchEvent(e);
return 'ok';})()
