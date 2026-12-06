/**
 * vault-ui.js — Interfaz modular de gestión e importación de la Bóveda de Conectores y Skills.
 * - Construcción segura del DOM (sin innerHTML inseguro con datos externos / anti-XSS)
 * - Búsqueda instantánea en RAM (<= 15 ms) con medición de latencia
 * - Importador por lotes JSON / MCP con barra de progreso no bloqueante
 * - Gestor de credentials_vault (tokens enmascarados)
 * - Diálogo nativo de confirmación explícita para acciones con consequentialHint === true
 */

import {
  STORES,
  closeVaultDB,
  ensureStarterCatalog,
  hydrateNativeCatalog,
  getVaultCounts,
  getRecord,
  putRecord,
  deleteRecord,
  listAllCredentials,
  normalizeCredential,
  importCatalogBatch
} from './vault-db.js';
import { vaultSearch } from './vault-search.js';
import { buildVaultMetaPrompt, parseMetaToolCalls, dispatchMetaTool, formatMetaToolObservation } from './agent-loop.js';
import { GOOGLE_CLIENT_ID, GOOGLE_OAUTH_AUTH_REF, GOOGLE_OAUTH_SCOPES } from './config.js';
import { assembleTurn, trySerializeTabular, compressReversible, estimateTokens } from './spider-context-engine.js';
import { tokenBudgetTracker, formatCompactTokens } from './token-budget-tracker.js';

let cachedCounts = { connectors: 0, skills: 0, credentials: 0 };
let activeTab = 'explore';
let activeFilter = 'all';
let modalEl = null;
let confirmEl = null;
let authBannerEl = null;
let prefillCredentialAuthRef = '';
let hydrationInProgress = false;
let googleConnState = { connected: false, expired: false, expiresAt: 0 };

async function refreshGoogleConnState() {
  try {
    const cred = await getRecord(STORES.CREDENTIALS, GOOGLE_OAUTH_AUTH_REF);
    const hasToken = Boolean(cred && String(cred.token || '').trim());
    const expiresAt = Number(cred?.expires_at || 0);
    const expired = Boolean(hasToken && expiresAt && Date.now() >= expiresAt - 30000);
    googleConnState = { connected: hasToken && !expired, expired, expiresAt };
  } catch {
    googleConnState = { connected: false, expired: false, expiresAt: 0 };
  }
  return googleConnState;
}

export function connectGoogleOAuth({ scopes = GOOGLE_OAUTH_SCOPES, prompt = '' } = {}) {
  return new Promise((resolve, reject) => {
    const oauth2 = typeof window !== 'undefined' ? window.google?.accounts?.oauth2 : null;
    if (!oauth2 || typeof oauth2.initTokenClient !== 'function') {
      const err = new Error('Google Identity Services aún está cargando. Verificá tu conexión y reintentá.');
      reject(err);
      return;
    }
    let settled = false;
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: scopes || GOOGLE_OAUTH_SCOPES,
      callback: async resp => {
        if (settled) return;
        settled = true;
        if (resp?.error || !resp?.access_token) {
          reject(new Error(resp?.error_description || resp?.error || 'Autorización de Google cancelada'));
          return;
        }
        const expiresAt = Date.now() + Number(resp.expires_in || 3600) * 1000;
        const record = normalizeCredential({
          id: GOOGLE_OAUTH_AUTH_REF,
          label: 'Google OAuth (Classroom, Drive, Calendar)',
          scheme: 'bearer',
          token: resp.access_token,
          expires_at: expiresAt
        });
        await putRecord(STORES.CREDENTIALS, record);
        await refreshGoogleConnState();
        cachedCounts = await getVaultCounts();
        hideAuthRequiredBanner();
        if (modalEl && modalEl.open) renderVaultModal();
        resolve({ ok: true, expires_at: expiresAt });
      },
      error_callback: err => {
        if (settled) return;
        settled = true;
        const msg = err?.type === 'popup_closed'
          ? 'Ventana de autorización cerrada por el usuario.'
          : (err?.type === 'popup_failed_to_open'
            ? 'El navegador bloqueó el popup de Google. Habilitá ventanas emergentes e intentá de nuevo.'
            : (err?.message || 'Error en la autorización de Google.'));
        reject(new Error(msg));
      }
    });
    client.requestAccessToken(prompt ? { prompt } : {});
  });
}

export async function disconnectGoogleOAuth() {
  try {
    const cred = await getRecord(STORES.CREDENTIALS, GOOGLE_OAUTH_AUTH_REF);
    if (cred?.token && window.google?.accounts?.oauth2?.revoke) {
      window.google.accounts.oauth2.revoke(cred.token, () => {});
    }
  } catch {}
  await deleteRecord(STORES.CREDENTIALS, GOOGLE_OAUTH_AUTH_REF);
  await refreshGoogleConnState();
  cachedCounts = await getVaultCounts();
  if (modalEl && modalEl.open) renderVaultModal();
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (typeof c === 'string') node.appendChild(document.createTextNode(c));
    else if (c) node.appendChild(c);
  }
  return node;
}

