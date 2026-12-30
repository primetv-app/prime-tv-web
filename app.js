"use strict";
/* PRIME TV Web - configurazione */
const PROXY_BASE = "https://primetv-app.netlify.app/api/proxy?url="; // Cloudflare: "https://prime-tv-proxy.TUOACCOUNT.workers.dev" - Vercel: "https://TUO-PROGETTO.vercel.app/api/proxy?url=" - Vuoto = diretto (Safari blocca HTTP/CORS).
const TELEGRAM_USER = "Gngeo00";
const LS = { cred:"primetv.cred", fav:"primetv.fav", save:"primetv.save", proxy:"primetv.proxy" };
/* Ponti di riserva per API/catalogo: se il server rifiuta un ponte
   (401/403/502/512) o la fetch fallisce, si passa al successivo.
   Il ponte che funziona viene ricordato e usato anche per gli stream. */
const PROXY_FALLBACKS = [PROXY_BASE,
  "https://corsproxy.io/?url=",
  "https://api.codetabs.com/v1/proxy?quest=",
  "https://api.allorigins.win/raw?url="].filter(Boolean);
const PROXY_FALLBACK_STATUS = new Set([401,403,502,512]);

const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
let items=[], byId=new Map(), cred=null, expiry=null, view="home", liveCat="Tutti";

function storedProxy(){
  try{const p=localStorage.getItem(LS.proxy);return PROXY_FALLBACKS.includes(p)?p:null}catch(e){return null}
}
let activeProxy = storedProxy() || PROXY_FALLBACKS[0] || "";
function getActiveProxy(){return activeProxy}
function setActiveProxy(base){
  if(!PROXY_FALLBACKS.includes(base)) return activeProxy;
  activeProxy=base;
  try{localStorage.setItem(LS.proxy,base)}catch(e){}
  return activeProxy;
}
function proxied(url,base){
  const b=base===undefined?activeProxy:base;
  if(!b) return url;
  if(b.endsWith("=")) return b+encodeURIComponent(url); // .../api/proxy?url=, ?quest=, ?url=
  return b.replace(/\/$/,"")+"/?url="+encodeURIComponent(url); // Cloudflare Worker
}
function proxyUrl(url){return proxied(url)} // URL stream/logo: ponte attivo ricordato
/* Ordine di prova: ponte ricordato per primo, poi gli altri nell'ordine dato. */
function proxyOrder(){
  return [activeProxy,...PROXY_FALLBACKS.filter(p=>p!==activeProxy)].filter(Boolean);
}
async function fetchWithFallback(url,options){
  const order=proxyOrder();
  if(!order.length) return fetch(url,options);
  let lastError=null,lastResponse=null;
  for(const base of order){
    let r;
    try{r=await fetch(proxied(url,base),options)}
    catch(e){lastError=e;continue} // rete giu'/bloccata: prossimo ponte
    if(PROXY_FALLBACK_STATUS.has(r.status)){
      lastResponse=r;
      try{if(r.body&&r.body.cancel)await r.body.cancel()}catch(e){}
      continue; // server rifiuta questo ponte: prossimo
    }
    setActiveProxy(base); // ponte funzionante: ricordalo (solo il ponte, mai credenziali)
    return r;
  }
  if(lastResponse) return lastResponse; // tutti rifiutati: errore dell'ultimo
  throw lastError||new Error("Connessione non riuscita");
}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}

/* ---------- Classificazione: sport SEMPRE Live ---------- */
const SPORT_RE=/\b(serie\s*[abc]\b|serie\s*a\s*femminile|calcio|football|soccer|basket|basketball|nba|tennis|motogp|formula\s*1|f1\b|sky\s*sport|dazn|eurosport|sport|golf|rugby|volley|pallavolo|ciclismo|boxe|mma|ufc|wwe|olimpiadi|champions|europa\s*league|premier\s*league|la\s*liga|bundesliga|ligue\s*1|nfl|nhl|mlb)\b/i;
function classify(name,group,url){
  const hay=(group+" "+name);
  if(SPORT_RE.test(hay)) return "live";
  const u=(url||"").toLowerCase();
  if(u.includes("/movie/")) return "movie";
  if(u.includes("/series/")) return "series";
  if(u.includes("/live/")) return "live";
  if(/\b(s\d{1,2}\s*e\d{1,3}|stagione|episodio)\b/i.test(name)||/\bserie\s*(tv)?\b/i.test(group)) return "series";
  if(/\b(film|movie|cinema|vod)\b/i.test(group)) return "movie";
  if(/\.(mp4|mkv|avi|mov)(\?|$)/i.test(u)) return "movie";
  return "live";
}
function seriesTitle(name){
  return name.replace(/\s*[-–]?\s*S\d{1,2}\s*E\d{1,3}.*$/i,"").replace(/\s*[-–]?\s*Stagione\s*\d+.*$/i,"").trim()||name;
}
function numId(url,name){
  const m=String(url).match(/\/(\d+)(?:\.\w+)?(?:\?|$)/); if(m) return +m[1];
  let h=0; for(const c of name) h=(h*31+c.charCodeAt(0))>>>0; return h;
}

