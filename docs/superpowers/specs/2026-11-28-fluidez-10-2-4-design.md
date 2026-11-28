# Fluidez e medição na 10.2.4

O escopo aprovado preserva EASU, os filtros e a seleção manual de WebGPU. O objetivo é evitar mudanças indevidas de Fluidez e reduzir trabalho no caminho de cada quadro.

A Auto deve usar intervalos consecutivos de origem com cobertura suficiente. Saltos no contador de apresentações continuam contando como perdas locais. Os slots de GPU compatíveis devem sobreviver à troca entre Equilibrada e Máxima. Desligar o tratamento ou trocar renderizador deve liberar os recursos.

O painel e a exportação devem distinguir quadros tratados e enviados ao canvas, usando o fim da submissão em ambos os modos. Calcular os resumos de telemetria poucas vezes por segundo e identificar a cobertura da fence quando a apresentação for diferida.

A entrega inclui os dois userscripts e o APK. Ganhos físicos de frame time e uso da GPU precisam de medição no aparelho.
