# Estabilidade que funciona em área parada e lisa — design

Data: 2026-11-29. Aparelho de referência: Poco F7 (Adreno 825), APK/script 10.2.5, WebView 157.

## Intenção

Matheus quer a melhor imagem sustentável do stream xCloud (1080p H.264 Main) no Poco F7, com ganho visível em movimento e sem piorar o frame time. Ele usa Nitidez alta (6,5) com SGSR e Detalhe 0,8, e a Estabilidade (temporal) fica desligada.

## O que os dados mostraram (2026-11-29)

Fonte: `docs/medicoes/poco-baseline-2026-11-29/` e `docs/pesquisa/2026-11-29-campo-qualidade-h264/RELATORIO.md`.

- **Stream:** em jogo chegam 1080p30 H.264 Main a 12–18 Mb/s (p5–p95), com decodificação de ~12 ms. O RTT ficou baixo.
- **Custo da Tratada:** no Perfetto, a Tratada (WebGL2 + SGSR) ocupa ~25% da GPU, contra ~11% do Original. São ~4,6 ms reais por quadro de 30 FPS, com folga grande até o teto de 50%.
- **Blocos:** o resíduo na grade 4×4 do H.264 Main, nas áreas lisas, é de 0,1 a 0,3 nível de código. Fica abaixo do visível, então um deblock por grade não entra agora.
- **Tremido:** a bancada nova `tools/eval/real_seq.py` passa 16 quadros consecutivos reais pelo pipeline WebGL2 real. Com a câmera parada, a config do usuário soma +22% de cintilação sobre o Original (1,539 contra 1,264 de |ΔY| médio). Detalhe e nitidez do SGSR causam cada um cerca de metade disso.
- **Por que a Estabilidade de hoje quase não ajuda** (1,539 → 1,470):
  - O `motion.glsl` só confia num vetor quando ele é *único* (segundo melhor bem pior que o melhor).
  - Em área lisa ou parada, todos os vetores empatam e a confiança vai a ~0. Com a câmera parada, a média é ~0,54 e muda a cada quadro (a cintilação do próprio mapa de confiança é 42).
  - O temporal desliga justamente onde ruído e banding aparecem, e o liga-desliga ainda gera tremido.
  - O peso máximo da mistura também é baixo: 0,35.

## Objetivo, não objetivos e anti-objetivos

- **Objetivo:** com a câmera parada, cortar ao menos metade da cintilação que a Tratada soma ao Original (meta atingida no protótipo: ficou abaixo do Original), sem perder mais de 5% do detalhe estável. Em movimento, sem rastro (ghosting) visível e sem perder mais de 5% de detalhe. O custo extra de GPU real no Poco deve ficar ≤ 1 ms por quadro, sem mais travadas.
- **Não objetivos:** deblock por grade, leitura de QP, mudança na rede neural e mudança no SGSR.
- **Anti-objetivos:** borrar textura em movimento ou deixar rastro em panorâmica e cortes. Também não pode aumentar a latência nem as travadas.

## Abordagens consideradas

1. **Corrigir o temporal atual** (confiança em área lisa e peso maior quando parado). Na bancada real, ganha pouco: 1,539 → 1,373. Custa caro no Poco: o temporal atual soma +6,2 ms de GPU real por quadro (corrida 2: 25,6% → 44,3%) e a 60 FPS não cabe. Descartada.
2. **Estabilizar só o delta da nitidez.** Precisa de histórico em resolução de saída e de MRT com o canvas. No protótipo, ganhou menos que a 3. Descartada.
3. **Temporal de vetor zero sem busca de movimento** (escolhida). É uma média recursiva com o histórico no mesmo pixel e duas rejeições:
   - a média local (filtro 3×3 em tenda, 4 leituras bilineares) do quadro e do histórico mudou mais que o ruído, o que indica movimento ou mudança de luz;
   - o pixel discorda além do nível do ruído.

   O clamp ao intervalo da cruz atual continua. Os resultados estão na seção seguinte.
4. **Deblock por grade ou QP real.** O efeito é invisível neste bitrate. Fica para depois.

Matheus aprovou atacar o tremido ("Pode seguir", 2026-11-29). A troca da busca de movimento pelo vetor zero é posterior e veio dos números abaixo.

## Resultados que sustentam a 3

### Bancada real

`tools/eval/real_seq.py`, 16 quadros reais do Poco, config do usuário + Estabilidade 1:

| Variante | Cintilação (parada) | Detalhe estável (parada) | Detalhe (giro) | Halo (giro) |
| --- | --- | --- | --- | --- |
| Original (sem tratamento) | 1,264 | 1,011 | 0,763 | 0 |
| Config do usuário (temporal 0) | 1,539 | 1,590 | 1,125 | 0,494 |
| Temporal atual (busca de movimento) | 1,470 | 1,575 | 1,112 | 0,485 |
| Vetor zero, 4+5 leituras | **1,132** | 1,599 | 1,113 | 0,481 |

### Fixture sintética de movimento

Do `quality-harness`, com redução de erro contra a verdade limpa:

- **Alto contraste:** 53% parado e ≥11% até 4 px/quadro. Acima disso, 0 a −2%: a rejeição desliga e a imagem não piora.
- **Baixo contraste:** 60% parado e ≥6% até 8 px/quadro. A 16 px/quadro, −7%.
- **Temporal atual, para comparar:** 30–40% no alto contraste em todas as velocidades, mas só 6–9% no baixo.

