/**
 * missions.js — Misiones persistentes en segundo plano (task continuity estilo OpenAI Dots)
 * con historial de ejecuciones, hitos (milestones), pausa/reanudación y notificaciones proactivas
 * hacia Discord, Slack, Telegram o Webhook genérico.
 */

import { uid, state, persistState, buildProxyUrl, normalizeProxyBase } from './state.js';
import { getActiveSpace } from './spaces.js';

export function ensureMissionsState() {
  if (!Array.isArray(state.missions)) state.missions = [];

  // Migrar rutinas legacy (`state.schedules`) a misiones persistentes sin perder datos
  if (Array.isArray(state.schedules) && state.schedules.length) {
    for (const s of state.schedules) {
      if (!s || state.missions.some(m => m.id === s.id)) continue;
      state.missions.push({
        id: s.id || `mis-${uid()}`,
        dotId: s.dotId || 'dot-core',
        spaceId: state.activeSpaceId || 'space-main',
        title: String(s.prompt || 'Misión autónoma').slice(0, 48),
        goal: String(s.prompt || ''),
        intervalMin: Math.max(1, Number(s.interval) || 15),
        status: 'active',
        milestones: [],
        lastRunAt: Number(s.lastRun) || 0,
        nextRunAt: (Number(s.lastRun) || Date.now()) + (Math.max(1, Number(s.interval) || 15) * 60 * 1000),
        runCount: 0,
        lastSummary: '',
        history: [],
        notifyExternal: true,
        createdAt: Date.now()
      });
    }
    state.schedules = [];
  }
  return state.missions;
}

export async function createMission({
  dotId,
  title,
  goal,
  intervalMin = 15,
  milestones = [],
  notifyExternal = true,
  spaceId = null
}) {
  ensureMissionsState();
  const cleanGoal = String(goal || '').trim();
  if (!cleanGoal) throw new Error('Falta describir el objetivo de la misión');
  const mins = Math.max(1, Number(intervalMin) || 15);
  const now = Date.now();
  const parsedMilestones = Array.isArray(milestones)
    ? milestones.map(m => (typeof m === 'string' ? { text: m.trim(), done: false } : { text: String(m?.text || '').trim(), done: Boolean(m?.done) })).filter(m => m.text)
    : String(milestones || '').split(/[\n|]+/).map(s => s.trim()).filter(Boolean).map(text => ({ text, done: false }));

  const mission = {
    id: `mis-${uid()}`,
    dotId: dotId || state.activeDotId || 'dot-core',
    spaceId: spaceId || getActiveSpace()?.id || 'space-main',
    title: String(title || cleanGoal.slice(0, 48)).trim(),
    goal: cleanGoal,
    intervalMin: mins,
    status: 'active',
    milestones: parsedMilestones,
    lastRunAt: 0,
    nextRunAt: now + mins * 60 * 1000,
    runCount: 0,
    lastSummary: '',
    history: [],
    notifyExternal: Boolean(notifyExternal),
    createdAt: now
  };
  state.missions.unshift(mission);
  await persistState();
  return mission;
}

export async function toggleMissionStatus(missionId) {
  ensureMissionsState();
  const m = state.missions.find(x => x.id === missionId);
  if (!m) return null;
  if (m.status === 'active') {
    m.status = 'paused';
  } else {
    m.status = 'active';
    m.nextRunAt = Date.now() + m.intervalMin * 60 * 1000;
  }
  await persistState();
  return m;
}

export async function updateMissionProgress(missionId, { status, summary, completedMilestone } = {}) {
  ensureMissionsState();
  const m = state.missions.find(x => x.id === missionId);
  if (!m) return null;
  if (status && ['active', 'paused', 'waiting_approval', 'completed'].includes(status)) {
    m.status = status;
  }
  if (summary) m.lastSummary = String(summary).slice(0, 800);
  if (completedMilestone && Array.isArray(m.milestones)) {
    const needle = String(completedMilestone).trim().toLowerCase();
    const target = m.milestones.find(ms => ms.text.toLowerCase().includes(needle));
    if (target) target.done = true;
    else m.milestones.push({ text: String(completedMilestone).trim(), done: true });
  }
  await persistState();
  return m;
}