function scheduleIdle(fn) {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => fn(), { timeout: 2500 });
  } else {
    setTimeout(fn, 600);
  }
}

async function runBackgroundCatalogHydration({ force = false, onProgress = null } = {}) {
  if (hydrationInProgress) return null;
  hydrationInProgress = true;
  try {
    const res = await hydrateNativeCatalog({ force, chunkSize: 150, onProgress });
    if (res?.hydrated) {
      await vaultSearch.rebuildFromDB();
      cachedCounts = res.counts || await getVaultCounts();
      if (modalEl && modalEl.open) renderVaultModal();
    }
    return res;
  } catch {
    return null;
  } finally {
    hydrationInProgress = false;
  }
}

export async function initVaultSystem() {
  // Arranque inmediato con lo que ya existe en IndexedDB (o starter mínimo) sin bloquear la UI
  await ensureStarterCatalog();
  await vaultSearch.rebuildFromDB();
  await refreshGoogleConnState();
  cachedCounts = await getVaultCounts();
  ensureModalsMounted();
  mountSpiderBudgetWidget();
  // Auto-hidratación del catálogo nativo (5.200+ ítems) en segundo plano sin frenar el primer render
  scheduleIdle(() => { runBackgroundCatalogHydration({ force: false }); });
  return cachedCounts;
}

export function getCachedVaultCounts() {
  return cachedCounts;
}

export function getVaultPromptBlock() {
  return buildVaultMetaPrompt(cachedCounts);
}

export async function runVaultMetaToolsFromReply(reply, { defaultProxyUrl = '', signal = null } = {}) {
  const calls = parseMetaToolCalls(reply.content || '');
  if (!calls.length) return [];
  const observations = [];

  for (const call of calls) {
    const labelMap = {
      search_vault: `Bóveda: buscando "${String(call.args.query || '').slice(0, 32)}"`,
      load_skill: `Bóveda: cargando skill "${call.args.skill_id || ''}"`,
      execute_connector: `Bóveda: ejecutando "${call.args.connector_id || ''}"`
    };
    const badge = labelMap[call.name] || `Bóveda: ${call.name}`;
    if (Array.isArray(reply.tools) && !reply.tools.includes(badge)) {
      reply.tools.push(badge);
    }

    const res = await dispatchMetaTool(call.name, call.args, {
      defaultProxyUrl,
      signal,
      onConfirm: requestConsequentialConfirmation
    });
    if (call.name === 'execute_connector' && res?.errorCode === 'auth_required') {
      showAuthRequiredBanner(res);
    }
    let obsText = formatMetaToolObservation(call.name, res);
    if (call.name === 'search_vault' && res?.results?.length) {
      const tab = trySerializeTabular(res.results, 'vault_hits');
      const ccr = await compressReversible(tab.text, { threshold: 1100, previewChars: 550, label: 'search_vault' });
      obsText = `Resultados search_vault (${res.count} en ${res.elapsedMs} ms):\n${ccr.text}`;
      const saved = (tab.savedChars || 0) + (ccr.savedChars || 0);
      if (saved > 0) tokenBudgetTracker.recordSpiderSavings(estimateTokens(' '.repeat(saved)));
    }
    observations.push(obsText);
  }
  return observations;
}

/**
 * Abre la Bóveda directamente en la pestaña Credenciales con el authRef faltante precompletado.
 */
export async function openVaultCredentialsTab(authRef = '') {
  prefillCredentialAuthRef = String(authRef || '').trim();
  activeTab = 'credentials';
  hideAuthRequiredBanner();
  await openVaultModal();
}

function hideAuthRequiredBanner() {
  if (authBannerEl) {
    authBannerEl.remove();
    authBannerEl = null;
  }
}

