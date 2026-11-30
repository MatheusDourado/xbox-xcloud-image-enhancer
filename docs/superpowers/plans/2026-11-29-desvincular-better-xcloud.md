# Desvincular do Better xCloud — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** um único `xcloud-enhanced.user.js`, sem código do Better xCloud em tempo de execução, que trata o play.xbox.com e redireciona a www.xbox.com/play para lá; o APK injeta só ele.

**Architecture:** o player de canvas e o shader CAS/USM viram código nosso em `src/`. O build deixa de ler `script.js` e passa a montar um único arquivo: primeiro um redirecionador (só age na www), depois tudo o que hoje é o script do play, embrulhado num `if` de origem. O APK abre no play.xbox.com e registra esse arquivo nas duas origens.

**Tech Stack:** JavaScript (userscript), GLSL/WGSL, Python 3.12 (`tools/build.py`, harnesses Playwright), Node 22 (`node --test`), Java (APK sem Gradle).

**Spec:** `docs/superpowers/specs/2026-11-29-desvincular-better-xcloud-design.md`

## Global Constraints

- Shaders gerados idênticos à v10.2.6: `sha256(JSON.stringify(BxShaders))` = `9bcf7eec07328f8a50fd37518607045b254b026dbe981261181465ce3bba7d2c`, `sha256(JSON.stringify(BxWgsl))` = `5429898e066a70779ba0626535fea175bbfe6b828f58c607c3952dc3118b8ef7`.
- Arquivo gerado único: `xcloud-enhanced.user.js`; `@match https://www.xbox.com/*` e `@match https://play.xbox.com/*`; `@run-at document-start`; `@noframes`; `@license MIT`; crédito "Better xCloud by redphx (MIT)" na `@description`.
- Redirecionamento: em `www.xbox.com`, caminho `/play` ou `/<locale>/play` (regex `/^\/(?:[a-z]{2}-[a-z]{2,4}\/)?play(?:[\/?#]|$)/i`) → `location.replace('https://play.xbox.com/')`.
- Atributos do contexto WebGL2 inalterados: `antialias:!1, alpha:!1, depth:!1, stencil:!1, preserveDrawingBuffer:!1, desynchronized: globalThis.BxImageFilter?.settings?.desynchronized === !0, powerPreference:'default'`.
- Migração: `sharpening:'native'` salvo vira `'cas'`.
- Comentários de código em inglês; toda função nova ou alterada ganha uma linha de comentário acima. Docs e commits em português, `tipo: resumo`.
- Commits só por nome (`git add <arquivo>`); nunca no `main`.
- Apagar `script.js`, `better-xcloud-image-filter.user.js` e `xcloud-image-filter-play.user.js` só com OK do Matheus no momento (o guardião bloqueia).
- Nada de testes no Poco ou no Tampermonkey antes da pré-release.

## Review Focus

1. Usuário abre `www.xbox.com/pt-BR` e navega por dentro do site até `/play` (SPA, sem recarregar): deve redirecionar. Teste no Task 4 (`pushState` dispara).
2. Páginas da www fora de `/play` (`/pt-BR/games`, `/playstation-x` — prefixo parecido): não redirecionar. Teste no Task 4.
3. play.xbox.com com configuração antiga salva com `sharpening:'native'`: imagem igual à v10.2.6 (vira `'cas'`). Teste no Task 5.
4. Motor falha ao criar (`fallback`): a tela mostra o vídeo sem tratamento, não um quadro escuro. Teste no Task 2 (programa de cópia sem uniforms de brilho).
5. APK carrega o script uma vez por documento nas duas origens (document-start e reserva `evaluateJavascript` não executam duas vezes). Verificação no Task 6 (marca `__bxImageFilterPlay` mantida no invólucro).

---

### Task 1: Guarda dos shaders e CAS/USM próprio

**Files:**
- Create: `tests/shaders.test.cjs`, `src/shaders/cas.glsl`
- Modify: `tools/build.py:4-30` (o trecho que lê o fragment shader do `WebGL2Player` e aplica os `replace`)

**Interfaces:**
- Produces: `src/shaders/cas.glsl` com o texto final de `BxShaders.cas` da v10.2.6; o build continua gerando `BxShaders.cas` e `BxShaders.casFiltered`.

