/**
 * studio-ui.js — Controlador principal de Mis Dots Studio (ES Module).
 * Centraliza renderizado seguro (anti-XSS), delegación de eventos, gestión de modales,
 * orquestación de mensajes, Carpeta PC, Casa 3D y actualizaciones PWA.
 */

import {
  $,
  uid,
  esc,
  PROVIDERS,
  DOT_COLORS,
  DOT_AVATARS,
  studioDb,
  state,
  activeRuns,
  activeSubDots,
  unreadThreads,
  selectedThreadIds,
  providerCooldowns,
  discoveredModelsCache,
  virtualFolderFiles,
  getLocalDirHandle,
  setLocalDirHandle,
  getDotAvatar,
  isThreadBusy,
  isDotBusy,
  getActiveDot,
  getActiveThread,
  getActiveRun,
  formatElapsed,
  persistState,
  getDirectoryPermission,
  normalizeApiBase,
  normalizeProxyBase,
  isInvalidAutoOrPlaceholderModel,
  sanitizeFreeModelsList,
  getProviderFreeModels,
  sanitizeErrorText,
  migrateStateModels,
  getConfiguredProviders,
  resetAllData
} from './state.js';

import {
  clearProviderDiscoveryCache,
  discoverProviderModels,
  rankGatewayFreeModels,
  callSingleProviderStream,
  callModelWithFailover,
  getLastRoutedLabel
} from './providers.js';

import { executeAgentTools } from './agent-tools.js';

import {
  appendConsoleEntry,
  syncArtifactsFromThread,
  renderComputerStatus,
  toggleComputerPanel,
  setComputerTab,
  selectArtifact,
  openCodeInComputer,
  copyArtifactCode,
  downloadArtifact,
  reloadComputerPreview,
  clearComputerConsole,
  getLastConsoleError,
  getArtifactsCount,
  getLatestArtifact,
  initComputerListeners
} from './computer.js';

import {
  openVoiceCallModal,
  toggleVoiceMute,
  endVoiceCall,
  initVoiceCallListeners
} from './voice-call.js';

let pendingAttachments = [];
let threadSelectMode = false;
let toastTimer = null;
let editingProviderKey = 'gemini';
let settingsDraft = null;
let waitingServiceWorker = null;
let updateReloading = false;

function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

function applyTheme() {
  const t = state.cfg.theme;
  const isDark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', isDark);
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = isDark ? '#0d1117' : '#f8fafc';
}

function setRunPhase(threadId, phase) {
  const run = activeRuns.get(threadId);
  if (!run) return;
  run.phase = phase;
  run.updatedAt = Date.now();
  renderActivityPanel();
  if ($('dotWorldModal')?.open) renderDotWorld();
}

function setSubDotBusy(dotId, delta) {
  const next = Math.max(0, (activeSubDots.get(dotId) || 0) + delta);
  if (next === 0) activeSubDots.delete(dotId);
  else activeSubDots.set(dotId, next);
  renderSidebar();
  renderHeader();
  renderActivityPanel();
  if ($('dotWorldModal')?.open) renderDotWorld();
}

// ---------- RENDERIZADO DE PANELES ----------

