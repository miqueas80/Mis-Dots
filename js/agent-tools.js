/**
 * agent-tools.js — Ejecutor unificado de herramientas (Function Calling nativo + fallback [[TAG]]):
 * TASK_PLAN, SAVE_MEMORY, CALC, RUN_JS (sandbox aislado), BROWSE_URL (Navegador del Dot),
 * SPACE_* (páginas compartidas), MISSION_UPDATE_STATUS, NOTIFY, CLIPBOARD, FETCH_URL,
 * FS_LIST / FS_READ / FS_WRITE (con Bandeja de Aprobaciones Human-in-the-Loop),
 * ASK_DOT (paralelo) y Bóveda de Conectores.
 */

import {
  $,
  esc,
  uid,
  state,
  getLocalDirHandle,
  virtualFolderFiles,
  getDirectoryPermission,
  getFileHandleByPath
} from './state.js';
import { safeEvalMath } from './safe-calc.js';
import { runSandboxedJS } from './js-sandbox.js';
import { callModelWithFailover } from './providers.js';
import { listSpacePages, readSpacePage, upsertSpacePage } from './spaces.js';
import { requiresApproval, requestApproval } from './approvals.js';
import { updateMissionProgress, sendProactiveNotification } from './missions.js';
import { navigateDotBrowser, recordToolTrace } from './computer.js';

const VAULT_TOOL_NAMES = new Set(['search_vault', 'load_skill', 'execute_connector', 'read_ccr']);