- [ ] **Step 1: Teste de caracterização** `tests/shaders.test.cjs`: `'generated shaders are byte-identical to v10.2.6'` — lê `output/restoration.bundle.js`, avalia só as linhas `globalThis.BxShaders=` e `globalThis.BxWgsl=` num `vm`, `assert.equal(sha256(JSON.stringify(BxShaders)), '9bcf…7d2c')` e idem `BxWgsl` (`'5429…8ef7'`).
- [ ] **Step 2:** `node --test tests/shaders.test.cjs` → PASS (guarda o estado atual).
- [ ] **Step 3:** Criar `src/shaders/cas.glsl` com o `BxShaders.cas` atual exato. O crédito MIT ("Based on Better xCloud by redphx, MIT") fica num comentário que o build remove antes de embutir (ex. primeira linha `// …` cortada), para o hash não mudar. No `build.py`, `cas` passa a vir desse arquivo; `casFiltered` continua derivado pelo `limiter` e pelos dois `replace` de `return …`. O `glob('*.glsl')` não pode embutir `cas.glsl` duas vezes nem com o comentário.
- [ ] **Step 4:** `uv run -p 3.12 --no-project tools/build.py && node --test tests/shaders.test.cjs` → PASS.
- [ ] **Step 5:** Commit `refactor: shader CAS/USM próprio em src/shaders/cas.glsl` (`tests/shaders.test.cjs src/shaders/cas.glsl tools/build.py` + gerados se mudaram).

### Task 2: Player de canvas próprio

**Files:**
- Create: `src/player.js`, `tests/player.test.cjs`
- Modify: `tools/build.py` (play usa `src/player.js` no lugar de `between(...)` e de `frame-pacing.js`), `tests/playback.test.cjs:5-15`, `tests/engine.test.cjs:369-371`, `tests/filter.test.cjs:55-57`

**Interfaces:**
- Produces: `class BaseCanvasPlayer` (`constructor(playerType, $video, logTag)`, campos `$video`, `$canvas`, `targetFps=60`, `frameInterval`, `isStopped`, `animFrameId`; métodos `init()`, `setTargetFps(target)`, `shouldDraw()`, `drawFrame()`, `setupRendering()`, `destroy()`) e `class WebGL2Player extends BaseCanvasPlayer` (`constructor($video)`, campos `gl`, `program`, `resources`, `playerType='webgl2'`; métodos `async setupShaders()`, `updateCanvas()`, `updateFrame()`, `destroy()`). Mesmos nomes que `image-filter.js:393` e `src/play/host.js:60` já usam.

- [ ] **Step 1: Testes que falham** `tests/player.test.cjs` (lê `src/player.js`):
  - `'WebGL2 context keeps the v10.2.6 attributes'`: o único `getContext("webgl2", {...})` casa `antialias:\s*!1`, `alpha:\s*!1`, `depth:\s*!1`, `stencil:\s*!1`, `preserveDrawingBuffer:\s*!1`, `desynchronized:\s*globalThis\.BxImageFilter\?\.settings\?\.desynchronized\s*===\s*!0`, `powerPreference:\s*["']default["']`.
  - `'fallback program is a plain copy'`: o fragment shader do player não contém `brightness`, `contrast`, `saturation` nem `sharpenFactor`.
  - `'destroy removes the canvas, stops the loop and resets playerType'`: em `vm` com `document`/`HTMLVideoElement` falsos, `destroy()` deixa `isStopped===true`, canvas fora do DOM, `playerType==='default'`.
  - `'shouldDraw caps the frame rate'`: copia os casos de `tests/playback.test.cjs` `playerClock` (30 FPS alterna; 60 sempre; 0 nunca).
- [ ] **Step 2:** `node --test tests/player.test.cjs` → FAIL (arquivo não existe).
- [ ] **Step 3:** Escrever `src/player.js` reescrevendo as classes do Better xCloud (crédito MIT no topo), com `setTargetFps`/`shouldDraw` de `src/frame-pacing.js`, `destroy` com `playerType='default'`, e programa de cópia (`fragColor=vec4(texture(data,uv).rgb,1.0)`). Sem `BaseStreamPlayer`, `options`, `updateOptions`, `toFilterId` nem `BxLogger`. `updateCanvas()` só define `iResolution` (o `fallback` em `image-filter.js` o chama).
- [ ] **Step 4:** Trocar as leituras: `playback.test.cjs` `playerClock` passa a avaliar `src/player.js`; os testes de `getContext` de `engine.test.cjs` e `filter.test.cjs` listam `src/player.js` e `player/player.js` (sem `script.js` e sem o userscript da www). No `build.py`, o script do play usa `src/player.js` (sem `between` nem `frame-pacing.js`); o script da www continua como está até o Task 3.
- [ ] **Step 5:** `tools/check.sh rapido` → OK; `node --test tests/player.test.cjs` → PASS.
- [ ] **Step 6:** Commit `feat: player de canvas próprio (src/player.js)`.

