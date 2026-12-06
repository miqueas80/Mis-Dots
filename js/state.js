/**
 * state.js — Estado centralizado, configuración de proveedores, IndexedDB y utilidades puras.
 */

import { buildDotAvatarDataUri, defaultAppearanceForDot, sanitizeHandle } from './dot-avatar.js';

export const $ = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);

export const uid = () =>
  (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 8));

export const esc = s =>
  String(s || '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

export const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    short: 'Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    defaultFreeModel: 'gemini-2.5-flash',
    freeModels: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'],
    model: 'gemini-2.5-flash'
  },
  openrouter: {
    label: 'OpenRouter',
    short: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    defaultFreeModel: 'meta-llama/llama-3.3-70b-instruct:free',
    freeModels: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'google/gemma-3-27b-it:free',
      'qwen/qwen3-coder:free',
      'mistralai/mistral-small-3.1-24b-instruct:free',
      'deepseek/deepseek-r1-0528:free'
    ],
    model: 'meta-llama/llama-3.3-70b-instruct:free'
  },
  groq: {
    label: 'Groq (Ultra rápido)',
    short: 'Groq',
    base: 'https://api.groq.com/openai/v1',
    defaultFreeModel: 'llama-3.3-70b-versatile',
    freeModels: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'],
    model: 'llama-3.3-70b-versatile'
  },
  xkiro: {
    label: 'xKiro Gateway',
    short: 'xKiro',
    base: 'https://nexus-xkiro-gateway.proyectomj11.workers.dev/v1',
    defaultFreeModel: 'deepseek/deepseek-r1-0528:free',
    freeModels: [
      'deepseek/deepseek-r1-0528:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen3-coder:free',
      'google/gemma-3-27b-it:free',
      'mistralai/mistral-small-3.1-24b-instruct:free',
      'glm-4-flash',
      'deepseek-chat',
      'qwen-turbo',
      'llama-3.3-70b-versatile',
      'gemini-2.5-flash'
    ],
    model: 'deepseek/deepseek-r1-0528:free'
  },
  nvidia: {
    label: 'NVIDIA NIM',
    short: 'NVIDIA',
    base: 'https://integrate.api.nvidia.com/v1',
    defaultFreeModel: 'meta/llama-3.3-70b-instruct',
    freeModels: ['meta/llama-3.3-70b-instruct', 'meta/llama-3.1-70b-instruct', 'qwen/qwen2.5-72b-instruct'],
    model: 'meta/llama-3.3-70b-instruct',
    corsSensitive: true
  },
  glm: {
    label: 'GLM (Zhipu AI)',
    short: 'GLM',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    defaultFreeModel: 'glm-4-flash',
    freeModels: ['glm-4-flash', 'glm-4-flashx', 'glm-4-air'],
    model: 'glm-4-flash',
    corsSensitive: true
  },
  qwen: {
    label: 'Qwen (Alibaba)',
    short: 'Qwen',
    base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultFreeModel: 'qwen-turbo',
    freeModels: ['qwen-turbo', 'qwen-plus', 'qwen2.5-72b-instruct'],
    model: 'qwen-turbo',
    corsSensitive: true
  },
  kimi: {
    label: 'Kimi (Moonshot)',
    short: 'Kimi',
    base: 'https://api.moonshot.cn/v1',
    defaultFreeModel: 'moonshot-v1-8k',
    freeModels: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    model: 'moonshot-v1-8k',
    corsSensitive: true
  },
  deepseek: {
    label: 'DeepSeek',
    short: 'DeepSeek',
    base: 'https://api.deepseek.com/v1',
    defaultFreeModel: 'deepseek-chat',
    freeModels: ['deepseek-chat', 'deepseek-reasoner'],
    model: 'deepseek-chat'
  },
  openai: {
    label: 'OpenAI / Compatible',
    short: 'OpenAI',
    base: 'https://api.openai.com/v1',
    defaultFreeModel: 'gpt-4o-mini',
    freeModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    model: 'gpt-4o-mini'
  },
  anthropic: {
    label: 'Anthropic Claude',
    short: 'Claude',
    base: 'https://api.anthropic.com',
    defaultFreeModel: 'claude-3-5-haiku-latest',
    freeModels: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
    model: 'claude-3-5-haiku-latest'
  }
};

