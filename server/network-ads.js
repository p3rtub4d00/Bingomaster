import mongoose from 'mongoose';
import {licenseState} from './domain.js';
import crypto from 'node:crypto';
export function validImageBytes(mime,b){return b.length>12&&((mime==='image/png'&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))||(mime==='image/jpeg'&&b[0]===255&&b[1]===216&&b[2]===255)||(mime==='image/webp'&&b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'));}
export function adTargetsBingo(ad,id){return ad.targetAll!==false||(ad.targetIds||[]).includes(String(id));}
export function approvedAdPayment(p,a){return p.status==='approved'&&p.live_mode===true&&p.currency_id==='BRL'&&p.payment_method_id==='pix'&&String(p.id)===String(a.payment_id)&&p.external_reference==='ad:'+a._id&&Math.round(Number(p.transaction_amount)*100)===Math.round(a.valor_pago*100);}
const AdPlanSchema = new mongoose.Schema({
    targetAll: { type: Boolean, default: true }, targetIds: [String],
    nome: { type: String, required: true },
    dias: { type: Number, required: true, min: 1 },
    preco: { type: Number, required: true, min: 0 },
    segundos_exibicao: { type: Number, default: 10, min: 3, max: 60 },
    max_imagens: { type: Number, default: 1, min: 1, max: 3 },
    ativo: { type: Boolean, default: true },
    ordem: { type: Number, default: 0 },
    timestamp: { type: Date, default: Date.now }
});
const AdPlan = mongoose.models.MasterAdPlan || mongoose.model('MasterAdPlan', AdPlanSchema);

const AdvertisementSchema = new mongoose.Schema({
    materialRevision:String,
    targetAll: { type: Boolean, default: true }, targetIds: [String],
    upload_acesso_hash: { type: String, select: false },
    empresa: { type: String, required: true },
    responsavel: String,
    whatsapp: String,
    email: String,
    plano_id: { type: mongoose.Schema.Types.ObjectId, ref: 'AdPlan' },
    plano_nome: String,
    duracao_dias: { type: Number, required: true, min: 1 },
    valor_pago: { type: Number, default: 0 },
    segundos_exibicao: { type: Number, default: 10 },
    max_imagens: { type: Number, default: 1 },
    imagens: [{
        nome: String,
        mime: String,
        data: String
    }],
    status: {
        type: String,
        enum: ['pending_payment','awaiting_upload','pending_approval','active','paused','expired','rejected'],
        default: 'pending_payment'
    },
    payment_id: { type: String, index: true },
    mp_conta_id: String,
    payment_status: { type: String, default: 'pending' },
    origem: { type: String, enum: ['self_service','manual'], default: 'self_service' },
    data_inicio: Date,
    data_fim: Date,
    aprovado_em: Date,
    rejeitado_motivo: String,
    impressoes: { type: Number, default: 0 },
    ultima_impressao_em: Date,
    timestamp: { type: Date, default: Date.now }
});
AdvertisementSchema.virtual('id').get(function(){ return this._id.toHexString(); });
AdvertisementSchema.set('toJSON', { virtuals: true });
const Advertisement = mongoose.models.MasterAdvertisement || mongoose.model('MasterAdvertisement', AdvertisementSchema);



export function registerNetworkAds({app,auth,Bingo,gestor,origin,fetchImpl=fetch}){
 const hashAcesso=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?crypto.createHash('sha256').update(value).digest('hex'):null;
 async function scope(body){const targetAll=body.targetAll!==false;const targetIds=[...new Set(Array.isArray(body.targetIds)?body.targetIds:[])];if(!targetAll){if(!targetIds.length||targetIds.length>500||targetIds.some(id=>!mongoose.isValidObjectId(id))||await Bingo.countDocuments({_id:{$in:targetIds},deletedAt:null})!==targetIds.length)throw new Error('Selecione bingos válidos para a distribuição.');}return{targetAll,targetIds:targetAll?[]:targetIds};}
 function conferirRecebedor(p,c){if(c.userId&&String(p.collector_id)!==String(c.userId))throw new Error('Recebedor divergente.');}
 async function clienteMP(ad){const context=ad?await gestor.paraPagamento(ad):await gestor.paraNovaCobranca();
  async function call(path,body){const r=await fetchImpl('https://api.mercadopago.com/v1/payments'+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+context.accessToken,'Content-Type':'application/json',...(body?{'X-Idempotency-Key':body.external_reference}: {})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok)throw new Error('Mercado Pago indisponível.');return r.json();}
  return {contexto:context,contaId:context.contaId,payment:{create:({body})=>call('',body),get:({id})=>call('/'+encodeURIComponent(id))}};
 }
function sanitizeImagePayload(image) {
    if (!image || typeof image.data !== 'string') throw new Error('Imagem inválida.');
    const match = image.data.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Formato inválido. Use JPG, PNG ou WebP.');

    const mime = match[1];
    const base64 = match[2];
    const bytes = Buffer.byteLength(base64, 'base64');
    const buffer=Buffer.from(base64,'base64');
    if(!validImageBytes(mime,buffer))throw new Error('Conteúdo da imagem inválido.');
    if (bytes > 2.5 * 1024 * 1024) throw new Error('Cada imagem deve ter no máximo 2,5 MB.');

    return {
        nome: String(image.nome || 'anuncio').slice(0, 120),
        mime,
        data: `data:${mime};base64,${base64}`
    };
}

async function expirarAnuncios() {
    const agora = new Date();
    await Advertisement.updateMany(
        { status: 'active', data_fim: { $lte: agora } },
        { $set: { status: 'expired' } }
    );
}

async function sincronizarPagamentoAnuncio(anuncio) {
 if(!anuncio?.payment_id||anuncio.payment_status==='approved')return anuncio;
 const {payment,contexto}=await clienteMP(anuncio);const p=await payment.get({id:anuncio.payment_id});
 conferirRecebedor(p,contexto);
 if(p.status==='approved'){
  if(!approvedAdPayment(p,anuncio))throw new Error('Pagamento divergente do anúncio.');
  return await Advertisement.findOneAndUpdate({_id:anuncio._id,payment_status:{$ne:'approved'}},{$set:{payment_status:'approved',status:anuncio.imagens?.length?'pending_approval':'awaiting_upload'}},{new:true})||await Advertisement.findById(anuncio._id);
 }
 return anuncio;
}
app.get('/api/ads/plans', async (req, res) => {
    try {
        const plans = (await AdPlan.find({ ativo: true }).sort({ ordem: 1, dias: 1 }).lean()).map(p=>({...p,coverageLabel:p.targetAll!==false?'Toda a rede':(p.targetIds||[]).length+' bingos',targetIds:undefined}));
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, plans });
    } catch (e) {
        res.status(500).json({ success: false, message: 'Erro ao carregar planos.' });
    }
});

app.post('/api/ads/create-payment', async (req, res) => {
    try {
        const { planId, empresa, responsavel, whatsapp, email } = req.body || {};
        if (!mongoose.isValidObjectId(planId)) return res.status(400).json({ success:false, message:'Plano inválido.' });
        if (!empresa || !responsavel || !whatsapp || !email) {
            return res.status(400).json({ success:false, message:'Preencha empresa, responsável, WhatsApp e e-mail.' });
        }
        if (!origin) return res.status(500).json({ success:false, message:'BASE_URL não configurada.' });

        const plano = await AdPlan.findOne({ _id: planId, ativo: true });
        if(plano&&(!Number.isFinite(plano.preco)||plano.preco<=0))return res.status(400).json({success:false,message:'Plano indisponível para pagamento.'});
        if (!plano) return res.status(404).json({ success:false, message:'Plano não encontrado.' });

        const {contaId}=await clienteMP();
        const uploadToken = crypto.randomBytes(32).toString('hex');
        const anuncio = await Advertisement.create({
            targetAll:plano.targetAll!==false,targetIds:plano.targetIds||[],mp_conta_id:contaId,
            upload_acesso_hash: hashAcesso(uploadToken),
            empresa: String(empresa).trim().slice(0,120),
            responsavel: String(responsavel).trim().slice(0,120),
            whatsapp: String(whatsapp).replace(/\D/g,'').slice(0,20),
            email: String(email).trim().toLowerCase().slice(0,160),
            plano_id: plano._id,
            plano_nome: plano.nome,
            duracao_dias: plano.dias,
            valor_pago: plano.preco,
            segundos_exibicao: plano.segundos_exibicao,
            max_imagens: plano.max_imagens,
            status: 'pending_payment',
            payment_status: 'pending',
            origem: 'self_service'
        });

        const { payment } = await clienteMP(anuncio);
        const body = {
            transaction_amount: Number(plano.preco),
            description: `Publicidade Bingo Master - ${plano.nome}`,
            payment_method_id: 'pix',
            notification_url: `${origin}/api/billing/webhook`,
            external_reference: `ad:${anuncio._id}`,
            payer: {
                email: anuncio.email,
                first_name: anuncio.responsavel
            }
        };
        const response = await payment.create({ body });

        anuncio.payment_id = String(response.id);
        anuncio.mp_conta_id = contaId;
        await anuncio.save();

        res.json({
            success: true,
            adId: String(anuncio._id),
            uploadToken,
            paymentId: String(response.id),
            qrCodeBase64: response.point_of_interaction?.transaction_data?.qr_code_base64 || '',
            qrCodeCopiaCola: response.point_of_interaction?.transaction_data?.qr_code || '',
            plan: { nome: plano.nome, dias: plano.dias, preco: plano.preco, maxImagens: plano.max_imagens }
        });
    } catch (e) {
        console.error('Erro ao criar pagamento de anúncio:', e);
        res.status(500).json({ success:false, message:'Não foi possível gerar o PIX do anúncio.' });
    }
});

app.get('/api/ads/:id/status', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false});
        let anuncio = await Advertisement.findById(req.params.id);
        if (!anuncio) return res.status(404).json({success:false, message:'Anúncio não encontrado.'});

        anuncio = await sincronizarPagamentoAnuncio(anuncio);
        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            status: anuncio.status,
            paymentStatus: anuncio.payment_status,
            maxImages: anuncio.max_imagens,
            empresa: anuncio.empresa,
            dataInicio: anuncio.data_inicio,
            dataFim: anuncio.data_fim,
            rejeitadoMotivo: anuncio.rejeitado_motivo || ''
        });
    } catch (e) {
        res.status(500).json({success:false});
    }
});