### Task 3: Build de um arquivo só, harnesses sem o arquivo-base

**Files:**
- Modify: `tools/build.py` (inteiro), `tools/check.sh:28,41`, `.github/workflows/build-release.yml:88-108`, `.claude/hooks/guard.sh:13-16`, `.claude/hooks/test-hooks.sh`, `tests/filter.test.cjs:16-36`, `tests/play.test.cjs` (se ler o gerado), `tools/play-harness.py:4,102`, `tools/browser-harness.py:333-336`, `tools/capture-harness.py:96-99`, `tools/renderer-harness.py:82-85`
- Create: `tests/build.test.cjs`
- Delete: `src/frame-pacing.js` (já copiado no `src/player.js`); com OK do Matheus: `better-xcloud-image-filter.user.js`, `xcloud-image-filter-play.user.js`

**Interfaces:**
- Consumes: `src/player.js` (Task 2), `src/shaders/cas.glsl` (Task 1).
- Produces: `xcloud-enhanced.user.js` = cabeçalho + `src/play/redirect.js` (Task 4; até lá, ausente) + `if (location.hostname === 'play.xbox.com') {` + prelude + player + bundle + `image-filter.js` + `panel.js` + `hud.js` + `play/host.js` + `}`. `output/restoration.bundle.js` sem mudança de formato.

- [ ] **Step 1: Testes que falham** `tests/build.test.cjs` (lê `xcloud-enhanced.user.js`):
  - `'single userscript matches both origins'`: cabeçalho com as duas linhas `@match` da seção Global Constraints, `@run-at document-start`, `@noframes`, `@license MIT`, `redphx` na `@description`.
  - `'no Better xCloud runtime code is shipped'`: não contém `class VideoPlayer`, `StreamPlayerManager`, `getGlobalPref(` nem `BX_FLAGS`.
  - `'the treatment only runs on play.xbox.com'`: avaliado em `vm` com `location.hostname='www.xbox.com'` e caminho `/pt-BR/games`, `window.BxImageFilter` fica indefinido.
  - `'node --check passes'` via `child_process.execFileSync('node',['--check','xcloud-enhanced.user.js'])`.
- [ ] **Step 2:** `node --test tests/build.test.cjs` → FAIL.
- [ ] **Step 3:** Reescrever `build.py`: sem `script.js`, `upstream`, `marker`, `between`, remendos de `destroy`/menu e saída da www; `inputs` do fingerprint sem `script.js`; `BxBuild.version` passa a `'11.0.0-dev'` (a skill `release` acerta a versão final); cabeçalho novo; `print` atualizado.
- [ ] **Step 4:** `filter.test.cjs`: apagar `'new sessions recreate WebGL canvas…'` e `'controls are inserted beside native sharpness…'` (testavam o upstream). `play-harness.py` carrega `xcloud-enhanced.user.js` num documento cuja `location.hostname` é `play.xbox.com` (ou expõe o conteúdo do `if` para o harness; decisão do builder, sem perder nenhuma checagem). `browser-/capture-/renderer-harness.py`: trocar o recorte de `script.js` por `src/player.js`, mantendo os ajustes de fixture (canvas 128×96, `getStreamPref` falso enquanto o Task 5 não o remove).
- [ ] **Step 5:** `check.sh`: `generated=(xcloud-enhanced.user.js output/restoration.bundle.js)` e `node --check` em `xcloud-enhanced.user.js player/player.js`. CI: um anexo `xcloud-enhanced.user.js` (+ APK) nos dois lugares. `guard.sh`/`test-hooks.sh`: proteger `xcloud-enhanced.user.js`; `script.js` sai da lista no Task 7.
- [ ] **Step 6:** Pedir ao Matheus o OK e apagar os dois userscripts antigos (`git rm`).
- [ ] **Step 7:** `tools/check.sh completo` → OK; `bash .claude/hooks/test-hooks.sh` → OK.
- [ ] **Step 8:** Commit `feat: um único userscript, sem o arquivo-base no build`.

### Task 4: Redirecionamento da www para o play.xbox.com

**Files:**
- Create: `src/play/redirect.js`, `tests/redirect.test.cjs`
- Modify: `tools/build.py` (redirect.js antes do `if`)

