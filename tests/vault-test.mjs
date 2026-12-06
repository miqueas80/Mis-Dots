/**
 * tests/vault-test.mjs — Verificación automatizada en Node.js (sin dependencias externas)
 * Prueba:
 *  1) Índice liviano en RAM sobre 2.500 ítems con búsqueda <= 15 ms
 *  2) Cero saturación de contexto (exactamente 3 meta-herramientas en el prompt inicial)
 *  3) Validación de argumentos + bloqueo por consequentialHint sin confirmación explícita
 *  4) Transporte MCP Streamable HTTP (JSON-RPC 2.0 + SSE) y sanitización de secretos
 *  5) Failover multi-proveedor ante 429/403/timeout sin romper el loop del agente
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VaultSearchIndex } from '../js/vault-search.js';
import { GOOGLE_CLIENT_ID, GOOGLE_OAUTH_AUTH_REF } from '../js/config.js';
import { executeConnector, readCCRTool, sanitizeSecretOutput, interpolateEndpoint } from '../js/vault-executor.js';
import { toTOON, compressReversible, retrieveCCR, crawlGraph, assembleTurn } from '../js/spider-context-engine.js';
import { TokenBudgetTracker, formatCompactTokens } from '../js/token-budget-tracker.js';
import { safeEvalMath } from '../js/safe-calc.js';
import { sanitizeHandle, buildDotAvatarSvg, buildDotAvatarDataUri } from '../js/dot-avatar.js';
import { state, exportStudioBackup, importStudioBackup } from '../js/state.js';
import { ensureDefaultSpaces, createSpace, upsertSpacePage, readSpacePage, buildActiveSpacePromptBlock } from '../js/spaces.js';
import { requiresApproval, requestApproval, resolveApproval, getPendingApprovals, clearResolvedApprovals } from '../js/approvals.js';
import { createMission, updateMissionProgress, buildMissionPrompt, buildProactivePayload, deleteMission } from '../js/missions.js';
import { injectBridgeScript } from '../js/computer.js';
import { extractFsWriteCommands, collectUnifiedToolCalls, executeAgentTools } from '../js/agent-tools.js';
import { getActiveToolDefinitions, toOpenAITools, toGeminiFunctionDeclarations, toAnthropicTools } from '../js/tool-schemas.js';
import { extractNativeToolCallsFromJson, createStreamToolAccumulator } from '../js/providers.js';
import workerHandler from '../worker.js';
import {
  VAULT_META_TOOLS,
  buildVaultMetaPrompt,
  parseMetaToolCalls,
  formatMetaToolObservation,
  runFailoverAgentLoop
} from '../js/agent-loop.js';

// 1. Búsqueda bajo demanda sobre 2.500 conectores/skills en <= 15 ms
{
  const idx = new VaultSearchIndex();
  const records = [];
  for (let i = 0; i < 2498; i++) {
    records.push({
      id: `conn-${i}`,
      type: i % 5 === 0 ? 'skill' : 'connector',
      name: `Integración empresarial #${i}`,
      provider: `prov-${i % 20}`,
      category: `cat-${i % 12}`,
      tags: ['api', `tag${i % 50}`],
      summary: `Conector de prueba número ${i} para automatización general.`
    });
  }
  records.push({
    id: 'stripe-refund-payment',
    type: 'connector',
    name: 'Stripe: Reembolsar pago',
    provider: 'stripe',
    category: 'pagos',
    tags: ['stripe', 'reembolso', 'refund', 'pagos'],
    summary: 'Emite un reembolso total o parcial en Stripe.',
    consequentialHint: true
  });
  records.push({
    id: 'skill-invoice-audit',
    type: 'skill',
    name: 'Auditoría de facturación mensual',
    category: 'finanzas',
    tags: ['facturas', 'auditoria', 'stripe'],
    summary: 'Concilia cobros y reembolsos mensuales.'
  });

  idx.buildFromLightRecords(records);

  const t0 = performance.now();
  const hits = idx.searchLight({ query: 'reembolso stripe', type: 'connector', limit: 5 });
  const elapsedMs = performance.now() - t0;

  assert.equal(hits[0].id, 'stripe-refund-payment', 'Debe rankear primero el conector relevante');
  assert.ok(elapsedMs <= 15, `La búsqueda debe ser <= 15 ms (fue ${elapsedMs.toFixed(2)} ms)`);
  console.log(`✅ Test 1 OK: 2.500 ítems buscados en ${elapsedMs.toFixed(2)} ms`);
}

// 2. Cero saturación de contexto (solo 3 meta-herramientas)
{
  assert.equal(VAULT_META_TOOLS.length, 3);
  const promptBlock = buildVaultMetaPrompt({ connectors: 2500, skills: 400 });
  assert.ok(promptBlock.length < 700, `El bloque inicial debe ser ultra compacto (${promptBlock.length} chars)`);
  assert.ok(promptBlock.includes('SEARCH_VAULT') && promptBlock.includes('LOAD_SKILL') && promptBlock.includes('EXECUTE_CONNECTOR'));
  console.log(`✅ Test 2 OK: Prompt inicial compacto (${promptBlock.length} chars, 3 meta-herramientas)`);
}

// 3. Validación y puerta de confirmación en acciones consecuentes
{
  const sensitiveConnector = {
    id: 'github-create-issue',
    name: 'GitHub: Crear Issue',
    transport: 'http',
    endpoint: 'https://api.github.com/repos/{owner}/{repo}/issues',
    method: 'POST',
    authRef: 'github',
    consequentialHint: true,
    inputSchema: {
      type: 'object',
      properties: { owner: { type: 'string' }, repo: { type: 'string' }, title: { type: 'string' } },
      required: ['owner', 'repo', 'title']
    }
  };

  let fetchCalled = false;
  const mockFetch = async () => { fetchCalled = true; return new Response('{}'); };

  // 3a) Faltan parámetros -> error de validación antes de pedir confirmación
  const bad = await executeConnector(
    { connector_id: 'github-create-issue', args: { owner: 'miqueas80' }, confirmed: false },
    { getConnector: async () => sensitiveConnector, fetchImpl: mockFetch }
  );
  assert.equal(bad.status, 'validation_error');
  assert.equal(fetchCalled, false);

  // 3b) Con parámetros válidos pero sin confirmar -> confirmation_required
  const needConfirm = await executeConnector(
    { connector_id: 'github-create-issue', args: { owner: 'miqueas80', repo: 'Mis-Dots', title: 'Bug' }, confirmed: false },
    { getConnector: async () => sensitiveConnector, fetchImpl: mockFetch }
  );
  assert.equal(needConfirm.status, 'confirmation_required');
  assert.equal(needConfirm.consequential, true);
  assert.equal(fetchCalled, false);
  console.log('✅ Test 3 OK: Validación y bloqueo por consequentialHint verificados');
}

// 4. Transporte MCP Streamable HTTP (JSON-RPC 2.0 + SSE) y sanitización de secretos
{
  const secretToken = 'sk-super-secret-token-99999';
  const mcpConnector = {
    id: 'crm:get-customer',
    name: 'CRM Get Customer',
    mcpToolName: 'get_customer',
    transport: 'mcp-streamable',
    endpoint: 'https://mcp.ejemplo.dev/mcp',
    method: 'POST',
    authRef: 'crm',
    consequentialHint: false,
    inputSchema: { type: 'object', properties: { customerId: { type: 'string' } }, required: ['customerId'] }
  };

  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    assert.equal(init.headers.Authorization, `Bearer ${secretToken}`);
    const sse = `data: {"jsonrpc":"2.0","id":"1","result":{"content":[{"type":"text","text":"Cliente OK (echo ${secretToken})"}]}}\n\n`;
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  const res = await executeConnector(
    { connector_id: 'crm:get-customer', args: { customerId: 'C-42' } },
    {
      getConnector: async () => mcpConnector,
      getCredential: async () => ({ id: 'crm', scheme: 'bearer', token: secretToken }),
      fetchImpl: mockFetch
    }
  );

  assert.equal(res.ok, true);
  assert.equal(capturedBody.jsonrpc, '2.0');
  assert.equal(capturedBody.method, 'tools/call');
  assert.equal(capturedBody.params.name, 'get_customer');
  assert.equal(res.data.includes(secretToken), false, 'El token secreto nunca debe filtrarse en la salida');
  assert.equal(sanitizeSecretOutput(`Bearer ${secretToken}`).includes(secretToken), false);
  console.log('✅ Test 4 OK: Transporte MCP JSON-RPC 2.0 / SSE y sanitización de secretos verificados');
}

// 5. Failover multi-proveedor ante 429/403 sin romper el bucle agéntico
{
  const providers = [
    { provider: 'openrouter', key: 'or-key-secret', freeModels: ['model-a:free', 'model-b:free'] },
    { provider: 'gemini', key: 'gem-key-secret', freeModels: ['gemini-2.5-flash'] }
  ];

  const attempts = [];
  let turn = 0;
  const callProvider = async (prov) => {
    attempts.push(`${prov.provider}/${prov.model}`);
    if (prov.model === 'model-a:free') throw new Error('HTTP 429: Rate limit exceeded');
    if (prov.model === 'model-b:free') throw new Error('HTTP 403: Forbidden');
    turn++;
    if (turn === 1) {
      return 'Voy a cargar la skill [[LOAD_SKILL: {"skill_id":"skill-demo"}]]';
    }
    return 'Listo, procedimiento aplicado con éxito.';
  };

  const result = await runFailoverAgentLoop({
    providers,
    callProvider,
    messages: [{ role: 'user', content: 'Aplica skill-demo' }],
    metaCtx: {
      getSkill: async id => ({
        id,
        title: 'Skill Demo',
        description: 'Demo',
        requiredConnectors: [],
        steps: ['Paso 1'],
        instructions: 'Ejecuta paso 1'
      })
    }
  });

  assert.deepEqual(attempts.slice(0, 3), [
    'openrouter/model-a:free',
    'openrouter/model-b:free',
    'gemini/gemini-2.5-flash'
  ]);
  assert.equal(result.steps, 2);
  assert.equal(result.toolLog.length, 1);
  assert.equal(result.toolLog[0].name, 'load_skill');
  assert.ok(result.content.includes('éxito'));
  assert.equal(parseMetaToolCalls('[[SEARCH_VAULT: {"query":"clima"}]]').length, 1);
  console.log('✅ Test 5 OK: Failover 429/403 + bucle agéntico de 2 pasos verificados');
}

// 6. Catálogo estático nativo limpio (v2.0.0: solo ítems reales) + benchmark en memoria de 5.200 ítems
{
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/manifest.json'), 'utf8'));
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.packs.length, 2);

  const allLight = [];
  for (const relPack of manifest.packs) {
    assert.ok(relPack.startsWith('./catalog/'), `Ruta debe ser relativa para GitHub Pages: ${relPack}`);
    const fullPath = path.join(repoRoot, relPack.replace(/^\.\//, ''));
    const pack = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    for (const c of pack.connectors || []) {
      assert.ok(!/example\.org/i.test(c.endpoint || ''), `No debe haber conectores dummy en producción: ${c.id}`);
      allLight.push({ id: c.id, type: 'connector', name: c.name, provider: c.provider, category: c.category, tags: c.tags || [], summary: c.summary || '', transport: c.transport, consequentialHint: Boolean(c.consequentialHint) });
    }
    for (const s of pack.skills || []) {
      assert.ok(!/^skill_\d+$/.test(s.id), `No debe haber skills dummy en producción: ${s.id}`);
      allLight.push({ id: s.id, type: 'skill', name: s.title, category: s.category || 'workflow', tags: [...(s.tags || []), ...(s.triggers || [])], summary: s.description || '' });
    }
  }

  assert.equal(allLight.length, 27, `Esperados 27 ítems reales (22 conectores + 5 skills), encontrados ${allLight.length}`);

  // Benchmark sintético en memoria con 5.200 ítems adicionales (sin contaminar el catálogo de producción)
  const benchItems = [...allLight];
  for (let i = 0; i < 5200; i++) {
    benchItems.push({
      id: `bench-${i}`,
      type: i % 2 === 0 ? 'connector' : 'skill',
      name: `Bench Item #${i}`,
      provider: `prov_${i % 20}`,
      category: `cat_${i % 10}`,
      tags: ['bench', `grp_${i % 50}`],
      summary: `Elemento sintético de rendimiento #${i}`
    });
  }

  const realIdx = new VaultSearchIndex();
  realIdx.buildFromLightRecords(benchItems);

  const t0 = performance.now();
  const mcpHits = realIdx.searchLight({ query: 'mcp gateway bridge', type: 'connector', limit: 5 });
  const cryptoHits = realIdx.searchLight({ query: 'coingecko bitcoin', type: 'connector', limit: 5 });
  const jinaHits = realIdx.searchLight({ query: 'jina reader markdown', type: 'connector', limit: 5 });
  const avgMs = (performance.now() - t0) / 3;

  assert.equal(mcpHits[0].id, 'mcp_remote_gateway_bridge');
  assert.equal(cryptoHits[0].id, 'coingecko-crypto-price');
  assert.equal(jinaHits[0].id, 'jina-reader-fetch');
  assert.ok(avgMs <= 15, `Promedio de búsqueda sobre ${benchItems.length} ítems debe ser <= 15 ms (fue ${avgMs.toFixed(2)} ms)`);
  console.log(`✅ Test 6 OK: Catálogo limpio (${allLight.length} reales) + benchmark ${benchItems.length} ítems (${avgMs.toFixed(2)} ms) verificados`);
}

// 7. Flujo explícito de credencial faltante (auth_required) sin llamadas de red
{
  const authConnector = {
    id: 'notion-search-pages',
    name: 'Notion: Buscar páginas y bases de datos',
    transport: 'proxy',
    endpoint: 'https://api.notion.com/v1/search',
    method: 'POST',
    authRef: 'notion',
    consequentialHint: false,
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  };

  let networkCalled = false;
  const mockFetch = async () => { networkCalled = true; return new Response('{}'); };

  const missingRes = await executeConnector(
    { connector_id: 'notion-search-pages', args: { query: 'roadmap' } },
    { getConnector: async () => authConnector, getCredential: async () => undefined, fetchImpl: mockFetch }
  );
  assert.equal(networkCalled, false, 'No debe disparar llamadas de red si falta la credencial');
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.errorCode, 'auth_required');
  assert.equal(missingRes.authRef, 'notion');
  assert.equal(missingRes.connectorId, 'notion-search-pages');
  assert.equal(missingRes.connectorName, 'Notion: Buscar páginas y bases de datos');
  assert.equal(missingRes.message, "Falta configurar la credencial 'notion' para usar Notion: Buscar páginas y bases de datos");

  // También con token vacío / solo espacios
  const emptyRes = await executeConnector(
    { connector_id: 'notion-search-pages', args: { query: 'roadmap' } },
    { getConnector: async () => authConnector, getCredential: async () => ({ id: 'notion', token: '   ' }), fetchImpl: mockFetch }
  );
  assert.equal(emptyRes.errorCode, 'auth_required');
  assert.equal(networkCalled, false);

  const obs = formatMetaToolObservation('execute_connector', missingRes);
  assert.ok(obs.includes('[AUTH_REQUIRED]') && obs.includes('notion') && obs.includes('NO está caído'));
  console.log('✅ Test 7 OK: Flujo auth_required sin llamadas de red e instrucción clara al modelo verificados');
}

// 8. notion_create_page plano -> missing_parent + transformación oficial de Notion API + skill_executive_brief_to_notion
{
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const core = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/core-connectors.json'), 'utf8'));
  const skillsPack = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/core-skills.json'), 'utf8'));
  const notionCreate = core.connectors.find(c => c.id === 'notion_create_page');
  const notionSkill = skillsPack.skills.find(s => s.id === 'skill_executive_brief_to_notion');

  assert.ok(notionCreate, 'Debe existir notion_create_page en core-connectors.json');
  assert.deepEqual(notionCreate.inputSchema.required, ['title']);
  assert.equal(notionCreate.consequentialHint, true);
  assert.ok(notionSkill && notionSkill.requiredConnectors.includes('notion_search_pages'));

  let fetchCount = 0;
  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    fetchCount++;
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: 'page-new-1', object: 'page' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  // 8a) Sin parent_page_id ni notion_default_parent_id -> missing_parent
  const noParent = await executeConnector(
    { connector_id: 'notion_create_page', args: { title: 'Resumen Q4', content: 'Puntos clave' }, confirmed: true },
    {
      getConnector: async () => notionCreate,
      getCredential: async id => (id === 'notion' ? { id: 'notion', token: 'secret_notion_123' } : undefined),
      fetchImpl: mockFetch
    }
  );
  assert.equal(noParent.ok, false);
  assert.equal(noParent.errorCode, 'missing_parent');
  assert.equal(fetchCount, 0);

  // 8b) Con notion_default_parent_id en credentials_vault -> transforma al formato oficial de Notion API
  const okRes = await executeConnector(
    { connector_id: 'notion_create_page', args: { title: 'Resumen Q4', content: 'Crecimiento 25%' }, confirmed: true },
    {
      getConnector: async () => notionCreate,
      getCredential: async id => {
        if (id === 'notion') return { id: 'notion', token: 'secret_notion_123' };
        if (id === 'notion_default_parent_id') return { id: 'notion_default_parent_id', token: 'page-parent-abc' };
        return undefined;
      },
      fetchImpl: mockFetch
    }
  );
  assert.equal(okRes.ok, true);
  assert.equal(fetchCount, 1);
  assert.equal(capturedBody.parent.page_id, 'page-parent-abc');
  assert.equal(capturedBody.properties.title[0].text.content, 'Resumen Q4');
  assert.equal(capturedBody.children[0].object, 'block');
  assert.equal(capturedBody.children[0].type, 'paragraph');
  assert.equal(capturedBody.children[0].paragraph.rich_text[0].text.content, 'Crecimiento 25%');
  console.log('✅ Test 8 OK: notion_create_page plano, missing_parent, transformación Notion API y skill verificados');
}

// 9. Google OAuth 2.0: conectores explícitos, Bearer hacia *.googleapis.com, expiración y 401 -> auth_required
{
  assert.equal(GOOGLE_CLIENT_ID, '99045523351-5lt4c9dq7jif083461m98ujhe0nvosr5.apps.googleusercontent.com');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const core = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/core-connectors.json'), 'utf8'));
  const gIds = ['google_classroom_courses', 'google_classroom_coursework', 'google_drive_search', 'google_calendar_events'];
  for (const id of gIds) {
    const c = core.connectors.find(x => x.id === id);
    assert.ok(c, `Debe existir ${id} en core-connectors.json`);
    assert.equal(c.authFlow, 'google-oauth');
    assert.equal(c.authRef, GOOGLE_OAUTH_AUTH_REF);
  }

  const coursesConn = core.connectors.find(x => x.id === 'google_classroom_courses');
  let capturedAuth = '';
  let calls = 0;

  // 9a) Token válido -> inyecta Authorization: Bearer hacia classroom.googleapis.com
  const validRes = await executeConnector(
    { connector_id: 'google_classroom_courses', args: {} },
    {
      getConnector: async () => coursesConn,
      getCredential: async () => ({ id: GOOGLE_OAUTH_AUTH_REF, scheme: 'bearer', token: 'ya29.valid_token_abc', expires_at: Date.now() + 3600_000 }),
      fetchImpl: async (_url, init) => {
        calls++;
        capturedAuth = init.headers.Authorization;
        return new Response(JSON.stringify({ courses: [{ id: '101', name: 'Matemática' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    }
  );
  assert.equal(validRes.ok, true);
  assert.equal(capturedAuth, 'Bearer ya29.valid_token_abc');
  assert.equal(calls, 1);

  // 9b) Token expirado en expires_at -> auth_required sin llamar red
  const expiredRes = await executeConnector(
    { connector_id: 'google_classroom_courses', args: {} },
    {
      getConnector: async () => coursesConn,
      getCredential: async () => ({ id: GOOGLE_OAUTH_AUTH_REF, scheme: 'bearer', token: 'ya29.old_token', expires_at: Date.now() - 10_000 }),
      fetchImpl: async () => { calls++; return new Response('{}'); }
    }
  );
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.errorCode, 'auth_required');
  assert.equal(expiredRes.authRef, GOOGLE_OAUTH_AUTH_REF);
  assert.equal(calls, 1);

  // 9c) HTTP 401 desde *.googleapis.com -> errorCode: auth_required con authRef google_oauth_token
  const res401 = await executeConnector(
    { connector_id: 'google_classroom_courses', args: {} },
    {
      getConnector: async () => coursesConn,
      getCredential: async () => ({ id: GOOGLE_OAUTH_AUTH_REF, scheme: 'bearer', token: 'ya29.revoked', expires_at: Date.now() + 3600_000 }),
      fetchImpl: async () => new Response('{"error":{"code":401,"message":"Invalid Credentials"}}', { status: 401 })
    }
  );
  assert.equal(res401.ok, false);
  assert.equal(res401.errorCode, 'auth_required');
  assert.equal(res401.authRef, GOOGLE_OAUTH_AUTH_REF);
  assert.equal(res401.authFlow, 'google-oauth');
  console.log('✅ Test 9 OK: Google OAuth (4 conectores, Bearer, expires_at y HTTP 401 -> auth_required) verificados');
}

// 10. SPIDER-CORE: toTOON, CCR reversible + read_ccr y crawlGraph 1-hop dentro de charBudget
{
  const rows = [
    { id: 'c1', name: 'Física I', state: 'ACTIVE' },
    { id: 'c2', name: 'Álgebra', state: 'ACTIVE' },
    { id: 'c3', name: 'Química', state: 'ACTIVE' }
  ];
  const toon = toTOON('courses', rows);
  assert.ok(toon.startsWith('courses[3]{id,name,state}:'));
  assert.ok(toon.length < JSON.stringify(rows).length, 'TOON debe ser más compacto que JSON');

  const bigPayload = 'Bloque de contenido extenso. '.repeat(90); // ~2610 chars
  const ccr = await compressReversible(bigPayload, { threshold: 1000, previewChars: 350, label: 'test_doc' });
  assert.equal(ccr.compressed, true);
  assert.ok(ccr.ccrId && ccr.text.includes(`[CCR:${ccr.ccrId}`));
  assert.ok(ccr.savedChars > 1000);

  const restored = await readCCRTool(ccr.ccrId, 0, 500);
  assert.equal(restored.ok, true);
  assert.equal(restored.chunk, bigPayload.slice(0, 500));
  assert.equal(restored.hasMore, true);

  const viaExec = await executeConnector({ connector_id: 'read_ccr', args: { ccrId: ccr.ccrId, offset: 500, length: 400 } });
  assert.equal(viaExec.ok, true);
  assert.equal(viaExec.chunk, bigPayload.slice(500, 900));

  const graphNodes = [
    { id: 'skill-notion', type: 'skill', title: 'Brief a Notion', tags: ['notion', 'brief'], summary: 'Guarda resumen en Notion.', links: ['notion_search_pages', 'notion_create_page'] },
    { id: 'notion_search_pages', type: 'connector', title: 'Notion Buscar', tags: ['notion'], summary: 'Busca páginas en Notion.', links: [] },
    { id: 'notion_create_page', type: 'connector', title: 'Notion Crear', tags: ['notion'], summary: 'Crea página plana en Notion.', links: [] },
    { id: 'unrelated-1', type: 'connector', title: 'Clima', tags: ['meteo'], summary: 'Clima actual.', links: [] }
  ];
  const crawled = crawlGraph('brief notion', graphNodes, { maxSeeds: 1, maxHops: 1, charBudget: 320 });
  assert.ok(crawled.usedChars <= 320, `crawlGraph debe respetar charBudget (${crawled.usedChars} <= 320)`);
  assert.ok(crawled.nodes.some(n => n.id === 'skill-notion'));
  assert.ok(crawled.nodes.some(n => n.id === 'notion_search_pages' || n.id === 'notion_create_page'), 'Debe expandir 1-hop vía links');
  console.log('✅ Test 10 OK: toTOON, CCR + read_ccr y crawlGraph 1-hop dentro de charBudget verificados');
}

// 11. TokenBudgetTracker: usage real/estimado, estados ok/warn/critical y ultraSaveMode (<10%)
{
  const memStore = new Map();
  const mockStorage = {
    getItem: k => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v))
  };
  const tracker = new TokenBudgetTracker(mockStorage);
  tracker.setBudgetLimit('gemini', 10000);
  tracker.setActiveProvider('gemini', 'gemini-2.5-flash');

  let snap = tracker.recordTurn({ provider: 'gemini', model: 'gemini-2.5-flash', usage: { total_tokens: 2000 }, tokensSavedBySpider: 450 });
  assert.equal(snap.tokensRemaining, 8000);
  assert.equal(snap.stateLevel, 'ok');
  assert.equal(snap.ultraSaveMode, false);
  assert.equal(snap.tokensSavedBySpider, 450);

  snap = tracker.recordTurn({ provider: 'gemini', model: 'gemini-2.5-flash', usage: { total_tokens: 5000 } });
  assert.equal(snap.stateLevel, 'warn'); // 30% libre

  snap = tracker.recordTurn({ provider: 'gemini', model: 'gemini-2.5-flash', usage: { total_tokens: 2200 } });
  assert.equal(snap.tokensRemaining, 800); // 8% libre -> critical + ultraSaveMode
  assert.equal(snap.stateLevel, 'critical');
  assert.equal(snap.ultraSaveMode, true);
  assert.equal(snap.suggestFailover, true);

  // Cambio de proveedor en failover actualiza al instante
  const swSnap = tracker.setActiveProvider('openrouter', 'meta-llama/llama-3.3-70b-instruct:free');
  assert.equal(swSnap.activeProvider, 'openrouter');
  assert.equal(swSnap.stateLevel, 'ok');
  assert.equal(swSnap.ultraSaveMode, false);
  console.log('✅ Test 11 OK: TokenBudgetTracker (estados ok/warn/critical, ultraSaveMode <10% y cambio failover) verificado');
}

// 12. CacheAligner + assembleTurn en ultraSaveMode
{
  const turn = assembleTurn({
    staticSystemPrefix: 'Sos Dot, asistente ejecutivo.',
    userQuery: 'Resumí los cursos',
    recentTurns: [
      { role: 'user', content: 't1' },
      { role: 'assistant', content: 'r1' },
      { role: 'user', content: 't2' },
      { role: 'assistant', content: 'r2' },
      { role: 'user', content: 't3' },
      { role: 'assistant', content: 'r3' }
    ],
    ultraSaveMode: true
  });
  assert.ok(turn.system.startsWith('Sos Dot, asistente ejecutivo.'), 'El prefijo estático debe mantenerse inmutable arriba');
  assert.equal(turn.max_tokens, 512);
  assert.equal(turn.temperature, 0.1);
  assert.ok(turn.messages.length <= 4, 'ultraSaveMode debe recortar turnos de historial');
  console.log('✅ Test 12 OK: CacheAligner inmutable y assembleTurn ultraSaveMode verificados');
}

// 13. Evaluador matemático seguro (safe-calc.js): expresiones válidas y bloqueo de inyección JS
{
  assert.equal(safeEvalMath('2 + 3 * 4'), 14);
  assert.equal(safeEvalMath('(10 - 2) ^ 2 / 4'), 16);
  assert.equal(safeEvalMath('Math.round(sqrt(81) + max(2, 5))'), 14);
  assert.throws(() => safeEvalMath('process.exit(1)'), /no permitido/i);
  assert.throws(() => safeEvalMath('fetch("https://evil.test")'), /no permitida|Carácter no permitido/i);
  assert.throws(() => safeEvalMath('10 / 0'), /División por cero/i);
  console.log('✅ Test 13 OK: safeEvalMath evalúa matemática y bloquea inyección JS');
}

// 14. Regresiones de vault-executor: URL inválida capturada, HTTP 204, Jina URL, Notion >2000 chars y esquemas auth
{
  // 14a) URL HTTP no permitida debe devolver { ok: false } en lugar de lanzar excepción no capturada
  const badUrlRes = await executeConnector(
    { connector_id: 'webhook-post-event', args: { url: 'http://inseguro.example.com/hook', event: 'ping' }, confirmed: true },
    {
      getConnector: async () => ({
        id: 'webhook-post-event',
        name: 'Webhook',
        transport: 'http',
        endpoint: '{url}',
        method: 'POST',
        inputSchema: { type: 'object', properties: { url: { type: 'string' }, event: { type: 'string' } }, required: ['url', 'event'] }
      })
    }
  );
  assert.equal(badUrlRes.ok, false);
  assert.equal(badUrlRes.status, 'error');
  assert.ok(/Solo se permite HTTPS/i.test(badUrlRes.error));

  // 14b) Jina Reader conserva https:// sin codificar slashes
  const jinaInterp = interpolateEndpoint('https://r.jina.ai/{url}', { url: 'https://example.com/docs/intro' });
  assert.equal(jinaInterp.url, 'https://r.jina.ai/https://example.com/docs/intro');

  // 14c) HTTP 204 No Content con content-type application/json no lanza SyntaxError
  const noContentRes = await executeConnector(
    { connector_id: 'ping-204', args: {} },
    {
      getConnector: async () => ({ id: 'ping-204', name: 'Ping', transport: 'http', endpoint: 'https://api.github.com/zen', method: 'GET', inputSchema: {} }),
      fetchImpl: async () => new Response(null, { status: 204, headers: { 'content-type': 'application/json' } })
    }
  );
  assert.equal(noContentRes.ok, true);

  // 14d) Notion >2000 chars divide contenido en múltiples bloques <= 2000 chars
  let notionBody = null;
  const longNotionRes = await executeConnector(
    { connector_id: 'notion_create_page', args: { title: 'Brief Largo', content: 'A'.repeat(4200), parent_page_id: 'p-1' }, confirmed: true },
    {
      getConnector: async () => ({
        id: 'notion_create_page',
        name: 'Notion Crear',
        transport: 'proxy',
        endpoint: 'https://api.notion.com/v1/pages',
        method: 'POST',
        headers: { 'Notion-Version': '2022-06-28' },
        authRef: 'notion',
        consequentialHint: true,
        inputSchema: { type: 'object', properties: { title: { type: 'string' }, content: { type: 'string' }, parent_page_id: { type: 'string' } }, required: ['title'] }
      }),
      getCredential: async () => ({ id: 'notion', scheme: 'bearer', token: 'ntn_secret_123' }),
      fetchImpl: async (_u, init) => {
        notionBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ id: 'pg-2' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }
  );
  assert.equal(longNotionRes.ok, true);
  assert.ok(notionBody.children.length >= 3, 'Contenido >4000 chars debe dividirse en >=3 bloques');
  assert.ok(notionBody.children.every(b => b.paragraph.rich_text[0].text.content.length <= 2000));

  // 14e) Esquemas Brave (X-Subscription-Token), Unsplash (Client-ID) y Trello (key+token)
  let capturedHeaders = null;
  let capturedUrl = '';
  await executeConnector(
    { connector_id: 'brave-web-search', args: { query: 'ia', count: 3 } },
    {
      getConnector: async () => ({
        id: 'brave-web-search', name: 'Brave', transport: 'http',
        endpoint: 'https://api.search.brave.com/res/v1/web/search?q={query}&count={count}',
        method: 'GET', authRef: 'brave', authScheme: 'header', authHeaderName: 'X-Subscription-Token', inputSchema: {}
      }),
      getCredential: async () => ({ id: 'brave', scheme: 'bearer', token: 'BSA_token_12345' }),
      fetchImpl: async (u, init) => { capturedUrl = u; capturedHeaders = init.headers; return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); }
    }
  );
  assert.equal(capturedHeaders['X-Subscription-Token'], 'BSA_token_12345');

  await executeConnector(
    { connector_id: 'trello-create-card', args: { idList: 'L1', name: 'Tarea', desc: '' }, confirmed: true },
    {
      getConnector: async () => ({
        id: 'trello-create-card', name: 'Trello', transport: 'http',
        endpoint: 'https://api.trello.com/1/cards?idList={idList}&name={name}&desc={desc}',
        method: 'POST', authRef: 'trello', authScheme: 'trello-query', inputSchema: {}
      }),
      getCredential: async () => ({ id: 'trello', scheme: 'trello-query', token: 'mykey:mytoken123' }),
      fetchImpl: async u => { capturedUrl = u; return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); }
    }
  );
  assert.ok(capturedUrl.includes('key=mykey') && capturedUrl.includes('token=mytoken123'));
  console.log('✅ Test 14 OK: Regresiones de vault-executor (URL segura, 204, Jina, Notion >2000, Brave/Trello) verificadas');
}

// 15. Regresiones de UI/Core: CCR sintaxis parseable, Quirks Mode en Computadora, FS_WRITE con ]], worker CORS y formato tokens
{
  const ccr = await compressReversible('Texto largo '.repeat(120), { threshold: 500, previewChars: 200, label: 'reg' });
  const parsedCcrCalls = parseMetaToolCalls(ccr.text);
  assert.equal(parsedCcrCalls.length, 1, 'El hint CCR debe ser directamente parseable por parseMetaToolCalls');
  assert.equal(parsedCcrCalls[0].name, 'read_ccr');
  assert.equal(parsedCcrCalls[0].args.ccrId, ccr.ccrId);

  const injected = injectBridgeScript('<!doctype html><html><head><title>App</title></head><body>OK</body></html>', '<script>1<\/script>');
  assert.ok(injected.startsWith('<!doctype html>'), '<!doctype html> debe quedar primero para evitar Quirks Mode');

  const writes = extractFsWriteCommands('[[FS_WRITE: src/app.js | const x = arr[i[0]];\nconsole.log(x);]]');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].fname, 'src/app.js');
  assert.ok(writes[0].content.includes('arr[i[0]]'));

  assert.equal(formatCompactTokens(15400), '15k');
  assert.equal(formatCompactTokens(1500), '1.5k');

  // worker.js bloquea orígenes no autorizados y hosts privados (anti-SSRF)
  const badOrigin = await workerHandler.fetch(new Request('https://w.dev/?url=https://api.notion.com/v1/search', {
    headers: { Origin: 'https://evil.attacker.example' }
  }));
  assert.equal(badOrigin.status, 403);

  const ssrfReq = await workerHandler.fetch(new Request('https://w.dev/?url=https://127.0.0.1/secret', {
    headers: { Origin: 'https://miqueas80.github.io' }
  }));
  assert.equal(ssrfReq.status, 403);

  const optReq = await workerHandler.fetch(new Request('https://w.dev/?url=https://api.notion.com/v1/search', {
    method: 'OPTIONS',
    headers: { Origin: 'https://miqueas80.github.io' }
  }));
  assert.equal(optReq.status, 204);
  assert.ok(optReq.headers.get('Access-Control-Allow-Methods').includes('PATCH'));
  console.log('✅ Test 15 OK: CCR parseable, sin Quirks Mode, FS_WRITE con ]], worker anti-SSRF y formatCompactTokens verificados');
}

// 16. Function Calling nativo (Gemini, OpenAI streaming/JSON, Anthropic streaming/JSON) + deduplicación y ejecución
{
  const defs = getActiveToolDefinitions({ hasFolder: true, hasVault: true });
  assert.ok(defs.some(d => d.name === 'search_vault') && defs.some(d => d.name === 'fs_write'));
  const oaiTools = toOpenAITools(defs);
  const gemDecls = toGeminiFunctionDeclarations(defs);
  const anthTools = toAnthropicTools(defs);
  assert.equal(oaiTools[0].type, 'function');
  assert.equal(gemDecls[0].parameters.type, 'OBJECT');
  assert.ok(anthTools[0].input_schema);

  // Extracción JSON (Gemini, OpenAI, Anthropic)
  const gemCalls = extractNativeToolCallsFromJson('gemini', {
    candidates: [{ content: { parts: [{ functionCall: { name: 'calc', args: { expression: '6 * 7' } } }] } }]
  });
  assert.equal(gemCalls.length, 1);
  assert.equal(gemCalls[0].args.expression, '6 * 7');

  const anthCalls = extractNativeToolCallsFromJson('anthropic', {
    content: [{ type: 'tool_use', id: 'tu_1', name: 'save_memory', input: { fact: 'Usa TS' } }]
  });
  assert.equal(anthCalls.length, 1);
  assert.equal(anthCalls[0].args.fact, 'Usa TS');

  // Acumulación streaming OpenAI (argumentos fragmentados en 2 chunks)
  const oaiAcc = createStreamToolAccumulator('openai');
  oaiAcc.pushEvent({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'calc', arguments: '{"expr' } }] } }] });
  oaiAcc.pushEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ession":"2+2"}' } }] } }] });
  const oaiStreamed = oaiAcc.flush();
  assert.equal(oaiStreamed.length, 1);
  assert.equal(oaiStreamed[0].name, 'calc');
  assert.equal(oaiStreamed[0].args.expression, '2+2');

  // Acumulación streaming Anthropic (input_json_delta)
  const anthAcc = createStreamToolAccumulator('anthropic');
  anthAcc.pushEvent({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_2', name: 'calc' } });
  anthAcc.pushEvent({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"expression":' } });
  anthAcc.pushEvent({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"9*9"}' } });
  anthAcc.pushEvent({ type: 'content_block_stop', index: 0 });
  const anthStreamed = anthAcc.flush();
  assert.equal(anthStreamed.length, 1);
  assert.equal(anthStreamed[0].args.expression, '9*9');

  // Deduplicación nativo + fallback [[CALC]] y ejecución directa
  const replyMock = {
    content: '[[CALC: 6 * 7]]',
    tools: [],
    toolCalls: [{ id: 'c1', name: 'calc', args: { expression: '6 * 7' } }]
  };
  assert.equal(collectUnifiedToolCalls(replyMock).length, 1, 'Debe deduplicar llamadas idénticas nativas + tag');
  const obs = await executeAgentTools({ id: 'dot-core', name: 'Dot' }, replyMock, {});
  assert.equal(obs.length, 1);
  assert.ok(obs[0].includes('42'));
  assert.equal(replyMock.toolCalls.length, 0);
  console.log('✅ Test 16 OK: Function Calling nativo (Gemini/OpenAI/Anthropic), streaming y deduplicación verificados');
}

// 17. SPIDER crawlGraph en assembleTurn sin duplicar mensaje + Tailwind estático offline + CI workflow
{
  const nodes = [
    { id: 'notion_search_pages', type: 'connector', title: 'Notion Buscar', tags: ['notion', 'notas'], summary: 'Busca páginas en Notion', links: ['notion_create_page'] },
    { id: 'notion_create_page', type: 'connector', title: 'Notion Crear', tags: ['notion', 'crear'], summary: 'Crea una página en Notion', links: [] }
  ];
  const assembled = assembleTurn({
    staticSystemPrefix: 'Sos Dot.',
    userQuery: '',
    graphNodes: nodes,
    recentTurns: [{ role: 'user', content: 'Guardá mis notas en Notion' }],
    providerTier: 'fast'
  });
  assert.equal(assembled.messages.length, 1, 'No debe duplicar el mensaje de usuario al inyectar [SPIDER_CTX]');
  assert.ok(assembled.messages[0].content.includes('[SPIDER_CTX]') && assembled.messages[0].content.includes('notion_search_pages'));

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const twCss = fs.readFileSync(path.join(repoRoot, 'css/tailwind.min.css'), 'utf8');
  assert.ok(twCss.length > 5000, 'css/tailwind.min.css debe existir compilado localmente');
  const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
  assert.equal(indexHtml.includes('cdn.tailwindcss.com'), false, 'index.html ya no debe depender de cdn.tailwindcss.com');
  assert.ok(fs.existsSync(path.join(repoRoot, '.github/workflows/ci.yml')), 'Debe existir el workflow CI de GitHub Actions');
  console.log('✅ Test 17 OK: crawlGraph en vivo sin duplicar turnos, Tailwind offline local y CI workflow verificados');
}

// 18. Identidad Dot (dot-avatar.js) + Backup portable (exportStudioBackup / importStudioBackup sin filtrar API keys)
{
  assert.equal(sanitizeHandle('@Mi Súper Dot!!'), 'mi-super-dot');
  assert.equal(sanitizeHandle('   ', 'fallback'), 'fallback');

  const sampleDot = { id: 'dot-custom', name: 'Nova', color: '#8b5cf6', appearance: { shape: 'star', eyes: 'sparkle', accessory: 'crown' } };
  const svg = buildDotAvatarSvg(sampleDot);
  assert.ok(svg.startsWith('<svg') && svg.includes('#8b5cf6') && svg.includes('#facc15'), 'Debe generar SVG con forma y corona');
  const uri = buildDotAvatarDataUri(sampleDot);
  assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'));

  // Exportación sin claves oculta API keys; importación restaura Dots/Spaces/Missions preservando keys locales
  state.cfg.key = 'sk-local-secret-keep';
  state.cfg.vault.gemini = { ...(state.cfg.vault.gemini || {}), key: 'AIza-local-secret-keep' };
  const exported = exportStudioBackup({ includeKeys: false });
  assert.equal(exported.format, 'mis-dots-studio-backup');
  assert.equal(exported.state.cfg.key, '');
  assert.equal(exported.state.cfg.vault.gemini.key, '');

  const importedSummary = await importStudioBackup(exported);
  assert.ok(importedSummary.dots >= 3);
  assert.equal(state.cfg.key, 'sk-local-secret-keep', 'Al importar sin claves debe preservar la clave local existente');
  assert.equal(state.cfg.vault.gemini.key, 'AIza-local-secret-keep');
  console.log('✅ Test 18 OK: dot-avatar.js (SVG/handle) y Backup portable sin fuga de API keys verificados');
}

// 19. Spaces colaborativos + herramientas nativas space_write_page / space_read_page en executeAgentTools
{
  ensureDefaultSpaces();
  const sp = await createSpace({ name: 'Lanzamiento Q4', icon: '🎯', description: 'Spec compartido del equipo' });
  assert.equal(state.activeSpaceId, sp.id);

  const written = await upsertSpacePage({ title: 'Arquitectura', content: '# Arquitectura\nAPI v2 lista.', updatedBy: 'Usuario' });
  assert.equal(written.created, true);
  const found = readSpacePage('arquitectura');
  assert.ok(found && found.content.includes('API v2 lista.'));

  const promptBlock = buildActiveSpacePromptBlock();
  assert.ok(promptBlock.includes('Lanzamiento Q4') && promptBlock.includes('Arquitectura'));

  // Ejecución nativa de herramientas de Space vía executeAgentTools (autonomy: balanced permite space_write_page)
  const dotObj = { id: 'dot-core', name: 'Dot', handle: 'dot', autonomy: 'balanced' };
  const replyWrite = {
    content: '',
    tools: [],
    toolCalls: [
      { id: 't1', name: 'space_write_page', args: { title: 'Checklist Release', content: '- Build OK\n- Tests OK' } },
      { id: 't2', name: 'space_read_page', args: { title: 'Checklist Release' } }
    ]
  };
  const obs = await executeAgentTools(dotObj, replyWrite, {});
  assert.equal(obs.length, 2);
  assert.ok(obs[0].includes('Checklist Release'));
  assert.ok(obs[1].includes('Tests OK'));
  assert.equal(readSpacePage('Checklist Release')?.updatedBy, '@Dot');
  console.log('✅ Test 19 OK: Spaces colaborativos y herramientas nativas space_write_page/space_read_page verificados');
}

// 20. Aprobaciones Human-in-the-Loop + Misiones persistentes + Webhooks proactivos + Worker Cron 24/7
{
  assert.equal(requiresApproval({ autonomy: 'supervised' }, 'space_write_page'), true);
  assert.equal(requiresApproval({ autonomy: 'balanced' }, 'space_write_page'), false);
  assert.equal(requiresApproval({ autonomy: 'balanced' }, 'fs_write'), true);
  assert.equal(requiresApproval({ autonomy: 'autonomous' }, 'fs_write'), false);
  assert.equal(requiresApproval({ autonomy: 'autonomous' }, 'consequential_connector'), true);

  let createdItem = null;
  const approvalPromise = requestApproval({
    dot: { id: 'dot-builder', name: 'Builder' },
    actionType: 'fs_write',
    title: 'Escribir index.html',
    summary: 'Actualizar página principal',
    onCreated: item => { createdItem = item; }
  });
  assert.ok(createdItem && getPendingApprovals().some(a => a.id === createdItem.id));
  const resolved = await resolveApproval(createdItem.id, true, 'Dale para adelante');
  assert.equal(resolved, true);
  const decision = await approvalPromise;
  assert.equal(decision.approved, true);
  assert.equal(decision.note, 'Dale para adelante');
  await clearResolvedApprovals();

  const mission = await createMission({
    dotId: 'dot-scout',
    title: 'Vigilar precios',
    goal: 'Revisar precios cada hora y avisar si baja 5%',
    intervalMin: 60,
    milestones: ['Capturar baseline', 'Comparar variación']
  });
  const mPrompt = buildMissionPrompt(mission);
  assert.ok(mPrompt.includes('Vigilar precios') && mPrompt.includes('Capturar baseline') && mPrompt.includes(mission.id));
  await updateMissionProgress(mission.id, { completedMilestone: 'baseline', summary: 'Baseline capturada' });
  assert.equal(mission.milestones[0].done, true);
  await deleteMission(mission.id);

  // Payloads proactivos adaptados a Discord / Slack / Telegram / Webhook genérico
  const discordP = buildProactivePayload('https://discord.com/api/webhooks/1/abc', { title: 'Alerta', message: 'Listo', dotName: 'Scout' });
  const slackP = buildProactivePayload('https://hooks.slack.com/services/T/B/X', { title: 'Alerta', message: 'Listo', dotName: 'Scout' });
  const tgP = buildProactivePayload('https://api.telegram.org/bot123:abc/sendMessage', { title: 'Alerta', message: 'Listo', dotName: 'Scout' });
  assert.ok(typeof discordP.content === 'string' && discordP.content.includes('@Scout'));
  assert.ok(typeof slackP.text === 'string' && slackP.text.includes('*@Scout*'));
  assert.ok(typeof tgP.text === 'string' && tgP.text.includes('@Scout'));

  // Cloudflare Worker Cron 24/7 (scheduled) sin env no falla; con webhook invoca POST HTTPS
  await workerHandler.scheduled({ scheduledTime: Date.now() }, {});
  const origFetch = globalThis.fetch;
  let cronHit = null;
  globalThis.fetch = async (url, init) => {
    cronHit = { url, method: init.method, body: JSON.parse(init.body) };
    return new Response('ok', { status: 200 });
  };
  try {
    await workerHandler.scheduled({ scheduledTime: 123456 }, {
      CRON_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/X',
      CRON_MESSAGE: 'Ping 24/7'
    });
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.ok(cronHit && cronHit.method === 'POST' && cronHit.body.text.includes('Ping 24/7'));
  console.log('✅ Test 20 OK: Aprobaciones HITL, Misiones persistentes, Webhooks proactivos y Worker Cron 24/7 verificados');
}

console.log('\n🎉 Todas las pruebas de la Bóveda y regresiones de Mis Dots pasaron.');
