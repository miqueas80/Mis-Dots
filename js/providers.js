/**
 * providers.js — Cliente multi-proveedor con streaming SSE, autodescubrimiento de modelos,
 * puente CORS seguro (cero fuga de claves a proxies públicos) y failover automático.
 */

import {
  PROVIDERS,
  state,
  providerCooldowns,
  discoveredModelsCache,
  normalizeApiBase,
  normalizeProxyBase,
  buildProxyUrl,
  buildOpenAiUrl,
  isObsoleteGeminiModel,
  isInvalidAutoOrPlaceholderModel,
  sanitizeFreeModelsList,
  getProviderFreeModels,
  sanitizeErrorText,
  assessTaskEffort,
  getConfiguredProviders,
  getLocalDirHandle,
  virtualFolderFiles
} from './state.js';

import {
  getActiveToolDefinitions,
  toOpenAITools,
  toGeminiFunctionDeclarations,
  toAnthropicTools,
  parseToolCallArguments
} from './tool-schemas.js';

import { buildActiveSpacePromptBlock } from './spaces.js';
import { getDotAutonomy } from './approvals.js';

export function extractNativeToolCallsFromJson(prov, json) {
  const calls = [];
  if (!json || typeof json !== 'object') return calls;
  if (prov === 'gemini') {
    const parts = json.candidates?.[0]?.content?.parts || [];
    parts.forEach((p, idx) => {
      if (p?.functionCall?.name) {
        calls.push({
          id: p.functionCall.id || `gem-${Date.now()}-${idx}`,
          name: String(p.functionCall.name),
          args: parseToolCallArguments(p.functionCall.args)
        });
      }
    });
  } else if (prov === 'anthropic') {
    (json.content || []).forEach(block => {
      if (block?.type === 'tool_use' && block.name) {
        calls.push({
          id: block.id || `anth-${Date.now()}`,
          name: String(block.name),
          args: parseToolCallArguments(block.input)
        });
      }
    });
  } else {
    const toolCalls = json.choices?.[0]?.message?.tool_calls || [];
    toolCalls.forEach((tc, idx) => {
      const fnName = tc?.function?.name;
      if (fnName) {
        calls.push({
          id: tc.id || `oai-${Date.now()}-${idx}`,
          name: String(fnName),
          args: parseToolCallArguments(tc.function.arguments)
        });
      }
    });
  }
  return calls;
}

export function createStreamToolAccumulator(prov) {
  const openaiByIndex = new Map();
  const anthropicBlocks = new Map();
  const finalized = [];

  return {
    pushEvent(ev) {
      if (!ev || typeof ev !== 'object') return;
      if (prov === 'gemini') {
        const parts = ev.candidates?.[0]?.content?.parts || [];
        parts.forEach((p, idx) => {
          if (p?.functionCall?.name) {
            finalized.push({
              id: p.functionCall.id || `gem-${Date.now()}-${finalized.length}-${idx}`,
              name: String(p.functionCall.name),
              args: parseToolCallArguments(p.functionCall.args)
            });
          }
        });
      } else if (prov === 'anthropic') {
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          anthropicBlocks.set(ev.index, {
            id: ev.content_block.id || `anth-${Date.now()}-${ev.index}`,
            name: String(ev.content_block.name || ''),
            rawArgs: ''
          });
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta') {
          const b = anthropicBlocks.get(ev.index);
          if (b) b.rawArgs += String(ev.delta.partial_json || '');
        } else if (ev.type === 'content_block_stop' && anthropicBlocks.has(ev.index)) {
          const b = anthropicBlocks.get(ev.index);
          anthropicBlocks.delete(ev.index);
          if (b.name) {
            finalized.push({ id: b.id, name: b.name, args: parseToolCallArguments(b.rawArgs) });
          }
        }
      } else {
        const deltaCalls = ev.choices?.[0]?.delta?.tool_calls;
        if (Array.isArray(deltaCalls)) {
          for (const tc of deltaCalls) {
            const idx = tc.index ?? 0;
            let entry = openaiByIndex.get(idx);
            if (!entry) {
              entry = { id: tc.id || `oai-${Date.now()}-${idx}`, name: '', rawArgs: '' };
              openaiByIndex.set(idx, entry);
            }
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.name += tc.function.name;
            if (tc.function?.arguments) entry.rawArgs += tc.function.arguments;
          }
        }
      }
    },
    flush() {
      const out = [...finalized];
      for (const entry of openaiByIndex.values()) {
        if (entry.name) {
          out.push({ id: entry.id, name: entry.name, args: parseToolCallArguments(entry.rawArgs) });
        }
      }
      for (const b of anthropicBlocks.values()) {
        if (b.name) {
          out.push({ id: b.id, name: b.name, args: parseToolCallArguments(b.rawArgs) });
        }
      }
      return out;
    }
  };
}

