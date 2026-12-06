/**
 * agent-tools.js — Ejecutor de herramientas integradas de los Dots:
 * TASK_PLAN, SAVE_MEMORY, CALC (seguro sin eval), NOTIFY, CLIPBOARD, FETCH_URL,
 * FS_LIST / FS_READ / FS_WRITE, ASK_DOT (paralelo) y Bóveda de Conectores.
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
import { callModelWithFailover } from './providers.js';

/**
 * Extrae bloques [[FS_WRITE: ruta | contenido]] permitiendo `]]` dentro del contenido
 * cuando hay otra etiqueta o fin de bloque/mensaje después.
 */
export function extractFsWriteCommands(text) {
  const src = String(text || '');
  const results = [];
  const openRe = /\[\[FS_WRITE:\s*([^|\]]+)\|\s*/g;
  let match;
  while ((match = openRe.exec(src)) !== null) {
    const fname = match[1].trim();
    const contentStart = openRe.lastIndex;
    // Buscar el cierre `]]` que esté seguido por fin de texto, nueva línea o siguiente `[[`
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

export async function executeAgentTools(dot, reply, ctx = {}, hooks = {}) {
  const {
    updateMessageInDom = () => {},
    setSubDotBusy = () => {},
    appendConsoleEntry = () => {},
    renderChat = () => {}
  } = hooks;

  const text = reply.content || '';
  const observations = [];

  const planMatch = text.match(/\[\[TASK_PLAN:\s*([^\]]+)\]\]/);
  if (planMatch) {
    const steps = planMatch[1].split('|').map(s => s.trim()).filter(Boolean);
    $('agentPlanBar')?.classList.remove('hidden');
    if ($('agentPlanSteps')) {
      $('agentPlanSteps').innerHTML = steps.map((s, i) => `<div>${i + 1}. ${esc(s)}</div>`).join('');
    }
    reply.tools.push('Plan trazado');
  }

  for (const m of text.matchAll(/\[\[SAVE_MEMORY:\s*([^\]]+)\]\]/g)) {
    const item = m[1].trim();
    if (!item) continue;
    if (!state.memories[dot.id]) state.memories[dot.id] = [];
    if (!state.memories[dot.id].includes(item)) {
      state.memories[dot.id].push(item);
      reply.tools.push('Memoria guardada');
    }
  }

  for (const m of text.matchAll(/\[\[CALC:\s*([^\]]+)\]\]/g)) {
    const expr = m[1].trim();
    try {
      const res = safeEvalMath(expr);
      reply.tools.push(`Cálculo: ${expr}`);
      observations.push(`Resultado de [[CALC: ${expr}]] = ${res}`);
    } catch (e) {
      observations.push(`Error en cálculo "${expr}": ${e.message}`);
    }
  }

  for (const m of text.matchAll(/\[\[NOTIFY:\s*([^|\]]+)\|\s*([^\]]+)\]\]/g)) {
    reply.tools.push('Notificación enviada');
    if ('Notification' in window) {
      const title = m[1].trim();
      const body = m[2].trim();
      if (Notification.permission === 'granted') new Notification(title, { body });
      else Notification.requestPermission().then(p => { if (p === 'granted') new Notification(title, { body }); }).catch(() => {});
    }
  }

  for (const m of text.matchAll(/\[\[CLIPBOARD:\s*([^\]]+)\]\]/g)) {
    try {
      await navigator.clipboard.writeText(m[1].trim());
      reply.tools.push('Copiado al portapapeles');
    } catch {}
  }

  for (const m of text.matchAll(/\[\[FETCH_URL:\s*([^\]]+)\]\]/g)) {
    const rawUrl = m[1].trim();
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`Protocolo no permitido: ${parsed.protocol}`);
      }
      reply.tools.push(`Leyendo ${parsed.hostname}`);
      const r = await fetch(parsed.toString(), { signal: ctx.signal });
      const body = await r.text();
      observations.push(`Contenido de ${parsed.toString()} (HTTP ${r.status}, primeros 4000 chars):\n${body.slice(0, 4000)}`);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      observations.push(`No se pudo leer ${rawUrl}: ${e.message}`);
    }
  }

  const dirHandle = getLocalDirHandle();

  if (/\[\[FS_LIST\]\]/.test(text)) {
    reply.tools.push('Listando carpeta PC');
    if (dirHandle) {
      if (await getDirectoryPermission('read') !== 'granted') {
        observations.push(`La carpeta "${dirHandle.name}" está conectada, pero el permiso de lectura venció. Volvé a abrir Carpeta PC y concedé acceso.`);
      } else {
        const names = [];
        for await (const entry of dirHandle.values()) names.push(`${entry.kind === 'directory' ? '📁' : '📄'} ${entry.name}`);
        observations.push(`Archivos en ${dirHandle.name}:\n${names.join('\n') || '(vacía)'}`);
      }
    } else if (virtualFolderFiles.size) {
      observations.push(`Archivos cargados como copia de solo lectura:\n${[...virtualFolderFiles.keys()].join('\n')}`);
    } else {
      observations.push('No hay carpeta conectada.');
    }
  }

  for (const m of text.matchAll(/\[\[FS_READ:\s*([^\]]+)\]\]/g)) {
    const fname = m[1].trim();
    reply.tools.push(`Leyendo ${fname}`);
    if (dirHandle) {
      try {
        if (await getDirectoryPermission('read') !== 'granted') throw new Error('Permiso de lectura no concedido. Volvé a conectar la carpeta.');
        const fh = await getFileHandleByPath(fname);
        const f = await fh.getFile();
        observations.push(`Contenido de ${fname}:\n${(await f.text()).slice(0, 6000)}`);
      } catch (e) {
        observations.push(`Error leyendo ${fname}: ${e.message}`);
      }
    } else if (virtualFolderFiles.has(fname)) {
      observations.push(`Contenido de ${fname}:\n${virtualFolderFiles.get(fname).slice(0, 6000)}`);
    } else {
      observations.push(`Archivo "${fname}" no encontrado en la carpeta conectada.`);
    }
  }

  for (const { fname, content } of extractFsWriteCommands(text)) {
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
        observations.push(`Archivo ${fname} escrito en disco correctamente.`);
      } catch (e) {
        observations.push(`Error escribiendo ${fname}: ${e.message}`);
      }
    } else {
      virtualFolderFiles.set(fname, content);
      observations.push(`Archivo ${fname} guardado sólo en memoria. Conectá una carpeta local desde un navegador compatible con File System Access para escribir en disco.`);
    }
  }

  const askMatches = [...text.matchAll(/\[\[ASK_DOT:\s*([^|\]]+)\|\s*([\s\S]*?)\]\]/g)];
  if (askMatches.length) {
    const depth = ctx.depth || 0;
    const callStack = ctx.callStack || new Set([dot.id]);
    const thread = ctx.thread;
    if (!Array.isArray(ctx.delegatedDots)) ctx.delegatedDots = [];

    const askTasks = askMatches.map(async m => {
      const rawTarget = m[1].trim().replace(/^@+/, '').toLowerCase();
      const task = m[2].trim();
      const targetDot = state.dots.find(d => d.name.toLowerCase() === rawTarget)
        || state.dots.find(d => d.name.toLowerCase().includes(rawTarget) && d.id !== dot.id);

      if (!targetDot) {
        return `No se encontró ningún Dot llamado "${m[1].trim()}". Disponibles: ${state.dots.map(d => '@' + d.name).join(', ')}.`;
      }
      if (targetDot.id === dot.id) {
        return `No podés delegarte una tarea a vos mismo (@${dot.name}).`;
      }
      if (callStack.has(targetDot.id) || depth >= 2) {
        return `Límite de delegación alcanzado para @${targetDot.name}; resolvé esta parte directamente.`;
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
        _streaming: true
      };

      if (thread) {
        thread.messages.push(subReply);
        thread.updatedAt = Date.now();
        updateMessageInDom(thread.id, subReply, true);
        if (state.activeThreadId === thread.id && !document.querySelector(`[data-msg-id="${CSS.escape(subReply.id)}"]`)) {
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
          if (s > 0) subReply.content = '';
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
          subHistory.push({ role: 'assistant', content: subReply.content });
          subHistory.push({ role: 'user', content: `Observaciones de herramientas:\n${subObs.join('\n\n')}` });
        }
        if (thread) updateMessageInDom(thread.id, subReply, false);
        // Compactar bloques de código grandes al devolver al orquestador para evitar duplicación de artefactos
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

  if (window.MisDotsVault) {
    const vaultObs = await window.MisDotsVault.runMetaTools(reply, {
      defaultProxyUrl: state.cfg.corsProxyUrl || '',
      signal: ctx.signal || null
    });
    if (vaultObs.length) observations.push(...vaultObs);
  }

  return observations;
}
