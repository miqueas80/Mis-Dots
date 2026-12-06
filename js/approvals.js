/**
 * approvals.js — Bandeja de Aprobaciones Human-in-the-Loop y niveles de autonomía por Dot.
 * Permite pausar acciones sensibles (escritura de archivos, webhooks, conectores consecuentes,
 * delegaciones supervisadas) hasta que el usuario apruebe o rechace explícitamente.
 */

import { uid, state, persistState } from './state.js';

export const AUTONOMY_LEVELS = Object.freeze([
  { id: 'supervised', label: 'Supervisado', desc: 'Pide aprobación en escrituras, conectores externos y delegaciones.' },
  { id: 'balanced', label: 'Semi-autónomo (Recomendado)', desc: 'Actúa solo en tareas seguras; pide aprobación en acciones externas o escritura en disco.' },
  { id: 'autonomous', label: 'Autónomo', desc: 'Avanza sin pausas salvo acciones consecuentes críticas.' }
]);

const pendingResolvers = new Map(); // approvalId -> resolve({ approved, note })
const listeners = new Set();

export function onApprovalsChange(fn) {
  if (typeof fn === 'function') listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyChange() {
  for (const fn of listeners) {
    try { fn(getPendingApprovals()); } catch {}
  }
}

export function ensureApprovalsState() {
  if (!Array.isArray(state.approvals)) state.approvals = [];
  return state.approvals;
}

export function getPendingApprovals() {
  ensureApprovalsState();
  return state.approvals.filter(a => a.status === 'pending');
}

export function getAllApprovals() {
  ensureApprovalsState();
  return state.approvals;
}

export function getDotAutonomy(dot) {
  const val = String(dot?.autonomy || 'balanced');
  return AUTONOMY_LEVELS.some(a => a.id === val) ? val : 'balanced';
}

export function requiresApproval(dot, actionType) {
  const level = getDotAutonomy(dot);
  if (actionType === 'consequential_connector') return true;
  if (level === 'supervised') {
    return ['fs_write', 'ask_dot', 'space_write_page', 'fetch_url'].includes(actionType);
  }
  if (level === 'balanced') {
    return actionType === 'fs_write';
  }
  return false;
}

/**
 * Encola una solicitud en la Bandeja de Aprobaciones y pausa hasta la decisión del usuario.
 */
export function requestApproval({ dot, actionType, title, summary = '', payload = null, onCreated = null }) {
  ensureApprovalsState();
  const item = {
    id: `apr-${uid()}`,
    dotId: dot?.id || '',
    dotName: dot?.name || 'Dot',
    actionType: String(actionType || 'action'),
    title: String(title || 'Acción pendiente de aprobación'),
    summary: String(summary || ''),
    payload,
    status: 'pending',
    note: '',
    createdAt: Date.now(),
    resolvedAt: 0
  };
  state.approvals.unshift(item);
  if (state.approvals.length > 60) state.approvals = state.approvals.slice(0, 60);
  persistState();
  notifyChange();
  if (typeof onCreated === 'function') {
    try { onCreated(item); } catch {}
  }
  return new Promise(resolve => {
    pendingResolvers.set(item.id, resolve);
  });
}

export async function resolveApproval(approvalId, approved, note = '') {
  ensureApprovalsState();
  const item = state.approvals.find(a => a.id === approvalId);
  if (!item || item.status !== 'pending') return false;
  item.status = approved ? 'approved' : 'rejected';
  item.note = String(note || '').trim();
  item.resolvedAt = Date.now();
  await persistState();
  const resolver = pendingResolvers.get(approvalId);
  if (resolver) {
    pendingResolvers.delete(approvalId);
    resolver({ approved: Boolean(approved), note: item.note });
  }
  notifyChange();
  return true;
}

export async function clearResolvedApprovals() {
  ensureApprovalsState();
  state.approvals = state.approvals.filter(a => a.status === 'pending');
  await persistState();
  notifyChange();
}
