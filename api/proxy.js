// PRIME TV Web - proxy serverless Vercel (alternativa al Cloudflare Worker)
// Uso: https://TUO-PROGETTO.vercel.app/api/proxy?url=<URL codificato>
// Nessun log di credenziali: non salva e non stampa gli URL richiesti.
"use strict";
const { Readable } = require("stream");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

function isPrivateHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
      h.endsWith(".internal") || h === "::1" || h === "[::1]") return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true; // link-local / metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/riservati
  }
  if (h.includes(":")) {
    if (/^(::1|fe80:|fc|fd)/i.test(h.replace(/[\[\]]/g, ""))) return true;
  }
  return false;
}

function validTarget(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (isPrivateHost(u.hostname)) return null;
  return u;
}

function rewritePlaylist(text, baseUrl, proxyBase) {
  const wrap = (ref) => {
    let abs;
    try { abs = new URL(ref, baseUrl).href; } catch (e) { return ref; }
    if (!validTarget(abs)) return ref;
    return proxyBase + encodeURIComponent(abs);
  };
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (m, uri) => 'URI="' + wrap(uri) + '"');
    }
    return wrap(t);
  }).join("\n");
}

async function handler(req, res) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405; return res.end("Method not allowed");
  }
  const host = req.headers.host || "localhost";
  const reqUrl = new URL(req.url, "https://" + host);
  let target = validTarget(reqUrl.searchParams.get("url") || "");
  if (!target) { res.statusCode = 400; return res.end("URL non valido o non consentito"); }

  const headers = { "User-Agent": "okhttp/4.9.0", "Accept": "*/*" };
  if (req.headers.range) headers.Range = req.headers.range;

  let resp = null;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      let lastErr=null;
      for(let att=0;att<3;att++){
        try{ resp = await fetch(target.href, { method: req.method, headers, redirect: "manual" }); lastErr=null; break; }
        catch(e){ lastErr=e; await new Promise(r=>setTimeout(r,600*(att+1))); }
      }
      if(lastErr) throw lastErr;
      if (![301, 302, 303, 307, 308].includes(resp.status)) break;
      const loc = resp.headers.get("location");
      if (!loc || hop === 5) break;
      const next = validTarget(new URL(loc, target.href).href);
      if (!next) { res.statusCode = 400; return res.end("Redirect non consentito"); }
      target = next;
    }
  } catch (e) {
    res.statusCode = 502; return res.end("Server non raggiungibile");
  }

  for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "cache-control"]) {
    const v = resp.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  const ctype = (resp.headers.get("content-type") || "").toLowerCase();
  const isPlaylist = ctype.includes("mpegurl") || /\.m3u8?(\?|$)/i.test(target.pathname + target.search);
  res.statusCode = resp.status;

  if (req.method === "HEAD" || !resp.body) return res.end();

  if (isPlaylist && resp.ok) {
    const text = await resp.text();
    if (text.trimStart().startsWith("#EXTM3U")) {
      const proxyBase = "https://" + host + "/api/proxy?url=";
      const body = rewritePlaylist(text, target.href, proxyBase);
      res.removeHeader("content-length");
      res.setHeader("content-type", "application/vnd.apple.mpegurl");
      return res.end(body);
    }
    return res.end(text);
  }
  Readable.fromWeb(resp.body).pipe(res);
}

module.exports = handler;
module.exports.isPrivateHost = isPrivateHost;
module.exports.validTarget = validTarget;
module.exports.rewritePlaylist = rewritePlaylist;