export const OBSOLETE_GEMINI_RE = /^(models\/)?gemini-(1\.0|1\.5|2\.0)(-|$)|^(models\/)?gemini-pro(-vision)?$/i;
export const DISALLOWED_AUTO_MODEL_RE = /^(auto|openrouter\/auto)$/i;

export const DOT_COLORS = ['#f97316', '#3b82f6', '#10b981', '#a855f7', '#ffc93c', '#f43f5e', '#06b6d4'];

export const DOT_AVATARS = [
  { id: 'puppy', label: 'Cachorro', src: './assets/puppy-mascot.png', color: '#f97316' },
  { id: 'orange', label: 'Naranja', src: './assets/dots/orange.png', color: '#f97316' },
  { id: 'blue', label: 'Azul', src: './assets/dots/blue.png', color: '#3b82f6' },
  { id: 'mint', label: 'Menta', src: './assets/dots/mint.png', color: '#10b981' },
  { id: 'purple', label: 'Estrella', src: './assets/dots/purple.png', color: '#a855f7' }
];

export const DEFAULT_DOTS = [
  {
    id: 'dot-core',
    name: 'Dot',
    handle: 'dot',
    role: 'Orquestador General',
    color: '#f97316',
    avatar: './assets/dots/orange.png',
    appearance: { shape: 'orb', eyes: 'classic', accessory: 'headphones' },
    autonomy: 'balanced',
    model: '',
    temp: 0.7,
    system: 'Sos Dot, un agente autónomo ejecutivo claro, directo y resolutivo en español. Cuando te pidan apps o prototipos, generá código HTML completo y autocontenido en un bloque ```html.'
  },
  {
    id: 'dot-builder',
    name: 'Builder',
    handle: 'builder',
    role: 'Ingeniero Full-Stack',
    color: '#3b82f6',
    avatar: './assets/dots/blue.png',
    appearance: { shape: 'squircle', eyes: 'focused', accessory: 'hardhat' },
    autonomy: 'balanced',
    model: '',
    temp: 0.3,
    system: 'Sos Builder, especialista en desarrollo web, UI/UX y arquitectura de software. Siempre entregás código HTML/CSS/JS limpio, moderno y listo para ejecutar en un bloque ```html.'
  },
  {
    id: 'dot-scout',
    name: 'Scout',
    handle: 'scout',
    role: 'Investigador & Analista',
    color: '#10b981',
    avatar: './assets/dots/mint.png',
    appearance: { shape: 'blob', eyes: 'sparkle', accessory: 'cap' },
    autonomy: 'balanced',
    model: '',
    temp: 0.5,
    system: 'Sos Scout, analista e investigador. Sintetizás información compleja, comparás alternativas con tablas claras y verificás datos con precisión.'
  }
];