/* ---------- Parsing M3U ---------- */
function parseM3U(text){
  const out=[]; let cur=null, idx=0;
  for(let line of text.split(/\r?\n/)){
    line=line.trim(); if(!line) continue;
    if(line.startsWith("#EXTINF")){
      const attr=k=>{const m=line.match(new RegExp(k+'="([^"]*)"'));return m?m[1]:""};
      const name=line.slice(line.lastIndexOf(",")+1).trim();
      cur={name,group:attr("group-title")||"Altro",logo:attr("tvg-logo"),
           added:parseAdded(attr("added")||attr("last-modified")||attr("last_modified"))};
    } else if(!line.startsWith("#") && cur){
      cur.url=line; cur.type=classify(cur.name,cur.group,cur.url);
      cur.id=cur.type+"-"+numId(cur.url,cur.name)+"-"+(idx++);
      cur.series=cur.type==="series"?seriesTitle(cur.name):null;
      out.push(cur); cur=null;
    }
  }
  return out;
}
function parseAdded(v){
  if(!v) return 0; const n=+v;
  if(n>1e9) return n<1e12?n*1000:n;
  const d=Date.parse(v); return isNaN(d)?0:d;
}
function sortId(i){return +(i.stream_id||i.series_id||0)||numId(i.url||"",i.name)}
function latest(list,type,limit=30){
  let arr=list.filter(i=>i.type===type);
  if(type==="series"){
    const g=new Map();
    for(const i of arr){const k=i.series_id?("id:"+i.id):(i.series||i.name).toLowerCase();const e=g.get(k);
      if(!e) g.set(k,{...i,name:i.series||i.name,episodes:i.series_id?0:1});
      else{e.episodes++; if(i.added>e.added||sortId(i)>sortId(e)){e.added=Math.max(e.added,i.added);e.logo=e.logo||i.logo;e.url=i.url;e.id=i.id;}}}
    arr=[...g.values()];
  }
  return arr.sort((a,b)=>(b.added-a.added)||(sortId(b)-sortId(a))).slice(0,limit);
}