let lastRoutedLabel = '';
export function getLastRoutedLabel() { return lastRoutedLabel; }
export function setLastRoutedLabel(val) { lastRoutedLabel = String(val || ''); }

export function clearProviderDiscoveryCache(p) {
  for (const k of [...discoveredModelsCache.keys()]) {
    if (k.startsWith(`${p}:`)) discoveredModelsCache.delete(k);
  }
}

export function buildDotSystemPrompt(dot) {
  const mems = (state.memories[dot.id] || []).map(x => `- ${x}`).join('\n');
  const docs = (state.knowledgeDocs[dot.id] || []).map(d => `### Documento: ${d.name}\n${d.content.slice(0, 6000)}`).join('\n\n');
  const team = state.dots.filter(d => d.id !== dot.id).map(d => `- @${d.handle || d.name} (${d.name} · ${d.role}): ${d.system.slice(0, 140)}`).join('\n');
  const spaceBlock = buildActiveSpacePromptBlock();
  const autonomy = getDotAutonomy(dot);

  // Prefijo de sistema inmutable (CacheAligner: sin timestamps volátiles arriba para maximizar prompt caching)
  return `${dot.system}

Tu identidad actual: @${dot.handle || dot.name} (${dot.name} · ${dot.role} · autonomía: ${autonomy}).
Compañeros disponibles en tu equipo de Dots:
${team || '- (ningún otro Dot creado todavía)'}
${spaceBlock ? `\n${spaceBlock}` : ''}
${mems ? `\nMemoria persistente guardada:\n${mems}` : ''}
${docs ? `\nBase de conocimiento fija:\n${docs}` : ''}

Trabajo en equipo y Computadora del Dot:
- Tenés tu propia Computadora con sandbox JS aislado (run_js), Navegador web (browse_url) y acceso al Space colaborativo (space_list_pages, space_read_page, space_write_page).
- Si la tarea requiere la especialidad de un compañero (por ejemplo programación/HTML con @Builder, investigación/análisis con @Scout, o cualquier otro Dot), delegala usando la herramienta nativa ask_dot (o fallback [[ASK_DOT: NombreDot | Instrucción]]).
- Usá preferentemente las herramientas nativas (Function Calling). Si tu modelo no soporta tool calling nativo, usá etiquetas exactas: [[SAVE_MEMORY: ...]], [[CALC: ...]], [[NOTIFY: Título | Mensaje]], [[CLIPBOARD: ...]], [[FETCH_URL: https://...]], [[ASK_DOT: NombreDot | Instrucción]], [[TASK_PLAN: paso 1 | paso 2]]${getLocalDirHandle() || virtualFolderFiles.size ? ', [[FS_LIST]], [[FS_READ: archivo]], [[FS_WRITE: archivo | contenido]]' : ''}.
${typeof window !== 'undefined' && window.MisDotsVault ? `\n${window.MisDotsVault.getPromptBlock()}` : ''}`;
}

