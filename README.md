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

A gestão de publicidade fica em `/publicidade.html`: selecione a instalação para gerenciar planos, aprovações, pausa/reativação, prazos e cadastros manuais. O Master faz chamadas servidor a servidor autenticadas com a licença da instalação; a chave fica criptografada no banco e não vai para o navegador. Os cadastros novos armazenam essa conexão automaticamente. Para instalações cadastradas antes da migração, `POST /api/master/bingos/:id/ads-connection` recebe `{ "key": "LICENCA_DA_INSTALACAO" }` com sessão do Master. Só a licença válida daquele cadastro é aceita. Ao rotacionar a licença atualize também a instalação.

Os anúncios e as imagens continuam no banco de cada bingo; o formulário público, Pix, upload e exibição no telão permanecem na instalação. A mudança transfere a administração para o Master sem apagar ou copiar anúncios. O administrador locatário não tem acesso às APIs administrativas de publicidade. O proxy só permite rotas de anúncios, sem redirecionar ou expor credenciais. Guarde `JWT_SECRET` com o backup: ele também protege a criptografia das conexões.

## Renovação Pix e OAuth do Master
No cadastro de cada bingo, configure mensalidade maior que zero e e-mail do responsável. Suspensão e vencimento pausam sorteios e vendas no BingoOn; a administração permanece acessível para renovação. A renovação usa o preço cadastrado, com QR Code e copia e cola na administração. Com e-mail cadastrado, a emissão é solicitada automaticamente ao abrir a área administrativa bloqueada; sem e-mail, o responsável o informa uma vez. Valor zero não gera cobrança.

No Master, conecte a conta recebedora em Mercado Pago. Variáveis necessárias: `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_TOKEN_ENCRYPTION_KEY` (32+ caracteres), `MERCADOPAGO_REDIRECT_URI=https://bingomaster.onrender.com/api/oauth/mercadopago/callback`. Cadastre essa URL também nas URLs de retorno autorizadas da aplicação no Mercado Pago. `MERCADOPAGO_ACCESS_TOKEN` é o fallback legado opcional da conta do proprietário da plataforma; nunca é copiado de contas dos locatários. Tokens OAuth do Master usam coleções próprias e AES-GCM. A conexão exige sessão do Master, origem correta e state de uso único vinculado a cookie HttpOnly.

Webhook: `/api/billing/webhook`. Uma notificação apenas dispara a consulta autenticada ao Mercado Pago; a informação recebida pelo webhook nunca libera acesso por si só. A confirmação também é consultada durante a validação da licença (intervalo mínimo de 15 segundos por instalação). Somente Pix aprovado em produção, de valor, referência, conta e pagamento correspondentes, renova a licença. A aplicação usa transação MongoDB (replica set/Atlas) para registrar a renovação, pagamento e auditoria uma única vez. Uma mensalidade acrescenta um mês ao maior valor entre vencimento atual e data de confirmação, limitando o dia ao último dia do mês. O pagamento também remove a suspensão e a liberação temporária, conforme a regra da plataforma.

Uma licença explicitamente suspensa nunca é reaberta pela tolerância de rede. Falhas transitórias preservam o último estado confirmado por até 15 minutos; após isso a operação bloqueia. Compras forçam nova validação. Pix de cartelas já emitidos continuam sendo conciliados durante a suspensão.