/* ---------- Xtream / M3U fetch ---------- */
function xtreamBase(server){return server.replace(/\/+$/,"")}
function playlistUrl(c){return c.m3u} // solo mode M3U: Xtream usa player_api.php
function apiUrl(c,action,extra){
  return xtreamBase(c.server)+"/player_api.php?username="+encodeURIComponent(c.username)+
    "&password="+encodeURIComponent(c.password)+(action?"&action="+action:"")+(extra||"");
}
async function fetchJson(url){
  for(let att=0;;att++){
    const r=await fetchWithFallback(url);
    if(r.ok){
      const j=await r.json().catch(()=>null);
      if(j&&j.user_info&&+j.user_info.auth===0) throw new Error("Accesso rifiutato. Controlla server, username e password.");
      return j;
    }
    if(r.status===503&&att<1){await new Promise(s=>setTimeout(s,900));continue} // 502: gia' provati tutti i ponti
    throw new Error("Server ha risposto "+r.status);
  }
}
function asArray(j){
  if(Array.isArray(j)) return j;
  if(j&&typeof j==="object") return Object.values(j).filter(v=>v&&typeof v==="object");
  return [];
}
function catMap(arr){const m=new Map();for(const c of asArray(arr))m.set(String(c.category_id),c.category_name||"Altro");return m}
function buildXtreamItems(c,data){
  const base=xtreamBase(c.server),u=encodeURIComponent(c.username),pw=encodeURIComponent(c.password);
  const out=[];
  const liveCats=catMap(data.liveCats),vodCats=catMap(data.vodCats),seriesCats=catMap(data.seriesCats);
  for(const s of asArray(data.live)){
    const group=liveCats.get(String(s.category_id))||"Live";
    const url=`${base}/live/${u}/${pw}/${s.stream_id}.m3u8`;
    out.push({id:"live-"+s.stream_id,stream_id:+s.stream_id||0,name:s.name||"Canale",group,
      logo:s.stream_icon||"",added:parseAdded(s.added),url,type:"live",series:null});
  }
  for(const s of asArray(data.vod)){
    const group=vodCats.get(String(s.category_id))||"Film";
    const ext=(s.container_extension||"mp4").replace(/[^a-z0-9]/gi,"")||"mp4";
    const url=`${base}/movie/${u}/${pw}/${s.stream_id}.${ext}`;
    out.push({id:"movie-"+s.stream_id,stream_id:+s.stream_id||0,name:s.name||"Film",group,
      logo:s.stream_icon||s.cover||"",added:parseAdded(s.added||s.last_modified),url,
      type:classify(s.name||"",group,url),series:null});
  }
  for(const s of asArray(data.series)){
    const group=seriesCats.get(String(s.category_id))||"Serie TV";
    // Niente URL/episodi ora: si caricano on-demand con get_series_info.
    out.push({id:"series-"+s.series_id,series_id:s.series_id,name:s.name||"Serie TV",group,
      logo:s.cover||s.stream_icon||"",added:parseAdded(s.last_modified||s.added),url:"",
      type:classify(s.name||"",group,base+"/series/"),series:s.name||"Serie TV"});
  }
  return out;
}
function parseEpisodes(c,seriesItem,j){
  const base=xtreamBase(c.server),u=encodeURIComponent(c.username),pw=encodeURIComponent(c.password);
  const eps=[];
  const push=(season,e)=>{
    const ext=(e.container_extension||"mp4").replace(/[^a-z0-9]/gi,"")||"mp4";
    const sn=String(season).padStart(2,"0"),en=String(e.episode_num||eps.length+1).padStart(2,"0");
    eps.push({id:"ep-"+e.id,name:`${seriesItem.name} S${sn} E${en}${e.title?" - "+e.title:""}`,
      group:seriesItem.group,logo:seriesItem.logo,added:parseAdded(e.added),type:"series",series:seriesItem.name,
      url:`${base}/series/${u}/${pw}/${e.id}.${ext}`});
  };
  const src=j&&j.episodes;
  if(Array.isArray(src)) src.forEach(e=>push(e.season||1,e));
  else if(src&&typeof src==="object")
    for(const season of Object.keys(src).sort((x,y)=>x-y))
      for(const e of asArray(src[season])) push(season,e);
  return eps;
}
async function fetchText(url){
  const r=await fetchWithFallback(url,{headers:{}});
  if(!r.ok) throw new Error("Server ha risposto "+r.status);
  return r.text();
}
function loadingStep(t){const m=$("#main");if(m)m.innerHTML='<p class="muted">'+esc(t)+'</p>'}
async function loadCatalog(c){
  if(c.mode==="m3u"){
    const text=await fetchText(playlistUrl(c));
    if(!text.includes("#EXTINF")) throw new Error("Playlist non valida o accesso rifiutato. Controlla i dati.");
    items=parseM3U(text);
  }else{
    // Caricamento leggero a blocchi via API: niente get.php enorme.
    // Sequenziale per non saturare server/proxy su Safari iPhone.
    const data={};
    const steps=[["liveCats","get_live_categories","Caricamento categorie Live…"],
      ["live","get_live_streams","Caricamento canali Live…"],
      ["vodCats","get_vod_categories","Caricamento categorie Film…"],
      ["vod","get_vod_streams","Caricamento Film…"],
      ["seriesCats","get_series_categories","Caricamento categorie Serie TV…"],
      ["series","get_series","Caricamento Serie TV…"]];
    for(const [key,action,label] of steps){loadingStep(label);data[key]=await fetchJson(apiUrl(c,action));}
    items=buildXtreamItems(c,data);
    if(!items.length) throw new Error("Nessun contenuto trovato per questo account. Controlla i dati o riprova tra poco.");
  }
  if(!items.length) throw new Error("Playlist vuota: nessun contenuto trovato.");
  byId=new Map(items.map(i=>[i.id,i]));
}
async function loadExpiry(c){
  expiry=null;
  if(c.mode!=="xtream"){renderExpiry();return}
  try{
    const r=await fetchWithFallback(apiUrl(c)); if(!r.ok) throw 0;
    const j=await r.json(); const exp=j?.user_info?.exp_date;
    expiry=exp?new Date(+exp*1000):null;
  }catch(e){expiry=null}
  renderExpiry();
}

