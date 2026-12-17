# Bingo Master

Painel independente para administrar instalações SaaS do BingoOn. Baseado nos padrões do ClubeOn Master (`p3rtub4d00/admespacoon`): autenticação por cookie HttpOnly, JWT, licença armazenada como hash, datas de cobrança e auditoria. Interface e domínio adaptados para bingos; não inclui módulos de reservas do ClubeOn.

## Esta versão
- Login do Master, sessão de 8 horas e limite de tentativas.
- Cadastro e edição de bingos, responsável, telefone, URL, mensalidade e vencimento.
- Suspensão, desbloqueio, liberação por 24 horas, alteração de vencimento, rotação de licença e arquivamento lógico.
- Registro manual de recebimentos e histórico de ações; valores em centavos.
- Endpoint de licença autenticado e última comunicação da instalação.
- Layout adaptado para celular e computador.

## Executar
Node.js 22 ou superior. Execute `npm ci`, configure as variáveis de `.env.example` no ambiente e rode `npm start`. Para carregar um arquivo local explicitamente: `node --env-file=.env server/index.js`. Testes: `npm test`.

Use um banco MongoDB exclusivo chamado `bingomaster`. Nunca aponte para o banco de produção do Pix do Bingo ou do ClubeOn. `APP_URL` deve ser a origem HTTPS exata do novo Master. `MASTER_PASSWORD` exige ao menos 12 caracteres e `JWT_SECRET` 32. Segredos não devem ir para o GitHub. No Render, use `render.yaml` e preencha as variáveis manuais.

## Integração com BingoOn
`POST /api/license/check` recebe JSON `{ "id": "ID_DO_CADASTRO", "key": "LICENCA" }` e retorna somente `id`, `status` e `dueDate`. A licença aparece uma única vez ao criar/rotacionar; salve no ambiente da instalação. Status: `active`, `expired`, `suspended`. Suspensão explícita prevalece sobre liberação temporária; o botão liberar por 24h remove a suspensão e define o prazo temporário.

O BingoOn possui cliente de licença no servidor. Configure `BINGO_MASTER_URL`, `BINGO_MASTER_ID` e `BINGO_MASTER_KEY` na instalação. A consulta ocorre a cada 60 segundos. Vencimento, suspensão ou revogação bloqueiam novas vendas, preservando Pix anteriores, consultas e rodadas de compras pagas. Falhas de rede têm tolerância de 15 minutos desde a última validação; após reinício sem validar não há liberação. Consulte `MASTER_INTEGRATION.md` no repositório BingoOn para detalhes. A URL cadastrada é informativa; não há provisionamento automático do Render. Cada instalação deve manter banco próprio. Registrar pagamento não muda vencimento automaticamente: ajuste o período contratado na ação específica.

## Próximos módulos
Provisionamento, publicidade exclusiva do Master, recuperação de acesso de locatários, notificações push ainda não foram migrados. As mensalidades podem ser recebidas por Pix com confirmação automática no Mercado Pago do Master. Não copiar tokens de contas dos locatários para o Master.

## Segurança e operação
APIs administrativas exigem sessão; mutações do navegador verificam origem. Não há senha padrão nem segredos no repositório. Licenças não retornam cadastros ou dados financeiros. Configure backup do banco antes de operar e proteja o acesso ao painel. O histórico de recebimentos é manual e não substitui conciliação bancária. Pix do Bingo permanece independente e intocado.

## Demonstração e publicidade
Cada cadastro possui ações para ativar/desativar demonstração. A alteração chega à instalação em aproximadamente 5 segundos; o aviso público pode levar mais 15 segundos para atualizar. A demonstração desativa novas cobranças (inclusive anúncios) e vendas manuais; mantém consultas, recebimentos de Pix já emitidos e conclusão de rodadas anteriores. Não cria cartelas gratuitas nem modifica bots.

A gestão de publicidade fica em `/publicidade.html`. A opção inicial “Publicidade da rede” gerencia campanhas, planos e aprovação no banco do Master. A página pública é `/anuncie` e recebe Pix na conta Mercado Pago da plataforma. Cada plano define sua distribuição (toda a rede, incluindo futuros bingos, ou lista de instalações). O autoatendimento usa a distribuição do plano, sem aceitar alterações pelo anunciante. Campanhas manuais têm a mesma seleção. O botão Distribuição permite alterar a cobertura de um anúncio existente.

Os telões consultam o Master com a licença exclusivamente entre servidores. O Master verifica licença, estado, aprovação, vigência e cobertura. Imagens de campanhas ativas são servidas pelo Master, sem copiar arquivos para cada bingo. O BingoOn atualiza o conteúdo automaticamente, normalmente em até um minuto. Falhas na consulta removem os anúncios centrais após a janela de atualização, sem manter campanhas pausadas indefinidamente. Campanhas antigas permanecem nas opções por instalação, usando o proxy protegido e as credenciais criptografadas já existentes. Não há migração destrutiva de pagamentos anteriores.

