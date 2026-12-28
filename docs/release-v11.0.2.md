# v11.0.2 — Ritmo constante e filtros que não somem a 30 FPS

Um userscript, `xcloud-enhanced.user.js` (`11.0.2`), e o app Android `11.0.2` (código 110002). [Versão anterior](historico/release-v11.0.1.md).

**Para atualizar:** instale o userscript novo por cima do anterior. No Android, o APK novo também instala por cima. As configurações salvas continuam.

- **Fluidez Máxima: um atraso da rede não tira mais o jogo do ritmo.**
  - Antes, um único quadro atrasado fazia a Fluidez desistir por até 3 segundos, e a imagem seguia irregular.
  - Agora ela segura uma folga fixa. O quadro atrasado aparece assim que chega e os seguintes continuam no ritmo.
  - Se os atrasos se repetem, ela fica uma atualização da tela mais tarde. Volta ao normal depois de 10 segundos sem precisar disso.
  - **O controle responde um pouco mais tarde.** Na simulação, a espera média foi de cerca de 37 ms com rede boa e 50 ms com rede ruim. Na v11.0.1, era de 15 a 30 ms. Se preferir menos atraso, use a Equilibrada.
- **Fluidez Auto usa a Máxima nos jogos a 30 FPS.** A 60 FPS estáveis, continua na Equilibrada.
- **Trocar o modo da Fluidez durante o jogo** não descarta mais os quadros que já estavam prontos.
- **Captura direta:** o ritmo passa a seguir o relógio do servidor quando o navegador informa esse tempo. Antes seguia a hora em que o quadro era entregue, que já traz o atraso da rede.
- **Filtros que sumiam a 30 FPS:** o limite de "Aliviar GPU" vale para 60 FPS e agora dobra a 30 FPS, porque cada quadro tem o dobro do tempo. Quando o jogo passa de 60 para 30 FPS ou o contrário, os filtros desligados por causa do limite voltam e são avaliados de novo.

Os filtros, os valores padrão e os shaders são os mesmos da v11.0.1.

## O que foi verificado

**Simulação**, comparando a Fluidez Máxima das duas versões com tela de 60 Hz. Os números comparam as versões entre si; não preveem o seu aparelho.

| Cenário a 30 FPS | Travadas por minuto na v11.0.1 | Na v11.0.2 |
| --- | --- | --- |
| Rede ruim inventada: servidor irregular e 10 atrasos por minuto | 196 | 3,5 |
| Atrasos gravados numa partida de Forza no Mac, com Wi-Fi ruim | 108 | 36 |

**Navegador automatizado**, com vídeo WebRTC real entre duas pontas na mesma máquina e um quadro atrasado em 45 ms: depois do atraso, a v11.0.1 mostrou fora do ritmo de 57 a 67 de cerca de 70 quadros. A v11.0.2 não mostrou nenhum, em cinco repetições.

**Jogo real no Mac:** **[PREENCHER ANTES DE PUBLICAR: medição com 11.0.1 e 11.0.2 alternadas]**

## Ainda sem medição

- Poco F7 e o app Android (WebView): nenhum número desta versão vem do aparelho.
- Atraso total do controle.
- Custo e aquecimento da GPU com mais filtros ligados a 30 FPS.

## Limites conhecidos

- Num jogo preso em 28 FPS, a Máxima usa o ritmo de 30 e repete um quadro cerca de 50 vezes por minuto na simulação, mais que na v11.0.1. A Equilibrada não faz isso.
- Em telas onde 30 FPS não cabem em atualizações inteiras (75 Hz, por exemplo), os quadros alternam entre duas durações.
- Sem cronômetro de GPU no navegador, a redução automática segue a cadência, então dobrar o limite não muda nada. Só os cortes recomeçam na troca de faixa.