/* ---------- Preferiti ---------- */
function favs(){try{return new Set(JSON.parse(localStorage.getItem(LS.fav)||"[]"))}catch(e){return new Set()}}
function toggleFav(id){const f=favs(); f.has(id)?f.delete(id):f.add(id);
  localStorage.setItem(LS.fav,JSON.stringify([...f])); render();}

/* ---------- UI ---------- */
function card(i,sub){
  const f=favs().has(i.id);
  return `<article class="card" data-open="${esc(i.id)}">
    ${i.logo?`<img loading="lazy" src="${esc(proxied(i.logo))}" alt="" onerror="this.remove()">`:`<div class="noimg">PRIME TV</div>`}
    <button class="heart ${f?"on":""}" data-fav="${esc(i.id)}" aria-label="Preferito">${f?"♥":"♡"}</button>
    <div class="card-t">${esc(i.name)}</div><div class="card-s">${esc(sub||i.group)}</div></article>`;
}
function row(title,list,subFn){
  if(!list.length) return `<section><h2>${esc(title)}</h2><p class="muted">Nessun contenuto.</p></section>`;
  return `<section><h2>${esc(title)}</h2><div class="row">${list.map(i=>card(i,subFn?subFn(i):null)).join("")}</div></section>`;
}
function render(){
  $$(".tab").forEach(t=>t.classList.toggle("on",t.dataset.view===view));
  const m=$("#main");
  if(view==="home"){
    m.innerHTML=row("Ultimi film aggiunti",latest(items,"movie"))+
      row("Ultime serie TV aggiunte",latest(items,"series"),i=>i.episodes?i.episodes+" episodi":i.group);
  }else if(view==="live"){
    const live=items.filter(i=>i.type==="live");
    const cats=["Tutti",...new Set(live.map(i=>i.group))].slice(0,60);
    const list=(liveCat==="Tutti"?live:live.filter(i=>i.group===liveCat)).slice(0,300);
    m.innerHTML=`<h2>Live TV</h2><div class="chips">${cats.map(c=>
      `<button class="chip ${c===liveCat?"on":""}" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <div class="list">${list.map((i,n)=>`<div class="lrow" data-open="${esc(i.id)}">
        <span class="num">${n+1}</span>${i.logo?`<img loading="lazy" src="${esc(proxied(i.logo))}" alt="" onerror="this.remove()">`:""}
        <span class="lname">${esc(i.name)}<small>${esc(i.group)}</small></span>
        <button class="heart ${favs().has(i.id)?"on":""}" data-fav="${esc(i.id)}">${favs().has(i.id)?"♥":"♡"}</button></div>`).join("")}</div>`;
  }else if(view==="search"){
    m.innerHTML=`<h2>Cerca</h2><input id="q" type="search" placeholder="Cerca canali, film, serie…" autocomplete="off">
      <div id="results" class="grid"></div>`;
    const q=$("#q"); q.focus();
    q.oninput=()=>{const s=q.value.trim().toLowerCase();
      const r=s?items.filter(i=>i.name.toLowerCase().includes(s)).slice(0,120):[];
      $("#results").innerHTML=r.map(i=>card(i,{live:"Live",movie:"Film",series:"Serie TV"}[i.type]+" · "+i.group)).join("")||
        (s?'<p class="muted">Nessun risultato.</p>':"");};
  }else if(view==="fav"){
    const f=favs(); const list=items.filter(i=>f.has(i.id));
    m.innerHTML=`<h2>Preferiti</h2>`+(list.length?`<div class="grid">${list.map(i=>card(i)).join("")}</div>`
      :'<p class="muted">Nessun preferito. Tocca il cuore su un contenuto.</p>');
  }else if(view==="profile"){
    m.innerHTML=`<h2>Profilo</h2>
      <div class="box"><b>Account</b><p class="muted">${esc(cred?.username||"Playlist M3U")}</p>
      <p class="muted">Scadenza: ${expiry?esc(expiry.toLocaleDateString("it-IT")):"non disponibile"}</p>
      <button class="btn" id="renewBtn">Rinnova su Telegram</button>
      <button class="btn ghost" id="reloadBtn">Aggiorna contenuti</button>
      <button class="btn danger" id="logoutBtn">Esci dal profilo</button></div>
      <div class="box"><b>FAQ e assistenza</b>
      <p class="muted">Se un canale non parte su iPhone, prova un altro canale: alcuni formati (MKV, TS) non sono supportati da Safari. Per la visione completa usa l'app PRIME TV Android/Fire TV.</p></div>`;
    $("#renewBtn").onclick=openRenew; $("#reloadBtn").onclick=()=>start(cred);
    $("#logoutBtn").onclick=logout;
  }
}
function renderExpiry(){
  const el=$("#expiry"); if(!el) return;
  if(!expiry){el.textContent="Scadenza: non disponibile";el.className="exp";return}
  const days=Math.ceil((expiry-Date.now())/864e5);
  el.textContent="Scadenza: "+expiry.toLocaleDateString("it-IT")+
    (days<0?" (scaduta)":days===0?" (oggi)":days===1?" (1 giorno)":` (${days} giorni)`);
  el.className="exp"+(days<=7?" warn":"");
}

