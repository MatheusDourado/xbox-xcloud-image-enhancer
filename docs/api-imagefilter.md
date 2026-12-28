# API `window.BxImageFilter` (painel e HUD)

`src/image-filter.js` (adaptador) renderiza, mede e publica o estado. `src/panel.js` (painel no diálogo do host, `src/play/host.js`) e `src/hud.js` (indicadores durante o jogo) só leem e alteram o estado por esta API. O `tools/build.py` concatena os três arquivos, nessa ordem, no userscript.

## Configurações — `api.settings`

Objeto vivo, normalizado por `BxRestoration.normalize` (`src/restoration-engine.js`). Para alterar, use `api.update(patch)`: ele salva e reinicia a adaptação de GPU quando a mudança afeta a imagem.

| Chave | Valores | Uso |
| --- | --- | --- |
| `mode` | `original`, `cas`, `filtered` | Comparação: vídeo original, referência só nitidez, novo tratamento |
| `sharpness` | 0–10, passo 0,5 | Nitidez (USM/CAS/RCAS) |
| `sharpening` | `usm`, `cas`, `rcas`, `native` | Método da nitidez final |
| `cleanup`, `deband`, `chroma`, `detail`, `temporal`, `antialias`, `neural` | 0–1 | Compressão, Degradês, Cor nas bordas, Detalhe, Estabilidade em movimento, Antialiasing, Reconstrução neural. A Estabilidade (`temporal`) mistura cada pixel com o histórico na mesma posição, sem busca de movimento, e desliga onde a média local muda (movimento, corte, luz). Com filtros espaciais, ela roda dentro do passe `spatial` (spec `docs/superpowers/specs/2026-11-29-temporal-estavel-design.md`) |
| `adaptive` | booleano | Adaptar limpeza/degradês/detalhe à compressão (QP; sem QP no navegador, estimada pela taxa de bits) |
| `output` | `auto`, `native`, `1440`, `2160` | Resolução de saída |
| `fluidity` | `off`, `balanced`, `max`, `auto` | Fluidez (ritmo de exibição). `auto` usa `max` a 30 FPS ou enquanto o ritmo do servidor oscila, e `balanced` a 60 FPS estáveis (`status.fluidity.mode` diz qual está valendo) |
| `capture` | `video`, `direct` | Origem dos quadros com Fluidez ligada: elemento de vídeo ou direto do decodificador |
| `smoothing` | 0, 17, 33, 50 | Suavidade (alvo do buffer WebRTC, ms) |
| `gpuBudget` | 0, 3, 6, 10 | Adaptar acima de N ms a 60 FPS; a 30 FPS o limite dobra (0 = manter tudo) |
| `spatialMode` | `selective`, `legacy` | Limpeza espacial |
| `hud` | `off`, `compact`, `full` | Indicadores durante o jogo |
| `hudPosition` | `top-left`, `top-right`, `bottom-left`, `bottom-right` | Canto do HUD |
| `streamResolution` | `auto`, `1080p` (padrão), `1080p-hq`, `1440p` (experimental) | Só play.xbox.com. Resolução pedida ao servidor no `POST .../sessions/cloud/play`: `1080p` declara `osName: windows` e tela 1920×1080 (`x-ms-device-info`); `1080p-hq` declara `tizen`; `1440p` declara `tizen` com tela 2560×1440 e reescreve as mensagens dos canais de dados (ver [play-xbox-com.md](play-xbox-com.md)), sem garantia de que o servidor entregue; `auto` deixa o pedido do site (720p no Poco F7). Vale no próximo jogo |
| `preventDrops` | booleano (padrão `true`) | Só play.xbox.com. Impedir queda de resolução: o `getStats` que o site lê informa no máximo 8 ms de decodificação por quadro **entre duas leituras quaisquer** (acumulador virtual monotônico por objeto consultado e por stream; desde a v10.1.2, auditoria C11 — antes o limite valia só na média desde o início). A telemetria do script lê o valor real. Fixado por conexão na primeira leitura: vale no próximo jogo |

## Ações

