// Cloudflare Worker — Proxy CORS seguro para Mis Dots Studio (SSE + headers de conectores intactos)
// Despliegue gratis en https://dash.cloudflare.com -> Workers & Pages -> Create Worker -> pegar este código.
// Variables opcionales de entorno en Cloudflare:
//   ALLOWED_ORIGINS="https://miqueas80.github.io,http://localhost:8080"
//   EXTRA_ALLOWED_HOSTS="mi-n8n.ejemplo.com,mi-mcp.ejemplo.com"

const DEFAULT_ALLOWED_ORIGINS = [
  'https://miqueas80.github.io',
  'http://localhost',
  'http://127.0.0.1'
];

const DEFAULT_ALLOWED_HOST_SUFFIXES = [
  'generativelanguage.googleapis.com',
  'googleapis.com',
  'openrouter.ai',
  'api.openai.com',
  'api.groq.com',
  'api.anthropic.com',
  'api.deepseek.com',
  'integrate.api.nvidia.com',
  'open.bigmodel.cn',
  'dashscope-intl.aliyuncs.com',
  'api.moonshot.cn',
  'api.notion.com',
  'api.search.brave.com',
  'slack.com',
  'hooks.slack.com',
  'api.telegram.org',
  'discord.com',
  'api.github.com',
  'api.trello.com',
  'api.unsplash.com',
  'hooks.zapier.com',
  'hook.make.com',
  'hook.eu1.make.com',
  'hook.us1.make.com',
  'r.jina.ai',
  'api.coingecko.com',
  'api.open-meteo.com',
  'wikipedia.org'
];

const FORWARDED_HEADERS = [
  'authorization',
  'content-type',
  'accept',
  'x-goog-api-key',
  'x-api-key',
  'anthropic-version',
  'http-referer',
  'x-title',
  'notion-version',
  'x-subscription-token',
  'mcp-session-id',
  'x-github-api-version'
];

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

function isOriginAllowed(origin, env) {
  if (!origin) return true;
  const raw = env?.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS).split(',').map(s => s.trim()).filter(Boolean) : DEFAULT_ALLOWED_ORIGINS;
  return raw.some(allowed => {
    if (allowed === '*') return true;
    if (origin === allowed) return true;
    // Permitir cualquier puerto en localhost / 127.0.0.1
    if ((allowed === 'http://localhost' || allowed === 'http://127.0.0.1') && origin.startsWith(`${allowed}:`)) return true;
    return false;
  });
}

function isTargetHostAllowed(hostname, env) {
  if (isPrivateOrLocalHost(hostname)) return false;
  if (String(env?.ALLOW_ANY_HTTPS || '').toLowerCase() === 'true') return true;
  const h = hostname.toLowerCase();
  const extra = env?.EXTRA_ALLOWED_HOSTS
    ? String(env.EXTRA_ALLOWED_HOSTS).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    : [];
  const list = [...DEFAULT_ALLOWED_HOST_SUFFIXES, ...extra];
  return list.some(suffix => h === suffix || h.endsWith(`.${suffix}`));
}

function makeCorsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || DEFAULT_ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Expose-Headers': '*',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

export default {
  async fetch(request, env = {}) {
    const origin = request.headers.get('Origin') || '';
    if (!isOriginAllowed(origin, env)) {
      return new Response(JSON.stringify({ error: 'Origen no autorizado por el proxy CORS' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const corsHeaders = makeCorsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const targetUrl = new URL(request.url).searchParams.get('url');
    if (!targetUrl) {
      return new Response(JSON.stringify({ error: 'Falta parámetro ?url=https://...' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    let parsedTarget;
    try {
      parsedTarget = new URL(targetUrl);
    } catch {
      return new Response(JSON.stringify({ error: 'URL destino inválida' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (parsedTarget.protocol !== 'https:') {
      return new Response(JSON.stringify({ error: 'Solo se permiten destinos HTTPS' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (!isTargetHostAllowed(parsedTarget.hostname, env)) {
      return new Response(JSON.stringify({
        error: `Host destino "${parsedTarget.hostname}" no está en la lista permitida (agregalo a EXTRA_ALLOWED_HOSTS en el Worker).`
      }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const fwdHeaders = new Headers();
    for (const h of FORWARDED_HEADERS) {
      const v = request.headers.get(h);
      if (v) fwdHeaders.set(h, v);
    }

    try {
      const upstream = await fetch(parsedTarget.toString(), {
        method: request.method,
        headers: fwdHeaders,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body
      });

      const respHeaders = new Headers(upstream.headers);
      Object.entries(corsHeaders).forEach(([k, v]) => respHeaders.set(k, v));
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: `Error conectando al servidor destino: ${err?.message || 'error de red'}` }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
  },

  // Cron opcional 24/7 en Cloudflare Workers (configurar CRON_WEBHOOK_URL y CRON_MESSAGE en Variables de Entorno)
  async scheduled(event, env = {}) {
    const hook = String(env?.CRON_WEBHOOK_URL || '').trim();
    if (!hook || !/^https:\/\//i.test(hook)) return;
    const msg = String(env?.CRON_MESSAGE || 'Heartbeat 24/7 de Mis Dots Studio activo.');
    const body = /discord(?:app)?\.com\/api\/webhooks\//i.test(hook)
      ? { content: `🤖 **Mis Dots 24/7** — ${msg}` }
      : (/hooks\.slack\.com\//i.test(hook) ? { text: `*Mis Dots 24/7* — ${msg}` } : { event: 'cron_heartbeat', message: msg, scheduledTime: event?.scheduledTime || Date.now() });
    try {
      await fetch(hook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch {}
  }
};
