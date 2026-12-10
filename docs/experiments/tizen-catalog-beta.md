# Experimento beta: catálogo Tizen no Android

## Objetivo
Verificar se a apresentação de cliente Samsung/Tizen altera a visibilidade do GTA VI no catálogo do Xbox Cloud Gaming no Poco F7, sem modificar a branch main nem comprar o jogo antecipadamente.

## Contexto existente
A v11 já oferece a opção **1080p HQ (como TV Samsung)** para negociação de resolução do stream. Isso não comprova que a identidade usada na negociação de vídeo também afeta a consulta do catálogo.

## Hipóteses
- H0: o catálogo não muda com a identidade do cliente; a elegibilidade é validada no servidor.
- H1: o catálogo muda, mas a reprodução continua sujeita a validações de conta, licença, região e plataforma.

## Critérios de teste
1. Capturar resultado do catálogo padrão, com data, região e conta de teste (sem registrar tokens).
2. Inspecionar a implementação existente de identidade de cliente antes de alterar qualquer header.
3. Disponibilizar modo Tizen experimental **opt-in**, desativado por padrão, somente na branch beta.
4. Comparar presença do GTA VI e a resposta de erro, se houver; não assumir que aparição implica reprodução autorizada.
5. Preservar configuração e funcionamento da v11; nunca publicar credenciais ou tokens.
6. Reverter o modo experimental automaticamente ao encontrar falhas de autenticação ou incompatibilidade.

## Entregáveis pendentes
- Implementação e testes do modo experimental.
- Build APK assinado para teste.
- Release marcada como pre-release com APK anexado.

**Status:** plano de experimento registrado; APK ainda não compilado e release ainda não publicada.
