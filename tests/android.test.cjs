const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

// The Android app injects the single userscript and starts on play.xbox.com (no Java test runner in the repo).
const main=()=>fs.readFileSync('android/src/com/imagefilter/xcloud/MainActivity.java','utf8');
test('app starts on play.xbox.com',()=>{assert.match(main(),/START_URL = "https:\/\/play\.xbox\.com\/";/);});
test('one asset, registered for both origins, without the Better xCloud wrapper',()=>{const s=main();
 assert.match(s,/readAsset\("enhanced\.js"\)/);assert.ok(!/readAsset\("(userscript|play)\.js"\)/.test(s),'old assets');
 assert.match(s,/DocumentStart\.add\(webView, script, new String\[\]\{"https:\/\/www\.xbox\.com", "https:\/\/play\.xbox\.com"\}\)/);
 assert.ok(!s.includes('BX_FLAGS')&&!s.includes('BetterXcloud'),'Better xCloud wrapper');});
test('the wrapper runs once per top-level document on either origin',()=>{const s=main();
 assert.match(s,/window\.top!==window/);assert.match(s,/__bxImageFilterPlay/);assert.match(s,/www\.xbox\.com/);assert.match(s,/play\.xbox\.com/);});
test('build.sh packs the single userscript',()=>{const s=fs.readFileSync('android/build.sh','utf8');
 assert.match(s,/cp \.\.\/xcloud-enhanced\.user\.js "\$OUT\/assets\/enhanced\.js"/);assert.ok(!/assets\/(userscript|play)\.js/.test(s));});
