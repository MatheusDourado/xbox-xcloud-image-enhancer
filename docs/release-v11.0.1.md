# v11.0.1 — Vídeo original quando o tratamento perde a GPU

Um userscript, `xcloud-enhanced.user.js` (`11.0.1`), e o app Android `11.0.1` (código 110001). [Versão anterior](historico/release-v11.0.0.md).

**Para atualizar:** instale o userscript novo por cima do anterior. No Android, o APK novo também instala por cima. As configurações salvas continuam.

- **Correção: a imagem podia sumir com o jogo rodando.**
  - Quando o sistema tirava a GPU do tratamento e não devolvia, a tela do jogo ficava branca. O vídeo seguia tocando, invisível, por baixo.
  - Agora, se isso durar mais de 1 a 2 segundos, aparece o vídeo original, sem tratamento, e dá para continuar jogando.
  - Quando a GPU volta, o tratamento volta sozinho, assim que há um quadro novo pronto.
  - Numa falha mais curta, o tratamento volta direto, sem passar pelo vídeo original. Até lá, a tela ainda pode ficar em branco por um instante.
- **O vídeo original fica na tela até o primeiro quadro tratado estar pronto.** Se o tratamento não conseguir começar, você joga com o vídeo original.
- **Navegador sem WebGL2, ou falha ao iniciar:** o script tenta de novo a cada 5 segundos. Antes, sem WebGL2, tentava a cada quadro.
- **Fluidez com captura direta, na reconexão:** se o site trocar o stream no mesmo vídeo, a captura passa para o stream novo. Antes, podia continuar mostrando o antigo ou ficar desligada até você mudar a configuração.
- **WebGPU com captura direta:** a imagem não congela mais quando só o WebGL2 perde a GPU.
- **Escolher WebGPU enquanto o WebGL2 está sem GPU** traz o tratamento de volta.
- **Fluidez:** trocar de renderizador ou de resolução de saída não deixa mais a tela vazia até o quadro seguinte. Restam casos raros, durante uma falha da GPU: um quadro vazio se o WebGPU falhar ou se o WebGL2 voltar com o WebGPU ligado, e até 2 segundos em branco ao trocar do WebGPU para um WebGL2 ainda sem GPU.

Os filtros, os valores padrão e os shaders são os mesmos da v11.0.0.

Medido em jogo real no Mac (Forza Horizon 5), com a perda da GPU provocada: o vídeo original apareceu em cerca de 1,3 s e, com a GPU de volta, o tratamento voltou em menos de 1 s. Escolher WebGPU durante a perda trouxe o tratamento de volta em 0,1 s com captura direta e em 0,6 s pelo caminho de vídeo. A captura direta também seguiu funcionando quando o stream foi trocado no mesmo vídeo. O intervalo entre quadros ficou no nível da v11.0.0. Os outros itens foram verificados em navegador automatizado.

Ainda sem medição:
- Poco F7 e o app Android (WebView);
- uma perda real da GPU, e com que frequência ela acontece no uso normal.
