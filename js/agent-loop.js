/**
 * agent-loop.js — Meta-herramientas de la Bóveda (máximo 3 en el prompt inicial)
 * y bucle agéntico con soporte multi-proveedor + failover automático.
 */

import { STORES, getRecord } from './vault-db.js';
import { vaultSearch } from './vault-search.js';
import { executeConnector, readCCRTool, sanitizeSecretOutput } from './vault-executor.js';
import { assembleTurn, trySerializeTabular, compressReversible, estimateTokens } from './spider-context-engine.js';
import { tokenBudgetTracker } from './token-budget-tracker.js';

/**
 * Definición formal de las ÚNICAS 3 meta-herramientas expuestas al LLM en cada turno.
 * Mantiene el prompt inicial mínimo y constante aunque haya miles de conectores/skills en IndexedDB.
 */
export const VAULT_META_TOOLS = Object.freeze([
  {
    name: 'search_vault',
    description: 'Busca conectores o skills relevantes en la Bóveda local y devuelve solo los esquemas del top-N.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        type: { type: 'string', enum: ['connector', 'skill', 'all'], default: 'all' },
        limit: { type: 'number', default: 5 }
      },
      required: ['query']
    }
  },
  {
    name: 'load_skill',
    description: 'Carga bajo demanda las instrucciones completas y pasos de una skill específica.',
    parameters: {
      type: 'object',
      properties: { skill_id: { type: 'string' } },
      required: ['skill_id']
    }
  },
  {
    name: 'execute_connector',
    description: 'Ejecuta un conector de la Bóveda validando parámetros y respetando confirmaciones.',
    parameters: {
      type: 'object',
      properties: {
        connector_id: { type: 'string' },
        args: { type: 'object' },
        confirmed: { type: 'boolean', default: false }
      },
      required: ['connector_id']
    }
  }
]);

/**
 * Bloque compacto para el System Prompt: solo 3 meta-herramientas, cero esquemas masivos.
 */
