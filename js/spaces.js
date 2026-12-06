/**
 * spaces.js — Spaces colaborativos compartidos entre el usuario y todos los Dots.
 * Cada Space agrupa páginas Markdown vivas (leídas y editadas por humanos y Dots)
 * y contexto compartido para trabajo multi-agente continuo.
 */

import { uid, state, persistState } from './state.js';

export const DEFAULT_SPACE_ID = 'space-main';

export function ensureDefaultSpaces() {
  if (!Array.isArray(state.spaces) || !state.spaces.length) {
    state.spaces = [
      {
        id: DEFAULT_SPACE_ID,
        name: 'Workspace Principal',
        icon: '🚀',
        description: 'Espacio compartido de proyectos, briefs y notas para todo tu equipo de Dots.',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pages: [
          {
            id: 'page-readme',
            title: 'Resumen del Proyecto',
            content: '# Workspace Principal\n\nUsá este Space para compartir notas, specs y resultados entre @Dot, @Builder y @Scout. Cualquier Dot puede leer o actualizar estas páginas con sus herramientas nativas.',
            updatedAt: Date.now(),
            updatedBy: 'Sistema'
          }
        ]
      }
    ];
  }
  if (!state.activeSpaceId || !state.spaces.some(s => s.id === state.activeSpaceId)) {
    state.activeSpaceId = state.spaces[0].id;
  }
  return state.spaces;
}

export function getActiveSpace() {
  ensureDefaultSpaces();
  return state.spaces.find(s => s.id === state.activeSpaceId) || state.spaces[0];
}

export function setActiveSpace(spaceId) {
  ensureDefaultSpaces();
  if (state.spaces.some(s => s.id === spaceId)) {
    state.activeSpaceId = spaceId;
  }
  return getActiveSpace();
}

export async function createSpace({ name, icon = '📁', description = '' }) {
  ensureDefaultSpaces();
  const cleanName = String(name || '').trim() || 'Nuevo Space';
  const sp = {
    id: `space-${uid()}`,
    name: cleanName,
    icon: String(icon || '📁').trim().slice(0, 4),
    description: String(description || '').trim(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pages: []
  };
  state.spaces.unshift(sp);
  state.activeSpaceId = sp.id;
  await persistState();
  return sp;
}

export async function deleteSpace(spaceId) {
  ensureDefaultSpaces();
  if (state.spaces.length <= 1) return false;
  state.spaces = state.spaces.filter(s => s.id !== spaceId);
  if (state.activeSpaceId === spaceId) {
    state.activeSpaceId = state.spaces[0].id;
  }
  await persistState();
  return true;
}

export function listSpacePages(spaceId = null) {
  const sp = spaceId ? state.spaces?.find(s => s.id === spaceId) : getActiveSpace();
  return Array.isArray(sp?.pages) ? sp.pages : [];
}

export function readSpacePage(titleOrId, spaceId = null) {
  const pages = listSpacePages(spaceId);
  const needle = String(titleOrId || '').trim().toLowerCase();
  if (!needle) return null;
  return pages.find(p => p.id === titleOrId || p.title.toLowerCase() === needle)
    || pages.find(p => p.title.toLowerCase().includes(needle))
    || null;
}

export async function upsertSpacePage({ title, content, updatedBy = 'Usuario', spaceId = null }) {
  const sp = spaceId ? state.spaces?.find(s => s.id === spaceId) : getActiveSpace();
  if (!sp) throw new Error('Space no encontrado');
  if (!Array.isArray(sp.pages)) sp.pages = [];
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) throw new Error('Falta el título de la página');

  const now = Date.now();
  const existing = sp.pages.find(p => p.title.toLowerCase() === cleanTitle.toLowerCase());
  if (existing) {
    existing.title = cleanTitle;
    existing.content = String(content ?? '');
    existing.updatedAt = now;
    existing.updatedBy = String(updatedBy || 'Usuario');
    sp.updatedAt = now;
    await persistState();
    return { page: existing, created: false };
  }
  const page = {
    id: `page-${uid()}`,
    title: cleanTitle,
    content: String(content ?? ''),
    updatedAt: now,
    updatedBy: String(updatedBy || 'Usuario')
  };
  sp.pages.unshift(page);
  sp.updatedAt = now;
  await persistState();
  return { page, created: true };
}

export async function deleteSpacePage(pageId, spaceId = null) {
  const sp = spaceId ? state.spaces?.find(s => s.id === spaceId) : getActiveSpace();
  if (!sp || !Array.isArray(sp.pages)) return false;
  const before = sp.pages.length;
  sp.pages = sp.pages.filter(p => p.id !== pageId);
  sp.updatedAt = Date.now();
  await persistState();
  return sp.pages.length < before;
}

export function buildActiveSpacePromptBlock() {
  const sp = getActiveSpace();
  if (!sp) return '';
  const pages = Array.isArray(sp.pages) ? sp.pages : [];
  const summaryLines = pages.slice(0, 8).map(p => {
    const preview = String(p.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return `- "${p.title}" (act. por ${p.updatedBy || 'Usuario'}): ${preview}${preview.length >= 140 ? '…' : ''}`;
  });
  return `Space colaborativo activo: ${sp.icon} ${sp.name}${sp.description ? ` — ${sp.description}` : ''}
Páginas compartidas (${pages.length}):
${summaryLines.length ? summaryLines.join('\n') : '- (sin páginas aún; podés crear una con space_write_page)'}`;
}
