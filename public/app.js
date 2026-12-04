// Пусто = сайт и API на одном сервере (Render). Если сайт лежит отдельно (GitHub Pages и т.п.) —
// укажите адрес сервера на Render, например "https://gptworld.onrender.com"
const API_URL = "";
const $ = (s, root=document) => root.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const menu = $('#menu'); if(menu) menu.addEventListener('click',()=>document.querySelector('.top nav')?.classList.toggle('show'));
function status(el, text, good=false){el.textContent=text;el.className='status '+(good?'success':'error');}
async function sendTelegram(endpoint, payload, statusEl, button, form, okText){
 const label=button.innerHTML;
 button.disabled=true;button.textContent='Отправляем…';
 const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),20000);
 try {
  const r=await fetch(API_URL+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:ctrl.signal});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||!d.ok)throw new Error(d.error||'Не удалось отправить сообщение');
  status(statusEl,okText,true);
  form.reset();form.dispatchEvent(new Event('reset'));
 } catch(e){
  status(statusEl,'Ошибка отправки: '+(e.name==='AbortError'?'сервер не отвечает':e.message)+'. Попробуйте позже.');
 } finally {
  clearTimeout(timer);
  button.disabled=false;button.innerHTML=label;
 }
}
const cf=$('#complaintForm');
if(cf){
 const type=$('#complaintType'),target=$('#target'),wrap=$('#targetWrap'),details=$('textarea[name=details]'),counter=$('#detailsCounter');
 function sync(){const need=type.value!=='idea';wrap.style.display=need?'':'none';target.required=need;if(!need)target.value='';}
 function count(){if(counter)counter.textContent=details.value.length+' / 4000';}
 type.addEventListener('change',sync);details.addEventListener('input',count);
 cf.addEventListener('reset',()=>setTimeout(()=>{sync();count();},0));
 sync();count();
 cf.addEventListener('submit',e=>{
  e.preventDefault();
  if(!cf.reportValidity())return;
  const data=Object.fromEntries(new FormData(cf).entries());
  sendTelegram('/api/complaint',data,$('#complaintStatus'),$('button[type=submit]',cf),cf,'Готово! Обращение отправлено администрации GPTWORLD.');
 });
}

const af=$('#applyForm');
if(af){
 const pos=$('#position'),hint=$('#positionHint'),exp=$('#experienceLabel');
 const hints={intern:'Стажёр: помогает с модерацией чата и игроков, учится на практике. Опыт не обязателен.',techadmin:'Тех. админ: сервер, плагины, настройки и стабильность проекта. Нужны технические навыки.'};
 const expText={intern:'Был ли опыт модерации или работы в командах? *',techadmin:'Технический опыт (плагины, Linux, хостинг, конфиги) *'};
 function syncPos(){if(hint)hint.textContent=hints[pos.value]||'';if(exp)exp.firstChild.textContent=expText[pos.value]||'Опыт *';}
 pos.addEventListener('change',syncPos);syncPos();
 af.addEventListener('reset',()=>setTimeout(syncPos,0));
 af.addEventListener('submit',e=>{
  e.preventDefault();
  if(!af.reportValidity())return;
  const data=Object.fromEntries(new FormData(af).entries());
  sendTelegram('/api/application',data,$('#applyStatus'),$('button[type=submit]',af),af,'Анкета отправлена! Администрация свяжется с вами в Discord или Telegram.');
 });
}

const list=$('#rulesList');if(list&&window.GPTWORLD_RULES){const groups={1:'Общие положения',2:'Игровые правила',3:'Чат',4:'Правила для модерации',5:'Донат и переносы',6:'Репорты'};function render(query=''){const lines=window.GPTWORLD_RULES.split(/\r?\n/).filter(x=>x.trim());let html='',cur=0,shown=0;for(const line of lines){const m=line.match(/^(\d+)((?:\.\d+)+)\s+(.*)$/u);if(m){const group=+m[1];if(group!==cur){if(cur)html+='</section>';cur=group;html+=`<section class="rule-group"><h2>${group}. ${esc(groups[group]||'Правила')}</h2>`;}const full=m[1]+m[2]+' '+m[3];if(!full.toLowerCase().includes(query))continue;shown++;html+=`<article class="rule"><h3><span>${esc(m[1]+m[2])}</span> ${esc(m[3])}</h3></article>`;}else if(html){if(!line.trim())continue;const text=line.replace(/^[-—]\s*/, '');if(!text.toLowerCase().includes(query)&&query)continue;shown++;const last=html.lastIndexOf('</article>');if(last>=0){const bullet=/^[-—]\s*/.test(line);const content=bullet?`<li>${esc(text)}</li>`:`<p>${esc(text)}</p>`;html=html.slice(0,last)+content+html.slice(last);}}}if(cur)html+='</section>';list.innerHTML=html||'<div class="empty">Правила не найдены.</div>';$('#noRules')?.classList.toggle('hidden',shown>0);}
render();$('#ruleSearch')?.addEventListener('input',e=>render(e.target.value.trim().toLowerCase()));}