function showAuthRequiredBanner(authResult) {
  hideAuthRequiredBanner();
  const authRef = String(authResult?.authRef || '').trim();
  const connName = String(authResult?.connectorName || authResult?.connectorId || 'conector');
  const isGoogle = authResult?.authFlow === 'google-oauth' || authRef === GOOGLE_OAUTH_AUTH_REF;

  const statusText = el('div', {
    className: 'text-[11px] text-slate-500 dark:text-slate-400 truncate',
    text: isGoogle ? `Autorizá tu cuenta para ${connName}` : `Necesaria para ${connName}`
  });

  const actionBtn = el('button', {
    type: 'button',
    className: isGoogle
      ? 'px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-[11px] whitespace-nowrap'
      : 'px-2.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[11px] whitespace-nowrap',
    text: isGoogle ? 'Conectar con Google' : 'Cargar token',
    onClick: async () => {
      if (isGoogle) {
        statusText.textContent = 'Abriendo pasarela de Google…';
        try {
          await connectGoogleOAuth({ prompt: 'consent' });
        } catch (err) {
          statusText.textContent = err.message;
        }
      } else {
        openVaultCredentialsTab(authRef);
      }
    }
  });

  authBannerEl = el('div', {
    role: 'alert',
    className: 'fixed left-1/2 bottom-20 -translate-x-1/2 z-50 w-[92%] max-w-md px-3.5 py-2.5 rounded-2xl bg-white dark:bg-[#161b26] text-slate-900 dark:text-slate-100 border border-amber-500/50 shadow-2xl flex items-center justify-between gap-2.5 text-xs'
  }, [
    el('div', { className: 'min-w-0' }, [
      el('div', {
        className: 'font-semibold text-amber-600 dark:text-amber-400 truncate',
        text: isGoogle ? '🔐 Conectar cuenta de Google' : `🔑 Falta credencial: ${authRef}`
      }),
      statusText
    ]),
    el('div', { className: 'flex items-center gap-1.5 flex-none' }, [
      actionBtn,
      el('button', {
        type: 'button',
        className: 'p-1 rounded-lg text-slate-400 hover:text-slate-600',
        text: '✕',
        onClick: () => hideAuthRequiredBanner()
      })
    ])
  ]);
  document.body.appendChild(authBannerEl);
}

/**
 * Diálogo de confirmación explícita para acciones consecuentes (consequentialHint: true).
 * Usa una cola secuencial para evitar colisiones (InvalidStateError) cuando corren varios Dots en paralelo.
 */
let confirmQueue = Promise.resolve();

export function requestConsequentialConfirmation(action) {
  const runSingle = () => {
    ensureModalsMounted();
    return new Promise(resolve => {
      const titleEl = confirmEl.querySelector('[data-confirm-title]');
      const metaEl = confirmEl.querySelector('[data-confirm-meta]');
      const argsEl = confirmEl.querySelector('[data-confirm-args]');
      const btnOk = confirmEl.querySelector('[data-confirm-ok]');
      const btnCancel = confirmEl.querySelector('[data-confirm-cancel]');

      titleEl.textContent = action.name || action.connector_id;
      metaEl.textContent = `${action.method || 'POST'} · ${action.transport || 'http'}${action.summary ? ` — ${action.summary}` : ''}`;
      argsEl.textContent = JSON.stringify(action.args || {}, null, 2);

      const cleanup = answer => {
        btnOk.onclick = null;
        btnCancel.onclick = null;
        confirmEl.oncancel = null;
        if (confirmEl.open) confirmEl.close();
        resolve(answer);
      };

      btnOk.onclick = () => cleanup(true);
      btnCancel.onclick = () => cleanup(false);
      confirmEl.oncancel = e => { e.preventDefault(); cleanup(false); };
      if (!confirmEl.open) confirmEl.showModal();
    });
  };

  const resultPromise = confirmQueue.then(runSingle, runSingle);
  confirmQueue = resultPromise.catch(() => {});
  return resultPromise;
}

function ensureModalsMounted() {
  if (!modalEl) {
    modalEl = el('dialog', {
      id: 'skillsConnectorsVaultModal',
      className: 'rounded-2xl p-0 w-[95%] max-w-2xl bg-white dark:bg-[#161b26] text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 shadow-2xl backdrop:bg-black/60'
    });
    document.body.appendChild(modalEl);
  }
  if (!confirmEl) {
    confirmEl = el('dialog', {
      id: 'vaultConfirmModal',
      className: 'rounded-2xl p-0 w-[92%] max-w-md bg-white dark:bg-[#161b26] text-slate-900 dark:text-slate-100 border border-amber-500/40 shadow-2xl backdrop:bg-black/70'
    }, [
      el('div', { className: 'p-5 space-y-3 text-xs' }, [
        el('div', { className: 'flex items-center gap-2 text-amber-500 font-bold text-sm' }, [
          el('span', { text: '⚠️ Confirmación requerida' })
        ]),
        el('div', { className: 'font-semibold text-sm', 'data-confirm-title': '' }),
        el('p', { className: 'text-slate-500 dark:text-slate-400', 'data-confirm-meta': '' }),
        el('pre', {
          className: 'p-3 rounded-xl bg-slate-100 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-800 overflow-auto max-h-44 font-mono text-[11px]',
          'data-confirm-args': ''
        }),
        el('div', { className: 'flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800' }, [
          el('button', {
            type: 'button',
            'data-confirm-cancel': '',
            className: 'px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-medium',
            text: 'Cancelar'
          }),
          el('button', {
            type: 'button',
            'data-confirm-ok': '',
            className: 'px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold',
            text: 'Confirmar y ejecutar'
          })
        ])
      ])
    ]);
    document.body.appendChild(confirmEl);
  }
}

