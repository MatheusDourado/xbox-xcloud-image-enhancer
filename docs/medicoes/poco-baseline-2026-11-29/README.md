# Poco F7 — baseline 10.2.5 e Estabilidade (Quantum Break, 2026-11-29)

Esta sessão rodou inteira por adb Wi-Fi e DevTools, sem ninguém mexer no aparelho. Um gamepad virtual injetado na página (`scripts/pad.js`) entra no jogo e gira a câmera. O xCloud encerra a sessão quando não há entrada; `scripts/keepalive.js` mantém a câmera girando entre as corridas para evitar isso.

**Versões:**
- APK 10.2.5 (versionCode 100205), build `6.7.12-imagefilter.10.2.5` (sha `9ced46c7`).
- WebView 157.0.8103.50, HyperOS OS3.0.304.0, Android 16.
- Tela a 60 Hz (`renderFrameRate 60`).

**Stream em jogo:** 1080p30 H.264 Main, 12,4–17,8 Mb/s (p5–p95), decodificação de ~12 ms, RTT ~29 ms e perda 0. Nos menus o stream sobe a 60 FPS. O pedido do app é `1440p` (tizen), mas o servidor entrega 1080p.

**Config do usuário:** Nitidez 6,5 com SGSR, Detalhe 0,8, Degradês 0,75, Compressão 0,25, Cor 1, Estabilidade 0, AA 0, neural 0, Fluidez `auto` com captura direta e renderizador WebGPU. Nas corridas, a Tratada foi forçada em WebGL2. Ao fim da sessão, a config original foi restaurada.

## Coleta

- **Perfetto:** `scripts/lean.pbtx`; a ocupação por janela de 10 s sai de `scripts/busy.py`.
- **Medição do app:** schema 4.
- **Gravador:** `rec.js` da sessão de 2026-11-09.
- **Térmico:** `thermal.sh`, a cada 30 s.
- **ABAB e câmera:** `scripts/abab.js` roda dentro da página, para o DevTools ficar desconectado durante a série. Os protótipos de shader foram trocados ao vivo no motor (`E.programs.X = E.compile(...)`), sem build nem APK.

## Corridas (ABAB, câmera girando ±0,55 a cada 3 s)

GPU real é a ocupação da GPU pelo app no Perfetto (`gpu_work_period`), com média por janela.

| Corrida | A | B | GPU A | GPU B | Δ por quadro de 30 FPS |
| --- | --- | --- | --- | --- | --- |
| r1 (4×150 s) | Original | Tratada WebGL2 + SGSR | ~11,3% | ~24,8% | +4,5 ms (custo do tratamento) |
| r2 (4×120 s) | Tratada, temporal 0 | temporal 1 (atual, busca de movimento) | ~25,6% | ~44,3% | **+6,2 ms** |
| r3 (4×120 s) | temporal 0 | temporal 1, protótipo de vetor zero, 19 leituras (`proto-temporal-zero.glsl`, motion trivial) | ~25,8% | ~37,8% | +4,0 ms |
| r4 (4×120 s) | temporal 0 | temporal 1, protótipo de vetor zero, 4+5 leituras (`proto-temporal-tent.glsl`, motion trivial) | ~25,8% | ~34,4% | +2,9 ms |
| r5 (4×120 s) | temporal 0 | Estabilidade de vetor zero, build `e1da07a1` (passe separado) | ~25,0% | ~33,7% | +2,9 ms |
| r6 (parcial) | temporal 0 | sonda: passe temporal que só copia | — | — | ~+2 ms (piso do passe); tela preta aos ~230 s, página recarregou; janela flutuante do Orca aberta (base ~41%) |
| r7 (4×120 s) | temporal 0 | Estabilidade **fundida** no spatial, build `f779bb79` (WebGL2) | ~24,9% | ~30,9% | **+2,0 ms** |
| r8 (4×120 s) | WebGPU, temporal 0 | WebGPU, Estabilidade fundida | ~30,8% | ~40,5% | +3,2 ms (o WebGPU perde o caminho compute com a fusão) |
| r9 (1×1200 s) | — | série longa: Estabilidade fundida (WebGL2), config do usuário, build `990a61bb` | — | ~31% estável (30,2–31,9% por minuto) | sem A/B; sem tela preta; pele 46–48 °C, GPU0 ~54 °C, status térmico 0 |

**r1 por segmento da medição do app (Tratada):**
- Tela p50/p95/p99: 33,3 / 36,3 / 49,7 ms.
- Espera da Fluidez p50: 15 ms.
- Chegada p95: 41 ms.

As travadas por minuto da Tratada WebGL2 ficaram iguais às do Original WebGL2. Um engasgo isolado aos 150 s coincidiu com a troca de configuração (LoAF de 276 ms).

**Térmico:**
- r1: pele de 37,9 a 40,1 °C.
- r2 a r4: CPU0 até ~51 °C.
- Status térmico sempre 0.

## Qualidade, quadros reais

- `screens/qb-*.png`: 6 quadros decodificados.
- `screens/seq-static/` e `screens/seq-pan/`: 16 quadros consecutivos cada, com a câmera parada e girando, capturados por `scripts/seq.js`.

**Grade de blocos.** `scripts/grid.py`, nas áreas lisas: a fronteira 3|4 (grade 4×4 do H.264 Main) tem degrau 15–48% acima da mediana. Em valor absoluto, porém, é só 0,1–0,3 nível de código, abaixo do visível neste bitrate.

**Cintilação e detalhe.** Saem de `tools/eval/real_seq.py`; a tabela está na spec `docs/superpowers/specs/2026-11-29-temporal-estavel-design.md`.

**Detalhes que pesam no custo:**
- **Passe `copy`:** com Estabilidade e Fluidez (r7 e r8), a sequência ganha `copy`. O histórico não pode virar slot do pacer e é copiado em 1080p 16F a cada quadro; o temporal antigo fazia o mesmo.
- **Travadas da tela (medição do app):** r7 teve 81 por 240 s sem Estabilidade e 99 com ela. Display p95 de 36,1 contra 37,0 ms. Na r9: display p95 46,8 ms com 870 travadas em 20 min, mas também 383 travadas de chegada e 13 congelamentos do stream (rede pior que na r7, que teve ~6 travadas de chegada por minuto). As travadas da tela seguem a rede; sem A/B, o efeito da Estabilidade sobre as travadas não fica provado nem descartado.

Dados brutos fora do git: `r*-rec.json`, `r*-measurement.json`, `r*-thermal.log`, `traces/`, `screens/`.