export const studioDb = {
  _p: null,
  open() {
    if (this._p) return this._p;
    this._p = new Promise((res, rej) => {
      const req = indexedDB.open('mis_dots_studio_v2', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('store')) {
          req.result.createObjectStore('store');
        }
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => {
        this._p = null;
        rej(req.error);
      };
    });
    return this._p;
  },
  async close() {
    if (!this._p) return;
    try {
      const d = await this._p;
      d.close();
    } catch {}
    this._p = null;
  },
  async get(k) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const q = d.transaction('store').objectStore('store').get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  },
  async set(k, v) {
    const d = await this.open();
    return new Promise((res, rej) => {
      const tx = d.transaction('store', 'readwrite');
      tx.objectStore('store').put(v, k);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  }
};

export function createDefaultState() {
  return {
    cfg: {
      provider: 'gemini',
      base: PROVIDERS.gemini.base,
      key: '',
      model: PROVIDERS.gemini.model,
      routingMode: 'auto',
      theme: 'auto',
      webSearch: true,
      autoMode: true,
      autoFailover: true,
      corsBridge: true,
      corsProxyUrl: '',
      proactiveWebhookUrl: '',
      vault: Object.fromEntries(
        Object.entries(PROVIDERS).map(([k, v]) => [k, { key: '', model: v.defaultFreeModel, base: v.base, freeModels: [...v.freeModels] }])
      )
    },
    dots: structuredClone(DEFAULT_DOTS),
    activeDotId: 'dot-core',
    spaces: [],
    activeSpaceId: 'space-main',
    threads: [
      { id: 'th-welcome', dotId: 'dot-core', spaceId: 'space-main', title: 'Workspace principal', updatedAt: Date.now(), messages: [] }
    ],
    activeThreadId: 'th-welcome',
    memories: {},
    knowledgeDocs: {},
    schedules: [],
    missions: [],
    approvals: []
  };
}

export const state = createDefaultState();

export const activeRuns = new Map();       // threadId -> { dotId, threadId, controller, replyId, phase, startedAt }
export const activeSubDots = new Map();    // dotId -> active delegated task count
export const unreadThreads = new Set();    // threadId finished while viewing another thread
export const selectedThreadIds = new Set();
export const providerCooldowns = new Map();
export const discoveredModelsCache = new Map();
export const virtualFolderFiles = new Map();

let localDirHandle = null;
export function getLocalDirHandle() { return localDirHandle; }
export function setLocalDirHandle(handle) { localDirHandle = handle; }

export function getDotAvatar(dot) {
  if (dot?.avatar === 'custom' || dot?.useCustomAvatar) {
    return buildDotAvatarDataUri(dot);
  }
  if (dot?.avatar) return dot.avatar;
  if (dot?.id === 'dot-core') return './assets/dots/orange.png';
  if (dot?.id === 'dot-builder') return './assets/dots/blue.png';
  if (dot?.id === 'dot-scout') return './assets/dots/mint.png';
  const idx = Math.max(0, (state.dots || []).findIndex(d => d.id === dot?.id));
  return DOT_AVATARS[idx % DOT_AVATARS.length].src;
}

export function isThreadBusy(threadId) {
  return activeRuns.has(threadId);
}

export function isDotBusy(dotId) {
  if ((activeSubDots.get(dotId) || 0) > 0) return true;
  for (const run of activeRuns.values()) {
    if (run.dotId === dotId) return true;
  }
  return false;
}

export function getActiveDot() {
  return state.dots.find(d => d.id === state.activeDotId) || state.dots[0];
}

export function getActiveThread() {
  let th = state.threads.find(t => t.id === state.activeThreadId);
  if (!th) {
    const dot = getActiveDot();
    th = state.threads.find(t => t.dotId === dot.id);
    if (!th) {
      th = { id: uid(), dotId: dot.id, title: 'Nueva sesión', updatedAt: Date.now(), messages: [] };
      state.threads.unshift(th);
    }
    state.activeThreadId = th.id;
  }
  return th;
}

export function isActiveThreadBusy() {
  const th = getActiveThread();
  return th ? isThreadBusy(th.id) : false;
}

export function getActiveRun() {
  const th = getActiveThread();
  return th ? activeRuns.get(th.id) : null;
}

export function formatElapsed(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - (startedAt || Date.now())) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export async function persistState() {
  try { await studioDb.set('studio_state', state); } catch {}
}

export async function getDirectoryPermission(mode = 'read', request = false) {
  if (!localDirHandle) return 'denied';
  try {
    const options = { mode };
    let permission = await localDirHandle.queryPermission(options);
    if (permission === 'prompt' && request && typeof localDirHandle.requestPermission === 'function') {
      permission = await localDirHandle.requestPermission(options);
    }
    return permission;
  } catch {
    return 'denied';
  }
}

export async function getFileHandleByPath(path, options = {}) {
  const clean = String(path || '').trim().replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..')) {
    throw new Error('Ruta de archivo inválida.');
  }
  let dir = localDirHandle;
  const createDirs = Boolean(options.create);
  for (const part of parts.slice(0, -1)) {
    dir = await dir.getDirectoryHandle(part, createDirs ? { create: true } : undefined);
  }
  return dir.getFileHandle(parts.at(-1), options);
}

export function normalizeApiBase(rawBase, fallbackBase) {
  let b = (rawBase || fallbackBase || '').trim();
  if (!b) return '';
  b = b.replace(/\/+(chat\/completions|models)\/?$/i, '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(b)) {
    b = (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(b) ? 'http://' : 'https://') + b;
  }
  return b;
}

