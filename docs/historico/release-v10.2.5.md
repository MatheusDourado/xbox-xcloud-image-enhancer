# v10.2.5 — Fila de GPU limitada e temporal no WebGPU

Dois userscripts, `6.7.12-imagefilter.10.2.5` e `10.2.5-play`, e app Android `10.2.5` (código 100205). [Versão anterior](historico/release-v10.2.4.md).

Resultado da [auditoria da v10.2.4](auditoria/2026-11-28-release-10.2.4.md).

- No máximo 2 quadros em processamento na GPU, nos dois renderizadores. Sob carga a fila não cresce mais: o quadro seguinte fica sem tratamento e o frame time se mantém estável. Na GPU de um Mac M4, com carga moderada, a fila caiu de 5–6 para 2–3 quadros e a latência do envio ao fim na GPU caiu de 65–70 para 25–27 ms (WebGL2) e de 40–46 para 24 ms (WebGPU).
- O temporal e o AA separado rodam também no WebGPU, com o mesmo resultado do WebGL2. Antes, com a Estabilidade ligada, o WebGPU devolvia os quadros ao WebGL2.
- O temporal do WebGL2 faz um passe de tela cheia a menos, com a mesma imagem.
- Menos trabalho por quadro:
  - a saída Auto não força mais layout;
  - a compilação de variantes sem `KHR_parallel_shader_compile` não bloqueia no quadro seguinte;
  - o uniform do filtro fica em cache;
  - o evento `degrade` do WebGPU traz `step`;
  - o histórico temporal é limpo na troca de renderizador.
- Diagnóstico: `busySkipped` conta os quadros deixados sem tratamento porque a GPU estava cheia.

A reconstrução neural continua só no WebGL2. O WebGL2 parecer mais nítido que o WebGPU no Poco vem da conversão de cor do vídeo no Adreno, não dos shaders (sem compensação). Medição no Poco F7 pendente: o roteiro está no relatório da auditoria.