export function formatMessageForGemini(m) {
  const parts = [];
  (m.attachments || []).forEach(a => {
    if (a.kind === 'text') parts.push({ text: `Archivo "${a.name}":\n\`\`\`\n${a.text}\n\`\`\`` });
    else if (a.data) parts.push({ inlineData: { mimeType: a.mime || 'application/octet-stream', data: a.data } });
  });
  if (m.content) parts.push({ text: String(m.content) });
  if (!parts.length) parts.push({ text: ' ' });
  return { role: m.role === 'assistant' ? 'model' : 'user', parts };
}

export function formatMessageForOpenAI(m) {
  if (!(m.attachments && m.attachments.length)) {
    return { role: m.role, content: String(m.content || '') };
  }
  const content = [];
  m.attachments.forEach(a => {
    if (a.kind === 'text') {
      content.push({ type: 'text', text: `Archivo "${a.name}":\n\`\`\`\n${a.text}\n\`\`\`` });
    } else if (a.kind === 'image' && a.data) {
      content.push({ type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.data}` } });
    } else {
      content.push({ type: 'text', text: `[Archivo adjunto no textual: "${a.name}" (${a.mime || 'binario'})]` });
    }
  });
  if (m.content) content.push({ type: 'text', text: String(m.content) });
  if (!content.length) content.push({ type: 'text', text: ' ' });
  return { role: m.role, content };
}

export function formatMessagesForAnthropic(messages) {
  const formatted = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const blocks = [];
    (m.attachments || []).forEach(a => {
      if (a.kind === 'text') {
        blocks.push({ type: 'text', text: `Archivo "${a.name}":\n\`\`\`\n${a.text}\n\`\`\`` });
      } else if (a.kind === 'image' && a.data && /^image\/(jpeg|png|gif|webp)$/i.test(a.mime || '')) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: a.mime, data: a.data }
        });
      } else {
        blocks.push({ type: 'text', text: `[Archivo adjunto: "${a.name}" (${a.mime || 'binario'})]` });
      }
    });
    if (m.content) blocks.push({ type: 'text', text: String(m.content) });
    if (!blocks.length) blocks.push({ type: 'text', text: ' ' });

    const prev = formatted[formatted.length - 1];
    if (prev && prev.role === role) {
      prev.content = [...prev.content, ...blocks];
    } else {
      formatted.push({ role, content: blocks });
    }
  }
  return formatted;
}

export function compactConversationForModel(messages) {
  return (Array.isArray(messages) ? messages : []).map(m => {
    let content = String(m?.content || '');
    if (m?.role === 'assistant' && /```[\s\S]*?```/.test(content)) {
      content = content.replace(/```[\s\S]*?```/g, '[Artefacto de código previo omitido del contexto; sigue disponible en la Computadora.]');
    }
    if (content.length > 6000) {
      content = `${content.slice(0, 4200)}\n[…contenido previo compactado…]\n${content.slice(-1200)}`;
    }
    return { ...m, content };
  });
}

function requestHasCredentials(url, options) {
  if (/[?&](?:key|api_key|token|access_token)=/i.test(String(url || ''))) return true;
  const hdrs = options?.headers || {};
  for (const [k, v] of Object.entries(hdrs)) {
    if (!v) continue;
    if (/^(authorization|x-goog-api-key|x-api-key|api-key|x-subscription-token)$/i.test(k)) {
      return true;
    }
  }
  return false;
}

