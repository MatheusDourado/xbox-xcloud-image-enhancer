# Conclusões — baseline 10.2.5 e Estabilidade de vetor zero (Poco F7, 2026-11-29)

## O que muda no produto

1. **A Estabilidade agora reduz o tremido de verdade.**
   - Antes, a confiança da busca de movimento caía a ~0 em área lisa e parada. A Estabilidade quase não agia ali (cintilação 1,539 → 1,470) e custava +6,2 ms de GPU real por quadro.
   - O vetor zero com rejeição pela média local leva a cintilação a 1,13, abaixo até do vídeo original (1,264). O detalhe estável se mantém, e no giro o detalhe cai ~2%.
2. **O custo caiu de +6,2 ms para +2,0 ms** no WebGL2 com a fusão no passe espacial. No WebGPU são +3,2 ms. A meta de ≤1 ms não foi atingida.
3. **Com Estabilidade, o renderizador certo no Poco é o WebGL2.** O modo automático já o escolhe.
4. **Deblock por grade não compensa neste bitrate.** O resíduo da grade 4×4 é de 0,1–0,3 nível de código.
5. **O stream em jogo é 1080p30 H.264 Main a ~15 Mb/s**, com decodificação de ~12 ms. Nos menus o stream vai a 60 FPS.

## Próximos passos

- **Tirar o `copy` do histórico com Fluidez:** anel de 3 históricos para o slot do pacer apontar para o próprio histórico. É o ~1 ms que sobra até a meta.
- **Histórico só de luma** (R16F com MRT), se ainda faltar custo.
- **Fluidez:** espera p50 de 13–15 ms a 30 FPS; é a trilha de frame time.
- **Jogo a 60 FPS:** esta sessão mediu só o Quantum Break, a 30 FPS.

## Cuidados de medição

- **Janela flutuante do Orca** sobre o jogo: a base de GPU sobe de ~25% para ~41%. Medir sem ela.
- **Jogo pausado** por falta de entrada: o stream passa a 60 FPS. O `keepalive.js` precisa ficar ligado entre as corridas.
- **Tela preta (r6):** caiu durante a sonda de cópia e não se repetiu nos 20 min da r9 com o build final. A causa não foi provada.
- **Travadas com a Estabilidade:** não concluído. Na r7 foram 81 → 99 por 240 s, junto com +8 travadas de chegada. Precisa de ABAB longo numa rede estável.
