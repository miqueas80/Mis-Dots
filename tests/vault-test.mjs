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
import { executeConnector, sanitizeSecretOutput } from '../js/vault-executor.js';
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

// 6. Catálogo estático nativo real (./catalog/manifest.json + 3 packs = 5.222 ítems)
{
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.2.0');
  assert.equal(manifest.packs.length, 3);

  const allLight = [];
  for (const relPack of manifest.packs) {
    assert.ok(relPack.startsWith('./catalog/'), `Ruta debe ser relativa para GitHub Pages: ${relPack}`);
    const fullPath = path.join(repoRoot, relPack.replace(/^\.\//, ''));
    const pack = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    for (const c of pack.connectors || []) {
      allLight.push({ id: c.id, type: 'connector', name: c.name, provider: c.provider, category: c.category, tags: c.tags || [], summary: c.summary || '', transport: c.transport, consequentialHint: Boolean(c.consequentialHint) });
    }
    for (const s of pack.skills || []) {
      allLight.push({ id: s.id, type: 'skill', name: s.title, category: s.category || 'workflow', tags: [...(s.tags || []), ...(s.triggers || [])], summary: s.description || '' });
    }
  }

  assert.ok(allLight.length >= 5200, `Esperados >= 5200 ítems, encontrados ${allLight.length}`);
  const realIdx = new VaultSearchIndex();
  realIdx.buildFromLightRecords(allLight);

  const t0 = performance.now();
  const mcpHits = realIdx.searchLight({ query: 'mcp gateway bridge', type: 'connector', limit: 5 });
  const cryptoHits = realIdx.searchLight({ query: 'coingecko bitcoin', type: 'connector', limit: 5 });
  const jinaHits = realIdx.searchLight({ query: 'jina reader markdown', type: 'connector', limit: 5 });
  const avgMs = (performance.now() - t0) / 3;

  assert.equal(mcpHits[0].id, 'mcp_remote_gateway_bridge');
  assert.equal(cryptoHits[0].id, 'coingecko-crypto-price');
  assert.equal(jinaHits[0].id, 'jina-reader-fetch');
  assert.ok(avgMs <= 15, `Promedio de búsqueda sobre ${allLight.length} ítems debe ser <= 15 ms (fue ${avgMs.toFixed(2)} ms)`);
  console.log(`✅ Test 6 OK: Catálogo nativo real (${allLight.length} ítems) verificado — latencia promedio ${avgMs.toFixed(2)} ms`);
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
  const skillsPack = JSON.parse(fs.readFileSync(path.join(repoRoot, 'catalog/skills-pack.json'), 'utf8'));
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

console.log('\n🎉 Todas las pruebas de la Bóveda de Conectores y Skills pasaron.');
