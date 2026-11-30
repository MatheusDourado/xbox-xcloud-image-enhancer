const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');

// www.xbox.com/play → play.xbox.com (src/play/redirect.js), the first thing the userscript runs.
function load(){const context={};vm.createContext(context);vm.runInContext(fs.readFileSync('src/play/redirect.js','utf8'),context);return context.BxRedirect;}
// A window on www.xbox.com at path, recording location.replace calls.
function fakeWindow(path,hostname='www.xbox.com'){
 const replaced=[],listeners={};
 const win={replaced,location:{hostname,pathname:path,replace(url){replaced.push(url);}},addEventListener(name,fn){listeners[name]=fn;},
  fire(name){listeners[name]?.();}};
 win.history={pushState(s,t,url){win.location.pathname=url;},replaceState(s,t,url){win.location.pathname=url;}};
 return win;
}
test('redirects play paths on www',()=>{const r=load();
 for(const path of ['/play','/play/','/pt-BR/play','/en-US/play/launch/x/9NBLGGH4R315','/es-419/play'])
  assert.equal(r.target({hostname:'www.xbox.com',pathname:path}),'https://play.xbox.com/',path);});
test('leaves other pages alone',()=>{const r=load();
 for(const path of ['/','/pt-BR','/pt-BR/games','/playstation-x','/pt-BR/player'])assert.equal(r.target({hostname:'www.xbox.com',pathname:path}),null,path);
 assert.equal(r.target({hostname:'play.xbox.com',pathname:'/play'}),null);});
test('redirects at once when the page opens on /play',()=>{const r=load(),w=fakeWindow('/pt-BR/play');r.install(w);assert.deepEqual(w.replaced,['https://play.xbox.com/']);});
test('follows SPA navigation',()=>{const r=load(),w=fakeWindow('/pt-BR');r.install(w);assert.deepEqual(w.replaced,[]);
 w.history.pushState(null,'','/pt-BR/play');assert.deepEqual(w.replaced,['https://play.xbox.com/']);
 w.history.replaceState(null,'','/pt-BR/play/x');assert.deepEqual(w.replaced,['https://play.xbox.com/'],'only once');});
test('back/forward navigation to /play redirects',()=>{const r=load(),w=fakeWindow('/pt-BR');r.install(w);w.location.pathname='/play';w.fire('popstate');assert.deepEqual(w.replaced,['https://play.xbox.com/']);});
test('does nothing outside www.xbox.com',()=>{const r=load(),w=fakeWindow('/play','play.xbox.com'),push=w.history.pushState;r.install(w);
 assert.deepEqual(w.replaced,[]);assert.equal(w.history.pushState,push);});
// Loop guards: play.xbox.com's "Exit preview" answers 302 to www.xbox.com/play, and a bounce back must not loop.
function guarded(path,{referrer='',storage={}}={}){const w=fakeWindow(path);w.document={referrer};
 w.sessionStorage={getItem:k=>storage[k]??null,setItem(k,v){storage[k]=String(v);}};return {w,storage};}
test('arriving from play.xbox.com (Exit preview) stays on www',()=>{const r=load(),{w}=guarded('/play',{referrer:'https://play.xbox.com/library'});r.install(w);assert.deepEqual(w.replaced,[]);});
test('a second arrival within 10 s of a redirect stays on www',()=>{const r=load(),storage={};
 const first=guarded('/play',{storage});r.install(first.w);assert.deepEqual(first.w.replaced,['https://play.xbox.com/']);
 const again=guarded('/play',{storage});r.install(again.w);assert.deepEqual(again.w.replaced,[],'no loop');});
