/**
 * spider-context-engine.js — Motor SPIDER-CORE de optimización de contexto (Vanilla JS ES Module).
 * - CacheAligner: prefijo de sistema inmutable sin timestamps volátiles arriba (maximiza prompt caching)
 * - toTOON(name, rows): serialización tabular compacta sin repetir claves JSON
 * - compressReversible(rawText, opts) + retrieveCCR(ccrId, offset, length): LRU RAM + IndexedDB ccr_cache (máx. 50)
 * - crawlGraph(query, lightNodes, opts): semillas + expansión 1-hop vía links dentro de charBudget estricto
 * - assembleTurn(...): presupuesto adaptativo por esfuerzo, providerTier y ultraSaveMode (<10% libre)
 */

const CCR_MEM_LIMIT = 50;
const ccrMemoryLRU = new Map(); // ccrId -> { id, text, length, createdAt, lastAccess }
let ccrDbAdapter = null; // { put(rec), get(id) } opcional inyectado por vault-db.js
let ccrSeq = 0;

export function registerCCRStorage(adapter) {
  ccrDbAdapter = adapter || null;
}

export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  return Math.max(0, Math.ceil(s.length / 3.8));
}

function normalizeStr(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .trim();
}

function tokenize(s) {
  const n = normalizeStr(s);
  return n ? n.split(/\s+/).filter(t => t.length >= 2) : [];
}

function escapeToonCell(val) {
  if (val === null || val === undefined) return '';
  const raw = typeof val === 'object' ? JSON.stringify(val) : String(val);
  const clean = raw.replace(/\r?\n/g, ' ').trim();
  if (clean.includes(',') || clean.includes('"')) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

/**
 * Serialización tabular TOON nativa para arrays homogéneos de objetos.
 * Formato:
 *   nombre[N]{col1,col2,...}:
 *   v1,v2,...
 */
export function toTOON(name, rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `${name || 'items'}[0]{}:`;
  }
  const objectRows = rows.filter(r => r && typeof r === 'object' && !Array.isArray(r));
  if (objectRows.length !== rows.length) {
    return `${name || 'items'}[${rows.length}]: ${rows.map(escapeToonCell).join(', ')}`;
  }

  // Recolectar columnas comunes/presentes manteniendo orden de aparición
  const colSet = new Set();
  for (const row of objectRows) {
    for (const k of Object.keys(row)) colSet.add(k);
  }
  const cols = [...colSet];
  const header = `${name || 'items'}[${objectRows.length}]{${cols.join(',')}}:`;
  const lines = objectRows.map(row => cols.map(c => escapeToonCell(row[c])).join(','));
  return `${header}\n${lines.join('\n')}`;
}

/**
 * Detecta si un valor JSON contiene un array uniforme de objetos y lo convierte a TOON.
 * Devuelve { text, savedChars, isToon }.
 */
export function trySerializeTabular(data, name = 'rows') {
  let parsed = data;
  let originalStr = '';
  if (typeof data === 'string') {
    originalStr = data;
    const trimmed = data.trim();
    if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
      return { text: data, savedChars: 0, isToon: false };
    }
    try { parsed = JSON.parse(trimmed); } catch { return { text: data, savedChars: 0, isToon: false }; }
  } else {
    originalStr = JSON.stringify(data ?? '');
  }

  // Array directo de objetos homogéneos (>= 2 filas)
  if (Array.isArray(parsed) && parsed.length >= 2 && parsed.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
    const toon = toTOON(name, parsed);
    const savedChars = Math.max(0, originalStr.length - toon.length);
    return { text: toon, savedChars, isToon: true };
  }

  // Objeto envoltorio con un array principal (ej. { courses: [...] }, { files: [...] }, { items: [...] }, { results: [...] })
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const keys = Object.keys(parsed);
    const listKey = keys.find(k =>
      Array.isArray(parsed[k]) &&
      parsed[k].length >= 2 &&
      parsed[k].every(x => x && typeof x === 'object' && !Array.isArray(x))
    );
    if (listKey) {
      const toon = toTOON(listKey, parsed[listKey]);
      const metaParts = keys
        .filter(k => k !== listKey && (typeof parsed[k] !== 'object' || parsed[k] === null))
        .map(k => `${k}=${parsed[k]}`);
      const combined = metaParts.length ? `${metaParts.join(' ')}\n${toon}` : toon;
      const savedChars = Math.max(0, originalStr.length - combined.length);
      return { text: combined, savedChars, isToon: true };
    }
  }

  return { text: originalStr, savedChars: 0, isToon: false };
}