function renderActivityPanel() {
  const list = $('activityList');
  const badge = $('activityBadge');
  if (!list || !badge) return;
  const dots = state.dots || [];
  const busyCount = dots.filter(d => isDotBusy(d.id)).length;
  badge.textContent = String(busyCount);
  badge.classList.toggle('hidden', busyCount === 0);
  list.innerHTML = dots.map(dot => {
    const run = [...activeRuns.values()].find(item => item.dotId === dot.id);
    const delegated = activeSubDots.get(dot.id) || 0;
    const busy = Boolean(run || delegated);
    const thread = run ? state.threads.find(t => t.id === run.threadId) : state.threads.find(t => t.dotId === dot.id);
    const status = run?.phase || (delegated ? `Delegando ${delegated} tarea${delegated === 1 ? '' : 's'}` : 'Disponible');
    const detail = run ? `${thread?.title || 'Conversación'} · ${formatElapsed(run.startedAt)}` : (busy ? 'Trabajo iniciado por otro Dot' : 'Sin tareas en ejecución');
    const safeColor = /^#[0-9a-f]{3,8}$/i.test(dot.color || '') ? dot.color : '#f97316';
    return `<div class="flex items-center gap-3 p-3 rounded-xl border ${busy ? 'border-indigo-500/30 bg-indigo-500/5' : 'border-slate-200 dark:border-slate-800'}">
      <span class="relative w-10 h-10 rounded-xl flex items-center justify-center flex-none" style="background:${safeColor}1a; border:1px solid ${safeColor}38"><img src="${esc(getDotAvatar(dot))}" alt="${esc(dot.name)}" class="w-9 h-9 object-contain">${busy ? `<span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ${run ? 'animate-pulse' : ''}"></span>` : ''}</span>
      <div class="min-w-0 flex-1"><div class="flex items-center gap-2"><strong class="text-sm truncate">${esc(dot.name)}</strong><span class="text-[10px] font-semibold ${busy ? 'text-indigo-500' : 'text-slate-400'}">${esc(status)}</span></div><div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${esc(detail)}</div></div>
      <div class="flex items-center gap-1.5 flex-none"><button type="button" data-action="view-dot-activity" data-dot-id="${esc(dot.id)}" class="px-2 py-1.5 rounded-lg text-[11px] font-semibold border border-slate-200 dark:border-slate-700 hover:border-indigo-400">Ver</button>${run ? `<button type="button" data-action="cancel-dot-activity" data-dot-id="${esc(dot.id)}" class="px-2 py-1.5 rounded-lg text-[11px] font-semibold text-rose-500 hover:bg-rose-500/10">Parar</button>` : ''}</div>
    </div>`;
  }).join('') || '<div class="text-center text-xs text-slate-400 py-8">Todavía no hay Dots configurados.</div>';
}

function renderSidebar() {
  const activeDot = getActiveDot();
  $('dotsCount').textContent = String(state.dots.length);
  $('dotsList').innerHTML = state.dots.map(d => {
    const active = d.id === activeDot.id;
    const busy = isDotBusy(d.id);
    const hasUnread = !active && state.threads.some(t => t.dotId === d.id && unreadThreads.has(t.id));
    const avatarSrc = getDotAvatar(d);
    const safeColor = /^#[0-9a-f]{3,8}$/i.test(d.color || '') ? d.color : '#f97316';
    return `
      <div data-action="select-dot" data-dot-id="${esc(d.id)}" class="group flex items-center justify-between px-2 py-1.5 rounded-xl cursor-pointer transition ${active ? 'bg-slate-100 dark:bg-[#1b2230] font-semibold shadow-sm' : 'hover:bg-slate-100/60 dark:hover:bg-[#181e2b]'}">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="relative w-9 h-9 rounded-xl flex items-center justify-center flex-none" style="background:${safeColor}1a; border:1px solid ${safeColor}38">
            <img src="${esc(avatarSrc)}" alt="${esc(d.name)}" class="dot-mascot ${busy ? 'dot-mascot-busy' : 'dot-mascot-idle'} w-8 h-8">
            ${busy ? `<span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full animate-ping" style="background:${safeColor}"></span><span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full" style="background:${safeColor}"></span>` : ''}
          </span>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-xs truncate">${esc(d.name)}</span>
              ${busy ? '<span class="text-[9px] px-1.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-500 font-semibold whitespace-nowrap">Activo</span>' : ''}
              ${!busy && hasUnread ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-none" title="Respuesta lista"></span>' : ''}
            </div>
            <div class="text-[10px] text-slate-400 truncate font-normal">${esc(d.role || 'Agente')}</div>
          </div>
        </div>
        <button type="button" data-action="edit-dot" data-dot-id="${esc(d.id)}" class="opacity-0 group-hover:opacity-100 p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200" title="Configurar Dot">⚙</button>
      </div>`;
  }).join('');

  const dotThreads = state.threads.filter(t => t.dotId === activeDot.id).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const bulkBar = $('threadsBulkBar');
  if (bulkBar) {
    bulkBar.classList.toggle('hidden', !threadSelectMode);
    $('selectedThreadsCount').textContent = String([...selectedThreadIds].filter(id => dotThreads.some(t => t.id === id)).length);
    const toggleBtn = $('btnToggleSelectThreads');
    if (toggleBtn) toggleBtn.textContent = threadSelectMode ? 'Listo' : 'Borrar';
  }
  $('threadsList').innerHTML = dotThreads.map(t => {
    const active = t.id === state.activeThreadId;
    const tBusy = isThreadBusy(t.id);
    const tUnread = !active && unreadThreads.has(t.id);
    const isChecked = selectedThreadIds.has(t.id);
    if (threadSelectMode) {
      return `
        <label class="flex items-center justify-between px-2.5 py-2 rounded-xl cursor-pointer text-xs transition ${isChecked ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300 font-medium border border-rose-500/30' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/60 dark:hover:bg-[#181e2b]'}">
          <div class="flex items-center gap-2 min-w-0 pr-2">
            <input type="checkbox" data-action="toggle-thread-select" data-thread-id="${esc(t.id)}" ${isChecked ? 'checked' : ''} class="rounded text-rose-600 flex-none">
            <span class="truncate">${esc(t.title || 'Conversación')}</span>
          </div>
          <span class="text-[10px] text-slate-400 flex-none">${(t.messages || []).length}</span>
        </label>`;
    }
    return `
      <div data-action="select-thread" data-thread-id="${esc(t.id)}" class="group flex items-center justify-between px-2.5 py-2 rounded-xl cursor-pointer text-xs transition ${active ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-semibold' : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/60 dark:hover:bg-[#181e2b]'}">
        <div class="flex items-center gap-1.5 min-w-0 pr-2">
          ${tBusy ? '<span class="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-ping flex-none"></span>' : (tUnread ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 flex-none"></span>' : '')}
          <span class="truncate">${esc(t.title || 'Conversación')}</span>
        </div>
        <button type="button" data-action="delete-thread" data-thread-id="${esc(t.id)}" class="p-1 rounded-md text-slate-400/70 sm:opacity-0 sm:group-hover:opacity-100 hover:text-rose-500 hover:bg-rose-500/10 transition flex-none" title="Borrar chat" aria-label="Borrar chat">
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>
        </button>
      </div>`;
  }).join('');
  renderActivityPanel();
}

function renderHeader() {
  const dot = getActiveDot();
  const th = getActiveThread();
  const threadBusy = isThreadBusy(th.id);
  const dotBusy = isDotBusy(dot.id);
  const otherBusyDots = state.dots.filter(d => d.id !== dot.id && isDotBusy(d.id));

  document.documentElement.style.setProperty('--dot-accent', dot.color);
  const headerImg = $('headerDotImg');
  if (headerImg) {
    headerImg.src = getDotAvatar(dot);
    headerImg.alt = dot.name;
  }
  $('headerAvatar').style.background = `${dot.color}1c`;
  $('headerDotName').textContent = dot.name;
  $('headerDotBadge').textContent = dot.role || 'Agente';
  $('headerStatus').textContent = threadBusy || dotBusy
    ? (otherBusyDots.length ? `Trabajando… (+${otherBusyDots.length} en paralelo)` : 'Trabajando…')
    : (otherBusyDots.length ? `Listo · ${otherBusyDots.map(d => '@' + d.name).join(', ')} trabajando` : 'Listo');
  $('headerThreadTitle').textContent = th.title || 'Conversación';
  $('headerAvatar').classList.toggle('busy', threadBusy || dotBusy);
  if ($('dotWorldModal')?.open) renderDotWorld();

  const configured = getConfiguredProviders();
  const hasKey = configured.length > 0;
  const backupCount = Math.max(0, configured.length - 1);

  $('apiLed').className = `w-2.5 h-2.5 rounded-full flex-none ${hasKey ? 'bg-emerald-400' : 'bg-amber-400'}`;
  $('apiProviderLabel').textContent = hasKey
    ? `${PROVIDERS[state.cfg.provider]?.label || state.cfg.provider}${backupCount > 0 ? ` (+${backupCount} resp.)` : ''}`
    : 'Desconectado';
  $('apiModelLabel').textContent = hasKey
    ? (state.cfg.routingMode === 'manual' ? state.cfg.model : (getLastRoutedLabel() || 'Auto · Esfuerzo y disponibilidad'))
    : 'Configurar clave API';
  $('demoBanner').classList.toggle('hidden', hasKey);

  $('autoModeState').textContent = state.cfg.autoMode ? 'ON' : 'OFF';
  $('webSearchState').textContent = state.cfg.webSearch ? 'ON' : 'OFF';

  const memCount = (state.memories[dot.id] || []).length + (state.knowledgeDocs[dot.id] || []).length;
  $('memoryBadge').textContent = String(memCount);
  $('memoryBadge').classList.toggle('hidden', memCount === 0);

  const schedCount = (state.schedules || []).length;
  $('scheduleBadge').textContent = String(schedCount);
  $('scheduleBadge').classList.toggle('hidden', schedCount === 0);

  const dirHandle = getLocalDirHandle();
  if (dirHandle) {
    $('mountLabel').textContent = dirHandle.name;
    $('mountStatusTag').textContent = 'Conectada';
  } else if (virtualFolderFiles.size > 0) {
    $('mountLabel').textContent = `Carpeta (${virtualFolderFiles.size})`;
    $('mountStatusTag').textContent = 'Cargada';
  } else {
    $('mountLabel').textContent = 'Carpeta PC';
    $('mountStatusTag').textContent = 'Conectar';
  }

  $('sendIcon').classList.toggle('hidden', threadBusy);
  $('stopIcon').classList.toggle('hidden', !threadBusy);
  renderComputerStatus();
}

function renderMarkdown(src) {
  const parts = String(src || '').split(/```/);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const langMatch = part.match(/^[ \t]*([a-zA-Z0-9_-]+)[ \t]*\r?\n/);
      const lang = langMatch ? langMatch[1] : 'code';
      const code = part.replace(/^[ \t]*(?:[a-zA-Z0-9_-]+)?[ \t]*\r?\n/, '');
      return `<pre class="bg-[#0b0f17] text-slate-200"><div class="px-3 py-1.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between text-[11px] text-slate-400 font-mono"><span>${esc(lang)}</span><button type="button" data-action="open-code-in-computer" data-lang="${esc(lang)}" class="text-indigo-400 hover:underline">Abrir en Computadora ↗</button></div><code class="block p-3 overflow-x-auto text-xs font-mono">${esc(code)}</code></pre>`;
    }
    return esc(part)
      .replace(/\[\[[A-Z_]+:[\s\S]*?\]\]/g, '')
      .split(/\n{2,}/)
      .filter(Boolean)
      .map(p => `<p>${p
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
        .replace(/\n/g, '<br>')}</p>`)
      .join('');
  }).join('');
}

function fillBotMessage(body, m, streaming) {
  const toolsHtml = (m.tools || []).length
    ? `<div class="flex flex-wrap gap-1.5 mb-2">${m.tools.map(t => `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">⚙ ${esc(t)}</span>`).join('')}</div>`
    : '';
  const visibleContent = String(m.content || '')
    .replace(/\[\[(?:ASK_DOT|TASK_PLAN|SAVE_MEMORY|CALC|NOTIFY|CLIPBOARD|FETCH_URL|FS_LIST|FS_READ|FS_WRITE|SEARCH_VAULT|LOAD_SKILL|EXECUTE_CONNECTOR|READ_CCR):?[\s\S]*?\]\]/gi, '')
    .trim();
  body.innerHTML = toolsHtml + renderMarkdown(visibleContent) + (streaming ? '<span class="inline-block w-2 h-2 rounded-full bg-indigo-500 animate-ping ml-1"></span>' : '');
}

function createMessageNode(m) {
  const wrap = document.createElement('div');
  if (m.role === 'user') {
    wrap.className = 'max-w-4xl mx-auto flex justify-end';
    const bubble = document.createElement('div');
    bubble.className = 'max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-br-sm px-4 py-2.5 bg-indigo-600 text-white text-sm leading-relaxed shadow-sm whitespace-pre-wrap break-words';
    if (m.attachments && m.attachments.length) {
      const attBox = document.createElement('div');
      attBox.className = 'flex flex-wrap gap-1.5 mb-2';
      m.attachments.forEach(a => {
        if (a.kind === 'image') {
          const img = document.createElement('img');
          img.src = `data:${a.mime};base64,${a.data}`;
          img.className = 'max-h-40 rounded-lg border border-white/20';
          attBox.appendChild(img);
        } else {
          const chip = document.createElement('span');
          chip.className = 'px-2 py-0.5 rounded-md bg-white/15 text-[11px] font-mono';
          chip.textContent = `📎 ${a.name}`;
          attBox.appendChild(chip);
        }
      });
      bubble.appendChild(attBox);
    }
    if (m.content) bubble.appendChild(document.createTextNode(m.content));
    wrap.appendChild(bubble);
    return wrap;
  }

  const authorDot = state.dots.find(d => d.id === m.dotId) || getActiveDot();
  const activeRun = getActiveRun();
  const isStreamingMsg = Boolean(m._streaming || (activeRun && activeRun.replyId === m.id));
  const authorAvatar = getDotAvatar(authorDot);
  const safeColor = /^#[0-9a-f]{3,8}$/i.test(authorDot.color || '') ? authorDot.color : '#f97316';
  wrap.dataset.msgId = m.id;
  wrap.className = 'max-w-4xl mx-auto flex items-start gap-3';
  wrap.innerHTML = `
    <span class="w-9 h-9 rounded-xl mt-0.5 flex items-center justify-center flex-none shadow-sm" style="background:${safeColor}1c; border:1px solid ${safeColor}38">
      <img src="${esc(authorAvatar)}" alt="${esc(authorDot.name)}" class="dot-mascot ${isStreamingMsg ? 'dot-mascot-busy' : 'dot-mascot-idle'} w-8 h-8">
    </span>
    <div class="flex-1 min-w-0 space-y-1">
      <div class="flex items-center flex-wrap gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
        <span>${esc(authorDot.name)}</span>
        <span class="font-normal text-[10px] px-1.5 py-0.5 rounded-full bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400">${esc(authorDot.role || 'Agente')}</span>
        ${m.delegatedBy ? `<span class="font-medium text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">🤝 Colaborando con @${esc(m.delegatedBy)}</span>` : ''}
      </div>
      <div class="bot-body md-body text-sm sm:text-[15px] leading-relaxed ${m.error ? 'text-rose-500' : ''}"></div>
    </div>`;
  const body = wrap.querySelector('.bot-body');
  fillBotMessage(body, m, isStreamingMsg);
  wrap._body = body;
  return wrap;
}

function updateMessageInDom(threadId, msgObj, streaming) {
  msgObj._streaming = Boolean(streaming);
  if (state.activeThreadId !== threadId) return;
  const log = $('chatLog');
  let node = log.querySelector(`[data-msg-id="${CSS.escape(msgObj.id)}"]`);
  if (!node) {
    node = createMessageNode(msgObj);
    log.appendChild(node);
  } else if (node._body) {
    fillBotMessage(node._body, msgObj, streaming);
    const img = node.querySelector('.dot-mascot');
    if (img) {
      img.classList.toggle('dot-mascot-busy', Boolean(streaming));
      img.classList.toggle('dot-mascot-idle', !streaming);
    }
  }
  log.scrollTop = log.scrollHeight;
}

function renderChat() {
  const log = $('chatLog');
  const th = getActiveThread();
  const dot = getActiveDot();
  log.innerHTML = '';

  if (!th.messages.length) {
    const heroAvatar = getDotAvatar(dot);
    const safeColor = /^#[0-9a-f]{3,8}$/i.test(dot.color || '') ? dot.color : '#f97316';
    log.innerHTML = `
      <div class="max-w-xl mx-auto my-auto py-8 text-center space-y-5">
        <div class="relative w-28 h-28 rounded-3xl mx-auto flex items-center justify-center shadow-md" style="background: radial-gradient(circle at 50% 45%, ${safeColor}38, ${safeColor}0d 72%); border: 1px solid ${safeColor}44">
          <img src="${esc(heroAvatar)}" alt="${esc(dot.name)}" class="dot-mascot dot-mascot-idle w-24 h-24">
        </div>
        <div class="space-y-1.5">
          <h2 class="text-xl font-bold tracking-tight">Hola, soy ${esc(dot.name)}</h2>
          <p class="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            ${esc(dot.system)}
          </p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-left text-xs">
          <button type="button" data-quick-prompt="Creá una app web interactiva de tablero Kanban con columnas Por hacer, En progreso y Hecho" class="p-3 rounded-xl bg-white dark:bg-[#161b26] border border-slate-200 dark:border-slate-800 hover:border-indigo-400 transition">
            <div class="font-semibold mb-0.5">⚡ Crear app en Computadora</div>
            <div class="text-slate-400">Generar tablero Kanban interactivo en vivo</div>
          </button>
          <button type="button" data-quick-prompt="@Scout investigá las últimas tendencias en agentes autónomos de IA y armá un cuadro comparativo" class="p-3 rounded-xl bg-white dark:bg-[#161b26] border border-slate-200 dark:border-slate-800 hover:border-indigo-400 transition">
            <div class="font-semibold mb-0.5">🤝 Colaborar con @Scout</div>
            <div class="text-slate-400">Delegar investigación a otro especialista</div>
          </button>
        </div>
      </div>`;
    syncArtifactsFromThread();
    return;
  }

  th.messages.forEach(m => log.appendChild(createMessageNode(m)));
  log.scrollTop = log.scrollHeight;
  syncArtifactsFromThread();
}

// ---------- FLUJO DE MENSAJES Y DEMO ----------

async function runDemoSimulation(dot, userText, reply, onProgress) {
  const wantsKanban = /\bkanban\b|\btablero\b/i.test(userText);
  const demoResponse = wantsKanban
    ? `¡Listo! Armé un tablero Kanban interactivo en tu **Computadora** para que puedas agregar y mover tareas:\n\n\`\`\`html\n<!doctype html>\n<html><head><meta charset="utf-8"><title>Tablero Kanban</title>\n<style>body{font-family:system-ui;background:#0f172a;color:#f8fafc;padding:20px;margin:0}.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.col{background:#1e293b;padding:14px;border-radius:12px;min-height:240px}.card{background:#334155;padding:10px;border-radius:8px;margin-bottom:8px;cursor:pointer}input{padding:8px;border-radius:8px;border:0;width:70%}button{padding:8px 14px;border-radius:8px;border:0;background:#6366f1;color:#fff;cursor:pointer}</style></head>\n<body><h2>📋 Tablero de ${esc(dot.name)}</h2><div style="margin-bottom:14px"><input id="t" placeholder="Nueva tarea..."><button onclick="add()">Agregar</button></div><div class="cols"><div class="col" id="c1"><h3>Por hacer</h3><div class="card" onclick="move(this)">Revisar arquitectura</div></div><div class="col" id="c2"><h3>En progreso</h3></div><div class="col" id="c3"><h3>Hecho</h3></div></div><script>function add(){const v=document.getElementById('t').value;if(!v)return;const d=document.createElement('div');d.className='card';d.textContent=v;d.onclick=()=>move(d);document.getElementById('c1').appendChild(d);document.getElementById('t').value='';}function move(el){const p=el.parentElement.id;document.getElementById(p==='c1'?'c2':p==='c2'?'c3':'c1').appendChild(el);}<\/script></body></html>\n\`\`\``
    : `Estoy en modo **Desconectado**: no detecté ninguna clave API válida. No voy a fabricar una respuesta ni código de ejemplo para este pedido. Cargá una clave en **Configurar clave API** (abajo a la izquierda) y volvé a enviarlo para activar la respuesta real, la Computadora y la delegación entre Dots.`;

  for (const chunk of demoResponse.split(/(?<=\s)/)) {
    reply.content += chunk;
    onProgress();
    await new Promise(r => setTimeout(r, 18));
  }
}

export async function sendMessage(rawText, runOpts = {}) {
  let text = String(rawText || '').trim();
  const atts = runOpts.ignoreAttachments ? [] : [...pendingAttachments];
  if (!runOpts.ignoreAttachments) {
    pendingAttachments = [];
    renderAttachmentTray();
  }
  if (!text && !atts.length) return;

  let th;
  let dot;
  if (runOpts.targetDotId) {
    dot = state.dots.find(d => d.id === runOpts.targetDotId) || getActiveDot();
    th = state.threads.find(t => t.dotId === dot.id);
    if (!th) {
      th = { id: uid(), dotId: dot.id, title: 'Nueva sesión', updatedAt: Date.now(), messages: [] };
      state.threads.unshift(th);
    }
  } else {
    th = getActiveThread();
    dot = getActiveDot();
  }

  const mentionMatch = text.match(/^@([a-zA-Z0-9_-]+)\s+([\s\S]+)/);
  if (mentionMatch) {
    const target = state.dots.find(d => d.name.toLowerCase() === mentionMatch[1].toLowerCase());
    if (target) {
      dot = target;
      text = mentionMatch[2].trim();
    }
  }

  if (isThreadBusy(th.id)) {
    toast(`${dot.name} ya está trabajando en esta conversación. Podés cambiar a otro Dot en el panel izquierdo para darle otra tarea en paralelo.`);
    return;
  }

  if (th.messages.length === 0 && text) {
    th.title = text.slice(0, 36) + (text.length > 36 ? '…' : '');
  }

  const userMsg = { id: uid(), role: 'user', content: text, attachments: atts };
  th.messages.push(userMsg);
  let reply = { id: uid(), role: 'assistant', dotId: dot.id, content: '', tools: [], toolCalls: [], _streaming: true };
  th.messages.push(reply);
  th.updatedAt = Date.now();

  const controller = new AbortController();
  activeRuns.set(th.id, { dotId: dot.id, threadId: th.id, controller, replyId: reply.id, phase: 'Preparando', startedAt: Date.now() });
  renderSidebar();
  renderHeader();
  if ($('dotWorldModal')?.open) renderDotWorld();
  if (state.activeThreadId === th.id) renderChat();

  const onProgress = () => updateMessageInDom(th.id, reply, true);

  try {
    const hasKeys = getConfiguredProviders().length > 0;
    if (!hasKeys) {
      setRunPhase(th.id, 'Simulando demo');
      await runDemoSimulation(dot, text, reply, onProgress);
    } else {
      setRunPhase(th.id, 'Pensando');
      const maxSteps = state.cfg.autoMode ? 8 : 1;
      const loopHistory = th.messages.slice(0, -1).filter(m => !m.error);
      for (let step = 0; step < maxSteps; step++) {
        if (step > 0) {
          if (reply.content.trim()) {
            updateMessageInDom(th.id, reply, false);
            reply = { id: uid(), role: 'assistant', dotId: dot.id, content: '', tools: [], toolCalls: [], _streaming: true };
            th.messages.push(reply);
            const run = activeRuns.get(th.id);
            if (run) run.replyId = reply.id;
            updateMessageInDom(th.id, reply, true);
          } else {
            reply.content = '';
            reply.toolCalls = [];
          }
        }
        await callModelWithFailover(dot, loopHistory, reply, onProgress, step, { signal: controller.signal });
        setRunPhase(th.id, 'Ejecutando herramientas');
        const toolCtx = { thread: th, signal: controller.signal, depth: 0, callStack: new Set([dot.id]), insertedSubMessages: false, delegatedDots: [] };
        const observations = await executeAgentTools(dot, reply, toolCtx, {
          updateMessageInDom,
          setSubDotBusy,
          appendConsoleEntry,
          renderChat
        });
        setRunPhase(th.id, 'Revisando resultado');

        // Si hubo delegación única que ya dejó código en pantalla y no hay otras herramientas, evitar segundo turno innecesario
        if (toolCtx.insertedSubMessages && toolCtx.delegatedDots.length === 1 && observations.length === 1) {
          const singleName = toolCtx.delegatedDots[0];
          const delegated = [...th.messages].reverse().find(m => m.delegatedBy === dot.name && m.content?.trim());
          if (delegated && /```[\s\S]*?```/.test(delegated.content)) {
            const cleanText = String(reply.content || '').replace(/\[\[ASK_DOT:[\s\S]*?\]\]/gi, '').trim();
            if (!cleanText) {
              reply.content = `Delegué la tarea a @${singleName}. Su resultado quedó arriba y está disponible en la Computadora.`;
            }
            updateMessageInDom(th.id, reply, false);
            break;
          }
        }

        updateMessageInDom(th.id, reply, false);
        if (!observations.length) break;
        loopHistory.push({ role: 'assistant', content: reply.content || '(herramientas invocadas)' });
        loopHistory.push({ role: 'user', content: `Observaciones de herramientas y respuestas de compañeros:\n${observations.join('\n\n')}` });
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      reply.error = true;
      reply.content = (reply.content ? reply.content + '\n\n' : '') + `⚠️ ${err.message}`;
    }
  } finally {
    reply._streaming = false;
    activeRuns.delete(th.id);
    renderActivityPanel();
    if ($('dotWorldModal')?.open) renderDotWorld();
    if (state.activeThreadId !== th.id) {
      unreadThreads.add(th.id);
      toast(`✓ @${dot.name} terminó su tarea`);
    }
    await persistState();
    renderSidebar();
    renderHeader();
    if (state.activeThreadId === th.id) {
      renderChat();
      const latest = getLatestArtifact();
      if (latest && /html|svg/.test(latest.lang)) {
        toggleComputerPanel(true);
      }
      const artCount = getArtifactsCount();
      appendConsoleEntry(
        reply.error ? 'error' : 'success',
        reply.error
          ? `@${dot.name} terminó con error.`
          : `@${dot.name} terminó la ejecución${artCount ? ` · ${artCount} artefacto(s) disponible(s)` : ' · sin artefactos de código'}.`
      );
    }
  }
}

// ---------- ADJUNTOS ----------

async function handleFiles(fileList) {
  for (const f of Array.from(fileList || [])) {
    if (f.size > 15 * 1024 * 1024) { toast(`${f.name} supera 15 MB.`); continue; }
    const att = { id: uid(), name: f.name, mime: f.type || 'application/octet-stream' };
    if (f.type.startsWith('image/')) {
      att.kind = 'image';
      att.data = await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result || '').split(',')[1] || ''); r.readAsDataURL(f); });
    } else if (f.type.startsWith('text/') || /\.(md|json|csv|js|ts|py|html|css)$/i.test(f.name)) {
      att.kind = 'text';
      att.text = await f.text();
    } else {
      att.kind = 'file';
      att.data = await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result || '').split(',')[1] || ''); r.readAsDataURL(f); });
    }
    pendingAttachments.push(att);
  }
  renderAttachmentTray();
}

