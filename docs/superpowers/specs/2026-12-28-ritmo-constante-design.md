# v11.0.2: ritmo constante e filtros que não somem

Estado: **aprovado por Matheus em 2026-12-28**, com uma mudança de ordem: o teste antes da publicação é no Mac (jogo real no navegador do Orca), e o Poco é medido por ele depois de publicada. A Parte 3 depende dessa medição e fica para a versão seguinte.

## O que ele quer e por quê

Jogar no Poco F7 com a sensação do console nativo a 30 FPS constantes. As microtravadas quebram a imersão. Palavras dele: "o frame time para mim é primordial"; joga no controle e aceita mais atraso. Depois do ritmo, quer a melhor imagem possível dentro do WebView, em WebGL2 e WebGPU, principalmente em jogos de muito movimento (Forza).

## O que foi encontrado

Fontes: três prints da v11.0.1 no Poco (Forza Horizon 5), leitura do código e simulação do `createPacer` publicado. **Nada disto foi medido no aparelho ainda.**

1. **A Fluidez desiste depois de um pico.** Em `createPacer`, se a espera calculada passa de 1,5 quadro (50 ms a 30 FPS), o quadro sai 3 ms depois de chegar, sem ritmo. Na Máxima, um pico fica 90 quadros (3 s) na conta. Na simulação, um único atraso de 45 ms tirou 62 quadros do ritmo em 7 s; sem essa regra, 4. O print 1 tem o mesmo desenho: um pico e a linha serrilhada por alguns segundos.
2. **A espera sobe e desce a cada atraso.** Subir segura um quadro a mais na tela, e isso também é uma travada.
3. **Nada prende o quadro à atualização da tela.** Quando o horário cai perto da virada de uma atualização, qualquer oscilação de 1 ms vira 16,7 ms na tela.
4. **A Estabilidade foi desligada pela redução automática.** O tratamento custa cerca de 9 ms (p95) dos 33 ms disponíveis a 30 FPS. A cor amarela do número indica limite de 10 ms. O limite é o mesmo a 30 e a 60 FPS, e o corte não volta sozinho: um corte feito no menu a 60 FPS vale para a partida a 30.

O `≈28%` do HUD é a fatia do tempo de quadro usada pelo tratamento, não a ocupação total da GPU.

## Abordagens

| Abordagem | Ganho | Custo |
| --- | --- | --- |
| **A. Espera fixa na Fluidez (escolhida)** | Esconde atrasos menores que a espera; vale para WebGL2 e WebGPU | Mais atraso no controle |
| B. Espera no navegador (Suavização) | Pouco código | O navegador decide quando soltar o quadro; não corrige a virada da tela |
| C. Cliente nativo já | Controle total de decodificação e apresentação | Meses, risco de termos de uso, e não melhora os pixels de origem |

A escolha da A vem da prioridade que Matheus declarou ao ver as três. A aprovação deste documento confirma.

## Desenho

### Parte 1: ritmo (`createPacer`, modo Máxima)

- Espera = trânsito usual recente (percentil 60 de 90 quadros, para valer também com quadros que chegam em pares) + uma folga fixa. Um pico isolado não muda a espera.
- Quadro atrasado aparece assim que chega. A tela fica uma atualização mais tarde em vez de correr para recuperar: correr quebrava o ritmo duas vezes por pico. Mudança de 2026-12-28, depois de medir com WebRTC real em laço local.
- A troca de quadro fica presa à atualização da tela já em uso. Ela adianta uma atualização quando, naquela posição, todo quadro dos últimos 10 s ainda teria chegado na hora com 4 ms de sobra. Assim a espera volta a no máximo uma atualização acima da de um stream sem atrasos, em qualquer fase da tela, num passo só por atualização devolvida. Sem esperar os 10 s, adianta em três casos: mais de 1,8 atualização de atraso, fila cheia (o próximo quadro empurraria um para fora) e espera recém-refeita (menos de 1 s de trânsitos).
- A 60 FPS em tela de 60 Hz não há atualização sobrando entre dois quadros: devolver a espera pula um quadro.
- Mudança permanente de atraso (troca de rota da rede) reajusta em até 1 s.
- A regra de 1,5 quadro sai deste modo.
- A cadência vem da média de vãos de seis intervalos, não da mediana: com servidor irregular a mediana escapava dos 30 FPS, e com quadros que alternam cedo e tarde ela lia 30 FPS como 15 e 60 como 30. Um intervalo longo entre dois normais é um quadro que faltou e conta como dois. 30 e 60 FPS são exatos quando a média fica a até 5% deles; um jogo preso em 28 FPS segue o próprio ritmo.
- Cada quadro anda um período na grade, mesmo oscilando. Só um intervalo mais de 0,7 período fora muda isso: quadro que faltou, ou quadro logo depois de um atrasado.
- **Relógio.** Na captura direta só a Máxima usa a hora do servidor (RTP); a Equilibrada segue o `frame.timestamp`, como na v11.0.1. Trocar de modo recomeça o relógio e mantém a fila. A fonte muda, nos dois sentidos, depois de 30 quadros seguidos do outro tipo (ou de maioria deles por mais tempo); um quadro sem RTP isolado tem a hora estimada. O Auto decide pela hora do servidor em qualquer modo, e o intervalo sobre um quadro sem ela conta para os quadros que cobre.
- **Hora da tela.** A Máxima conta atualizações pela hora do refresh que o navegador passa ao rAF, não pela hora em que o callback roda.
- **Folga inicial: 17 ms.** Equilibrada e Desligada não mudam. Auto passa a usar a nova Máxima a 30 FPS e mantém a regra atual a 60 FPS. Trocar de modo não pode descartar quadros prontos.