export async function openVaultModal() {
  ensureModalsMounted();
  if (!vaultSearch.ready) await vaultSearch.rebuildFromDB();
  await refreshGoogleConnState();
  cachedCounts = await getVaultCounts();
  renderVaultModal();
  if (!modalEl.open) modalEl.showModal();
}

function renderVaultModal() {
  modalEl.textContent = '';

  const header = el('div', { className: 'px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3' }, [
    el('div', {}, [
      el('h2', { className: 'text-base font-bold', text: 'Bóveda de Conectores y Skills' }),
      el('p', {
        className: 'text-[11px] text-slate-500 dark:text-slate-400',
        text: `${cachedCounts.connectors} conectores · ${cachedCounts.skills} skills · ${cachedCounts.credentials} credenciales (carga bajo demanda)`
      })
    ]),
    el('button', {
      type: 'button',
      className: 'p-1.5 rounded-lg text-slate-400 hover:text-slate-600',
      text: '✕',
      onClick: () => modalEl.close()
    })
  ]);

  const tabBtn = (id, label) => el('button', {
    type: 'button',
    className: `px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
      activeTab === id
        ? 'bg-indigo-600 text-white'
        : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'
    }`,
    text: label,
    onClick: () => { activeTab = id; renderVaultModal(); }
  });

  const tabs = el('div', { className: 'px-5 pt-3 flex items-center gap-1.5 border-b border-slate-200/70 dark:border-slate-800/70 pb-3' }, [
    tabBtn('explore', '🔍 Explorar'),
    tabBtn('import', '📦 Importar por lotes'),
    tabBtn('credentials', '🔑 Credenciales')
  ]);

  const body = el('div', { className: 'p-5 space-y-3 text-xs max-h-[68vh] overflow-y-auto' });

  if (activeTab === 'explore') renderExploreTab(body);
  else if (activeTab === 'import') renderImportTab(body);
  else renderCredentialsTab(body);

  modalEl.appendChild(el('div', { className: 'flex flex-col' }, [header, tabs, body]));
}

function renderExploreTab(container) {
  const searchInput = el('input', {
    type: 'search',
    placeholder: 'Buscar en la bóveda (ej: github, clima, wikipedia, webhook, auditoría)…',
    className: 'w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 text-xs'
  });

  const latencyLabel = el('span', { className: 'text-[10px] font-mono text-slate-400' });
  const resultsBox = el('div', { className: 'space-y-2' });
  const detailBox = el('pre', {
    className: 'hidden p-3 rounded-xl bg-slate-950 text-slate-200 text-[11px] font-mono overflow-auto max-h-48'
  });

  const filterPill = (val, label) => el('button', {
    type: 'button',
    className: `px-2.5 py-1 rounded-lg text-[11px] font-medium border ${
      activeFilter === val
        ? 'border-indigo-500 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
        : 'border-slate-200 dark:border-slate-800 text-slate-500'
    }`,
    text: label,
    onClick: () => { activeFilter = val; renderVaultModal(); }
  });

  const runSearch = () => {
    const t0 = performance.now();
    const hits = vaultSearch.searchLight({ query: searchInput.value, type: activeFilter, limit: 20 });
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    latencyLabel.textContent = `${hits.length} resultados en ${ms} ms`;
    resultsBox.textContent = '';

    if (!hits.length) {
      resultsBox.appendChild(el('p', { className: 'text-slate-400 py-4 text-center', text: 'Sin coincidencias en el índice local.' }));
      return;
    }

    for (const item of hits) {
      const isGoogleOAuth = item.type === 'connector' && (item.authFlow === 'google-oauth' || item.authRef === GOOGLE_OAUTH_AUTH_REF);
      const googleBadge = isGoogleOAuth
        ? (googleConnState.connected
          ? el('span', { className: 'px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/15 text-emerald-500', text: '● Conectado' })
          : el('span', { className: 'px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-blue-500/15 text-blue-500', text: googleConnState.expired ? 'Sesión expirada' : 'Google OAuth' }))
        : null;

      const googleActionBtn = isGoogleOAuth
        ? (googleConnState.connected
          ? el('button', {
              type: 'button',
              className: 'px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] text-slate-500 hover:text-rose-500',
              text: 'Desconectar',
              onClick: () => disconnectGoogleOAuth()
            })
          : el('button', {
              type: 'button',
              className: 'px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold text-[10px] whitespace-nowrap',
              text: googleConnState.expired ? 'Renovar Google' : 'Conectar con Google',
              onClick: () => connectGoogleOAuth({ prompt: googleConnState.expired ? 'consent' : '' }).catch(err => {
                latencyLabel.textContent = `❌ ${err.message}`;
              })
            }))
        : null;

      const card = el('div', {
        className: 'p-3 rounded-xl bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-2'
      }, [
        el('div', { className: 'min-w-0 space-y-0.5' }, [
          el('div', { className: 'flex items-center flex-wrap gap-1.5' }, [
            el('span', {
              className: `px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${
                item.type === 'skill' ? 'bg-purple-500/15 text-purple-500' : 'bg-emerald-500/15 text-emerald-500'
              }`,
              text: item.type === 'skill' ? 'SKILL' : (item.transport || 'HTTP').toUpperCase()
            }),
            el('span', { className: 'font-semibold text-xs truncate', text: item.name }),
            googleBadge,
            item.consequentialHint
              ? el('span', { className: 'px-1.5 py-0.5 rounded-md text-[10px] bg-amber-500/15 text-amber-500', text: '⚠️ Consecuente' })
              : null
          ]),
          el('p', { className: 'text-[11px] text-slate-500 dark:text-slate-400', text: item.summary || item.id }),
          el('div', { className: 'text-[10px] font-mono text-slate-400', text: `id: ${item.id}` })
        ]),
        el('div', { className: 'flex items-center gap-1 flex-none' }, [
          googleActionBtn,
          el('button', {
            type: 'button',
            className: 'px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] hover:border-indigo-400',
            text: 'Ver ficha',
            onClick: async () => {
              const store = item.type === 'skill' ? STORES.SKILLS : STORES.CONNECTORS;
              const full = await getRecord(store, item.id);
              detailBox.textContent = JSON.stringify(full, null, 2);
              detailBox.classList.remove('hidden');
            }
          }),
          el('button', {
            type: 'button',
            className: 'px-2 py-1 rounded-lg text-rose-500 hover:bg-rose-500/10 text-[10px]',
            text: '✕',
            onClick: async () => {
              const store = item.type === 'skill' ? STORES.SKILLS : STORES.CONNECTORS;
              await deleteRecord(store, item.id);
              await vaultSearch.rebuildFromDB();
              cachedCounts = await getVaultCounts();
              renderVaultModal();
            }
          })
        ])
      ]);
      resultsBox.appendChild(card);
    }
  };

  searchInput.addEventListener('input', runSearch);

  container.appendChild(searchInput);
  container.appendChild(el('div', { className: 'flex items-center justify-between gap-2' }, [
    el('div', { className: 'flex items-center gap-1.5' }, [
      filterPill('all', 'Todos'),
      filterPill('connector', 'Conectores'),
      filterPill('skill', 'Skills')
    ]),
    latencyLabel
  ]));
  container.appendChild(detailBox);
  container.appendChild(resultsBox);
  runSearch();
}