function touchMemoryLRU(id, rec) {
  if (ccrMemoryLRU.has(id)) ccrMemoryLRU.delete(id);
  ccrMemoryLRU.set(id, { ...rec, lastAccess: Date.now() });
  while (ccrMemoryLRU.size > CCR_MEM_LIMIT) {
    const oldestKey = ccrMemoryLRU.keys().next().value;
    ccrMemoryLRU.delete(oldestKey);
  }
}

/**
 * Compresión Reversible (CCR): si rawText supera `threshold` (900–1200 chars),
 * persiste el contenido completo en RAM LRU + IndexedDB (ccr_cache, tope 50)
 * y devuelve un extracto acotado con referencia `[CCR:<id>]`.
 */
export async function compressReversible(rawText, { threshold = 1000, previewChars = 480, label = '' } = {}) {
  const full = typeof rawText === 'string' ? rawText : JSON.stringify(rawText ?? '');
  if (full.length <= threshold) {
    return { compressed: false, text: full, ccrId: null, originalLength: full.length, savedChars: 0 };
  }

  ccrSeq += 1;
  const id = `ccr_${Date.now().toString(36)}_${ccrSeq.toString(36)}`;
  const record = {
    id,
    label: String(label || '').slice(0, 60),
    text: full,
    length: full.length,
    createdAt: Date.now(),
    lastAccess: Date.now()
  };

  touchMemoryLRU(id, record);
  if (ccrDbAdapter && typeof ccrDbAdapter.put === 'function') {
    try { await ccrDbAdapter.put(record); } catch {}
  }

  const head = full.slice(0, Math.max(120, Math.min(previewChars, threshold - 120))).trimEnd();
  const summary = `${head}\n…[CCR:${id} | ${full.length} chars totales; usa [[READ_CCR: {"ccrId":"${id}","offset":${head.length},"length":1200}]] si necesitás más]`;
  const savedChars = Math.max(0, full.length - summary.length);

  return {
    compressed: true,
    text: summary,
    ccrId: id,
    originalLength: full.length,
    savedChars
  };
}

/**
 * Recupera una ventana exacta del contenido original almacenado en CCR (RAM LRU o IndexedDB).
 */
export async function retrieveCCR(ccrId, offset = 0, length = 1200) {
  const id = String(ccrId || '').trim();
  if (!id) return { ok: false, error: 'Falta ccrId' };

  let rec = ccrMemoryLRU.get(id);
  if (rec) {
    touchMemoryLRU(id, rec);
  } else if (ccrDbAdapter && typeof ccrDbAdapter.get === 'function') {
    try {
      rec = await ccrDbAdapter.get(id);
      if (rec) touchMemoryLRU(id, rec);
    } catch {}
  }

  if (!rec || typeof rec.text !== 'string') {
    return { ok: false, ccrId: id, error: `Referencia CCR "${id}" no encontrada o expirada.` };
  }

  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const len = Math.max(50, Math.min(Math.floor(Number(length) || 1200), 4000));
  const chunk = rec.text.slice(start, start + len);
  const nextOffset = start + chunk.length;
  return {
    ok: true,
    ccrId: id,
    offset: start,
    length: chunk.length,
    totalLength: rec.text.length,
    hasMore: nextOffset < rec.text.length,
    nextOffset: nextOffset < rec.text.length ? nextOffset : null,
    chunk
  };
}

/**
 * Recorrido ligero de grafo (estilo TokToken):
 * 1) Puntúa semillas por título, etiquetas y resumen.
 * 2) Expande vecinos directos 1-hop vía `links` aplicando penalización por duplicados.
 * 3) Corta estrictamente dentro de `charBudget`.
 */
