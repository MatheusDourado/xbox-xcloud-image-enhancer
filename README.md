# xCloud Enhanced

Tratamento de imagem na GPU e stream em 1080p para o Xbox Cloud Gaming. Roda no `play.xbox.com` (abrir `www.xbox.com/play` leva para lá), no navegador com Tampermonkey e num app Android próprio.

Projeto **não oficial**, sem vínculo com a Microsoft.

**Versão atual: v11.0.2.** Veja [notas da v11.0.2](docs/release-v11.0.2.md) e baixe em [Releases](https://github.com/MatheusDourado/xbox-xcloud-image-enhancer/releases/latest).

## O que faz

- **1080p no play.xbox.com.** No celular, o site novo pede 720p com H.264 *Baseline*. O xCloud Enhanced pede 1080p: o servidor responde H.264 *Main*, e o bitrate vai de ~6 para ~12 Mb/s.
- **Impedir queda de resolução.** Sem isso, o servidor volta a 720p em ~15 s, porque o site informa o tempo de decodificação do aparelho. Para o site, o app informa 8 ms. O tratamento e a medição continuam lendo o valor real.
- **Tratamento na GPU** (WebGL2, com WebGPU opcional):
  - limpeza de compressão, Degradês (debanding), Cor nas bordas (croma 4:2:0) e Detalhe;
  - Nitidez USM/CAS/RCAS;
  - ampliação FSR 1 EASU ou SGSR;
  - antialiasing, estabilidade em movimento e reconstrução neural, todos opcionais.
- **Fluidez:** cada quadro é tratado ao chegar e exibido num ritmo constante. Há também captura direta do decodificador.
- **HUD durante o jogo:** bitrate, decodificação, RTT, frametime e custo de GPU.
- **Medição exportável** (JSON, schema 3): segmentos por configuração, passes que rodaram, séries de CPU, folga e pipeline, e eventos datados.
- **Idioma:** painel, HUD e avisos em português, inglês ou espanhol, conforme a região da conta Xbox (outros idiomas usam inglês).
- **Botão flutuante "xCloud Enhanced"** no play.xbox.com: arrastável, com a posição salva e fora do menu do Xbox. O painel fecha ao tocar fora. Atalho **Alt+Shift+F**.

## Instalar

### Android

1. Baixe `xcloud-imagefilter-11.0.2.apk` em [Releases](https://github.com/MatheusDourado/xbox-xcloud-image-enhancer/releases/latest) e instale. O APK não vem da Play Store, então o Android vai pedir para permitir a instalação.
2. Abra **xCloud Enhanced** (ícone de nuvem com controle). É um app WebView que abre o play.xbox.com com o script já carregado.

Detalhes em [android/README.md](android/README.md).

### Navegador (Tampermonkey)

Instale um único script: `xcloud-enhanced.user.js`. Se você tinha os dois scripts da v10.2.6 (`better-xcloud-image-filter.user.js` e `xcloud-image-filter-play.user.js`), exclua os dois no Tampermonkey antes.

- O tratamento roda no `play.xbox.com`. Abrir `www.xbox.com/play` leva sempre ao `play.xbox.com` (página inicial).
- O painel abre pelo botão **xCloud Enhanced**. A resolução e o anti-queda ficam em **Desempenho e rede** e valem a partir do próximo jogo.

## Configuração recomendada

Valem para o Poco F7 (Snapdragon 8s Gen 4, HyperOS), medido em [docs/medicoes/poco-nfs-2026-11-09](docs/medicoes/poco-nfs-2026-11-09/CONCLUSOES.md). Devem servir de ponto de partida para outros aparelhos.

- **Tela em 60 Hz** (Configurações → Tela) **antes** de abrir jogos a 60 FPS.
  - A 120 Hz, a decodificação vai de ~9 para ~25 ms e a latência local de ~21 para ~47 ms.
  - A opção "Taxa da tela" do painel ainda não troca o painel no HyperOS.
  - Sair do app para as Configurações durante o jogo derruba o stream.
- **Resolução do stream: 1080p**, com **Impedir queda de resolução**. O "1080p HQ" deu o mesmo stream, e o xCloud não aceita H.264 High.
- **Renderizador: WebGL2.** No Adreno ele gastou ~2,3 ms a menos de GPU que o WebGPU, com a mesma latência.
- **Fluidez: Equilibrada.** O frametime fica mais regular por ~4 ms de espera.
- **Saída: Auto.** O SGSR custa ~0,5 ms a mais que a Nativa e melhora o ritmo.
- **Reconstrução neural:** custa ~5 ms de GPU em 1080p. Cabe a 30 e a 60 FPS com o aparelho frio; desligue se esquentar ou engasgar.
- **RTT inicial acima de ~50 ms:** saia e entre de novo na fila. Na mesma região, um servidor deu 24 ms e outro 73 ms.

## Controles

| Controle | Efeito |
| --- | --- |
| Resolução do stream (play.xbox.com) | Auto, 1080p (padrão; o app se apresenta como Windows) ou 1080p HQ (como TV Samsung). Vale no próximo jogo. |
| Impedir queda de resolução (play.xbox.com) | Ligado por padrão. O site informa 8 ms de decodificação ao servidor; o app mostra o valor real no aviso. |
| Nitidez | 0–10 (passo 0,5). USM só na luma, CAS ou RCAS, aplicada depois do tratamento e da ampliação, com limite de halo proporcional. |
| Compressão | Suaviza degraus de bloco em áreas lisas; protege bordas e textura. Pouco efeito acima de ~10 Mb/s. |
| Degradês | Remove faixas (banding) com até 8 px de amostragem, preservando a textura fina, com dithering na quantização. |
| Cor nas bordas | Reconstrói a cor 4:2:0 guiada pela luma nas bordas. |
| Detalhe | Realce de textura fina só na luma, com coring contra o ruído do encoder. Realça as mesmas frequências que a Nitidez: o excesso vira halo e cintilação. |
| Reconstrução neural | Rede pequena antes do tratamento espacial (só WebGL2). Qualquer valor acima de 0 custa o mesmo. |
| Estabilidade em movimento | Temporal experimental com busca de movimento; rejeita histórico ruim e cortes. |
| Antialiasing | Suavização direcional de bordas antes da ampliação. Comece em 0–25%. |
| Resolução de saída | Auto (altura física do vídeo na tela), Nativa, 1440p ou 2160p. Escalador EASU ou SGSR. |
| Fluidez / Captura | Desligada, Equilibrada, Máxima ou Auto (Máxima a 30 FPS ou com o servidor irregular, Equilibrada a 60 FPS estáveis); origem pelo elemento de vídeo ou direto do decodificador. |
| Aliviar GPU | Reduz etapas acima de 3, 6 (padrão) ou 10 ms a 60 FPS; a 30 FPS o limite dobra; **Nunca** mantém tudo. |
| Renderizador | Auto (WebGL2), WebGL2 ou WebGPU (experimental, volta sozinho para o WebGL2). |
| Comparação | Tratada, só nitidez (referência) ou vídeo original. |

**Valores iniciais:** Nitidez 2, Degradês 60%, Cor nas bordas 75%; Compressão, Detalhe, temporal, antialiasing e rede neural desligados; saída Auto com EASU; Aliviar GPU em 6 ms; Fluidez desligada; stream 1080p com anti-queda.

**Perfis prontos:** Natural (padrão), Console, Nítido, Bitrate baixo, Leve e Padrão v9. **Restaurar tratamento** volta aos padrões e mantém o HUD.

A API do painel e o formato da medição estão em [docs/api-imagefilter.md](docs/api-imagefilter.md).

## Desempenho e limites

- O painel mostra a GPU no p95. No WebGL2 do Android não há cronômetro de GPU: o valor vem de *fence*, que é um limite superior. No Poco ele superestima ~1,8× o tempo real. Para medir de verdade, use o Perfetto (`gpu_work_period`); veja [docs/historico/proxima-sessao-testes-poco.md](docs/historico/proxima-sessao-testes-poco.md).
- Acima do limite de "Aliviar GPU", o app desliga etapas nesta ordem: temporal, saída ampliada, AA, rede neural, degradês, compressão, detalhe e cor. As preferências salvas não mudam, e o painel mostra o que está efetivo.
- O tratamento não controla o bitrate do servidor nem recupera detalhes que a compressão descartou.
- O 1080p e o anti-queda dependem do comportamento atual do site (`/v5/sessions/cloud/play`, `x-ms-device-info`, `WebRtcStreamV1`) e podem parar de funcionar se a Microsoft mudar o site.

## Desenvolvimento

```sh
tools/check.sh rapido     # build, testes Node, lint (~5 s)
tools/check.sh completo   # + testes de navegador (Playwright)
```

O build precisa de Python 3.10+ (no macOS: `uv run -p 3.12 --no-project tools/build.py`). Guia para agentes de IA e esteira de desenvolvimento: [AGENTS.md](AGENTS.md). Índice da documentação: [docs/README.md](docs/README.md).

- `src/`: motor (`restoration-engine.js`), player de canvas (`player.js`), adaptador (`image-filter.js`), painel, HUD, host, prelude e redirecionamento da www (`src/play/`), shaders e WebGPU.
- `tools/build.py` gera `xcloud-enhanced.user.js` e `output/restoration.bundle.js`.
- `android/`: app WebView. O build está em [android/README.md](android/README.md).
- **Player de teste:** com `python3 -m http.server 8765 --bind 127.0.0.1`, abra `http://127.0.0.1:8765/player/` para comparar os modos sobre um vídeo local com o mesmo motor. `tools/make-test-videos.py` gera vídeos de teste (precisa do FFmpeg com libx264).
- **Testes no aparelho:** ferramentas e roteiro em `tools/device/` e em [docs/medicoes/poco-nfs-2026-11-09/scripts](docs/medicoes/poco-nfs-2026-11-09/scripts).

## Próxima versão

Prioridades em [docs/historico/proxima-build.md](docs/historico/proxima-build.md):
1. travar a tela em 60 Hz de verdade;
2. parar a composição sem quadro novo;
3. avisos de servidor distante e de limitação térmica;
4. rede neural e renderizador automáticos pela GPU real.

## Histórico

| Versão | Destaques |
| --- | --- |
| [v11.0.2](docs/release-v11.0.2.md) | Fluidez Máxima com folga fixa: um atraso da rede não tira mais o jogo do ritmo; Auto usa a Máxima a 30 FPS; o limite de GPU dobra a 30 FPS |
| [v11.0.1](docs/historico/release-v11.0.1.md) | O vídeo original aparece se o tratamento perder a GPU, e o tratamento volta sozinho; a captura direta segue o stream novo na reconexão |
| [v11.0.0](docs/historico/release-v11.0.0.md) | Sem o Better xCloud: um único userscript (`xcloud-enhanced.user.js`), player de canvas próprio, `www.xbox.com/play` leva ao `play.xbox.com` e o APK abre direto nele |
| [v10.2.6](docs/historico/release-v10.2.6.md) | Estabilidade de vetor zero: menos tremido de textura com a câmera parada e temporal de 6,2 para 2,0 ms de GPU no Poco F7 |
| [v10.2.5](docs/historico/release-v10.2.5.md) | Fila de GPU limitada a 2 quadros (frame time estável sob carga); temporal e AA separado no WebGPU |
| [v10.2.4](docs/historico/release-v10.2.4.md) | Fluidez Auto com detecção de lacunas e medição de quadros enviados ao canvas |
| [v10.2.3](docs/historico/release-v10.2.3.md) | Fluidez Auto: Equilibrada que passa sozinha para a Máxima quando o ritmo do servidor oscila |
| [v10.2.2](docs/historico/release-v10.2.2.md) | Botão Xbox volta a abrir o guia (sair do jogo) no app com play.xbox.com; cores da barra de atraso no painel |
| [v10.2.1](docs/historico/release-v10.2.1.md) | A Fluidez deixa de descartar quadros que chegam colados; uso de GPU só quando há medição real |
| [v10.2.0](docs/historico/release-v10.2.0.md) | Frame time e uso de GPU no HUD, aviso de tela a 120 Hz, voto de 60 Hz no app, pedido de 1440p experimental |
| [v10.1.3](docs/historico/release-v10.1.3.md) | Textos em português, inglês e espanhol, pela região da conta |
| [v10.1.2](docs/historico/release-v10.1.2.md) | Correções da auditoria da v10.1.1 |
| [v10.1.1](docs/historico/release-v10.1.1.md) | 1080p e anti-queda no play.xbox.com; nome, ícone e widget xCloud Enhanced; HUD estável; primeiros testes ao vivo no Poco |
| [v10.1.0](docs/historico/release-v10.1.0.md) | Correções da auditoria do play.xbox.com, avisos da rede neural, medição schema 3 |
| [v10.0.0](docs/historico/release-v10.0.0.md) | Renderizador WebGPU opcional (Specs 1–4) |
| [v9.8.0](docs/historico/release-v9.8.0.md) | Menos GPU no Poco: padrões novos, `mediump`, SGSR |
| [v9.7.1](docs/historico/release-v9.7.1.md) · [v9.7](docs/historico/release-v9.7.md) | Adaptação sem QP, captura direta, perfis, painel e HUD novos |
| [v9.6.1](docs/historico/release-v9.6.1.md) · [v9.6](docs/historico/release-v9.6.md) | Fluidez (ritmo constante na exibição) |
| [v9.5.1](docs/historico/release-v9.5.1.md) · [v9.4](docs/historico/release-v9.4.md) · [v9.3](docs/historico/release-v9.3.md) · [v9.2](docs/historico/release-v9.2.md) | Suavidade, latência por etapa, testes de codec, decodificação por hardware |
| [v9.1](docs/historico/analysis-v9.1.md) · [v9](docs/historico/analysis-v9.md) | Reconstrução neural; padrões por medição objetiva |
| [v8.6](docs/historico/validation-v8.6.md) · [v8.5](docs/historico/validation-v8.5.md) · [v8](docs/historico/validation-v8.md) | Nitidez no painel, Cor nas bordas, Detalhe, RCAS, limpeza seletiva |
| [v3–v7](docs/historico/validation-v3.md) | Motor WebGL2 em duas passagens, degradês, temporal e FSR 1 |

## Fontes e licenças

- Better xCloud: https://github.com/redphx/better-xcloud — MIT, redphx. O player de canvas (`src/player.js`) e o CAS/USM de referência (`src/shaders/cas.glsl`) foram reescritos a partir da versão 6.7.12. Até a v10.2.6 o script da www incluía o Better xCloud inteiro.
- FSR 1: https://github.com/GPUOpen-Effects/FidelityFX-FSR — MIT, AMD. Fonte original em `src/vendor/ffx_fsr1.h`; port GLSL em `src/shaders/easu.glsl`, com a licença preservada.
- libplacebo: https://github.com/haasn/libplacebo — referência conceitual do debanding; nenhum código foi copiado.
