// Captures n consecutive decoded <video> frames (rVFC, before treatment) into window.__seq as canvases; fetch each with __seq[i].toDataURL().
(n)=>new Promise(res=>{const v=document.querySelector('video'),out=[];let last=-1;
const f=(now,m)=>{if(m.presentedFrames!==last){last=m.presentedFrames;const c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;c.getContext('2d').drawImage(v,0,0);out.push({c,frames:m.presentedFrames,rtp:m.rtpTimestamp});}
 if(out.length<n)v.requestVideoFrameCallback(f);else{window.__seq=out.map(o=>o.c);res(out.map(o=>[o.frames,o.rtp]));}};
v.requestVideoFrameCallback(f);})
