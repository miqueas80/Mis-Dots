/**
 * js-sandbox.js — Ejecutor aislado de JavaScript en Web Worker dedicado para la Computadora del Dot.
 * - Sin acceso a DOM, window, localStorage, IndexedDB, cookies ni red (fetch/XHR/WebSocket bloqueados).
 * - Timeout estricto (termina bucles infinitos sin congelar el navegador).
 * - Captura console.log/warn/error y el valor de retorno (soporta async/await).
 */

const WORKER_BOOTSTRAP = `
'use strict';
// Bloquear primitivas de red y almacenamiento dentro del sandbox
for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel']) {
  try { Object.defineProperty(self, k, { value: undefined, writable: false, configurable: false }); } catch {}
}

function safeFormat(v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'undefined') return 'undefined';
  if (v === null) return 'null';
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}

self.onmessage = async (e) => {
  const { code } = e.data || {};
  const logs = [];
  const sandboxConsole = {
    log: (...a) => logs.push({ level: 'log', text: a.map(safeFormat).join(' ') }),
    info: (...a) => logs.push({ level: 'log', text: a.map(safeFormat).join(' ') }),
    warn: (...a) => logs.push({ level: 'warn', text: a.map(safeFormat).join(' ') }),
    error: (...a) => logs.push({ level: 'error', text: a.map(safeFormat).join(' ') })
  };

  try {
    const AsyncFn = Object.getPrototypeOf(async function(){}).constructor;
    const fn = new AsyncFn('console', '"use strict";\\n' + String(code || ''));
    const value = await fn(sandboxConsole);
    self.postMessage({ ok: true, logs, result: value === undefined ? '' : safeFormat(value) });
  } catch (err) {
    self.postMessage({ ok: false, logs, error: err && err.message ? err.message : String(err) });
  }
};
`;

export function runSandboxedJS(code, { timeoutMs = 3000 } = {}) {
  const src = String(code || '').trim();
  if (!src) return Promise.resolve({ ok: false, logs: [], result: '', error: 'Código vacío' });
  if (src.length > 20000) return Promise.resolve({ ok: false, logs: [], result: '', error: 'Código demasiado extenso (máx. 20.000 caracteres)' });

  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return Promise.resolve({ ok: false, logs: [], result: '', error: 'Web Worker sandbox solo disponible en navegador.' });
  }

  return new Promise(resolve => {
    const blob = new Blob([WORKER_BOOTSTRAP], { type: 'application/javascript' });
    const workerUrl = URL.createObjectURL(blob);
    const worker = new Worker(workerUrl);
    let settled = false;

    const finish = payload => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { worker.terminate(); } catch {}
      URL.revokeObjectURL(workerUrl);
      resolve(payload);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, logs: [], result: '', error: `Tiempo límite excedido (${timeoutMs} ms). Posible bucle infinito.` });
    }, timeoutMs);

    worker.onmessage = e => {
      const data = e.data || {};
      finish({
        ok: Boolean(data.ok),
        logs: Array.isArray(data.logs) ? data.logs.slice(0, 80) : [],
        result: String(data.result || '').slice(0, 8000),
        error: data.error ? String(data.error) : ''
      });
    };

    worker.onerror = err => {
      finish({ ok: false, logs: [], result: '', error: err?.message || 'Error en sandbox JS' });
    };

    worker.postMessage({ code: src });
  });
}
