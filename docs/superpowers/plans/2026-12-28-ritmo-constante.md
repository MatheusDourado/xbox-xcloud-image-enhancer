# Plano: v11.0.2, ritmo constante

> **Para agentes:** execute tarefa por tarefa, com teste que falha antes do código. Os passos usam caixas (`- [ ]`).

**Objetivo:** a Fluidez Máxima esconde atrasos isolados sem perder o ritmo, e a redução automática de GPU deixa de cortar filtros a 30 FPS por um limite pensado para 60.

**Arquitetura:** muda o modo `max` de `createPacer` (horário por grade + trânsito mediano + folga fixa, quadro preso à atualização da tela), a escolha do Auto e o limite do orçamento de GPU por faixa de FPS. WebGL2 e WebGPU usam o mesmo pacer e a mesma regra.

**Spec:** `docs/superpowers/specs/2026-12-28-ritmo-constante-design.md`

**Protótipo de referência (descartável, fora do repo):** `/tmp/revisao-v11.lOK3/pacer-final4.cjs`, função `novo`. Rodar: `node /tmp/revisao-v11.lOK3/pacer-final4.cjs <raiz do repo>`.

## Restrições globais

- `balanced` e `off` não mudam de comportamento. Shaders, WGSL e pesos não mudam.
- Folga: 17 ms. Fila: no máximo 3 quadros (há 5 texturas: 1 na tela, 3 na fila, 1 em escrita).
- Nenhuma opção nova no painel. Texto novo em português com tradução em `src/i18n.json`.
- Toda função nova ou alterada tem uma linha de comentário em inglês logo acima.
- Arquivos gerados só pelo build (`uv run -p 3.12 --no-project tools/build.py`).
- Commits por nome de arquivo, estilo `tipo: resumo` em português. Sem push.

## Foco da revisão

1. Jogo troca de 60 para 30 FPS e volta (menu e partida): nenhum intervalo acima de 67 ms, ritmo certo em até 2 s.
2. Página volta do segundo plano ou o rAF fica lento (1 a 2 por segundo): nenhum quadro velho preso, ritmo volta em até 2 s.
3. Tela em 75, 90 ou 120 Hz, onde 30 FPS pode não caber em atualizações inteiras: alterna entre os dois valores vizinhos, sem travar.
4. Vídeo a 24 ou 25 FPS (cena do jogo): sem grade de 30 forçada.
5. Troca de modo, de renderizador ou perda de contexto com quadros na fila: não descarta quadro pronto na troca de modo e não apresenta textura liberada nas outras.

### Tarefa 1: novo ritmo do modo `max`

**Arquivos:** `src/restoration-engine.js` (`createPacer`), `tests/engine.test.cjs`

**Produz:** `createPacer(mode, {minDelay=3, lead=4, maxQueue=2, hold=17})`, mesmos getters e métodos de hoje, mais `setMode(mode)`: troca o modo sem esvaziar a fila; recomeça grade, espera e trânsitos; mantém a ordem de exibição.

Regras do `max`, com `C` = cadência e `V` = intervalo da tela:

- `C`: média dos intervalos entre 0,5 e 1,5 vez a mediana dos últimos 30; vira 1000/30 ou 1000/60 exatos quando está a menos de 10%. Mudança de `C` acima de 20% recomeça grade, espera e trânsitos.
- Grade: avança `max(1, floor((ref-grade)/C + 0,3))` períodos e segue o relógio em 5%. Diferença acima de 1,5 `C` recomeça no `ref`.
- Espera: alvo = mediana dos últimos 90 trânsitos + `hold`, andando no máximo 0,25 ms por quadro. Se a mediana dos últimos 15 + `hold` difere mais que `C/2` da espera atual, assume esse valor na hora e guarda só esses 15.
- Horário = maior entre chegada e grade + espera, sem voltar no tempo. Não há queda para "chegada + 3 ms" depois que `C` é conhecida.
- `V`: mediana dos últimos 30 intervalos de `tick` entre 2 e 50 ms, com 10 ou mais amostras.
- Exibição, um quadro por `tick`, com `e = horário - agora`: sem `V`, mostra com `e <= lead`. Se `C/V` está a mais de 0,1 de um inteiro, mostra com `e <= V/2`. Senão, com `N` atualizações por quadro: passadas `N` ou mais desde o último, mostra com `e <= 0,8 V`; antes disso, só com `e < -0,8 V`.

- [ ] Testes novos (falham na 11.0.1), com o gerador de rede do protótipo e sementes fixas:
  - `max pacer keeps the rhythm after a single late frame`: um pico de 45 ms em 900 quadros a 30 FPS, 60 Hz: no máximo 2 intervalos fora do ritmo depois dele.
  - `max pacer holds a steady 30 FPS under a bad network`: servidor ±6 ms, jitter 5 ms, 10 picos/min de 15 a 60 ms, 5 min: até 12 travadas/min, espera média até 45 ms, 0 descartados.
  - Um teste para cada linha 1 a 4 do foco da revisão, e mudança de rota de +60 ms reajustada em até 1 s.
  - `setMode keeps queued frames`.