- `api.update(patch)` (ignora valores iguais; grava no armazenamento após 400 ms sem mudanças), `api.reset()` (restaura o tratamento; mantém o HUD, `streamResolution` e `preventDrops`), `api.applyPreset(key)`, `api.preset()` → chave do perfil atual ou `custom`.
- `api.presets`: `{natural, console, sharp, clean, light}`, cada um com `{label, description, values}`.
- `api.restoreBudget()` → `boolean`: religa tudo o que a redução automática de GPU cortou, sem mudar os ajustes (o botão **Religar** dos avisos `aa-cut`, `temporal-cut` e `neural-cut`). O orçamento mede de novo do zero e pode cortar outra vez. Não há recuperação automática (auditoria C02).
- `api.diagnostic` (booleano, não salvo): colore a imagem para confirmar que o tratamento roda.
- `api.startMeasurement()` → `Promise<boolean>`; `api.measuring`; `api.exportMeasurement()` → baixa o JSON e devolve o relatório (formato abaixo) com `saved`. A medição é do player e é compartilhada pelos dois renderizadores: trocar de renderizador durante a gravação só abre outro segmento. Sem nenhum quadro tratado (`segments` vazio) nada é gravado e `saved` é `false`.
- `api.configText()` → JSON para "Copiar configuração".
- `api.copyText(text)` → `Promise<boolean>`: copia pela ponte do app Android ou pelo clipboard do navegador.
- `api.panelOpen`: o painel marca `true` enquanto está visível (liga a telemetria).
- `api.active`: há quadros tratados nos últimos 2,5 s.
- `api.directSupported()`: o navegador permite a captura direta.
- `window.BxAndroid` (só no app): `getRefreshRates()` (JSON), `getRefreshRate()` (taxa pedida; 0 = sistema), `setRefreshRate(hz)`, `getDisplayHz()` (taxa real do painel agora), `getGpuBusy()` (carga da GPU inteira em %, ou -1 se o sistema negar a leitura), `getAppInfo()`, `copyText(text)` e `saveFile(nome, mime, texto)` (Downloads/xCloud ImageFilter; usada pela exportação da medição). Só respondem com a página no xbox.com.

## Estado — `api.status` (atualizado a cada quadro e a cada segundo)

- `mode` (`waiting`, `ready`, `filtered`, `cas`, `original`, `diagnostic`, `error`), `error`, `frames`, `lastFrame` (Date.now), `resolution` (`"1920×1080 → 2276×1280"`), `display` (altura física do vídeo na tela), `fpsTreated` (quadros novos tratados por segundo), `fpsShown` (quadros enviados ao canvas por segundo). O campo legado `fps` acompanha `fpsTreated`.
- `gpuP95` (ms ou `null`), `measurement` (`gpu` ou `cadence`), `adaptation` (motivo da última redução automática).
- `busySkipped` — quadros deixados sem tratamento desde o carregamento porque a GPU ainda tinha 2 quadros em voo (`BxRestoration.MAX_IN_FLIGHT`): a fila não cresce, a cadência mostrada cai e o orçamento se adapta (auditoria 10.2.4, E1). Os dois motores expõem `busy()` e `inFlight`.
- `cuts` — todas as reduções do orçamento atual, em ordem: `{step (temporal|output|antialias|neural|deband|cleanup|enhance), reason, revision, at, source (timer|cadence)}`. Um corte posterior não esconde mais os anteriores (auditoria C02).
- `gpuLimit` — limite de GPU em uso, em ms: o ajuste, ou o dobro com o stream a 30 FPS; `0` quando desligado, `null` antes do primeiro quadro. Os cortes recomeçam quando a faixa muda (3 s seguidos até 40 FPS ou a partir de 50).
- `effective` — o que o último quadro realmente rodou, tirado do mesmo plano que desenha (`BxRestoration.planEffective`): `{mode, neural, temporal, antialias, antialiasPath ('separate' depois do temporal, 'fused' no passe espacial, null), cleanup, deband, debandTaps, chroma, detail, scaler, final, requested: {...valores pedidos}, cuts: {temporal, antialias, neural, deband, cleanup, enhance, output}, revision}`. As forças já incluem a adaptação à compressão e o orçamento. O painel marca **Cortado** nos sliders de Antialiasing e Estabilidade e há avisos `aa-cut`/`temporal-cut`.
- `neural` — estado da Reconstrução neural no motor que desenha: `off` (valor 0 ou Comparação fora de Tratada), `running`, `no-float` (sem `EXT_color_buffer_float`: a rede nunca roda), `cut` (desligada pela redução automática de GPU). Em `no-float` e `cut` há um aviso (`neural-float`, `neural-cut`).
- `gpuEstimate` — sem cronômetro de GPU (`measurement: 'cadence'`, ex.: WebView do Android): `{p50, p95, count, fenceScope}` em ms, do início do tratamento até o marcador inserido na fila da GPU (fence a cada 0,5 s, últimos 30). É um limite superior (inclui trabalho na fila), só para exibição; a redução automática continua pela cadência. `null` com cronômetro ou antes da primeira leitura.
- `pacing` — ritmo dos envios ao canvas (2 s): `{meanMs, deviationMs, p95Ms, hitches, frames}`.
- `intervals` — intervalos entre envios de quadros ao canvas (ms), últimos 240, para gráficos.
- `intervalsTotal` — contador monotônico de intervalos registrados (muda a cada quadro exibido; serve de assinatura para redesenhar gráficos).
- `origin` — `{server, arrival}` (como `pacing`), `arrivalNetwork`, `presented`, `missed` (quadros pulados antes do tratamento em 2 s). No caminho de vídeo, `server` usa pares consecutivos e exige pelo menos três intervalos válidos e 75% de cobertura. Na captura direta sem `VideoFrame.metadata().receiveTime`, `arrival` é a entrega do quadro ao script (inclui decodificação e atrasos da thread principal) e `arrivalNetwork` é `false`: o painel não o classifica como rede.
- `fluidity` — `{mode, extraMs, dropped}` ou `null`.
- `capture` — `{active, frames, reason}`: captura direta em uso, quadros recebidos dela, motivo de fallback.
- `smoothing` — `{requestedMs, state, ...}` (`waiting`, `unsupported`, `requested`, `partial`, `error`).
- `net` — `{codec, profile, fpsReceived, decoder (hardware|software|unknown), implementation, decodeMs, bufferMs, rttMs, bitrateMbps, lossPct, qp, frames, framesDropped, freezes, width, height, bitsPerPixel}` ou `null`. `qp` é `null` quando o navegador não informa `qpSum`; `bitsPerPixel` são os bits codificados por pixel de cada quadro no último segundo.
- `adaptive` — `null` ou, conforme a origem (recomeça quando muda o stream de entrada — `id`/SSRC —, o codec ou o tamanho do quadro; o QP só é usado com H.264, outros codecs usam a estimativa pela taxa de bits; amostras de bits por pixel expiram após 60 s — auditoria C08):
  - `{source: 'qp', qp, qpMean, level (0–1), scales:{cleanup, deband, detail}}`;
  - `{source: 'bitrate', qp: null, qpMean: null, qpEstimate, bitsPerPixel, level, scales}`: sem QP no navegador. Usa o percentil 80 dos bits por pixel do último minuto (mínimo 5 s; segundos com menos de 10 quadros ficam de fora). 0,12 bit/pixel equivale ao QP 28 (neutro) e cada dobro, a 4 QP a menos (`BxRestoration.qpFromBitsPerPixel`).
