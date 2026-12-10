# Beta Android com perfil Samsung Tizen

## Objetivo

Medir se o catálogo do Xbox Cloud Gaming muda quando o WebView do APK apresenta o User-Agent de uma Samsung Smart TV desde a primeira navegação. A comparação usa a mesma conta, região e licença do GTA VI. O resultado esperado do beta é um APK instalável e evidência de quais sinais o WebView enviou e, se houver sessão de teste, se o catálogo mudou.

## Abordagens

- **User-Agent no WebView.** Usar o perfil Samsung Tizen 10.0 publicado pela Samsung no ponto em que `MainActivity` já configura o User-Agent. A mudança é nativa, ocorre antes da primeira navegação e segue o fluxo normal de login. É a abordagem proposta para o primeiro beta.
- **Perfil da sessão de jogo.** O modo 1080p HQ já declara Tizen no corpo e em `x-ms-device-info` de `/sessions/cloud/play`. Esse ponto ocorre depois que o usuário seleciona o jogo e serve para comparar o comportamento do stream.

## Teste preliminar

Duas requisições anônimas por perfil à página inicial do Xbox Cloud retornaram HTTP 200. Com os mesmos cabeçalhos, variando apenas o User-Agent, o HTML recebido teve cerca de 442 kB no perfil Android e 228 kB no perfil Tizen. A resposta inclui `User-Agent` no cabeçalho `Vary`. Isso mostra uma diferença na página inicial. A disponibilidade no catálogo autenticado e a abertura do GTA VI ainda precisam de teste.

## Escopo e verificação

- Usar a branch `test-apk-beta-release`, baseada na v11.0.0. Identificar a versão experimental nos metadados Android e distribuir apenas o APK. O userscript e o bundle compartilhado seguem na v11.0.0.
- Conferir no WebView real, usando um endpoint de teste, o `User-Agent` do documento e de uma requisição feita pela página, `navigator.userAgent` e os Client Hints disponíveis. Rodar `tools/check.sh completo`, verificar a assinatura do APK e testar o carregamento do Xbox Cloud em emulador ou aparelho.
- Comparar login, catálogo e abertura do jogo com o APK estável quando houver uma conta elegível disponível. O anúncio da Xbox exige a compra do GTA VI e indica que a disponibilidade depende do mercado e do dispositivo. A aceitação do perfil pelo servidor é uma hipótese do teste.
- O fluxo de release padrão empacota o userscript junto com o APK. Para o beta, preparar o APK e as notas na branch de teste e usar uma pré-release com um único anexo após a confirmação exigida pelo projeto para publicar.

Referências: [Formato do User-Agent da Samsung](https://developer.samsung.com/browser/user-agent-string-format.html), [WebSettings do Android](https://developer.android.com/reference/android/webkit/WebSettings#setUserAgentString(java.lang.String)), [Anúncio da Xbox para TVs Samsung](https://news.xbox.com/en-us/2026/12/08/grand-theft-auto-6-xbox-cloud-samsung-tvs-gta/amp/).

## Diagnóstico após o beta 1

- Tizen 10.0 é a versão de sistema listada para as TVs Samsung de 2026. A Xbox documenta o acesso ao jogo pelo aplicativo do Gaming Hub. A Samsung publica perfis genéricos do navegador e do WebView para TVs, e as fontes consultadas não informam os cabeçalhos específicos do aplicativo Xbox. [Modelos e versões Samsung](https://developer.samsung.com/smarttv/develop/specifications/tv-model-groups.html), [User-Agent do WebView de TV](https://developer.samsung.com/smarttv/develop/guides/fundamentals/retrieving-platform-information.html).
- Uma rodada no emulador com navegações identificadas por parâmetros de URL abriu a página inicial após trocar o Client Hint de plataforma por Linux ou omitir os metadados. Na repetição com o mesmo endereço, cookies e cache limpos e service worker desativado, os três perfis voltaram a mostrar “Update required”. A alteração dos Client Hints, isoladamente, ficou sem validação como correção.
- Mantendo os mesmos Client Hints e a URL inicial, duas rodadas alternadas confirmaram que o perfil genérico de WebView da Samsung abriu a página inicial e o perfil Samsung Browser exibiu o aviso. Ambos declaram Tizen 10.0. O beta 2 usa o perfil de WebView documentado pela Samsung para corrigir a abertura no Android.
- A ficha pública do GTA VI abriu no Chromium com os dois perfis Tizen documentados e com o perfil Android. Nos três casos, a ficha listou consoles Xbox e Smart TVs compatíveis como plataformas para nuvem. A reprodução autenticada continuou sem teste.