app.post('/api/ads/:id/upload', async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false, message:'Anúncio inválido.'});
        let anuncio = await Advertisement.findById(req.params.id).select('+upload_acesso_hash');
        if (!anuncio) return res.status(404).json({success:false, message:'Anúncio não encontrado.'});

        const recebido = hashAcesso(req.headers['x-bingo-anuncio']);
        if (!recebido || !/^[a-f0-9]{64}$/.test(anuncio.upload_acesso_hash || '') ||
            !crypto.timingSafeEqual(Buffer.from(recebido, 'hex'), Buffer.from(anuncio.upload_acesso_hash, 'hex'))) {
            return res.status(403).json({ success:false, message:'Envio não autorizado neste aparelho. Entre em contato com a administração para recuperar o acesso ao anúncio.' });
        }
        anuncio = await sincronizarPagamentoAnuncio(anuncio);
        if (anuncio.payment_status !== 'approved') {
            return res.status(409).json({success:false, message:'O pagamento ainda não foi aprovado.'});
        }

        if(!['awaiting_upload','pending_approval','rejected'].includes(anuncio.status))return res.status(409).json({success:false,message:'Este anúncio não permite novo envio de material.'});
        const imagensRecebidas = Array.isArray(req.body?.images) ? req.body.images : [];
        if (imagensRecebidas.length < 1) return res.status(400).json({success:false, message:'Envie pelo menos uma imagem.'});
        if (imagensRecebidas.length > anuncio.max_imagens) {
            return res.status(400).json({success:false, message:`Seu plano permite até ${anuncio.max_imagens} imagem(ns).`});
        }

        const imagens = imagensRecebidas.map(sanitizeImagePayload);
        anuncio.materialRevision=crypto.createHash('sha256').update(imagens.map(i=>i.data).join('')).digest('hex').slice(0,20);
        anuncio.imagens = imagens;
        anuncio.status = 'pending_approval';
        await anuncio.save();

        res.json({success:true, status:anuncio.status, message:'Material enviado. Agora ele aguarda aprovação do administrador.'});
    } catch (e) {
        res.status(400).json({success:false, message:e.message || 'Erro ao enviar material.'});
    }
});

