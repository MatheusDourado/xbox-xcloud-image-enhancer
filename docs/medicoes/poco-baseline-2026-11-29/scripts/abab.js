// In-page unattended ABAB driver: loops a camera pan on the virtual pad and alternates settings every `step` seconds, so DevTools can be disconnected during the run.
(cfg)=>{const R=window.__rec,P=window.__pad;if(!R||!P)return 'need rec.js and pad.js';
if(window.__keep)__keep.pause(true);const {variants,step=150,rounds=2,pan=0.55,panMs=3000}=cfg;let dir=1;
clearInterval(window.__panIv);window.__panIv=setInterval(()=>{dir=-dir;P.axis(2,pan*dir);},panMs);P.axis(2,pan);
const seq=[];for(let r=0;r<rounds;r++)for(const v of variants)seq.push(v);
let i=0;const next=()=>{if(i>=seq.length){clearInterval(window.__panIv);P.axis(2,0);if(window.__keep)__keep.pause(false);R.marks.push({t:Math.round(performance.now()-R.t0),end:true});
  BxImageFilter.exportMeasurement().then(r=>{R.exported={saved:r&&r.saved,segments:r&&r.segments&&r.segments.length};});return;}
 const v=seq[i++];BxImageFilter.update(v.patch);R.marks.push({t:Math.round(performance.now()-R.t0),label:v.label,patch:v.patch});
 window.__ababT=setTimeout(next,step*1000);};
BxImageFilter.startMeasurement().then(ok=>{R.marks.push({t:Math.round(performance.now()-R.t0),measuring:ok});next();});
return {planned:seq.map(v=>v.label),totalS:seq.length*step};}
