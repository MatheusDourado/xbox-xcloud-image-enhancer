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

Dados brutos fora do git: `r*-rec.json`, `r*-measurement.json`, `r*-thermal.log`, `traces/`, `screens/`.