// --- ADMIN PUBLICIDADE ---
app.get('/api/master/ads/plans', auth, async (req, res) => {
    const plans = await AdPlan.find({}).sort({ ordem:1, dias:1 }).lean();
    res.json({success:true, plans});
});

app.post('/api/master/ads/plans', auth, async (req, res) => {
    try {
        const { id, nome, dias, preco, segundosExibicao, maxImagens, ativo, ordem } = req.body || {};
        const coverage=await scope(req.body);
        if(!Number.isFinite(Number(preco))||Number(preco)<=0||Number(preco)>1000000||!Number.isInteger(Number(dias))||Number(dias)<1||Number(dias)>3650) return res.status(400).json({success:false,message:'Informe preço positivo e duração entre 1 e 3650 dias.'});
        const payload = { ...coverage,
            nome: String(nome || '').trim(),
            dias: Math.max(1, Number(dias) || 1),
            preco: Math.max(0, Number(preco) || 0),
            segundos_exibicao: Math.min(60, Math.max(3, Number(segundosExibicao) || 10)),
            max_imagens: Math.min(3, Math.max(1, Number(maxImagens) || 1)),
            ativo: ativo !== false,
            ordem: Number(ordem) || 0
        };
        if (!payload.nome) return res.status(400).json({success:false,message:'Nome obrigatório.'});

        let plan;
        if (id && mongoose.isValidObjectId(id)) {
            plan = await AdPlan.findByIdAndUpdate(id, payload, {new:true});
        } else {
            plan = await AdPlan.create(payload);
        }
        res.json({success:true, plan});
    } catch (e) {
        res.status(500).json({success:false,message:e.message});
    }
});

