/**
 * vault-db.js — Persistencia local-first en IndexedDB para la Bóveda de Conectores y Skills.
 * Tres stores dedicados: connectors_vault, skills_vault, credentials_vault.
 * Importación por lotes (chunked) sin bloquear el hilo principal (pensado para 8 GB RAM / móviles).
 */

const DB_NAME = 'mis_dots_vault_v1';
const DB_VERSION = 2;
const CCR_MAX_ENTRIES = 50;

export const STORES = Object.freeze({
  CONNECTORS: 'connectors_vault',
  SKILLS: 'skills_vault',
  CREDENTIALS: 'credentials_vault',
  CCR_CACHE: 'ccr_cache'
});

let dbPromise = null;

export function openVaultDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.CONNECTORS)) {
        const s = db.createObjectStore(STORES.CONNECTORS, { keyPath: 'id' });
        s.createIndex('category', 'category', { unique: false });
        s.createIndex('provider', 'provider', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.SKILLS)) {
        const s = db.createObjectStore(STORES.SKILLS, { keyPath: 'id' });
        s.createIndex('category', 'category', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.CREDENTIALS)) {
        db.createObjectStore(STORES.CREDENTIALS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.CCR_CACHE)) {
        const ccr = db.createObjectStore(STORES.CCR_CACHE, { keyPath: 'id' });
        ccr.createIndex('lastAccess', 'lastAccess', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export async function closeVaultDB() {
  if (!dbPromise) return;
  try {
    const db = await dbPromise;
    db.close();
  } catch {}
  dbPromise = null;
}

export async function purgeLegacyDummyRecords() {
  const db = await openVaultDB();
  let removed = 0;
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORES.CONNECTORS, STORES.SKILLS], 'readwrite');
    const cReq = tx.objectStore(STORES.CONNECTORS).openCursor();
    cReq.onsuccess = e => {
      const cur = e.target.result;
      if (!cur) return;
      if (/^conn_\d+$/.test(cur.value?.id || '') && /example\.org/i.test(cur.value?.endpoint || '')) {
        cur.delete();
        removed++;
      }
      cur.continue();
    };
    const sReq = tx.objectStore(STORES.SKILLS).openCursor();
    sReq.onsuccess = e => {
      const cur = e.target.result;
      if (!cur) return;
      if (/^skill_\d+$/.test(cur.value?.id || '')) {
        cur.delete();
        removed++;
      }
      cur.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return removed;
}

function txRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción abortada'));
  });
}

export function normalizeConnector(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Soporta formato nativo Mis-Dots y definiciones MCP (name + description + inputSchema)
  const id = String(raw.id || raw.name || '').trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-');
  if (!id) return null;
  const transport = ['http', 'mcp-streamable', 'proxy'].includes(raw.transport)
    ? raw.transport
    : (raw.mcpServer || raw.jsonrpc ? 'mcp-streamable' : 'http');
  const method = String(raw.method || (transport === 'mcp-streamable' ? 'POST' : 'GET')).toUpperCase();
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map(t => String(t).trim()).filter(Boolean)
    : String(raw.tags || '').split(/[,\s]+/).map(t => t.trim()).filter(Boolean);

  return {
    id,
    name: String(raw.name || id).trim(),
    provider: String(raw.provider || raw.server || 'custom').trim(),
    category: String(raw.category || 'general').trim(),
    summary: String(raw.summary || raw.description || '').trim().slice(0, 180),
    tags,
    transport,
    endpoint: String(raw.endpoint || raw.url || raw.mcpServer || '').trim(),
    mcpToolName: String(raw.mcpToolName || raw.toolName || raw.name || id).trim(),
    method,
    headers: raw.headers && typeof raw.headers === 'object' ? raw.headers : {},
    authRef: String(raw.authRef || '').trim(),
    authFlow: String(raw.authFlow || '').trim(),
    authScheme: String(raw.authScheme || '').trim().toLowerCase(),
    authHeaderName: String(raw.authHeaderName || '').trim(),
    scopes: String(raw.scopes || '').trim(),
    inputSchema: raw.inputSchema && typeof raw.inputSchema === 'object'
      ? raw.inputSchema
      : { type: 'object', properties: {}, required: [] },
    consequentialHint: Boolean(
      raw.consequentialHint ?? (
        /^(POST|PUT|PATCH|DELETE)$/i.test(method) &&
        /delete|remove|send|pay|transfer|publish|deploy|drop|create_issue|write/i.test(`${id} ${raw.summary || raw.description || ''}`)
      )
    ),
    updatedAt: Date.now()
  };
}