function renderImportTab(container) {
  const statusEl = el('div', { className: 'text-[11px] text-slate-500 dark:text-slate-400' });
  const textarea = el('textarea', {
    rows: '7',
    placeholder: '{"connectors": [...], "skills": [...]}  ó manifiesto MCP {"server":"mi-mcp","endpoint":"https://...","tools":[...]}',
    className: 'w-full rounded-xl p-3 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 font-mono text-[11px]'
  });

  const fileInput = el('input', { type: 'file', accept: '.json,application/json', className: 'hidden' });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    textarea.value = await f.text();
    statusEl.textContent = `Archivo "${f.name}" cargado (${Math.round(f.size / 1024)} KB). Listo para importar.`;
    fileInput.value = '';
  });

  const runImport = async payload => {
    statusEl.textContent = 'Importando por lotes sin bloquear el navegador…';
    const res = await importCatalogBatch(payload, {
      chunkSize: 150,
      onProgress: ({ processed, total }) => {
        statusEl.textContent = `Importando ${processed} / ${total}…`;
      }
    });
    await vaultSearch.rebuildFromDB();
    cachedCounts = await getVaultCounts();
    statusEl.textContent = `✅ Importados: ${res.importedConnectors} conectores, ${res.importedSkills} skills, ${res.importedCredentials} credenciales.`;
  };

  container.appendChild(el('p', {
    className: 'text-slate-500 dark:text-slate-400 leading-relaxed',
    text: 'Importá catálogos masivos JSON o manifiestos MCP. Se guardan en IndexedDB por bloques sin inflar la RAM ni el prompt del modelo.'
  }));
  container.appendChild(fileInput);
  container.appendChild(textarea);
  container.appendChild(el('div', { className: 'flex flex-wrap items-center gap-2' }, [
    el('button', {
      type: 'button',
      className: 'px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/20 font-semibold',
      text: '🔄 Actualizar catálogo nativo',
      onClick: async () => {
        statusEl.textContent = 'Sincronizando catálogo nativo desde ./catalog/manifest.json…';
        const res = await runBackgroundCatalogHydration({
          force: true,
          onProgress: p => {
            if (p.stage === 'fetching') {
              statusEl.textContent = `Descargando paquete ${p.packIndex}/${p.packCount}…`;
            } else {
              statusEl.textContent = `Paquete ${p.packIndex}/${p.packCount}: ${p.processed} / ${p.total} ítems…`;
            }
          }
        });
        if (res?.hydrated) {
          statusEl.textContent = `✅ Catálogo nativo v${res.version} sincronizado: ${res.counts.connectors} conectores y ${res.counts.skills} skills.`;
        } else {
          statusEl.textContent = 'ℹ️ No se pudo sincronizar (verificá conexión o recargá la página).';
        }
      }
    }),
    el('button', {
      type: 'button',
      className: 'px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-medium',
      text: '📂 Cargar archivo JSON',
      onClick: () => fileInput.click()
    }),
    el('button', {
      type: 'button',
      className: 'px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold',
      text: 'Importar JSON',
      onClick: async () => {
        try {
          const parsed = JSON.parse(textarea.value);
          await runImport(parsed);
        } catch (e) {
          statusEl.textContent = `❌ JSON inválido: ${e.message}`;
        }
      }
    })
  ]));
  container.appendChild(statusEl);
}

