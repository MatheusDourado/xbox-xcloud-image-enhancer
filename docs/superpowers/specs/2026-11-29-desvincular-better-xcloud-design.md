# Desvincular o xCloud Enhanced do Better xCloud — design

Data: 2026-11-29. Base: v10.2.6 (tag `v10.2.6`). Branch: `MatheusDourado/desvincular-better-xcloud`.

## Intenção

O Matheus considera definitivo o modo play.xbox.com do APK ("tem tudo que preciso"). Ele usa só o
tratamento de imagem: nenhuma função própria do Better xCloud (região, codec, bitrate, mouse e
teclado, controles de toque, menu). Hoje o projeto carrega o Better xCloud 6.7.12 inteiro (arquivo-base
de 470 KB, `script.js`) para a www.xbox.com/play e recorta dele, no build, o player de canvas que o
play.xbox.com usa.

Objetivo: **um único userscript, sem nenhum código do Better xCloud em tempo de execução**, que roda igual
nas duas URLs e é o mesmo arquivo que o APK injeta. Ele é usado no Tampermonkey (Mac e notebook do
Matheus) e no APK (Poco F7).

## Metas

1. Um único arquivo gerado, `xcloud-enhanced.user.js`, com `@match` para `https://www.xbox.com/*` e
   `https://play.xbox.com/*`.
2. Nas duas URLs, o comportamento atual do play.xbox.com: host próprio que acha o `<video>` do WebRTC,
   player de canvas próprio, botão flutuante, painel em diálogo, HUD, `streamResolution` e `preventDrops`.
3. O player de canvas (`BaseStreamPlayer`, `BaseCanvasPlayer`, `WebGL2Player`, ~8 KB) e o shader CAS/USM de
   referência passam a ser código nosso em `src/`, com crédito ao Better xCloud (redphx, MIT).
4. `script.js` sai do build e do repositório.
5. O APK injeta só esse script, nas duas origens, e abre direto em `https://play.xbox.com/`.
6. Um único anexo no release.

## Não metas

- Recriar funções do Better xCloud (região, codec, bitrate, contornar restrição, mouse e teclado, toque,
  menu de stream).
- Mudar o tratamento, o pacing, a Fluidez ou a Estabilidade.
- Corrigir o que estiver diferente na www quando ela roda sem o Better xCloud além do mínimo para o host
  achar o vídeo e o pedido de sessão (ver Riscos).

## Anti-metas (falha mesmo funcionando)

- Imagem ou custo de GPU diferentes da v10.2.6 no play.xbox.com. Os shaders gerados (`BxShaders`, `BxWgsl`)
  têm de ser **idênticos byte a byte** aos da v10.2.6 (salvo o `BxBuild`).
- Alterar código do site da Microsoft. Continua valendo: canvas por cima, vídeo transparente.
- Rodar junto com o Better xCloud antigo sem avisar (os dois reescreveriam o mesmo pedido e o mesmo vídeo).

## Abordagens consideradas

- **A. Um script com host próprio nas duas URLs (escolhida pelo Matheus).** A www vira mais uma URL do host
  do play.xbox.com. Custo quase igual ao de B e cobre as duas URLs que ele usa. Se a www falhar na
  pré-release, o recuo para B é só trocar o comportamento na www.
- B. Um script só para o play.xbox.com, que redireciona a www. Menos superfície, mas o Matheus perde a www
  no Mac e no notebook e fica sem alternativa se o play.xbox.com tiver problema no Chrome dele.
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

### Host nas duas URLs (`src/play/host.js`, `src/play/prelude.js`)

- O host roda nas duas origens. Na www, o botão flutuante e a varredura do vídeo só agem em caminhos
  `/play` (com ou sem locale, ex. `/pt-BR/play/...`); o site é SPA, por isso o `@match` cobre `www.xbox.com/*`
  e o host acompanha a navegação.
- O idioma continua vindo do locale da URL na www (`i18n.js` já faz isso).
- As configurações ficam no `localStorage` de cada origem (`BxImageFilter.v9`): na www, quem tinha o fork
  antigo herda os valores dele (com a migração do "Nativo").
- **Proteção contra o Better xCloud antigo:** os wrappers do `prelude.js` são instalados no document-start,
  antes de dar para saber se o Better xCloud está na página. Por isso a checagem é feita **a cada uso**: com
  o Better xCloud presente (ex. `BX_EXPOSED`/`BX_FLAGS`), `fetch`, `send` e `getStats` repassam sem mudar
  nada, o host não liga e há um aviso no console (uma vez). Melhor esforço; a ordem entre scripts do
  Tampermonkey não é garantida. O invólucro antigo do APK que define `window.BX_FLAGS` sai, senão o script
  detectaria a si mesmo. (Call minha.)

### APK (`android/`)

- `START_URL = "https://play.xbox.com/"`.
- Um único asset (`enhanced.js`, cópia do `xcloud-enhanced.user.js`), registrado por `DocumentStart.add`
  para `https://www.xbox.com` e `https://play.xbox.com`, com o `evaluateJavascript` de reserva nas duas.
- O invólucro (`wrapPlay`) passa a aceitar as duas origens; a marca de "uma vez por documento" continua.
- Some a leitura de `userscript.js`; a ponte (`BxAndroid`) não muda.

### Testes, harnesses e CI

- Lógica nova com teste que falha antes (TDD): migração do "Nativo", `@match`/host nas duas origens
  (caminho `/play` na www sim, outras páginas da www não), detecção do Better xCloud, shaders idênticos à v10.2.6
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
- Se a www redireciona hoje para o play.xbox.com não foi confirmado; a conferência da www é o primeiro item da pré-release.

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
   - Mac ou notebook (Tampermonkey, pelo Matheus ou por mim se ele liberar): www.xbox.com/play e play.xbox.com
     com o vídeo achado, tratamento ligado e pedido de 1080p aceito.
3. Se a www falhar e o conserto não for pequeno: recuo para B (redirecionar a www) com o OK do Matheus.

## Riscos

- **www sem o Better xCloud nunca testada.** O seletor `[data-testid="media-container"]` e a URL
  `/sessions/cloud/play` podem ser outros lá. O host já tem busca genérica pelo `<video>` com WebRTC, e
  o `preventDrops` age em `getStats` (genérico). A reescrita de resolução precisa ser confirmada.
- No Poco, a `www.xbox.com/play` deu `ERR_NAME_NOT_RESOLVED` num teste rápido em 2026-11-29 (causa não
  investigada). Com o APK abrindo direto no play.xbox.com, isso não bloqueia.
- Mudança de nome do arquivo: o Tampermonkey trata como script novo (sem `@updateURL`, nada se perde).

## Calls do builder

- Estrutura interna de `src/player.js` e se `STATES` é renomeado.
- Como gravar a referência dos shaders da v10.2.6 (hash em teste, arquivo de fixture).
- Versão: proposta 11.0.0 (entrega renomeada e www sem Better xCloud); decide-se na skill `release`.