export function normalizeProxyBase(rawProxy) {
  let p = (rawProxy || '').trim();
  if (!p) return '';
  if (!/^https?:\/\//i.test(p)) {
    p = (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(p) ? 'http://' : 'https://') + p;
  }
  return p;
}

export function buildProxyUrl(proxyBase, targetUrl) {
  const clean = normalizeProxyBase(proxyBase);
  if (!clean) return '';
  const enc = encodeURIComponent(targetUrl);
  if (clean.includes('{url}')) return clean.replace(/\{url\}/g, enc);
  if (/[?&]url=$/i.test(clean) || clean.endsWith('=')) return `${clean}${enc}`;
  if (/[?&]url$/i.test(clean)) return `${clean}=${enc}`;
  return `${clean.replace(/\/+$/, '')}/?url=${enc}`;
}

export function buildOpenAiUrl(base, endpointPath, prov = '') {
  const clean = normalizeApiBase(base, PROVIDERS[prov]?.base || '');
  const suffix = String(endpointPath || '').replace(/^\/+/, '');
  if (/\/v\d+(beta\d*|alpha\d*)?$/i.test(clean) || prov === 'glm' || prov === 'openrouter') {
    return `${clean}/${suffix}`;
  }
  return `${clean}/v1/${suffix}`;
}

export function isObsoleteGeminiModel(modelName) {
  return OBSOLETE_GEMINI_RE.test(String(modelName || '').trim());
}

export function isInvalidAutoOrPlaceholderModel(modelName) {
  const m = String(modelName || '').trim();
  return !m || DISALLOWED_AUTO_MODEL_RE.test(m);
}

export function sanitizeFreeModelsList(rawList, prov) {
  const fallback = PROVIDERS[prov]?.freeModels || [PROVIDERS[prov]?.defaultFreeModel].filter(Boolean);
  const items = Array.isArray(rawList)
    ? rawList
    : String(rawList || '').split(/[\n,;]+/);
  const clean = [];
  const seen = new Set();
  for (const raw of items) {
    const m = String(raw || '').trim();
    if (!m || DISALLOWED_AUTO_MODEL_RE.test(m)) continue;
    if (prov === 'gemini' && isObsoleteGeminiModel(m)) continue;
    if (!seen.has(m)) {
      seen.add(m);
      clean.push(m);
    }
  }
  return clean.length ? clean : [...fallback];
}

export function getProviderFreeModels(prov) {
  const entry = state.cfg.vault?.[prov];
  return sanitizeFreeModelsList(entry?.freeModels, prov);
}

export function getDefaultFreeModel(prov) {
  return getProviderFreeModels(prov)[0] || PROVIDERS[prov]?.defaultFreeModel || PROVIDERS[prov]?.model || '';
}

export function sanitizeErrorText(msg, secretKey = '') {
  let out = String(msg || 'Error desconocido');
  if (secretKey && secretKey.length > 6) {
    out = out.split(secretKey).join('***');
  }
  return out.replace(/([?&]key=)[^&\s]+/gi, '$1***');
}