/* ---------- Player ---------- */
let hls=null,currentEpisodes=[];
async function openItem(item){
  if(item.series_id&&!item.url) return openSeries(item);
  play(item);
}
async function openSeries(item){
  const box=$("#player");const v=$("#video");if(v){v.pause();v.removeAttribute("src");v.load()} if(hls){hls.destroy();hls=null} $("#playerTitle").textContent=item.name;
  $("#playerMsg").textContent="Caricamento episodi…";box.classList.add("open");
  const list=$("#episodes");if(list)list.innerHTML="";
  try{
    const j=await fetchJson(apiUrl(cred,"get_series_info","&series_id="+encodeURIComponent(item.series_id)));
    currentEpisodes=parseEpisodes(cred,item,j);
    if(!currentEpisodes.length){$("#playerMsg").textContent="Nessun episodio disponibile per questa serie.";return}
    $("#playerMsg").textContent="Scegli un episodio:";
    if(list)list.innerHTML=currentEpisodes.map((e,n)=>
      `<button class="epbtn" data-ep="${n}">${esc(e.name)}</button>`).join("");
  }catch(e){$("#playerMsg").textContent="Episodi non caricati: "+e.message+". Riprova tra poco."}
}
function play(item){
  const v=$("#video"), box=$("#player");
  $("#playerTitle").textContent=item.name;
  $("#playerMsg").textContent="";
  box.classList.add("open");
  let url=item.url;
  if(item.type==="live") url=url.replace(/\.ts(\?|$)/i,".m3u8$1");
  const src=proxyUrl(url);
  if(hls){hls.destroy();hls=null;}
  const fail=()=>{ $("#playerMsg").textContent=/\.mkv/i.test(item.url)
      ?"Formato MKV non supportato dal browser. Usa l'app PRIME TV o VLC."
      :"Riproduzione non riuscita. Il contenuto potrebbe essere offline o in formato non supportato dal browser."; };
  if(/\.m3u8(\?|$)/i.test(url) && !v.canPlayType("application/vnd.apple.mpegurl") && window.Hls && Hls.isSupported()){
    hls=new Hls({enableWorker:true});
    hls.loadSource(src); hls.attachMedia(v);
    hls.on(Hls.Events.MANIFEST_PARSED,()=>v.play().catch(()=>{}));
    hls.on(Hls.Events.ERROR,(e,d)=>{ if(d.fatal) fail(); });
  }else{
    v.src=src; v.play().catch(()=>{});
  }
  v.onerror=fail;
}
function closePlayer(){if(hls){hls.destroy();hls=null;} const v=$("#video");v.pause();v.removeAttribute("src");v.load();
  currentEpisodes=[];const list=$("#episodes");if(list)list.innerHTML="";
  $("#player").classList.remove("open");$("#playerMsg").textContent="";}