- `panelHz` — taxa real do painel (ponte `BxAndroid.getDisplayHz()`), `null` fora do app. Com ≥ 90 Hz e ~60 FPS recebidos entra o aviso `panel-hz`.
- `gpuBusy` — carga da GPU inteira em % (ponte `BxAndroid.getGpuBusy()`, sysfs do Adreno), `null` fora do app ou quando o sistema nega a leitura. Sem ela, o HUD mostra `≈N%` só quando há tempo de GPU medido (timer do WebGL2 ou timestamps do WebGPU): tempo do tratamento sobre o tempo de quadro. Sem medição (WebGL2 no WebView do Android, onde só existe a estimativa por fence) mostra `—`: a estimativa inclui a fila e chegou a 190–650% no Poco F7.
- `stream` — só play.xbox.com (`BxPlayStream.info()`; `null` antes de o host ler): `{resolution, preventDrops}` (ajustes atuais), `request` (o que o último `POST .../play` pediu: `{at, resolution, osName, from (osName original do site), header (se o x-ms-device-info foi reescrito), preventDrops}` ou `null`), `capActive` (o limite alterou um `getStats` do site nos últimos 5 s), `capMs` (8), `realDecodeMs` (média real de decodificação desde o início do stream, do último relatório limitado), `capCalls`, `error`. Também vai em `configText()` e no `status` da medição.
- `net.decodeMs` e o `decodeMs` da linha do tempo da medição são sempre o tempo **real**: `BxRestoration.readStats(alvo)` chama o `getStats` nativo guardado pelo prelude (`BxPlayStream.realStats`), não o limitado que o site vê.
- `warnings` — lista `{level: 'error'|'warn'|'info', key, text}` (renderizador, bitrate limitado, resolução, decodificação por software, perda de pacotes, saída acima da tela, rede neural pedida e não rodando, erro do motor, `prevent-drops` quando o limite de decodificação está agindo).

## Medição — relatório de `api.exportMeasurement()` (`schema: 4`)

Schema 4 (v10.1.2, auditoria C09/C10): `frames` por quadro, `presentation` por segmento, a série `treated`, e os intervalos `display`/`wait` atribuídos ao segmento do quadro **apresentado** (antes iam ao segmento do último quadro renderizado, que com Fluidez podia ser outro).