export function normalizeSkill(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.title || raw.name || '').trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-');
  if (!id) return null;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map(t => String(t).trim()).filter(Boolean)
    : String(raw.tags || '').split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
  const triggers = Array.isArray(raw.triggers)
    ? raw.triggers.map(t => String(t).trim()).filter(Boolean)
    : [];
  const requiredConnectors = Array.isArray(raw.requiredConnectors)
    ? raw.requiredConnectors.map(c => String(c).trim()).filter(Boolean)
    : [];
  const steps = Array.isArray(raw.steps)
    ? raw.steps.map(s => String(s).trim()).filter(Boolean)
    : [];

  return {
    id,
    title: String(raw.title || raw.name || id).trim(),
    category: String(raw.category || 'workflow').trim(),
    description: String(raw.description || raw.summary || '').trim().slice(0, 220),
    tags,
    triggers,
    instructions: String(raw.instructions || raw.prompt || '').trim(),
    requiredConnectors,
    steps,
    updatedAt: Date.now()
  };
}

export function normalizeCredential(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-');
  if (!id) return null;
  return {
    id,
    label: String(raw.label || id).trim(),
    scheme: String(raw.scheme || 'bearer').trim().toLowerCase(), // bearer | header | query | basic
    headerName: String(raw.headerName || 'Authorization').trim(),
    queryParam: String(raw.queryParam || 'api_key').trim(),
    token: String(raw.token || '').trim(),
    proxyUrl: String(raw.proxyUrl || '').trim(),
    expires_at: raw.expires_at ? Number(raw.expires_at) : 0,
    updatedAt: Date.now()
  };
}

export async function getRecord(storeName, id) {
  const db = await openVaultDB();
  const tx = db.transaction(storeName, 'readonly');
  return txRequest(tx.objectStore(storeName).get(id));
}

export async function putRecord(storeName, record) {
  const db = await openVaultDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(record);
  await txDone(tx);
  return record;
}

export async function deleteRecord(storeName, id) {
  const db = await openVaultDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(id);
  await txDone(tx);
}

export async function listAllCredentials() {
  const db = await openVaultDB();
  const tx = db.transaction(STORES.CREDENTIALS, 'readonly');
  return txRequest(tx.objectStore(STORES.CREDENTIALS).getAll());
}

/**
 * Almacenamiento LRU en IndexedDB para Compresión Reversible (ccr_cache, tope 50 entradas).
 */
export async function putCCRRecord(record) {
  const db = await openVaultDB();
  const entry = {
    id: String(record.id),
    label: String(record.label || ''),
    text: String(record.text || ''),
    length: Number(record.length || String(record.text || '').length),
    createdAt: Number(record.createdAt || Date.now()),
    lastAccess: Date.now()
  };
  const tx = db.transaction(STORES.CCR_CACHE, 'readwrite');
  const store = tx.objectStore(STORES.CCR_CACHE);
  store.put(entry);
  await txDone(tx);

  // Limpieza LRU automática si supera CCR_MAX_ENTRIES (50)
  const countTx = db.transaction(STORES.CCR_CACHE, 'readwrite');
  const cStore = countTx.objectStore(STORES.CCR_CACHE);
  const total = await txRequest(cStore.count());
  if (total > CCR_MAX_ENTRIES) {
    let toRemove = total - CCR_MAX_ENTRIES;
    const idx = cStore.index('lastAccess');
    await new Promise((resolve, reject) => {
      const curReq = idx.openCursor();
      curReq.onsuccess = e => {
        const cur = e.target.result;
        if (!cur || toRemove <= 0) return resolve();
        cur.delete();
        toRemove -= 1;
        cur.continue();
      };
      curReq.onerror = () => reject(curReq.error);
    });
  }
  await txDone(countTx);
  return entry;
}

