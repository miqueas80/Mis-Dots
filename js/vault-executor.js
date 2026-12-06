/**
 * vault-executor.js — Ejecutor seguro de conectores bajo demanda.
 * - Valida argumentos contra inputSchema
 * - Exige confirmación explícita si consequentialHint === true
 * - Resuelve credenciales desde credentials_vault sin exponer secretos
 * - Soporta transportes: "http", "proxy" (Cloudflare Worker CORS) y "mcp-streamable" (JSON-RPC 2.0 / SSE)
 */

import { STORES, getRecord, putCCRRecord, getCCRRecord } from './vault-db.js';
import { GOOGLE_OAUTH_AUTH_REF } from './config.js';
import {
  registerCCRStorage,
  trySerializeTabular,
  compressReversible,
  retrieveCCR,
  estimateTokens
} from './spider-context-engine.js';
import { tokenBudgetTracker } from './token-budget-tracker.js';

if (typeof indexedDB !== 'undefined') {
  registerCCRStorage({ put: putCCRRecord, get: getCCRRecord });
}

/**
 * Herramienta nativa read_ccr(ccrId, offset, length) para recuperar texto original comprimido.
 */
export async function readCCRTool(ccrId, offset = 0, length = 1200) {
  return retrieveCCR(ccrId, offset, length);
}

const MAX_RESPONSE_CHARS = 12000;

export function sanitizeSecretOutput(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (s && s.length > 5) out = out.split(s).join('***');
  }
  return out
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s]+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***');
}

export function validateArgsAgainstSchema(rawArgs, schema = {}) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? { ...rawArgs } : {};
  const errors = [];
  const props = schema.properties || {};
  const required = Array.isArray(schema.required) ? schema.required : [];

  for (const [key, def] of Object.entries(props)) {
    if (args[key] === undefined && def && def.default !== undefined) {
      args[key] = def.default;
    }
  }

  for (const reqKey of required) {
    if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
      errors.push(`Falta el parámetro obligatorio "${reqKey}"`);
    }
  }

  for (const [key, val] of Object.entries(args)) {
    const def = props[key];
    if (!def || !def.type || val === undefined || val === null) continue;
    const expected = def.type;
    if (expected === 'array' && !Array.isArray(val)) {
      errors.push(`"${key}" debe ser un array`);
    } else if (expected === 'integer') {
      const coerced = typeof val === 'number' ? val : Number(val);
      if (Number.isInteger(coerced) && val !== '') args[key] = coerced;
      else errors.push(`"${key}" debe ser un número entero`);
    } else if (expected === 'number' && (typeof val !== 'number' || Number.isNaN(val))) {
      const coerced = Number(val);
      if (!Number.isNaN(coerced) && val !== '') args[key] = coerced;
      else errors.push(`"${key}" debe ser numérico`);
    } else if (expected === 'boolean' && typeof val !== 'boolean') {
      errors.push(`"${key}" debe ser booleano`);
    } else if (expected === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
      errors.push(`"${key}" debe ser un objeto JSON`);
    } else if (expected === 'string' && typeof val !== 'string') {
      args[key] = String(val);
    }
    if (Array.isArray(def.enum) && def.enum.length && !def.enum.includes(args[key])) {
      errors.push(`"${key}" debe ser uno de: ${def.enum.join(', ')}`);
    }
  }

  return { ok: errors.length === 0, args, errors };
}

export function buildProxyRequestUrl(proxyBase, targetUrl) {
  const clean = String(proxyBase || '').trim();
  if (!clean) return targetUrl;
  const enc = encodeURIComponent(targetUrl);
  if (clean.includes('{url}')) return clean.replace(/\{url\}/g, enc);
  if (/[?&]url=$/i.test(clean) || clean.endsWith('=')) return `${clean}${enc}`;
  return `${clean.replace(/\/+$/, '')}/?url=${enc}`;
}

export function interpolateEndpoint(template, args) {
  const usedKeys = new Set();
  const trimmedTpl = String(template || '').trim();
  const url = String(template || '').replace(/\{([a-zA-Z0-9_.-]+)\}/g, (_, k) => {
    usedKeys.add(k);
    const v = args[k];
    if (v === undefined || v === null) return '';
    const strVal = String(v).trim();
    // Si la plantilla completa es "{url}" o es un lector tipo "https://r.jina.ai/{url}", conservar la URL sin codificar los slashes
    if (trimmedTpl === `{${k}}` || (k === 'url' && trimmedTpl.endsWith(`/{${k}}`) && /^https?:\/\//i.test(strVal))) {
      return strVal;
    }
    return encodeURIComponent(String(v));
  });
  return { url, usedKeys };
}

function assertSafeHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`URL de endpoint inválida: "${rawUrl}"`);
  }
  const isLocal = /^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error(`Protocolo no permitido (${parsed.protocol}). Solo se permite HTTPS.`);
  }
  return parsed;
}