export async function fetchWithCorsFallback(url, options = {}, prov = '') {
  const customProxy = normalizeProxyBase(state.cfg.corsProxyUrl);
  const corsBridgeEnabled = state.cfg.corsBridge !== false;
  const isCorsSensitive = Boolean(PROVIDERS[prov]?.corsSensitive);
  const isBrowserOrigin = typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:');

  // Para proveedores con bloqueo CORS conocido (NVIDIA, GLM, Kimi, Qwen), usar el Worker propio primero
  if (corsBridgeEnabled && customProxy && isCorsSensitive && isBrowserOrigin) {
    try {
      return await fetch(buildProxyUrl(customProxy, url), options);
    } catch (proxyErr) {
      if (proxyErr.name === 'AbortError') throw proxyErr;
      try {
        return await fetch(url, options);
      } catch {
        throw new Error(`No se pudo conectar al Proxy CORS (${customProxy}): ${proxyErr.message || 'error de red'}`);
      }
    }
  }

  try {
    return await fetch(url, options);
  } catch (directErr) {
    if (directErr.name === 'AbortError') throw directErr;
    if (!corsBridgeEnabled) {
      throw new Error(`Bloqueo CORS o error de red en ${PROVIDERS[prov]?.short || 'servidor'} (Puente CORS desactivado)`);
    }

    if (customProxy) {
      try {
        return await fetch(buildProxyUrl(customProxy, url), options);
      } catch (proxyErr) {
        if (proxyErr.name === 'AbortError') throw proxyErr;
        throw new Error(`Proxy CORS propio (${customProxy}) inaccesible: ${proxyErr.message || 'error de red'}`);
      }
    }

    // Seguridad: NUNCA enviar peticiones autenticadas (Bearer, x-goog-api-key, x-api-key, ?key=) a proxies públicos de terceros
    const method = (options?.method || 'GET').toUpperCase();
    const hasCreds = requestHasCredentials(url, options);
    if (!hasCreds && method === 'GET') {
      const proxies = [
        `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
        `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}`
      ];
      for (const proxyUrl of proxies) {
        try {
          const res = await fetch(proxyUrl, options);
          if (res && res.status !== 403 && res.status !== 502 && res.status !== 401) return res;
        } catch (pErr) {
          if (pErr.name === 'AbortError') throw pErr;
        }
      }
    }

    const provLabel = PROVIDERS[prov]?.short || 'este proveedor';
    throw new Error(`Bloqueo CORS o error de red en ${provLabel}. Configurá tu Proxy / Cloudflare Worker propio en la Bóveda de APIs (botón "Copiar worker.js").`);
  }
}

export async function discoverProviderModels(prov, base, key) {
  const cleanBase = normalizeApiBase(base, PROVIDERS[prov].base);
  const cacheKey = `${prov}:${cleanBase}:${key.slice(0, 12)}`;
  if (discoveredModelsCache.has(cacheKey)) return discoveredModelsCache.get(cacheKey);

  let models = [];
  try {
    if (prov === 'gemini') {
      const modelsUrl = `${cleanBase}/models`;
      const res = await fetchWithCorsFallback(modelsUrl, {
        method: 'GET',
        headers: key ? { 'x-goog-api-key': key } : {}
      }, prov);
      if (res.ok) {
        const j = await res.json();
        const allGen = (j.models || [])
          .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map(m => String(m.name || '').replace(/^models\//, ''))
          .filter(name => name && !/embedding|imagen|veo|aqa|tts|whisper|audio|robotics|computer-use|learnlm|lyria/i.test(name));
        const modern = allGen.filter(name => !isObsoleteGeminiModel(name));
        models = modern.length ? modern : allGen;
      }
    } else if (prov !== 'anthropic') {
      const primaryModelsUrl = buildOpenAiUrl(cleanBase, 'models', prov);
      const rootModelsUrl = `${cleanBase.replace(/\/v\d+(beta\d*|alpha\d*)?$/i, '')}/models`;
      const urlsToTry = primaryModelsUrl === rootModelsUrl ? [primaryModelsUrl] : [primaryModelsUrl, rootModelsUrl];
      for (const modelsUrl of urlsToTry) {
        try {
          let res = await fetchWithCorsFallback(modelsUrl, {
            method: 'GET',
            headers: key ? { 'Authorization': `Bearer ${key}` } : {}
          }, prov);
          if (!res.ok && key) {
            res = await fetchWithCorsFallback(modelsUrl, { method: 'GET' }, prov);
          }
          if (res.ok) {
            const j = await res.json();
            const arr = Array.isArray(j.data)
              ? j.data
              : (Array.isArray(j.models)
                ? j.models
                : (Array.isArray(j.available_models) ? j.available_models : (Array.isArray(j) ? j : [])));
            models = arr
              .map(m => typeof m === 'string' ? m : (m.id || m.model || m.name || m.slug || ''))
              .filter(name => name && !isInvalidAutoOrPlaceholderModel(name) && !/embedding|whisper|tts|dall-e|moderation|rerank/i.test(name));
            if (models.length) break;
          }
        } catch {}
      }
    }
  } catch {}

  if (models.length) discoveredModelsCache.set(cacheKey, models);
  return models;
}

export function rankGatewayFreeModels(models) {
  const valid = (models || []).filter(m => m && !isInvalidAutoOrPlaceholderModel(m));
  const explicitFree = valid.filter(m => /:free$|\bfree\b/i.test(m));
  const openOrLight = valid.filter(m => !explicitFree.includes(m) && !/\b(opus|o1|o3|gpt-5|gpt-4\.5|405b)\b/i.test(m));
  const rest = valid.filter(m => !explicitFree.includes(m) && !openOrLight.includes(m));
  return [...explicitFree, ...openOrLight, ...rest];
}

export async function pickNextFreeModel(prov, base, key, triedSet, configuredFreeList = []) {
  const list = sanitizeFreeModelsList(configuredFreeList, prov);
  if (prov === 'xkiro') {
    const discovered = await discoverProviderModels(prov, base, key);
    if (discovered.length) {
      const discoveredSet = new Set(discovered);
      const matchedConfigured = list.filter(m => discoveredSet.has(m) && !triedSet.has(m));
      if (matchedConfigured.length) return matchedConfigured[0];
      const rankedDiscovered = rankGatewayFreeModels(discovered).filter(m => !triedSet.has(m));
      if (rankedDiscovered.length) return rankedDiscovered[0];
    }
  }

  for (const m of list) {
    if (!triedSet.has(m)) return m;
  }

  if (prov !== 'anthropic') {
    const discovered = await discoverProviderModels(prov, base, key);
    const validDiscovered = discovered.filter(m => !isInvalidAutoOrPlaceholderModel(m) && !triedSet.has(m));
    let candidates = validDiscovered;
    if (prov === 'openrouter') {
      candidates = validDiscovered.filter(m => /:free$/i.test(m));
    } else if (prov === 'gemini') {
      const modern = validDiscovered.filter(m => !isObsoleteGeminiModel(m));
      const flash = modern.filter(m => /flash/i.test(m));
      candidates = flash.length ? flash : modern;
    } else {
      candidates = rankGatewayFreeModels(validDiscovered);
    }
    if (candidates.length) return candidates[0];
  }
  return '';
}

export async function callSingleProviderStream(dot, messages, reply, onProgress, creds, opts = {}) {
  const signal = opts.signal;
  const prov = creds.provider;
  const base = normalizeApiBase(creds.base, PROVIDERS[prov].base);
  if (typeof location !== 'undefined' && location.protocol === 'https:' && /^http:\/\/(localhost|127\.0\.0\.1)/i.test(base)) {
    throw new Error('URL http://localhost bloqueada desde HTTPS');
  }

  const routingMode = opts.routingModeOverride || state.cfg.routingMode || 'auto';
  const triedModels = new Set(opts.triedModels || []);
  const freeList = sanitizeFreeModelsList(creds.freeModels || getProviderFreeModels(prov), prov);
  let firstValidFree = freeList.find(m => !triedModels.has(m)) || freeList[0] || PROVIDERS[prov].defaultFreeModel;

  if (prov === 'xkiro' && routingMode !== 'manual' && !opts.overrideModel) {
    const livePick = await pickNextFreeModel(prov, base, creds.key, triedModels, freeList);
    if (livePick) firstValidFree = livePick;
  }

  let model = opts.overrideModel || ((routingMode === 'manual' && prov === state.cfg.provider && dot.model?.trim())
    ? dot.model.trim()
    : creds.model);

  if (!opts.overrideModel) {
    if (routingMode !== 'manual' || isInvalidAutoOrPlaceholderModel(model)) {
      model = firstValidFree;
    } else if (prov === 'gemini' && isObsoleteGeminiModel(model)) {
      model = firstValidFree;
    }
  } else if (isInvalidAutoOrPlaceholderModel(model)) {
    model = firstValidFree;
  }

  creds.model = model;
  triedModels.add(model);

  const spiderBridge = window.MisDotsVault?.spider;
  if (spiderBridge) spiderBridge.setActiveProvider(prov, model);
  const budgetSnap = spiderBridge ? spiderBridge.getBudget(prov) : null;
  const ultraSaveMode = Boolean(budgetSnap?.ultraSaveMode);

  const baseSysPrompt = buildDotSystemPrompt(dot);
  const dotTemp = Number.isFinite(Number(dot?.temp)) ? Number(dot.temp) : null;
  const lightGraphNodes = (opts.step === 0 || opts.step === undefined) && opts.enableTools !== false && spiderBridge?.getLightNodes
    ? spiderBridge.getLightNodes()
    : [];
  const assembled = spiderBridge
    ? spiderBridge.assembleTurn({
        staticSystemPrefix: baseSysPrompt,
        userQuery: '',
        graphNodes: lightGraphNodes,
        recentTurns: compactConversationForModel(messages),
        providerTier: creds.effort === 'heavy' ? 'heavy' : 'fast',
        ultraSaveMode,
        temperatureOverride: dotTemp
      })
    : {
        system: baseSysPrompt,
        messages: compactConversationForModel(messages),
        max_tokens: creds.effort === 'heavy' ? 8192 : 2048,
        temperature: dotTemp ?? 0.5,
        metrics: { estimatedTokensSaved: 0 }
      };

  const sysPrompt = assembled.system;
  const effectiveMessages = assembled.messages.length ? assembled.messages : messages;
  const temp = Number(assembled.temperature ?? 0.5);
  const maxTokensOut = Number(assembled.max_tokens ?? 4096);
  const useStream = !opts.noStream;
  const enableNativeTools = opts.enableTools !== false && !opts.disableNativeTools;
  const toolDefs = enableNativeTools
    ? getActiveToolDefinitions({
        hasFolder: Boolean(getLocalDirHandle() || virtualFolderFiles.size),
        hasVault: Boolean(typeof window !== 'undefined' && window.MisDotsVault)
      })
    : [];
  const inputCharsTotal = sysPrompt.length + effectiveMessages.reduce((acc, m) => acc + String(m.content || '').length, 0);
  let capturedUsage = null;

  let url, headers, body;
  if (prov === 'gemini') {
    const action = useStream ? 'streamGenerateContent?alt=sse' : 'generateContent';
    url = `${base}/models/${encodeURIComponent(model)}:${action}`;
    headers = { 'Content-Type': 'application/json', 'x-goog-api-key': creds.key };
    body = {
      contents: effectiveMessages.map(formatMessageForGemini),
      systemInstruction: { parts: [{ text: sysPrompt }] },
      generationConfig: { temperature: temp, maxOutputTokens: maxTokensOut }
    };
    const geminiTools = [];
    if (toolDefs.length) geminiTools.push({ functionDeclarations: toGeminiFunctionDeclarations(toolDefs) });
    if (state.cfg.webSearch && !opts.disableWebSearch) geminiTools.push({ google_search: {} });
    if (geminiTools.length) body.tools = geminiTools;
  } else if (prov === 'anthropic') {
    url = `${base}/v1/messages`;
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': creds.key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    body = {
      model,
      max_tokens: maxTokensOut,
      temperature: Math.min(1, Math.max(0, temp)),
      system: sysPrompt,
      stream: useStream,
      messages: formatMessagesForAnthropic(effectiveMessages)
    };
    if (toolDefs.length) body.tools = toAnthropicTools(toolDefs);
  } else {
    url = buildOpenAiUrl(base, 'chat/completions', prov);
    headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${creds.key}` };
    if (prov === 'openrouter') {
      headers['HTTP-Referer'] = location.origin;
      headers['X-Title'] = 'Mis Dots Studio';
    }
    body = {
      model,
      max_tokens: maxTokensOut,
      temperature: temp,
      stream: useStream,
      messages: [{ role: 'system', content: sysPrompt }, ...effectiveMessages.map(formatMessageForOpenAI)]
    };
    if (toolDefs.length) {
      body.tools = toOpenAITools(toolDefs);
      body.tool_choice = 'auto';
    }
  }

  const res = await fetchWithCorsFallback(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal
  }, prov);

  if (!res.ok) {
    let detail = '';
    try {
      const rawTxt = await res.text();
      try {
        const j = JSON.parse(rawTxt);
        detail = j.error?.message || j.message || j.detail || JSON.stringify(j).slice(0, 200);
      } catch {
        detail = rawTxt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
      }
    } catch {}
    detail = sanitizeErrorText(detail, creds.key);

    const isModelMissing = res.status === 404 || /model.*not.*exist|not found|unknown model|no longer available|not supported for generateContent/i.test(detail);

    if (prov === 'gemini' && (res.status === 400 || res.status === 404) && state.cfg.webSearch && !opts.disableWebSearch && !/no longer available/i.test(detail)) {
      return callSingleProviderStream(dot, messages, reply, onProgress, creds, {
        ...opts,
        disableWebSearch: true,
        overrideModel: model,
        triedModels: [...triedModels]
      });
    }

    // Fallback transparente si el modelo/gateway no soporta Function Calling nativo (vuelve a etiquetas [[TAG]])
    if (enableNativeTools && (res.status === 400 || res.status === 422) && /tool|function|schema|unsupported|not support/i.test(detail)) {
      return callSingleProviderStream(dot, messages, reply, onProgress, creds, {
        ...opts,
        disableNativeTools: true,
        overrideModel: model,
        triedModels: [...triedModels]
      });
    }

    const shouldRotateFree = res.status === 403 || res.status === 429 || res.status === 402 || isModelMissing;
    const maxFreeAttempts = Math.min(Math.max(freeList.length + 4, 6), 10);
    if (shouldRotateFree && triedModels.size < maxFreeAttempts) {
      const nextFree = await pickNextFreeModel(prov, base, creds.key, triedModels, freeList);
      if (nextFree) {
        creds.model = nextFree;
        if (reply && Array.isArray(reply.tools)) {
          const tag = `Rotación (${res.status}) → ${nextFree}`;
          if (!reply.tools.includes(tag)) reply.tools.push(tag);
          onProgress();
        }
        return callSingleProviderStream(dot, messages, reply, onProgress, creds, {
          ...opts,
          disableWebSearch: prov === 'gemini' ? true : opts.disableWebSearch,
          overrideModel: nextFree,
          triedModels: [...triedModels]
        });
      }
    }

    throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!Array.isArray(reply.toolCalls)) reply.toolCalls = [];

  if (!useStream || contentType.includes('application/json') || !res.body) {
    const json = await res.json();
    if (prov === 'gemini') {
      if (json.usageMetadata) capturedUsage = json.usageMetadata;
      const parts = json.candidates?.[0]?.content?.parts || [];
      reply.content += parts.map(p => (p.text && !p.thought ? p.text : '')).join('');
    } else if (prov === 'anthropic') {
      if (json.usage) capturedUsage = json.usage;
      reply.content += (json.content || []).map(c => c.text || '').join('');
    } else {
      if (json.usage) capturedUsage = json.usage;
      reply.content += json.choices?.[0]?.message?.content || '';
    }
    const nativeCalls = extractNativeToolCallsFromJson(prov, json);
    if (nativeCalls.length) reply.toolCalls.push(...nativeCalls);
    if (spiderBridge) {
      spiderBridge.recordTurn({
        provider: prov,
        model,
        usage: capturedUsage,
        inputChars: inputCharsTotal,
        outputChars: reply.content.length,
        tokensSavedBySpider: assembled.metrics?.estimatedTokensSaved || 0
      });
    }
    onProgress();
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const toolAcc = createStreamToolAccumulator(prov);
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx).replace(/^\r?\n\r?\n/, '');
      const data = block.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') continue;
      let ev;
      try { ev = JSON.parse(data); } catch { continue; }

      toolAcc.pushEvent(ev);

      if (prov === 'gemini') {
        if (ev.error) throw new Error(ev.error.message || 'Error Gemini');
        if (ev.usageMetadata) capturedUsage = ev.usageMetadata;
        const parts = ev.candidates?.[0]?.content?.parts || [];
        parts.forEach(p => { if (p.text && !p.thought) reply.content += p.text; });
      } else if (prov === 'anthropic') {
        if (ev.usage) capturedUsage = ev.usage;
        if (ev.type === 'content_block_delta' && ev.delta?.text) reply.content += ev.delta.text;
        else if (ev.type === 'error') throw new Error(ev.error?.message || 'Error Anthropic');
      } else {
        if (ev.usage) capturedUsage = ev.usage;
        const delta = ev.choices?.[0]?.delta;
        if (delta?.content) reply.content += delta.content;
        if (ev.error) throw new Error(ev.error.message || 'Error proveedor');
      }
      onProgress();
    }
  }

  const streamedCalls = toolAcc.flush();
  if (streamedCalls.length) reply.toolCalls.push(...streamedCalls);

  if (spiderBridge && (reply.content.trim() || reply.toolCalls.length)) {
    spiderBridge.recordTurn({
      provider: prov,
      model,
      usage: capturedUsage,
      inputChars: inputCharsTotal,
      outputChars: reply.content.length,
      tokensSavedBySpider: assembled.metrics?.estimatedTokensSaved || 0
    });
  }

  if (!reply.content.trim() && !reply.toolCalls.length && !opts.noStream) {
    return callSingleProviderStream(dot, messages, reply, onProgress, creds, {
      ...opts,
      noStream: true,
      overrideModel: model,
      triedModels: [...triedModels]
    });
  }
}

