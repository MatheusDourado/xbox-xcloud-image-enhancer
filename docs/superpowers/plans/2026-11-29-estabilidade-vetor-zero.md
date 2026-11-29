# Estabilidade de vetor zero — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** trocar o temporal com busca de movimento por uma média recursiva de vetor zero nos dois backends, com menos tremido e menos custo de GPU.

**Architecture:**
- O passe `temporal` passa a ler só o quadro atual (`source`) e o histórico (`history`, float, ping-pong).
- Ele mistura os dois com peso até 0,9, que cai a zero quando a média local em tenda muda ou quando o pixel discorda além do ruído.
- Saem os passes `downsample`, `cut` e `motion` e a alternância de duas texturas de upload.

**Tech Stack:** GLSL ES 3.0, WGSL, JS (motores `src/restoration-engine.js` e `src/webgpu-engine.js`), Node `node --test`, harnesses Playwright.

**Spec:** `docs/superpowers/specs/2026-11-29-temporal-estavel-design.md`

## Global Constraints

- Peso máximo 0,9. Rejeição pela média local `1 - smoothstep(2/255, 6/255, |lum(média tenda do source) - lum(média tenda do history)|)`. Rejeição por pixel `1 - smoothstep(.012, .03, |lum(old - c)|)`.
- O clamp do histórico ao intervalo da cruz (c, W, E, S, N) ± .004 continua.
- Peso final = `temporal * w`. Com `historyValid` falso, `temporal` chega 0, como hoje.
- Histórico continua em float (`target(...,true)` e `rgba16float`).
- Coordenadas: o WGSL segue o referencial GL (`fragGL` e `sampleGL`), como os outros passes.
- Comentário em inglês de uma linha acima de toda função nova ou alterada. Docs e commits em português.
- Nunca editar os arquivos gerados nem `script.js`: rodar `uv run -p 3.12 --no-project tools/build.py`.
- O referencial visual de partida é o protótipo `docs/medicoes/poco-baseline-2026-11-29/scripts/proto-temporal-tent.glsl`.

## Review Focus

1. **Corte de cena:** com o `cut` fora, uma troca brusca de cena só pode ser rejeitada pela média local. A fixture de corte do Task 1 tem de mostrar zero mistura no primeiro quadro depois do corte.
2. **Troca de tamanho ou de renderizador:** o histórico precisa ser descartado (`historyValid`, `resetHistory`), sem mistura com histórico de outro tamanho. Os testes atuais de `historyValid` continuam valendo.
3. **Fade e mudança de iluminação lenta:** a média local muda pouco por quadro e pode deixar a imagem atrasada. A fixture de fade (+3 níveis por quadro) não pode ficar mais de 2 níveis atrás da verdade.
4. **Fluidez com slots (paced) e saída nativa:** o histórico não pode virar slot do pacer. Vale o check existente do `webgpu-harness`.
5. **Orçamento de GPU:** o corte do temporal pelo budget continua funcionando. O teste existente do budget tem de passar.

---

### Task 1: Fixtures que definem o comportamento (testes que falham hoje)

**Files:**
- Modify: `tools/quality-harness.py` (fixture e critério)

**Interfaces:** produz o critério que os Tasks 2 e 3 precisam cumprir.

- [ ] **Step 1: Estender a fixture com os casos e critérios abaixo.**
  - **Contraste:** acrescentar o caso `low`, com base `100+(hash%12)`.
  - **Critério `high`:** ≥15% até 2 px/quadro e ≥ −3% em todas as velocidades.
  - **Critério `low`:** ≥25% até 2 px/quadro e ≥ −10% em todas.
  - **Corte:** no quadro 15, a imagem troca para outra textura (outro seed). A saída temporal desse quadro tem de ser igual à espacial (MSE do temporal ≤ 1,05 × MSE do espacial nesse quadro).
  - **Fade:** cena parada sem ruído com +3 níveis de código por quadro durante 20 quadros. O erro médio da saída temporal contra a verdade fica ≤ 2 níveis.
  - **Resultado:** o JSON passa a trazer `cases` (high), `lowCases`, `cut` e `fade`.
- [ ] **Step 2: Rodar e ver falhar no temporal atual.**
  Run: `uv run -q -p 3.12 --no-project --with playwright==1.60.0 python tools/run-browser-tests.py` (a suíte `motion-quality`).
  Expected: FAIL no critério `low` (hoje 6–9%).
