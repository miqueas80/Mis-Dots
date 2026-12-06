/**
 * computer.js — Computadora del Dot 2.0 (4 pestañas):
 *  1) Vista: vista previa HTML/SVG aislada (sin Quirks Mode)
 *  2) Código: editor en vivo con aplicación instantánea y guardado directo a Carpeta PC
 *  3) Navegador: visor web del Dot (historial de URLs navegadas + lector limpio vía Jina/fetch)
 *  4) Consola: terminal en vivo + Inspector de llamadas a herramientas (args, duración y salida)
 */

import {
  $,
  esc,
  uid,
  getActiveDot,
  getActiveThread,
  getActiveRun,
  formatElapsed,
  getLocalDirHandle,
  getDirectoryPermission,
  getFileHandleByPath,
  virtualFolderFiles
} from './state.js';

let artifacts = [];
let activeArtifactIndex = -1;
let computerTab = 'preview';
let consoleLogs = [];
const consoleArtifactIds = new Set();
const browserHistory = []; // { url, title, content, status, at }
let activeBrowserEntry = null;

const ACTIVE_TAB_CLS = ['bg-white', 'dark:bg-[#1e2636]', 'shadow-sm', 'text-slate-900', 'dark:text-slate-100'];
const INACTIVE_TAB_CLS = ['text-slate-600', 'dark:text-slate-400'];

export function getArtifactsCount() { return artifacts.length; }
export function getLatestArtifact() { return artifacts.length ? artifacts[artifacts.length - 1] : null; }
export function getLastConsoleError() { return consoleLogs.filter(l => l.level === 'error').pop() || null; }
export function getBrowserHistory() { return [...browserHistory]; }

export function injectBridgeScript(htmlCode, bridgeScript) {
  const src = String(htmlCode || '');
  if (/<head(?:\s[^>]*)?>/i.test(src)) {
    return src.replace(/<head(?:\s[^>]*)?>/i, match => `${match}\n${bridgeScript}`);
  }
  if (/^\s*<!doctype[^>]*>/i.test(src)) {
    return src.replace(/^\s*<!doctype[^>]*>/i, match => `${match}\n${bridgeScript}`);
  }
  return `<!doctype html>\n<html><head><meta charset="utf-8">${bridgeScript}</head><body>${src}</body></html>`;
}

export function appendConsoleEntry(level, msg, details = '', summaryLabel = 'Ver detalle') {
  const entry = { level, msg: String(msg || ''), details: String(details || ''), at: Date.now() };
  consoleLogs.push(entry);
  const output = $('consoleOutput');
  if (!output) return;
  const countEl = $('consoleCount');
  if (countEl) {
    countEl.textContent = String(consoleLogs.length);
    countEl.classList.remove('hidden');
  }
  const line = document.createElement('div');
  line.className = level === 'error'
    ? 'text-rose-400'
    : level === 'warn'
      ? 'text-amber-300'
      : level === 'success'
        ? 'text-emerald-300'
        : 'text-slate-300';
  const stamp = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  line.append(document.createTextNode(`[${stamp}] ${msg}`));
  if (details) {
    const detailsEl = document.createElement('details');
    detailsEl.className = 'mt-1 rounded-lg border border-slate-700/70 bg-slate-950/60';
    const summary = document.createElement('summary');
    summary.className = 'cursor-pointer px-2 py-1 text-[11px] text-indigo-300';
    summary.textContent = summaryLabel;
    const pre = document.createElement('pre');
    pre.className = 'max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-slate-700/70 p-2 text-[11px] text-slate-300';
    pre.textContent = details;
    detailsEl.append(summary, pre);
    line.appendChild(detailsEl);
  }
  output.appendChild(line);
  output.scrollTop = output.scrollHeight;
}

export function recordToolTrace({ toolName, args, durationMs = 0, ok = true, output = '' }) {
  const icon = ok ? '✓' : '✕';
  const detail = `Argumentos:\n${JSON.stringify(args || {}, null, 2)}\n\nSalida:\n${String(output || '').slice(0, 3000)}`;
  appendConsoleEntry(
    ok ? 'info' : 'error',
    `[Tool ${icon}] ${toolName} (${Math.round(durationMs)} ms)`,
    detail,
    'Inspeccionar llamada'
  );
}

export function recordBrowserVisit({ url, title = '', content = '', status = 200 }) {
  const entry = {
    url: String(url || ''),
    title: String(title || url || 'Página web'),
    content: String(content || ''),
    status: Number(status) || 200,
    at: Date.now()
  };
  browserHistory.unshift(entry);
  if (browserHistory.length > 25) browserHistory.pop();
  activeBrowserEntry = entry;
  renderBrowserView();
}

