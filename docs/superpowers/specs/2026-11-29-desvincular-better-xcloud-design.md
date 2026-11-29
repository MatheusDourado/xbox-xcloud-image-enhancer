# Desvincular o xCloud Enhanced do Better xCloud — design

Data: 2026-11-29. Base: v10.2.6 (tag `v10.2.6`). Branch: `MatheusDourado/desvincular-better-xcloud`.

## Intenção

O Matheus considera definitivo o modo play.xbox.com do APK ("tem tudo que preciso"). Ele usa só o
tratamento de imagem: nenhuma função própria do Better xCloud (região, codec, bitrate, mouse e
teclado, controles de toque, menu). Hoje o projeto carrega o Better xCloud 6.7.12 inteiro (arquivo-base
de 470 KB, `script.js`) para a www.xbox.com/play e recorta dele, no build, o player de canvas que o
play.xbox.com usa.

Objetivo: **um único userscript, sem nenhum código do Better xCloud em tempo de execução**, que trata o
play.xbox.com e manda a www.xbox.com/play para lá. É o mesmo arquivo que o APK injeta. Ele é usado no Tampermonkey (Mac e notebook do
Matheus) e no APK (Poco F7).

## Metas

1. Um único arquivo gerado, `xcloud-enhanced.user.js`, com `@match` para `https://www.xbox.com/*` e
   `https://play.xbox.com/*`.
2. No play.xbox.com, o comportamento atual: host próprio que acha o `<video>` do WebRTC, player de canvas
   próprio, botão flutuante, painel em diálogo, HUD, `streamResolution` e `preventDrops`.
3. Na www.xbox.com, ao entrar num caminho `/play` (com ou sem locale), redirecionar para
   `https://play.xbox.com/`. O Matheus prefere o play (aprovação de 2026-11-29: hoje às vezes abre a www,
   às vezes cai no play).
4. O player de canvas (`BaseStreamPlayer`, `BaseCanvasPlayer`, `WebGL2Player`, ~8 KB) e o shader CAS/USM de
   referência passam a ser código nosso em `src/`, com crédito ao Better xCloud (redphx, MIT).
5. `script.js` sai do build e do repositório.
6. O APK injeta só esse script, nas duas origens, e abre direto em `https://play.xbox.com/`.
7. Um único anexo no release.

## Não metas

- Recriar funções do Better xCloud (região, codec, bitrate, contornar restrição, mouse e teclado, toque,
  menu de stream).
- Mudar o tratamento, o pacing, a Fluidez ou a Estabilidade.
- Tratar o stream na www. Ela só redireciona.
- Levar o jogo aberto na www para o mesmo jogo no play.xbox.com (o redirecionamento vai para a página
  inicial; o formato dos links da www para o play não foi verificado).

## Anti-metas (falha mesmo funcionando)

- Imagem ou custo de GPU diferentes da v10.2.6 no play.xbox.com. Os shaders gerados (`BxShaders`, `BxWgsl`)
  têm de ser **idênticos byte a byte** aos da v10.2.6 (salvo o `BxBuild`).
- Alterar código do site da Microsoft. Continua valendo: canvas por cima, vídeo transparente.

## Abordagens consideradas

- A. Um script com host próprio nas duas URLs. Escolhida primeiro; trocada na aprovação, quando o Matheus
  pediu para forçar o play.
- **B. Um script para o play.xbox.com, que redireciona a www (escolhida na aprovação).** Um site só para
  manter e validar, que é o que o Matheus prefere usar. Contra: sem alternativa se o play.xbox.com tiver
  problema no Chrome do Mac ou do notebook; nesse caso o recuo é A.
- C. Manter o Better xCloud congelado na www. Descartada: é o contrário de desvincular.

## Desenho

### Build (`tools/build.py`)

- Não lê mais `script.js`; some `between`, `marker`, os remendos de `destroy` e do menu, e a saída
  `better-xcloud-image-filter.user.js`.
- `xcloud-image-filter-play.user.js` vira `xcloud-enhanced.user.js` (cabeçalho novo, `@match` das duas
  origens, `@license MIT`, crédito ao Better xCloud na `@description`).