export function crawlGraph(query, lightNodes = [], { maxSeeds = 4, maxHops = 1, charBudget = 1200 } = {}) {
  if (!Array.isArray(lightNodes) || !lightNodes.length || charBudget <= 0) {
    return { nodes: [], serialized: '', usedChars: 0, totalCandidates: 0 };
  }

  const qTokens = tokenize(query);
  const byId = new Map();
  for (const n of lightNodes) {
    if (n && n.id) byId.set(n.id, n);
  }

  const scored = [];
  for (const node of lightNodes) {
    if (!node || !node.id) continue;
    const title = String(node.title || node.name || node.id);
    const tags = Array.isArray(node.tags) ? node.tags.join(' ') : '';
    const summary = String(node.summary || node.description || '');

    let score = 0;
    if (!qTokens.length) {
      score = 1;
    } else {
      const nTitle = normalizeStr(title);
      const nTags = normalizeStr(tags);
      const nSummary = normalizeStr(summary);
      for (const tok of qTokens) {
        if (nTitle.includes(tok)) score += 4.2;
        if (nTags.includes(tok)) score += 3.0;
        if (nSummary.includes(tok)) score += 1.4;
      }
    }
    if (score > 0) scored.push({ node, score, hop: 0 });
  }

  scored.sort((a, b) => b.score - a.score);
  const seeds = scored.slice(0, Math.max(1, maxSeeds));

  const visited = new Map(); // id -> { node, score, hop }
  for (const s of seeds) {
    visited.set(s.node.id, s);
  }

  // Expansión 1-hop vía `links` con penalización por duplicados
  if (maxHops >= 1) {
    for (const s of seeds) {
      const links = Array.isArray(s.node.links) ? s.node.links : [];
      for (const targetId of links) {
        const neighbor = byId.get(targetId);
        if (!neighbor) continue;
        if (visited.has(targetId)) {
          // Penalización suave para evitar duplicar nodos ya elegidos
          const prev = visited.get(targetId);
          prev.score = Math.max(prev.score, prev.score * 0.98 + 0.15);
        } else {
          visited.set(targetId, { node: neighbor, score: s.score * 0.65, hop: 1 });
        }
      }
    }
  }

  const ordered = [...visited.values()].sort((a, b) => b.score - a.score);
  const selected = [];
  const rows = [];
  let usedChars = 0;
  const headerOverhead = 40;

  for (const item of ordered) {
    const n = item.node;
    const row = {
      id: n.id,
      type: n.type || 'node',
      title: String(n.title || n.name || n.id).slice(0, 60),
      summary: String(n.summary || n.description || '').slice(0, 120)
    };
    const estLineChars = `${row.id},${row.type},${row.title},${row.summary}\n`.length;
    if (selected.length > 0 && usedChars + estLineChars + headerOverhead > charBudget) {
      break;
    }
    if (selected.length === 0 && estLineChars + headerOverhead > charBudget) {
      const avail = Math.max(24, charBudget - headerOverhead - row.id.length - row.type.length - 12);
      row.summary = row.summary.slice(0, avail);
    }
    selected.push(n);
    rows.push(row);
    usedChars += estLineChars;
  }

  let serialized = rows.length ? toTOON('context_graph', rows) : '';
  if (serialized.length > charBudget) {
    serialized = serialized.slice(0, Math.max(0, charBudget - 1)) + '…';
  }

  return {
    nodes: selected,
    serialized,
    usedChars: serialized.length,
    totalCandidates: scored.length
  };
}

const TIER_PROFILES = Object.freeze({
  ultra: { charBudget: 650, maxTurns: 3, maxTokens: 512, temperature: 0.1 },
  fast: { charBudget: 1400, maxTurns: 6, maxTokens: 2048, temperature: 0.1 },
  balanced: { charBudget: 2400, maxTurns: 10, maxTokens: 4096, temperature: 0.15 },
  heavy: { charBudget: 3600, maxTurns: 14, maxTokens: 8192, temperature: 0.2 }
});

/**
 * Ensambla el turno listo para el LLM con CacheAligner:
 * - `staticSystemPrefix` permanece inmutable arriba (sin timestamps volátiles)
 * - Contexto dinámico (grafo TOON + datos tabulares) va al final como contexto de turno
 * - Ajusta presupuesto de historial, `max_tokens` y `temperature` según `providerTier` y `ultraSaveMode`
 */