Arquivo `bx-v<versão>-diagnostics-<timestamp>.json` (hoje `bx-v10.1.2-diagnostics-…`). No app Android vai para Downloads/xCloud ImageFilter; no navegador, para a pasta de downloads.

- `metadata`: `userAgent`, `renderer`, `api` (`webgl2` ou `webgpu`), `timer` (cronômetro de GPU), `gpuMethod` (`timer`, `timestamp`, `fence` ou `null`), `floatTargets`, `gpu` (`{renderer, vendor}` desmascarados por `WEBGL_debug_renderer_info` quando o navegador expõe; `null` quando não), `spatialPrecision` (`highp` ou `mediump`, perfil das variantes do `spatial`), `parallelCompile` (`KHR_parallel_shader_compile` disponível), `warmMs` (tempo de compilação no construtor do motor WebGL2: programas e variantes pré-aquecidas), `screen` (`width`, `height`, `dpr`, `refreshPref` do app), `refreshMeasuredHz` (mediana de 30 quadros de animação no início), `app`, `capture`, `smoothing`, `initial` (contadores do vídeo e do WebRTC).
- `segments`: um por configuração distinta (voltar a uma configuração continua o segmento). Campos de cada um:
  - `config` (ajustes, `effective`, `source`, `output` e `renderer`: `webgl2` ou `webgpu`), `frames`, `durationMs`, `drawFps`, `pacerDropped` (quadros descartados pela Fluidez) `videoSkipped` (quadros que o `<video>` não apresentou, no caminho de vídeo) e `gpuBusySkipped` (quadros deixados sem tratamento com a GPU ocupada);
  - `passes`: as sequências de passes executadas, em ordem decrescente de quadros, cada uma `{sequence, frames}`. `sequence` lista os passes na ordem em que rodaram, separados por vírgula: `upload` (textura do vídeo no WebGL2; no WebGPU `import` é a cópia da textura externa e `upload` a cópia pela fila), `nnFeatures`, `nnApply`, `spatial@<perfil>` (variante compilada, ex.: `spatial@mediump.1.1.4.1.0.0.1.1.0`; o último campo é a Estabilidade fundida) ou `spatial` (shader genérico enquanto a variante compila — conta à parte, no mesmo segmento), `spatialCompute`, `copy`, `temporal` (só sem filtros espaciais; com eles, a Estabilidade vai dentro do `spatial`), `antialias`, `easu` e o passe final com o `filterId` (`casFiltered#1` = USM, `#2` = CAS; `cas#2`, `rcas`, `sgsr`). Com Fluidez o passe final é **agendado** para `present()` e termina em `@present` — a sequência é a agendada; quantos desses passes finais rodaram de fato está em `presentation`;
  - `presentation`: `{finalScheduled, finalExecuted, presented, discarded, repeated}` — passes finais agendados para `present()` (ou executados direto), passes finais executados, quadros que chegaram ao canvas, quadros descartados pela Fluidez sem nunca aparecer (o passe final deles não rodou) e reapresentações do mesmo quadro;
  - `final`: `{name, filterId}` do último passe (`filterId` `null` quando não há);
  - `gpu` (`{method, fenceScope, count, p50, p95, p99, samplesMs}`; `method` é como o motor do segmento mediu: `timer` (WebGL2 com cronômetro), `timestamp` (WebGPU) ou `fence` (WebGL2 sem cronômetro: tempo até concluir, limite superior que inclui a fila), `null` sem amostra);
  - `gpu.fenceScope` indica se a fence cobre os comandos até o passe final (`full-frame`), antes do passe final adiado (`before-final`) ou se há amostras das duas coberturas (`mixed`).
  - intervalos, cada um com `{count, meanMs, p50, p95, p99, maxMs, deviationMs, hitches, samplesMs, samplesTruncated}`:
    - contagem, média, desvio e máximo são exatos; os percentis vêm de faixas de 0,1 ms;
    - `hitches` conta intervalos acima de 1,5× a mediana e é `null` em `wait`, `cpu`, `late` e `pipeline`;
    - intervalos que atravessam a página oculta (troca de app) ficam de fora;
    - `display`: entre os fins de submissão de quadros novos ao canvas;
    - `arrival`: entre quadros chegando ao tratamento (veja `origin.arrivalNetwork`);
    - `server`: entre os tempos de captura no servidor (RTP no vídeo e na captura direta; sem `rtpTimestamp` no `VideoFrame`, o timestamp do quadro, que segue a entrega);
    - `wait`: espera de cada quadro na Fluidez;
    - `cpu`: tempo na thread principal de cada quadro tratado (`updateFrame` ou `renderDirect`, da entrada até depois de publicar o estado), só com a medição ativa;
    - `late`: fim do processamento menos o `expectedDisplayTime` do quadro (metadados do `requestVideoFrameCallback`), ou seja, quanto o tratamento terminou depois da exibição prevista do quadro de vídeo. O callback do rVFC roda no passo de renderização da vsync prevista ou da seguinte, então a série fica em ≈ 0 ou ≈ um intervalo de vsync (16,7 ms a 60 Hz) e cresce quando a thread principal atrasa; leia a cauda superior (p95/p99/`maxMs`). Negativo só se o processamento terminou antes da exibição prevista. Só no caminho de vídeo, com a medição ativa;
    - `pipeline`: `presentationTime − receiveTime` do mesmo quadro, quando o navegador informa os dois (WebRTC); só no caminho de vídeo. É a entrega do **vídeo sem tratamento** à composição, não do canvas tratado;
    - `treated`: do recebimento do quadro (`receiveTime` do rVFC, ou `VideoFrame.metadata().receiveTime` na captura direta) até a submissão da imagem tratada ao canvas (`present()` com Fluidez; fim do desenho sem ela), medido por quadro e no segmento dele. Não inclui compositor nem tela e **não é input lag** (controle → fóton exige medição externa).