/* ---------- Rinnovo Telegram (mai password) ---------- */
function renewalMessage(months){
  const u=cred?.username||"";
  let when="scadenza non disponibile";
  if(expiry){const days=Math.ceil((expiry-Date.now())/864e5);
    when="scadenza "+expiry.toLocaleDateString("it-IT")+(days<0?", gia scaduta":days===0?", scade oggi":days===1?", manca 1 giorno":`, mancano ${days} giorni`);}
  return `Ciao, sono ${u}. Vorrei rinnovare il mio abbonamento PRIME TV per ${months} ${months===1?"mese":"mesi"}. ${when}. Grazie!`;
}
function openRenew(){
  const d=$("#renew"); d.classList.add("open");
  d.querySelectorAll("[data-months]").forEach(b=>b.onclick=()=>{
    const msg=renewalMessage(+b.dataset.months);
    if(navigator.clipboard) navigator.clipboard.writeText(msg).catch(()=>{});
    window.open("https://t.me/"+TELEGRAM_USER+"?text="+encodeURIComponent(msg),"_blank");
    d.classList.remove("open");
  });
}

/* ---------- Avvio / login ---------- */
function showApp(on){$("#login").style.display=on?"none":"block";
  $("#app").style.display=on?"block":"none";}
async function start(c){
  cred=c; showApp(true); $("#main").innerHTML='<p class="muted">Caricamento contenuti…</p>';
  try{await loadCatalog(c); render(); loadExpiry(c);}
  catch(e){$("#main").innerHTML=`<div class="box"><b>Errore</b><p class="muted">${esc(e.message)}</p>
    <p class="muted">Su iPhone Safari blocca server HTTP e senza CORS: serve il proxy configurato (vedi README) oppure un server HTTPS.</p>
    <button class="btn" onclick="logout()">Torna al login</button></div>`;}
}
function logout(){cred=null;items=[];expiry=null;
  localStorage.removeItem(LS.cred); showApp(false);}

document.addEventListener("DOMContentLoaded",()=>{
  $$(".tab").forEach(t=>t.onclick=()=>{view=t.dataset.view;render();window.scrollTo(0,0)});
  document.body.addEventListener("click",e=>{
    const fav=e.target.closest("[data-fav]");
    if(fav){e.stopPropagation();toggleFav(fav.dataset.fav);return}
    const cat=e.target.closest("[data-cat]");
    if(cat){liveCat=cat.dataset.cat;render();return}
    const ep=e.target.closest("[data-ep]");
    if(ep&&currentEpisodes[+ep.dataset.ep]){play(currentEpisodes[+ep.dataset.ep]);return}
    const open=e.target.closest("[data-open]");
    if(open&&byId.has(open.dataset.open)) openItem(byId.get(open.dataset.open));
  });
  $("#closePlayer").onclick=closePlayer;
  $("#telegramBtn").onclick=openRenew;
  $("#renewClose").onclick=()=>$("#renew").classList.remove("open");
  const mode=$("#mode");
  mode.onchange=()=>{const x=mode.value==="xtream";
    $("#xtreamFields").style.display=x?"block":"none";
    $("#m3uFields").style.display=x?"none":"block";};
  $("#loginForm").onsubmit=e=>{
    e.preventDefault();
    const c=mode.value==="xtream"
      ?{mode:"xtream",server:$("#server").value.trim(),username:$("#username").value.trim(),password:$("#password").value}
      :{mode:"m3u",m3u:$("#m3u").value.trim()};
    if($("#save").checked) localStorage.setItem(LS.cred,JSON.stringify(c));
    else localStorage.removeItem(LS.cred);
    start(c);
  };
  try{const saved=JSON.parse(localStorage.getItem(LS.cred)||"null");
    if(saved) start(saved);}catch(e){}
});
if(typeof module!=="undefined") module.exports={parseM3U,classify,latest,seriesTitle,renewalMessage,proxied,proxyUrl,PROXY_FALLBACKS,fetchWithFallback,fetchJson,fetchText,getActiveProxy,setActiveProxy,buildXtreamItems,parseEpisodes,apiUrl};