**Interfaces:**
- Produces: `globalThis.BxRedirect = {target(loc) → string|null, install(win) → void}`. `target` recebe `{hostname, pathname}` e devolve `'https://play.xbox.com/'` ou `null`. `install` verifica agora e a cada `pushState`, `replaceState` e `popstate`, e chama `win.location.replace(alvo)` uma vez. Fora de `www.xbox.com`, `install` não faz nada.

- [ ] **Step 1: Testes que falham** `tests/redirect.test.cjs`:
  - `'redirects play paths on www'`: `target` devolve `'https://play.xbox.com/'` para `/play`, `/play/`, `/pt-BR/play`, `/en-US/play/launch/x/9NBLGGH4R315`, `/es-419/play`.
  - `'leaves other pages alone'`: `null` para `/`, `/pt-BR`, `/pt-BR/games`, `/playstation-x`, `/pt-BR/player`, e para `hostname:'play.xbox.com'` com `/play`.
  - `'follows SPA navigation'`: `install` com `window` falso em `/pt-BR`; `history.pushState(null,'','/pt-BR/play')` → `location.replace` chamado uma vez com `'https://play.xbox.com/'`; `replaceState` seguinte não chama de novo.
- [ ] **Step 2:** `node --test tests/redirect.test.cjs` → FAIL.
- [ ] **Step 3:** Implementar `src/play/redirect.js` com a regex da seção Global Constraints; o build chama `BxRedirect.install(window)` antes do `if` de origem.
- [ ] **Step 4:** `tools/check.sh rapido` → OK (inclui o teste `'the treatment only runs on play.xbox.com'` do Task 3).
- [ ] **Step 5:** Commit `feat: www.xbox.com/play redireciona para o play.xbox.com`.

### Task 5: Remover o que só servia ao Better xCloud

**Files:**
- Modify: `src/image-filter.js:78,96,112-122,340,393-395,424-431,654`, `src/hud.js:200`, `src/panel.js:2-4,472-474,844-846,1128,1348-1365,1456-1471`, `src/restoration-engine.js:16,29-30,513-517`, `src/play/prelude.js:1-9`, `src/i18n.json`, `tools/ui-preview.py`, `tools/browser-harness.py`, `tools/capture-harness.py`, `tools/renderer-harness.py`, `tests/filter.test.cjs`, `tests/engine.test.cjs`

**Interfaces:**
- Consumes: player do Task 2.
- Produces: `BxImageFilter` sem `nativePref` nem `mountControls`; relatório e `configText()` sem `betterXcloud`; `normalize({sharpening:'native'}).sharpening === 'cas'`; `api.panel.mount(parent)` montando só no diálogo do host.

- [ ] **Step 1: Testes que falham:**
  - `engine.test.cjs` `'Nativo sharpening migrates to CAS'`: `normalize({sharpening:'native'}).sharpening==='cas'`; `normalize({sharpening:'usm'}).sharpening==='usm'`.
  - `filter.test.cjs` `'no Better xCloud preferences in the API or the support summary'`: `load(null)` → `a.nativePref===undefined`, `a.mountControls===undefined`, `JSON.parse(a.configText()).betterXcloud===undefined`.
  - `filter.test.cjs` `'saved Nativo loads as CAS'`: `load('{"sharpening":"native"}')` → `settings.sharpening==='cas'`.
- [ ] **Step 2:** `node --test tests/engine.test.cjs tests/filter.test.cjs` → FAIL.
- [ ] **Step 3:** Remover: `nativePref`, `nativePrefs`, `betterXcloud` (medição e `configText`), `nativeSettings` (vira identidade; `processing`/`processingMode` saem do `normalize` e do `framePlan`, que usa `s.sharpening` direto), `powerPreference()` → `'high-performance'`, `hud.js` `video.ratio` → o valor que o play.xbox.com tem hoje (`undefined`, ou seja, o mesmo caminho de código), opção `['native', t('Nativo')]` e seu `hint`, `muteNative`, `readSticky` e CSS `.bx-settings-*`/`bxif-native-muted`, comentários e textos que citam o menu do Better xCloud, `BxLogger`/`getStreamPref` do `prelude.js`, chaves do `i18n.json` sem uso (`tests/i18n.test.cjs` deve continuar passando). Rodar o `tests/shaders.test.cjs` para garantir que nada mudou nos shaders.
- [ ] **Step 4:** Harnesses e prévia: tirar `getStreamPref`/`getGlobalPref`/`prefs` falsos; `ui-preview.py` sem `better_xcloud_css()`, `webgl2_player()` e o menu falso do Better xCloud; o painel é montado num contêiner com o CSS do diálogo do host (`.bxif-play-dialog`), cenas e capturas iguais em número.
- [ ] **Step 5:** `tools/check.sh completo` → OK; `grep -rn "Better xCloud\|getStreamPref\|getGlobalPref\|nativePref" src/` → só o crédito MIT.
- [ ] **Step 6:** Commit `refactor: remover ganchos e textos do Better xCloud`.