- `frames`: `{columns: ['id','segment','renderedMs','presentedMs','state'], rows, truncated}` — uma linha por quadro renderizado (até 20 mil): índice do segmento, ms desde o início da gravação em que foi renderizado e apresentado, e `state` `p` (apresentado), `d` (descartado) ou `r` (pendente ao exportar).
- `events`: até 500 eventos datados `{t (s desde o início), type, ...}`; `eventsTruncated` marca o corte. Tipos: `compile` (`name` do programa ou da variante do `spatial`, `ms` da finalização bloqueante, `wait`, `frames` que o genérico desenhou enquanto compilava; `name: 'programs'` com `count` quando o motor é criado durante a gravação), `compile-failed`, `target` (alocação ou realocação de alvo: `name`, `w`, `h`, `bytes`, `realloc`), `degrade` (`reason`, `revision` e `step` da redução automática), `renderer` (`to`: `webgl2`/`webgpu`), `renderer-failed` (`reason`), `fluidity` (`mode`), `capture` (`active`, `reason`) e `resize` do canvas (`from`, `to`).
- `timeline`: uma linha por segundo, até 1 hora. Campos: `t` (s desde o início), `fpsReceived`, `fpsTreated`, `fpsShown`, `bitrateMbps`, `lossPct`, `rttMs`, `decodeMs`, `bufferMs`, `qp`, `bitsPerPixel`, `level`, `gpuMs`, `waitMs`, `decoderDropped`, `freezes`, `capture` (`direct`/`video`), `panelHz` (taxa real do painel), `gpuBusy` (carga da GPU inteira, %), `width` e `height` da fonte, `display` (altura física do vídeo na tela) e `refreshHz` (taxa pedida ao app, `BxAndroid.getRefreshRate()`; `null` fora dele).
- `final` (contadores no fim), `net` e `status` (`capture`, `fluidity`, `adaptive`, `smoothing`, `pacing`, `origin`, `gpuP95`, `gpuEstimate`, `measurement`, `neural`, `adaptation` (motivo da última redução automática, `budget.reason`), `cuts`, `effective`, `busySkipped`, `display`, `resolution`, `renderer` (cópia de `status.renderer`), `warnings`).
- Limites (`sampleLimit`): até 300 mil amostras brutas de intervalos por grupo — um grupo para os intervalos de quadro (`display`, `arrival`, `server`, `wait`; ≈ 21 min a 60 FPS com Fluidez, como no schema 2) e outro para os custos por quadro (`cpu`, `late`, `pipeline`, `treated`) —, 120 mil de GPU, 3.600 linhas na linha do tempo, 500 eventos, 20 mil linhas em `frames` e 256 configurações. Os resumos continuam além do corte; `truncated` indica que algum limite foi atingido.
- Fora da medição nada disso custa: o rastro de passes e as séries só existem com a gravação ativa (checagens triviais por quadro).

O construtor do motor WebGL2 (`BxRestoration.Engine(gl, shaders, {settings})`) e `BxWebGPU.create(canvas, {settings})` recebem os ajustes atuais e pré-aquecem a variante do `spatial` que eles usam junto com a dos padrões, para a compilação não acontecer dentro dos primeiros quadros (auditoria F8).