export function extractFsWriteCommands(text) {
  const src = String(text || '');
  const results = [];
  const openRe = /\[\[FS_WRITE:\s*([^|\]]+)\|\s*/g;
  let match;
  while ((match = openRe.exec(src)) !== null) {
    const fname = match[1].trim();
    const contentStart = openRe.lastIndex;
    const tail = src.slice(contentStart);
    const nextTagIdx = tail.search(/\]\](?=\s*(?:\[\[|$|\r?\n))/);
    const fallbackIdx = tail.indexOf(']]');
    const closeIdx = nextTagIdx >= 0 ? nextTagIdx : fallbackIdx;
    if (closeIdx < 0) break;
    const content = tail.slice(0, closeIdx);
    results.push({ fname, content });
    openRe.lastIndex = contentStart + closeIdx + 2;
  }
  return results;
}

export function collectUnifiedToolCalls(reply) {
  const text = String(reply?.content || '');
  const calls = [];
  const seen = new Set();

  const pushUnique = (name, args) => {
    const sig = `${name}:${JSON.stringify(args || {})}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    calls.push({ name, args: args || {} });
  };

  if (Array.isArray(reply?.toolCalls)) {
    for (const tc of reply.toolCalls) {
      if (tc?.name) pushUnique(String(tc.name), tc.args || {});
    }
  }

  const planMatch = text.match(/\[\[TASK_PLAN:\s*([^\]]+)\]\]/);
  if (planMatch) {
    const steps = planMatch[1].split('|').map(s => s.trim()).filter(Boolean);
    if (steps.length) pushUnique('task_plan', { steps });
  }

  for (const m of text.matchAll(/\[\[SAVE_MEMORY:\s*([^\]]+)\]\]/g)) {
    const fact = m[1].trim();
    if (fact) pushUnique('save_memory', { fact });
  }

  for (const m of text.matchAll(/\[\[CALC:\s*([^\]]+)\]\]/g)) {
    const expression = m[1].trim();
    if (expression) pushUnique('calc', { expression });
  }

  for (const m of text.matchAll(/\[\[NOTIFY:\s*([^|\]]+)\|\s*([^\]]+)\]\]/g)) {
    pushUnique('notify', { title: m[1].trim(), body: m[2].trim() });
  }

  for (const m of text.matchAll(/\[\[CLIPBOARD:\s*([^\]]+)\]\]/g)) {
    pushUnique('clipboard', { text: m[1].trim() });
  }

  for (const m of text.matchAll(/\[\[FETCH_URL:\s*([^\]]+)\]\]/g)) {
    pushUnique('fetch_url', { url: m[1].trim() });
  }

  if (/\[\[FS_LIST\]\]/.test(text)) {
    pushUnique('fs_list', {});
  }

  for (const m of text.matchAll(/\[\[FS_READ:\s*([^\]]+)\]\]/g)) {
    pushUnique('fs_read', { path: m[1].trim() });
  }

  for (const { fname, content } of extractFsWriteCommands(text)) {
    pushUnique('fs_write', { path: fname, content });
  }

  for (const m of text.matchAll(/\[\[ASK_DOT:\s*([^|\]]+)\|\s*([\s\S]*?)\]\]/g)) {
    pushUnique('ask_dot', { target_dot: m[1].trim(), instruction: m[2].trim() });
  }

  return calls;
}

async function gateWithApproval(dot, actionType, { title, summary, payload }, hooks) {
  if (!requiresApproval(dot, actionType)) return { approved: true, note: '' };
  if (typeof hooks.onApprovalRequested === 'function') hooks.onApprovalRequested();
  const decision = await requestApproval({
    dot,
    actionType,
    title,
    summary,
    payload,
    onCreated: () => {
      sendProactiveNotification({
        dotName: dot?.name || 'Dot',
        title: `Aprobación requerida: ${title}`,
        message: summary || 'Abrí la Bandeja de Aprobaciones en Mis Dots Studio para continuar.',
        event: 'approval_required'
      }).catch(() => {});
    }
  });
  return decision;
}

export async function executeAgentTools(dot, reply, ctx = {}, hooks = {}) {
  const {
    updateMessageInDom = () => {},
    setSubDotBusy = () => {},
    appendConsoleEntry = () => {},
    renderChat = () => {},
    onSpacesUpdated = () => {},
    onMissionsUpdated = () => {}
  } = hooks;

  if (!Array.isArray(reply.tools)) reply.tools = [];
  const observations = [];
  const allCalls = collectUnifiedToolCalls(reply);
  const askCalls = [];
  const nativeVaultCalls = [];
  const dirHandle = getLocalDirHandle();

  for (const call of allCalls) {
    const { name, args } = call;
    const t0 = performance.now();

    if (VAULT_TOOL_NAMES.has(name)) {
      nativeVaultCalls.push(call);
      continue;
    }

    if (name === 'ask_dot') {
      askCalls.push(args);
      continue;
    }

    if (name === 'task_plan') {
      const steps = Array.isArray(args.steps)
        ? args.steps.map(s => String(s).trim()).filter(Boolean)
        : String(args.steps || '').split('|').map(s => s.trim()).filter(Boolean);
      if (steps.length) {
        if (typeof document !== 'undefined') {
          $('agentPlanBar')?.classList.remove('hidden');
          if ($('agentPlanSteps')) {
            $('agentPlanSteps').innerHTML = steps.map((s, i) => `<div>${i + 1}. ${esc(s)}</div>`).join('');
          }
        }
        reply.tools.push('Plan trazado');
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: steps.join(' -> ') });
      }
      continue;
    }

    if (name === 'save_memory') {
      const item = String(args.fact || args.memory || '').trim();
      if (item) {
        if (!state.memories[dot.id]) state.memories[dot.id] = [];
        if (!state.memories[dot.id].includes(item)) {
          state.memories[dot.id].push(item);
          reply.tools.push('Memoria guardada');
        }
        const out = `Memoria guardada: "${item}"`;
        observations.push(out);
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: out });
      }
      continue;
    }

    if (name === 'calc') {
      const expr = String(args.expression || '').trim();
      try {
        const res = safeEvalMath(expr);
        reply.tools.push(`Cálculo: ${expr}`);
        const out = `Resultado de calc("${expr}") = ${res}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: out });
      } catch (e) {
        const out = `Error en cálculo "${expr}": ${e.message}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: false, output: out });
      }
      continue;
    }

    if (name === 'run_js') {
      const code = String(args.code || '').trim();
      reply.tools.push('Sandbox JS ejecutado');
      const runRes = await runSandboxedJS(code, { timeoutMs: 3000 });
      const logText = (runRes.logs || []).map(l => `[${l.level}] ${l.text}`).join('\n');
      const out = runRes.ok
        ? `Sandbox JS OK${runRes.result ? `\nRetorno: ${runRes.result}` : ''}${logText ? `\nLogs:\n${logText}` : ''}`
        : `Error en Sandbox JS: ${runRes.error}${logText ? `\nLogs previos:\n${logText}` : ''}`;
      observations.push(out);
      recordToolTrace({ toolName: name, args: { code: code.slice(0, 300) }, durationMs: performance.now() - t0, ok: runRes.ok, output: out });
      continue;
    }

    if (name === 'browse_url') {
      const url = String(args.url || '').trim();
      reply.tools.push(`Navegando ${url.replace(/^https?:\/\//i, '').slice(0, 28)}`);
      const nav = await navigateDotBrowser(url, { signal: ctx.signal });
      const out = nav.ok
        ? `Contenido de ${nav.url} (Navegador del Dot):\n${nav.content.slice(0, 5000)}`
        : `No se pudo navegar ${url}: ${nav.error || `HTTP ${nav.status}`}`;
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: Boolean(nav.ok), output: out.slice(0, 1200) });
      continue;
    }

    if (name === 'space_list_pages') {
      const pages = listSpacePages();
      reply.tools.push('Leyendo Space');
      const out = pages.length
        ? `Páginas en el Space activo:\n${pages.map(p => `- "${p.title}" (id: ${p.id}, por ${p.updatedBy})`).join('\n')}`
        : 'El Space activo todavía no tiene páginas.';
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: out });
      continue;
    }

    if (name === 'space_read_page') {
      const page = readSpacePage(args.title || args.id);
      reply.tools.push(`Space: leyendo "${String(args.title || '').slice(0, 22)}"`);
      const out = page
        ? `# ${page.title}\n(Actualizada por ${page.updatedBy})\n\n${page.content.slice(0, 6000)}`
        : `No se encontró ninguna página llamada "${args.title}" en el Space activo.`;
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: Boolean(page), output: out.slice(0, 1200) });
      continue;
    }

    if (name === 'space_write_page') {
      const title = String(args.title || '').trim();
      const content = String(args.content ?? '');
      const gate = await gateWithApproval(dot, 'space_write_page', {
        title: `Escribir página "${title}" en Space`,
        summary: `@${dot.name} quiere actualizar el documento compartido "${title}" (${content.length} chars).`,
        payload: { title, preview: content.slice(0, 300) }
      }, hooks);
      if (!gate.approved) {
        const out = `Escritura de página "${title}" rechazada por el usuario${gate.note ? `: ${gate.note}` : '.'}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args: { title }, durationMs: performance.now() - t0, ok: false, output: out });
        continue;
      }
      try {
        const res = await upsertSpacePage({ title, content, updatedBy: `@${dot.name}` });
        reply.tools.push(`Space: ${res.created ? 'creó' : 'actualizó'} "${title}"`);
        onSpacesUpdated();
        const out = `Página "${res.page.title}" ${res.created ? 'creada' : 'actualizada'} correctamente en el Space activo.`;
        observations.push(out);
        recordToolTrace({ toolName: name, args: { title }, durationMs: performance.now() - t0, ok: true, output: out });
      } catch (e) {
        const out = `Error guardando página en Space: ${e.message}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args: { title }, durationMs: performance.now() - t0, ok: false, output: out });
      }
      continue;
    }

    if (name === 'mission_update_status') {
      const mId = String(args.mission_id || '').trim();
      const updated = await updateMissionProgress(mId, {
        status: args.status,
        summary: args.summary,
        completedMilestone: args.completed_milestone
      });
      onMissionsUpdated();
      const out = updated
        ? `Misión "${updated.title}" actualizada (estado: ${updated.status}).`
        : `No se encontró la misión "${mId}".`;
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: Boolean(updated), output: out });
      continue;
    }

    if (name === 'notify') {
      const title = String(args.title || 'Mis Dots').trim();
      const body = String(args.body || '').trim();
      reply.tools.push('Notificación enviada');
      await sendProactiveNotification({ dotName: dot.name, title, message: body, event: 'dot_notify' });
      observations.push(`Notificación "${title}" enviada.`);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: 'Enviada' });
      continue;
    }

    if (name === 'clipboard') {
      const clipText = String(args.text || '').trim();
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard) {
          await navigator.clipboard.writeText(clipText);
          reply.tools.push('Copiado al portapapeles');
          observations.push('Texto copiado al portapapeles.');
        }
      } catch {
        observations.push('No se pudo copiar al portapapeles (permiso bloqueado).');
      }
      continue;
    }

    if (name === 'fetch_url') {
      const rawUrl = String(args.url || '').trim();
      const gate = await gateWithApproval(dot, 'fetch_url', {
        title: `Consultar URL ${rawUrl.slice(0, 48)}`,
        summary: `@${dot.name} (modo supervisado) solicita leer ${rawUrl}.`,
        payload: { url: rawUrl }
      }, hooks);
      if (!gate.approved) {
        observations.push(`Lectura de ${rawUrl} rechazada por el usuario.`);
        continue;
      }
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new Error(`Protocolo no permitido: ${parsed.protocol}`);
        }
        reply.tools.push(`Leyendo ${parsed.hostname}`);
        const r = await fetch(parsed.toString(), { signal: ctx.signal });
        const body = await r.text();
        const out = `Contenido de ${parsed.toString()} (HTTP ${r.status}, primeros 4000 chars):\n${body.slice(0, 4000)}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: r.ok, output: out.slice(0, 1000) });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        const out = `No se pudo leer ${rawUrl}: ${e.message}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: false, output: out });
      }
      continue;
    }

    if (name === 'fs_list') {
      reply.tools.push('Listando carpeta PC');
      let out = '';
      if (dirHandle) {
        if (await getDirectoryPermission('read') !== 'granted') {
          out = `La carpeta "${dirHandle.name}" está conectada, pero el permiso de lectura venció. Volvé a abrir Carpeta PC y concedé acceso.`;
        } else {
          const names = [];
          for await (const entry of dirHandle.values()) names.push(`${entry.kind === 'directory' ? '📁' : '📄'} ${entry.name}`);
          out = `Archivos en ${dirHandle.name}:\n${names.join('\n') || '(vacía)'}`;
        }
      } else if (virtualFolderFiles.size) {
        out = `Archivos cargados como copia de solo lectura:\n${[...virtualFolderFiles.keys()].join('\n')}`;
      } else {
        out = 'No hay carpeta conectada.';
      }
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok: true, output: out });
      continue;
    }

    if (name === 'fs_read') {
      const fname = String(args.path || '').trim();
      reply.tools.push(`Leyendo ${fname}`);
      let out = '';
      let ok = true;
      if (dirHandle) {
        try {
          if (await getDirectoryPermission('read') !== 'granted') throw new Error('Permiso de lectura no concedido. Volvé a conectar la carpeta.');
          const fh = await getFileHandleByPath(fname);
          const f = await fh.getFile();
          out = `Contenido de ${fname}:\n${(await f.text()).slice(0, 6000)}`;
        } catch (e) {
          ok = false;
          out = `Error leyendo ${fname}: ${e.message}`;
        }
      } else if (virtualFolderFiles.has(fname)) {
        out = `Contenido de ${fname}:\n${virtualFolderFiles.get(fname).slice(0, 6000)}`;
      } else {
        ok = false;
        out = `Archivo "${fname}" no encontrado en la carpeta conectada.`;
      }
      observations.push(out);
      recordToolTrace({ toolName: name, args, durationMs: performance.now() - t0, ok, output: out.slice(0, 1000) });
      continue;
    }

    if (name === 'fs_write') {
      const fname = String(args.path || '').trim();
      const content = String(args.content ?? '');
      const gate = await gateWithApproval(dot, 'fs_write', {
        title: `Escribir archivo "${fname}"`,
        summary: `@${dot.name} quiere guardar ${content.length} caracteres en "${fname}".`,
        payload: { path: fname, preview: content.slice(0, 320) }
      }, hooks);
      if (!gate.approved) {
        const out = `Escritura de "${fname}" rechazada por el usuario${gate.note ? `: ${gate.note}` : '.'}`;
        observations.push(out);
        recordToolTrace({ toolName: name, args: { path: fname }, durationMs: performance.now() - t0, ok: false, output: out });
        continue;
      }

      reply.tools.push(`Guardando ${fname}`);
      if (dirHandle) {
        try {
          if (await getDirectoryPermission('readwrite') !== 'granted') {
            throw new Error('Permiso de escritura no concedido. Volvé a abrir Carpeta PC y elegí acceso de lectura y escritura.');
          }
          const fh = await getFileHandleByPath(fname, { create: true });
          const w = await fh.createWritable();
          await w.write(content);
          await w.close();
          const out = `Archivo ${fname} escrito en disco correctamente.`;
          observations.push(out);
          recordToolTrace({ toolName: name, args: { path: fname }, durationMs: performance.now() - t0, ok: true, output: out });
        } catch (e) {
          const out = `Error escribiendo ${fname}: ${e.message}`;
          observations.push(out);
          recordToolTrace({ toolName: name, args: { path: fname }, durationMs: performance.now() - t0, ok: false, output: out });
        }
      } else {
        virtualFolderFiles.set(fname, content);
        const out = `Archivo ${fname} guardado sólo en memoria. Conectá una carpeta local desde un navegador compatible con File System Access para escribir en disco.`;
        observations.push(out);
        recordToolTrace({ toolName: name, args: { path: fname }, durationMs: performance.now() - t0, ok: true, output: out });
      }
    }
  }

  // Delegaciones paralelas entre Dots
  if (askCalls.length) {
    const depth = ctx.depth || 0;
    const callStack = ctx.callStack || new Set([dot.id]);
    const thread = ctx.thread;
    if (!Array.isArray(ctx.delegatedDots)) ctx.delegatedDots = [];

    const askTasks = askCalls.map(async req => {
      const rawName = String(req.target_dot || '').trim();
      const rawTarget = rawName.replace(/^@+/, '').toLowerCase();
      const task = String(req.instruction || '').trim();
      const targetDot = state.dots.find(d => d.name.toLowerCase() === rawTarget || (d.handle || '').toLowerCase() === rawTarget)
        || state.dots.find(d => d.name.toLowerCase().includes(rawTarget) && d.id !== dot.id);

      if (!targetDot) {
        return `No se encontró ningún Dot llamado "${rawName}". Disponibles: ${state.dots.map(d => '@' + (d.handle || d.name)).join(', ')}.`;
      }
      if (targetDot.id === dot.id) {
        return `No podés delegarte una tarea a vos mismo (@${dot.name}).`;
      }
      if (callStack.has(targetDot.id) || depth >= 2) {
        return `Límite de delegación alcanzado para @${targetDot.name}; resolvé esta parte directamente.`;
      }

      const gate = await gateWithApproval(dot, 'ask_dot', {
        title: `Delegar tarea a @${targetDot.name}`,
        summary: `@${dot.name} (modo supervisado) solicita delegar a @${targetDot.name}: "${task.slice(0, 140)}"`,
        payload: { target: targetDot.name, instruction: task.slice(0, 300) }
      }, hooks);
      if (!gate.approved) {
        return `Delegación a @${targetDot.name} rechazada por el usuario.`;
      }

      const badge = `Consultando a @${targetDot.name}`;
      if (!reply.tools.includes(badge)) reply.tools.push(badge);
      if (thread) {
        updateMessageInDom(thread.id, reply, true);
        appendConsoleEntry('info', `Delegando tarea de @${dot.name} a @${targetDot.name}.`);
      }

      const subReply = {
        id: uid(),
        role: 'assistant',
        dotId: targetDot.id,
        delegatedBy: dot.name,
        content: '',
        tools: [`Solicitado por @${dot.name}`],
        toolCalls: [],
        _streaming: true
      };

      if (thread) {
        thread.messages.push(subReply);
        thread.updatedAt = Date.now();
        updateMessageInDom(thread.id, subReply, true);
        if (state.activeThreadId === thread.id && typeof document !== 'undefined' && !document.querySelector(`[data-msg-id="${CSS.escape(subReply.id)}"]`)) {
          renderChat();
        }
        ctx.insertedSubMessages = true;
        ctx.delegatedDots.push(targetDot.name);
      }

      setSubDotBusy(targetDot.id, +1);
      try {
        const subHistory = [{ role: 'user', content: `[Colaboración solicitada por @${dot.name} (${dot.role})]\n\n${task}` }];
        const subStack = new Set([...callStack, targetDot.id]);
        const maxSubSteps = state.cfg.autoMode ? 2 : 1;
        for (let s = 0; s < maxSubSteps; s++) {
          if (s > 0) {
            subReply.content = '';
            subReply.toolCalls = [];
          }
          await callModelWithFailover(
            targetDot,
            subHistory,
            subReply,
            () => { if (thread) updateMessageInDom(thread.id, subReply, true); },
            s,
            { signal: ctx.signal }
          );
          const subCtx = { thread, signal: ctx.signal, depth: depth + 1, callStack: subStack, delegatedDots: [] };
          const subObs = await executeAgentTools(targetDot, subReply, subCtx, hooks);
          if (thread) updateMessageInDom(thread.id, subReply, false);
          if (subCtx.insertedSubMessages) break;
          if (!subObs.length) break;
          subHistory.push({ role: 'assistant', content: subReply.content || '(herramientas invocadas)' });
          subHistory.push({ role: 'user', content: `Observaciones de herramientas:\n${subObs.join('\n\n')}` });
        }
        if (thread) updateMessageInDom(thread.id, subReply, false);
        const compactSub = subReply.content.replace(/```[\s\S]*?```/g, '[Código generado por @' + targetDot.name + ' ya visible en el hilo y en la Computadora.]');
        return `Respuesta de @${targetDot.name} (${targetDot.role}):\n${compactSub}`;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        subReply.error = true;
        subReply.content = `⚠️ Error de @${targetDot.name}: ${e.message}`;
        if (thread) updateMessageInDom(thread.id, subReply, false);
        return `Error consultando a @${targetDot.name}: ${e.message}`;
      } finally {
        subReply._streaming = false;
        setSubDotBusy(targetDot.id, -1);
      }
    });

    const results = await Promise.all(askTasks);
    results.filter(Boolean).forEach(r => observations.push(r));
  }

  // Meta-herramientas de la Bóveda
  if (typeof window !== 'undefined' && window.MisDotsVault) {
    const vaultOpts = { defaultProxyUrl: state.cfg.corsProxyUrl || '', signal: ctx.signal || null };
    if (nativeVaultCalls.length && typeof window.MisDotsVault.runToolCalls === 'function') {
      const obsNative = await window.MisDotsVault.runToolCalls(nativeVaultCalls, reply, vaultOpts);
      if (obsNative.length) observations.push(...obsNative);
    }
    const textVaultObs = await window.MisDotsVault.runMetaTools(reply, vaultOpts);
    if (textVaultObs.length) observations.push(...textVaultObs);
  }

  reply.toolCalls = [];
  return observations;
}