### Poco

Protótipo injetado no motor vivo:
- O vetor zero com 19 leituras custa +4 ms.
- Com 4+5 leituras, +2,9 ms. Os dois ainda pagam downsample, cut e motion (trivial), além do histórico em float.

## Design

- **`temporal.glsl` e `temporal.wgsl`:** o algoritmo de vetor zero acima. Valores calibrados: peso máximo 0,9, rejeição pela média local `smoothstep(2/255, 6/255)` e por pixel `smoothstep(.012, .03)`.
- **Motores WebGL2 e WebGPU:** o caminho temporal deixa de rodar downsample, cut e motion e deixa de alternar duas texturas de upload. Os shaders `motion`, `cut` e `downsample` saem dos dois backends, porque nada mais os usa. O histórico continua em float, porque a média recursiva com peso 0,9 em 8 bits trava em degraus.
- **Fusão, se necessária.** Se o custo no Poco passar de 1 ms por quadro com o passe separado, a estabilização é fundida no passe espacial: o spatial passa a ler o histórico e a escrever no alvo que vira histórico, em ping-pong. Fica sem passe extra e sem escrita extra de alvo.
- **Padrão.** Decidir depois da medição. Proposta: a Estabilidade passa a fazer parte dos perfis com Nitidez alta.

## Verificação

- **TDD.** A fixture do `quality-harness` ganha um caso de baixo contraste, porque hoje o temporal falha ali (6–9%). O critério de alto contraste passa a ser "≥15% até 2 px/quadro e nunca pior que −3% em qualquer velocidade". O critério antigo, ≥15% em todas, só se cumpre com busca de movimento, e essa busca custa 6 ms no aparelho.
- **Teste Node do motor:** a sequência de passes passa a ser `temporal` sem `downsample,cut,motion`, com uma textura de upload só.
- **`webgpu-equivalence`:** WebGPU igual a WebGL2 quadro a quadro.
- **Bancada real e aparelho:** os mesmos de antes, com o custo meta de ≤1 ms (Perfetto, ABAB).

## O que fica com o executor

Valores finais de `(a, b)` e de `kParado`, a forma exata da fixture e o texto do painel, se algum mudar.

## Trilha de frame time (próxima)

Na corrida 1, a espera da Fluidez (`auto`) tem p50 de 13–16 ms e é um custo de latência. As travadas da tela acompanham as chegadas da rede (arrival p95 de ~41 ms a 30 FPS) e não o tratamento. Investigar a Fluidez e as travadas fica numa spec própria, depois desta.

## Adendo: fusão no passe espacial (2026-11-29)

Medição no Poco que motivou o adendo:
- **Corrida 5:** o passe separado de vetor zero custa +2,9 ms.
- **Corrida 6:** um passe que só copia para o histórico float já custa ~2 ms.

O custo, portanto, é o passe extra de tela cheia e não a conta.

Design:
- **Plano.** Com Estabilidade e passe espacial no mesmo quadro, `framePlan` põe `temporal` (força) em `plan.spatial`, e o perfil da variante ganha `temporal` (define `SPATIAL_TEMPORAL` / override `TEMPORAL`).
  - O passe espacial escreve no histórico float em ping-pong (`history0`/`history1`) e não roda o passe `temporal` separado.
  - Sem passe espacial no plano, o passe separado continua.
  - Calibrado na fixture: a mistura vem depois do dither e, com `quantize`, depois de arredondar o resultado a 8 bits. Assim a entrada fica igual à do passe separado, que lia o alvo RGBA8 do spatial. Sem esse arredondamento, a fixture piorava 5% por diferença de arredondamento, não por rastro.
- **Mistura**, no fim do spatial, depois do dither e do arredondamento (ver o item calibrado abaixo):
  - `old` = histórico no pixel, preso em `[min(lo, result) - .004, max(hi, result) + .004]`, onde `lo`/`hi` vêm da cruz do quadro bruto;
  - mudança local = `|lum(tenda(source) - tenda(history))| / 4`;
  - discordância = `|lum(old - result)|`;
  - pesos e limiares iguais aos do passe separado.
- **WebGPU.** Com fusão, o spatial roda o pipeline de fragmento com layout `multi` (histórico em `t1`) e não o de compute.
- **Aceite.** A fixture do `quality-harness` passa pelo caminho fundido (ela tem Detalhe 0,2). A bancada real fica dentro de 5% dos números do passe separado. No Poco, Δ ≤ 1 ms.

## Resultado (2026-11-29)

- **Bancada real (fundida):** cintilação com a câmera parada 1,539 → 1,130 (Original 1,264); detalhe estável 1,590 → 1,583; detalhe no giro 1,125 → 1,101; halo 0,494 → 0,479.
- **Fixture:** alto contraste ≥27% até 2 px/quadro e ≥ −2% em todas as velocidades; baixo contraste ≥39% até 2 px/quadro e ≥ −7%; corte 1,014× o espacial; fade de 1,1 nível.
- **Custo no Poco:** +2,0 ms no WebGL2 (r7) e +3,2 ms no WebGPU (r8). Meta de ≤1 ms **não atingida**. O que sobra é o `copy` do histórico para o slot da Fluidez mais o alvo em 16F (ver `docs/medicoes/poco-baseline-2026-11-29/CONCLUSOES.md`).
- **Série de 20 min:** GPU estável e sem problema térmico. Travadas não concluídas por causa da rede.
