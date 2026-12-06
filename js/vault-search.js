/**
 * vault-search.js — Índice liviano en RAM para búsqueda instantánea (<= 15 ms) sobre miles
 * de conectores y skills sin modelos de embeddings pesados.
 * Guarda SOLO metadatos mínimos (id, name, category, tags, summary) y carga esquemas
 * completos desde IndexedDB exclusivamente bajo demanda.
 */

import { STORES, getRecord, scanLightMetadata } from './vault-db.js';

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._:-]+/g, ' ')
    .trim();
}

function tokenize(str) {
  const norm = normalizeText(str);
  if (!norm) return [];
  return norm.split(/\s+/).filter(t => t.length >= 2);
}

export class VaultSearchIndex {
  constructor() {
    this.entries = [];        // Metadatos livianos: { id, type, name, category, tags, summary, ... }
    this.tokenMap = new Map(); // token -> Array<{ idx, weight }>
    this.prefix3Map = new Map(); // first 3 chars -> Array<token>
    this.ready = false;
  }

  /**
   * Construye el índice invertido en memoria a partir de metadatos livianos.
   */
  buildFromLightRecords(records) {
    this.entries = [];
    this.tokenMap.clear();
    this.prefix3Map.clear();

    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const entry = {
        id: r.id,
        type: r.type,
        title: r.title || r.name || r.id,
        name: r.name || r.title || r.id,
        provider: r.provider || '',
        category: r.category || '',
        tags: Array.isArray(r.tags) ? r.tags : [],
        summary: r.summary || r.description || '',
        links: Array.isArray(r.links) ? r.links : (Array.isArray(r.requiredConnectors) ? r.requiredConnectors : []),
        transport: r.transport || '',
        authRef: r.authRef || '',
        authFlow: r.authFlow || '',
        scopes: r.scopes || '',
        consequentialHint: Boolean(r.consequentialHint),
        _normName: normalizeText(r.name || r.title || r.id),
        _normId: normalizeText(r.id)
      };
      const idx = this.entries.push(entry) - 1;

      const weights = new Map();
      const addTokens = (text, w) => {
        for (const tok of tokenize(text)) {
          weights.set(tok, Math.max(weights.get(tok) || 0, w));
        }
      };

      addTokens(entry.id, 4.5);
      addTokens(entry.name, 4.0);
      addTokens(entry.tags.join(' '), 3.2);
      addTokens(entry.category, 2.5);
      addTokens(entry.provider, 2.5);
      addTokens(entry.summary, 1.5);

      for (const [tok, weight] of weights.entries()) {
        let bucket = this.tokenMap.get(tok);
        if (!bucket) {
          bucket = [];
          this.tokenMap.set(tok, bucket);
          if (tok.length >= 3) {
            const p3 = tok.slice(0, 3);
            let pList = this.prefix3Map.get(p3);
            if (!pList) {
              pList = [];
              this.prefix3Map.set(p3, pList);
            }
            pList.push(tok);
          }
        }
        bucket.push({ idx, weight });
      }
    }
    this.ready = true;
    return this.entries.length;
  }

  async rebuildFromDB() {
    const { connectors, skills } = await scanLightMetadata();
    return this.buildFromLightRecords([...connectors, ...skills]);
  }

  /**
   * Búsqueda síncrona en RAM (<= 15 ms incluso con miles de ítems).
   * Devuelve solo metadatos livianos rankeados.
   */
  searchLight({ query = '', type = 'all', limit = 5 } = {}) {
    const maxItems = Math.max(1, Math.min(Number(limit) || 5, 20));
    const qTokens = tokenize(query);
    const normQuery = normalizeText(query);

    if (!qTokens.length) {
      return this.entries
        .filter(e => type === 'all' || e.type === type)
        .slice(0, maxItems)
        .map(this._stripInternal);
    }

    const scores = new Map(); // idx -> score
    const totalDocs = Math.max(1, this.entries.length);

    for (const qTok of qTokens) {
      // 1) Coincidencia exacta en índice invertido (O(1) lookup)
      const exactBucket = this.tokenMap.get(qTok);
      if (exactBucket) {
        const idf = Math.log(1 + totalDocs / (1 + exactBucket.length));
        for (let i = 0; i < exactBucket.length; i++) {
          const { idx, weight } = exactBucket[i];
          scores.set(idx, (scores.get(idx) || 0) + weight * (1 + idf));
        }
      }
      // 2) Coincidencia por prefijo O(1) usando índice de 3 caracteres (ej. "gith" -> "github")
      if (qTok.length >= 3) {
        const candidates = this.prefix3Map.get(qTok.slice(0, 3));
        if (candidates) {
          for (let c = 0; c < candidates.length; c++) {
            const tok = candidates[c];
            if (tok !== qTok && tok.startsWith(qTok)) {
              const bucket = this.tokenMap.get(tok);
              for (let i = 0; i < bucket.length; i++) {
                const { idx, weight } = bucket[i];
                scores.set(idx, (scores.get(idx) || 0) + weight * 0.75);
              }
            }
          }
        }
      }
    }

    const ranked = [];
    for (const [idx, baseScore] of scores.entries()) {
      const e = this.entries[idx];
      if (type !== 'all' && e.type !== type) continue;
      let bonus = 0;
      if (e._normId === normQuery || e._normName === normQuery) bonus += 12;
      else if (e._normName.includes(normQuery)) bonus += 4;
      ranked.push({ entry: e, score: baseScore + bonus });
    }

    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, maxItems).map(r => this._stripInternal(r.entry));
  }

  /**
   * Meta-herramienta `search_vault`: busca en RAM y carga SOLO los registros completos
   * de los top-N resultados desde IndexedDB (sin inflar el contexto inicial).
   */
  async searchHydrated({ query = '', type = 'all', limit = 5 } = {}) {
    if (!this.ready) await this.rebuildFromDB();
    const t0 = performance.now();
    const hits = this.searchLight({ query, type, limit });
    const results = await Promise.all(hits.map(async hit => {
      const store = hit.type === 'skill' ? STORES.SKILLS : STORES.CONNECTORS;
      const full = await getRecord(store, hit.id);
      if (!full) return hit;
      if (hit.type === 'connector') {
        return {
          type: 'connector',
          id: full.id,
          name: full.name,
          provider: full.provider,
          category: full.category,
          summary: full.summary,
          transport: full.transport,
          method: full.method,
          consequentialHint: full.consequentialHint,
          inputSchema: full.inputSchema
        };
      }
      return {
        type: 'skill',
        id: full.id,
        title: full.title,
        category: full.category,
        description: full.description,
        requiredConnectors: full.requiredConnectors,
        hint: `Usa load_skill({ skill_id: "${full.id}" }) para cargar el procedimiento completo.`
      };
    }));
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
    return { query, type, count: results.length, elapsedMs, results };
  }

  /**
   * Devuelve una vista ligera de nodos para el crawler de grafo SPIDER-CORE
   * sin hidratar payloads completos en RAM.
   */
  getLightNodes(limit = 0) {
    const src = limit > 0 ? this.entries.slice(0, limit) : this.entries;
    return src.map(e => this._stripInternal(e));
  }

  _stripInternal(e) {
    return {
      id: e.id,
      type: e.type,
      title: e.title || e.name,
      name: e.name,
      provider: e.provider,
      category: e.category,
      tags: e.tags,
      summary: e.summary,
      links: e.links || [],
      transport: e.transport,
      authRef: e.authRef,
      authFlow: e.authFlow,
      scopes: e.scopes,
      consequentialHint: e.consequentialHint
    };
  }
}

export const vaultSearch = new VaultSearchIndex();