export async function getCCRRecord(id) {
  const db = await openVaultDB();
  const tx = db.transaction(STORES.CCR_CACHE, 'readwrite');
  const store = tx.objectStore(STORES.CCR_CACHE);
  const rec = await txRequest(store.get(id));
  if (rec) {
    rec.lastAccess = Date.now();
    store.put(rec);
  }
  await txDone(tx);
  return rec || null;
}

/**
 * Lee SOLO metadatos mínimos mediante cursor para construir el índice liviano en RAM
 * sin cargar `inputSchema`, `instructions`, ni `steps` completos en memoria.
 */
export async function scanLightMetadata() {
  const db = await openVaultDB();
  const connectors = [];
  const skills = [];

  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORES.CONNECTORS, STORES.SKILLS], 'readonly');
    const cReq = tx.objectStore(STORES.CONNECTORS).openCursor();
    cReq.onsuccess = e => {
      const cur = e.target.result;
      if (!cur) return;
      const v = cur.value;
      connectors.push({
        id: v.id,
        type: 'connector',
        title: v.name,
        name: v.name,
        provider: v.provider,
        category: v.category,
        tags: v.tags || [],
        summary: v.summary || '',
        links: Array.isArray(v.links) ? v.links : [],
        transport: v.transport,
        authRef: v.authRef || '',
        authFlow: v.authFlow || '',
        scopes: v.scopes || '',
        consequentialHint: Boolean(v.consequentialHint)
      });
      cur.continue();
    };

    const sReq = tx.objectStore(STORES.SKILLS).openCursor();
    sReq.onsuccess = e => {
      const cur = e.target.result;
      if (!cur) return;
      const v = cur.value;
      skills.push({
        id: v.id,
        type: 'skill',
        title: v.title,
        name: v.title,
        category: v.category || 'workflow',
        tags: [...(v.tags || []), ...(v.triggers || [])],
        summary: v.description || '',
        links: Array.isArray(v.requiredConnectors) ? v.requiredConnectors : []
      });
      cur.continue();
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { connectors, skills };
}

export async function getVaultCounts() {
  const db = await openVaultDB();
  const tx = db.transaction([STORES.CONNECTORS, STORES.SKILLS, STORES.CREDENTIALS], 'readonly');
  const [connectors, skills, credentials] = await Promise.all([
    txRequest(tx.objectStore(STORES.CONNECTORS).count()),
    txRequest(tx.objectStore(STORES.SKILLS).count()),
    txRequest(tx.objectStore(STORES.CREDENTIALS).count())
  ]);
  return { connectors, skills, credentials };
}

/**
 * Importador por lotes no bloqueante (cediendo control al event loop cada `chunkSize` ítems).
 * Acepta:
 *  - { connectors: [...], skills: [...], credentials?: [...] }
 *  - Manifiesto MCP { server, endpoint, tools: [...] }
 *  - Array directo de conectores o skills
 */
export async function importCatalogBatch(payload, { chunkSize = 150, onProgress = null } = {}) {
  const rawConnectors = [];
  const rawSkills = [];
  const rawCredentials = [];

  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (item && (item.instructions || item.steps || item.triggers)) rawSkills.push(item);
      else rawConnectors.push(item);
    }
  } else if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.connectors)) rawConnectors.push(...payload.connectors);
    if (Array.isArray(payload.skills)) rawSkills.push(...payload.skills);
    if (Array.isArray(payload.credentials)) rawCredentials.push(...payload.credentials);
    // Compatibilidad con manifiestos MCP ({ tools: [...], endpoint / mcpServer })
    if (Array.isArray(payload.tools)) {
      const baseEndpoint = payload.endpoint || payload.mcpServer || '';
      const serverName = payload.server || payload.name || 'mcp';
      const authRef = payload.authRef || '';
      for (const tool of payload.tools) {
        rawConnectors.push({
          ...tool,
          id: tool.id || `${serverName}:${tool.name}`,
          provider: tool.provider || serverName,
          category: tool.category || payload.category || 'mcp',
          transport: tool.transport || 'mcp-streamable',
          endpoint: tool.endpoint || baseEndpoint,
          mcpToolName: tool.name,
          authRef: tool.authRef || authRef
        });
      }
    }
  }

  const connectors = rawConnectors.map(normalizeConnector).filter(Boolean);
  const skills = rawSkills.map(normalizeSkill).filter(Boolean);
  const credentials = rawCredentials.map(normalizeCredential).filter(Boolean);

  const total = connectors.length + skills.length + credentials.length;
  let processed = 0;

  const writeChunked = async (storeName, items) => {
    const db = await openVaultDB();
    for (let i = 0; i < items.length; i += chunkSize) {
      const slice = items.slice(i, i + chunkSize);
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of slice) store.put(item);
      await txDone(tx);
      processed += slice.length;
      if (onProgress) onProgress({ processed, total });
      // Ceder el hilo principal para mantener 60 FPS en equipos modestos
      await new Promise(r => setTimeout(r, 0));
    }
  };

  await writeChunked(STORES.CONNECTORS, connectors);
  await writeChunked(STORES.SKILLS, skills);
  await writeChunked(STORES.CREDENTIALS, credentials);

  return {
    importedConnectors: connectors.length,
    importedSkills: skills.length,
    importedCredentials: credentials.length,
    total
  };
}