- Ordem do arquivo: cabeçalho, `src/play/prelude.js`, `src/player.js` (novo), bundle (`output/restoration.bundle.js`
  continua igual em formato), `image-filter.js`, `panel.js`, `hud.js`, `src/play/host.js`.
- `src/frame-pacing.js` é incorporado em `src/player.js` (não há mais classe alheia para remendar).
- Shader CAS/USM: o texto final de hoje de `BxShaders.cas` (já com os `replace` de precisão, `max(…, 1e-6)`,
  `textureSize` e `finishColor`) vai para `src/shaders/cas.glsl` com o crédito MIT no topo do arquivo-fonte.
  `casFiltered` continua derivado dele no build pelo mesmo `limiter`. Critério: saída idêntica à v10.2.6.

### Player (`src/player.js`)

- Classes `BaseCanvasPlayer` e `WebGL2Player` reescritas a partir das do Better xCloud, só com o que o
  host e o `image-filter.js` usam: canvas depois do vídeo, laço por `requestVideoFrameCallback` (ou rAF),
  `setTargetFps` e `shouldDraw` (os do `frame-pacing.js`), `init`, `setupShaders`, `updateFrame`,
  `updateCanvas`, `destroy` (com `playerType` resetado, como o remendo de hoje).
- Mesmos nomes de classe e de campos (`$video`, `$canvas`, `gl`, `program`, `targetFps`, `isStopped`), para
  `image-filter.js`, testes e harnesses mudarem o mínimo.
- Contexto WebGL2 com os mesmos atributos de hoje (`antialias:false`, `alpha:false`, `depth:false`,
  `stencil:false`, `preserveDrawingBuffer:false`, `desynchronized` da configuração, `powerPreference:'default'`).
- O programa próprio do player (usado no `fallback` quando o motor falha) passa a ser uma **cópia simples** do
  vídeo. Hoje ele roda o CAS/USM do Better xCloud com as opções padrão da classe, que no play.xbox.com dão
  nitidez 0 e `brightness` 1/100 (imagem quase preta no fallback). A cópia corrige isso. (Call minha.)

### O que sai de `src/`

- `nativePref`, `nativePrefs` e as leituras de `getStreamPref`/`getGlobalPref` (`image-filter.js`,
  `hud.js`, `panel.js`). `video.ratio` do HUD e o `powerPreference` do WebGPU ficam com o valor que têm hoje
  no play.xbox.com.
- O campo `betterXcloud` do relatório de medição e do resumo de configuração.
- Montagem do painel no menu do Better xCloud (`mountControls`, CSS `.bx-settings-*`, `bxif-native-muted`,
  barra `.bx-stream-settings-selection`). O painel passa a existir só no diálogo do host.
- A nitidez **"Nativo"** (segue o menu do Better xCloud). Configuração salva com `sharpening:'native'` é
  migrada para `'cas'` ao carregar (`normalize`): no play.xbox.com o "Nativo" já resolvia para `processing`
  padrão `'cas'`, então a imagem lá não muda. (Call minha.)
- Textos do `i18n.json` que ficarem sem uso.
- Os shims do `prelude.js` que só existiam para o código alheio (`BxLogger`, `getStreamPref`). `STATES` fica
  (é o registro da conexão que a telemetria usa), podendo ser renomeado se o builder preferir.

### Redirecionamento na www (`src/play/redirect.js`, novo)

- Primeira coisa do script, no document-start: em `www.xbox.com`, se o caminho é `/play` ou `/<locale>/play`
  (com ou sem o resto), `location.replace('https://play.xbox.com/')` e nada mais do script roda.
- O site da www é SPA: o `@match` cobre `www.xbox.com/*` e o redirecionamento também vale para a navegação
  interna até `/play` (ex. `pushState`/`popstate`). Em outras páginas da www o script não faz nada.
- Sem host, sem ganchos de rede e sem painel na www. Por isso não há conflito com um Better xCloud antigo
  esquecido no Tampermonkey: ele não roda no play.xbox.com (o 6.7.x não funciona no site novo).
- As configurações seguem no `localStorage` do play.xbox.com (`BxImageFilter.v9`), como hoje.

### APK (`android/`)

