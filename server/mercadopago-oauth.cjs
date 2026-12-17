const crypto = require('node:crypto');

const hash = value => crypto.createHash('sha256').update(String(value)).digest('base64url');
const erro = (message, status = 503) => Object.assign(new Error(message), { status });

// Mesmo formato AES-GCM do ClubeOn. Segredos nunca entram nas configurações públicas.
function cofre(segredo) {
    if (typeof segredo !== 'string' || segredo.length < 32) throw erro('Criptografia do Mercado Pago não configurada.');
    const key = crypto.createHash('sha256').update(segredo).digest();
    return {
        encrypt(value) {
            const iv = crypto.randomBytes(12);
            const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
            const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
            return [iv, cipher.getAuthTag(), data].map(x => x.toString('base64url')).join('.');
        },
        decrypt(value) {
            const parts = String(value).split('.');
            if (parts.length !== 3) throw erro('Credencial protegida inválida.');
            const [iv, tag, data] = parts.map(x => Buffer.from(x, 'base64url'));
            const cipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            cipher.setAuthTag(tag);
            return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
        }
    };
}

function criarModelos(mongoose) {
    const model = (name, fields) => mongoose.models[name] || mongoose.model(name, new mongoose.Schema(fields));
    return {
        Estado: model('MasterMPInstalacao', { _id: String, conta: String }),
        Conta: model('MasterMPConta', {
            _id: String, access: String, refresh: String, expira: Date, live: Boolean,
            conectado: Date, atualizado: Date, lease: String, leaseAte: Date
        }),
        Tentativa: model('MasterMPOAuthTentativa', {
            _id: String, sessao: String, verifier: String,
            expira: { type: Date, expires: 0 }
        })
    };
}

function criarGestorMercadoPago({ Estado, Conta, Tentativa, env = process.env, fetchImpl = globalThis.fetch }) {
    const callbackPath = '/api/oauth/mercadopago/callback';
    function configuracao() {
        try {
            const base = new URL(env.BASE_URL);
            const callback = new URL(env.MERCADOPAGO_REDIRECT_URI || callbackPath, base);
            if (base.protocol !== 'https:' || base.username || base.password || callback.origin !== base.origin || callback.pathname !== callbackPath ||
                callback.search || callback.hash || callback.username || callback.password || !env.MERCADOPAGO_CLIENT_ID || !env.MERCADOPAGO_CLIENT_SECRET) return null;
            cofre(env.MERCADOPAGO_TOKEN_ENCRYPTION_KEY);
            return { callback: callback.href, origin: base.origin };
        } catch { return null; }
    }
    const vault = () => cofre(env.MERCADOPAGO_TOKEN_ENCRYPTION_KEY);
    async function trocar(body) {
        const response = await fetchImpl('https://api.mercadopago.com/oauth/token', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(10000),
            body: JSON.stringify({ client_id: env.MERCADOPAGO_CLIENT_ID, client_secret: env.MERCADOPAGO_CLIENT_SECRET, ...body })
        });
        if (!response.ok) throw erro('Não foi possível autorizar o Mercado Pago. Reconecte a conta.', 502);
        const token = await response.json();
        if (typeof token.access_token !== 'string' || !token.access_token || typeof token.refresh_token !== 'string' ||
            !token.refresh_token || !/^[1-9]\d*$/.test(String(token.user_id)) || !Number.isFinite(Number(token.expires_in)) || !(Number(token.expires_in) > 0)) {
            throw erro('Resposta incompleta do Mercado Pago.', 502);
        }
        return token;
    }
    function dadosToken(token) {
        return {
            access: vault().encrypt(token.access_token), refresh: vault().encrypt(token.refresh_token),
            expira: new Date(Date.now() + Number(token.expires_in) * 1000),
            live: token.live_mode === true, atualizado: new Date()
        };
    }
    async function ativa() {
        const state = await Estado.findById('instalacao').lean();
        // Só instalações antigas sem estado OAuth mantêm o token legado.
        return state ? state.conta : (env.MERCADOPAGO_ACCESS_TOKEN ? 'legacy' : '');
    }
    async function status() {
        const id = await ativa();
        const conta = id && id !== 'legacy' ? await Conta.findById(id).lean() : null;
        return {
            configurado: Boolean(configuracao()), conectado: id === 'legacy' || Boolean(conta?.access),
            legado: id === 'legacy', contaId: conta?._id || null, producao: conta?.live === true,
            expiraEm: conta?.expira || null
        };
    }
    async function iniciar(sessionID) {
        const config = configuracao();
        if (!config) throw erro('A conexão precisa ser configurada pelo responsável pela instalação.');
        const state = crypto.randomBytes(32).toString('base64url');
        const verifier = crypto.randomBytes(48).toString('base64url');
        await Tentativa.create({ _id: hash(state), sessao: hash(sessionID),
            verifier: vault().encrypt(verifier), expira: new Date(Date.now() + 10 * 60 * 1000) });
        const params = new URLSearchParams({ response_type: 'code', client_id: env.MERCADOPAGO_CLIENT_ID,
            platform_id: 'mp', redirect_uri: config.callback, state,
            code_challenge: hash(verifier), code_challenge_method: 'S256' });
        return 'https://auth.mercadopago.com.br/authorization?' + params;
    }
    async function concluir({ state, code, sessionID, cancelado }) {
        if (!configuracao()) throw erro('Conexão Mercado Pago não configurada.');
        if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw erro('Autorização inválida.', 400);
        const tentativa = await Tentativa.findOneAndDelete({ _id: hash(state), sessao: hash(sessionID), expira: { $gt: new Date() } });
        if (!tentativa) throw erro('Autorização expirada ou já utilizada. Inicie novamente no painel.', 400);
        if (cancelado) return false;
        if (typeof code !== 'string' || !code || code.length > 1000) throw erro('Código de autorização inválido.', 400);
        const token = await trocar({ grant_type: 'authorization_code', code,
            redirect_uri: configuracao().callback, code_verifier: vault().decrypt(tentativa.verifier) });
        const id = String(token.user_id);
        await Conta.updateOne({ _id: id }, { $set: dadosToken(token), $setOnInsert: { conectado: new Date() } }, { upsert: true });
        await Estado.updateOne({ _id: 'instalacao' }, { $set: { conta: id } }, { upsert: true });
        return true;
    }
    async function credencial(id) {
        if (id === 'legacy') {
            if (!env.MERCADOPAGO_ACCESS_TOKEN) throw erro('Credencial do Pix antigo indisponível.');
            return { contaId: id, accessToken: env.MERCADOPAGO_ACCESS_TOKEN };
        }
        if (!id) throw erro('Conecte uma conta Mercado Pago no painel administrativo.', 409);
        for (let tentativa = 0; tentativa < 20; tentativa++) {
            const conta = await Conta.findById(id).lean();
            if (!conta?.access) throw erro('A conta deste pagamento precisa ser reconectada.', 409);
            if (new Date(conta.expira).getTime() > Date.now() + 600000) {
                return { contaId: id, userId: id, live: conta.live, accessToken: vault().decrypt(conta.access) };
            }
            if (!configuracao()) throw erro('Renovação do Mercado Pago não configurada.');
            const lease = crypto.randomUUID();
            const locked = await Conta.findOneAndUpdate({ _id: id, access: conta.access,
                $or: [{ leaseAte: { $exists: false } }, { leaseAte: null }, { leaseAte: { $lt: new Date() } }] },
            { $set: { lease, leaseAte: new Date(Date.now() + 60000) } }, { new: true });
            if (!locked) { await new Promise(resolve => setTimeout(resolve, 100)); continue; }
            try {
                const token = await trocar({ grant_type: 'refresh_token', refresh_token: vault().decrypt(locked.refresh) });
                if (String(token.user_id) !== id) throw erro('Conta divergente na renovação.', 502);
                const updated = await Conta.updateOne({ _id: id, lease, access: locked.access }, { $set: dadosToken(token) });
                if (updated.matchedCount !== 1) throw erro('A conexão mudou. Tente novamente.');
                return { contaId: id, userId: id, live: token.live_mode === true, accessToken: token.access_token };
            } finally {
                await Conta.updateOne({ _id: id, lease }, { $unset: { lease: '', leaseAte: '' } });
            }
        }
        throw erro('A conexão está sendo renovada. Tente novamente.');
    }
    return {
        configuracao, status, iniciar, concluir,
        paraNovaCobranca: async () => credencial(await ativa()),
        // Nunca usa a conta ativa para consultar um Pix de outra conta.
        paraPagamento: registro => credencial(registro.mp_conta_id || 'legacy'),
        async desconectar() {
            await Estado.updateOne({ _id: 'instalacao' }, { $set: { conta: '' } }, { upsert: true });
            // Mantém autorização histórica para confirmar os Pix já emitidos.
        }
    };
}