function renderAttachmentTray() {
  const tray = $('attachmentTray');
  if (!tray) return;
  tray.classList.toggle('hidden', pendingAttachments.length === 0);
  tray.innerHTML = pendingAttachments.map(a => `
    <div class="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white dark:bg-[#161b26] border border-slate-200 dark:border-slate-800 text-xs">
      <span class="truncate max-w-[140px]">📎 ${esc(a.name)}</span>
      <button type="button" data-action="remove-attachment" data-att-id="${esc(a.id)}" class="text-slate-400 hover:text-rose-500">✕</button>
    </div>`).join('');
}

// ---------- NAVEGACIÓN Y GESTIÓN DE HILOS ----------

function quickPrompt(txt) {
  $('msgInput').value = txt;
  $('composerForm').requestSubmit();
}

function toggleLeftSidebar(show) {
  const sb = $('leftSidebar');
  const bd = $('leftBackdrop');
  const open = show !== undefined ? show : sb.classList.contains('-translate-x-full');
  sb.classList.toggle('-translate-x-full', !open);
  bd.classList.toggle('hidden', !open);
}

function selectDot(id) {
  state.activeDotId = id;
  const th = state.threads.find(t => t.dotId === id);
  if (th) {
    state.activeThreadId = th.id;
    unreadThreads.delete(th.id);
  } else {
    const newTh = { id: uid(), dotId: id, title: 'Nueva sesión', updatedAt: Date.now(), messages: [] };
    state.threads.unshift(newTh);
    state.activeThreadId = newTh.id;
  }
  toggleLeftSidebar(false);
  renderSidebar(); renderHeader(); renderChat(); persistState();
}

