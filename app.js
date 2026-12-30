"use strict";
/* PRIME TV Web - configurazione */
const PROXY_BASE = "https://prime-tv-web.vercel.app/api/proxy?url="; // Cloudflare: "https://prime-tv-proxy.TUOACCOUNT.workers.dev" - Vercel: "https://TUO-PROGETTO.vercel.app/api/proxy?url=" - Vuoto = diretto (Safari blocca HTTP/CORS).
const TELEGRAM_USER = "Gngeo00";
const LS = { cred:"primetv.cred", fav:"primetv.fav", save:"primetv.save" };

const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
let items=[], byId=new Map(), cred=null, expiry=null, view="home", liveCat="Tutti";

function proxied(url){
  if(!PROXY_BASE) return url;
  if(PROXY_BASE.endsWith("=")) return PROXY_BASE+encodeURIComponent(url); // Vercel: .../api/proxy?url=
  return PROXY_BASE.replace(/\/$/,"")+"/?url="+encodeURIComponent(url); // Cloudflare Worker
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
function latest(list,type,limit=30){
  let arr=list.filter(i=>i.type===type);
  if(type==="series"){
    const g=new Map();
    for(const i of arr){const k=i.series.toLowerCase();const e=g.get(k);
      if(!e) g.set(k,{...i,name:i.series,episodes:1});
      else{e.episodes++; if(i.added>e.added||numId(i.url,i.name)>numId(e.url,e.name)){e.added=Math.max(e.added,i.added);e.logo=e.logo||i.logo;e.url=i.url;e.id=i.id;}}}
    arr=[...g.values()];
  }
  return arr.sort((a,b)=>(b.added-a.added)||(numId(b.url,b.name)-numId(a.url,a.name))).slice(0,limit);
}

/* ---------- Xtream / M3U fetch ---------- */
function xtreamBase(server){return server.replace(/\/+$/,"")}
function playlistUrl(c){
  if(c.mode==="m3u") return c.m3u;
  return xtreamBase(c.server)+"/get.php?username="+encodeURIComponent(c.username)+
    "&password="+encodeURIComponent(c.password)+"&type=m3u_plus&output=m3u8";
}
function apiUrl(c,action){
  return xtreamBase(c.server)+"/player_api.php?username="+encodeURIComponent(c.username)+
    "&password="+encodeURIComponent(c.password)+(action?"&action="+action:"");
}
async function fetchText(url){
  const r=await fetch(proxied(url),{headers:{}});
  if(!r.ok) throw new Error("Server ha risposto "+r.status);
  return r.text();
}
async function loadCatalog(c){
  const text=await fetchText(playlistUrl(c));
  if(!text.includes("#EXTINF")) throw new Error("Playlist non valida o accesso rifiutato. Controlla i dati.");
  items=parseM3U(text);
  if(!items.length) throw new Error("Playlist vuota: nessun contenuto trovato.");
  byId=new Map(items.map(i=>[i.id,i]));
}
async function loadExpiry(c){
  expiry=null;
  if(c.mode!=="xtream"){renderExpiry();return}
  try{
    const r=await fetch(proxied(apiUrl(c))); if(!r.ok) throw 0;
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
      row("Ultime serie TV aggiunte",latest(items,"series"),i=>i.episodes+" episodi");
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
let hls=null;
function play(item){
  const v=$("#video"), box=$("#player");
  $("#playerTitle").textContent=item.name;
  $("#playerMsg").textContent="";
  box.classList.add("open");
  let url=item.url;
  if(item.type==="live") url=url.replace(/\.ts(\?|$)/i,".m3u8$1");
  const src=proxied(url);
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
    const open=e.target.closest("[data-open]");
    if(open&&byId.has(open.dataset.open)) play(byId.get(open.dataset.open));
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
if(typeof module!=="undefined") module.exports={parseM3U,classify,latest,seriesTitle,renewalMessage,proxied};