async function parseMcpStreamableResponse(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/event-stream')) {
    const raw = await res.text();
    const events = [];
    for (const block of raw.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter(l => l.startsWith('data:'))
        .map(l => l.slice(5).trimStart())
        .join('\n');
      if (!data || data === '[DONE]') continue;
      try { events.push(JSON.parse(data)); } catch {}
    }
    const lastResult = [...events].reverse().find(e => e.result || e.error);
    if (lastResult?.error) throw new Error(lastResult.error.message || 'Error JSON-RPC MCP');
    return lastResult?.result ?? events;
  }
  const json = await res.json();
  if (json?.error) throw new Error(json.error.message || 'Error JSON-RPC MCP');
  return json?.result ?? json;
}

/**
 * Ejecuta un conector de la bóveda respetando validación, confirmación y transporte.
 */
export async function executeConnector(
  { connector_id, args = {}, confirmed = false } = {},
  {
    getConnector = id => getRecord(STORES.CONNECTORS, id),
    getCredential = id => getRecord(STORES.CREDENTIALS, id),
    fetchImpl = (...a) => fetch(...a),
    defaultProxyUrl = '',
    onConfirm = null,
    timeoutMs = 20000,
    signal = null
  } = {}
) {
  const id = String(connector_id || '').trim();
  if (!id) {
    return { ok: false, status: 'error', error: 'Falta connector_id' };
  }

  // Herramienta nativa integrada read_ccr(ccrId, offset, length)
  if (id === 'read_ccr') {
    return readCCRTool(args.ccrId || args.id, args.offset ?? 0, args.length ?? 1200);
  }

  const connector = await getConnector(id);
  if (!connector) {
    return {
      ok: false,
      status: 'not_found',
      error: `Conector "${id}" no encontrado en connectors_vault. Usa search_vault primero.`
    };
  }

  const validation = validateArgsAgainstSchema(args, connector.inputSchema);
  if (!validation.ok) {
    return {
      ok: false,
      status: 'validation_error',
      connector_id: id,
      errors: validation.errors
    };
  }
  const cleanArgs = validation.args;
  const isNotionCreatePage = connector.id === 'notion_create_page' || connector.id === 'notion-create-page';
  let resolvedNotionParentId = '';

  if (isNotionCreatePage) {
    resolvedNotionParentId = String(cleanArgs.parent_page_id || '').trim();
    if (!resolvedNotionParentId) {
      const parentCred = await getCredential('notion_default_parent_id');
      resolvedNotionParentId = String(parentCred?.token || '').trim();
    }
    if (!resolvedNotionParentId) {
      return {
        ok: false,
        status: 'missing_parent',
        errorCode: 'missing_parent',
        connectorId: connector.id,
        message: 'No se especificó parent_page_id ni hay notion_default_parent_id configurado. Ejecuta primero notion_search_pages para obtener una página destino.'
      };
    }
    cleanArgs.parent_page_id = resolvedNotionParentId;
  }

  // Puerta de confirmación obligatoria para acciones sensibles / irreversibles
  if (connector.consequentialHint && !confirmed) {
    const confirmArgs = isNotionCreatePage
      ? {
          title: cleanArgs.title,
          parent_page_id: resolvedNotionParentId,
          content: cleanArgs.content ? `${String(cleanArgs.content).slice(0, 200)}${String(cleanArgs.content).length > 200 ? '…' : ''}` : ''
        }
      : cleanArgs;
    if (typeof onConfirm === 'function') {
      const approved = await onConfirm({
        connector_id: connector.id,
        name: connector.name,
        method: connector.method,
        transport: connector.transport,
        summary: connector.summary,
        args: confirmArgs
      });
      if (!approved) {
        return {
          ok: false,
          status: 'cancelled_by_user',
          consequential: true,
          connector_id: connector.id,
          message: 'Acción cancelada por el usuario.'
        };
      }
    } else {
      return {
        ok: false,
        status: 'confirmation_required',
        consequential: true,
        connector_id: connector.id,
        name: connector.name,
        args: confirmArgs,
        message: `El conector "${connector.name}" realiza una acción sensible/externa. Pedí confirmación explícita al usuario antes de reintentar con confirmed: true.`
      };
    }
  }

  // Resolver credenciales antes de realizar llamadas http / proxy / mcp-streamable
  const secrets = [];
  let cred = null;
  if (connector.authRef) {
    cred = await getCredential(connector.authRef);
    const tokenVal = String(cred?.token || '').trim();
    const isExpired = Boolean(cred?.expires_at && Date.now() >= Number(cred.expires_at) - 30000);
    if (!cred || !tokenVal || isExpired) {
      const isGoogle = connector.authFlow === 'google-oauth' || connector.authRef === GOOGLE_OAUTH_AUTH_REF;
      return {
        ok: false,
        status: 'auth_required',
        errorCode: 'auth_required',
        authFlow: connector.authFlow || (isGoogle ? 'google-oauth' : ''),
        authRef: connector.authRef,
        connectorId: connector.id,
        connectorName: connector.name,
        message: isExpired
          ? `Tu sesión de '${connector.authRef}' expiró. Reconectá para usar ${connector.name}`
          : `Falta configurar la credencial '${connector.authRef}' para usar ${connector.name}`
      };
    }
    secrets.push(tokenVal);
  }

  const localController = new AbortController();
  const timer = setTimeout(() => localController.abort(), timeoutMs);
  const onParentAbort = () => localController.abort();
  if (signal) signal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const { url: rawTargetUrl, usedKeys } = interpolateEndpoint(connector.endpoint, cleanArgs);
    const parsedUrl = assertSafeHttpUrl(rawTargetUrl);

    // Parámetros opcionales amigables para conectores Google
    if (connector.id === 'google_drive_search' && cleanArgs.q && String(cleanArgs.q).trim()) {
      parsedUrl.searchParams.set('q', String(cleanArgs.q).trim());
    }
    if (connector.id === 'google_calendar_events') {
      const tMin = String(cleanArgs.timeMin || '').trim() || new Date().toISOString();
      parsedUrl.searchParams.set('timeMin', tMin);
    }

    const headers = {
      'Accept': connector.transport === 'mcp-streamable' ? 'application/json, text/event-stream' : 'application/json',
      ...(connector.headers || {})
    };

    if (cred?.token) {
      const effectiveScheme = (cred.scheme && cred.scheme !== 'bearer')
        ? cred.scheme
        : (connector.authScheme || cred.scheme || 'bearer');
      if (effectiveScheme === 'query') {
        parsedUrl.searchParams.set(cred.queryParam || 'api_key', cred.token);
      } else if (effectiveScheme === 'trello-query') {
        const [tKey, ...rest] = String(cred.token).split(':');
        const tToken = rest.join(':');
        if (!tKey || !tToken) {
          throw new Error('La credencial de Trello debe tener el formato "api_key:token".');
        }
        parsedUrl.searchParams.set('key', tKey.trim());
        parsedUrl.searchParams.set('token', tToken.trim());
      } else if (effectiveScheme === 'header') {
        const hName = (cred.headerName && cred.headerName !== 'Authorization')
          ? cred.headerName
          : (connector.authHeaderName || cred.headerName || 'X-API-Key');
        headers[hName] = cred.token;
      } else if (effectiveScheme === 'client-id') {
        headers['Authorization'] = `Client-ID ${cred.token}`;
      } else if (effectiveScheme === 'basic') {
        headers['Authorization'] = `Basic ${cred.token}`;
      } else {
        headers['Authorization'] = `Bearer ${cred.token}`;
      }
    }

    let bodyStr = undefined;
    let method = connector.method || 'GET';

    if (connector.transport === 'mcp-streamable') {
      method = 'POST';
      headers['Content-Type'] = 'application/json';
      const isBridge = connector.id === 'mcp_remote_gateway_bridge' && cleanArgs.tool;
      const toolName = isBridge ? String(cleanArgs.tool) : (connector.mcpToolName || connector.name);
      const toolArgs = isBridge ? (cleanArgs.arguments || {}) : cleanArgs;
      bodyStr = JSON.stringify({
        jsonrpc: '2.0',
        id: `misdots-${Date.now()}`,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: toolArgs
        }
      });
    } else if (isNotionCreatePage) {
      headers['Content-Type'] = 'application/json';
      const contentText = String(cleanArgs.content || '').trim();
      const chunks = [];
      if (contentText) {
        // Notion API rechaza bloques rich_text mayores a 2000 caracteres
        const paragraphs = contentText.split(/\n{2,}/);
        for (const para of paragraphs) {
          let rest = para.trim();
          while (rest.length > 0) {
            chunks.push(rest.slice(0, 1900));
            rest = rest.slice(1900);
          }
        }
      }
      const notionPayload = {
        parent: { page_id: resolvedNotionParentId },
        properties: {
          title: [{ text: { content: String(cleanArgs.title).slice(0, 2000) } }]
        },
        children: chunks.map(chunk => ({
          object: 'block',
          type: 'paragraph',
          paragraph: {
            rich_text: [{ type: 'text', text: { content: chunk } }]
          }
        }))
      };
      bodyStr = JSON.stringify(notionPayload);
    } else if (!['GET', 'HEAD'].includes(method)) {
      headers['Content-Type'] = 'application/json';
      const bodyPayload = {};
      for (const [k, v] of Object.entries(cleanArgs)) {
        if (!usedKeys.has(k)) bodyPayload[k] = v;
      }
      bodyStr = JSON.stringify(bodyPayload);
    }

    const proxyBase = cred?.proxyUrl || defaultProxyUrl || '';
    const targetUrlStr = parsedUrl.toString();
    const useProxyFirst = connector.transport === 'proxy' && Boolean(proxyBase);
    const requestUrl = useProxyFirst ? buildProxyRequestUrl(proxyBase, targetUrlStr) : targetUrlStr;

    const doFetch = async url => fetchImpl(url, {
      method,
      headers,
      body: bodyStr,
      signal: localController.signal
    });

    let res;
    try {
      res = await doFetch(requestUrl);
    } catch (netErr) {
      if (netErr.name === 'AbortError') throw new Error(`Timeout o cancelación tras ${timeoutMs} ms`);
      if (!useProxyFirst && proxyBase) {
        res = await doFetch(buildProxyRequestUrl(proxyBase, targetUrlStr));
      } else {
        throw new Error(`Error de red/CORS al invocar "${connector.name}": ${netErr.message}`);
      }
    }

    if (!res.ok) {
      const isGoogleApi = parsedUrl.hostname.endsWith('.googleapis.com') || connector.authRef === GOOGLE_OAUTH_AUTH_REF || connector.authFlow === 'google-oauth';
      if (res.status === 401 && isGoogleApi) {
        return {
          ok: false,
          status: 'auth_required',
          errorCode: 'auth_required',
          authFlow: 'google-oauth',
          authRef: connector.authRef || GOOGLE_OAUTH_AUTH_REF,
          connectorId: connector.id,
          connectorName: connector.name,
          message: `Tu sesión de Google expiró (HTTP 401). Hacé clic en 'Conectar con Google' para renovar el acceso a ${connector.name}.`
        };
      }
      const errTxt = sanitizeSecretOutput((await res.text().catch(() => '')).slice(0, 400), secrets);
      return {
        ok: false,
        status: 'http_error',
        httpStatus: res.status,
        connector_id: connector.id,
        error: `HTTP ${res.status}${errTxt ? `: ${errTxt}` : ''}`
      };
    }

    let data;
    if (res.status === 204 || res.status === 205) {
      data = { status: res.status, ok: true };
    } else if (connector.transport === 'mcp-streamable') {
      data = await parseMcpStreamableResponse(res);
    } else {
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) {
        data = { status: res.status, ok: true };
      } else if (ct.includes('application/json')) {
        try { data = JSON.parse(rawText); } catch { data = rawText; }
      } else {
        data = rawText;
      }
    }

    // SPIDER-CORE: serialización tabular TOON + Compresión Reversible (CCR) en salidas extensas
    const tabRes = trySerializeTabular(data, connector.id);
    const cleanTabular = sanitizeSecretOutput(tabRes.text, secrets);
    const ccrRes = await compressReversible(cleanTabular, {
      threshold: 1000,
      previewChars: 520,
      label: connector.id
    });
    const totalSavedChars = (tabRes.savedChars || 0) + (ccrRes.savedChars || 0);
    const tokensSaved = totalSavedChars > 0 ? estimateTokens(' '.repeat(totalSavedChars)) : 0;
    if (tokensSaved > 0) {
      tokenBudgetTracker.recordSpiderSavings(tokensSaved);
    }

    return {
      ok: true,
      status: 'ok',
      connector_id: connector.id,
      transport: connector.transport,
      toonApplied: tabRes.isToon,
      ccrId: ccrRes.ccrId,
      tokensSaved,
      data: ccrRes.text
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      connector_id: connector.id,
      error: sanitizeSecretOutput(err.message || 'Error ejecutando conector', secrets)
    };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}
