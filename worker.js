// Cloudflare Worker — Proxy CORS transparente para Mis Dots Studio (SSE + Authorization intactos)
// Despliegue gratis en https://dash.cloudflare.com -> Workers & Pages -> Create Worker -> pegar este código.
export default {
  async fetch(request) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Expose-Headers': '*',
      'Access-Control-Max-Age': '86400'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const targetUrl = new URL(request.url).searchParams.get('url');
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return new Response(JSON.stringify({ error: 'Falta parámetro ?url=https://...' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const fwdHeaders = new Headers();
    for (const h of ['authorization', 'content-type', 'accept', 'x-goog-api-key', 'x-api-key', 'anthropic-version', 'http-referer', 'x-title']) {
      const v = request.headers.get(h);
      if (v) fwdHeaders.set(h, v);
    }

    const upstream = await fetch(targetUrl, {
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
  }
};
