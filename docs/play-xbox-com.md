# play.xbox.com: estudo e suporte experimental

> **Atualização de 2026-11-29 (desvinculação do Better xCloud):** há um único userscript, `xcloud-enhanced.user.js`. Ele trata só o `play.xbox.com`; em `www.xbox.com`, abrir `/play` leva ao `play.xbox.com` (`src/play/redirect.js`). O player de canvas é nosso (`src/player.js`), o CAS/USM de referência está em `src/shaders/cas.glsl` e `script.js` saiu do build. O APK abre em `https://play.xbox.com/` e injeta só esse script. Design: `docs/superpowers/specs/2026-11-29-desvincular-better-xcloud-design.md`. O texto abaixo é o estudo original, com os nomes de arquivo atualizados onde mudaram.

Estudo de 2026-11-07, feito sem login. A Microsoft passou a levar contas do `www.xbox.com/<locale>/play` para o novo `play.xbox.com`. O Better xCloud 6.7.x só roda no site antigo.

## 1. Better xCloud upstream

- **v6.7.13 (2026-11-07)**: só melhora o filtro Clarity Boost. A nota da release diz que o autor está portando para o `play.xbox.com` e pede para aguardar.
- **Branch `play.xbox.com`** em `redphx/better-xcloud`: tem só o commit inicial (2026-02-12), sem código.
- **`scripts/opt-out-play-xbox-com.user.js`**: script novo do autor, @match `https://play.xbox.com/*`. Ele para a página e vai para `https://play.xbox.com/migration/clear?…returnUrl=https://www.xbox.com/play`. Sem login, `GET /migration/clear?returnUrl=https://www.xbox.com/play` responde `302` para `https://www.xbox.com/play`. O mesmo opt-out existe na interface: foto do perfil > Exit preview.

Não há versão do Better xCloud para o site novo. O caminho seguido foi o item 2 abaixo.

## 2. O site novo, sem login

Build observado: `hotfix-1.0.2611.0612`, gerado em 2026-11-06T23:46Z.

- **Pilha**: React Router v7 com SSR e chunks do rolldown em `/assets/*.js`. As rotas ficam em `/assets/manifest-*.js`.
- **URLs**: não têm prefixo de locale.
  - Jogo na nuvem: `/stream/:productId/:productName?`, rota `CloudStreamRoute`, módulo `CloudConsoleStreamRoute-*.js`.
  - Remote Play: `/remoteplay/:consoleId`.
  - Outras: `/library`, `/game-pass`, `/store`, `/search`, `/products/:productId`, `/auth/msa/:action?`.
- **CSP**: `script-src` usa nonce e não tem `'unsafe-inline'`. `style-src` aceita `'unsafe-inline'`. `worker-src` aceita `blob:`. A CSP não bloqueia scripts injetados por gerenciador de userscript nem por `addDocumentStartJavaScript`/`evaluateJavascript` do WebView. O tratamento também não cria `<script>` nem worker, e os `<style>` dele são permitidos.
- **Cliente de stream**: `StreamSessionRequest` carrega `WebRtcStreamV1-*.js` sob demanda. Em `connectAsync(container)`:
  1. Reusa o primeiro `<video>` do container. Se não houver, cria um com `width/height 100%`, `object-fit: contain`, `autoplay`, `playsInline`, `tabIndex 0` e `role=application`, e o anexa ao container.
  2. Em `peerConnection.ontrack`, para a trilha de vídeo, faz `video.srcObject = e.streams[0]`. Em Tizen e similares usa um `MediaStream` com áudio e vídeo juntos.
  3. Ao desconectar, zera `srcObject` e remove o `<video>`.
- **Container**: o container vem de `gameStreamAdapter-*.js`: `div[data-testid="media-container"].w-full.h-full`, dentro de `div[data-testid="root-container"]`.
- **Renderização**: o cliente web não usa canvas, WebCodecs nem insertable streams. Há também um `NativeStreamingEnvironment` para hosts nativos (apps da Microsoft), que não se aplica a navegador nem ao nosso WebView.

**Conclusão**: o tratamento pode rodar no site novo sem as alterações do Better xCloud, ligado direto ao `<video>`. O motor (`src/restoration-engine.js` + shaders) já era independente, e o `player/` local usa o mesmo motor. O adaptador (`src/image-filter.js`) só precisa da classe `WebGL2Player` do upstream e de `STATES.currentStream.peerConnection`.

## 3. O que foi implementado

### Userscript `xcloud-enhanced.user.js`

É gerado por `tools/build.py`. Usa @match `https://play.xbox.com/*` e `https://www.xbox.com/*` (só para o redirecionamento), `@run-at document-start` e `@noframes`.

