# Migração Pix para Orders na VPS

Esta entrega adiciona Orders para novas cobranças de cartelas regulares/especiais, mensalidades e publicidade.
Não altera sorteios, prêmios, bots, licenças ou valores de compras anteriores.
A criação continua em Payments se MERCADOPAGO_API não estiver configurada; o opt-in é explícito.
O modo Orders não faz fallback silencioso para Payments em caso de erro.

## Antes de ativar

1. Guarde uma cópia privada dos dois arquivos .env e um backup dos bancos Atlas.
2. Mantenha JWT_SECRET, SESSION_SECRET, COMPROVANTE_VALIDACAO_SECRET e MERCADOPAGO_TOKEN_ENCRYPTION_KEY.
3. Use aplicações do tipo Checkout Transparente / API de Orders na conta nova.
   Recomenda-se uma aplicação para o BingoOn e outra para o Master: cada uma aponta seu webhook ao sistema correspondente.
4. Cadastre os callbacks OAuth:
   - BingoOn: https://bingo.rubli.com.br/api/oauth/mercadopago/callback
   - Master: https://masterbingo.rubli.com.br/api/oauth/mercadopago/callback
5. Configure o tópico de Orders no painel Mercado Pago (o payload usa type=order).
   - BingoOn: https://bingo.rubli.com.br/webhook-mercadopago
   - Master: https://masterbingo.rubli.com.br/api/billing/webhook
   Orders não aceita notification_url no corpo da cobrança. Ambos os servidores aceitam order, orders e payment para a transição.
6. Copie o segredo de assinatura de cada aplicação para MERCADOPAGO_WEBHOOK_SECRET do sistema correspondente.
   Se legado e OAuth usam aplicações diferentes, mantenha o segredo legado e use MERCADOPAGO_OAUTH_WEBHOOK_SECRET para OAuth.
   O Master agora também exige assinatura válida no webhook; configure seu segredo antes de operar.

## Variáveis na VPS

Acrescente aos dois arquivos .env:

```env
MERCADOPAGO_API=orders
MERCADOPAGO_ORDERS_PRODUCTION=true
```

A segunda variável declara que o token direto configurado é de produção. Não transforma credenciais de teste em reais.
Para OAuth, o modo de produção é obtido da resposta de autorização persistida no banco; live_mode=false continua bloqueado.
O servidor consulta /users/me, recusa contas test_user, verifica o país e compara o recebedor com a conta original.
A resposta de Orders não contém live_mode como Payments: não inferimos produção do prefixo do token.
Não habilite essa declaração com token de teste.

Atualize MERCADOPAGO_CLIENT_ID e MERCADOPAGO_CLIENT_SECRET com os dados da aplicação nova.
MERCADOPAGO_REDIRECT_URI deve continuar sendo o callback HTTPS do próprio sistema.
MERCADOPAGO_ACCESS_TOKEN é somente o fallback direto legado. Não substitui uma conexão OAuth ativa no banco.
Se já existe estado OAuth, conecte a nova conta pelos painéis depois da atualização; trocar apenas o .env não muda a conta conectada.
Não apague registros antigos de contas nem altere a chave de criptografia.

## Atualização do código

Faça git status --short antes de git pull --ff-only em cada repositório e preserve quaisquer alterações locais.
Os arquivos .env são privados e não fazem parte desta entrega. Não os inclua em commits.
Depois de ajustar os ambientes, reinicie os serviços:

```bash
sudo systemctl restart bingomaster
sudo systemctl restart bingoon
```

Confirme /health no Master, acesso ao administrador do BingoOn e última comunicação da licença.
Faça a conexão OAuth em ambos os painéis com a conta nova e confira o recebedor antes de qualquer pagamento.

## Confirmação e compatibilidade

Orders usa identificadores ORD e uma única transação Pix nesta integração.
A liberação exige consulta autenticada ao provedor, status processed/accredited tanto na order quanto na transação,
recebedor original, país BRA, valores brutos correspondentes e ausência de reembolso/contestação.
O valor líquido de uma transação pode incluir taxas; não é confundido com o preço bruto da compra.
Os fluxos existentes conferem também o valor e a referência do registro local.
Webhook não comprova pagamento por si só. Confirmações repetidas reutilizam a venda ou a transação de renovação.

Pagamentos numéricos antigos continuam sendo consultados em /v1/payments usando a conta salva no registro.
Isso depende de credenciais ainda válidas da conta antiga. Uma conta indisponível não passa a ser consultável pela conta nova.
Compras anteriores não são apagadas nem marcadas pagas por causa da migração.
Em token direto legado, substituir a única credencial antiga pode impedir consultas históricas; preserve-a com seu backup e faça conciliação antes da troca.
Tokens OAuth históricos também podem precisar da aplicação antiga para renovação; esta entrega não reautoriza contas indisponíveis.

