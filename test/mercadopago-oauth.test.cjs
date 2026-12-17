const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { cofre, criarGestorMercadoPago, conferirRecebedor, registrarRotasMercadoPago } = require('../server/mercadopago-oauth.cjs');

function model() {
    const docs = new Map();
    const matches = (d, q) => Object.entries(q).every(([key, v]) => {
        if (key === '$or') return v.some(item => matches(d, item));
        if (v && typeof v === 'object' && !(v instanceof Date)) {
            if ('$exists' in v) return (d[key] !== undefined) === v.$exists;
            if ('$lt' in v) return d[key] < v.$lt;
            if ('$gt' in v) return d[key] > v.$gt;
        }
        return d[key] === v;
    });
    function update(d, u, inserted = false) {
        if (inserted) Object.assign(d, u.$setOnInsert);
        Object.assign(d, u.$set);
        for (const key of Object.keys(u.$unset || {})) delete d[key];
        docs.set(d._id, d); return structuredClone(d);
    }
    return {
        docs,
        findById: id => ({ lean: async () => structuredClone(docs.get(id) || null) }),
        create: async d => { if (docs.has(d._id)) throw new Error('duplicate'); docs.set(d._id, structuredClone(d)); },
        findOneAndDelete: async q => {
            const d = [...docs.values()].find(x => matches(x, q));
            if (!d) return null; docs.delete(d._id); return structuredClone(d);
        },
        findOneAndUpdate: async (q, u) => {
            const d = [...docs.values()].find(x => matches(x, q));
            return d ? update(d, u) : null;
        },
        updateOne: async (q, u, options) => {
            const d = [...docs.values()].find(x => matches(x, q));
            if (d) { update(d, u); return { matchedCount: 1 }; }
            if (options?.upsert) update({ _id: q._id }, u, true);
            return { matchedCount: 0 };
        }
    };
}
function fixture(patch = {}) {
    const Estado = model(), Conta = model(), Tentativa = model();
    const env = { BASE_URL: 'https://bingo.example', MERCADOPAGO_CLIENT_ID: '123',
        MERCADOPAGO_CLIENT_SECRET: 'client-secret-test', MERCADOPAGO_TOKEN_ENCRYPTION_KEY: 'k'.repeat(48),
        MERCADOPAGO_ACCESS_TOKEN: 'token-legado-test', ...patch };
    const calls = [];
    let token = { user_id: 42, access_token: 'access-test', refresh_token: 'refresh-test', expires_in: 3600, live_mode: true };
    const fetchImpl = async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return { ok: true, json: async () => structuredClone(token) };
    };
    const gestor = criarGestorMercadoPago({ Estado, Conta, Tentativa, env, fetchImpl });
    async function connect(id = 42, sessionID = 'sessao-admin') {
        token.user_id = id;
        const url = new URL(await gestor.iniciar(sessionID));
        await gestor.concluir({ state: url.searchParams.get('state'), code: 'code-test', sessionID });
        return url;
    }
    return { Estado, Conta, Tentativa, env, gestor, calls, connect, setToken: value => { token = value; } };
}

test('cofre não grava texto puro, usa IV aleatório e detecta adulteração/chave errada', () => {
    const vault = cofre('a'.repeat(32));
    const first = vault.encrypt('token-super-secreto');
    assert.notEqual(first, vault.encrypt('token-super-secreto'));
    assert.ok(!first.includes('token-super-secreto'));
    assert.equal(vault.decrypt(first), 'token-super-secreto');
    assert.throws(() => cofre('b'.repeat(32)).decrypt(first));
    const parts = first.split('.'); parts[1] = Buffer.alloc(16).toString('base64url');
    assert.throws(() => vault.decrypt(parts.join('.')));
    assert.throws(() => cofre('curta'));
});

test('autorização usa sessão, state de uso único, callback fixo e PKCE S256', async () => {
    const f = fixture();
    const url = await f.connect();
    assert.equal(url.origin, 'https://auth.mercadopago.com.br');
    assert.equal(url.searchParams.get('redirect_uri'), 'https://bingo.example/api/oauth/mercadopago/callback');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const verifier = f.calls[0].body.code_verifier;
    assert.equal(url.searchParams.get('code_challenge'), crypto.createHash('sha256').update(verifier).digest('base64url'));
    await assert.rejects(f.gestor.concluir({ state: url.searchParams.get('state'), code: 'code-test', sessionID: 'sessao-admin' }));
    const stored = f.Conta.docs.get('42');
    assert.notEqual(stored.access, 'access-test');
    assert.notEqual(stored.refresh, 'refresh-test');
    assert.equal((await f.gestor.paraNovaCobranca()).accessToken, 'access-test');
    const status = await f.gestor.status();
    assert.equal(status.contaId, '42');
    assert.ok(!JSON.stringify(status).includes('access-test'));
    assert.ok(!JSON.stringify(status).includes(stored.access));
});