app.get('/api/master/ads/list', auth, async (req, res) => {
    try {
        await expirarAnuncios();
        const page=Math.max(1,Math.min(parseInt(req.query.page,10)||1,10000)),limit=12;
        const [ads,total]=await Promise.all([Advertisement.find({}).select({'imagens.data':0}).sort({ timestamp:-1 }).skip((page-1)*limit).limit(limit).lean(),Advertisement.countDocuments({})]);
        res.json({success:true, ads, page, pages:Math.max(1,Math.ceil(total/limit)), total});
    } catch (e) {
        res.status(500).json({success:false, ads:[]});
    }
});

app.get('/api/master/ads/:id/images', auth, async (req,res)=>{
    if(!mongoose.isValidObjectId(req.params.id))return res.status(400).json({success:false});
    const ad=await Advertisement.findById(req.params.id).select('imagens').lean();
    if(!ad)return res.status(404).json({success:false,message:'Anúncio não encontrado.'});
    res.json({success:true,images:ad.imagens||[]});
});

app.post('/api/master/ads/:id/status', auth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false});
        const anuncio = await Advertisement.findById(req.params.id);
        if (!anuncio) return res.status(404).json({success:false,message:'Anúncio não encontrado.'});

        const action = String(req.body?.action || '');
        if (action === 'approve') {
            if(anuncio.origem!=='manual'&&anuncio.payment_status!=='approved')return res.status(409).json({success:false,message:'Pagamento ainda não confirmado.'});
            if (!anuncio.imagens?.length) return res.status(400).json({success:false,message:'O anúncio não possui imagem.'});
            const inicio = new Date();
            const fim = new Date(inicio.getTime() + anuncio.duracao_dias * 86400000);
            anuncio.status = 'active';
            anuncio.data_inicio = inicio;
            anuncio.data_fim = fim;
            anuncio.aprovado_em = inicio;
            anuncio.rejeitado_motivo = '';
        } else if (action === 'pause') {
            anuncio.status = 'paused';
        } else if (action === 'resume') {
            if (anuncio.data_fim && anuncio.data_fim <= new Date()) return res.status(409).json({success:false,message:'Anúncio expirado. Prorrogue antes de reativar.'});
            anuncio.status = 'active';
        } else if (action === 'reject') {
            anuncio.status = 'rejected';
            anuncio.rejeitado_motivo = String(req.body?.reason || 'Material não aprovado.').slice(0,300);
        } else {
            return res.status(400).json({success:false,message:'Ação inválida.'});
        }
        await anuncio.save();
        res.json({success:true, ad:anuncio});
    } catch (e) {
        res.status(500).json({success:false,message:e.message});
    }
});