async function renderCredentialsTab(container) {
  await refreshGoogleConnState();
  const googleStatusEl = el('div', {
    className: 'text-[11px] text-slate-500 dark:text-slate-400',
    text: googleConnState.connected
      ? '● Conectado (Classroom, Drive y Calendar listos)'
      : (googleConnState.expired ? '⚠️ Token expirado — renová con un clic' : 'Conectá tu cuenta sin copiar claves manuales')
  });

  const googleCard = el('div', {
    className: 'p-3 rounded-xl bg-blue-500/[0.08] border border-blue-500/30 flex items-center justify-between gap-2'
  }, [
    el('div', { className: 'min-w-0' }, [
      el('div', { className: 'font-semibold text-xs', text: '🌐 Google (Classroom, Drive, Calendar)' }),
      googleStatusEl
    ]),
    el('div', { className: 'flex items-center gap-1.5 flex-none' }, [
      googleConnState.connected
        ? el('button', {
            type: 'button',
            className: 'px-2.5 py-1.5 rounded-xl border border-blue-500/40 text-blue-600 dark:text-blue-300 text-[11px] font-medium',
            text: 'Renovar',
            onClick: async () => {
              googleStatusEl.textContent = 'Renovando sesión…';
              try { await connectGoogleOAuth({ prompt: 'consent' }); } catch (e) { googleStatusEl.textContent = e.message; }
            }
          })
        : el('button', {
            type: 'button',
            className: 'px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold',
            text: 'Conectar con Google',
            onClick: async () => {
              googleStatusEl.textContent = 'Abriendo pasarela de Google…';
              try { await connectGoogleOAuth({ prompt: googleConnState.expired ? 'consent' : '' }); } catch (e) { googleStatusEl.textContent = e.message; }
            }
          }),
      googleConnState.connected || googleConnState.expired
        ? el('button', {
            type: 'button',
            className: 'px-2 py-1.5 rounded-xl text-rose-500 hover:bg-rose-500/10 text-[11px]',
            text: 'Desconectar',
            onClick: () => disconnectGoogleOAuth()
          })
        : null
    ])
  ]);
  container.appendChild(googleCard);

  const idInput = el('input', {
    type: 'text',
    value: prefillCredentialAuthRef || '',
    placeholder: 'ID de referencia (ej: github, notion, mcp-crm)',
    className: 'w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 font-mono'
  });
  const schemeSel = el('select', {
    className: 'rounded-xl px-2.5 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700'
  }, [
    el('option', { value: 'bearer', text: 'Bearer Token' }),
    el('option', { value: 'header', text: 'Header custom' }),
    el('option', { value: 'query', text: 'Query param' }),
    el('option', { value: 'client-id', text: 'Client-ID (Unsplash)' }),
    el('option', { value: 'trello-query', text: 'Trello (key:token)' })
  ]);
  const headerNameInput = el('input', {
    type: 'text',
    placeholder: 'Nombre del header (ej: X-Subscription-Token, X-API-Key)',
    className: 'hidden w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 font-mono'
  });
  const queryParamInput = el('input', {
    type: 'text',
    placeholder: 'Nombre del query param (ej: api_key)',
    className: 'hidden w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 font-mono'
  });
  const syncSchemeFields = () => {
    headerNameInput.classList.toggle('hidden', schemeSel.value !== 'header');
    queryParamInput.classList.toggle('hidden', schemeSel.value !== 'query');
  };
  schemeSel.addEventListener('change', syncSchemeFields);
  if (prefillCredentialAuthRef === 'brave') {
    schemeSel.value = 'header';
    headerNameInput.value = 'X-Subscription-Token';
  } else if (prefillCredentialAuthRef === 'unsplash') {
    schemeSel.value = 'client-id';
  } else if (prefillCredentialAuthRef === 'trello') {
    schemeSel.value = 'trello-query';
  }
  syncSchemeFields();

  const tokenInput = el('input', {
    type: 'password',
    placeholder: 'Token / API Key (se guarda solo localmente en IndexedDB)',
    className: 'w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700'
  });
  const proxyInput = el('input', {
    type: 'url',
    placeholder: 'Proxy CORS opcional (ej: https://tu-worker.workers.dev/?url=)',
    className: 'w-full rounded-xl px-3 py-2 bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-700 font-mono'
  });

  if (prefillCredentialAuthRef) {
    container.appendChild(el('div', {
      className: 'px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px]',
      text: `Pegá tu token para "${prefillCredentialAuthRef}", guardalo y volvé a intentar la acción en el chat.`
    }));
    queueMicrotask(() => tokenInput.focus());
  }

  const listBox = el('div', { className: 'space-y-1.5 pt-2' });

  const saveBtn = el('button', {
    type: 'button',
    className: 'px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold',
    text: '+ Guardar credencial',
    onClick: async () => {
      const cred = normalizeCredential({
        id: idInput.value,
        scheme: schemeSel.value,
        headerName: headerNameInput.value.trim() || (schemeSel.value === 'header' ? 'X-API-Key' : 'Authorization'),
        queryParam: queryParamInput.value.trim() || 'api_key',
        token: tokenInput.value,
        proxyUrl: proxyInput.value
      });
      if (!cred || !cred.token) return;
      await putRecord(STORES.CREDENTIALS, cred);
      prefillCredentialAuthRef = '';
      hideAuthRequiredBanner();
      cachedCounts = await getVaultCounts();
      renderVaultModal();
    }
  });

  container.appendChild(el('div', { className: 'grid grid-cols-1 sm:grid-cols-3 gap-2' }, [
    el('div', { className: 'sm:col-span-2' }, [idInput]),
    schemeSel
  ]));
  container.appendChild(headerNameInput);
  container.appendChild(queryParamInput);
  container.appendChild(tokenInput);
  container.appendChild(proxyInput);
  container.appendChild(saveBtn);
  container.appendChild(listBox);

  const creds = await listAllCredentials();
  if (!creds.length) {
    listBox.appendChild(el('p', { className: 'text-slate-400', text: 'No hay credenciales guardadas todavía.' }));
    return;
  }
  for (const c of creds) {
    listBox.appendChild(el('div', {
      className: 'p-2.5 rounded-xl bg-slate-50 dark:bg-[#0d1117] border border-slate-200 dark:border-slate-800 flex items-center justify-between'
    }, [
      el('div', {}, [
        el('div', { className: 'font-mono font-semibold', text: `${c.id} (${c.scheme})` }),
        el('div', { className: 'text-[10px] text-slate-400', text: `Token: ••••••••${c.proxyUrl ? ' · Proxy configurado' : ''}` })
      ]),
      el('button', {
        type: 'button',
        className: 'text-rose-500 hover:underline text-[11px]',
        text: 'Eliminar',
        onClick: async () => {
          await deleteRecord(STORES.CREDENTIALS, c.id);
          cachedCounts = await getVaultCounts();
          renderVaultModal();
        }
      })
    ]));
  }
}

