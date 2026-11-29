// Idle guard: pans the camera back and forth on the virtual pad so xCloud never ends the session for inactivity; __keep.pause(true) stops it for still shots.
(()=>{if(window.__keep)return 'already';let dir=1,paused=false;
const iv=setInterval(()=>{if(paused)return;dir=-dir;__pad.axis(2,.55*dir);},3000);
window.__keep={iv,pause(v){paused=v;__pad.axis(2,v?0:.55*dir);}};return 'ok';})()