function selectThread(id) {
  state.activeThreadId = id;
  unreadThreads.delete(id);
  toggleLeftSidebar(false);
  renderSidebar(); renderHeader(); renderChat(); persistState();
}

function createNewThread() {
  const dot = getActiveDot();
  const th = { id: uid(), dotId: dot.id, title: 'Nueva sesión', updatedAt: Date.now(), messages: [] };
  state.threads.unshift(th);
  state.activeThreadId = th.id;
  renderSidebar(); renderHeader(); renderChat(); persistState();
}

function removeThreadsByIds(ids) {
  const idSet = new Set(ids);
  if (!idSet.size) return 0;
  for (const id of idSet) {
    const run = activeRuns.get(id);
    if (run) {
      try { run.controller.abort(); } catch {}
      activeRuns.delete(id);
    }
    unreadThreads.delete(id);
    selectedThreadIds.delete(id);
  }
  const before = state.threads.length;
  state.threads = state.threads.filter(t => !idSet.has(t.id));
  const removed = before - state.threads.length;
  if (idSet.has(state.activeThreadId)) state.activeThreadId = '';
  getActiveThread();
  return removed;
}

function toggleThreadSelectMode(force) {
  threadSelectMode = force !== undefined ? Boolean(force) : !threadSelectMode;
  if (!threadSelectMode) selectedThreadIds.clear();
  renderSidebar();
}

function toggleThreadSelection(id) {
  if (selectedThreadIds.has(id)) selectedThreadIds.delete(id);
  else selectedThreadIds.add(id);
  renderSidebar();
}

function deleteThread(id) {
  const target = state.threads.find(t => t.id === id);
  if (!target) return;
  if ((target.messages || []).length > 0) {
    if (!confirm(`¿Borrar el chat "${target.title || 'Conversación'}"?`)) return;
  }
  removeThreadsByIds([id]);
  renderSidebar(); renderHeader(); renderChat(); persistState();
  toast('Chat borrado');
}

function deleteSelectedThreads() {
  const activeDot = getActiveDot();
  const toDelete = [...selectedThreadIds].filter(id => state.threads.some(t => t.id === id && t.dotId === activeDot.id));
  if (!toDelete.length) {
    toast('Seleccioná al menos un chat para borrar');
    return;
  }
  if (!confirm(`¿Borrar ${toDelete.length} chat${toDelete.length === 1 ? '' : 's'} seleccionado${toDelete.length === 1 ? '' : 's'}?`)) return;
  const count = removeThreadsByIds(toDelete);
  threadSelectMode = false;
  selectedThreadIds.clear();
  renderSidebar(); renderHeader(); renderChat(); persistState();
  toast(`${count} chat${count === 1 ? '' : 's'} borrado${count === 1 ? '' : 's'}`);
}

function deleteAllDotThreads() {
  const activeDot = getActiveDot();
  const dotThreadIds = state.threads.filter(t => t.dotId === activeDot.id).map(t => t.id);
  if (!dotThreadIds.length) return;
  if (!confirm(`¿Borrar todos los chats (${dotThreadIds.length}) de ${activeDot.name}?`)) return;
  const count = removeThreadsByIds(dotThreadIds);
  threadSelectMode = false;
  selectedThreadIds.clear();
  renderSidebar(); renderHeader(); renderChat(); persistState();
  toast(`${count} chat${count === 1 ? '' : 's'} de ${activeDot.name} borrado${count === 1 ? '' : 's'}`);
}

function closeToolsMenu() {
  $('toolsDropdown')?.classList.add('hidden');
}

// ---------- CARPETA LOCAL PC ----------

async function mountLocalFolder() {
  if ('showDirectoryPicker' in window) {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      setLocalDirHandle(handle);
      const permission = await getDirectoryPermission('readwrite', true);
      if (permission !== 'granted') {
        setLocalDirHandle(null);
        renderHeader();
        toast('La carpeta no concedió permiso de lectura y escritura');
        return;
      }
      try { await studioDb.set('local_dir_handle', handle); } catch {}
      renderHeader();
      toast(`Carpeta "${handle.name}" conectada con escritura`);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
      toast(`No se pudo conectar la carpeta: ${e.message || 'permiso rechazado'}`);
      return;
    }
  }
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.webkitdirectory = true;
  inp.onchange = async () => {
    virtualFolderFiles.clear();
    for (const f of Array.from(inp.files || [])) {
      if (f.size < 512 * 1024) virtualFolderFiles.set(f.webkitRelativePath || f.name, await f.text());
    }
    renderHeader();
    toast(`${virtualFolderFiles.size} archivos cargados como copia de solo lectura`);
  };
  inp.click();
}

// ---------- BÓVEDA DE APIS (CON BORRADOR TRANSACCIONAL PARA "CANCELAR") ----------

function shouldShowBaseInput(p) {
  return ['openai', 'groq', 'xkiro', 'nvidia', 'qwen', 'kimi', 'glm', 'deepseek'].includes(p);
}

function getDraftFreeModels(p) {
  const entry = settingsDraft?.vault?.[p];
  return sanitizeFreeModelsList(entry?.freeModels, p);
}

function syncDraftVaultFromInputs() {
  if (!settingsDraft) return;
  if (!settingsDraft.vault) settingsDraft.vault = {};
  const p = editingProviderKey;
  const cleanBase = $('cfgBase').value.trim()
    ? normalizeApiBase($('cfgBase').value.trim(), PROVIDERS[p].base)
    : PROVIDERS[p].base;
  const freeModels = sanitizeFreeModelsList($('cfgFreeModels').value, p);
  const rawManual = $('cfgModel').value.trim();
  const cleanModel = isInvalidAutoOrPlaceholderModel(rawManual) ? freeModels[0] : rawManual;
  settingsDraft.vault[p] = {
    key: $('cfgKey').value.trim(),
    model: cleanModel,
    base: cleanBase,
    freeModels
  };
  settingsDraft.corsBridge = $('cfgCorsBridge').checked;
  settingsDraft.corsProxyUrl = normalizeProxyBase($('cfgCorsProxy').value);
}