let spiderWidgetMounted = false;
let spiderPopoverOpen = false;
let spiderRefs = null;

function updateSpiderBudgetWidget(snap) {
  if (!spiderRefs) return;
  const s = snap || tokenBudgetTracker.getSnapshot();
  spiderRefs.pill.setAttribute('data-level', s.stateLevel);
  spiderRefs.pillText.textContent = `${formatCompactTokens(s.tokensRemaining)} / ${formatCompactTokens(s.budgetLimit)}`;
  spiderRefs.pillPct.textContent = `${Math.round(s.percentRemaining)}%`;
  spiderRefs.progress.value = Math.max(0, Math.min(100, s.percentRemaining));

  spiderRefs.providerVal.textContent = `${s.activeProvider}${s.activeModel ? ` · ${s.activeModel}` : ''}`;
  spiderRefs.usedVal.textContent = `${formatCompactTokens(s.tokensUsed)} usados`;
  spiderRefs.remVal.textContent = `${formatCompactTokens(s.tokensRemaining)} libres (${s.percentRemaining}%)`;
  spiderRefs.savedBanner.textContent = `🕷️ SPIDER-CORE ahorró ~${formatCompactTokens(s.tokensSavedBySpider)} tokens (TOON + CCR + Grafo)`;
  spiderRefs.ultraBadge.classList.toggle('is-hidden', !s.ultraSaveMode);
  if (document.activeElement !== spiderRefs.limitInput) {
    spiderRefs.limitInput.value = String(s.budgetLimit);
  }
}