export function assembleTurn({
  staticSystemPrefix = '',
  userQuery = '',
  graphNodes = [],
  tabularData = null,
  recentTurns = [],
  providerTier = 'balanced',
  ultraSaveMode = false,
  temperatureOverride = null,
  maxTokensOverride = null
} = {}) {
  const effectiveTier = ultraSaveMode ? 'ultra' : (TIER_PROFILES[providerTier] ? providerTier : 'balanced');
  const profile = TIER_PROFILES[effectiveTier];
  const resolvedTemp = (temperatureOverride !== null && temperatureOverride !== undefined && Number.isFinite(Number(temperatureOverride)))
    ? Math.max(0, Math.min(1.5, Number(temperatureOverride)))
    : profile.temperature;
  const resolvedMaxTokens = (maxTokensOverride !== null && maxTokensOverride !== undefined && Number(maxTokensOverride) > 0)
    ? Math.floor(Number(maxTokensOverride))
    : profile.maxTokens;

  // Regla inmutable de brevedad y cero relleno (alineada para prompt caching)
  const immutableRules = [
    String(staticSystemPrefix || '').trim(),
    'Reglas SPIDER-CORE: respondé de forma directa, precisa y sin relleno introductorio. Cuando recibas tablas TOON o referencias [CCR:id], usalas directamente y solo invocá [[READ_CCR: {"ccrId":"...","offset":0,"length":1200}]] si te falta información puntual.'
  ].filter(Boolean).join('\n\n');

  let savedChars = 0;
  let dynamicContextParts = [];

  // Recortar historial reciente dentro del presupuesto de turnos
  const cleanRecent = Array.isArray(recentTurns) ? recentTurns.filter(m => m && !m.error) : [];
  const trimmedTurns = cleanRecent.slice(-profile.maxTurns);
  if (cleanRecent.length > trimmedTurns.length) {
    const dropped = cleanRecent.slice(0, cleanRecent.length - trimmedTurns.length);
    savedChars += dropped.reduce((acc, m) => acc + String(m.content || '').length, 0);
  }

  const messages = trimmedTurns.map(m => ({
    role: m.role,
    content: String(m.content || ''),
    attachments: m.attachments
  }));

  const effectiveQuery = String(userQuery || '').trim()
    || (messages.length && messages[messages.length - 1].role === 'user' ? messages[messages.length - 1].content : '');

  if (Array.isArray(graphNodes) && graphNodes.length && effectiveQuery) {
    const rawGraphChars = JSON.stringify(graphNodes).length;
    const crawled = crawlGraph(effectiveQuery, graphNodes, {
      maxSeeds: ultraSaveMode ? 2 : 4,
      maxHops: 1,
      charBudget: Math.floor(profile.charBudget * 0.65)
    });
    if (crawled.serialized && crawled.totalCandidates > 0) {
      dynamicContextParts.push(crawled.serialized);
      savedChars += Math.max(0, rawGraphChars - crawled.usedChars);
    }
  }

  if (tabularData) {
    const tabRes = trySerializeTabular(tabularData, 'data');
    if (tabRes.text) {
      const budgetLeft = Math.max(200, profile.charBudget - dynamicContextParts.join('\n').length);
      const clipped = tabRes.text.length > budgetLeft ? `${tabRes.text.slice(0, budgetLeft - 1)}…` : tabRes.text;
      dynamicContextParts.push(clipped);
      savedChars += tabRes.savedChars + Math.max(0, tabRes.text.length - clipped.length);
    }
  }

  if (dynamicContextParts.length) {
    const ctxBlock = `[SPIDER_CTX]\n${dynamicContextParts.join('\n\n')}\n[/SPIDER_CTX]`;
    const lastIsSameUser = messages.length && messages[messages.length - 1].role === 'user' && (!userQuery || messages[messages.length - 1].content === userQuery);
    if (lastIsSameUser) {
      const last = messages[messages.length - 1];
      messages[messages.length - 1] = { ...last, content: `${ctxBlock}\n\n${last.content}` };
    } else if (userQuery) {
      messages.push({ role: 'user', content: `${ctxBlock}\n\n${userQuery}` });
    } else {
      messages.push({ role: 'user', content: ctxBlock });
    }
  } else if (userQuery && (!messages.length || messages[messages.length - 1].content !== userQuery)) {
    messages.push({ role: 'user', content: userQuery });
  }

  return {
    system: immutableRules,
    messages,
    max_tokens: resolvedMaxTokens,
    temperature: resolvedTemp,
    metrics: {
      tier: effectiveTier,
      ultraSaveMode: Boolean(ultraSaveMode),
      charBudget: profile.charBudget,
      savedChars,
      estimatedTokensSaved: estimateTokens(' '.repeat(savedChars)),
      estimatedInputTokens: estimateTokens(immutableRules) + messages.reduce((a, m) => a + estimateTokens(m.content), 0)
    }
  };
}