O QR Code de publicidade do BingoOn aponta para `/anuncie` do Master. Endereços antigos `/anuncie` no BingoOn redirecionam para essa página; `anuncie.html?legacy=1` preserva o fluxo das compras de publicidade anteriores.

O webhook `/api/billing/webhook` concilia separadamente mensalidades e anúncios. A notificação não comprova pagamento: o servidor consulta o Mercado Pago da conta que emitiu o Pix e confere ID, referência, valor, moeda, método e produção. O material só pode ser enviado com token privado do pedido, após aprovação financeira, e só vai ao ar após aprovação administrativa. A aprovação não é permitida antes do pagamento. Uploads aceitam até três imagens raster JPG/PNG/WebP, cada uma até 2,5 MB, com validação de assinatura e sem SVG.

Guarde `JWT_SECRET` com o backup: ele também protege as credenciais das instalações usadas para administrar campanhas antigas. As novas campanhas usam a conexão Mercado Pago do Master.

## Renovação Pix e OAuth do Master
No cadastro de cada bingo, configure mensalidade maior que zero e e-mail do responsável. Suspensão e vencimento pausam sorteios e vendas no BingoOn; a administração permanece acessível para renovação. A renovação usa o preço cadastrado, com QR Code e copia e cola na administração. Com e-mail cadastrado, a emissão é solicitada automaticamente ao abrir a área administrativa bloqueada; sem e-mail, o responsável o informa uma vez. Valor zero não gera cobrança.

No Master, conecte a conta recebedora em Mercado Pago. Variáveis necessárias: `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_TOKEN_ENCRYPTION_KEY` (32+ caracteres), `MERCADOPAGO_REDIRECT_URI=https://bingomaster.onrender.com/api/oauth/mercadopago/callback`. Cadastre essa URL também nas URLs de retorno autorizadas da aplicação no Mercado Pago. `MERCADOPAGO_ACCESS_TOKEN` é o fallback legado opcional da conta do proprietário da plataforma; nunca é copiado de contas dos locatários. Tokens OAuth do Master usam coleções próprias e AES-GCM. A conexão exige sessão do Master, origem correta e state de uso único vinculado a cookie HttpOnly.

Webhook: `/api/billing/webhook`. Uma notificação apenas dispara a consulta autenticada ao Mercado Pago; a informação recebida pelo webhook nunca libera acesso por si só. A confirmação também é consultada durante a validação da licença (intervalo mínimo de 15 segundos por instalação). Somente Pix aprovado em produção, de valor, referência, conta e pagamento correspondentes, renova a licença. A aplicação usa transação MongoDB (replica set/Atlas) para registrar a renovação, pagamento e auditoria uma única vez. Uma mensalidade acrescenta um mês ao maior valor entre vencimento atual e data de confirmação, limitando o dia ao último dia do mês. O pagamento também remove a suspensão e a liberação temporária, conforme a regra da plataforma.

Uma licença explicitamente suspensa nunca é reaberta pela tolerância de rede. Falhas transitórias preservam o último estado confirmado por até 15 minutos; após isso a operação bloqueia. Compras forçam nova validação. Pix de cartelas já emitidos continuam sendo conciliados durante a suspensão.

## Notificações do Master
O botão Avisos reúne histórico e contador de não lidos. O responsável ativa o push em cada aparelho, mediante permissão do navegador. No iPhone/iPad, usar o PWA instalado quando o navegador exigir. É possível testar o envio e desativar o aparelho; sair da conta tenta remover a inscrição local. Nenhuma permissão é solicitada automaticamente ao abrir a página.

Configure `MASTER_VAPID_PUBLIC_KEY` e `MASTER_VAPID_PRIVATE_KEY` uma única vez no Render; não publique a chave privada. As inscrições de push são criptografadas com o `JWT_SECRET`. Os avisos incluem novas artes aguardando aprovação, recebimentos registrados a partir da ativação do recurso e vencimentos próximos (janela de três dias, um dia, dia do vencimento e vencido). A verificação acontece a cada minuto enquanto o serviço está em execução e também ao consultar Avisos. O histórico é preservado por 90 dias. Cada evento tem chave única para evitar novos avisos do mesmo fato; a entrega push tem fila persistente, tentativas com intervalo crescente e limpeza de inscrições expiradas. A entrega depende também da permissão, conexão e políticas do navegador e do sistema operacional.

O conteúdo do push é genérico, sem nomes de clientes, telefones ou valores financeiros na tela bloqueada. O detalhamento fica no painel autenticado. Campanhas aprovadas têm o botão Compartilhar no WhatsApp: o servidor usa o contato cadastrado e conta as instalações habilitadas para a distribuição naquele momento. A mensagem informa o período contratado e a data final; essa contagem não afirma que todos os telões estejam ligados ou que uma impressão já ocorreu. O responsável revisa a prévia e efetua o envio no WhatsApp.
