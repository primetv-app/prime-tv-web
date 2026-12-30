// PRIME TV Web - proxy Netlify Functions v2 (alternativa a Vercel/Cloudflare)
// Uso: https://TUO-SITO.netlify.app/api/proxy?url=<URL codificato>
// (redirect in netlify.toml verso /.netlify/functions/proxy)
// Nessun log di credenziali: non salva e non stampa gli URL richiesti.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

export function isPrivateHost(hostname) {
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

export function validTarget(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (isPrivateHost(u.hostname)) return null;
  return u;
}

export function rewritePlaylist(text, baseUrl, proxyBase) {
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

export default async function handler(req) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: CORS });
  }
  const reqUrl = new URL(req.url);
  let target = validTarget(reqUrl.searchParams.get("url") || "");
  if (!target) return new Response("URL non valido o non consentito", { status: 400, headers: CORS });

  const headers = { "User-Agent": "okhttp/4.9.0", "Accept": "*/*" };
  const range = req.headers.get("range");
  if (range) headers.Range = range;

  let resp = null;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      let lastErr = null;
      for (let att = 0; att < 3; att++) {
        try {
          resp = await fetch(target.href, { method: req.method, headers, redirect: "manual" });
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          await new Promise((r) => setTimeout(r, 600 * (att + 1)));
        }
      }
      if (lastErr) throw lastErr;
      if (![301, 302, 303, 307, 308].includes(resp.status)) break;
      const loc = resp.headers.get("location");
      if (!loc || hop === 5) break;
      const next = validTarget(new URL(loc, target.href).href);
      if (!next) return new Response("Redirect non consentito", { status: 400, headers: CORS });
      target = next;
    }
  } catch (e) {
    return new Response("Server non raggiungibile", { status: 502, headers: CORS });
  }

  const out = new Headers(CORS);
  for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "cache-control"]) {
    const v = resp.headers.get(h);
    if (v) out.set(h, v);
  }
  const ctype = (resp.headers.get("content-type") || "").toLowerCase();
  const isPlaylist = ctype.includes("mpegurl") || /\.m3u8?(\?|$)/i.test(target.pathname + target.search);

  if (req.method === "HEAD" || !resp.body) {
    return new Response(null, { status: resp.status, headers: out });
  }

  if (isPlaylist && resp.ok) {
    const text = await resp.text();
    if (text.trimStart().startsWith("#EXTM3U")) {
      const proxyBase = reqUrl.origin + "/.netlify/functions/proxy?url=";
      const body = rewritePlaylist(text, target.href, proxyBase);
      out.delete("content-length");
      out.set("content-type", "application/vnd.apple.mpegurl");
      return new Response(body, { status: resp.status, headers: out });
    }
    return new Response(text, { status: resp.status, headers: out });
  }

  // Streaming: il body web passa senza essere caricato in memoria.
  return new Response(resp.body, { status: resp.status, headers: out });
}
