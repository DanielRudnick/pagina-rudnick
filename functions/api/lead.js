const SHEET_ENDPOINT = 'https://script.google.com/macros/s/AKfycbwd5YucVKD9FzQ9Vo8sMbigMcBxvbnaaQBTDwuG3k2f9u-fcJUhvgfNEUaJPT0XKPZM/exec';
const CRM_ENDPOINT = 'https://aqdivjrhtimtvjcjttvj.supabase.co/functions/v1/crm-lead-webhook';
const REVENUE = new Set(['R$ 20 mil a R$ 50 mil', 'R$ 50 mil a R$ 100 mil', 'Acima de R$ 100 mil']);
const UTM_KEYS = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
const MAX_BODY = 8192;
const sources = new Set(['https://rudnickdigital.com.br','https://www.rudnickdigital.com.br','https://pagina-rudnick.pages.dev']);
const json = (status, data) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0,max) : '';

async function boundedJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('empty');
  const decoder = new TextDecoder();
  let size = 0, raw = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) { await reader.cancel(); throw new Error('too_large'); }
      raw += decoder.decode(value, {stream:true});
    }
    return JSON.parse(raw + decoder.decode());
  } finally { reader.releaseLock(); }
}
function safeSheet(v) { return /^[=+@\-]/.test(v) ? "'" + v : v; }

export async function onRequestPost({request,env}) {
  const here = new URL(request.url).origin;
  const allowedPreview = /^https:\/\/[a-z0-9-]+\.pagina-rudnick\.pages\.dev$/.test(here);
  if ((!sources.has(here) && !allowedPreview) || request.headers.get('Origin') !== here) return json(403,{ok:false,error:'Origem inválida.'});
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return json(415,{ok:false,error:'Formato inválido.'});
  let input;
  try { input = await boundedJson(request); }
  catch(e) { return json(e.message==='too_large'?413:400,{ok:false,error:'Formulário inválido.'}); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return json(400,{ok:false,error:'Formulário inválido.'});
  const name=clean(input.name,150), email=clean(input.email,254), rawPhone=clean(input.phone,40), revenue=clean(input.revenue,80), improvement=clean(input.improvement,500);
  let phone=rawPhone.replace(/\D/g,'').replace(/^0+/,'');
  if (phone.length === 10 || phone.length === 11) phone='55'+phone;
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !/^55[1-9]\d{9,10}$/.test(phone) || !REVENUE.has(revenue)) {
    return json(422,{ok:false,error:'Confira nome, e-mail, WhatsApp com DDD e faixa de faturamento.'});
  }
  const ref = crypto.randomUUID();
  const attribution = Object.fromEntries(UTM_KEYS.map(k=>[k,clean(input[k],180)]).filter(([,v])=>v));
  // Preserve the current collection even if CRM is disabled or temporarily down.
  try {
    const result=await fetch(SHEET_ENDPOINT,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({name:safeSheet(name),phone:rawPhone.startsWith('+')?phone:safeSheet(rawPhone),email:safeSheet(email),revenue,improvement:safeSheet(improvement)}),signal:AbortSignal.timeout(11000)});
    if(!result.ok || (await result.json()).ok!==true) throw Error('sheet');
  } catch {
    console.warn(JSON.stringify({type:'rd_form',ref,sheet:'not_confirmed'}));
    return json(503,{ok:false,error:'Não conseguimos confirmar o envio. Tente novamente ou chame a equipe pelo WhatsApp.'});
  }
  const token = env.RD_CRM_SITE_WEBHOOK_TOKEN;
  if(!/^[0-9a-f]{32,64}$/.test(token || '')) {
    console.warn(JSON.stringify({type:'rd_form',ref,crm:'not_configured'}));
    return json(200,{ok:true});
  }
  try {
    const response=await fetch(CRM_ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json','x-webhook-token':token},body:JSON.stringify({name,phone,email,faixa_de_faturamento:revenue,o_que_quer_melhorar:improvement,origem:'Site Rudnick Digital',site_lead_ref:ref,...attribution}),redirect:'error',signal:AbortSignal.timeout(13000)});
    const data=await response.json();
    if (!response.ok || data.ok!==true || !['created','updated'].includes(data.lead)) throw Error('crm');
    console.info(JSON.stringify({type:'rd_form',ref,crm:'received',lead:data.lead}));
  } catch {
    console.warn(JSON.stringify({type:'rd_form',ref,crm:'not_confirmed',sheet:'saved'}));
  }
  return json(200,{ok:true});
}
