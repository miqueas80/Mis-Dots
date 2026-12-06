/**
 * computer.js — Panel "Computadora del Dot": vista previa aislada (sin Quirks Mode),
 * visor de código, consola validada por origen y gestión de artefactos.
 */

import { $, esc, uid, getActiveDot, getActiveThread, getActiveRun, formatElapsed } from './state.js';

let artifacts = [];
let activeArtifactIndex = -1;
let computerTab = 'preview';
let consoleLogs = [];
const consoleArtifactIds = new Set();

const ACTIVE_TAB_CLS = ['bg-white', 'dark:bg-[#1e2636]', 'shadow-sm', 'text-slate-900', 'dark:text-slate-100'];
const INACTIVE_TAB_CLS = ['text-slate-600', 'dark:text-slate-400'];

export function getArtifactsCount() { return artifacts.length; }
export function getLatestArtifact() { return artifacts.length ? artifacts[artifacts.length - 1] : null; }
export function getLastConsoleError() { return consoleLogs.filter(l => l.level === 'error').pop() || null; }

export function injectBridgeScript(htmlCode, bridgeScript) {
  const src = String(htmlCode || '');
  // Si hay <head>, inyectar justo después de <head> para conservar <!doctype html> al principio (evita Quirks Mode)
  if (/<head(?:\s[^>]*)?>/i.test(src)) {
    return src.replace(/<head(?:\s[^>]*)?>/i, match => `${match}\n${bridgeScript}`);
  }
  // Si hay <!doctype ...> sin <head>, inyectar inmediatamente después del doctype
  if (/^\s*<!doctype[^>]*>/i.test(src)) {
    return src.replace(/^\s*<!doctype[^>]*>/i, match => `${match}\n${bridgeScript}`);
  }
  return `<!doctype html>\n<html><head><meta charset="utf-8">${bridgeScript}</head><body>${src}</body></html>`;
}

export function appendConsoleEntry(level, msg, details = '') {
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
    summary.textContent = 'Ver código generado';
    const pre = document.createElement('pre');
    pre.className = 'max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-slate-700/70 p-2 text-[11px] text-slate-300';
    pre.textContent = details;
    detailsEl.append(summary, pre);
    line.appendChild(detailsEl);
  }
  output.appendChild(line);
  output.scrollTop = output.scrollHeight;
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
    appendConsoleEntry('success', `Código generado: ${artifact.title} (${artifact.lang.toUpperCase()}, ${artifact.code.length} caracteres)`, artifact.code);
  }

  renderArtifactSelector();
  if (artifacts.length > 0) {
    renderComputerView();
  } else {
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
    emptyText.textContent = 'Cuando tu Dot escriba código HTML, una app interactiva o un documento estructurado, aparecerá acá en vivo.';
  }
}

export function renderComputerView() {
  const art = artifacts[activeArtifactIndex];
  if (!art) return;
  $('computerEmpty').classList.add('hidden');
  $('computerViewport').classList.remove('hidden');
  $('codeContent').textContent = art.code;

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

export function toggleComputerPanel(show) {
  const p = $('computerPanel');
  if (!p) return;
  const open = show !== undefined ? show : p.classList.contains('hidden');
  p.classList.toggle('hidden', !open);
}

export function setComputerTab(tab) {
  computerTab = ['preview', 'code', 'console'].includes(tab) ? tab : 'preview';
  $('previewFrame')?.classList.toggle('hidden', computerTab !== 'preview');
  $('codeView')?.classList.toggle('hidden', computerTab !== 'code');
  $('consoleView')?.classList.toggle('hidden', computerTab !== 'console');

  const tabs = [
    ['preview', $('tabPreview')],
    ['code', $('tabCode')],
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
  const art = artifacts[activeArtifactIndex];
  if (!art) return;
  try {
    await navigator.clipboard.writeText(art.code);
    if (notify) notify('Código copiado');
  } catch {
    if (notify) notify('No se pudo copiar al portapapeles');
  }
}

export function downloadArtifact() {
  const art = artifacts[activeArtifactIndex];
  if (!art) return;
  const blobUrl = URL.createObjectURL(new Blob([art.code], { type: 'text/plain;charset=utf-8' }));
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