- [ ] Rodar `node --test tests/engine.test.cjs`: os novos falham.
- [ ] Implementar. Ajustar só os testes antigos do `max` que afirmam o comportamento trocado (espera que sobe depois de um pico), com o motivo no commit.
- [ ] Rodar de novo: tudo passa. Commit `feat: Fluidez Máxima segura uma folga fixa e não perde o ritmo após um atraso`.

### Tarefa 2: Auto e troca de modo sem perder quadros

**Arquivos:** `src/restoration-engine.js` (`createAutoFluidity`), `src/image-filter.js` (`ensurePacer`), `src/panel.js` e `src/i18n.json` (dicas de `max` e `auto`), testes de Node e `tools/filter-harness.py` ou `tools/capture-harness.py`, onde a Fluidez já é testada

**Consome:** `setMode` da tarefa 1.

- Auto vai para `max` com intervalo médio do servidor de 25 ms ou mais (30 FPS), ou desvio acima de 18%, por 2 s. Volta com média abaixo de 25 ms e desvio de até 8% por 10 s.
- `ensurePacer` com pacer ativo e outro modo chama `setMode`, sem `stopPacer`, sem reiniciar o rAF, e mantém o evento `fluidity`.
- Dicas: `max` diz que segura cerca de 1 quadro para esconder atrasos da rede; `auto` diz que usa a Máxima a 30 FPS.

- [ ] Testes que falham: Auto a 30 FPS regular vira `max` em 2 s; a 60 FPS regular continua `balanced`; trocar de modo com quadros na fila apresenta todos.
- [ ] Implementar, testar, commit `feat: Auto usa a Máxima a 30 FPS e a troca de modo não perde quadros`.

### Tarefa 3: limite de GPU por faixa de FPS

**Arquivos:** `src/restoration-engine.js`, `src/webgpu-engine.js`, `src/image-filter.js` (`publish`), `src/panel.js`, `src/i18n.json`, testes

**Produz:** `BxRestoration.createRateBand()` com `update(fps, now)` que devolve `30`, `60` ou `null`; `BxRestoration.gpuLimit(setting, band)`; `engine.rateBand`; `status.gpuLimit` (limite em uso, em ms, `0` quando desligado).

- Faixa: até 40 FPS é 30; a partir de 50 é 60; entre os dois mantém. A primeira leitura válida vale na hora; mudança exige 3 s seguidos. Entrada: `liveCadence(status.net?.fpsReceived, player.targetFps)`.
- `gpuLimit(10, 30) === 20`, `gpuLimit(10, 60) === 10`, `gpuLimit(10, null) === 10`, `gpuLimit(0, 30) === 0`.
- Os dois motores comparam `budget.limitMs` com `gpuLimit(...)`; a diferença já refaz o orçamento, e os cortes recomeçam. Dentro da mesma faixa nada volta sozinho.
- Painel e HUD graduam o tempo de GPU por `status.gpuLimit`. A dica da opção diz que o limite vale para 60 FPS e dobra a 30.

- [ ] Testes que falham: valores acima; oscilar entre 41 e 49 FPS não troca; queda de 1 s a 35 FPS não refaz cortes; corte feito a 60 é refeito ao passar para 30; 9,4 ms com limite 10 a 30 FPS nunca corta a Estabilidade; os dois motores.
- [ ] Implementar, testar, commit `fix: limite de GPU dobra a 30 FPS e os cortes recomeçam quando a faixa muda`.

### Tarefa 4: teste ponta a ponta e versão

- [ ] Em `tools/capture-harness.py`, um caso com quadros reais e um atraso de 45 ms: depois dele o ritmo continua. Conferir que falha com o `createPacer` da 11.0.1.
- [ ] Versão 11.0.2 em todos os lugares da skill `release` (`.claude/skills/release/SKILL.md`), notas em `docs/release-v11.0.2.md`, nota anterior movida para `docs/historico/`, README. As notas dizem o que foi simulado, o que foi medido no Mac e que o Poco não foi medido. Deixar um marcador claro para a medição do Mac, que o orquestrador preenche.
- [ ] Build, `tools/check.sh completo` até `check.sh completo: OK`, commits dos gerados.

### Tarefa 5: orquestrador

- [ ] Jogo real no Mac, 11.0.1 e 11.0.2 alternadas; preencher as notas.
- [ ] Fable 5.2 (`high`) e Codex 6.3 Astra (`medium`) avaliam sem ver a conclusão um do outro; sem acordo não há entrega.
- [ ] PR, CI verde, merge e tag, já autorizados por Matheus em 2026-12-28 se tudo passar.