export const STARTER_CATALOG = {
  connectors: [
    {
      id: 'github-list-public-repos',
      name: 'GitHub: Listar repositorios públicos',
      provider: 'github',
      category: 'desarrollo',
      summary: 'Lista repositorios públicos recientes de un usuario de GitHub.',
      tags: ['github', 'git', 'repos', 'codigo'],
      transport: 'http',
      endpoint: 'https://api.github.com/users/{username}/repos?sort=updated&per_page={limit}',
      method: 'GET',
      inputSchema: {
        type: 'object',
        properties: {
          username: { type: 'string', description: 'Usuario de GitHub (ej. miqueas80)' },
          limit: { type: 'number', description: 'Cantidad máxima (1-30)', default: 10 }
        },
        required: ['username']
      },
      consequentialHint: false
    },
    {
      id: 'github-create-issue',
      name: 'GitHub: Crear Issue',
      provider: 'github',
      category: 'desarrollo',
      summary: 'Crea un nuevo issue en un repositorio de GitHub (requiere authRef github).',
      tags: ['github', 'issue', 'bug', 'ticket'],
      transport: 'http',
      endpoint: 'https://api.github.com/repos/{owner}/{repo}/issues',
      method: 'POST',
      authRef: 'github',
      inputSchema: {
        type: 'object',
        properties: {
          owner: { type: 'string', description: 'Propietario del repositorio' },
          repo: { type: 'string', description: 'Nombre del repositorio' },
          title: { type: 'string', description: 'Título del issue' },
          body: { type: 'string', description: 'Descripción en Markdown' }
        },
        required: ['owner', 'repo', 'title']
      },
      consequentialHint: true
    },
    {
      id: 'open-meteo-weather',
      name: 'Open-Meteo: Clima actual',
      provider: 'open-meteo',
      category: 'utilidades',
      summary: 'Consulta temperatura y viento actual por latitud y longitud sin API key.',
      tags: ['clima', 'tiempo', 'weather', 'meteo'],
      transport: 'http',
      endpoint: 'https://api.open-meteo.com/v1/forecast?latitude={latitude}&longitude={longitude}&current_weather=true',
      method: 'GET',
      inputSchema: {
        type: 'object',
        properties: {
          latitude: { type: 'number', description: 'Latitud decimal (ej. -34.6037)' },
          longitude: { type: 'number', description: 'Longitud decimal (ej. -58.3816)' }
        },
        required: ['latitude', 'longitude']
      },
      consequentialHint: false
    },
    {
      id: 'wikipedia-summary',
      name: 'Wikipedia: Resumen rápido',
      provider: 'wikipedia',
      category: 'investigacion',
      summary: 'Obtiene el resumen enciclopédico de un tema en español desde Wikipedia.',
      tags: ['wikipedia', 'investigacion', 'resumen', 'enciclopedia'],
      transport: 'http',
      endpoint: 'https://es.wikipedia.org/api/rest_v1/page/summary/{topic}',
      method: 'GET',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Título o tema a consultar' }
        },
        required: ['topic']
      },
      consequentialHint: false
    },
    {
      id: 'google_classroom_courses',
      name: 'Google Classroom — Listar Cursos',
      provider: 'google',
      category: 'educacion',
      summary: 'Lista tus cursos activos en Google Classroom.',
      tags: ['google', 'classroom', 'cursos', 'clases', 'educacion'],
      transport: 'http',
      endpoint: 'https://classroom.googleapis.com/v1/courses?courseStates=ACTIVE',
      method: 'GET',
      authFlow: 'google-oauth',
      authRef: 'google_oauth_token',
      scopes: 'https://www.googleapis.com/auth/classroom.courses.readonly https://www.googleapis.com/auth/classroom.coursework.me.readonly',
      inputSchema: { type: 'object', properties: {}, required: [] },
      consequentialHint: false
    },
    {
      id: 'google_classroom_coursework',
      name: 'Google Classroom — Tareas de un Curso',
      provider: 'google',
      category: 'educacion',
      summary: 'Lista las tareas y entregas de un curso de Google Classroom por courseId.',
      tags: ['google', 'classroom', 'tareas', 'coursework', 'educacion'],
      transport: 'http',
      endpoint: 'https://classroom.googleapis.com/v1/courses/{courseId}/courseWork',
      method: 'GET',
      authFlow: 'google-oauth',
      authRef: 'google_oauth_token',
      scopes: 'https://www.googleapis.com/auth/classroom.courses.readonly https://www.googleapis.com/auth/classroom.coursework.me.readonly',
      inputSchema: {
        type: 'object',
        properties: {
          courseId: { type: 'string', description: 'ID del curso obtenido con google_classroom_courses' }
        },
        required: ['courseId']
      },
      consequentialHint: false
    },
    {
      id: 'google_drive_search',
      name: 'Google Drive — Buscar Archivos',
      provider: 'google',
      category: 'productividad',
      summary: 'Busca archivos en tu Google Drive (solo lectura).',
      tags: ['google', 'drive', 'archivos', 'documentos', 'productividad'],
      transport: 'http',
      endpoint: 'https://www.googleapis.com/drive/v3/files?pageSize={pageSize}&fields=files(id,name,mimeType,modifiedTime,webViewLink)',
      method: 'GET',
      authFlow: 'google-oauth',
      authRef: 'google_oauth_token',
      scopes: 'https://www.googleapis.com/auth/drive.readonly',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: 'Filtro opcional de Drive (ej. name contains \'informe\')', default: '' },
          pageSize: { type: 'number', description: 'Cantidad máxima de resultados (1-50)', default: 15 }
        },
        required: []
      },
      consequentialHint: false
    },
    {
      id: 'google_calendar_events',
      name: 'Google Calendar — Próximos Eventos',
      provider: 'google',
      category: 'productividad',
      summary: 'Consulta los próximos eventos de tu calendario principal de Google.',
      tags: ['google', 'calendar', 'calendario', 'eventos', 'agenda', 'reuniones'],
      transport: 'http',
      endpoint: 'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults={maxResults}&singleEvents=true&orderBy=startTime',
      method: 'GET',
      authFlow: 'google-oauth',
      authRef: 'google_oauth_token',
      scopes: 'https://www.googleapis.com/auth/calendar.readonly',
      inputSchema: {
        type: 'object',
        properties: {
          maxResults: { type: 'number', description: 'Cantidad máxima de eventos (1-50)', default: 10 },
          timeMin: { type: 'string', description: 'Fecha/hora ISO inicial (por defecto ahora)', default: '' }
        },
        required: []
      },
      consequentialHint: false
    },
    {
      id: 'notion_search_pages',
      name: 'Notion: Buscar páginas y bases de datos',
      provider: 'notion',
      category: 'productividad',
      summary: 'Busca páginas en tu workspace de Notion (usá query vacía "" para listar páginas destino disponibles).',
      tags: ['notion', 'docs', 'notas', 'buscar', 'productividad'],
      transport: 'proxy',
      endpoint: 'https://api.notion.com/v1/search',
      method: 'POST',
      headers: { 'Notion-Version': '2022-06-28' },
      authRef: 'notion',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Texto a buscar (o "" para listar páginas disponibles)', default: '' }
        },
        required: []
      },
      consequentialHint: false
    },
    {
      id: 'notion_create_page',
      name: 'Notion: Crear página',
      provider: 'notion',
      category: 'productividad',
      summary: 'Crea una página en Notion con título y contenido plano (usa parent_page_id o notion_default_parent_id).',
      tags: ['notion', 'crear', 'pagina', 'brief', 'notas', 'productividad'],
      transport: 'proxy',
      endpoint: 'https://api.notion.com/v1/pages',
      method: 'POST',
      headers: { 'Notion-Version': '2022-06-28' },
      authRef: 'notion',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título de la página' },
          content: { type: 'string', description: 'Texto del cuerpo que se insertará como párrafo en Notion' },
          parent_page_id: { type: 'string', description: 'ID de la página padre en Notion (opcional si hay notion_default_parent_id)' }
        },
        required: ['title']
      },
      consequentialHint: true
    },
    {
      id: 'webhook-post-event',
      name: 'Webhook: Enviar evento JSON',
      provider: 'webhook',
      category: 'automatizacion',
      summary: 'Envía un payload JSON a un webhook remoto (acción externa consecuente).',
      tags: ['webhook', 'n8n', 'zapier', 'make', 'automatizacion'],
      transport: 'proxy',
      endpoint: '{url}',
      method: 'POST',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL HTTPS del webhook destino' },
          event: { type: 'string', description: 'Nombre del evento' },
          payload: { type: 'object', description: 'Datos JSON a enviar' }
        },
        required: ['url', 'event']
      },
      consequentialHint: true
    }
  ],
  skills: [
    {
      id: 'skill-repo-audit',
      title: 'Auditoría rápida de repositorio GitHub',
      category: 'desarrollo',
      description: 'Inspecciona repositorios públicos y redacta un informe accionable de mejoras.',
      tags: ['github', 'auditoria', 'repos', 'codigo'],
      triggers: ['auditar repo', 'revisar github', 'analizar repositorios'],
      requiredConnectors: ['github-list-public-repos'],
      instructions: '1) Usa execute_connector con github-list-public-repos para obtener los repositorios actualizados.\n2) Clasifica por lenguaje, actividad y prioridades.\n3) Entrega una tabla clara y hasta 3 acciones concretas recomendadas.',
      steps: [
        'Consultar repositorios con github-list-public-repos',
        'Resumir stack, última actualización y estrellas',
        'Proponer 3 mejoras prioritarias'
      ]
    },
    {
      id: 'skill-research-brief',
      title: 'Síntesis ejecutiva de investigación',
      category: 'investigacion',
      description: 'Combina consultas a Wikipedia y síntesis estructurada en tabla comparativa.',
      tags: ['investigacion', 'resumen', 'brief', 'analisis'],
      triggers: ['investigar tema', 'brief ejecutivo', 'comparar conceptos'],
      requiredConnectors: ['wikipedia-summary'],
      instructions: '1) Busca y ejecuta wikipedia-summary para los conceptos clave.\n2) Contrasta pros, contras y casos de uso.\n3) Cierra con una recomendación concreta de máximo 3 líneas.',
      steps: [
        'Ejecutar wikipedia-summary sobre cada concepto clave',
        'Armar cuadro comparativo conciso',
        'Emitir recomendación final'
      ]
    },
    {
      id: 'skill_executive_brief_to_notion',
      title: 'Guardar brief ejecutivo en Notion',
      category: 'productividad',
      description: 'Detecta automáticamente la página destino en Notion y guarda un brief ejecutivo limpio sin pedir IDs manuales.',
      tags: ['notion', 'brief', 'guardar', 'resumen', 'pagina', 'productividad'],
      triggers: ['guardar en notion', 'crear pagina en notion', 'brief a notion', 'subir a notion'],
      requiredConnectors: ['notion_search_pages', 'notion_create_page'],
      instructions: '1) Si el usuario pide guardar contenido o un brief en Notion sin dar un parent_page_id, ejecuta primero execute_connector con notion_search_pages y args { "query": "" } para listar las páginas disponibles en el workspace.\n2) Selecciona el ID de la página padre más adecuada (o usa notion_default_parent_id si ya está configurado).\n3) Invoca execute_connector con notion_create_page usando argumentos planos { "title": "...", "content": "...", "parent_page_id": "..." } (nunca armes objetos anidados parent/properties manualmente).',
      steps: [
        'Ejecutar notion_search_pages con query: "" si falta parent_page_id',
        'Elegir la página padre adecuada del workspace',
        'Crear la página con notion_create_page pasando title, content y parent_page_id'
      ]
    },
    {
      id: 'skill-safe-automation',
      title: 'Automatización segura con confirmación previa',
      category: 'automatizacion',
      description: 'Prepara payloads para webhooks o issues verificando datos antes de disparar acciones externas.',
      tags: ['webhook', 'automatizacion', 'seguridad', 'confirmacion'],
      triggers: ['enviar webhook', 'disparar automatizacion', 'crear issue'],
      requiredConnectors: ['webhook-post-event', 'github-create-issue'],
      instructions: 'Antes de ejecutar cualquier conector con consequentialHint=true, resume exactamente qué destino y qué datos se enviarán, y espera la confirmación explícita del usuario.',
      steps: [
        'Validar parámetros requeridos y URL HTTPS',
        'Mostrar vista previa del payload al usuario',
        'Ejecutar el conector solo tras confirmación explícita'
      ]
    }
  ]
};