function conferirRecebedor(pagamento, contexto) {
    if (contexto.userId && String(pagamento.collector_id) !== contexto.userId) throw erro('Recebedor do Pix divergente.', 400);
}

function registrarRotasMercadoPago({ app, checkAdmin, gestor }) {
    const salvarSessao = req => new Promise((resolve, reject) => req.session.save(e => e ? reject(e) : resolve()));
    app.get('/admin/api/mercadopago', checkAdmin, async (req, res) => {
        try {
            req.session.mpCsrf ||= crypto.randomBytes(32).toString('hex');
            await salvarSessao(req);
            res.json({ success: true, ...(await gestor.status()), csrf: req.session.mpCsrf });
        } catch { res.status(503).json({ success: false, message: 'Não foi possível consultar a conexão.' }); }
    });
    function proteger(req, res, next) {
        const recebido = req.headers['x-csrf-token'];
        if (typeof recebido !== 'string' || recebido !== req.session.mpCsrf ||
            (req.headers.origin && req.headers.origin !== gestor.configuracao()?.origin)) {
            return res.status(403).json({ success: false, message: 'Atualize o painel e tente novamente.' });
        }
        next();
    }
    app.post('/admin/api/mercadopago/conectar', checkAdmin, proteger, async (req, res) => {
        try { res.json({ success: true, url: await gestor.iniciar(req.sessionID) }); }
        catch (e) { res.status(e.status || 503).json({ success: false, message: 'Não foi possível iniciar a conexão. Confira a configuração da instalação.' }); }
    });
    app.post('/admin/api/mercadopago/desconectar', checkAdmin, proteger, async (req, res) => {
        try { await gestor.desconectar(); res.json({ success: true }); }
        catch { res.status(503).json({ success: false, message: 'Não foi possível desconectar.' }); }
    });
    app.get('/api/oauth/mercadopago/callback', checkAdmin, async (req, res) => {
        res.set('Referrer-Policy', 'no-referrer');
        try {
            const conectado = await gestor.concluir({ state: req.query.state, code: req.query.code,
                sessionID: req.sessionID, cancelado: Boolean(req.query.error) });
            res.redirect('/admin/painel.html?mercadopago=' + (conectado ? 'conectado' : 'cancelado') + '#mercadopago');
        } catch {
            res.redirect('/admin/painel.html?mercadopago=erro#mercadopago');
        }
    });
}

module.exports = { cofre, criarModelos, criarGestorMercadoPago, conferirRecebedor, registrarRotasMercadoPago };

