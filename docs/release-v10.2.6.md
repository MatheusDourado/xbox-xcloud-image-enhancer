# v10.2.6 — Estabilidade de vetor zero

Dois userscripts, `6.7.12-imagefilter.10.2.6` e `10.2.6-play`, e o app Android `10.2.6` (código 100206). [Versão anterior](historico/release-v10.2.5.md).

Design e medições: [spec](superpowers/specs/2026-11-29-temporal-estavel-design.md) e [Poco F7, 2026-11-29](medicoes/poco-baseline-2026-11-29/README.md).

- **A Estabilidade (temporal) foi refeita sem busca de movimento.**
  - Cada pixel é misturado com o quadro anterior na mesma posição.
  - A mistura desliga onde a média local muda além do ruído (movimento, corte, luz) ou onde o próprio pixel discorda.
  - Antes, a busca de movimento perdia a confiança justamente em área lisa e parada, e quase não agia ali.
- **Menos tremido de textura com Nitidez alta.** Em quadros reais do stream no Poco F7, com a câmera parada, a cintilação caiu de 1,54 para 1,13. O vídeo original sem tratamento fica em 1,26. O detalhe estável se mantém; em panorâmica, o detalhe fica ~2% menor e o halo um pouco menor.
- **Custo da Estabilidade no Poco F7** (GPU real, Perfetto), com filtros espaciais ligados, já que a mistura roda dentro do passe espacial:
  - WebGL2: de +6,2 para +2,0 ms por quadro;
  - WebGPU: +3,2 ms.

  Com Estabilidade, o WebGL2 continua sendo o renderizador recomendado no Poco.
- **Saem os passes `motion`, `cut` e `downsample`** e a segunda textura de upload. No WebGPU, o histórico só avança quando o quadro é enviado.
- **Bancada nova `tools/eval/real_seq.py`:** passa quadros reais capturados no aparelho pelo pipeline e mede cintilação, detalhe e halo.

Não medido de forma conclusiva:
- o efeito nas travadas, porque a rede variou durante a série longa;
- jogos a 60 FPS.
