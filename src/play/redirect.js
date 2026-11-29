// www.xbox.com/play → play.xbox.com. The treatment runs only on play.xbox.com (Matheus prefers it, and the old
// site would need Better xCloud); on www.xbox.com this is all the userscript does. The site is a SPA, so in-site
// navigation to /play (history API, back/forward) is followed too. Goes to play.xbox.com's home: www game links
// have no verified play.xbox.com equivalent.
var BxRedirect = (() => {
 const PLAY = /^\/(?:[a-z]{2}-[a-z0-9]{2,4}\/)?play(?:[/?#]|$)/i, TARGET = 'https://play.xbox.com/';
 // Where loc ({hostname, pathname}) should go: play.xbox.com for a www.xbox.com /play path, else null.
 const target = loc => loc.hostname === 'www.xbox.com' && PLAY.test(loc.pathname) ? TARGET : null;
 // On www.xbox.com: redirects now if on /play, and on later history navigation to /play (once).
 function install(win) {
  if (win.location.hostname !== 'www.xbox.com') return;
  let done = false;
  // Leaves for play.xbox.com when the current path is a /play path.
  const check = () => { const to = !done && target(win.location);if (to) { done = true;win.location.replace(to); } };
  for (const name of ['pushState', 'replaceState']) {
   const native = win.history[name];
   // History wrapper: navigates as the site asked, then checks the new path.
   win.history[name] = function () { const result = native.apply(this, arguments);check();return result; };
  }
  win.addEventListener('popstate', check);
  check();
 }
 return {target, install};
})();