- **`src/play/prelude.js`**: envolve `RTCPeerConnection` em document-start (subclasse) para registrar a conexão que recebe vídeo. Isso alimenta telemetria, Suavização e adaptação à compressão.
- **Resolução do stream e Impedir queda de resolução** (também em `src/play/prelude.js`, instalados em document-start; ajustes `streamResolution` e `preventDrops` em "Desempenho e rede"; medição de 2026-11-09 no Poco F7, `docs/medicoes/poco-nfs-2026-11-09`):
  - O site novo se anuncia `osName: android` com o tamanho da janela (807×394 no Poco), e o servidor manda 720p H.264 Baseline 3.1. O `fetch` envolvido reescreve o `POST .../v5/sessions/cloud/play`: `settings.osName` e o cabeçalho `x-ms-device-info` (`dev.os` windows 22631.2715 desktop, tela 1920×1080). Com isso o servidor mandou 1080p H.264 Main 4.2. Mesmo mapeamento do Better xCloud: `1080p` → `windows`, `1080p-hq` → `tizen` (este não foi medido aqui).
  - **1440p (experimental, v10.2)**: `streamResolution: '1440p'` declara `tizen` e tela 2560×1440 no `POST`, e o `RTCDataChannel.prototype.send` envolvido reescreve o que o site envia, como fazem clientes nativos ([xCloudNative](https://github.com/Ricardex742/xCloudNative), MIT, `ChannelHandshake.kt`): na mensagem `/streaming/characteristics/dimensionschanged` do canal `message`, `preferredWidth/Height` e a área segura viram 2560×1440 com `supportsCustomResolution: true`; no canal `control`, `userRequestedResolutionUpdate` sai com `resolutionAlias: "1440"`. Se o site não enviar esse pedido, o prelude envia um depois das dimensões, uma vez por canal `control`. `status.stream.qhd` (`{dimensions, alias: 'site' | 'own' | null}`) diz o que foi reescrito na última sessão. O servidor escolhe o stream: nenhuma fonte prova que ele entrega mais que 1080p a este cliente, e isso ainda não foi medido no aparelho. A resolução recebida aparece no HUD e em `status.net.height`.
  - O servidor ainda derrubava o 1080p para 720p em ~15 s, inclusive no modo Original. O `WebRtcStreamV1` do site reporta ao servidor `frameDecodedTimeMs = receiveTime + currentDecodeTimeMs`, com `currentDecodeTimeMs = Δ totalDecodeTime / Δ framesDecoded` lido do `getStats` (~21 ms no Poco). Com `preventDrops`, o `getStats` de `RTCPeerConnection` e `RTCRtpReceiver` devolve ao site `totalDecodeTime` limitado a `framesDecoded × 8 ms`. O 1080p ficou a corrida inteira. É o princípio do "preventResolutionDrops" do Better xCloud, que muda o mesmo valor dentro do código do site.
  - A telemetria do script (`status.net.decodeMs`, `decodeMs` da medição) usa o `getStats` nativo guardado pelo prelude e continua vendo o tempo real. Com o limite agindo, o painel mostra o aviso "Impedir queda de resolução ativo" e `status.stream.capActive` fica `true`.
  - **Depende do comportamento atual do site**: o caminho `/sessions/cloud/play`, o formato do corpo e do `x-ms-device-info` e o cálculo do `WebRtcStreamV1` a partir do `getStats`. Um build novo do site pode ignorar ou mudar isso sem aviso. Os dois ajustes são lidos quando o jogo começa: mudar exige sair e entrar no jogo.
  - Custo: em 1080p a decodificação e a latência no aparelho sobem (achados 7 e 9 da medição). Se o vídeo atrasar ou travar, volte a Resolução do stream para Auto ou desligue Impedir queda de resolução.
- **Player de canvas**: `BaseCanvasPlayer` e `WebGL2Player` em `src/player.js`, reescritos a partir dos do Better xCloud 6.7.12 (MIT). O programa próprio do player só copia o vídeo (fallback sem tratamento).
- **`src/play/host.js`**:
  - **Detecção**: procura um `<video>` com `srcObject` que tenha trilha de vídeo `live`. Procura primeiro em `[data-testid=media-container]` e, se não achar, em qualquer `<video>`. Trailers e vídeos de destaque usam `src` e ficam de fora.
  - **Canvas**: cria um `WebGL2Player` com o canvas logo depois do vídeo, posicionado sobre ele com `pointer-events: none`. O vídeo fica com `opacity: 0`, não `display: none`, para que foco, teclado e ponteiro continuem indo para o elemento do site.
  - **O que aparece na tela** (v11.0.1): a classe `bxif-play-source` no vídeo decide. Ela mostra os canvas que vêm depois do vídeo e só então o esconde; se não houver canvas ali, o vídeo aparece. A classe só entra depois do primeiro quadro desenhado. Se o contexto WebGL2 que desenha seguir perdido por 1 a 2 s, ela sai e o vídeo original aparece; o player continua vivo. Quando um quadro novo é desenhado, pelo WebGL2 de volta ou pelo WebGPU, ela entra de novo. O canvas do WebGPU segue a mesma regra. Se o site remover um canvas ou mover o vídeo, a verificação de 1 s põe os canvas de volta logo depois dele.
  - **Sem WebGL2 ou com falha ao iniciar**: o player é descartado, o vídeo original continua na tela e a próxima tentativa só vem depois de 5 s.
  - **Fim e reconexão**: acompanha o fim do stream e a troca de `<video>` (verificação a cada 1 s e em mutações do DOM) e remove o canvas. Se o site só trocar o `srcObject` do mesmo `<video>`, o player fica e a captura direta recomeça na trilha nova (evento `emptied`).
  - **Painel**: o botão redondo **xCloud Enhanced** (ícone de nuvem com controle) fica sempre visível em `play.xbox.com`. Assim dá para ver que o script está rodando, já que o site novo não tem os ícones do Better xCloud. Sem posição salva, ele fica no canto inferior direito na navegação e na borda direita, a ~35% da altura, durante o jogo. Nunca fica nos 64 px do topo, onde estão o botão Xbox (menu do stream) e o cabeçalho do site. Dá para arrastá-lo (toque ou mouse; mover menos de 8 px conta como toque) e, ao soltar, ele encosta na borda lateral mais próxima, dentro da área segura. A posição fica salva (`localStorage`, `BxImageFilter.play.widget.v1`) e se ajusta ao girar a tela. Durante o jogo, some após 4 s sem ponteiro. **Alt+Shift+F** também abre o painel. As teclas digitadas no painel não chegam ao jogo. Esc fecha o painel, assim como um toque fora dele (o toque não chega ao jogo).
  - **Diagnóstico**: o topo do painel diz o que o script vê: "Nenhum jogo em andamento" (com a contagem de vídeos), "Stream encontrado" ou "Tratamento ligado ao vídeo do jogo", com a resolução. Se a hidratação do React remover o botão, ele é recolocado em até 1 s.
- **`www.xbox.com/*/play`**: o mesmo script só redireciona para `https://play.xbox.com/` (também na navegação interna do site). O tratamento não roda na www.

### App Android

- **Assets**: `android/build.sh` copia `xcloud-enhanced.user.js` como asset `enhanced.js`.
- **`MainActivity`**:
  - Registra um único document-start para `https://www.xbox.com` e `https://play.xbox.com`. O wrapper `wrap()` exige o frame do topo, um desses hostnames e execução única por documento.
  - A injeção tardia (`onPageStarted`, para WebView sem document-start) também cobre `play.xbox.com`.
  - `fromXbox()` aceita `play.xbox.com`, para que copiar configuração e salvar medição funcionem lá.
- `START_URL` é `https://play.xbox.com/`.

### CI

`build-release.yml` faz quatro coisas com o novo arquivo:

- confere se ele foi gerado (`git diff --exit-code`);
- roda `node --check`;
- inclui o arquivo no artefato;
- anexa o arquivo à release.

`tools/run-browser-tests.py` ganhou a suíte `play-harness.html`.

## 4. Testes feitos (sem login)

- **`tools/play-harness.py`**: roda num Chrome real. A página imita a estrutura do site novo (`media-container` > `<video>`), com `srcObject` vindo de um loopback WebRTC como faz o `WebRtcStreamV1`. Cobre:
  - nada é tratado sem stream;
  - a conexão rastreada continua sendo um `RTCPeerConnection` real;
  - canvas no lugar certo e cobrindo a área;
  - quadros tratados sem erro de GL (320×180 → 640×360, 30 FPS);
  - telemetria via `getStats` da conexão rastreada;
  - painel por botão e atalho, teclas isoladas, Esc;
  - remoção ao desconectar e retomada com novo `<video>`;
  - perda e volta do contexto WebGL2 (curta, longa e logo na criação), falta de WebGL2 e `init()` que falha.
- **Site real `play.xbox.com`** (home e uma rota `/stream/…`, sem login), com o script em document-start. Testei o userscript puro e também o texto exato do wrapper do Android. O script carrega e o `RTCPeerConnection` fica rastreado. Os únicos erros da página (`uhf-header` já definido e um 404) aparecem igualmente sem o script.
- **Suítes existentes e `node --test tests/*.cjs`**: passam.

## 5. Pendente: validação com o Matheus logado jogando

Nada abaixo dá para verificar sem conta:

0. **Script rodando**: na home logada, o botão **xCloud Enhanced** aparece no canto inferior direito e o painel diz "Script ativo em play.xbox.com".
1. **Detecção**: confirmar que o stream de `/stream/<produto>` cria o `<video>` dentro de `[data-testid=media-container]` e que o botão **xCloud Enhanced** aparece. No console: `BxImageFilter.playHost.player()` deve ser diferente de `null`, e `BxImageFilter.status.mode` deve estar em `filtered`.
2. **Imagem**: o canvas cobre o vídeo sem tarja nem deslocamento, em tela cheia e fora dela. A interface do site (menu do stream, toque) continua por cima.
3. **Entrada**: controle, teclado e toque chegam ao jogo com o canvas por cima.
4. **Telemetria**: o painel mostra codec, FPS recebido e bitrate. Se não mostrar, a conexão rastreada não é a do vídeo.
5. **Reconexão** e troca de jogo: o canvas some e volta, sem ficar duplicado.
6. **Remote Play** (`/remoteplay/:consoleId`): usa o mesmo `WebRtcStreamV1`, mas não foi visto.
7. **Android (WebView)**:
   - o site novo abre com o UA atual do app;
   - o document-start dispara em `play.xbox.com`;
   - o botão **xCloud Enhanced** responde ao toque e pode ser arrastado;
   - a resolução recebida não cai para 720p. O ajuste `1080p-hq` do wrapper antigo depende do Better xCloud e **não existe no site novo**.
8. **Medição**: salvar uma medição no Poco e no Dell para comparar o custo com o site antigo.

### Roteiro de teste para o Matheus (Windows/Chrome + Tampermonkey)

1. Os ícones do Better xCloud não aparecem no site novo, e isso é esperado: o Better xCloud não roda nele. O que indica que o script novo está ativo é o botão redondo **xCloud Enhanced** no canto inferior direito.
2. No Tampermonkey, exclua os scripts da v10.2.6 (`better-xcloud-image-filter.user.js` e `xcloud-image-filter-play.user.js`), crie um script novo e cole todo o conteúdo de `xcloud-enhanced.user.js`. Salve.
3. Abra `https://play.xbox.com`. O botão **xCloud Enhanced** deve aparecer já na home; abra-o e confira se o topo diz "Script ativo em play.xbox.com".
4. Entre num jogo na nuvem e espere a imagem aparecer. O botão sobe para a borda direita, a ~35% da altura (se não tiver sido arrastado antes), sem cobrir o botão Xbox do site.
5. No console (F12), confira:
   - `BxImageFilter.playHost.player()` não é `null`;
   - `BxImageFilter.status.mode` é `filtered`;
   - `BxImageFilter.status.resolution` mostra a entrada e a saída, por exemplo `1920×1080 → …`.
6. Abra o painel (botão **xCloud Enhanced** ou **Alt+Shift+F**). O topo deve dizer "Tratamento ligado ao vídeo do jogo". Compare **Vídeo original** com **Novo tratamento** na mesma cena. O painel deve mostrar codec, FPS recebido e bitrate.
7. Confira se o controle e o teclado continuam funcionando, inclusive em tela cheia.
8. Saia do jogo e entre em outro: o botão volta ao canto inferior direito (ou à posição salva), sobe de novo no outro jogo e a imagem tratada aparece uma vez só.
9. Se algo falhar, envie um print do painel aberto (o texto do topo) e o resultado de `BxImageFilter.status`.

## 6. Limites conhecidos no site novo

- **Sem os recursos do Better xCloud**: bitrate forçado (a resolução de 1080p agora é pedida pelo próprio script, seção 3), região, limite de FPS, MKB, controles de toque, barra de estatísticas e o renderizador/nitidez nativos. Os avisos do painel que leem preferências do Better xCloud ficam calados.
- **Sem navegação por controle**: o painel abre por botão (ponteiro/toque) ou teclado. Num Android TV só com controle, não há como abrir o painel até integrar com o menu do site novo.
- **Fragilidade**: a detecção depende de `srcObject` com trilha WebRTC e do `data-testid` do container. É o que há no build `hotfix-1.0.2611.0612`, e um build futuro pode mudar isso.
- **Opt-out não resolve para todos**: para o Matheus, "Exit preview" redireciona de volta para `play.xbox.com` (relato de 2026-11-07). Para a conta dele, este userscript é o único caminho para ter o tratamento. Quem ainda consegue sair do preview continua no site antigo, onde nada mudou.
