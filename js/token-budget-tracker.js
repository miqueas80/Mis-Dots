/**
 * token-budget-tracker.js — Rastreador reactivo de presupuesto de tokens por proveedor/sesión.
 * - Presupuestos configurables persistidos en localStorage (con reinicio automático cada 24 h o manual)
 * - Usa `usage` real de la respuesta API cuando existe, o estimación local Math.ceil(chars / 3.8)
 * - Registra tokensUsed, tokensRemaining, budgetLimit, tokensSavedBySpider, activeProvider, activeModel
 * - Activa ultraSaveMode y sugiere rotación en failover cuando el disponible baja del 10 %
 * - Emite el evento personalizado `spider:budget-updated` en cada cambio
 */

const STORAGE_KEY = 'mis_dots_spider_budget_v1';
const RESET_WINDOW_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_PROVIDER_BUDGETS = Object.freeze({
  gemini: 64000,
  openrouter: 32000,
  deepseek: 48000,
  nvidia: 32000,
  qwen: 48000,
  kimi: 32000,
  glm: 48000,
  xkiro: 32000,
  openai: 32000,
  anthropic: 32000
});

export function estimateTokensFromChars(chars) {
  return Math.max(0, Math.ceil(Number(chars || 0) / 3.8));
}

export function extractTokensFromUsage(usage, fallbackChars = 0) {
  if (usage && typeof usage === 'object') {
    const total =
      Number(usage.total_tokens) ||
      Number(usage.totalTokenCount) ||
      ((Number(usage.prompt_tokens || usage.input_tokens || usage.promptTokenCount || 0)) +
       (Number(usage.completion_tokens || usage.output_tokens || usage.candidatesTokenCount || 0)));
    if (total > 0 && Number.isFinite(total)) return Math.ceil(total);
  }
  return estimateTokensFromChars(fallbackChars);
}