test('sessão diferente não pode consumir a tentativa; expiração bloqueia a troca', async () => {
    const f = fixture();
    const url = new URL(await f.gestor.iniciar('sessao-correta'));
    const args = { state: url.searchParams.get('state'), code: 'code-test', sessionID: 'outra-sessao' };
    await assert.rejects(f.gestor.concluir(args));
    assert.equal(f.calls.length, 0);
    for (const doc of f.Tentativa.docs.values()) doc.expira = new Date(0);
    await assert.rejects(f.gestor.concluir({ ...args, sessionID: 'sessao-correta' }));
    assert.equal(f.calls.length, 0);
});

test('callback repetido em paralelo só troca um código e cancelamento preserva a conta', async () => {
    const f = fixture(); await f.connect();
    const url = new URL(await f.gestor.iniciar('sessao-admin'));
    const args = { state: url.searchParams.get('state'), code: 'code-test', sessionID: 'sessao-admin' };
    const results = await Promise.allSettled([f.gestor.concluir(args), f.gestor.concluir(args)]);
    assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(f.calls.length, 2);
    const cancel = new URL(await f.gestor.iniciar('sessao-admin'));
    assert.equal(await f.gestor.concluir({ state: cancel.searchParams.get('state'), sessionID: 'sessao-admin', cancelado: true }), false);
    assert.equal((await f.gestor.status()).contaId, '42');
});

test('trocar ou desconectar não muda o recebedor de Pix antigos, nem volta ao token legado', async () => {
    const f = fixture();
    assert.equal((await f.gestor.paraNovaCobranca()).contaId, 'legacy');
    await f.connect(42); await f.connect(99);
    assert.equal((await f.gestor.paraNovaCobranca()).contaId, '99');
    assert.equal((await f.gestor.paraPagamento({ mp_conta_id: '42' })).contaId, '42');
    assert.equal((await f.gestor.paraPagamento({})).accessToken, 'token-legado-test');
    await f.gestor.desconectar();
    await assert.rejects(f.gestor.paraNovaCobranca(), /Conecte/);
    assert.equal((await f.gestor.status()).conectado, false);
    assert.equal((await f.gestor.paraPagamento({ mp_conta_id: '99' })).contaId, '99');
    await assert.rejects(f.gestor.paraPagamento({ mp_conta_id: 'inexistente' }));
});

test('renovação concorrente usa refresh token uma vez e persiste ambos os tokens novos', async () => {
    const f = fixture(); await f.connect();
    f.Conta.docs.get('42').expira = new Date(0);
    f.setToken({ user_id: 42, access_token: 'novo-access-test', refresh_token: 'novo-refresh-test', expires_in: 3600, live_mode: true });
    const results = await Promise.all([f.gestor.paraNovaCobranca(), f.gestor.paraNovaCobranca()]);
    assert.equal(f.calls.filter(x => x.body.grant_type === 'refresh_token').length, 1);
    assert.equal(f.calls[1].body.refresh_token, 'refresh-test');
    assert.ok(results.every(x => x.accessToken === 'novo-access-test'));
    assert.equal(cofre(f.env.MERCADOPAGO_TOKEN_ENCRYPTION_KEY).decrypt(f.Conta.docs.get('42').refresh), 'novo-refresh-test');
    assert.equal(f.Conta.docs.get('42').lease, undefined);
});

test('configuração incompleta ou callback de outra origem não inicia OAuth', async () => {
    for (const patch of [{ MERCADOPAGO_CLIENT_SECRET: '' }, { MERCADOPAGO_TOKEN_ENCRYPTION_KEY: '' },
        { BASE_URL: 'http://bingo.example' }, { MERCADOPAGO_REDIRECT_URI: 'https://malicioso.example/callback' }]) {
        const f = fixture(patch);
        assert.equal((await f.gestor.status()).configurado, false);
        await assert.rejects(f.gestor.iniciar('sessao'));
        assert.equal((await f.gestor.paraNovaCobranca()).contaId, 'legacy');
    }
});

test('resposta OAuth incompleta não ativa conta nem grava tokens', async () => {
    const f = fixture(); f.setToken({ access_token: 'incompleto-test' });
    await assert.rejects(f.connect());
    assert.equal(f.Conta.docs.size, 0);
    assert.equal((await f.gestor.paraNovaCobranca()).contaId, 'legacy');
});

test('pagamento de outro recebedor é rejeitado', () => {
    assert.doesNotThrow(() => conferirRecebedor({ collector_id: 42 }, { userId: '42' }));
    assert.throws(() => conferirRecebedor({ collector_id: 99 }, { userId: '42' }));
    assert.throws(() => conferirRecebedor({}, { userId: '42' }));
});