export async function recordMissionRun(missionId, { ok = true, summary = '' } = {}) {
  ensureMissionsState();
  const m = state.missions.find(x => x.id === missionId);
  if (!m) return null;
  const now = Date.now();
  m.lastRunAt = now;
  m.runCount = (m.runCount || 0) + 1;
  m.nextRunAt = now + m.intervalMin * 60 * 1000;
  const cleanSummary = String(summary || '').replace(/\[\[[A-Z_]+:?[\s\S]*?\]\]/gi, '').trim().slice(0, 420);
  if (cleanSummary) m.lastSummary = cleanSummary;
  if (!Array.isArray(m.history)) m.history = [];
  m.history.unshift({ at: now, ok: Boolean(ok), summary: cleanSummary || (ok ? 'Ciclo completado' : 'Error en ciclo') });
  if (m.history.length > 20) m.history = m.history.slice(0, 20);
  await persistState();
  return m;
}

export async function deleteMission(missionId) {
  ensureMissionsState();
  state.missions = state.missions.filter(m => m.id !== missionId);
  await persistState();
}

export function buildMissionPrompt(mission) {
  const milestonesText = (mission.milestones || []).length
    ? mission.milestones.map((ms, i) => `${i + 1}. [${ms.done ? 'x' : ' '}] ${ms.text}`).join('\n')
    : '(sin hitos fijos todavía)';
  return `[Misión Autónoma en Curso · "${mission.title}" · Ciclo #${(mission.runCount || 0) + 1}]
Objetivo persistente: ${mission.goal}
Estado de hitos:
${milestonesText}
${mission.lastSummary ? `Último reporte previo (evitá repetir lo mismo si no hubo novedades):\n${mission.lastSummary}` : 'Esta es la primera ejecución de la misión.'}

Instrucciones:
- Ejecutá las comprobaciones o acciones necesarias usando tus herramientas nativas.
- Si completás un hito o la misión entera, actualizalo con mission_update_status({ mission_id: "${mission.id}", ... }).
- Entregá un resumen ejecutivo breve con novedades o próximos pasos.`;
}

export function buildProactivePayload(webhookUrl, { title, message, dotName = 'Dot', event = 'mission_update' }) {
  const url = String(webhookUrl || '').trim();
  const fullText = `🤖 **@${dotName}** — **${title}**\n${message}`;
  if (/discord(?:app)?\.com\/api\/webhooks\//i.test(url)) {
    return { content: fullText.slice(0, 1950) };
  }
  if (/hooks\.slack\.com\//i.test(url)) {
    return { text: `*@${dotName}* — *${title}*\n${message}` };
  }
  if (/api\.telegram\.org\/bot/i.test(url)) {
    return { text: `@${dotName} — ${title}\n${message}` };
  }
  return { event, dot: dotName, title, message, timestamp: new Date().toISOString() };
}

/**
 * Envía aviso proactivo (Notificación de escritorio + Webhook externo opcional a Discord/Slack/Telegram/n8n).
 */
export async function sendProactiveNotification({ title, message, dotName = 'Dot', event = 'mission_update', fetchImpl = null } = {}) {
  const cleanTitle = String(title || 'Mis Dots Studio');
  const cleanMsg = String(message || '').slice(0, 600);

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(`@${dotName}: ${cleanTitle}`, { body: cleanMsg }); } catch {}
  }

  const webhookUrl = String(state.cfg?.proactiveWebhookUrl || '').trim();
  if (!webhookUrl) return { ok: true, externalSent: false };

  let parsed;
  try {
    parsed = new URL(webhookUrl);
    if (parsed.protocol !== 'https:') return { ok: false, externalSent: false, error: 'Webhook debe ser HTTPS' };
  } catch {
    return { ok: false, externalSent: false, error: 'URL de webhook inválida' };
  }

  const payload = buildProactivePayload(webhookUrl, { title: cleanTitle, message: cleanMsg, dotName, event });
  const proxyBase = normalizeProxyBase(state.cfg?.corsProxyUrl || '');
  const doFetch = fetchImpl || ((u, o) => fetch(u, o));
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  };

  try {
    const res = await doFetch(webhookUrl, init);
    return { ok: res.ok, externalSent: res.ok, status: res.status };
  } catch {
    if (proxyBase) {
      try {
        const res = await doFetch(buildProxyUrl(proxyBase, webhookUrl), init);
        return { ok: res.ok, externalSent: res.ok, status: res.status, viaProxy: true };
      } catch (e) {
        return { ok: false, externalSent: false, error: e.message };
      }
    }
    return { ok: false, externalSent: false, error: 'Bloqueo CORS/red al enviar webhook' };
  }
}
