// www.xbox.com/play → play.xbox.com. The treatment runs only on play.xbox.com; on www.xbox.com this is all the
// userscript does. The site is a SPA, so in-site navigation to /play (history API, back/forward) is followed too.
// Goes to play.xbox.com's home: www game links have no verified play.xbox.com equivalent. Never loops: a page
// reached from play.xbox.com (its "Exit preview" answers 302 to www.xbox.com/play) or reached again within
// 10 s of a redirect stays on www.
var BxRedirect = (() => {
 const PLAY = /^\/(?:[a-z]{2}-[a-z0-9]{2,4}\/)?play(?:[/?#]|$)/i, TARGET = 'https://play.xbox.com/', KEY = 'xcloudEnhanced.redirectAt', LOOP_MS = 10000;
 // Where loc ({hostname, pathname}) should go: play.xbox.com for a www.xbox.com /play path, else null.
 const target = loc => loc.hostname === 'www.xbox.com' && PLAY.test(loc.pathname) ? TARGET : null;
 // On www.xbox.com: redirects now if on /play, and on later history navigation to /play (once, never in a loop).
 function install(win) {
  if (win.location.hostname !== 'www.xbox.com') return;
  let storage = null, last = 0;
  try { storage = win.sessionStorage;last = Number(storage?.getItem(KEY)) || 0; } catch {}
  // Coming back from play.xbox.com, or bounced again right after our redirect: the user stays on www.
  let done = /^https:\/\/play\.xbox\.com\//.test(win.document?.referrer || '') || Date.now() - last < LOOP_MS;
  // Leaves for play.xbox.com when the current path is a /play path.
  const check = () => {
   const to = !done && target(win.location);if (!to) return;
   done = true;
   try { storage?.setItem(KEY, String(Date.now())); } catch {}
   win.location.replace(to);
  };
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
