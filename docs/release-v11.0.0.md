# v11.0.0 — Sem o Better xCloud

Um userscript, `xcloud-enhanced.user.js` (`11.0.0`), e o app Android `11.0.0` (código 110000). [Versão anterior](historico/release-v10.2.6.md).

Design e plano: [spec](superpowers/specs/2026-11-29-desvincular-better-xcloud-design.md) e [plano](superpowers/plans/2026-11-29-desvincular-better-xcloud.md).

**Antes de instalar:** no Tampermonkey, exclua os dois scripts da v10.2.6 (`better-xcloud-image-filter.user.js` e `xcloud-image-filter-play.user.js`) e instale só o `xcloud-enhanced.user.js`. No Android, o APK novo instala por cima.

- **O projeto não depende mais do Better xCloud.**
  - Antes, o script da `www.xbox.com/play` trazia o Better xCloud 6.7.12 inteiro (470 KB), e o do `play.xbox.com` copiava dele o player de canvas no build.
  - Agora o player de canvas (`src/player.js`) e o CAS/USM de referência (`src/shaders/cas.glsl`) são código do projeto, reescritos a partir do Better xCloud (MIT, redphx).
  - Os shaders gerados são idênticos byte a byte aos da v10.2.6: a imagem e o custo de GPU não mudam.
- **Um único script para o navegador e para o app.**
  - O tratamento roda no `play.xbox.com`.
  - Abrir `www.xbox.com/play` leva sempre ao `play.xbox.com`, inclusive pela navegação interna do site. Um link de jogo da www cai na página inicial do play.
  - Quem chega do `play.xbox.com` ("Exit preview") ou volta à www até 10 s depois de um redirecionamento fica na www: não há loop.
- **O app abre direto no `play.xbox.com`** e injeta um único script, nas duas origens.
- **Sai a nitidez "Nativo"**, que seguia o menu do Better xCloud. Quem tinha "Nativo" salvo fica com o processamento que ele já aplicava (CAS por padrão): a imagem não muda.
- **Saem do painel e do HUD** os avisos e ajustes que liam o Better xCloud: renderizador, bitrate e resolução do menu dele, posição sob a barra de estatísticas dele.
- **Correção:** se o tratamento falhar ao iniciar, o canvas mostra o vídeo sem tratamento. Antes, o programa herdado do Better xCloud desenhava um quadro quase preto no `play.xbox.com`.
- A medição exportada não tem mais o campo `betterXcloud`.
- As configurações salvas na www não passam para o `play.xbox.com`, porque cada site guarda as suas.

Não medido nesta versão: custo de GPU e frame time no aparelho com o script novo (os shaders são os mesmos da v10.2.6), e o `play.xbox.com` no Chrome do Mac com o script novo. A validação é feita no pré-lançamento.
