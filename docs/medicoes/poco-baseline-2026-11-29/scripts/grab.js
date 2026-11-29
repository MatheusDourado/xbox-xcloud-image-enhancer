// Returns the current <video> frame at its decoded size as a PNG data URL (raw decoder output, before any treatment).
(()=>{const v=document.querySelector('video');const c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;
c.getContext('2d').drawImage(v,0,0);return c.toDataURL('image/png');})()