function renderVaultStatusGrid() {
  const vault = settingsDraft?.vault || state.cfg.vault || {};
  const now = Date.now();
  $('vaultStatusGrid').innerHTML = Object.entries(PROVIDERS).map(([k, info]) => {
    const has = Boolean(vault[k]?.key?.trim());
    const cooling = (providerCooldowns.get(k) || 0) > now;
    const isSelected = k === editingProviderKey;
    const badge = !has ? '○ Vacía' : (cooling ? '⏳ Pausa' : '● Lista');
    const cls = !has
      ? 'border-slate-200 dark:border-slate-800 text-slate-400'
      : (cooling
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300');
    return `<button type="button" data-action="select-vault-provider" data-provider="${esc(k)}" class="px-2 py-1 rounded-lg border text-[11px] flex items-center justify-between text-left transition ${cls} ${isSelected ? 'ring-1 ring-indigo-500' : ''}">
      <span class="truncate">${esc(info.short)}</span>
      <span class="whitespace-nowrap ml-1">${badge}</span>
    </button>`;
  }).join('');
}

function onProviderChange() {
  syncDraftVaultFromInputs();
  const p = $('cfgProvider').value;
  editingProviderKey = p;
  const entry = settingsDraft?.vault?.[p] || PROVIDERS[p];
  const freeModels = getDraftFreeModels(p);
  $('cfgBase').value = entry.base || PROVIDERS[p].base;
  $('cfgKey').value = entry.key || '';
  $('cfgModel').value = isInvalidAutoOrPlaceholderModel(entry.model) ? freeModels[0] : entry.model;
  $('cfgFreeModels').value = freeModels.join(', ');
  $('cfgBaseWrap').classList.toggle('hidden', !shouldShowBaseInput(p));
  $('keyTestResult').classList.add('hidden');
  renderVaultStatusGrid();
}

function onRoutingModeChange() {
  const isManual = $('cfgRoutingMode').value === 'manual';
  $('cfgModelWrap').classList.toggle('hidden', !isManual);
  $('cfgFreeModelsWrap').classList.toggle('hidden', isManual);
}

function openGlobalSettings() {
  settingsDraft = structuredClone(state.cfg);
  editingProviderKey = settingsDraft.provider;
  if (!settingsDraft.vault) settingsDraft.vault = {};
  if (!settingsDraft.vault[editingProviderKey]?.key && settingsDraft.key) {
    settingsDraft.vault[editingProviderKey] = {
      key: settingsDraft.key,
      model: settingsDraft.model,
      base: settingsDraft.base,
      freeModels: getProviderFreeModels(editingProviderKey)
    };
  }
  const entry = settingsDraft.vault[editingProviderKey] || PROVIDERS[editingProviderKey];
  const freeModels = getDraftFreeModels(editingProviderKey);
  $('cfgProvider').value = editingProviderKey;
  $('cfgBase').value = entry.base || PROVIDERS[editingProviderKey].base;
  $('cfgKey').value = entry.key || '';
  $('cfgModel').value = isInvalidAutoOrPlaceholderModel(entry.model) ? freeModels[0] : entry.model;
  $('cfgFreeModels').value = freeModels.join(', ');
  $('cfgRoutingMode').value = settingsDraft.routingMode || 'auto';
  $('cfgTheme').value = settingsDraft.theme;
  $('cfgAutoFailover').checked = settingsDraft.autoFailover !== false;
  $('cfgCorsBridge').checked = settingsDraft.corsBridge !== false;
  $('cfgCorsProxy').value = settingsDraft.corsProxyUrl || '';
  $('cfgBaseWrap').classList.toggle('hidden', !shouldShowBaseInput(editingProviderKey));
  onRoutingModeChange();
  $('keyTestResult').classList.add('hidden');
  renderVaultStatusGrid();
  const modal = $('globalSettingsModal');
  if (!modal.open) modal.showModal();
}

async function saveGlobalSettings() {
  syncDraftVaultFromInputs();
  providerCooldowns.clear();
  discoveredModelsCache.clear();
  const p = $('cfgProvider').value;
  const activeEntry = settingsDraft.vault[p] || {};
  const freeModels = getDraftFreeModels(p);
  state.cfg = {
    ...settingsDraft,
    provider: p,
    base: activeEntry.base || PROVIDERS[p].base,
    key: activeEntry.key || '',
    model: isInvalidAutoOrPlaceholderModel(activeEntry.model) ? freeModels[0] : activeEntry.model,
    routingMode: $('cfgRoutingMode').value || 'auto',
    theme: $('cfgTheme').value,
    autoFailover: $('cfgAutoFailover').checked,
    corsBridge: $('cfgCorsBridge').checked,
    corsProxyUrl: normalizeProxyBase($('cfgCorsProxy').value)
  };
  settingsDraft = null;
  applyTheme();
  await persistState();
  renderSidebar();
  renderHeader();
  $('globalSettingsModal').close();
  const totalKeys = getConfiguredProviders().length;
  toast(`Bóveda guardada (${totalKeys} proveedor${totalKeys === 1 ? '' : 'es'} · modelo: ${state.cfg.routingMode === 'manual' ? state.cfg.model : freeModels[0]})`);
}

async function testCurrentProviderKey() {
  syncDraftVaultFromInputs();
  const p = $('cfgProvider').value;
  const entry = settingsDraft.vault[p];
  const freeModels = getDraftFreeModels(p);
  $('cfgBase').value = entry.base;
  $('cfgFreeModels').value = freeModels.join(', ');
  $('cfgCorsProxy').value = settingsDraft.corsProxyUrl || '';

  providerCooldowns.delete(p);
  clearProviderDiscoveryCache(p);
  renderVaultStatusGrid();

  const box = $('keyTestResult');
  box.classList.remove('hidden');
  if (!entry?.key) {
    box.className = 'text-[11px] pt-1 text-amber-500';
    box.textContent = 'Pegá primero una clave API para probar.';
    return;
  }
  const mode = $('cfgRoutingMode').value || 'auto';
  const initialModel = (mode === 'manual' && !isInvalidAutoOrPlaceholderModel(entry.model))
    ? entry.model
    : freeModels[0];
  box.className = 'text-[11px] pt-1 text-slate-400';
  box.textContent = `Probando conexión con ${PROVIDERS[p].short} (modelo: ${initialModel})...`;

  // Aplicar temporalmente proxy/bridge del borrador para la prueba sin guardar
  const prevProxy = state.cfg.corsProxyUrl;
  const prevBridge = state.cfg.corsBridge;
  state.cfg.corsProxyUrl = settingsDraft.corsProxyUrl;
  state.cfg.corsBridge = settingsDraft.corsBridge;
  try {
    const dummyReply = { content: '', tools: [] };
    const creds = {
      provider: p,
      key: entry.key,
      model: initialModel,
      freeModels,
      base: entry.base,
      effort: 'fast'
    };
    await callSingleProviderStream(
      getActiveDot(),
      [{ role: 'user', content: 'Respondé solo: OK' }],
      dummyReply,
      () => {},
      creds,
      { disableWebSearch: true, noStream: true, enableTools: false, routingModeOverride: mode }
    );
    providerCooldowns.delete(p);
    if (creds.model && !isInvalidAutoOrPlaceholderModel(creds.model) && freeModels[0] !== creds.model) {
      const promoted = sanitizeFreeModelsList([creds.model, ...freeModels], p);
      settingsDraft.vault[p].freeModels = promoted;
      $('cfgFreeModels').value = promoted.join(', ');
    }
    renderVaultStatusGrid();
    const viaProxy = PROVIDERS[p]?.corsSensitive && settingsDraft.corsProxyUrl ? ' · vía Proxy' : '';
    box.className = 'text-[11px] pt-1 text-emerald-500 font-semibold';
    box.textContent = `✅ Conectado con ${PROVIDERS[p].short} · modelo activo: ${creds.model}${viaProxy}`;
  } catch (e) {
    box.className = 'text-[11px] pt-1 text-rose-500 break-words';
    box.textContent = `❌ ${PROVIDERS[p].short}: ${sanitizeErrorText(e.message, entry.key)}`;
  } finally {
    state.cfg.corsProxyUrl = prevProxy;
    state.cfg.corsBridge = prevBridge;
  }
}

async function copyWorkerTemplate() {
  try {
    const res = await fetch('./worker.js');
    const code = res.ok ? await res.text() : '';
    if (!code) throw new Error('No se pudo leer worker.js');
    await navigator.clipboard.writeText(code);
    toast('Código worker.js seguro copiado — pegalo en Cloudflare Workers y poné su URL arriba');
  } catch {
    toast('No se pudo copiar worker.js automáticamente al portapapeles');
  }
}

// ---------- PERFIL DEL DOT ----------

function openDotModal(dotId = null) {
  const dot = dotId ? state.dots.find(d => d.id === dotId) : null;
  $('profileDotId').value = dot ? dot.id : '';
  $('dotProfileTitle').textContent = dot ? `Editar ${dot.name}` : 'Nuevo Dot';
  $('profileDotName').value = dot ? dot.name : '';
  $('profileDotRole').value = dot ? dot.role : 'Especialista';
  $('profileDotModel').value = dot ? (dot.model || '') : '';
  $('profileDotTemp').value = dot ? String(dot.temp ?? 0.7) : '0.7';
  $('profileTempVal').textContent = $('profileDotTemp').value;
  $('profileDotSystem').value = dot ? dot.system : 'Sos un agente autónomo experto. Respondé con precisión y claridad.';
  $('btnDeleteDot').classList.toggle('hidden', !dot || state.dots.length <= 1);
  const chosenColor = dot ? dot.color : DOT_COLORS[state.dots.length % DOT_COLORS.length];
  const chosenAvatar = dot ? getDotAvatar(dot) : DOT_AVATARS[state.dots.length % DOT_AVATARS.length].src;

  $('profileAvatarPicker').innerHTML = DOT_AVATARS.map(a => `
    <button type="button" data-action="pick-avatar" data-avatar="${esc(a.src)}" data-suggested-color="${esc(a.color)}" class="flex flex-col items-center gap-1 p-2 rounded-xl border-2 transition ${a.src === chosenAvatar ? 'border-indigo-500 bg-indigo-500/10 scale-[1.03]' : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'}">
      <img src="${esc(a.src)}" alt="${esc(a.label)}" class="dot-mascot dot-mascot-idle w-11 h-11">
      <span class="text-[10px] font-medium text-slate-500 dark:text-slate-400">${esc(a.label)}</span>
    </button>`).join('');

  $('profileColorPicker').innerHTML = DOT_COLORS.map(c => `<button type="button" data-action="pick-color" data-color="${esc(c)}" class="w-6 h-6 rounded-full border-2 ${c === chosenColor ? 'border-white scale-110' : 'border-transparent'}" style="background:${esc(c)}"></button>`).join('');

  const modal = $('dotProfileModal');
  if (!modal.open) modal.showModal();
}

function selectDotColorBtn(btn) {
  $('profileColorPicker').querySelectorAll('button').forEach(b => b.classList.remove('border-white', 'scale-110'));
  btn.classList.add('border-white', 'scale-110');
}

function selectDotAvatarBtn(btn) {
  $('profileAvatarPicker').querySelectorAll('button').forEach(b => {
    b.classList.remove('border-indigo-500', 'bg-indigo-500/10', 'scale-[1.03]');
    b.classList.add('border-slate-200', 'dark:border-slate-800');
  });
  btn.classList.remove('border-slate-200', 'dark:border-slate-800');
  btn.classList.add('border-indigo-500', 'bg-indigo-500/10', 'scale-[1.03]');
  const suggested = btn.dataset.suggestedColor;
  const matchColorBtn = suggested ? $('profileColorPicker').querySelector(`[data-color="${CSS.escape(suggested)}"]`) : null;
  if (matchColorBtn) selectDotColorBtn(matchColorBtn);
}

async function saveDotProfile() {
  const id = $('profileDotId').value;
  const name = $('profileDotName').value.trim() || 'Dot';
  const role = $('profileDotRole').value.trim() || 'Agente';
  const model = $('profileDotModel').value.trim();
  const temp = Number($('profileDotTemp').value);
  const system = $('profileDotSystem').value.trim();
  const activeColorBtn = $('profileColorPicker').querySelector('.border-white');
  const color = activeColorBtn ? activeColorBtn.dataset.color : '#f97316';
  const activeAvatarBtn = $('profileAvatarPicker').querySelector('.border-indigo-500');
  const avatar = activeAvatarBtn ? activeAvatarBtn.dataset.avatar : DOT_AVATARS[0].src;

  if (id) {
    const idx = state.dots.findIndex(d => d.id === id);
    if (idx >= 0) state.dots[idx] = { ...state.dots[idx], name, role, model, temp, system, color, avatar };
  } else {
    const newDot = { id: uid(), name, role, model, temp, system, color, avatar };
    state.dots.push(newDot);
    state.activeDotId = newDot.id;
    createNewThread();
  }
  await persistState();
  renderSidebar(); renderHeader(); renderChat(); $('dotProfileModal').close();
}

async function deleteDotProfile() {
  const id = $('profileDotId').value;
  if (!id || state.dots.length <= 1) return;
  const target = state.dots.find(d => d.id === id);
  if (target && !confirm(`¿Eliminar a "${target.name}" y todos sus hilos, memorias y rutinas?`)) return;

  // Abortar ejecuciones activas y limpiar hilos, memorias, documentos y rutinas huérfanas
  const orphanedThreadIds = state.threads.filter(t => t.dotId === id).map(t => t.id);
  for (const tid of orphanedThreadIds) {
    const run = activeRuns.get(tid);
    if (run) {
      try { run.controller.abort(); } catch {}
      activeRuns.delete(tid);
    }
    unreadThreads.delete(tid);
    selectedThreadIds.delete(tid);
  }
  state.threads = state.threads.filter(t => t.dotId !== id);
  delete state.memories[id];
  delete state.knowledgeDocs[id];
  state.schedules = (state.schedules || []).filter(s => s.dotId !== id);
  state.dots = state.dots.filter(d => d.id !== id);
  if (state.activeDotId === id) {
    state.activeDotId = state.dots[0].id;
    state.activeThreadId = '';
  }
  getActiveThread();
  await persistState();
  renderSidebar(); renderHeader(); renderChat(); $('dotProfileModal').close();
  toast('Dot eliminado');
}

// ---------- MEMORIA & CONOCIMIENTO (SIN showModal() DUPLICADO) ----------

function renderMemoryModal() {
  const dot = getActiveDot();
  $('memoryModalTitle').textContent = `Memoria de ${dot.name}`;
  const mems = state.memories[dot.id] || [];
  $('memoryList').innerHTML = mems.length
    ? mems.map((m, i) => `<div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-[#0d1117]"><span>${esc(m)}</span><button type="button" data-action="remove-memory" data-idx="${i}" class="text-rose-500 px-1">✕</button></div>`).join('')
    : '<p class="text-slate-400">Sin recuerdos guardados aún.</p>';
  const docs = state.knowledgeDocs[dot.id] || [];
  $('knowledgeList').innerHTML = docs.length
    ? docs.map((d, i) => `<div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-[#0d1117]"><span class="truncate">📄 ${esc(d.name)}</span><button type="button" data-action="remove-knowledge" data-idx="${i}" class="text-rose-500 px-1">✕</button></div>`).join('')
    : '<p class="text-slate-400">Sin documentos cargados.</p>';
}

function openMemoryModal() {
  renderMemoryModal();
  const modal = $('memoryModal');
  if (!modal.open) modal.showModal();
}

async function addManualMemory() {
  const val = $('newMemoryInput').value.trim();
  if (!val) return;
  const dot = getActiveDot();
  if (!state.memories[dot.id]) state.memories[dot.id] = [];
  state.memories[dot.id].push(val);
  $('newMemoryInput').value = '';
  await persistState();
  renderMemoryModal();
  renderHeader();
}

async function removeMemory(idx) {
  const dot = getActiveDot();
  if (!Array.isArray(state.memories[dot.id])) return;
  state.memories[dot.id].splice(idx, 1);
  await persistState();
  renderMemoryModal();
  renderHeader();
}

async function uploadKnowledgeDoc(inp) {
  const f = inp.files?.[0];
  if (!f) return;
  const dot = getActiveDot();
  if (!state.knowledgeDocs[dot.id]) state.knowledgeDocs[dot.id] = [];
  state.knowledgeDocs[dot.id].push({ name: f.name, content: await f.text() });
  inp.value = '';
  await persistState();
  renderMemoryModal();
  renderHeader();
}

async function removeKnowledgeDoc(idx) {
  const dot = getActiveDot();
  if (!Array.isArray(state.knowledgeDocs[dot.id])) return;
  state.knowledgeDocs[dot.id].splice(idx, 1);
  await persistState();
  renderMemoryModal();
  renderHeader();
}

// ---------- RUTINAS AUTÓNOMAS (SIN showModal() DUPLICADO) ----------

function renderScheduleModal() {
  const prevDot = $('schedDotId').value;
  $('schedDotId').innerHTML = state.dots.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');
  if (prevDot && state.dots.some(d => d.id === prevDot)) $('schedDotId').value = prevDot;

  $('schedulesList').innerHTML = (state.schedules || []).length
    ? state.schedules.map((s, i) => {
        const d = state.dots.find(x => x.id === s.dotId);
        return `<div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 dark:bg-[#0d1117]"><div><b>${esc(d?.name || 'Dot')}</b> (c/${esc(s.interval)}m): ${esc(s.prompt)}</div><button type="button" data-action="remove-schedule" data-idx="${i}" class="text-rose-500 px-1">✕</button></div>`;
      }).join('')
    : '<p class="text-slate-400">No hay rutinas programadas.</p>';
}

function openScheduleModal() {
  renderScheduleModal();
  const modal = $('scheduleModal');
  if (!modal.open) modal.showModal();
}

async function addSchedule() {
  const dotId = $('schedDotId').value;
  const interval = Number($('schedInterval').value);
  const prompt = $('schedPrompt').value.trim();
  if (!prompt) return;
  state.schedules.push({ id: uid(), dotId, interval, prompt, lastRun: Date.now() });
  $('schedPrompt').value = '';
  await persistState();
  renderScheduleModal();
  renderHeader();
}

async function removeSchedule(idx) {
  state.schedules.splice(idx, 1);
  await persistState();
  renderScheduleModal();
  renderHeader();
}

// ---------- CASA DE DOTS 3D ----------

function dotWorldRun(dot) {
  const run = [...activeRuns.values()].find(item => item.dotId === dot.id);
  const delegated = activeSubDots.get(dot.id) || 0;
  const thread = run ? state.threads.find(t => t.id === run.threadId) : null;
  const busy = Boolean(run || delegated);
  return {
    busy,
    phase: run?.phase || (delegated ? `Delegando ${delegated} tarea${delegated === 1 ? '' : 's'}` : 'Disponible'),
    title: run ? (thread?.title || 'Conversación') : (delegated ? 'Trabajo delegado' : ''),
    elapsed: run ? formatElapsed(run.startedAt) : '',
    delegated: Boolean(delegated && !run)
  };
}

function dotWorldPayload() {
  return {
    dots: (state.dots || []).map(d => ({
      id: d.id, name: d.name, role: d.role, color: d.color,
      ...dotWorldRun(d)
    })),
    activeId: state.activeDotId
  };
}

function renderDotWorld() {
  const list = $('dotWorldList');
  if (!list) return;
  const dots = state.dots || [];
  list.innerHTML = dots.length
    ? dots.map(dot => {
        const safeColor = /^#[0-9a-f]{3,8}$/i.test(dot.color || '') ? dot.color : '#818cf8';
        return `<button type="button" data-action="select-world-dot" data-dot-id="${esc(dot.id)}" class="dot-world-card ${dot.id === state.activeDotId ? 'is-active' : ''}" style="--card-color:${safeColor}"><img src="${esc(getDotAvatar(dot))}" alt=""><span><strong>${esc(dot.name)}</strong><span>${esc(dot.role || 'Agente')} · ${esc(dotWorldRun(dot).phase)}</span></span></button>`;
      }).join('')
    : '<div class="dot-world-empty">Todavía no hay Dots para mostrar.</div>';
  const busy = dots.filter(d => dotWorldRun(d).busy).length;
  if ($('dotWorldChipReady')) $('dotWorldChipReady').textContent = `${dots.length - busy} disponible${dots.length - busy === 1 ? '' : 's'}`;
  if ($('dotWorldChipBusy')) $('dotWorldChipBusy').textContent = `${busy} trabajando`;
  if (window.DotWorld) window.DotWorld.sync(dotWorldPayload());
}

function openDotWorldNow() {
  if (!window.DotWorld) return false;
  $('dotWorldLoading')?.classList.add('is-hidden');
  window.DotWorld.open(dotWorldPayload());
  return true;
}

function openDotWorld() {
  renderDotWorld();
  const modal = $('dotWorldModal');
  if (!modal.open) modal.showModal();
  if (!openDotWorldNow()) {
    $('dotWorldLoading')?.classList.remove('is-hidden');
    window._dotWorldPending = true;
  }
}

// Puente llamado desde dot-world.js cuando el usuario hace clic sobre un personaje 3D
window.selectDotFromWorld = id => {
  selectDot(id);
  renderDotWorld();
};

// ---------- ACTUALIZACIÓN PWA ----------

function applyAppUpdate() {
  if (!waitingServiceWorker) return;
  waitingServiceWorker.postMessage({ type: 'SKIP_WAITING' });
  if (!updateReloading && navigator.serviceWorker) {
    updateReloading = true;
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  }
}

// ---------- VINCULACIÓN DE EVENTOS ----------

function bindDomEvents() {
  // Sidebar & Header
  $('leftBackdrop')?.addEventListener('click', () => toggleLeftSidebar(false));
  $('btnOpenLeftSidebar')?.addEventListener('click', () => toggleLeftSidebar(true));
  $('btnCreateDot')?.addEventListener('click', () => openDotModal());
  $('btnToggleSelectThreads')?.addEventListener('click', () => toggleThreadSelectMode());
  $('btnNewThread')?.addEventListener('click', () => createNewThread());
  $('btnDeleteSelectedThreads')?.addEventListener('click', () => deleteSelectedThreads());
  $('btnDeleteAllThreads')?.addEventListener('click', () => deleteAllDotThreads());
  $('btnCancelSelectThreads')?.addEventListener('click', () => toggleThreadSelectMode(false));
  $('btnOpenSettingsSidebar')?.addEventListener('click', () => openGlobalSettings());
  $('btnOpenSettingsBanner')?.addEventListener('click', () => openGlobalSettings());
  $('headerAvatar')?.addEventListener('click', () => openDotModal(getActiveDot().id));

  // Header action buttons
  $('btnVoiceCall')?.addEventListener('click', () => openVoiceCallModal());
  $('btnWorld')?.addEventListener('click', () => openDotWorld());
  $('btnComputer')?.addEventListener('click', () => { closeToolsMenu(); toggleComputerPanel(); });
  $('btnToolsMenu')?.addEventListener('click', e => { e.stopPropagation(); $('toolsDropdown').classList.toggle('hidden'); });

  // Tools menu items
  $('btnMenuVault')?.addEventListener('click', () => { closeToolsMenu(); window.MisDotsVault?.openModal(); });
  $('btnMenuMemory')?.addEventListener('click', () => { closeToolsMenu(); openMemoryModal(); });
  $('btnMenuMount')?.addEventListener('click', () => { closeToolsMenu(); mountLocalFolder(); });
  $('btnMenuSchedule')?.addEventListener('click', () => { closeToolsMenu(); openScheduleModal(); });
  $('btnMenuActivity')?.addEventListener('click', () => {
    closeToolsMenu();
    renderActivityPanel();
    const modal = $('activityModal');
    if (!modal.open) modal.showModal();
  });
  $('btnAutoMode')?.addEventListener('click', () => { state.cfg.autoMode = !state.cfg.autoMode; renderHeader(); persistState(); });
  $('btnWebSearch')?.addEventListener('click', () => { state.cfg.webSearch = !state.cfg.webSearch; renderHeader(); persistState(); });

  // Plan & Composer
  $('btnClosePlanBar')?.addEventListener('click', () => $('agentPlanBar')?.classList.add('hidden'));
  $('btnAttachFile')?.addEventListener('click', () => $('fileInput')?.click());
  $('fileInput')?.addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });

  const msgInput = $('msgInput');
  msgInput?.addEventListener('input', () => {
    msgInput.style.height = 'auto';
    msgInput.style.height = Math.min(msgInput.scrollHeight, 144) + 'px';
    const m = msgInput.value.match(/(?:^|\s)@([a-zA-Z0-9_-]*)$/);
    const popup = $('mentionPopup');
    if (m) {
      const q = m[1].toLowerCase();
      const matches = state.dots.filter(d => d.name.toLowerCase().startsWith(q));
      popup.classList.toggle('hidden', matches.length === 0);
      popup.innerHTML = matches.map(d => `<button type="button" data-action="insert-mention" data-mention="${esc(d.name)}" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-medium flex items-center gap-1.5"><img src="${esc(getDotAvatar(d))}" alt="${esc(d.name)}" class="w-4 h-4 object-contain">@${esc(d.name)}</button>`).join('');
    } else {
      popup.classList.add('hidden');
    }
  });
  msgInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && matchMedia('(hover:hover)').matches) {
      e.preventDefault();
      $('composerForm').requestSubmit();
    }
  });
  msgInput?.addEventListener('paste', e => {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length) { e.preventDefault(); handleFiles(files); }
  });
  $('composerForm')?.addEventListener('submit', e => {
    e.preventDefault();
    const activeRun = getActiveRun();
    if (activeRun) { activeRun.controller.abort(); return; }
    const val = msgInput.value;
    msgInput.value = '';
    msgInput.style.height = 'auto';
    sendMessage(val);
  });

  // Computer panel
  $('artifactSelector')?.addEventListener('change', e => selectArtifact(e.target.value));
  $('tabPreview')?.addEventListener('click', () => setComputerTab('preview'));
  $('tabCode')?.addEventListener('click', () => setComputerTab('code'));
  $('tabConsole')?.addEventListener('click', () => setComputerTab('console'));
  $('btnCopyArtifact')?.addEventListener('click', () => copyArtifactCode(toast));
  $('btnDownloadArtifact')?.addEventListener('click', () => downloadArtifact());
  $('btnReloadArtifact')?.addEventListener('click', () => reloadComputerPreview());
  $('btnCloseComputer')?.addEventListener('click', () => toggleComputerPanel(false));
  $('btnCancelComputerRun')?.addEventListener('click', () => {
    const run = getActiveRun();
    if (!run) return;
    try { run.controller.abort(); } catch {}
    toast('Tarea detenida');
  });
  $('btnAutoFix')?.addEventListener('click', () => {
    const lastErr = getLastConsoleError();
    if (lastErr) quickPrompt(`La app en la Computadora arrojó este error en consola: "${lastErr.msg}". Corregilo y devolvé el código completo.`);
  });
  $('btnClearConsole')?.addEventListener('click', () => clearComputerConsole());

  // PWA update banner
  $('btnApplyUpdate')?.addEventListener('click', () => applyAppUpdate());

  // Casa 3D controls
  $('btnWorldLeft')?.addEventListener('click', () => window.DotWorld?.rotate('left'));
  $('btnWorldRight')?.addEventListener('click', () => window.DotWorld?.rotate('right'));
  $('btnWorldFocus')?.addEventListener('click', () => window.DotWorld?.focus(state.activeDotId));
  $('btnWorldReset')?.addEventListener('click', () => window.DotWorld?.setCameraPreset?.(0.62, 0.96, 18));
  $('btnCloseWorld')?.addEventListener('click', () => $('dotWorldModal')?.close());
  $('dotWorldModal')?.addEventListener('close', () => window.DotWorld?.close());

  window.addEventListener('dotworld-ready', () => {
    if (window._dotWorldPending && $('dotWorldModal')?.open) {
      window._dotWorldPending = false;
      openDotWorldNow();
    }
  });

  // Global Settings modal
  $('btnCloseSettings')?.addEventListener('click', () => { settingsDraft = null; $('globalSettingsModal').close(); });
  $('btnCancelSettings')?.addEventListener('click', () => { settingsDraft = null; $('globalSettingsModal').close(); });
  $('globalSettingsModal')?.addEventListener('close', () => { settingsDraft = null; });
  $('cfgProvider')?.addEventListener('change', () => onProviderChange());
  $('cfgRoutingMode')?.addEventListener('change', () => onRoutingModeChange());
  $('btnTestProviderKey')?.addEventListener('click', () => testCurrentProviderKey());
  $('btnDiscoverFreeModels')?.addEventListener('click', async () => {
    syncDraftVaultFromInputs();
    const p = $('cfgProvider').value;
    const entry = settingsDraft.vault[p] || {};
    clearProviderDiscoveryCache(p);
    toast(`Consultando modelos reales de ${PROVIDERS[p].short}...`);
    const prevProxy = state.cfg.corsProxyUrl;
    const prevBridge = state.cfg.corsBridge;
    state.cfg.corsProxyUrl = settingsDraft.corsProxyUrl;
    state.cfg.corsBridge = settingsDraft.corsBridge;
    let discovered = [];
    try {
      discovered = await discoverProviderModels(p, entry.base || PROVIDERS[p].base, entry.key || '');
    } finally {
      state.cfg.corsProxyUrl = prevProxy;
      state.cfg.corsBridge = prevBridge;
    }
    if (!discovered.length) {
      toast(`No se pudieron listar modelos desde ${PROVIDERS[p].short} (verificá la URL o clave)`);
      return;
    }
    let picked = discovered;
    if (p === 'openrouter') {
      const onlyFree = discovered.filter(m => /:free$/i.test(m));
      if (onlyFree.length) picked = onlyFree;
    } else if (p !== 'gemini') {
      picked = rankGatewayFreeModels(discovered);
    }
    const clean = sanitizeFreeModelsList(picked.slice(0, 25), p);
    $('cfgFreeModels').value = clean.join(', ');
    if (settingsDraft.vault[p]) settingsDraft.vault[p].freeModels = clean;
    toast(`✅ ${clean.length} modelos detectados en ${PROVIDERS[p].short}`);
  });
  $('btnResetFreeModels')?.addEventListener('click', () => {
    const p = $('cfgProvider').value;
    const defaults = [...(PROVIDERS[p]?.freeModels || [])];
    $('cfgFreeModels').value = defaults.join(', ');
    if (settingsDraft?.vault?.[p]) settingsDraft.vault[p].freeModels = defaults;
    toast(`Lista de ${PROVIDERS[p].short} restaurada`);
  });
  $('btnCopyWorker')?.addEventListener('click', () => copyWorkerTemplate());
  $('btnResetAll')?.addEventListener('click', () => resetAllData());
  $('btnSaveSettings')?.addEventListener('click', () => saveGlobalSettings());

  // Memory modal
  $('btnCloseMemory')?.addEventListener('click', () => $('memoryModal').close());
  $('btnAddMemory')?.addEventListener('click', () => addManualMemory());
  $('newMemoryInput')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addManualMemory(); } });
  $('btnUploadKnowledge')?.addEventListener('click', () => $('knowledgeFileInput').click());
  $('knowledgeFileInput')?.addEventListener('change', e => uploadKnowledgeDoc(e.target));

  // Schedule modal
  $('btnCloseSchedule')?.addEventListener('click', () => $('scheduleModal').close());
  $('btnAddSchedule')?.addEventListener('click', () => addSchedule());

  // Activity modal
  $('btnCloseActivity')?.addEventListener('click', () => $('activityModal').close());

  // Dot profile modal
  $('btnCloseDotProfile')?.addEventListener('click', () => $('dotProfileModal').close());
  $('btnCancelDotProfile')?.addEventListener('click', () => $('dotProfileModal').close());
  $('btnSaveDotProfile')?.addEventListener('click', () => saveDotProfile());
  $('btnDeleteDot')?.addEventListener('click', () => deleteDotProfile());
  $('profileDotTemp')?.addEventListener('input', e => { $('profileTempVal').textContent = e.target.value; });

  // Voice call modal
  $('btnToggleMic')?.addEventListener('click', () => toggleVoiceMute());
  $('btnEndVoiceCall')?.addEventListener('click', () => endVoiceCall(true));

  // Delegación global de eventos para elementos dinámicos (anti-XSS, sin onclick inline)
  document.addEventListener('click', e => {
    const target = e.target.closest('[data-action], [data-quick-prompt]');
    if (!e.target.closest('#toolsDropdown') && !e.target.closest('#btnToolsMenu')) {
      closeToolsMenu();
    }
    if (!target) return;

    if (target.dataset.quickPrompt) {
      quickPrompt(target.dataset.quickPrompt);
      return;
    }

    const action = target.dataset.action;
    switch (action) {
      case 'select-dot':
        selectDot(target.dataset.dotId);
        break;
      case 'edit-dot':
        e.stopPropagation();
        openDotModal(target.dataset.dotId);
        break;
      case 'select-thread':
        selectThread(target.dataset.threadId);
        break;
      case 'delete-thread':
        e.stopPropagation();
        deleteThread(target.dataset.threadId);
        break;
      case 'remove-attachment':
        pendingAttachments = pendingAttachments.filter(a => a.id !== target.dataset.attId);
        renderAttachmentTray();
        break;
      case 'open-code-in-computer': {
        const codeEl = target.closest('pre')?.querySelector('code');
        if (codeEl) openCodeInComputer(codeEl.textContent, target.dataset.lang || 'html');
        break;
      }
      case 'insert-mention': {
        const name = target.dataset.mention || '';
        const inp = $('msgInput');
        inp.value = inp.value.replace(/@[a-zA-Z0-9_-]*$/, `@${name} `);
        $('mentionPopup').classList.add('hidden');
        inp.focus();
        break;
      }
      case 'view-dot-activity':
        selectDot(target.dataset.dotId);
        $('activityModal').close();
        break;
      case 'cancel-dot-activity': {
        const dotId = target.dataset.dotId;
        let cancelled = false;
        activeRuns.forEach(run => {
          if (run.dotId === dotId) {
            try { run.controller.abort(); } catch {}
            cancelled = true;
          }
        });
        if (cancelled) toast('Tarea detenida');
        renderActivityPanel();
        break;
      }
      case 'select-vault-provider': {
        const p = target.dataset.provider;
        if (PROVIDERS[p]) {
          $('cfgProvider').value = p;
          onProviderChange();
        }
        break;
      }
      case 'pick-avatar':
        selectDotAvatarBtn(target);
        break;
      case 'pick-color':
        selectDotColorBtn(target);
        break;
      case 'remove-memory':
        removeMemory(Number(target.dataset.idx));
        break;
      case 'remove-knowledge':
        removeKnowledgeDoc(Number(target.dataset.idx));
        break;
      case 'remove-schedule':
        removeSchedule(Number(target.dataset.idx));
        break;
      case 'select-world-dot':
        selectDot(target.dataset.dotId);
        renderDotWorld();
        break;
      default:
        break;
    }
  });

  document.addEventListener('change', e => {
    const el = e.target.closest('[data-action="toggle-thread-select"]');
    if (el) toggleThreadSelection(el.dataset.threadId);
  });
}