export function formatCompactTokens(n) {
  const v = Math.max(0, Math.round(Number(n || 0)));
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 1 : 1)}k`;
  return String(v);
}

export class TokenBudgetTracker {
  constructor(storageImpl = null) {
    this._storage = storageImpl || (typeof localStorage !== 'undefined' ? localStorage : null);
    this._listeners = new Set();
    this.state = this._load();
  }

  _defaultState() {
    return {
      activeProvider: 'gemini',
      activeModel: 'gemini-2.5-flash',
      resetAt: Date.now() + RESET_WINDOW_MS,
      budgets: { ...DEFAULT_PROVIDER_BUDGETS },
      usedByProvider: {},
      savedBySpider: 0,
      lastTurnUsed: 0,
      lastTurnSaved: 0
    };
  }

  _load() {
    const base = this._defaultState();
    if (!this._storage) return base;
    try {
      const raw = this._storage.getItem(STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return base;
      if (parsed.resetAt && Date.now() >= Number(parsed.resetAt)) {
        // Reinicio automático cada 24h manteniendo presupuestos personalizados
        return {
          ...base,
          activeProvider: parsed.activeProvider || base.activeProvider,
          activeModel: parsed.activeModel || base.activeModel,
          budgets: { ...base.budgets, ...(parsed.budgets || {}) }
        };
      }
      return {
        ...base,
        ...parsed,
        budgets: { ...base.budgets, ...(parsed.budgets || {}) },
        usedByProvider: { ...(parsed.usedByProvider || {}) }
      };
    } catch {
      return base;
    }
  }

  _persist() {
    if (!this._storage) return;
    try {
      this._storage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {}
  }

  _emit() {
    const snap = this.getSnapshot();
    for (const fn of this._listeners) {
      try { fn(snap); } catch {}
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('spider:budget-updated', { detail: snap }));
    }
    return snap;
  }

  subscribe(fn) {
    if (typeof fn === 'function') this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  setActiveProvider(provider, model = '') {
    const p = String(provider || 'gemini').trim().toLowerCase();
    const changed = this.state.activeProvider !== p || (model && this.state.activeModel !== model);
    this.state.activeProvider = p;
    if (model) this.state.activeModel = String(model);
    if (!this.state.budgets[p]) {
      this.state.budgets[p] = DEFAULT_PROVIDER_BUDGETS[p] || 32000;
    }
    if (changed) {
      this._persist();
      this._emit();
    }
    return this.getSnapshot();
  }

  setBudgetLimit(provider, newLimit) {
    const p = String(provider || this.state.activeProvider || 'gemini').trim().toLowerCase();
    const clean = Math.max(1000, Math.min(2_000_000, Math.round(Number(newLimit) || 32000)));
    this.state.budgets[p] = clean;
    this._persist();
    return this._emit();
  }

  recordTurn({
    provider = this.state.activeProvider,
    model = this.state.activeModel,
    usage = null,
    inputChars = 0,
    outputChars = 0,
    tokensSavedBySpider = 0
  } = {}) {
    const p = String(provider || this.state.activeProvider || 'gemini').trim().toLowerCase();
    if (Date.now() >= Number(this.state.resetAt || 0)) {
      this.state.usedByProvider = {};
      this.state.savedBySpider = 0;
      this.state.resetAt = Date.now() + RESET_WINDOW_MS;
    }

    const used = extractTokensFromUsage(usage, Number(inputChars || 0) + Number(outputChars || 0));
    const saved = Math.max(0, Math.round(Number(tokensSavedBySpider || 0)));

    this.state.activeProvider = p;
    if (model) this.state.activeModel = String(model);
    if (!this.state.budgets[p]) this.state.budgets[p] = DEFAULT_PROVIDER_BUDGETS[p] || 32000;
    this.state.usedByProvider[p] = (Number(this.state.usedByProvider[p]) || 0) + used;
    this.state.savedBySpider = (Number(this.state.savedBySpider) || 0) + saved;
    this.state.lastTurnUsed = used;
    this.state.lastTurnSaved = saved;

    this._persist();
    return this._emit();
  }

  recordSpiderSavings(tokensSaved = 0) {
    const s = Math.max(0, Math.round(Number(tokensSaved || 0)));
    if (!s) return this.getSnapshot();
    this.state.savedBySpider = (Number(this.state.savedBySpider) || 0) + s;
    this.state.lastTurnSaved = (Number(this.state.lastTurnSaved) || 0) + s;
    this._persist();
    return this._emit();
  }

  resetSession(provider = null) {
    if (provider) {
      const p = String(provider).trim().toLowerCase();
      this.state.usedByProvider[p] = 0;
    } else {
      this.state.usedByProvider = {};
      this.state.savedBySpider = 0;
    }
    this.state.lastTurnUsed = 0;
    this.state.lastTurnSaved = 0;
    this.state.resetAt = Date.now() + RESET_WINDOW_MS;
    this._persist();
    return this._emit();
  }

  getSnapshot(providerOverride = null) {
    const p = String(providerOverride || this.state.activeProvider || 'gemini').trim().toLowerCase();
    const budgetLimit = Number(this.state.budgets[p] || DEFAULT_PROVIDER_BUDGETS[p] || 32000);
    const tokensUsed = Number(this.state.usedByProvider[p] || 0);
    const tokensRemaining = Math.max(0, budgetLimit - tokensUsed);
    const percentRemaining = budgetLimit > 0 ? Math.max(0, Math.min(100, (tokensRemaining / budgetLimit) * 100)) : 0;
    const ultraSaveMode = percentRemaining < 10;
    const stateLevel = percentRemaining > 40 ? 'ok' : (percentRemaining >= 15 ? 'warn' : 'critical');

    return {
      activeProvider: p,
      activeModel: this.state.activeModel || '',
      budgetLimit,
      tokensUsed,
      tokensRemaining,
      percentRemaining: Math.round(percentRemaining * 10) / 10,
      tokensSavedBySpider: Number(this.state.savedBySpider || 0),
      lastTurnUsed: Number(this.state.lastTurnUsed || 0),
      lastTurnSaved: Number(this.state.lastTurnSaved || 0),
      ultraSaveMode,
      suggestFailover: ultraSaveMode,
      stateLevel,
      resetAt: this.state.resetAt
    };
  }
}

export const tokenBudgetTracker = new TokenBudgetTracker();