export function migrateStateModels() {
  let changed = false;
  if (!state.cfg.vault) state.cfg.vault = {};
  for (const [k, info] of Object.entries(PROVIDERS)) {
    if (!state.cfg.vault[k]) {
      state.cfg.vault[k] = { key: '', model: info.defaultFreeModel, base: info.base, freeModels: [...info.freeModels] };
    } else {
      const entry = state.cfg.vault[k];
      const cleanFree = sanitizeFreeModelsList(entry.freeModels, k);
      if (!Array.isArray(entry.freeModels) || JSON.stringify(entry.freeModels) !== JSON.stringify(cleanFree)) {
        entry.freeModels = cleanFree;
        changed = true;
      }
      if (isInvalidAutoOrPlaceholderModel(entry.model) || (k === 'gemini' && isObsoleteGeminiModel(entry.model))) {
        entry.model = cleanFree[0] || info.defaultFreeModel;
        changed = true;
      }
      if (!entry.base) {
        entry.base = info.base;
        changed = true;
      } else {
        const norm = normalizeApiBase(entry.base, info.base);
        if (norm !== entry.base) {
          entry.base = norm;
          changed = true;
        }
      }
    }
  }

  // Corregir migración vieja donde OpenAI tenía el modelo de Groq (llama-3.3-70b-versatile) con base api.openai.com
  if (state.cfg.vault.openai && /api\.openai\.com/i.test(state.cfg.vault.openai.base || '')) {
    if (state.cfg.vault.openai.model === 'llama-3.3-70b-versatile') {
      state.cfg.vault.openai.model = PROVIDERS.openai.defaultFreeModel;
      changed = true;
    }
    if (state.cfg.vault.openai.freeModels?.[0] === 'llama-3.3-70b-versatile') {
      state.cfg.vault.openai.freeModels = [...PROVIDERS.openai.freeModels];
      changed = true;
    }
  }

  if (isInvalidAutoOrPlaceholderModel(state.cfg.model) || (state.cfg.provider === 'gemini' && isObsoleteGeminiModel(state.cfg.model))) {
    state.cfg.model = getDefaultFreeModel(state.cfg.provider);
    changed = true;
  }

  if (state.cfg.vault.xkiro && Array.isArray(state.cfg.vault.xkiro.freeModels)) {
    const onlyOldClaude = state.cfg.vault.xkiro.freeModels.every(m => /^claude-(haiku-4\.5|3-5-haiku|sonnet-4)$/i.test(m));
    if (onlyOldClaude) {
      state.cfg.vault.xkiro.freeModels = [...PROVIDERS.xkiro.freeModels];
      if (/^claude-(haiku-4\.5|3-5-haiku|sonnet-4)$/i.test(state.cfg.vault.xkiro.model || '')) {
        state.cfg.vault.xkiro.model = PROVIDERS.xkiro.defaultFreeModel;
      }
      changed = true;
    }
  }

  if (state.cfg.vault.xkiro && /^http:\/\/localhost:8000(\/v1)?$/i.test(state.cfg.vault.xkiro.base || '')) {
    state.cfg.vault.xkiro.base = PROVIDERS.xkiro.base;
    changed = true;
  }
  if (state.cfg.provider === 'xkiro' && /^http:\/\/localhost:8000(\/v1)?$/i.test(state.cfg.base || '')) {
    state.cfg.base = PROVIDERS.xkiro.base;
    changed = true;
  }

  if (Array.isArray(state.dots)) {
    state.dots.forEach((d, idx) => {
      if (!d) return;
      if (isObsoleteGeminiModel(d.model) || DISALLOWED_AUTO_MODEL_RE.test(String(d.model || '').trim())) {
        d.model = '';
        changed = true;
      }
      if (!d.handle) {
        d.handle = sanitizeHandle(d.name, `dot-${idx + 1}`);
        changed = true;
      }
      if (!d.autonomy) {
        d.autonomy = 'balanced';
        changed = true;
      }
      if (!d.appearance) {
        d.appearance = defaultAppearanceForDot(d);
        changed = true;
      }
      if (!d.avatar) {
        d.avatar = d.id === 'dot-core'
          ? './assets/dots/orange.png'
          : (d.id === 'dot-builder'
            ? './assets/dots/blue.png'
            : (d.id === 'dot-scout'
              ? './assets/dots/mint.png'
              : DOT_AVATARS[idx % DOT_AVATARS.length].src));
        changed = true;
      }
    });
  }
  return changed;
}

export function exportStudioBackup({ includeKeys = false } = {}) {
  const copy = structuredClone(state);
  if (!includeKeys && copy.cfg) {
    copy.cfg.key = '';
    if (copy.cfg.vault) {
      for (const entry of Object.values(copy.cfg.vault)) {
        if (entry && typeof entry === 'object') entry.key = '';
      }
    }
  }
  return {
    format: 'mis-dots-studio-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    includeKeys: Boolean(includeKeys),
    state: copy
  };
}