### Task 6: APK com um script só

**Files:**
- Modify: `android/src/com/imagefilter/xcloud/MainActivity.java:41-47,85-118,250-280`, `android/build.sh:18-19`

**Interfaces:**
- Consumes: `xcloud-enhanced.user.js` (Task 3).

- [ ] **Step 1:** `START_URL = "https://play.xbox.com/"`; um campo `script = wrap(readAsset("enhanced.js"))`; `DocumentStart.add(webView, script, new String[]{"https://www.xbox.com", "https://play.xbox.com"})`; reserva `evaluateJavascript` para URLs que começam com qualquer das duas origens. O invólucro aceita `www.xbox.com` e `play.xbox.com`, mantém `window.top!==window` e a marca `__bxImageFilterPlay`. Remover o invólucro antigo da www (o que define `BX_FLAGS`) e `userscript`/`documentStart` antigos. Javadoc de uma linha em todo método alterado.
- [ ] **Step 2:** `build.sh`: `cp ../xcloud-enhanced.user.js "$OUT/assets/enhanced.js"` (sai a cópia de `userscript.js` e de `play.js`).
- [ ] **Step 3:** Verificação: `grep -n "userscript\|BX_FLAGS\|www.xbox.com/play" android/src/com/imagefilter/xcloud/MainActivity.java` → vazio. O APK é compilado no CI (Linux); se o `android/build.sh` rodar localmente, gerar e anotar.
- [ ] **Step 4:** Commit `feat: APK abre no play.xbox.com e injeta um script só`.

### Task 7: Arquivo-base fora do repositório e docs

**Files:**
- Delete (com OK do Matheus): `script.js`
- Modify: `.claude/hooks/guard.sh`, `.claude/hooks/test-hooks.sh`, `.claude/hooks/stop-check.sh:8`, `AGENTS.md` (mapa e lista de gerados), `README.md`, `android/README.md`, `docs/play-xbox-com.md`, `docs/api-imagefilter.md`, `docs/spec4-webgpu.md`, `docs/third-party-v8.md`, `.claude/skills/release/SKILL.md` (lista de arquivos com versão), `LICENSE`/créditos se citarem o arquivo-base

- [ ] **Step 1:** Pedir ao Matheus o OK e `git rm script.js`.
- [ ] **Step 2:** Hooks sem `script.js`; `bash .claude/hooks/test-hooks.sh` → OK.
- [ ] **Step 3:** Docs: instalação (excluir os dois userscripts da v10.2.6 no Tampermonkey e instalar `xcloud-enhanced.user.js`); a www redireciona; sem menu do Better xCloud; crédito MIT do player e do CAS. `git grep -n "script\.js\|better-xcloud-image-filter\|xcloud-image-filter-play"` fora de `docs/historico/`, `docs/medicoes/` e `docs/superpowers/` → vazio.
- [ ] **Step 4:** `tools/check.sh completo` → OK.
- [ ] **Step 5:** Commit `docs: entrega única sem o Better xCloud`.

### Task 8: Pré-release e validação (depois do OK do Matheus para usar o aparelho)

- [ ] **Step 1:** Revisão do branch inteiro (skill de revisão) e correções.
- [ ] **Step 2:** APK de teste pelo CI (artefato, sem release) e `xcloud-enhanced.user.js` para o Tampermonkey.
- [ ] **Step 3:** Poco (skill `medicao-aparelho`, `pad.js` + `keepalive.js`, sem a janela do Orca por cima): app abre no play.xbox.com; tratamento, painel, HUD, `streamResolution` 1080p e `preventDrops` como na v10.2.6; uma passada curta de medição (custo de GPU, frame time) contra a v10.2.6. Restaurar as configurações dele no fim.
- [ ] **Step 4:** Mac/notebook (Matheus, ou eu se ele liberar): `www.xbox.com/play` redireciona; no play.xbox.com, vídeo achado, tratamento ligado, 1080p aceito.
- [ ] **Step 5:** PR com o template, CI verde, merge pelo Matheus. Release só pela skill `release`, invocada por ele.