export async function callModelWithFailover(dot, messages, reply, onProgress, step = 0, opts = {}) {
  const effort = assessTaskEffort(dot, messages, step);
  const candidates = state.cfg.autoFailover !== false
    ? getConfiguredProviders(effort)
    : getConfiguredProviders(effort).slice(0, 1);

  if (!candidates.length) {
    throw new Error('No hay claves API configuradas.');
  }

  const errorLog = [];
  for (let i = 0; i < candidates.length; i++) {
    const creds = candidates[i];
    const label = PROVIDERS[creds.provider]?.short || creds.provider;
    try {
      if (i > 0) {
        reply.content = '';
        reply.toolCalls = [];
        const tag = `Auto-Failover → ${label} (${creds.model})`;
        if (!reply.tools.includes(tag)) reply.tools.push(tag);
        onProgress();
      }
      await callSingleProviderStream(dot, messages, reply, onProgress, creds, { signal: opts.signal, step });
      providerCooldowns.delete(creds.provider);
      const suffix = state.cfg.routingMode === 'manual' ? '' : ' (Auto)';
      lastRoutedLabel = `${label} · ${creds.model}${suffix}`;
      return;
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      errorLog.push(`• **${label}** (\`${creds.model}\`): ${sanitizeErrorText(err.message, creds.key)}`);
      providerCooldowns.set(creds.provider, Date.now() + 2 * 60 * 1000);
    }
  }
  throw new Error(`Ningún proveedor pudo responder (${errorLog.length} probado${errorLog.length === 1 ? '' : 's'}):\n\n${errorLog.join('\n')}`);
}