export const CATALOG_VERSION_KEY = 'mis_dots_catalog_version';

export async function ensureStarterCatalog() {
  const counts = await getVaultCounts();
  if (counts.connectors === 0 && counts.skills === 0) {
    await importCatalogBatch(STARTER_CATALOG);
    return true;
  }
  return false;
}

/**
 * Auto-hidratación en segundo plano del catálogo estático nativo (./catalog/manifest.json).
 * Compara manifest.version contra localStorage('mis_dots_catalog_version') o si la bóveda está incompleta.
 * Importa cada pack por bloques de 150 ítems sin bloquear el hilo principal.
 */
export async function hydrateNativeCatalog({
  force = false,
  manifestUrl = './catalog/manifest.json',
  chunkSize = 150,
  onProgress = null,
  fetchImpl = (...a) => fetch(...a)
} = {}) {
  const res = await fetchImpl(manifestUrl, force ? { cache: 'no-cache' } : {});
  if (!res.ok) {
    throw new Error(`No se pudo cargar ${manifestUrl} (HTTP ${res.status})`);
  }
  const manifest = await res.json();
  const targetVersion = String(manifest.version || '1.0.0');
  const packs = Array.isArray(manifest.packs) ? manifest.packs : [];

  let savedVersion = '';
  try { savedVersion = localStorage.getItem(CATALOG_VERSION_KEY) || ''; } catch {}
  const counts = await getVaultCounts();
  const needsHydration = force || savedVersion !== targetVersion || (counts.connectors < 10 && counts.skills < 10);

  if (!needsHydration || !packs.length) {
    return { hydrated: false, version: savedVersion || targetVersion, counts };
  }

  let totalConnectors = 0;
  let totalSkills = 0;
  let totalCredentials = 0;
  let allPacksOk = true;

  // Limpiar registros dummy heredados de versiones v1.x (conn_XXXX / skill_XXXX)
  try { await purgeLegacyDummyRecords(); } catch {}

  for (let i = 0; i < packs.length; i++) {
    const packUrl = packs[i];
    if (onProgress) onProgress({ stage: 'fetching', packIndex: i + 1, packCount: packs.length, packUrl });
    const pRes = await fetchImpl(packUrl, force ? { cache: 'no-cache' } : {});
    if (!pRes.ok) {
      allPacksOk = false;
      continue;
    }
    const packJson = await pRes.json();
    const batchRes = await importCatalogBatch(packJson, {
      chunkSize,
      onProgress: prog => {
        if (onProgress) {
          onProgress({
            stage: 'importing',
            packIndex: i + 1,
            packCount: packs.length,
            packUrl,
            processed: prog.processed,
            total: prog.total
          });
        }
      }
    });
    totalConnectors += batchRes.importedConnectors;
    totalSkills += batchRes.importedSkills;
    totalCredentials += batchRes.importedCredentials;
  }

  if (allPacksOk) {
    try { localStorage.setItem(CATALOG_VERSION_KEY, targetVersion); } catch {}
  }
  const finalCounts = await getVaultCounts();
  return {
    hydrated: allPacksOk,
    partial: !allPacksOk,
    version: targetVersion,
    importedConnectors: totalConnectors,
    importedSkills: totalSkills,
    importedCredentials: totalCredentials,
    counts: finalCounts
  };
}