export function renderBrowserView() {
  const urlInput = $('browserUrlInput');
  const contentEl = $('browserContent');
  const histEl = $('browserHistoryBar');
  if (!contentEl) return;

  if (activeBrowserEntry) {
    if (urlInput && document.activeElement !== urlInput) urlInput.value = activeBrowserEntry.url;
    contentEl.textContent = activeBrowserEntry.content || '(sin contenido textual)';
  } else {
    contentEl.textContent = 'Ingresá una URL pública arriba o pedile a tu Dot que navegue un sitio con browse_url para inspeccionar su contenido acá en vivo.';
  }

  if (histEl) {
    histEl.innerHTML = browserHistory.slice(0, 6).map((h, i) => `
      <button type="button" data-action="select-browser-history" data-idx="${i}" class="px-2 py-0.5 rounded-md text-[10px] truncate max-w-[160px] border ${activeBrowserEntry === h ? 'border-indigo-500 bg-indigo-500/15 text-indigo-300' : 'border-slate-700 text-slate-400 hover:text-slate-200'}">
        🌐 ${esc(h.url.replace(/^https?:\/\//i, ''))}
      </button>`).join('');
  }
}

export function selectBrowserHistory(idx) {
  const item = browserHistory[Number(idx)];
  if (!item) return;
  activeBrowserEntry = item;
  renderBrowserView();
}