Simulação a 30 FPS em tela de 60 Hz, 3 sementes de 10 minutos, média por minuto:

| Cenário | Versão | Fora do ritmo | Travadas | Espera |
| --- | --- | --- | --- | --- |
| Servidor irregular, 10 picos de 15 a 60 ms | Auto 11.0.1 | 354,9 | 49,2 | 29,6 ms |
| | Nova, folga 17 ms | 18,1 | 1,6 | 36,9 ms |
| | Nova, folga 33 ms | 10,2 | 0,1 | 52,9 ms |
| 6 picos de 40 a 80 ms | Máxima 11.0.1 | 188,4 | 23,3 | 20,0 ms |
| | Nova, folga 17 ms | 17,9 | 3,5 | 38,0 ms |
| | Nova, folga 33 ms | 11,5 | 1,3 | 53,9 ms |

A rede da simulação é inventada. Os números comparam as versões entre si; não preveem o Poco.

A tabela é de antes da regra de ficar mais tarde. Com ela, a 30 FPS em tela de 59,95 Hz, 5 minutos, média de 6 fases da tela:

| Cenário | Regra | Travadas/min | Fora do ritmo/min | Espera |
| --- | --- | --- | --- | --- |
| Rede boa | correr | 0 | 2,8 | 37 ms |
| | ficar mais tarde | 0 | 2,8 | 37 ms |
| Pico de 45 ms a cada 3 s | correr | 16,8 | 37,3 | 38 ms |
| | ficar mais tarde | 0,7 | 4,3 | 54 ms |
| Trânsitos reais do Forza no Mac | correr | 30,7 | 83,5 | 37 ms |
| | ficar mais tarde | 13,9 | 39,9 | 49 ms |

Depois da avaliação de 2026-12-28 a volta passou a olhar a sobra dos últimos 10 s. Mesma tela, mesma simulação:

| Cenário | Regra | Travadas/min | Fora do ritmo/min | Espera |
| --- | --- | --- | --- | --- |
| Rede boa | mais de uma atualização de sobra | 0 | 2,6 | 37 ms |
| | final | 0 | 2,8 | 28 ms |
| Pico de 45 ms a cada 3 s | mais de uma atualização de sobra | 0,9 | 4,6 | 54 ms |
| | final | 0,7 | 4,3 | 55 ms |
| Pico de 45 ms a cada 20 s | mais de uma atualização de sobra | 1,0 | 5,1 | 46 ms |
| | final | 2,8 | 9,9 | 38 ms |

### Parte 2: redução automática (`createBudget`)

- O limite escolhido no painel vale para 60 FPS. A 30 FPS ele dobra, porque há o dobro de tempo por quadro.
- Quando o jogo muda de faixa (60 para 30 ou o contrário), os cortes são refeitos do zero. Até 36 FPS é a faixa de 30; a partir de 42, a de 60; entre os dois fica a faixa em uso.
- Dentro da mesma faixa continua sem volta automática, para o filtro não ligar e desligar durante o jogo.

### Parte 3: imagem em movimento

Religar a Estabilidade melhora só as áreas paradas: ela descarta o histórico onde há movimento. A pista e a grama em velocidade dependem da compressão do vídeo e da força dos filtros. Halo, nitidez e força em movimento entram nesta versão, com desenho próprio depois da medição no Poco.

## Medição

Antes do código, no Poco, com Forza e Gears 4: intervalos no servidor, na chegada e na tela, para saber quanto nasce na rede, na decodificação e na apresentação. Depois, 11.0.1 e 11.0.2 alternadas.

Pronto quando, no Poco:

- as travadas por minuto da tela caem pelo menos pela metade nos dois jogos;
- nenhum pico isolado deixa a linha serrilhada depois dele;
- a espera média da Fluidez fica em até 45 ms em rede boa (de 12 a 28 ms na simulação, conforme a fase da tela); em rede ruim pode passar disso, porque a tela fica mais tarde enquanto os atrasos se repetem;
- a Estabilidade continua ligada a 30 FPS, sem aquecimento maior que o da 11.0.1 em 20 minutos;
- Fable 5.2 e Codex 6.3 Astra concordam com a entrega.

Se os quadros chegarem na hora e ainda aparecerem atrasados, o limite é o WebView, e o cliente nativo ganha um estudo próprio.

## Fora do escopo

Reduzir o atraso do controle, 120 Hz, novos filtros, cliente nativo e novas opções no painel.

## Decisões minhas, para conferir

- Folga de 17 ms em vez de 33 ms: na simulação ela tira quase todas as travadas com cerca de 7 a 18 ms a mais de espera que a 11.0.1. Se a medição mostrar picos maiores no Poco, sobe para 33 ms.
- Dobrar o limite de GPU a 30 FPS em vez de criar outra opção.