- `START_URL = "https://play.xbox.com/"`.
- Um único asset (`enhanced.js`, cópia do `xcloud-enhanced.user.js`), registrado por `DocumentStart.add`
  para `https://www.xbox.com` e `https://play.xbox.com`, com o `evaluateJavascript` de reserva nas duas (na www
  ele só redireciona).
- O invólucro (`wrapPlay`) passa a aceitar as duas origens; a marca de "uma vez por documento" continua.
- Some a leitura de `userscript.js` e o invólucro antigo da www (o que define `window.BX_FLAGS`); a ponte
  (`BxAndroid`) não muda.

### Testes, harnesses e CI

- Lógica nova com teste que falha antes (TDD): migração do "Nativo", redirecionamento (`/play` e
  `/pt-BR/play/...` na www sim, outras páginas da www não, play.xbox.com nunca), shaders idênticos à v10.2.6
  (referência gravada a partir da tag, ex. hash dos `BxShaders`/`BxWgsl`).
- `filter.test.cjs`, `playback.test.cjs`, `engine.test.cjs` passam a ler o script novo ou `src/player.js`
  em vez do arquivo-base e do userscript da www.
- `browser-harness.py`, `capture-harness.py`, `renderer-harness.py` e `ui-preview.py` usam `src/player.js`
  em vez de recortar `script.js`. A prévia da UI deixa de usar o CSS do Better xCloud e mostra o painel no
  diálogo do host.
- `tools/check.sh` (lista de gerados), `.claude/hooks/guard.sh` e `test-hooks.sh` (sem `script.js`, novo
  gerado), `.github/workflows/build-release.yml` (um anexo).

### Docs

- README, `android/README.md`, `docs/play-xbox-com.md`, `docs/api-imagefilter.md`, `docs/spec4-webgpu.md`,
  `docs/third-party-v8.md`, `AGENTS.md` (mapa sem `script.js`, novo gerado), skill `release` (lista de
  arquivos com versão).
- Instrução de instalação: no Tampermonkey, excluir os **dois** userscripts da v10.2.6 (www e play) e instalar só o novo.
- A www.xbox.com/play passa a levar sempre ao play.xbox.com.

## Restrições

- Nada no `main`; PR com o template; merge pelo Matheus; release só pela skill `release`, invocada por ele.
- `script.js` e os gerados são protegidos pelo guardião: apagar `script.js` e os dois userscripts antigos
  exige o OK do Matheus no momento (o design já registra a intenção).
- Endereço do Poco fora do Git e dos documentos.
- Testes no aparelho e no Tampermonkey só depois da pré-release (o Matheus está jogando com a versão
  anterior). Até lá, validação por `tools/check.sh completo`.

## Validação

1. `tools/check.sh completo` verde, com os shaders idênticos à v10.2.6.
2. Pré-release (APK e userscript de teste, sem publicar):
   - Poco F7, play.xbox.com: tratamento, painel, HUD, `streamResolution` 1080p e `preventDrops` como na
     v10.2.6; uma passada curta de medição para conferir custo de GPU e frame time.
   - Mac ou notebook (Tampermonkey, pelo Matheus ou por mim se ele liberar): www.xbox.com/play redireciona;
     no play.xbox.com, vídeo achado, tratamento ligado e pedido de 1080p aceito.
3. Se o play.xbox.com falhar no Chrome do Mac ou do notebook: recuo para A (host na www) com o OK do Matheus.

## Riscos

- O play.xbox.com no Chrome do Mac e do notebook com o script novo não foi testado (no Poco, sim).
- O jogo aberto por link da www cai na página inicial do play.xbox.com, não no jogo.
- No Poco, a `www.xbox.com/play` deu `ERR_NAME_NOT_RESOLVED` num teste rápido em 2026-11-29 (causa não
  investigada). Com o APK abrindo direto no play.xbox.com, isso não bloqueia.
- Mudança de nome do arquivo: o Tampermonkey trata como script novo (sem `@updateURL`, nada se perde).

## Calls do builder

- Estrutura interna de `src/player.js` e se `STATES` é renomeado.
- Como gravar a referência dos shaders da v10.2.6 (hash em teste, arquivo de fixture).
- Detecção da navegação interna da www (hook de `history` ou checagem periódica).
- Versão: proposta 11.0.0 (entrega renomeada e www redirecionada); decide-se na skill `release`.