export async function navigateDotBrowser(rawUrl, { signal = null } = {}) {
  let clean = String(rawUrl || '').trim();
  if (!clean) return { ok: false, error: 'URL vacía' };
  if (!/^https?:\/\//i.test(clean)) clean = `https://${clean}`;
  let parsed;
  try {
    parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Solo se permiten URLs HTTP/HTTPS');
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }

  const contentEl = $('browserContent');
  if (contentEl) contentEl.textContent = `Navegando ${parsed.toString()}…`;

  // Intentar lector Markdown limpio (r.jina.ai) primero y fallback directo
  const readerUrl = `https://r.jina.ai/${parsed.toString()}`;
  try {
    let res = await fetch(readerUrl, { headers: { Accept: 'text/plain' }, signal });
    if (!res.ok) res = await fetch(parsed.toString(), { signal });
    const text = await res.text();
    const trimmed = text.slice(0, 12000);
    recordBrowserVisit({ url: parsed.toString(), title: parsed.hostname, content: trimmed, status: res.status });
    return { ok: res.ok, status: res.status, url: parsed.toString(), content: trimmed };
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    recordBrowserVisit({ url: parsed.toString(), title: parsed.hostname, content: `No se pudo abrir ${parsed.toString()}: ${e.message}`, status: 0 });
    return { ok: false, url: parsed.toString(), error: e.message };
  }
}

function renderArtifactSelector() {
  const sel = $('artifactSelector');
  if (!sel) return;
  sel.innerHTML = artifacts.map((a, idx) => `<option value="${idx}">${esc(a.title)}</option>`).join('');
  sel.classList.toggle('hidden', artifacts.length === 0);
  $('artifactBadge').textContent = String(artifacts.length);
  $('artifactBadge').classList.toggle('hidden', artifacts.length === 0);
  $('btnCopyArtifact').classList.toggle('hidden', artifacts.length === 0);
  $('btnDownloadArtifact').classList.toggle('hidden', artifacts.length === 0);
  $('btnReloadArtifact').classList.toggle('hidden', artifacts.length === 0);
  if (artifacts.length > 0) {
    if (activeArtifactIndex < 0 || activeArtifactIndex >= artifacts.length) {
      activeArtifactIndex = artifacts.length - 1;
    }
    sel.value = String(activeArtifactIndex);
  }
}

export function syncArtifactsFromThread() {
  const th = getActiveThread();
  const found = [];
  th.messages.forEach((m, mIdx) => {
    if (m.role !== 'assistant' || !m.content) return;
    const regex = /```[ \t]*(html|svg|xml|js|javascript|css|json|md|markdown)?[ \t]*\r?\n([\s\S]*?)```/gi;
    let match;
    let bIdx = 0;
    while ((match = regex.exec(m.content)) !== null) {
      const lang = (match[1] || 'html').toLowerCase();
      const code = match[2].trim();
      if (code.length < 20) continue;
      const titleMatch = code.match(/<title>([^<]+)<\/title>/i);
      found.push({
        id: `${th.id}-${mIdx}-${bIdx++}`,
        title: titleMatch ? titleMatch[1].trim() : `Artefacto ${found.length + 1} (.${lang})`,
        lang,
        code
      });
    }
  });
  artifacts = found;
  for (const artifact of found) {
    if (consoleArtifactIds.has(artifact.id)) continue;
    consoleArtifactIds.add(artifact.id);
    appendConsoleEntry('success', `Código generado: ${artifact.title} (${artifact.lang.toUpperCase()}, ${artifact.code.length} caracteres)`, artifact.code, 'Ver código generado');
  }

  renderArtifactSelector();
  if (artifacts.length > 0) {
    renderComputerView();
  } else if (computerTab === 'preview' || computerTab === 'code') {
    $('computerEmpty')?.classList.remove('hidden');
    $('computerViewport')?.classList.add('hidden');
  }
  renderComputerStatus();
}

export function renderComputerStatus() {
  const bar = $('computerRunStatus');
  const title = $('computerRunTitle');
  const text = $('computerRunText');
  const emptyTitle = $('computerEmptyTitle');
  const emptyText = $('computerEmptyText');
  if (!bar || !title || !text || !emptyTitle || !emptyText) return;
  const run = getActiveRun();
  const dot = getActiveDot();
  const lastMessage = getActiveThread()?.messages?.at(-1);
  bar.classList.toggle('hidden', !run);
  if (run) {
    title.textContent = `${dot.name} está trabajando`;
    text.textContent = `${run.phase || 'Preparando'} · ${formatElapsed(run.startedAt)}`;
    if (!artifacts.length) {
      emptyTitle.textContent = 'Tu Dot está trabajando…';
      emptyText.textContent = 'La vista previa aparecerá acá cuando termine de generar el primer resultado.';
    }
  } else if (!artifacts.length && lastMessage?.error) {
    emptyTitle.textContent = 'La ejecución terminó con un error';
    emptyText.textContent = 'Abrí la Consola o pedile a tu Dot que revise y repare el resultado.';
  } else if (!artifacts.length) {
    emptyTitle.textContent = 'Workspace listo para ejecutar';
    emptyText.textContent = 'Cuando tu Dot escriba código HTML, ejecute JS en sandbox o navegue una web, aparecerá acá en vivo.';
  }
}

export function renderComputerView() {
  const art = artifacts[activeArtifactIndex];
  if (!art) return;
  $('computerEmpty').classList.add('hidden');
  $('computerViewport').classList.remove('hidden');
  const editor = $('codeEditor');
  if (editor) editor.value = art.code;

  const bridgeScript = `<script>
    (function(){
      function safeStr(x){
        if (typeof x !== 'object' || x === null) return String(x);
        try { return JSON.stringify(x); } catch { return '[Objeto]'; }
      }
      window.addEventListener('error', function(e){
        parent.postMessage({ type: 'dot-console', level: 'error', msg: e.message || 'Error en vista previa' }, '*');
      });
      window.addEventListener('unhandledrejection', function(e){
        parent.postMessage({ type: 'dot-console', level: 'error', msg: 'Promise rechazada: ' + safeStr(e.reason) }, '*');
      });
      ['log','warn','error'].forEach(function(l){
        var orig = console[l];
        console[l] = function(){
          var args = Array.prototype.slice.call(arguments);
          orig.apply(console, args);
          parent.postMessage({ type: 'dot-console', level: l, msg: args.map(safeStr).join(' ') }, '*');
        };
      });
    })();
  <\/script>`;

  if (art.lang === 'html' || art.lang === 'svg' || art.code.includes('<html') || art.code.includes('<div')) {
    $('previewFrame').srcdoc = injectBridgeScript(art.code, bridgeScript);
  } else {
    $('previewFrame').srcdoc = `<!doctype html><html><head><meta charset="utf-8">${bridgeScript}</head><body><pre style="font-family:monospace;padding:16px;white-space:pre-wrap">${esc(art.code)}</pre></body></html>`;
  }
  setComputerTab(computerTab);
  renderComputerStatus();
}

export function applyEditedArtifactCode(notify) {
  const editor = $('codeEditor');
  if (!editor) return;
  const nextCode = editor.value;
  if (!artifacts.length) {
    artifacts.push({ id: uid(), title: 'Borrador.html', lang: 'html', code: nextCode });
    activeArtifactIndex = 0;
    renderArtifactSelector();
  } else if (artifacts[activeArtifactIndex]) {
    artifacts[activeArtifactIndex].code = nextCode;
  }
  renderComputerView();
  setComputerTab('preview');
  if (notify) notify('Cambios aplicados en Vista previa');
}

export async function saveArtifactToFolder(notify) {
  const art = artifacts[activeArtifactIndex];
  const editor = $('codeEditor');
  const code = editor ? editor.value : art?.code;
  if (!code) return;
  const defaultName = `${(art?.title || 'app').replace(/[^a-z0-9_-]/gi, '_').toLowerCase()}.${art?.lang || 'html'}`;
  const fname = prompt('Nombre/ruta del archivo en la carpeta conectada:', defaultName);
  if (!fname || !fname.trim()) return;

  const dirHandle = getLocalDirHandle();
  if (dirHandle) {
    try {
      if (await getDirectoryPermission('readwrite', true) !== 'granted') {
        throw new Error('Permiso de escritura denegado.');
      }
      const fh = await getFileHandleByPath(fname.trim(), { create: true });
      const w = await fh.createWritable();
      await w.write(code);
      await w.close();
      if (notify) notify(`Guardado en disco: ${fname.trim()}`);
      appendConsoleEntry('success', `Artefacto guardado en Carpeta PC: ${fname.trim()}`);
      return;
    } catch (e) {
      if (notify) notify(`Error guardando: ${e.message}`);
      return;
    }
  }
  virtualFolderFiles.set(fname.trim(), code);
  if (notify) notify(`Guardado en memoria (${fname.trim()}). Conectá Carpeta PC para escribir en disco.`);
}

export function toggleComputerPanel(show) {
  const p = $('computerPanel');
  if (!p) return;
  const open = show !== undefined ? show : p.classList.contains('hidden');
  p.classList.toggle('hidden', !open);
}

export function setComputerTab(tab) {
  computerTab = ['preview', 'code', 'browser', 'console'].includes(tab) ? tab : 'preview';
  const showViewportAlways = computerTab === 'browser' || computerTab === 'console' || artifacts.length > 0;
  $('computerEmpty')?.classList.toggle('hidden', showViewportAlways);
  $('computerViewport')?.classList.toggle('hidden', !showViewportAlways);

  $('previewFrame')?.classList.toggle('hidden', computerTab !== 'preview');
  $('codeView')?.classList.toggle('hidden', computerTab !== 'code');
  $('browserView')?.classList.toggle('hidden', computerTab !== 'browser');
  $('consoleView')?.classList.toggle('hidden', computerTab !== 'console');

  if (computerTab === 'browser') renderBrowserView();

  const tabs = [
    ['preview', $('tabPreview')],
    ['code', $('tabCode')],
    ['browser', $('tabBrowser')],
    ['console', $('tabConsole')]
  ];
  for (const [id, btn] of tabs) {
    if (!btn) continue;
    const isActive = id === computerTab;
    btn.classList.remove(...(isActive ? INACTIVE_TAB_CLS : ACTIVE_TAB_CLS));
    btn.classList.add(...(isActive ? ACTIVE_TAB_CLS : INACTIVE_TAB_CLS));
  }
}

export function selectArtifact(idx) {
  const n = Number(idx);
  if (Number.isInteger(n) && n >= 0 && n < artifacts.length) {
    activeArtifactIndex = n;
    renderComputerView();
  }
}

export function openCodeInComputer(code, lang = 'html') {
  syncArtifactsFromThread();
  const cleanCode = String(code || '').trim();
  const existingIdx = artifacts.findIndex(a => a.code === cleanCode);
  if (existingIdx >= 0) {
    activeArtifactIndex = existingIdx;
  } else {
    artifacts.push({ id: uid(), title: `Fragmento ${artifacts.length + 1}`, lang: lang || 'html', code: cleanCode });
    activeArtifactIndex = artifacts.length - 1;
  }
  renderArtifactSelector();
  renderComputerView();
  toggleComputerPanel(true);
}

export async function copyArtifactCode(notify) {
  const editor = $('codeEditor');
  const art = artifacts[activeArtifactIndex];
  const text = editor && computerTab === 'code' ? editor.value : art?.code;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    if (notify) notify('Código copiado');
  } catch {
    if (notify) notify('No se pudo copiar al portapapeles');
  }
}

export function downloadArtifact() {
  const art = artifacts[activeArtifactIndex];
  if (!art) return;
  const code = $('codeEditor')?.value || art.code;
  const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = `${art.title.replace(/[^a-z0-9_-]/gi, '_')}.${art.lang || 'html'}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}

export function reloadComputerPreview() {
  const frame = $('previewFrame');
  if (!frame || !artifacts[activeArtifactIndex]) return;
  const src = frame.srcdoc;
  frame.srcdoc = '';
  requestAnimationFrame(() => { frame.srcdoc = src; });
}

export function clearComputerConsole() {
  consoleLogs = [];
  if ($('consoleOutput')) $('consoleOutput').innerHTML = '';
  $('consoleCount')?.classList.add('hidden');
  $('btnAutoFix')?.classList.add('hidden');
}

export function initComputerListeners() {
  window.addEventListener('message', e => {
    const frame = $('previewFrame');
    if (!frame || e.source !== frame.contentWindow) return;
    if (e.data?.type === 'dot-console') {
      appendConsoleEntry(e.data.level, `[Vista previa] ${e.data.msg}`);
      if (e.data.level === 'error') $('btnAutoFix')?.classList.remove('hidden');
    }
  });
}