// ---------- INICIALIZACIÓN ----------

async function init() {
  try {
    const saved = await studioDb.get('studio_state');
    if (saved) {
      Object.assign(state, saved);
      state.cfg = Object.assign({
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
        vault: {}
      }, saved.cfg || {});
      if (!state.cfg.vault) state.cfg.vault = {};
      if (state.cfg.key && !state.cfg.vault[state.cfg.provider]?.key) {
        state.cfg.vault[state.cfg.provider] = { key: state.cfg.key, model: state.cfg.model, base: state.cfg.base };
      }
      if (migrateStateModels()) {
        await persistState();
      }
    } else {
      migrateStateModels();
    }
  } catch {}

  try {
    const savedDir = await studioDb.get('local_dir_handle');
    if (savedDir) {
      setLocalDirHandle(savedDir);
      if (await getDirectoryPermission('read') === 'denied') {
        setLocalDirHandle(null);
        await studioDb.set('local_dir_handle', null);
      }
    }
  } catch {
    setLocalDirHandle(null);
  }

  applyTheme();
  bindDomEvents();
  initComputerListeners();
  initVoiceCallListeners({ sendMessage });
  renderSidebar();
  renderHeader();
  renderChat();

  const splash = $('appSplash');
  if (splash) {
    requestAnimationFrame(() => {
      splash.classList.add('is-hidden');
      setTimeout(() => splash.remove(), 380);
    });
  }

  // Heartbeat de rutinas autónomas
  setInterval(() => {
    if (!state.schedules?.length) return;
    const now = Date.now();
    for (const s of state.schedules) {
      if (!state.dots.some(d => d.id === s.dotId)) continue;
      if (now - (s.lastRun || 0) >= s.interval * 60 * 1000 && !isDotBusy(s.dotId)) {
        s.lastRun = now;
        sendMessage(`[Rutina Autónoma] ${s.prompt}`, { targetDotId: s.dotId, ignoreAttachments: true });
        break;
      }
    }
  }, 30000);

  setInterval(() => {
    if ($('activityModal')?.open) renderActivityPanel();
    if (getActiveRun()) renderComputerStatus();
  }, 1000);

  // Registro seguro de Service Worker
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    fetch('./sw.js', { method: 'HEAD' })
      .then(r => (r.ok ? navigator.serviceWorker.register('./sw.js') : null))
      .then(reg => {
        if (!reg) return;
        const showUpdate = worker => {
          waitingServiceWorker = worker;
          $('updateBanner')?.classList.remove('hidden');
        };
        if (reg.waiting) showUpdate(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate(worker);
          });
        });
      })
      .catch(() => {});
  }
}

init();
