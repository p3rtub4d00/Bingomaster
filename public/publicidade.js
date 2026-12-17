document.addEventListener('DOMContentLoaded',()=>{
  const plansGrid=document.getElementById('plans-admin-grid');
  const planForm=document.getElementById('plan-form');
  const adsList=document.getElementById('ads-list');
  let plans=[],ads=[],filter='all',page=1,pages=1,selected;
  const selector=document.getElementById('bingo-select');
  const notice=document.getElementById('ads-notice');

  const money=v=>Number(v||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  const date=v=>v?new Date(v).toLocaleDateString('pt-BR'):'--';
  const statusLabel={pending_payment:'Aguardando PIX',awaiting_upload:'Aguardando arte',pending_approval:'Aguardando aprovação',active:'Ativo',paused:'Pausado',expired:'Expirado',rejected:'Rejeitado'};

  async function api(url,options={}){
    if(!selected)throw new Error('Selecione uma instalação.');
    const selection=selected._id;
    url=url.replace('/admin/ads/','/api/master/bingos/'+selection+'/ads/');
    const r=await fetch(url,{headers:{'Accept':'application/json',...(options.headers||{})},...options});
    const d=await r.json().catch(()=>({}));
    if(r.status===401){location.href='/';throw new Error('Sessão expirada')}
    if(!r.ok||d.success===false)throw new Error(d.message||d.error||'Erro na operação');
    if(selected._id!==selection)throw new Error('Instalação alterada. Atualize a lista.');
    return d;
  }

  async function loadPlans(){
    const d=await api('/admin/ads/plans');
    plans=d.plans||[];
    plansGrid.innerHTML=plans.map(p=>`
      <article class="admin-plan-card ${p.ativo?'':'disabled'}">
        <div><span>${p.dias} dias</span><h3>${escapeHtml(p.nome)}</h3></div>
        <strong>${money(p.preco)}</strong>
        <small>${p.segundos_exibicao}s • até ${p.max_imagens} imagem(ns)</small>
        <button type="button" data-edit-plan="${p._id}">Editar</button>
      </article>`).join('')||'<p>Nenhum plano.</p>';
    plansGrid.querySelectorAll('[data-edit-plan]').forEach(b=>b.onclick=()=>openPlan(b.dataset.editPlan));
  }

  function openPlan(id=''){
    const p=plans.find(x=>String(x._id)===String(id));
    document.getElementById('plan-id').value=p?._id||'';
    document.getElementById('plan-name').value=p?.nome||'';
    document.getElementById('plan-days').value=p?.dias||30;
    document.getElementById('plan-price').value=p?.preco||0;
    document.getElementById('plan-seconds').value=p?.segundos_exibicao||10;
    document.getElementById('plan-images').value=p?.max_imagens||1;
    document.getElementById('plan-active').checked=p?p.ativo!==false:true;
    planForm.classList.remove('hidden');
    planForm.scrollIntoView({behavior:'smooth',block:'center'});
  }
  document.getElementById('btn-new-plan').onclick=()=>openPlan();
  document.getElementById('btn-cancel-plan').onclick=()=>planForm.classList.add('hidden');
  planForm.onsubmit=async e=>{
    e.preventDefault();
    const payload={
      id:document.getElementById('plan-id').value||undefined,
      nome:document.getElementById('plan-name').value,
      dias:Number(document.getElementById('plan-days').value),
      preco:Number(document.getElementById('plan-price').value),
      segundosExibicao:Number(document.getElementById('plan-seconds').value),
      maxImagens:Number(document.getElementById('plan-images').value),
      ativo:document.getElementById('plan-active').checked
    };
    try{await api('/admin/ads/plans',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});planForm.classList.add('hidden');await loadPlans()}catch(err){alert(err.message)}
  };

  function renderAds(){
    const shown=ads.filter(a=>filter==='all'||a.status===filter);
    adsList.innerHTML=shown.map(a=>{
      const data=a.imagens?.[0]?.data||'';const img=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)?data:'';
      return `<article class="ad-admin-card">
        <div class="ad-thumb">${img?`<img src="${img}" alt="">`:'<i class="fa-regular fa-image"></i>'}</div>
        <div class="ad-info">
          <div class="ad-title-row"><div><span class="status-badge st-${escapeHtml(a.status)}">${escapeHtml(statusLabel[a.status]||a.status)}</span><h3>${escapeHtml(a.empresa)}</h3></div><strong>${escapeHtml(a.plano_nome||a.duracao_dias+' dias')}</strong></div>
          <div class="ad-meta"><span><b>Contato:</b> ${escapeHtml(a.responsavel||'--')}</span><span><b>WhatsApp:</b> ${escapeHtml(a.whatsapp||'--')}</span><span><b>Valor:</b> ${money(a.valor_pago)}</span><span><b>Impressões:</b> ${Number(a.impressoes||0)}</span><span><b>Início:</b> ${date(a.data_inicio)}</span><span><b>Fim:</b> ${date(a.data_fim)}</span></div>
          <div class="ad-actions"><button data-preview="${a._id}">Ver imagens</button>
            ${a.status==='pending_approval'?button('approve',a._id,'Aprovar','ok')+button('reject',a._id,'Rejeitar','danger'):''}
            ${a.status==='active'?button('pause',a._id,'Pausar',''):''}
            ${a.status==='paused'?button('resume',a._id,'Reativar','ok'):''}
            ${['active','paused','expired'].includes(a.status)?`<button data-extend="${a._id}">+ dias</button>`:''}
            <button data-delete="${a._id}" class="danger">Excluir</button>
          </div>
        </div>
      </article>`
    }).join('')||'<p class="empty-ads">Nenhum anúncio neste filtro.</p>';

    adsList.querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>previewAd(b.dataset.preview));
    adsList.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>changeStatus(b.dataset.id,b.dataset.action));
    adsList.querySelectorAll('[data-extend]').forEach(b=>b.onclick=()=>extendAd(b.dataset.extend));
    adsList.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>deleteAd(b.dataset.delete));
  }
  function button(action,id,label,cls){return `<button data-action="${action}" data-id="${id}" class="${cls}">${label}</button>`}
  function escapeHtml(v){return String(v||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]))}

  async function loadAds(){
    const d=await api('/admin/ads/list?page='+page);
    ads=d.ads||[];page=d.page||1;pages=d.pages||1;document.getElementById('ads-page').textContent='Página '+page+' de '+pages+' · '+(d.total||0)+' anúncios';document.getElementById('ads-prev').disabled=page<=1;document.getElementById('ads-next').disabled=page>=pages;
    document.getElementById('kpi-active').textContent=ads.filter(a=>a.status==='active').length;
    document.getElementById('kpi-pending').textContent=ads.filter(a=>a.status==='pending_approval').length;
    document.getElementById('kpi-expired').textContent=ads.filter(a=>a.status==='expired').length;
    document.getElementById('kpi-impressions').textContent=ads.reduce((n,a)=>n+Number(a.impressoes||0),0).toLocaleString('pt-BR');
    renderAds();
  }
  async function previewAd(id){try{const data=await api('/admin/ads/'+id+'/images');const dialog=document.createElement('dialog');const title=document.createElement('h2');title.textContent='Imagens do anúncio';dialog.append(title);let count=0;for(const item of data.images||[]){if(!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(item.data||''))continue;const img=document.createElement('img');img.src=item.data;img.alt=item.nome||'Imagem do anúncio';img.style.cssText='display:block;max-width:100%;margin:15px auto;border-radius:10px';dialog.append(img);count++;}if(!count){const p=document.createElement('p');p.textContent='Sem imagens disponíveis.';dialog.append(p);}const close=document.createElement('button');close.textContent='Fechar';close.onclick=()=>dialog.close();dialog.append(close);dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();}catch(e){alert(e.message);}}
  async function changeStatus(id,action){
    let reason='';
    if(action==='reject'){reason=prompt('Motivo da rejeição:','Material precisa ser ajustado.')||'Material não aprovado.'}
    try{await api(`/admin/ads/${id}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,reason})});await loadAds()}catch(e){alert(e.message)}
  }
  async function extendAd(id){
    const days=Number(prompt('Quantos dias deseja adicionar?','30'));if(!days)return;
    try{await api(`/admin/ads/${id}/extend`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({days})});await loadAds()}catch(e){alert(e.message)}
  }
  async function deleteAd(id){
    if(!confirm('Excluir este anúncio definitivamente?'))return;
    try{await api(`/admin/ads/${id}`,{method:'DELETE'});await loadAds()}catch(e){alert(e.message)}
  }

  document.querySelectorAll('.ads-filter').forEach(b=>b.onclick=()=>{document.querySelectorAll('.ads-filter').forEach(x=>x.classList.remove('active'));b.classList.add('active');filter=b.dataset.filter;renderAds()});
  document.getElementById('btn-refresh-ads').onclick=loadAds;

  function fileData(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve({nome:file.name,data:r.result});r.onerror=reject;r.readAsDataURL(file)})}
  document.getElementById('manual-form').onsubmit=async e=>{
    e.preventDefault();
    const files=[...document.getElementById('manual-images').files].slice(0,3);
    if(!files.length)return alert('Selecione uma imagem.');
    if(files.some(f=>f.size>2.5*1024*1024))return alert('Cada imagem deve ter no máximo 2,5 MB.');
    try{
      const images=await Promise.all(files.map(fileData));
      await api('/admin/ads/manual',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        empresa:document.getElementById('manual-company').value,
        responsavel:document.getElementById('manual-contact').value,
        whatsapp:document.getElementById('manual-whatsapp').value,
        dias:Number(document.getElementById('manual-days').value),
        segundosExibicao:Number(document.getElementById('manual-seconds').value),
        images
      })});
      e.target.reset();document.getElementById('manual-days').value=30;document.getElementById('manual-seconds').value=10;await loadAds();alert('Anúncio cadastrado e ativado.');
    }catch(err){alert(err.message)}
  };

  document.getElementById('ads-prev').onclick=()=>{if(page>1){page--;loadAds().catch(e=>notice.textContent=e.message);}};
  document.getElementById('ads-next').onclick=()=>{if(page<pages){page++;loadAds().catch(e=>notice.textContent=e.message);}};
  document.getElementById('ads-logout').onclick=async()=>{await fetch('/api/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});location.href='/';};
  async function choose(bingo){selected=bingo;page=1;plans=[];ads=[];planForm.classList.add('hidden');document.getElementById('manual-form').reset();notice.textContent='Carregando publicidade…';const link=document.getElementById('public-link');try{const url=new URL('/anuncie',bingo.url);if(url.protocol!=='https:')throw Error();link.href=url.href;await Promise.all([loadPlans(),loadAds()]);notice.textContent='Gestão exclusiva do Master. O anunciante envia material e paga na página pública da instalação.';}catch(e){notice.textContent=e.message;}}
  async function boot(){try{const r=await fetch('/api/master/bingos',{headers:{Accept:'application/json'}});if(r.status===401){location.href='/';return;}if(!r.ok)throw Error('Não foi possível carregar os bingos.');const rows=await r.json();selector.innerHTML=rows.map(b=>'<option value="'+escapeHtml(b._id)+'">'+escapeHtml(b.name)+'</option>').join('');if(!rows.length){notice.textContent='Cadastre um bingo para gerenciar sua publicidade.';return;}const initial=rows.find(b=>b._id===new URLSearchParams(location.search).get('bingo'))||rows[0];selector.value=initial._id;selector.onchange=()=>choose(rows.find(b=>b._id===selector.value));await choose(initial);}catch(e){notice.textContent=e.message;}}
  boot();
});