export async function importStudioBackup(rawPayload) {
  const payload = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
  const incoming = payload?.state || payload;
  if (!incoming || !Array.isArray(incoming.dots) || !incoming.dots.length) {
    throw new Error('Archivo de respaldo inválido (falta la lista de Dots).');
  }
  const keepVault = structuredClone(state.cfg.vault || {});
  const keepKey = state.cfg.key || '';
  Object.assign(state, incoming);
  if (!payload?.includeKeys) {
    state.cfg = state.cfg || {};
    state.cfg.key = keepKey;
    state.cfg.vault = Object.assign({}, state.cfg.vault || {}, keepVault);
  }
  migrateStateModels();
  await persistState();
  return {
    dots: state.dots.length,
    spaces: (state.spaces || []).length,
    missions: (state.missions || []).length,
    threads: (state.threads || []).length
  };
}

export function assessTaskEffort(dot, messages, step = 0) {
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const text = String(lastUser?.content || '');
  const hasHeavyAtts = (lastUser?.attachments || []).length > 0;
  const isCodeOrApp = /(html|app|aplicaci[oó]n|c[oó]digo|script|program|arquitectura|analiz|investig|refactor|error|debug|diseñ|tablero|base de datos|api|webhook|github|notion)/i.test(text);
  const isLong = text.length > 260 || messages.length > 8;
  const isBuilder = dot.id === 'dot-builder' || /ingenier|arquitect|dev|code/i.test(dot.role || '');

  if (step > 0 || hasHeavyAtts || isCodeOrApp || isLong || isBuilder) {
    return 'heavy';
  }
  return 'fast';
}

export function getConfiguredProviders(effort = 'fast') {
  const vault = state.cfg.vault || {};
  const now = Date.now();
  const list = [];
  const primary = state.cfg.provider;
  const otherKeys = Object.keys(PROVIDERS).filter(p => p !== primary);
  const healthy = [primary, ...otherKeys].filter(p => (providerCooldowns.get(p) || 0) <= now);
  const cooling = [primary, ...otherKeys].filter(p => (providerCooldowns.get(p) || 0) > now);
  const order = [...healthy, ...cooling];

  for (const p of order) {
    const entry = vault[p];
    if (entry && entry.key && entry.key.trim()) {
      const freeModels = getProviderFreeModels(p);
      const defaultFree = freeModels[0] || PROVIDERS[p].defaultFreeModel;
      const manualCandidate = (entry.model || '').trim();
      const chosenModel = (state.cfg.routingMode === 'manual' && !isInvalidAutoOrPlaceholderModel(manualCandidate))
        ? manualCandidate
        : defaultFree;
      list.push({
        provider: p,
        key: entry.key.trim(),
        model: chosenModel,
        freeModels,
        base: normalizeApiBase(entry.base, PROVIDERS[p].base),
        effort
      });
    }
  }
  if (!list.length && state.cfg.key && state.cfg.key.trim()) {
    const freeModels = getProviderFreeModels(primary);
    const defaultFree = freeModels[0] || PROVIDERS[primary].defaultFreeModel;
    const manualCandidate = (state.cfg.model || '').trim();
    list.push({
      provider: primary,
      key: state.cfg.key.trim(),
      model: (state.cfg.routingMode === 'manual' && !isInvalidAutoOrPlaceholderModel(manualCandidate)) ? manualCandidate : defaultFree,
      freeModels,
      base: normalizeApiBase(state.cfg.base, PROVIDERS[primary].base),
      effort
    });
  }
  return list;
}

function deleteIndexedDbAsync(name) {
  return new Promise(resolve => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function resetAllData() {
  if (!confirm('¿Seguro que querés borrar todos los Dots, conversaciones, memorias, claves API y credenciales locales? Esta acción no se puede deshacer.')) {
    return;
  }
  for (const run of activeRuns.values()) {
    try { run.controller.abort(); } catch {}
  }
  activeRuns.clear();
  await studioDb.close();
  if (window.MisDotsVault?.closeDB) {
    await window.MisDotsVault.closeDB();
  }
  await Promise.all([
    deleteIndexedDbAsync('mis_dots_studio_v2'),
    deleteIndexedDbAsync('mis_dots_vault_v1')
  ]);
  try {
    localStorage.removeItem('mis_dots_catalog_version');
    localStorage.removeItem('mis_dots_spider_budget_v1');
  } catch {}
  location.reload();
}
