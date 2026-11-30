# xCloud Enhanced para Android — v11.0.0

App Android próprio (WebView) que abre o `play.xbox.com` e injeta o userscript desta versão (`xcloud-enhanced.user.js`, tratamento de imagem **v11.0.0**). Não depende do Better xCloud nem é o app dele.

## Instalar

1. Baixe `xcloud-imagefilter-11.0.0.apk` em [Releases](https://github.com/MatheusDourado/xbox-xcloud-image-enhancer/releases/latest) (gerado pela CI a partir do commit da versão).
2. No celular, permita instalar apps da fonte usada (navegador ou gerenciador de arquivos) e instale.
3. Abra **xCloud Enhanced** (ícone de nuvem com controle), faça login na conta Microsoft e entre num jogo.
4. O painel **Tratamento de imagem** abre pelo botão redondo **xCloud Enhanced**. Em **05 Indicadores e ferramentas**, ligue os indicadores no jogo: no celular eles ficam na faixa preta ao lado do vídeo.

Pode ser instalado junto com o app oficial: o pacote é outro (`com.imagefilter.xcloud`) e o login é separado.

## O que o app faz

- Abre `https://play.xbox.com/` em tela cheia, paisagem, tela sempre ligada, sem barras do sistema.
- Injeta o userscript **antes dos scripts da página** (document-start) em `www.xbox.com` e `play.xbox.com`, só no frame principal (na www ele só leva `/play` ao `play.xbox.com`). Usa a API de document-start do Android System WebView (a mesma do `androidx.webkit`). Em WebView antigo sem esse recurso, avisa e injeta no início do carregamento.
- User-agent do Chrome Android (sem a marca de WebView, que o xCloud recusa).
- **Stream em 1080p**: o xCloud escolhe a resolução pelo sistema informado e manda 720p para Android. No painel, **Desempenho e rede → Resolução do stream** pede 1080p ao servidor, e **Impedir queda de resolução** segura o 1080p. Valem a partir do próximo jogo.
- **Marcado como jogo** (Android Game Mode / HyperOS Game Turbo): adicione o app ao Game Turbo para manter CPU e GPU em desempenho. O downscaling e a troca de FPS pelo sistema ficam desligados.
- O painel mostra se a decodificação é por hardware (MediaCodec) e o DT por quadro. No Android, ~5–15 ms é normal mesmo com hardware.
- **Taxa da tela**: no painel, *Taxa da tela (app)* fixa 60/90/120 Hz (ou deixa o sistema decidir). A escolha fica salva no app. No Android 15+ o app também registra o voto de taxa de quadros do próprio WebView e desliga o aumento de taxa por toque. O sistema pode ignorar o pedido (o HyperOS já ignorou): o painel e o HUD avisam quando a tela segue a 90/120 Hz com o jogo a 60 FPS.
- **Suavidade**: alvo de buffer solicitado ao navegador, independente do renderizador; o painel informa suporte e o atraso medido. Não é uma garantia de latência máxima.
- Botão B do controle não fecha o jogo (Android converte B não tratado em "voltar").
- **Exportar medição** salva o JSON em `Downloads/xCloud ImageFilter`; **Copiar configuração** usa a área de transferência do sistema.
- Depuração remota habilitada: com o celular no PC por USB, abra `chrome://inspect` para ver o console.

Limitações: O microfone não é solicitado. Não há atualização automática.

## Sugestão inicial no Poco F7

Use os padrões da v9: saída **Automática** (renderiza na altura real da tela, ~1220–1280 px, com FSR, e aplica a nitidez no tamanho final), Nitidez USM 3, orçamento 6 ms. Para aparência mais natural, prefira Nitidez 2–3: valores altos aumentam a cintilação de textura. Para testar a **Reconstrução neural** (experimental), ligue-a e use Nitidez ~2,5. Compare **Novo tratamento** com **Referência: só nitidez**. Se aparecer o aviso de injeção tardia, atualize o **Android System WebView** pela Play Store.

## Build

Sem Gradle nem Android SDK (Ubuntu 24.04):

```sh
sudo apt-get install aapt dalvik-exchange zipalign apksigner openjdk-21-jdk-headless
android/build.sh
```

O script gera o userscript (`tools/build.py`), baixa o `android.jar` da API 34 se faltar, compila, gera o dex e assina com `android/debug.keystore`. Essa chave é **de teste** (senha `android`) e é fixa para que novas versões instalem por cima; não é segredo nem serve para loja.

Validação da v10.1.0: mesmo certificado de teste das versões 9.x e 10.0.0, `minSdk 28`, `targetSdk 34`; `versionCode` 100100. Testes Node e Chrome/WebGL/WebGPU (SwiftShader) passaram; veja [as notas](../docs/historico/release-v10.1.0.md). A v9.7 rodou num Poco F7 (Android 16) com o xCloud real: captura direta, exportação da medição e rede confirmadas. As correções da v10.0.0 e da v10.1.0 vêm da medição e da auditoria desse aparelho, mas **esta build ainda não rodou no Poco**.