app.post('/api/master/ads/:id/extend', auth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false});
        const dias = Math.max(1, Number(req.body?.days) || 0);
        const anuncio = await Advertisement.findById(req.params.id);
        if (!anuncio) return res.status(404).json({success:false});

        const base = anuncio.data_fim && anuncio.data_fim > new Date() ? anuncio.data_fim : new Date();
        anuncio.data_fim = new Date(base.getTime() + dias * 86400000);
        if (anuncio.status === 'expired' && anuncio.imagens?.length) anuncio.status = 'active';
        await anuncio.save();
        res.json({success:true, ad:anuncio});
    } catch (e) {
        res.status(500).json({success:false,message:e.message});
    }
});

app.post('/api/master/ads/manual', auth, async (req, res) => {
    try {
        const { empresa, responsavel, whatsapp, email, dias, segundosExibicao, images } = req.body || {};
        if (!empresa) return res.status(400).json({success:false,message:'Informe a empresa.'});
        const imagensRecebidas = Array.isArray(images) ? images : [];
        if (!imagensRecebidas.length) return res.status(400).json({success:false,message:'Envie uma imagem.'});
        if (imagensRecebidas.length > 3) return res.status(400).json({success:false,message:'Máximo de 3 imagens.'});

        const imagens = imagensRecebidas.map(sanitizeImagePayload);
        const inicio = new Date();
        const duracao = Number(dias)||30;if(!Number.isInteger(duracao)||duracao<1||duracao>3650)return res.status(400).json({success:false,message:'Duração inválida.'});
        const coverage=await scope(req.body);
        const anuncio = await Advertisement.create({ ...coverage,
            empresa:String(empresa).trim().slice(0,120),
            responsavel:String(responsavel || 'Admin').trim().slice(0,120),
            whatsapp:String(whatsapp || '').replace(/\D/g,'').slice(0,20),
            email:String(email || '').trim().toLowerCase().slice(0,160),
            plano_nome:'Cadastro manual',
            duracao_dias:duracao,
            valor_pago:0,
            segundos_exibicao:Math.min(60,Math.max(3,Number(segundosExibicao)||10)),
            max_imagens:3,
            imagens,
            status:'active',
            payment_status:'manual',
            origem:'manual',
            data_inicio:inicio,
            data_fim:new Date(inicio.getTime()+duracao*86400000),
            aprovado_em:inicio
        });
        res.json({success:true, ad:anuncio});
    } catch (e) {
        res.status(400).json({success:false,message:e.message});
    }
});

