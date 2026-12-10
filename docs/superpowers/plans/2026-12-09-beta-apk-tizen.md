# Plano do beta Android com perfil Samsung Tizen

**Objetivo** — Entregar um APK beta da branch `test-apk-beta-release` com o perfil Samsung Tizen 10.0 ativo desde a primeira navegação.

**Desenho aprovado** — [Beta Android com perfil Samsung Tizen](../specs/2026-12-09-beta-apk-tizen-design.md).

## Implementação e teste

- [x] Instalar o APK estável no emulador isolado, capturar o User-Agent HTTP de uma navegação e de um `fetch` em um servidor local e ler `navigator.userAgent` e `navigator.userAgentData`. A asserção de perfil Tizen falhou com o APK estável, que enviou Android.
- [x] Configurar em `MainActivity.onCreate` o User-Agent Samsung Browser de uma TV Tizen 10.0, antes da carga inicial. Identificar o beta como `11.0.0-tizen.beta.1` no manifesto e em `BuildConfigInfo.java`. Manter pacote, assinatura e código de versão para permitir que o testador reinstale a v11.0.0 por cima.
- [x] Compilar e instalar o beta. A captura confirmou o User-Agent Tizen no documento e no `fetch`; os Client Hints indicaram Android. O Xbox Cloud exibiu “Update required” antes do catálogo. A reinstalação da v11.0.0 passou no emulador.
- [x] Rodar `tools/check.sh completo`, verificar assinatura e metadados do APK e conferir que o userscript e o bundle permanecem idênticos aos da v11.0.0. O build terminou com `check.sh completo: OK` e as sete suítes de navegador passaram.
- [x] Registrar o resultado e preparar as notas para a pré-release exclusiva do APK. O usuário confirmou a publicação a partir da branch de teste.

## Correção da abertura no beta 2

- [x] Repetir a comparação no WebView Android com estado limpo e os mesmos Client Hints. Em duas rodadas alternadas, o User-Agent Samsung Browser do beta 1 exibiu o aviso e o User-Agent de WebView para TV abriu a página inicial.
- [x] Usar o perfil padrão de WebView no APK e atualizar sua identificação para `11.0.0-tizen.beta.2`. O ajuste ficou nos metadados Android e no ponto de configuração existente em `MainActivity`.
- [x] Verificar o APK instalado em estado limpo, sem sobrescrever o User-Agent pelo depurador. A página inicial e a ficha pública do GTA VI abriram em duas rodadas, e a captura HTTP confirmou o perfil de WebView. O comando `tools/check.sh completo` passou, a assinatura foi verificada e os artefatos compartilhados continuam idênticos aos da v11.0.0.