- [ ] **Step 3: Commit WIP** só do harness (`git add tools/quality-harness.py`), com a mensagem `test: fixture de baixo contraste, corte e fade para a Estabilidade`.

### Task 2: Temporal de vetor zero no WebGL2

**Files:**
- Modify: `src/shaders/temporal.glsl` (algoritmo novo, sampler `motion` removido)
- Modify: `src/restoration-engine.js:729-750` (caminho temporal) e `:567`/`:714` (alternância de upload)
- Delete: `src/shaders/motion.glsl`, `src/shaders/cut.glsl`, `src/shaders/downsample.glsl`
- Modify: `tests/engine.test.cjs:458` (`shaderSet`) e `:568-580` (teste de upload)

**Interfaces:**
- Consumes: critério do Task 1.
- Produces: `this.draw('temporal', temporal, w, h, {source, history: history.texture}, {temporal: valid ? plan.temporal : 0})`. Mesmos uniforms e nomes de alvo (`history0` e `history1`), para o Task 3 espelhar.

- [ ] **Step 1: Reescrever o teste Node** `temporal frames reuse the previous upload instead of copying it` como `temporal runs one pass on a single upload texture`. Asserções:
  - todo `sequence` contém `temporal` e não contém `downsample`, `cut`, `motion` nem `copy`;
  - `uploads[0] === uploads[1] === uploads[2]` (uma textura de upload só);
  - nenhum alvo `low*`, `motion` ou `cut` em `e.targets`;
  - o draw `temporal` recebe exatamente as texturas `{source, history}`.

  Tirar `motion`, `cut` e o override `downsample` do `shaderSet`.
- [ ] **Step 2:** `node --test tests/engine.test.cjs`. Esperado: FAIL nas novas asserções.
- [ ] **Step 3: Implementar.**
  - **Shader:** `temporal.glsl` com o algoritmo do protótipo `proto-temporal-tent.glsl`: cruz para o clamp, 4 leituras bilineares em ±0,5 px para as médias em tenda, peso de 0,9 com as duas rejeições. Precisão `mediump` para cor e `highp` para coordenadas, como o protótipo.
  - **Motor:** tirar do caminho temporal os draws `downsample`, `cut` e `motion` e os alvos `low*`, `cut` e `motion`. Tirar a alternância `inputIndex` (`this.inputs[...]`): volta a ter uma textura de upload.
  - **Shaders mortos:** apagar os três arquivos.
- [ ] **Step 4:** `node --test tests/engine.test.cjs` e `uv run -p 3.12 --no-project tools/build.py`. Esperado: PASS e build sem erro.
- [ ] **Step 5:** suíte `motion-quality` do Task 1. Esperado: PASS em `high`, `low`, `cut` e `fade`. Se `cut` ou `fade` falharem, recalibrar só os limiares da média local dentro de [1/255, 4/255] e [4/255, 8/255] e registrar no commit.
- [ ] **Step 6: Commit** `feat: Estabilidade de vetor zero no WebGL2, sem busca de movimento`.

### Task 3: Espelhar no WebGPU

**Files:**
- Modify: `src/webgpu/temporal.wgsl`
- Delete: `src/webgpu/motion.wgsl`, `src/webgpu/cut.wgsl`, `src/webgpu/downsample.wgsl`
- Modify: `src/webgpu-engine.js:24,27,34,36,212,223-232` (PACK, SHADER, PARTS, TEMPORAL, `inputIndex`, passes)
- Modify: `tools/webgpu-harness.py:72-89` (só textos que citam busca de movimento)

**Interfaces:** consome o Task 2 (mesma matemática, mesmos nomes de alvo). O `temporal` lê `[src.view, history.view]` pelo layout `multi`.

- [ ] **Step 1: Portar o algoritmo.** Em `temporal.wgsl`, mesma matemática do GLSL no referencial GL: `sampleGL` para as médias em tenda e `nearestTexGL` ou leitura por pixel para a cruz e `old`.
- [ ] **Step 2: Enxugar o motor.** `TEMPORAL` passa a ter só `['temporal','multi','rgba16float']` e as entradas de AA que já existiam. O caminho temporal empurra um passe só, com `trace` igual a `['temporal']`. A alternância `input`/`input1` sai.
- [ ] **Step 3:** build e `uv run -q -p 3.12 --no-project --with playwright==1.60.0 python tools/run-browser-tests.py`. Esperado: `webgpu-equivalence` em PASS, incluindo `Temporal and the separate AA match WebGL2 frame by frame` e o check de que o histórico nunca vira slot.
- [ ] **Step 4: Commit** `feat: Estabilidade de vetor zero no WebGPU`.

