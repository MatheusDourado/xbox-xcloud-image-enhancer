# v10.2.4 — Cadência e medição do tratamento

Dois userscripts, `6.7.12-imagefilter.10.2.4` e `10.2.4-play`, e app Android `10.2.4` (código 100204). [Versão anterior](historico/release-v10.2.3.md).

- A Fluidez Auto leva em conta as lacunas entre callbacks de vídeo ao avaliar o ritmo do servidor.
- As trocas entre Equilibrada e Máxima reaproveitam texturas compatíveis da fila.
- A telemetria distingue os quadros tratados dos enviados ao canvas e atualiza os percentis em intervalos maiores.
- O diagnóstico identifica a cobertura da estimativa por fence quando a Fluidez adia o passe final.

A resolução, os shaders e a seleção de renderizador seguem a configuração da versão anterior. A comparação física entre WebGL2 e WebGPU no Poco F7 continua pendente.