Orders pode criar a transação de forma assíncrona. A integração consulta a mesma order por até cinco tentativas curtas.
Se o QR ainda não existir, retorna erro sem liberar cartelas ou acesso; não inventa um QR.
A referência mantém a mesma chave de idempotência quando a mesma cobrança é reenviada.
A renovação Orders envia transactions.payments[0].expiration_time=PT30M, com corpo estável entre tentativas.
A reserva local inicial de 31 minutos é substituída pelo vencimento retornado pelo provedor após emitir o Pix.
O modo Payments conserva a data de validade absoluta do fluxo legado.
A data de recebimento registrada para Orders usa last_updated_date da consulta de confirmação;
não deve ser interpretada como um campo date_approved fornecido por Orders.

## Validação antes de operar

A suíte nova usa respostas simuladas de API e modelos isolados: cobre normalização, valor, conta, referência, assinatura,
confirmações concorrentes e compatibilidade com IDs antigos. Não houve cobrança ou pagamento real nesta entrega.
É necessário validar no ambiente configurado: emissão de Pix, QR/copia e cola, recebedor, webhook,
confirmação única, cartelas e renovação. Usar credenciais de produção não substitui essa validação.
Split com application_fee é recusado, pois não foi migrado para uma mecânica de comissão Orders.

Referências oficiais:
- https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/resources/migrate-payments-to-orders
- https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api/create-order/post
- https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api/get-order/get
- https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/notifications


## Resultado dos testes desta entrega

- BingoOn: 59 testes direcionados de Pix/OAuth/assinatura/valor/duplicidade passaram.
- Master: 71 testes passaram, incluindo a suíte completa e os novos testes de Orders.
- A suíte completa do BingoOn mantém 32 falhas também reproduzidas no código original;
  a comparação dos nomes das falhas não encontrou regressões introduzidas por esta migração.
- Não houve teste com a conta Mercado Pago real do proprietário nem aplicação na VPS.

Referências de anúncios usam ad- no provedor, pois Orders não aceita dois-pontos.
O adaptador converte para o formato interno ad: apenas ao validar os registros existentes.

## Ajuste da emissão de renovação Orders

A renovação utiliza a duração Pix documentada PT30M dentro da transação, sem enviar esse prazo no nível raiz
da order automática. O mesmo registro é reutilizado nas tentativas; somente pagamento aprovado muda vencimento
e suspensão. Rejeições da API mostram HTTP e códigos de máquina filtrados, sem imprimir corpo da resposta,
credenciais ou dados do pagador. Os testes exercitam a emissão Orders/Payments e tentativas repetidas.
Ainda é necessário confirmar a emissão real na VPS com as credenciais do Master.

## Recuperação de conflito de idempotência

Antes de reemitir uma fatura existente que ainda não possui paymentId local, Orders é consultado na conta original
pela referência da fatura e pela janela de criação. Um único resultado é lido novamente por ID e comparado
com referência e valor locais; ele é recuperado sem outro POST. Cobranças já aprovadas passam pela mesma
transação de renovação e não acrescentam outro mês na repetição. Resultados divergentes, múltiplos ou
falha na consulta interrompem a emissão. Faturas sem ID com mais de 30 dias exigem conciliação manual.

Sem cobrança encontrada, o corpo e uma chave de requisição aleatória são persistidos atomicamente na fatura
antes da emissão. Um conflito 409 ou falha de rede não troca essa chave automaticamente. Na migração,
faturas antigas sem esses campos recebem uma chave nova apenas depois da busca vazia no provedor.
Correções do formulário após uma recusa definitiva HTTP 400 só preparam outra chave se a consulta não
encontrou cobrança e o corpo mudou; a troca usa comparação da chave anterior no MongoDB.

Não é necessário alterar .env. A suíte completa do Master passou com 71 testes; a confirmação real na VPS
ainda deve ser feita com as credenciais do proprietário.

Referência: https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api/search-order/get


### Alteração do valor da renovação

Ao gerar ou atualizar o Pix, o Master compara a cobrança aberta com a mensalidade atual do bingo. Se o Pix Orders anterior ainda estiver pendente, consulta e valida conta, referência, valor e método, solicita o cancelamento e confirma o estado remoto antes de emitir o novo valor. Se o pagamento anterior já foi aprovado, concilia o valor original uma única vez e não gera outra cobrança. Falhas ou cancelamento ainda pendente impedem uma nova emissão. O registro anterior permanece com o valor original para auditoria.

Rascunhos sem emissão confirmada só mudam de valor após consulta ao provedor; requisições de resultado incerto preservam a chave e os dados originais. A liberação da licença continua dependendo da confirmação do pagamento.

Validação automatizada: 71 testes aprovados. Após atualizar a VPS e reiniciar o Master, recarregue o painel e use **Gerar ou atualizar Pix**; confira o novo valor antes de pagar.