export function buildVaultMetaPrompt({ connectors = 0, skills = 0 } = {}) {
  return `Bóveda de Conectores y Skills bajo demanda (${connectors} conectores, ${skills} skills indexados localmente; NO cargados en este prompt):
Usá estas 3 meta-herramientas cuando necesites integraciones o procedimientos externos:
- Buscar en bóveda: [[SEARCH_VAULT: {"query":"...","type":"all","limit":5}]]
- Cargar skill completa: [[LOAD_SKILL: {"skill_id":"..."}]]
- Ejecutar conector: [[EXECUTE_CONNECTOR: {"connector_id":"...","args":{},"confirmed":false}]]
Regla: buscá primero con SEARCH_VAULT antes de adivinar IDs; si un conector tiene consequentialHint=true, pedí confirmación explícita al usuario antes de pasar confirmed:true.`;
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Extrae llamadas a las 3 meta-herramientas desde la respuesta textual del LLM.
 */
export function parseMetaToolCalls(text) {
  const src = String(text || '');
  const calls = [];
  const patterns = [
    { name: 'search_vault', re: /\[\[SEARCH_VAULT:\s*(\{[\s\S]*?\})\s*\]\]/g },
    { name: 'load_skill', re: /\[\[LOAD_SKILL:\s*(\{[\s\S]*?\})\s*\]\]/g },
    { name: 'execute_connector', re: /\[\[EXECUTE_CONNECTOR:\s*(\{[\s\S]*?\})\s*\]\]/g },
    { name: 'read_ccr', re: /\[\[READ_CCR:\s*(\{[\s\S]*?\})\s*\]\]/g }
  ];
  for (const { name, re } of patterns) {
    for (const m of src.matchAll(re)) {
      const parsed = safeJsonParse(m[1]);
      if (parsed && typeof parsed === 'object') {
        calls.push({ name, args: parsed });
      }
    }
  }
  return calls;
}

/**
 * Despacha una de las 3 meta-herramientas bajo demanda.
 */
export async function dispatchMetaTool(name, args = {}, ctx = {}) {
  if (name === 'search_vault') {
    const searchImpl = ctx.searchIndex || vaultSearch;
    return searchImpl.searchHydrated({
      query: String(args.query || ''),
      type: ['connector', 'skill', 'all'].includes(args.type) ? args.type : 'all',
      limit: Number(args.limit) || 5
    });
  }

  if (name === 'load_skill') {
    const skillId = String(args.skill_id || '').trim();
    if (!skillId) return { ok: false, error: 'Falta skill_id' };
    const loader = ctx.getSkill || (id => getRecord(STORES.SKILLS, id));
    const skill = await loader(skillId);
    if (!skill) return { ok: false, error: `Skill "${skillId}" no encontrada.` };
    return {
      ok: true,
      skill: {
        id: skill.id,
        title: skill.title,
        description: skill.description,
        requiredConnectors: skill.requiredConnectors,
        steps: skill.steps,
        instructions: skill.instructions
      }
    };
  }

  if (name === 'execute_connector') {
    return executeConnector(
      {
        connector_id: args.connector_id,
        args: args.args || {},
        confirmed: Boolean(args.confirmed)
      },
      {
        getConnector: ctx.getConnector,
        getCredential: ctx.getCredential,
        fetchImpl: ctx.fetchImpl,
        defaultProxyUrl: ctx.defaultProxyUrl || '',
        onConfirm: ctx.onConfirm || null,
        timeoutMs: ctx.timeoutMs || 20000,
        signal: ctx.signal || null
      }
    );
  }

  if (name === 'read_ccr') {
    return readCCRTool(args.ccrId || args.id, args.offset ?? 0, args.length ?? 1200);
  }

  return { ok: false, error: `Meta-herramienta desconocida: ${name}` };
}

/**
 * Formatea la observación devuelta al modelo tras ejecutar una meta-herramienta.
 * Maneja de forma explícita `auth_required` para evitar que el modelo alucine que el servicio está caído.
 */
export function formatMetaToolObservation(name, result) {
  if (name === 'execute_connector' && result && result.errorCode === 'auth_required') {
    return [
      `[AUTH_REQUIRED] ${result.message}`,
      `El conector "${result.connectorName}" (${result.connectorId}) NO está caído ni inaccesible; simplemente falta cargar la credencial "${result.authRef}" en credentials_vault.`,
      `Instrucción para tu respuesta: informá claramente al usuario que falta configurar el token para "${result.authRef}" en Herramientas -> Bóveda Conectores & Skills -> pestaña Credenciales (con el botón rápido en pantalla) y luego reintentar. NO digas que el servicio está caído ni inventes errores de red.`,
      `Detalle JSON: ${JSON.stringify(result)}`
    ].join('\n');
  }
  return `Resultado de ${name}:\n${JSON.stringify(result)}`;
}

/**
 * Comprime y formatea resultados de `search_vault` con TOON + CCR compartidos entre loop y UI.
 */
export async function formatCompressedToolObservation(name, result, budgetTracker = tokenBudgetTracker) {
  if (name === 'search_vault' && result?.results?.length) {
    const tab = trySerializeTabular(result.results, 'vault_hits');
    const ccr = await compressReversible(tab.text, { threshold: 1100, previewChars: 550, label: 'search_vault' });
    const saved = (tab.savedChars || 0) + (ccr.savedChars || 0);
    if (saved > 0 && budgetTracker) {
      budgetTracker.recordSpiderSavings(estimateTokens(' '.repeat(saved)));
    }
    return `Resultados search_vault (${result.count} en ${result.elapsedMs} ms):\n${ccr.text}`;
  }
  return formatMetaToolObservation(name, result);
}

/**
 * Bucle agéntico con failover multi-proveedor y rotación ante 403/429/timeout sin romper el turno.
 */
export async function runFailoverAgentLoop({
  providers = [],
  callProvider,
  staticSystemPrefix = '',
  messages = [],
  graphNodes = [],
  providerTier = 'balanced',
  budgetTracker = tokenBudgetTracker,
  metaCtx = {},
  maxSteps = 6,
  onStep = null,
  onProviderFailover = null
}) {
  if (!providers.length) throw new Error('No hay proveedores configurados');
  const history = [...messages];
  const toolLog = [];
  const providerErrors = [];

  for (let step = 0; step < maxSteps; step++) {
    let assistantText = '';
    let succeeded = false;
    let activeProv = null;
    let activeModel = '';
    let apiUsage = null;
    let assembled = null;

    const lastUser = [...history].reverse().find(m => m.role === 'user');
    const userQuery = String(lastUser?.content || '');

    for (let pIdx = 0; pIdx < providers.length; pIdx++) {
      const prov = providers[pIdx];
      const modelsToTry = Array.isArray(prov.freeModels) && prov.freeModels.length
        ? prov.freeModels
        : [prov.model].filter(Boolean);

      const snap = budgetTracker ? budgetTracker.getSnapshot(prov.provider) : null;
      const ultraSaveMode = Boolean(snap?.ultraSaveMode);

      assembled = assembleTurn({
        staticSystemPrefix,
        userQuery: '',
        graphNodes: step === 0 ? graphNodes : [],
        recentTurns: history,
        providerTier: prov.tier || providerTier,
        ultraSaveMode
      });

      for (const model of modelsToTry) {
        try {
          if (budgetTracker) budgetTracker.setActiveProvider(prov.provider, model);
          const rawOut = await callProvider(
            { ...prov, model, max_tokens: assembled.max_tokens, temperature: assembled.temperature, system: assembled.system },
            assembled.messages,
            step
          );
          if (rawOut && typeof rawOut === 'object') {
            assistantText = String(rawOut.content || '');
            apiUsage = rawOut.usage || null;
          } else {
            assistantText = String(rawOut || '');
            apiUsage = null;
          }
          activeProv = prov;
          activeModel = model;
          succeeded = true;
          break;
        } catch (err) {
          const cleanMsg = sanitizeSecretOutput(err?.message || String(err), prov.key || '');
          providerErrors.push(`${prov.provider}/${model}: ${cleanMsg}`);
          if (onProviderFailover) {
            onProviderFailover({ provider: prov.provider, model, error: cleanMsg });
          }
        }
      }
      if (succeeded) break;
    }

    if (!succeeded) {
      throw new Error(`Failover agotado:\n${providerErrors.join('\n')}`);
    }

    if (budgetTracker && activeProv) {
      const inputChars = (assembled?.system?.length || 0) +
        (assembled?.messages || []).reduce((acc, m) => acc + String(m.content || '').length, 0);
      budgetTracker.recordTurn({
        provider: activeProv.provider,
        model: activeModel,
        usage: apiUsage,
        inputChars,
        outputChars: assistantText.length,
        tokensSavedBySpider: assembled?.metrics?.estimatedTokensSaved || 0
      });
    }

    const calls = parseMetaToolCalls(assistantText);
    if (onStep) onStep({ step, assistantText, calls, assembled });
    if (!calls.length) {
      return { content: assistantText, toolLog, providerErrors, steps: step + 1 };
    }

    const observations = [];
    for (const call of calls) {
      const result = await dispatchMetaTool(call.name, call.args, metaCtx);
      toolLog.push({ step, name: call.name, args: call.args, result });
      observations.push(await formatCompressedToolObservation(call.name, result, budgetTracker));
    }

    history.push({ role: 'assistant', content: assistantText });
    history.push({ role: 'user', content: `Observaciones de la Bóveda:\n${observations.join('\n\n')}` });
  }

  return {
    content: history[history.length - 1]?.content || '',
    toolLog,
    providerErrors,
    steps: maxSteps
  };
}