### Task 4: Validação na bancada real e no Poco

**Files:**
- Modify: `docs/medicoes/poco-baseline-2026-11-29/README.md` (corrida r5) e `CONCLUSOES.md` (criar)
- Modify: `docs/superpowers/specs/2026-11-29-temporal-estavel-design.md` (resultado final)

- [ ] **Step 1: Bancada real.** `tools/eval/real_seq.py` nas sequências parada e em giro, com a config do usuário + `temporal:1`. Esperado: cintilação parada ≤ 1,20, detalhe em giro ≥ 1,09 e halo ≤ 0,49.
- [ ] **Step 2: Poco.**
  - Injetar o bundle novo na página por CDP. A troca de renderizador para WebGL2 cria um motor novo; conferir pelos `programs` que o `temporal` novo está ativo.
  - Rodar o ABAB temporal 0 × 1 (4×120 s) com Perfetto, `busy.py` e térmico.
  - Esperado: Δ GPU real ≤ 3 pontos de ocupação (~1 ms) e travadas iguais. Se ficar acima de 1 ms, registrar e abrir o Task 5.
- [ ] **Step 3:** atualizar o README (r5) e escrever o `CONCLUSOES.md`.
- [ ] **Step 4: Commit** `docs: validação da Estabilidade de vetor zero no Poco`.

### Task 5 (condicional): fundir a estabilização no passe espacial

Só se o Task 4 medir mais de 1 ms. Tem spec curta e plano próprios antes de qualquer código, porque mexe nas variantes do `spatial` (GLSL, WGSL fs e cs).

### Task 6: Entrega

- [ ] **Step 1: Atualizar a documentação.** Em `docs/api-imagefilter.md`, linha de `temporal`: a Estabilidade estabiliza área parada e lisa sem busca de movimento. Atualizar também qualquer menção a `motion`/`cut`/`downsample` em `docs/` fora de `historico/` (`git grep -n "motion.glsl\|downsample"`).
- [ ] **Step 2:** `tools/check.sh completo`. Esperado: tudo verde.
- [ ] **Step 3:** revisão do branch (agente `caveman:cavecrew-reviewer` ou `code-review`), PR com o template, CI verde. O merge fica com o usuário.

## Task 5 detalhado (fusão; ativado pela corrida 5 com +2,9 ms)

Spec: seção "Adendo: fusão no passe espacial".

- [ ] **5.1 Teste Node.** Criar `temporal fuses into the spatial pass`: com `{temporal:.5, deband:.6}`, a sequência é `upload,spatial@...` sem `temporal`. O draw do spatial recebe `{source, history}` e o alvo é `history0`/`history1`. O teste `temporal runs one pass on a single upload texture` passa a usar settings sem filtro espacial (`cleanup:0, deband:0, chroma:0, detail:0`). Rodar `node --test`: FAIL.
- [ ] **5.2 WebGL2.**
  - Em `framePlan`, criar `plan.spatial.temporal`.
  - `spatialProfile`, `spatialKey` e `spatialSource` ganham `temporal`.
  - Em `spatial.glsl`, criar o bloco `#if SPATIAL_TEMPORAL` com `uniform sampler2D history` e `uniform float temporal`. O genérico usa `SPATIAL_TEMPORAL 1` com uniform 0 quando não há histórico.
  - No motor, o spatial escreve no ping-pong e pula o passe separado.
  - Verificar com `node --test`, o build e a suíte `motion-quality`: PASS.
- [ ] **5.3 WebGPU.**
  - `spatial.wgsl` ganha `override TEMPORAL` e o campo `temporal` em `Strengths`.
  - Criar o novo entry `spatial-tfs.wgsl` (multi, `t1` = histórico).
  - O caminho de compute fica desligado com a fusão.
  - Verificar com `run-browser-tests`: `webgpu-equivalence` em PASS.
- [ ] **5.4 Medir.** Bancada real e corrida no Poco (WebGL2 e WebGPU). Δ ≤ 1 ms.