export function mountSpiderBudgetWidget() {
  if (spiderWidgetMounted || typeof document === 'undefined') return;
  const host = document.getElementById('spiderBudgetMount');
  if (!host) return;
  spiderWidgetMounted = true;
  host.classList.add('spider-mount');
  host.textContent = '';

  const pillText = el('span', { text: '…' });
  const pillPct = el('span', { className: 'spider-pct', text: '100%' });
  const progress = el('progress', { className: 'spider-progress', max: '100', value: '100' });
  const pill = el('button', {
    type: 'button',
    className: 'spider-pill',
    'data-level': 'ok',
    title: 'Presupuesto de tokens SPIDER-CORE (clic para desglose)',
    onClick: e => {
      e.stopPropagation();
      spiderPopoverOpen = !spiderPopoverOpen;
      popover.classList.toggle('is-hidden', !spiderPopoverOpen);
      if (spiderPopoverOpen) updateSpiderBudgetWidget();
    }
  }, [
    el('div', { className: 'spider-pill-row' }, [
      el('span', { className: 'spider-dot' }),
      pillText,
      pillPct
    ]),
    progress
  ]);

  const ultraBadge = el('span', { className: 'spider-badge-ultra is-hidden', text: '⚡ Ultra-Ahorro' });
  const providerVal = el('div', { className: 'spider-stat-label', text: 'gemini' });
  const usedVal = el('div', { className: 'spider-stat-val', text: '0' });
  const remVal = el('div', { className: 'spider-stat-val', text: '64k' });
  const savedBanner = el('div', { className: 'spider-saved-banner', text: '🕷️ SPIDER-CORE activo' });
  const limitInput = el('input', {
    type: 'number',
    min: '1000',
    step: '2000',
    className: 'spider-input',
    'aria-label': 'Límite de tokens del proveedor actual'
  });

  const popover = el('div', {
    className: 'spider-popover is-hidden',
    onClick: e => e.stopPropagation()
  }, [
    el('div', { className: 'spider-pop-head' }, [
      el('div', {}, [
        el('div', { className: 'spider-pop-title', text: 'Presupuesto de Tokens' }),
        providerVal
      ]),
      ultraBadge
    ]),
    el('div', { className: 'spider-pop-grid' }, [
      el('div', { className: 'spider-stat-card' }, [
        el('div', { className: 'spider-stat-label', text: 'Consumidos' }),
        usedVal
      ]),
      el('div', { className: 'spider-stat-card' }, [
        el('div', { className: 'spider-stat-label', text: 'Disponibles' }),
        remVal
      ])
    ]),
    savedBanner,
    el('div', { className: 'spider-controls' }, [
      limitInput,
      el('button', {
        type: 'button',
        className: 'spider-btn spider-btn-primary',
        text: 'Guardar',
        onClick: () => {
          const val = Number(limitInput.value);
          if (val >= 1000) tokenBudgetTracker.setBudgetLimit(null, val);
        }
      }),
      el('button', {
        type: 'button',
        className: 'spider-btn',
        text: '↺',
        title: 'Reiniciar contador del proveedor actual',
        onClick: () => tokenBudgetTracker.resetSession(tokenBudgetTracker.getSnapshot().activeProvider)
      })
    ])
  ]);

  document.addEventListener('click', () => {
    if (spiderPopoverOpen) {
      spiderPopoverOpen = false;
      popover.classList.add('is-hidden');
    }
  });

  host.appendChild(pill);
  host.appendChild(popover);
  spiderRefs = { pill, pillText, pillPct, progress, popover, ultraBadge, providerVal, usedVal, remVal, savedBanner, limitInput };

  window.addEventListener('spider:budget-updated', e => updateSpiderBudgetWidget(e.detail));
  updateSpiderBudgetWidget();
}

// Puente global limpio para integración sin bundler con index.html
window.MisDotsVault = {
  init: initVaultSystem,
  closeDB: closeVaultDB,
  openModal: openVaultModal,
  openCredentials: openVaultCredentialsTab,
  connectGoogle: connectGoogleOAuth,
  disconnectGoogle: disconnectGoogleOAuth,
  getCounts: getCachedVaultCounts,
  getPromptBlock: getVaultPromptBlock,
  runMetaTools: runVaultMetaToolsFromReply,
  spider: {
    assembleTurn,
    getLightNodes: () => vaultSearch.getLightNodes(400),
    getBudget: p => tokenBudgetTracker.getSnapshot(p),
    setActiveProvider: (p, m) => tokenBudgetTracker.setActiveProvider(p, m),
    recordTurn: data => tokenBudgetTracker.recordTurn(data),
    recordSavings: n => tokenBudgetTracker.recordSpiderSavings(n)
  }
};

initVaultSystem().catch(() => {});
