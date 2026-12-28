# v11.0.2 — Ritmo constante e filtros que não somem a 30 FPS

Um userscript, `xcloud-enhanced.user.js` (`11.0.2`), e o app Android `11.0.2` (código 110002). [Versão anterior](historico/release-v11.0.1.md).

**Para atualizar:** instale o userscript novo por cima do anterior. No Android, o APK novo também instala por cima. As configurações salvas continuam.

- **Fluidez Máxima: um atraso da rede não tira mais o jogo do ritmo.**
  - Antes, um único quadro atrasado fazia a Fluidez desistir por até 3 segundos, e a imagem seguia irregular.
  - Agora ela segura uma folga fixa. O quadro atrasado aparece assim que chega e os seguintes continuam no ritmo.
  - Se os atrasos se repetem, ela fica uma atualização da tela mais tarde. Depois de 10 segundos de rede boa, a espera volta a no máximo uma atualização (17 ms numa tela de 60 Hz) acima da que teria sem os atrasos.
  - **O controle responde um pouco mais tarde.** A Máxima guarda cerca de 1 quadro a 30 FPS e 2 a 60. Na simulação a 30 FPS, a espera média foi de 12 a 28 ms com rede boa e de cerca de 50 ms com rede ruim. Na v11.0.1, a Máxima esperava de 12 a 30 ms. Se preferir menos atraso, use a Equilibrada.
- **Fluidez Auto usa a Máxima nos jogos a 30 FPS.** Quem jogava a 30 FPS no Auto vinha da Equilibrada, com cerca de 8 a 17 ms de espera, e passa para os números acima. A 60 FPS estáveis, o Auto continua na Equilibrada.
- **Trocar entre Equilibrada, Máxima e Auto durante o jogo** não descarta mais os quadros que já estavam prontos, salvo se vários chegarem de uma vez no instante da troca. Mudar para Desligada ainda descarta os que esperavam para aparecer.
- **Captura direta com a Máxima:** o ritmo passa a seguir o relógio do servidor quando o navegador informa esse tempo. Antes seguia a hora em que o quadro era entregue, que já traz o atraso da rede. A Equilibrada continua como era. O relógio em uso aparece no relatório exportado, em `status.fluidity.clock`.
- **Filtros que sumiam a 30 FPS:** o limite de "Aliviar GPU" vale para 60 FPS e agora dobra a 30 FPS, porque cada quadro tem o dobro do tempo. Até 36 FPS conta como 30, e a partir de 42, como 60. Quando o jogo passa de 60 para 30 FPS ou o contrário, os filtros desligados por causa do limite voltam e são avaliados de novo.

Os filtros, os valores padrão e os shaders são os mesmos da v11.0.1.

## O que foi verificado

**Simulação**, comparando a Fluidez Máxima das duas versões com tela de 60 Hz. Os números comparam as versões entre si; não preveem o seu aparelho.

| Cenário a 30 FPS | Travadas por minuto na v11.0.1 | Na v11.0.2 |
| --- | --- | --- |
| Rede ruim inventada: servidor irregular e 10 atrasos por minuto | 196 | 3,5 |
| Atrasos gravados numa partida de Forza no Mac, com Wi-Fi ruim | 108 | 36 |

**Navegador automatizado**, com vídeo WebRTC real entre duas pontas na mesma máquina e um quadro atrasado em 45 ms: depois do atraso, a v11.0.1 mostrou fora do ritmo de 57 a 67 de cerca de 70 quadros. A v11.0.2 mostrou no máximo 1. É uma medição feita à mão, com cinco repetições nesta versão; a verificação automática do projeto roda o teste uma vez e aceita até 8%.

**Quadros do jogo real**, gravados no Mac em quatro trechos de Forza Horizon 5. Os mesmos quadros passaram pelas duas versões, com Fluidez Auto e captura direta. É um cálculo sobre a gravação, não a imagem na tela.

| Trecho | 60 Hz: v11.0.1 | 60 Hz: v11.0.2 | 75 Hz: v11.0.1 | 75 Hz: v11.0.2 |
| --- | --- | --- | --- | --- |
| Rede boa 1 | 48 | 10 | 38 | 25 |
| Rede boa 2 | 65 | 7 | 20 | 12 |
| Rede boa 3 | 118 | 15 | 53 | 27 |
| Rede ruim | 103 | 34 | 87 | 49 |

Travadas por minuto. A espera média a 60 Hz foi de 14 a 24 ms para 38 a 45 ms.

**Ao vivo no mesmo Mac**, em tela de 75 Hz, o ganho não apareceu: 27 travadas por minuto na nova com WebGL2 e 30 com WebGPU e mais filtros, contra 34 e 16 na v11.0.1. São trechos curtos, em partidas diferentes, e o Wi-Fi oscilou durante os testes. Pausas longas da rede continuam aparecendo nas duas versões.

## Ainda sem medição

- Poco F7 e o app Android (WebView): nenhum número desta versão vem do aparelho.
- Atraso total do controle.
- Custo e aquecimento da GPU com mais filtros ligados a 30 FPS.

## Limites conhecidos

- Em simulação, a Máxima ainda perde da v11.0.1 nestes casos:
  - quando os quadros não cabem em atualizações inteiras da tela (24, 40 ou 50 FPS a 60 Hz, 30 FPS a 75 Hz) e cerca de um terço deles chega uns 20 ms depois. A folga é fixa em 17 ms e não cobre isso;
  - quando a rede entrega os quadros em blocos de 100 ms a 60 FPS. Ela descarta menos quadros, mas o ritmo quebra mais vezes;
  - quando o jogo varia o tempo todo entre 27 e 30 FPS, com cerca de 15% mais quadros repetidos;
  - quando o navegador não informa o relógio do servidor e metade dos quadros chega uns 25 ms depois, ao acaso.
- A 60 FPS em tela de 60 Hz, a Máxima pula um quadro para devolver a espera, depois de 10 segundos de rede boa.
- Em telas onde 30 FPS não cabem em atualizações inteiras (75 Hz, por exemplo), os quadros alternam entre duas durações.
- Sem cronômetro de GPU no navegador, a redução automática segue a cadência, então dobrar o limite não muda nada. Só os cortes recomeçam na troca de faixa.