app.delete('/api/master/ads/:id', auth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({success:false});
        await Advertisement.deleteOne({_id:req.params.id});
        res.json({success:true});
    } catch (e) {
        res.status(500).json({success:false});
    }
});


 app.get('/api/master/ads/:id/share',auth,async(req,res)=>{
  if(!mongoose.isValidObjectId(req.params.id))return res.status(400).json({success:false,message:'Anúncio inválido.'});
  const ad=await Advertisement.findById(req.params.id).lean();if(!ad||ad.status!=='active'||new Date(ad.data_fim)<=new Date())return res.status(409).json({success:false,message:'A campanha precisa estar ativa para compartilhar.'});
  const phone=String(ad.whatsapp||'').replace(/\D/g,'');const normalized=/^\d{10,11}$/.test(phone)?'55'+phone:/^55\d{10,11}$/.test(phone)?phone:null;
  if(!normalized)return res.status(400).json({success:false,message:'WhatsApp não cadastrado ou inválido. Confira o contato do anunciante.'});
  const rows=await Bingo.find({deletedAt:null}).select('dueDate suspended temporaryUnlockUntil').lean();
  const count=rows.filter(b=>licenseState(b)==='active'&&adTargetsBingo(ad,b._id)).length;
  const end=new Date(ad.data_fim).toLocaleDateString('pt-BR',{timeZone:'America/Porto_Velho'});
  const message=`Olá! A campanha da ${ad.empresa} foi aprovada e está online na rede BingoOn.\n\nPeríodo contratado: ${ad.duracao_dias} dias.\nNo ar até: ${end}.\nDistribuição: disponível para exibição em ${count} bingo(s) habilitado(s).\n\nObrigado por anunciar com a gente!`;
  res.json({success:true,url:'https://wa.me/'+normalized+'?text='+encodeURIComponent(message),message,bingoCount:count});
 });
 app.post('/api/master/ads/:id/targets',auth,async(req,res)=>{const coverage=await scope(req.body);const ad=await Advertisement.findByIdAndUpdate(req.params.id,coverage,{new:true});if(!ad)return res.status(404).json({success:false});res.json({success:true});});
 app.get('/api/ads/media/:id/:index',async(req,res)=>{if(!mongoose.isValidObjectId(req.params.id)||!/^\d$/.test(req.params.index))return res.sendStatus(404);const ad=await Advertisement.findOne({_id:req.params.id,status:'active',data_inicio:{$lte:new Date()},data_fim:{$gt:new Date()}}).select('imagens').lean();const image=ad?.imagens?.[Number(req.params.index)];if(!image)return res.sendStatus(404);res.set('Cache-Control','no-store').type(image.mime).send(Buffer.from(image.data.split(',')[1],'base64'));});
 async function feed(bingoId){await expirarAnuncios();const ads=await Advertisement.find({status:'active',data_inicio:{$lte:new Date()},data_fim:{$gt:new Date()},'imagens.0':{$exists:true},$or:[{targetAll:{$ne:false}},{targetIds:bingoId}]}).select('empresa targetAll targetIds segundos_exibicao imagens.nome imagens.mime').sort({aprovado_em:-1}).limit(30).lean();return {success:true,portal:origin+'/anuncie',ads:ads.filter(a=>adTargetsBingo(a,bingoId)).map(a=>({id:'master:'+a._id,empresa:a.empresa,segundosExibicao:a.segundos_exibicao||10,images:(a.imagens||[]).map((i,n)=>({data:origin+'/api/ads/media/'+a._id+'/'+n,mime:i.mime,nome:i.nome}))}))};}
 async function impression(bingoId,id){if(!mongoose.isValidObjectId(id))return;await Advertisement.updateOne({_id:id,status:'active',data_inicio:{$lte:new Date()},data_fim:{$gt:new Date()},$or:[{targetAll:{$ne:false}},{targetIds:bingoId}]},{$inc:{impressoes:1},$set:{ultima_impressao_em:new Date()}});}
 async function webhook(id){if(!/^\d{1,30}$/.test(String(id)))return;const ad=await Advertisement.findOne({payment_id:String(id),payment_status:{$ne:'approved'}});if(ad)await sincronizarPagamentoAnuncio(ad);}
 return {feed,impression,webhook,Advertisement};
}
